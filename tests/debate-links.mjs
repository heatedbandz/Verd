// Debates' links (api/d.js, routed by vercel.json): /d/<id>, /d/<id>/verdict, /q/<day>/verdict and their pictures,
// checked on the real setup.sql (a local Postgres behind fake-supabase.mjs) the way chat apps and search engines ask.
//   - an open debate's link has the whole set of preview tags, isn't indexed, and goes straight on to /debates/<id>
//   - a closed debate's verdict is a real, indexable page: the split, minds changed, top arguments, the MVP; nothing
//     private (no user ids, no emails, nothing from Friends)
//   - a daily question's verdict shows the world's split only once enough people answered, never today's
//   - pictures are 1200 by 630 PNGs under 300 KB; missing, hidden or removed debates are 404s; a database that's down
//     is a 503 kept for nobody
//
//   node --test tests/debate-links.mjs     (needs Postgres)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';
import { seedSql } from '../scripts/seed-debates.mjs';

const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_debate_links';
const SITE = 'https://verd.example.app';
const AGENTS = {
  imessage: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0',
  instagram: 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  whatsapp: 'WhatsApp/2.23.20.0 A',
  x: 'Twitterbot/1.0',
  google: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
};
const TAGS = ['og:type', 'og:site_name', 'og:url', 'og:title', 'og:description', 'og:image', 'og:image:type', 'og:image:width', 'og:image:height',
  'og:image:alt', 'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image'];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
let fake, d, vj, ids = {}, people = [], today;
const q = async (sql, args = []) => (await fake.pool.query(sql, args)).rows;
const unesc = s => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const tagsIn = html => Object.fromEntries([...html.matchAll(/<meta (?:property|name)="([^"]+)" content="([^"]*)">/g)].map(m => [m[1], unesc(m[2])]));
const pngSize = b => [b.readUInt32BE(16), b.readUInt32BE(20)];

// Vercel, as vercel.json has it: the first rewrite that matches, then api/d.js.
async function get(path, agent = AGENTS.imessage) {
  const asked = new URL(path, SITE);
  let to = asked;
  for (const r of vj.rewrites) {
    const m = new RegExp('^' + r.source.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$').exec(asked.pathname);
    if (m) { to = new URL(r.destination.replace(/:(\w+)/g, (_, k) => encodeURIComponent(m.groups[k])), SITE); break; }
  }
  assert.equal(to.pathname, '/api/d', path + ' goes to api/d.js');
  return d.GET(new Request(to, { headers: { 'user-agent': agent } }));
}

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  const setup = new pg.Pool({ connectionString: url.toString() });
  await setup.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await setup.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await setup.query(PACIFIC_ALREADY);
  await setup.query(seedSql());
  await setup.end();
  fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54398 });
  process.env.VITE_SUPABASE_URL = fake.url; process.env.VITE_SUPABASE_KEY = fake.anonKey;
  vj = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  d = await import('../api/d.js');
  today = (await q('select verd_private.today()::text as d'))[0].d;
  // Twelve people with @names and emails (which must never show), a debate they argue out, then close.
  for (let i = 0; i < 12; i++) {
    const id = randomUUID();
    await q(`insert into auth.users (id, is_anonymous, email) values ($1, false, $2)`, [id, `secret${i}@example.com`]);
    await q(`select verd_private.ensure_profile($1)`, [id]);
    await q(`update public.profiles set username = $2, born = (extract(year from now())::int - 20) * 12 where id = $1`, [id, 'debater' + i]);
    people.push(id);
  }
  const mk = async (kind, title, a, b) => (await q(`insert into public.debates (kind, title, side_a, side_b, topic, status, opens_at, closes_at)
    values ($1, $2, $3, $4, 'takes', 'open', now() - interval '25 hours', now() + interval '1 hour') returning id`, [kind, title, a, b]))[0].id;
  ids.closed = await mk('versus', 'Cats or dogs: which makes the better roommate?', 'Cats', 'Dogs');
  for (const [i, uid] of people.entries())
    await q(`insert into public.debate_votes (debate_id, user_id, side, first_side) values ($1, $2, $3, $3)`, [ids.closed, uid, i < 7 ? 0 : 1]);
  await q(`insert into public.arguments (debate_id, user_id, side, body, votes, minds_changed) values
    ($1, $2, 0, 'Cats clean themselves and never need a walk at 6 AM.', 9, 2),
    ($1, $3, 1, 'Dogs get you outside every day, which is good for you.', 7, 1),
    ($1, $4, 0, 'A cat is fine alone while you work a long shift.', 3, 0)`, [ids.closed, people[0], people[8], people[1]]);
  // Three people changed their minds: two to Cats on the first argument, one to Dogs on the second.
  await q(`insert into public.mind_changes (debate_id, user_id, argument_id, from_side)
    select $1, u, (select id from public.arguments where debate_id = $1 and user_id = $2), 1 from unnest($3::uuid[]) u`, [ids.closed, people[0], [people[5], people[6]]]);
  await q(`insert into public.mind_changes (debate_id, user_id, argument_id, from_side)
    select $1, $3, (select id from public.arguments where debate_id = $1 and user_id = $2), 0`, [ids.closed, people[8], people[9]]);
  ids.fixit = await mk('fixit', 'Lunch lines at school take half the break', null, null);
  await q(`insert into public.solutions (debate_id, user_id, body, votes, notes) values ($1, $2, 'Open a second grab-and-go line for sandwiches', 6, 'Start with one cart by the gym.')`, [ids.fixit, people[2]]);
  await q(`update public.debates set closes_at = now() - interval '1 minute' where id in ($1, $2)`, [ids.closed, ids.fixit]);
  await q(`select verd_private.job_close_debates()`);
  ids.open = await mk('debate', 'Should school start at 9 instead of 8?', 'For', 'Against');
  await q(`insert into public.debate_votes (debate_id, user_id, side, first_side) values ($1, $2, 0, 0), ($1, $3, 1, 1)`, [ids.open, people[0], people[1]]);
  ids.removed = await mk('debate', 'A debate a moderator took down', 'For', 'Against');
  await q(`update public.debates set status = 'removed' where id = $1`, [ids.removed]);
  ids.hidden = await mk('debate', 'A debate three people reported', 'For', 'Against');
  await q(`update public.debates set reports = 3 where id = $1`, [ids.hidden]);
});
after(async () => { await fake?.close(); });

test('an open debate: the whole set of preview tags for every app, not indexed, and straight on to the debate in the app', async () => {
  let first;
  for (const [app, agent] of Object.entries(AGENTS)) {
    const r = await get('/d/' + ids.open, agent), html = await r.text(), t = tagsIn(html);
    assert.equal(r.status, 200, app);
    if (!first) {
      first = t;
      for (const k of TAGS) assert.ok(t[k], `has ${k}`);
      assert.equal(t['og:url'], `${SITE}/d/${ids.open}`);
      assert.equal(t['og:image'], `${SITE}/api/d?img=${ids.open}`);
      assert.equal(t['og:title'], 'Should school start at 9 instead of 8?');
      assert.match(t['og:description'], /For or Against\? 2 votes so far\./);
      assert.match(html, /<meta name="robots" content="noindex">/);
      // The redirect script is the only script, and the page's CSP allows exactly it.
      const script = /<script>([^<]*)<\/script>/.exec(html)[1];
      assert.equal(script, `location.replace(${JSON.stringify(`${SITE}/debates/${ids.open}`)})`);
      const hash = createHash('sha256').update(script).digest('base64');
      assert.ok(r.headers.get('content-security-policy').includes(`'sha256-${hash}'`));
      assert.match(html, new RegExp(`<a class="go" href="${SITE}/debates/${ids.open}">`));
      assert.equal(r.headers.get('cache-control'), d.OPEN_CACHE);
    } else assert.deepEqual(t, first, `${app} gets the same tags`);
  }
  // An open debate's verdict address is its share page until it closes.
  const early = await (await get(`/d/${ids.open}/verdict`)).text();
  assert.match(early, /noindex/); assert.doesNotMatch(early, /The verdict/);
});

test("a closed debate's verdict: an indexable page with the split, minds changed, top arguments and MVP, and nothing private", async () => {
  const r = await get(`/d/${ids.closed}/verdict`, AGENTS.google), html = await r.text(), t = tagsIn(html);
  assert.equal(r.status, 200);
  assert.match(html, /<meta name="robots" content="index, follow">/);
  assert.match(html, new RegExp(`<link rel="canonical" href="${SITE}/d/${ids.closed}/verdict">`));
  assert.equal(t['og:image'], `${SITE}/api/d?img=${ids.closed}&v=1`);
  assert.match(html, /58% Cats/); assert.match(html, /42% Dogs/);
  assert.match(html, /Cats wins, 58% · 12 votes · 3 minds changed/);
  assert.match(html, /Cats clean themselves and never need a walk at 6 AM\./);
  assert.match(html, /Dogs get you outside every day/); assert.match(html, /7 upvotes · changed 1 mind</);
  assert.match(html, /MVP: @debater0, who changed 2 minds\./);
  const ld = JSON.parse(/<script type="application\/ld\+json">([^<]*)<\/script>/.exec(html)[1]);
  assert.equal(ld['@type'], 'DiscussionForumPosting'); assert.equal(ld.interactionStatistic.userInteractionCount, 12);
  // No user ids, emails or script beyond the structured data; a verdict is kept a day.
  assert.doesNotMatch(html, UUID); assert.doesNotMatch(html, /@example\.com|secret\d/);
  assert.equal([...html.matchAll(/<script/g)].length, 1);
  assert.equal(r.headers.get('cache-control'), d.CLOSED_CACHE);
  assert.doesNotMatch(r.headers.get('content-security-policy'), /script-src/);
  // A closed debate's own link still goes to the app.
  assert.match(await (await get('/d/' + ids.closed)).text(), new RegExp(`/debates/${ids.closed}`));
  // A Fix-it's verdict leads with its best fix and its notes.
  const fix = await (await get(`/d/${ids.fixit}/verdict`)).text();
  assert.match(fix, /Best fix: Open a second grab-and-go line for sandwiches/);
  assert.match(fix, /Start with one cart by the gym\./);
  assert.doesNotMatch(fix, UUID);
});

test('pictures: 1200 by 630 PNGs under 300 KB for an open debate, a verdict, a Fix-it and the longest title', async () => {
  const sizes = {};
  for (const [what, path] of [['open', `/api/d?img=${ids.open}`], ['verdict', `/api/d?img=${ids.closed}&v=1`], ['fixit', `/api/d?img=${ids.fixit}&v=1`]]) {
    const r = await d.GET(new Request(SITE + path)), b = Buffer.from(await r.arrayBuffer());
    assert.equal(r.status, 200, what); assert.equal(r.headers.get('content-type'), 'image/png');
    assert.deepEqual(pngSize(b), [1200, 630], what); assert.ok(b.length < 300 * 1024, `${what}: ${b.length}`);
    sizes[what] = b.length;
  }
  const longest = await d.picture({ kind: 'versus', title: 'W'.repeat(120), side_a: 'W'.repeat(40), side_b: 'M'.repeat(40), counts: { a: 5, b: 7 },
    verdict: { a: 5, b: 7, total: 12, minds: 3, top: [{ body: 'W'.repeat(280), side: 0 }] } }, true);
  assert.deepEqual(pngSize(Buffer.from(longest)), [1200, 630]); sizes.longest = longest.length;
  console.log('# picture sizes: ' + JSON.stringify(sizes));
});

test("a daily question's verdict: the world's split once enough answered, never today's, and nothing for a missing day", async () => {
  const day = (await q(`select (verd_private.today() - 1)::text as d`))[0].d;
  // Thirty answers yesterday (more than the minimum), none for the day before.
  for (let i = 0; i < 30; i++) {
    const id = randomUUID();
    await q(`insert into auth.users (id, is_anonymous) values ($1, true)`, [id]);
    await q(`insert into public.votes (user_id, day, choice, country) values ($1, $2, $3, 'US')`, [id, day, i % 3 === 0 ? 1 : 0]);
  }
  const r = await get(`/q/${day}/verdict`, AGENTS.google), html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /index, follow/); assert.match(html, /30 people answered\./); assert.match(html, /<strong>67%<\/strong>/);
  assert.equal(tagsIn(html)['og:image'], `${SITE}/api/og?d=${day}`);
  assert.doesNotMatch(html, UUID);
  const before = (await q(`select (verd_private.today() - 2)::text as d`))[0].d;
  assert.match(await (await get(`/q/${before}/verdict`)).text(), /Nobody answered this one\./);
  assert.equal((await get(`/q/${today}/verdict`)).status, 404, "today's is still open");
  assert.equal((await get(`/q/2026-02-30/verdict`)).status, 404, 'not a day');
});

test("missing, removed and hidden debates are 404s, bad ids never reach the database, and a database that's down is a short 503", async () => {
  for (const id of [ids.removed, ids.hidden, 987654321])
    for (const path of [`/d/${id}`, `/d/${id}/verdict`]) assert.equal((await get(path)).status, 404, path);
  assert.equal((await d.GET(new Request(`${SITE}/api/d?img=${ids.removed}`))).status, 404);
  fake.calls.length = 0;
  for (const id of ['0', 'abc', '-4', "1' or 1=1", '1e5']) assert.equal((await d.GET(new Request(`${SITE}/api/d?id=${encodeURIComponent(id)}`))).status, 404, id);
  assert.deepEqual(fake.calls, [], 'bad ids ask the database nothing');
  fake.setOffline(true);
  try {
    const r = await get('/d/' + ids.open);
    assert.equal(r.status, 503); assert.equal(r.headers.get('cache-control'), 'no-store');
  } finally { fake.setOffline(false); }
});
