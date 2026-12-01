// Every Verd link shows one large picture in a chat app (Heaton, 2026-12-01): Verd's own address and invite links
// (index.html and og/verd.png), a day (/q/<day>: api/share.js, api/og.js) and a post (/p/<id>: api/post.js,
// api/og.js). Checked here on the real build and the real setup.sql (a local Postgres behind fake-supabase.mjs),
// served the way vercel.json routes them, and asked for by the apps' own link fetchers:
//   - every page has the whole set of tags, with whole https addresses, and the same tags whoever asks
//   - every picture is a 1200 by 630 PNG under 300 KB (WhatsApp leaves out bigger ones), with no redirect
//   - a post's picture has its words only for a World post that's up; every other post, a missing id, and a database
//     that's down, slow or without get_post_preview yet all get the same plain card, and the words never come from
//     the address
//   - a post's page and picture are kept an hour, a day's a week, and the day's picture is unchanged
//
//   node --test tests/unfurl.mjs     (needs Postgres; builds the site with Vite twice, a few seconds each)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_unfurl';
const PORT = 8097, LOCAL = `http://localhost:${PORT}`, SERVED = `https://localhost:${PORT}`;
// The production build's own name for the live site (Vercel gives it as VERCEL_PROJECT_PRODUCTION_URL), and a
// branch address that names the GitHub account, which must never reach a page.
const PROD = 'verd.example.app', BRANCH = 'verd-git-links-unfurl-team-name.vercel.app', DEPLOY = 'verd-abc123-team-name.vercel.app';
// The apps that fetch a link to draw its preview, as they introduce themselves, and a phone's browser.
const AGENTS = {
  browser: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  facebook: 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  x: 'Twitterbot/1.0',
  whatsapp: 'WhatsApp/2.23.20.0 A',
  slack: 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
  discord: 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
  apple: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)'
};
// The whole set, on every page (api/_tags.js).
const TAGS = ['og:type', 'og:site_name', 'og:url', 'og:title', 'og:description', 'og:image', 'og:image:type', 'og:image:width', 'og:image:height',
  'og:image:alt', 'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image'];
const MOST = 300 * 1024;
let fake, server, dist, og, w, today;
const q = async (sql, args = []) => (await fake.pool.query(sql, args)).rows;
const unesc = s => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const tagsIn = html => Object.fromEntries([...html.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]*)">/g)].map(m => [m[1], unesc(m[2])]));
// A picture's address as this test reaches it: the server here speaks plain http.
const local = u => u.replace(SERVED, LOCAL).replace(`https://${PROD}`, LOCAL);
const get = (path, agent = AGENTS.browser) => fetch(path.startsWith('http') ? local(path) : LOCAL + path, { headers: { 'user-agent': agent }, redirect: 'manual' });
const pngSize = b => [b.readUInt32BE(16), b.readUInt32BE(20)];
const sha = b => createHash('sha256').update(b).digest('hex');

// A Vite build of the site with the environment Vercel gives a build.
function build(env) {
  const out = mkdtempSync(join(tmpdir(), 'verd-unfurl-'));
  execFileSync(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'],
    { cwd: ROOT, stdio: 'pipe', env: { ...process.env, VITE_SUPABASE_URL: '', VITE_SUPABASE_KEY: '', VITE_SITE_URL: '', VERCEL: '1', ...env } });
  return out;
}
let preview;

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  const setup = new pg.Pool({ connectionString: url.toString() });
  await setup.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await setup.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await setup.query(PACIFIC_ALREADY);
  await setup.end();
  fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54397 });
  process.env.VITE_SUPABASE_URL = fake.url; process.env.VITE_SUPABASE_KEY = fake.anonKey;
  today = (await q('select verd_private.today()::text as d'))[0].d;
  // Posts of every kind, by two people.
  const person = async () => (await q("insert into auth.users (id, is_anonymous, email) values (gen_random_uuid(), false, gen_random_uuid() || '@verd.test') returning id"))[0].id;
  const [ana, ben] = [await person(), await person()];
  const post = async (uid, body, { scope = 'world', status = 'approved', color = 1, a = null, b = null, photos = 0 } = {}) =>
    String((await q(`insert into public.posts (user_id, body, scope, status, country, color, opt_a, opt_b, photos) values ($1, $2, $3, $4, 'US', $5, $6, $7, $8) returning id`,
      [uid, body, scope, status, color, a, b, photos]))[0].id);
  w = {
    world: await post(ana, 'Lamborghini or Ferrari?', { a: 'Lamborghini', b: 'Ferrari' }),
    yesNo: await post(ben, 'Should school start at 9 AM?', { color: 4 }),
    emoji: await post(ana, 'Pineapple on pizza 🍍?', { color: 6, a: 'Yes 🔥', b: 'Never' }),
    other: await post(ben, 'Привет, как дела?', { color: 2 }),
    friends: await post(ana, 'Which fit for Friday?', { scope: 'friends', a: 'Black', b: 'White' }),
    photos: await post(ana, 'Which haircut should I get?', { scope: 'friends', photos: 2 }),
    country: await post(ben, 'Should the US switch to the metric system?', { scope: 'country' }),
    pending: await post(ben, 'Is cereal a soup?', { status: 'pending' }),
    rejected: await post(ben, 'Rate my rude joke?', { status: 'rejected' }),
    removed: await post(ana, 'Who is the worst teacher?', { status: 'removed' })
  };
  og = await import('../api/og.js');
  const api = { share: await import('../api/share.js'), post: await import('../api/post.js'), og };
  dist = build({ VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: PROD, VERCEL_BRANCH_URL: BRANCH, VERCEL_URL: DEPLOY });
  preview = build({ VERCEL_ENV: 'preview', VERCEL_PROJECT_PRODUCTION_URL: 'verd-nine.vercel.app', VERCEL_BRANCH_URL: BRANCH, VERCEL_URL: DEPLOY });
  // Vercel, as vercel.json has it: its rewrites, its three functions (they see the https address they were asked
  // for), and the build's files.
  const vj = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'));
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  server = http.createServer(async (req, res) => {
    const asked = new URL(req.url, SERVED);
    let to = asked;
    for (const r of vj.rewrites) {
      const m = new RegExp('^' + r.source.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$').exec(asked.pathname);
      if (m) { to = new URL(r.destination.replace(/:(\w+)/g, (_, k) => encodeURIComponent(m.groups[k])), SERVED); for (const [k, v] of asked.searchParams) to.searchParams.append(k, v); break; }
    }
    const fn = /^\/api\/(share|post|og)$/.exec(to.pathname);
    if (fn) {
      const r = await api[fn[1]].GET(new Request(to, { headers: { 'user-agent': req.headers['user-agent'] || '' } }));
      res.writeHead(r.status, Object.fromEntries(r.headers)); return res.end(Buffer.from(await r.arrayBuffer()));
    }
    const file = join(dist, to.pathname === '/' ? 'index.html' : decodeURIComponent(to.pathname));
    if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(readFileSync(file));
  });
  await new Promise(r => server.listen(PORT, r));
});
after(async () => {
  server?.close(); await fake?.close();
  for (const d of [dist, preview]) if (d) rmSync(d, { recursive: true, force: true });
});

// The pages a link can be: Verd's address (an invite is the same address: its #part never reaches a server), a day,
// a World post and a friends' post.
const pages = () => ({ site: '/', invite: '/', day: '/q/' + today, world: '/p/' + w.world, friends: '/p/' + w.friends });

test('every page has the whole set of link tags with whole https addresses, and the same tags whichever app asks', async () => {
  for (const [what, path] of Object.entries(pages())) {
    let first = null;
    for (const [app, agent] of Object.entries(AGENTS)) {
      const r = await get(path, agent);
      assert.equal(r.status, 200, `${what} for ${app}`);
      const t = tagsIn(await r.text());
      if (!first) {
        first = t;
        for (const k of TAGS) assert.ok(t[k], `${what} has ${k}`);
        for (const k of ['og:url', 'og:image', 'twitter:image']) assert.match(t[k], /^https:\/\/[^/]+\//, `${what}: ${k} is a whole https address`);
        assert.equal(t['twitter:image'], t['og:image']); assert.equal(t['twitter:title'], t['og:title']); assert.equal(t['twitter:description'], t['og:description']);
        assert.deepEqual([t['og:type'], t['og:site_name'], t['og:image:type'], t['og:image:width'], t['og:image:height'], t['twitter:card']],
          ['website', "What's the Verd?", 'image/png', '1200', '630', 'summary_large_image'], what);
      } else assert.deepEqual(t, first, `${what}: ${app} gets the same tags`);
    }
    console.log(`# ${what}: ${first['og:image']}`);
  }
  // Verd's own address names its production address and og/verd.png; a day and a post name their own pictures.
  const site = tagsIn(await (await get('/')).text());
  assert.deepEqual([site['og:url'], site['og:image']], [`https://${PROD}/`, `https://${PROD}/og/verd.png`]);
  assert.equal(site['og:image:alt'], "What's the Verd? Come answer today's question with me.");
  assert.equal(tagsIn(await (await get('/q/' + today)).text())['og:image'], `${SERVED}/api/og?d=${today}`);
  assert.equal(tagsIn(await (await get('/p/' + w.friends)).text())['og:image'], `${SERVED}/api/og?p=${w.friends}`);
});

test('every picture is a 1200 by 630 PNG under 300 KB, with no redirect, whichever app asks', async () => {
  const sizes = {};
  for (const [what, path] of Object.entries(pages())) {
    const img = tagsIn(await (await get(path)).text())['og:image'];
    for (const [app, agent] of Object.entries(AGENTS)) {
      const r = await get(img, agent), b = Buffer.from(await r.arrayBuffer());
      assert.equal(r.status, 200, `${what} picture for ${app}: no redirect`);
      assert.equal(r.headers.get('content-type'), 'image/png');
      assert.equal(b.toString('ascii', 1, 4), 'PNG');
      assert.deepEqual(pngSize(b), [1200, 630], what);
      assert.ok(b.length < MOST, `${what}: ${b.length} bytes`);
      sizes[what] = b.length;
    }
  }
  // The post colours and the longest question make the biggest pictures.
  for (let color = 0; color < 8; color++) {
    const b = await og.drawPost({ text: 'W'.repeat(60) + ' ' + 'WWWW '.repeat(30), a: 'W'.repeat(30), b: 'M'.repeat(30), color });
    assert.ok(b.length < MOST, `colour ${color}: ${b.length} bytes`); sizes['longest, colour ' + color] = b.length;
  }
  console.log('# picture sizes in bytes: ' + Object.entries(sizes).map(([k, v]) => `${k} ${v}`).join(', '));
});

test("a post's picture: a World post that's up shows its question and answers; every other post gets the same plain card, and its words go nowhere", async () => {
  const plain = Buffer.from(await og.drawPlain('post'));
  const pic = async id => Buffer.from(await (await get('/api/og?p=' + encodeURIComponent(id))).arrayBuffer());
  const world = await pic(w.world);
  assert.ok(world.equals(Buffer.from(await og.drawPost({ text: 'Lamborghini or Ferrari?', a: 'Lamborghini', b: 'Ferrari', color: 1 }))), "the post's own picture");
  assert.ok(!world.equals(plain));
  assert.ok((await pic(w.yesNo)).equals(Buffer.from(await og.drawPost({ text: 'Should school start at 9 AM?', a: null, b: null, color: 4 }))), 'Yes and No');
  // Emoji are left out (Inter has none); another alphabet it can't draw gets the plain card, never boxes.
  assert.ok((await pic(w.emoji)).equals(Buffer.from(await og.drawPost({ text: 'Pineapple on pizza?', a: 'Yes', b: 'Never', color: 6 }))), 'emoji left out');
  assert.equal(og.drawableText('Pineapple on pizza 🍍?'), 'Pineapple on pizza?');
  assert.equal(og.drawableText('Привет, как дела?'), null);
  assert.ok((await pic(w.other)).equals(plain), 'words Inter cannot draw: the plain card');
  // Friends', a place's, waiting, turned down, taken down, not there, and not an id: all the same plain card.
  for (const what of ['friends', 'photos', 'country', 'pending', 'rejected', 'removed']) {
    assert.ok((await pic(w[what])).equals(plain), what);
    const page = await (await get('/p/' + w[what])).text(), body = (await q('select body, opt_a, opt_b from public.posts where id = $1', [w[what]]))[0];
    for (const words of [body.body, ...body.body.split(/\s+/).filter(x => x.length > 4), body.opt_a, body.opt_b].filter(Boolean))
      assert.ok(!page.includes(words), `${what}: "${words}" is not in its page`);
    assert.equal(tagsIn(page)['og:image'], `${SERVED}/api/og?p=${w[what]}`, `${what}: the picture's address is only its id`);
  }
  for (const id of ['987654321', '0', 'abc', '', '1e5', '-4', "1' or 1=1"]) assert.ok((await pic(id)).equals(plain), `id ${JSON.stringify(id)}`);
  // The words never come from the address: whatever else it carries, the picture is the database's.
  assert.ok((await pic(w.friends + '&text=Hacked&a=Yes&b=No&color=1')).equals(plain), 'words in the address are ignored');
  assert.ok((await (await get(`/api/og?p=${w.world}&text=Hacked`)).arrayBuffer()).byteLength === world.length);
  // The page itself still never asks the database: only the picture does, and only with the id.
  fake.calls.length = 0;
  await get('/p/' + w.friends); await get('/p/' + w.world);
  assert.deepEqual(fake.calls, [], 'the post pages asked the database nothing');
  await pic(w.world);
  assert.deepEqual(fake.calls, ['POST /rest/v1/rpc/get_post_preview']);
});

test('caches: a post\'s page and picture are kept an hour at most, a day\'s a week as before', async () => {
  for (const path of ['/p/' + w.world, '/p/' + w.friends, '/api/og?p=' + w.world, '/api/og?p=' + w.friends, '/api/og?p=987654321'])
    assert.equal((await get(path)).headers.get('cache-control'), 'public, max-age=600, s-maxage=3600', path);
  for (const path of ['/q/' + today, '/api/og?d=' + today])
    assert.equal((await get(path)).headers.get('cache-control'), 'public, max-age=3600, s-maxage=604800, stale-while-revalidate=86400', path);
});

test('when the database is down, too slow or has no get_post_preview yet: the plain card, kept only a few minutes, never an error', async () => {
  const plain = Buffer.from(await og.drawPlain('post')), short = 'public, max-age=60, s-maxage=300';
  const check = async why => {
    const r = await get('/api/og?p=' + w.world), b = Buffer.from(await r.arrayBuffer());
    assert.deepEqual([r.status, r.headers.get('content-type'), r.headers.get('cache-control')], [200, 'image/png', short], why);
    assert.ok(b.equals(plain), why);
  };
  fake.setOffline(true);
  try { await check('database down'); } finally { fake.setOffline(false); }
  // An older setup.sql, before get_post_preview (the live database until it's run there).
  await q('alter function public.get_post_preview(bigint) rename to get_post_preview_later');
  try { await check('no get_post_preview yet'); } finally { await q('alter function public.get_post_preview_later(bigint) rename to get_post_preview'); }
  // Too slow: after 5 seconds it stops waiting.
  const hang = http.createServer(() => {}); await new Promise(r => hang.listen(8098, r));
  process.env.VITE_SUPABASE_URL = 'http://localhost:8098';
  const t0 = Date.now();
  try { await check('database too slow'); } finally { process.env.VITE_SUPABASE_URL = fake.url; hang.closeAllConnections(); hang.close(); }
  const took = Date.now() - t0;
  assert.ok(took >= 4900 && took < 8000, `waited ${took} ms`);
  // And back to normal.
  const r = await get('/api/og?p=' + w.world);
  assert.equal(r.headers.get('cache-control'), 'public, max-age=600, s-maxage=3600');
  assert.ok(!Buffer.from(await r.arrayBuffer()).equals(plain));
});

test("the day's picture is unchanged: the same bytes as before posts had pictures", async () => {
  // Drawn by api/og.js on main before this change (c418fe9), for these three questions.
  const BEFORE = [
    [{ n: 0, text: 'Would you rather be able to fly or be invisible?', answers: ['Fly', 'Invisible'] }, 'ff4110c766a14346a3a38033cb24e3167352d049583f0967bd9bf43d52d46d27'],
    [{ n: 41, text: 'If you could erase one invention from history, which would make the world better: social media, nuclear weapons, or cars?', answers: ['Social media', 'Nuclear weapons', 'Cars'] }, '28f695d9c36063eca4391a204bc33c741cac75eca1d0af3bccd8413c3bd1927a'],
    [{ n: 99, text: 'Pineapple on pizza?', answers: ['Yes', 'No', 'Only at 2 AM', 'Never'] }, '600014c54cfcb99196f55cf1c4c2619ad2303d3f73f156d2c6c6b5dbad100d34']
  ];
  for (const [question, hash] of BEFORE) assert.equal(sha(Buffer.from(await og.draw(question))), hash, question.text);
});

test('og/verd.png is what api/og.js draws, and the build serves it; a preview keeps the live address in its tags, never its own', async () => {
  execFileSync(process.execPath, [join(ROOT, 'tools/make-og.mjs'), '--check'], { stdio: 'pipe' });
  const png = readFileSync(join(ROOT, 'og/verd.png'));
  assert.deepEqual(pngSize(png), [1200, 630]);
  assert.ok(readFileSync(join(dist, 'og/verd.png')).equals(png), 'in the build');
  // A preview's own address names the GitHub account and branch, so it never goes in a page; neither does Vercel's.
  const pre = readFileSync(join(preview, 'index.html'), 'utf8'), prod = readFileSync(join(dist, 'index.html'), 'utf8');
  assert.deepEqual([tagsIn(pre)['og:url'], tagsIn(pre)['og:image']], ['https://verd-nine.vercel.app/', 'https://verd-nine.vercel.app/og/verd.png']);
  for (const html of [pre, prod]) for (const own of [BRANCH, DEPLOY, 'team-name']) assert.ok(!html.includes(own), own);
});
