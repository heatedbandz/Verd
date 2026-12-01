// Sharing a post, driven in Chromium on an iPhone-sized page against fake-supabase.mjs, which runs the real setup.sql
// on a local Postgres. The Share button on every post that's up (none on one waiting for review); the picture it hands
// the share sheet (the post's colour, place, question and answers, on its own photos, never the votes or who wrote
// it); your own posts going with your invite link and "Add me on Verd" on the picture, anyone else's with just the
// post's link (Heaton, 2026-12-01); a computer with no share sheet; the /p/<id> page that chat apps read; and a
// post's link opening that post, for a friend, for someone who can't see it, and for someone joining from your link.
//
//   node --test tests/e2e-share.mjs     (needs Postgres and Playwright)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';
import { serveSite, pointAt } from './serve.mjs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_e2e_share';
const PORT = 8092, SITE = `http://localhost:${PORT}`, APP = SITE + '/verd/', SHOWN = `localhost:${PORT}/verd`;
const DATA = JSON.parse(/id="verd-data">([\s\S]*?)<\/script>/.exec(readFileSync(new URL('../index.html', import.meta.url), 'utf8'))[1]);
let fake, siteServer, browser, w;

const yearsAgo = (k, m = '01') => (new Date().getUTCFullYear() - k) + '-' + m;
const q = async (sql, args = []) => (await fake.pool.query(sql, args)).rows;

// A database function called as a signed-in person, the way the app calls it.
async function call(uid, fn, args = []) {
  const c = await fake.pool.connect();
  try {
    await c.query('begin'); await c.query('set local role authenticated');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated' })]);
    const r = await c.query(`select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) as r`, args);
    await c.query('commit'); return r.rows[0].r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
// Someone with a Google account, a name and the month they were born (16 years ago: old enough for photo posts).
let seq = 0;
async function person(name) {
  const id = (await q("insert into auth.users (id, is_anonymous, email) values (gen_random_uuid(), false, $1) returning id", ['s' + (++seq) + '@verd.test']))[0].id;
  const code = (await call(id, 'my_profile')).code;
  await call(id, 'set_my_name', [name]); await call(id, 'set_birth', [new Date().getUTCFullYear() - 16, 4]);
  return { id, code, name };
}
// A post that's up (or waiting), in colour number `color`, with its photos.
async function post(uid, body, { scope = 'world', status = 'approved', color = 3, a = null, b = null, pics = [] } = {}) {
  const id = (await q(`insert into public.posts (user_id, body, scope, status, country, color, opt_a, opt_b, photos, reviewed_at)
    values ($1, $2, $3, $4, 'US', $5, $6, $7, $8, $9) returning id`, [uid, body, scope, status, color, a, b, pics.length, status === 'approved' ? new Date() : null]))[0].id;
  for (const [n, jpeg] of pics.entries()) await q('insert into public.post_photos (post_id, n, jpeg) values ($1, $2, $3)', [id, n, jpeg]);
  return String(id);
}
// The photos: plain colours, so the picture can be checked for them.
const RGB = { red: [214, 40, 40], blue: [40, 80, 214], green: [40, 160, 70], amber: [224, 160, 40], purple: [140, 50, 220] };
async function photos() {
  const p = await browser.newPage(), out = {};
  for (const [k, c] of Object.entries(RGB))
    out[k] = Buffer.from((await p.evaluate(c => { const cv = document.createElement('canvas'); cv.width = 300; cv.height = 400;
      const g = cv.getContext('2d'); g.fillStyle = c; g.fillRect(0, 0, 300, 400); return cv.toDataURL('image/jpeg', .92); }, `rgb(${c.join(',')})`)).split(',')[1], 'base64');
  await p.close(); return out;
}

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  const setup = new pg.Pool({ connectionString: url.toString() });
  await setup.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await setup.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await setup.query(PACIFIC_ALREADY);
  await setup.end();
  fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54391 });
  siteServer = await serveSite(PORT);
  browser = await chromium.launch();
  // Jordan (the phone in most tests) and River are friends both ways. Sam is nobody to them.
  w = { me: await person('Jordan'), river: await person('River'), sam: await person('Sam') };
  await call(w.me.id, 'add_friend', [w.river.code]); await call(w.river.id, 'add_friend', [w.me.code]);
  const pic = await photos();
  w.text = await post(w.me.id, 'Lamborghini or Ferrari?', { color: 1, a: 'Lamborghini', b: 'Ferrari' });
  w.duo = await post(w.me.id, 'Which one?', { scope: 'friends', color: 4, pics: [pic.red, pic.blue] });
  w.solo = await post(w.me.id, 'Should I get this haircut?', { scope: 'friends', pics: [pic.green] });
  w.pending = await post(w.me.id, 'Is cereal a soup?', { status: 'pending' });
  w.friend = await post(w.river.id, 'Which fit for Friday?', { scope: 'friends', color: 7, pics: [pic.amber, pic.purple] });
  w.country = await post(w.sam.id, 'Should school start at 9 AM?', { scope: 'country', color: 5 });
  // Votes on Jordan's question, so there is a split that the picture must not show.
  for (const [u, v] of [[w.river, 1], [w.sam, -1]]) await q('insert into public.post_votes (post_id, user_id, v) values ($1, $2, $3)', [w.text, u.id, v]);
});
after(async () => { await browser?.close(); siteServer?.close(); await fake?.close(); });

// A phone: signed in as `who` (or nobody). sheet: the phone's own share sheet, which keeps what Verd hands it in
// window.__shared; without one (a computer) there's none. Every word drawn on a picture is kept in window.__drawn and
// every photo in window.__photos; every toast in window.__toasts.
// pages: as the Vercel build runs it, where /q/<day> and /p/<id> exist and draw their own preview pictures.
// ga: with Google Analytics on (a stand-in), so what's tracked can be read from window.dataLayer.
async function page(who, { path = '', init = {}, sheet = true, pages = false, ga = false } = {}) {
  const ctx = await browser.newContext({ ...devices['iPhone 14'], locale: 'en-US', timezoneId: 'America/Los_Angeles', serviceWorkers: 'block' });
  await ctx.route('**/app.js', async route => { const r = await route.fetch(); let js = pointAt(await r.text(), fake.url, fake.anonKey);
    for (const [on, from, to] of [[pages, 'sharePages: ENV.VITE_SHARE_PAGES === "1"', 'sharePages: true'], [ga, 'gaId: ENV.VITE_GA_ID || ""', 'gaId: "G-TEST1234"']])
      if (on){ if (!js.includes(from)) throw new Error('app.js has no ' + from); js = js.replace(from, to); }
    await route.fulfill({ response: r, body: js }); });
  if (ga) await ctx.route('https://www.googletagmanager.com/**', r => r.fulfill({ contentType: 'text/javascript', body: 'window.__gtagLoaded = true;' }));
  const signedIn = who ? { es_sb: fake.sessionFor(who.id, false), es_myName: JSON.stringify(who.name), es_nameSent: JSON.stringify(who.name) } : {};
  await ctx.addInitScript(([items, sheet]) => {
    if (!sessionStorage.getItem('seeded')) { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); }
    window.__shared = []; window.__drawn = []; window.__photos = []; window.__toasts = [];
    if (sheet) { navigator.canShare = d => !!(d && d.files && d.files.length); navigator.share = d => { window.__shared.push(d); return Promise.resolve(); }; }
    else for (const k of ['share', 'canShare']) Object.defineProperty(Navigator.prototype, k, { value: undefined, configurable: true });
    const C = CanvasRenderingContext2D.prototype, fill = C.fillText, draw = C.drawImage;
    C.fillText = function (t, ...rest) { window.__drawn.push(String(t)); return fill.call(this, t, ...rest); };
    C.drawImage = function (im, ...rest) { if (im && im.src) window.__photos.push(im.src.slice(0, 23)); return draw.call(this, im, ...rest); };
    document.addEventListener('DOMContentLoaded', () => { const t = document.getElementById('toast');
      if (t) new MutationObserver(() => window.__toasts.push(t.textContent)).observe(t, { childList: true, characterData: true, subtree: true }); });
  }, [{ es_born: JSON.stringify(yearsAgo(16, '04')), es_country: '"US"', es_stats: '"yes"', es_imported: 'true', ...signedIn, ...init }, sheet]);
  const p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(APP + path); await p.waitForSelector('.slide[data-id=daily] .ans'); await p.waitForTimeout(600);
  return { p, ctx, errors };
}
const slide = id => `.slide[data-id="p${id}"]`;
const shareBtn = id => slide(id) + ' .iact[aria-label="Share"]';
const tab = (p, name) => p.click(`#scopes .scope:text-is("${name}")`);
// The slide the feed is showing.
const showing = p => p.evaluate(() => { const f = document.getElementById('feed'), s = f.children[Math.round(f.scrollTop / f.clientHeight)]; return s && s.dataset.id; });
const photosIn = (p, id, n) => p.waitForFunction(([id, n]) => document.querySelectorAll(`.slide[data-id="p${id}"] img[src^="data:image/jpeg"]`).length === n, [id, n], { timeout: 6000 });
// Tap Share on a post: what the share sheet got, the words and photos drawn on the picture, and the picture itself
// (its size and the colour at the points asked for).
async function share(p, id, points = []) {
  await p.evaluate(() => { window.__drawn = []; window.__photos = []; });
  const before = await p.evaluate(() => window.__shared.length);
  await p.click(shareBtn(id));
  await p.waitForFunction(n => window.__shared.length > n, before, { timeout: 4000 });
  return p.evaluate(async points => {
    const d = window.__shared.at(-1), f = d.files && d.files[0];
    let pic = null;
    if (f) { const bmp = await createImageBitmap(f), c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d'); g.drawImage(bmp, 0, 0);
      pic = { name: f.name, type: f.type, w: bmp.width, h: bmp.height, at: points.map(([x, y]) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3))) }; }
    return { keys: Object.keys(d).sort(), text: d.text, url: d.url, title: d.title, files: d.files ? d.files.length : 0, pic, drawn: window.__drawn.slice(), photos: window.__photos.slice() };
  }, points);
}
const near = (got, want, by, what) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= by), `${what}: ${got} is not ${want}`);
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
// The bottom right corner of a picture is the end of its post's colour.
const CORNER = [1040, 1300], colourEnd = n => hex(DATA.colors[n][1]);

test('your own posts: a Share button, a picture with your code to add you, and your invite link', async () => {
  fake.calls.length = 0;
  const { p, ctx, errors } = await page(w.me);
  // Signed in, Verd opens on Friends: your photo posts are there. Their photos load first.
  await photosIn(p, w.duo, 2); await photosIn(p, w.solo, 1);
  // Your invite link is fetched ahead of time, so the share sheet opens in the same tap.
  for (let i = 0; i < 40 && !fake.calls.includes('POST /rest/v1/rpc/my_invite'); i++) await p.waitForTimeout(100);
  await p.waitForTimeout(400);
  const tok = (await q('select token from public.invites where user_id = $1', [w.me.id]))[0].token;
  const invite = `#i=${tok}&f=${w.me.code}&n=Jordan`;

  // Two photos: side by side under the question, This one and That one on them.
  const duo = await share(p, w.duo, [[300, 700], [780, 700], CORNER]);
  assert.deepEqual(duo.keys, ['files', 'text'], 'the picture and the words, in one go');
  assert.equal(duo.text, `Which one?\nThis one or that one? Vote on Verd and add me while you're there\n${APP}?p=${w.duo}${invite}`);
  assert.deepEqual([duo.pic.name, duo.pic.type, duo.pic.w, duo.pic.h], ['verd-post.png', 'image/png', 1080, 1350]);
  near(duo.pic.at[0], RGB.red, 24, 'the first photo'); near(duo.pic.at[1], RGB.blue, 24, 'the second photo');
  near(duo.pic.at[2], colourEnd(4), 4, "the post's own colour");
  assert.deepEqual(duo.photos, ['data:image/jpeg;base64,', 'data:image/jpeg;base64,']);
  assert.deepEqual(duo.drawn, ["What's the Verd?", 'Friends', 'Which one?', 'This one', 'That one', `Pick one at ${SHOWN}`, `Add me on Verd: ${w.me.code}`]);

  // One photo fills the picture, with Yes and No under the question.
  const solo = await share(p, w.solo, [[540, 480]]);
  assert.equal(solo.text, `Should I get this haircut?\nVote on Verd and add me while you're there\n${APP}?p=${w.solo}${invite}`);
  near(solo.pic.at[0], RGB.green, 24, 'the photo');
  assert.equal(solo.photos.length, 1);
  assert.match(solo.drawn.join(' '), /Should I get this haircut\? Yes No Vote at /);
  assert.equal(solo.drawn.at(-1), `Add me on Verd: ${w.me.code}`);

  // Words only, on World: its own two answers, and never the split (one each so far) or who wrote it.
  await tab(p, 'World'); await p.waitForSelector(shareBtn(w.text));
  const text = await share(p, w.text, [CORNER]);
  assert.equal(text.text, `Lamborghini or Ferrari?\nVote on Verd and add me while you're there\n${APP}?p=${w.text}${invite}`);
  near(text.pic.at[0], colourEnd(1), 4, "the post's own colour");
  assert.equal(text.photos.length, 0);
  assert.deepEqual(text.drawn.slice(0, 2), ["What's the Verd?", 'World']);
  assert.match(text.drawn.join(' '), /Lamborghini or Ferrari\? Vote, then see how everyone split\. Lamborghini Ferrari Vote at localhost:\d+\/verd Add me on Verd: [A-Z2-9]{6}$/);
  for (const all of [duo, solo, text]) assert.ok(!all.drawn.some(t => /%|\bvotes?\b|\d+ people|Jordan|River|Sam|@/.test(t)), all.drawn.join(' | '));

  // A post waiting for review can't be shared yet; it still has its bin.
  assert.equal(await p.$(shareBtn(w.pending)), null);
  assert.ok(await p.$(slide(w.pending) + ' .iact[aria-label="Delete your post"]'));
  // And nothing about this went anywhere but the share sheet: the invite link was made once, and nothing else was sent.
  assert.equal(fake.calls.filter(c => c === 'POST /rest/v1/rpc/my_invite').length, 1);
  assert.deepEqual(errors, []); await ctx.close();
});

test("anyone else's post: the same picture, with a friend's photos, and just the post's link: no invite, no code", async () => {
  const { p, ctx, errors } = await page(w.me);
  // River's photos, on Friends.
  await photosIn(p, w.friend, 2);
  const f = await share(p, w.friend, [[300, 700], [780, 700], CORNER]);
  assert.equal(f.text, `Which fit for Friday?\nThis one or that one? Vote on Verd\n${APP}?p=${w.friend}`);
  near(f.pic.at[0], RGB.amber, 24, "River's first photo"); near(f.pic.at[1], RGB.purple, 24, "River's second photo");
  near(f.pic.at[2], colourEnd(7), 4, "the post's own colour");
  assert.equal(f.photos.length, 2);
  assert.equal(f.drawn.at(-1), `Pick one at ${SHOWN}`, 'nothing under it: no code');
  // Sam's debate on Country (United States), Report and all.
  await tab(p, 'Country'); await p.waitForSelector(shareBtn(w.country));
  assert.ok(await p.$(slide(w.country) + ' .iact[aria-label="Report"]'));
  const c = await share(p, w.country, [CORNER]);
  assert.equal(c.text, `Should school start at 9 AM?\nVote on Verd\n${APP}?p=${w.country}`);
  near(c.pic.at[0], colourEnd(5), 4, "the post's own colour");
  assert.deepEqual(c.drawn.slice(0, 2), ["What's the Verd?", 'United States']);
  assert.match(c.drawn.join(' '), /Should school start at 9 AM\? Vote, then see how everyone split\. Yes No Vote at localhost:\d+\/verd$/);
  for (const all of [f, c]) {
    assert.ok(!all.drawn.some(t => /Add me|River|Sam|Jordan|@/.test(t) || t.includes(w.me.code)), all.drawn.join(' | '));
    assert.ok(!all.text.includes('#') && !all.text.includes(w.me.code), 'no invite and no code: ' + all.text);
  }
  assert.deepEqual(errors, []); await ctx.close();
});

test('no share sheet (a computer): the picture is saved and the words are copied', async () => {
  const { p, ctx, errors } = await page(w.me, { sheet: false });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: SITE });
  await photosIn(p, w.friend, 2);
  const [file] = await Promise.all([p.waitForEvent('download'), p.click(shareBtn(w.friend))]);
  assert.equal(file.suggestedFilename(), 'verd-post.png');
  const png = readFileSync(await file.path());
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1080, 1350]);
  await p.waitForFunction(() => /Picture saved\. The text is copied too\./.test(document.getElementById('toast').textContent), null, { timeout: 3000 });
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), `Which fit for Friday?\nThis one or that one? Vote on Verd\n${APP}?p=${w.friend}`);
  assert.deepEqual(errors, []); await ctx.close();
});

// ---------- One link, one picture (Heaton, 2026-12-01) ----------
// On Vercel every Verd link has its own large preview picture (api/og.js), so Share hands the share sheet the words and
// the link and nothing else: a picture as well made chat apps show two. Save card is there for the picture alone.
const saveBtn = id => slide(id) + ' .iact[aria-label="Save card"]';
const tracked = p => p.evaluate(() => (window.dataLayer || []).map(a => Array.from(a)).filter(a => a[0] === 'event' && a[1] === 'share_clicked').map(a => a[2].what));
// Answer today's question (and the guess after it), so the day's Share and Save card show.
async function answerToday(p) {
  await p.click('#scopes .scope:text-is("World")').catch(() => {});
  await p.click('.slide[data-id=daily] .ans >> nth=0');
  const g = await p.waitForSelector('[data-guess]', { timeout: 1500 }).catch(() => null); if (g) await g.click();
  await p.waitForSelector('.slide[data-id=daily] .iact[aria-label="Save card"]', { timeout: 5000 });
}
// Tap something that hands the share sheet a picture alone: what it got, and the picture's name and size.
async function sheetGets(p, sel) {
  const before = await p.evaluate(() => window.__shared.length);
  await p.click(sel);
  await p.waitForFunction(n => window.__shared.length > n, before, { timeout: 4000 });
  return p.evaluate(async () => { const d = window.__shared.at(-1), f = d.files && d.files[0], bmp = f && await createImageBitmap(f);
    return { keys: Object.keys(d).sort(), files: d.files ? d.files.length : 0, name: f && f.name, type: f && f.type, w: bmp && bmp.width, h: bmp && bmp.height }; });
}

test('on Vercel, where links have their own picture: Share hands over the words and the link and no picture; Save card the picture alone', async () => {
  const { p, ctx, errors } = await page(w.me, { pages: true, ga: true });
  await p.waitForFunction(() => window.__gtagLoaded, null, { timeout: 4000 });
  for (let i = 0; i < 40 && !fake.calls.includes('POST /rest/v1/rpc/my_invite'); i++) await p.waitForTimeout(100);
  await p.waitForTimeout(400);
  const tok = (await q('select token from public.invites where user_id = $1', [w.me.id]))[0].token;
  const invite = `#i=${tok}&f=${w.me.code}&n=Jordan`;

  // Your photo post: the words, and its link with your invite. Nothing drawn, nothing attached, no photos waited for.
  await photosIn(p, w.duo, 2);
  const duo = await share(p, w.duo);
  assert.deepEqual(duo.keys, ['text', 'title', 'url'], 'the words and the link, no picture');
  assert.equal(duo.title, "What's the Verd?");
  assert.equal(duo.text, "Which one?\nThis one or that one? Vote on Verd and add me while you're there", 'the link is not in the words');
  assert.equal(duo.url, `${APP}p/${w.duo}${invite}`);
  assert.deepEqual([duo.files, duo.drawn, duo.photos], [0, [], []], 'no picture made');
  // Someone else's post: just its link, as before.
  const f = await share(p, w.friend);
  assert.deepEqual([f.keys, f.text, f.url], [['text', 'title', 'url'], 'Which fit for Friday?\nThis one or that one? Vote on Verd', `${APP}p/${w.friend}`]);

  // Save card: the post's picture alone, for a story, with your photos on it.
  await p.evaluate(() => { window.__drawn = []; window.__photos = []; });
  const saved = await sheetGets(p, saveBtn(w.duo));
  assert.deepEqual(saved, { keys: ['files'], files: 1, name: 'verd-post.png', type: 'image/png', w: 1080, h: 1350 });
  assert.deepEqual(await p.evaluate(() => window.__drawn.slice(0, 3)), ["What's the Verd?", 'Friends', 'Which one?']);
  assert.equal((await p.evaluate(() => window.__photos)).length, 2);
  // Only on posts that are up, like Share.
  await tab(p, 'World'); await p.waitForSelector(shareBtn(w.text));
  assert.ok(await p.$(saveBtn(w.text)));
  assert.equal(await p.$(saveBtn(w.pending)), null);

  // Today's question: its /q/ link with your friend code, the words without it.
  await answerToday(p);
  const day = (await q('select verd_private.today()::text as d'))[0].d;
  const before = await p.evaluate(() => window.__shared.length);
  await p.click('.slide[data-id=daily] .iact[aria-label="Share"]');
  await p.waitForFunction(n => window.__shared.length > n, before, { timeout: 4000 });
  const daily = await p.evaluate(() => window.__shared.at(-1));
  assert.deepEqual(Object.keys(daily).sort(), ['text', 'title', 'url']);
  assert.match(daily.text, /^Verd No\. \d+: .+\n.+ \(No peeking before you answer\.\)$/);
  assert.ok(!daily.text.includes('http'), daily.text);
  assert.equal(daily.url, `${APP}q/${day}#f=${w.me.code}&n=Jordan`);
  const card = await sheetGets(p, '.slide[data-id=daily] .iact[aria-label="Save card"]');
  assert.deepEqual([card.keys, card.type, card.w, card.h], [['files'], 'image/png', 1080, 1350]);
  assert.match(card.name, /^verd-\d+\.png$/);

  // Tracked as before, and Save card as save_card.
  assert.deepEqual(await tracked(p), ['own_post', 'post', 'save_card', 'daily', 'save_card']);
  assert.deepEqual(errors, []); await ctx.close();
});

test('on Vercel with no share sheet (a computer): Share copies the words with the link alone on the last line; Save card saves the picture', async () => {
  const { p, ctx, errors } = await page(w.me, { pages: true, sheet: false });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: SITE });
  await photosIn(p, w.friend, 2);
  await p.click(shareBtn(w.friend));
  await p.waitForFunction(() => /Copied\. Paste it in your group chat\./.test(document.getElementById('toast').textContent), null, { timeout: 3000 });
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), `Which fit for Friday?\nThis one or that one? Vote on Verd\n${APP}p/${w.friend}`);
  const [file] = await Promise.all([p.waitForEvent('download'), p.click(saveBtn(w.friend))]);
  assert.equal(file.suggestedFilename(), 'verd-post.png');
  const png = readFileSync(await file.path());
  assert.deepEqual([png.toString('ascii', 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)], ['PNG', 1080, 1350]);
  await p.waitForFunction(() => /Picture saved\./.test(document.getElementById('toast').textContent), null, { timeout: 3000 });
  assert.deepEqual(errors, []); await ctx.close();
});

test('without share pages (a copy with no /p/ or /q/ pages): Share still hands over the picture, and Save card is beside it', async () => {
  const { p, ctx, errors } = await page(w.me);
  await tab(p, 'World'); await p.waitForSelector(shareBtn(w.text));
  const text = await share(p, w.text);
  assert.deepEqual([text.keys, text.files], [['files', 'text'], 1], 'the picture is the only preview there, so it goes along');
  const saved = await sheetGets(p, saveBtn(w.text));
  assert.deepEqual([saved.keys, saved.name, saved.w, saved.h], [['files'], 'verd-post.png', 1080, 1350]);
  // The buttons: Share with its word, Save card as an icon beside it, then Report or the bin, in that order.
  assert.deepEqual(await p.$$eval(slide(w.text) + ' .sacts .iact', b => b.map(x => x.getAttribute('aria-label'))), ['Comments', 'Share', 'Save card', 'Delete your post']);
  assert.deepEqual(errors, []); await ctx.close();
});

test('a post\'s page for chat apps (/p/<id>): a plain "Vote on Verd", never the post, then on to the post in Verd', async () => {
  const postPage = await import('../api/post.js');
  const at = id => postPage.GET(new Request('https://verd.example/api/post?id=' + encodeURIComponent(id)));
  const r = await at(w.duo), html = await r.text();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8');
  for (const tag of ['<title>Vote on Verd</title>', '<meta property="og:title" content="Vote on Verd">', '<meta name="robots" content="noindex">',
    `<meta property="og:url" content="https://verd.example/p/${w.duo}">`, `<meta property="og:image" content="https://verd.example/api/og?p=${w.duo}">`,
    '<meta name="twitter:card" content="summary_large_image">', `<a href="https://verd.example/?p=${w.duo}">Open Verd</a>`])
    assert.ok(html.includes(tag), tag);
  // Ids are easy to guess and this one is for Jordan's friends: the page never asks the database, so it says
  // nothing about the post (not even whether it's there) and is the same page for every id.
  for (const words of ['Which one', 'This one', 'Jordan', 'Friends', w.me.code, 'data:image']) assert.ok(!html.includes(words), words);
  const none = await at('987654321');
  assert.equal(none.status, 200);
  assert.equal((await none.text()).replaceAll('987654321', w.duo), html);
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  assert.equal(script, `location.replace("https://verd.example/?p=${w.duo}"+location.hash)`);
  assert.ok(r.headers.get('content-security-policy').includes(`script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'`), 'only that script may run');
  assert.match(r.headers.get('cache-control'), /s-maxage=3600$/);
  for (const bad of ['', '0', '012', 'abc', '1e5', '-4', '4.5', '1234567890123456789', '12;drop']) assert.equal((await at(bad)).status, 404, 'id ' + bad);
  // Opened in a browser, its one script runs under its own rules and goes on to Verd, the invite with it.
  const ctx = await browser.newContext(), b = await ctx.newPage(), errors = [];
  b.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await ctx.route('https://verd.example/**', async route => {
    const u = new URL(route.request().url());
    if (!u.pathname.startsWith('/p/')) return route.fulfill({ contentType: 'text/html', body: '<p>Verd</p>' });
    const res = await postPage.GET(new Request('https://verd.example/api/post?id=' + u.pathname.slice(3)));
    return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
  });
  const inv = `#i=${'ab'.repeat(16)}&f=${w.me.code}&n=Jordan`;
  await b.goto(`https://verd.example/p/${w.duo}${inv}`);
  await b.waitForURL(/\?p=/, { timeout: 4000 });
  assert.equal(b.url(), `https://verd.example/?p=${w.duo}${inv}`);
  assert.deepEqual(errors, [], 'nothing blocked'); await ctx.close();
  // vercel.json sends /p/<id> here, and the site's own headers leave the page's alone (like /q/<day>).
  const vj = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.ok(vj.rewrites.some(x => x.source === '/p/:id' && x.destination === '/api/post?id=:id'));
  const site = new RegExp('^' + vj.headers.find(h => h.headers.some(x => x.key === 'X-Frame-Options')).source + '$');
  assert.ok(!site.test('/p/' + w.duo) && !site.test('/q/2026-12-01') && site.test('/') && site.test('/photos.png'));
});

test("a post's link opens that post on its own tab, and comes off the address; one you can't see says so", async () => {
  // River, on a phone that hasn't loaded River's friends yet: Jordan's photo post opens once they have.
  const r = await page(w.river, { path: `?p=${w.duo}` });
  await r.p.waitForFunction(id => { const f = document.getElementById('feed'), s = f.children[Math.round(f.scrollTop / f.clientHeight)]; return s && s.dataset.id === 'p' + id; }, w.duo, { timeout: 6000 });
  assert.equal(await r.p.innerText('#scopes .scope.on'), 'Friends');
  assert.equal(new URL(r.p.url()).search, '', 'the post comes off the address');
  await photosIn(r.p, w.duo, 2);
  assert.ok(!(await r.p.evaluate(() => window.__toasts)).some(t => /can't see/.test(t)), 'never told it was out of reach');
  assert.equal(await r.p.evaluate(() => localStorage.getItem('es_linkPost')), 'null', 'opened once, then done with');
  assert.deepEqual(r.errors, []); await r.ctx.close();

  // Signed out, Sam's debate opens on Country.
  const c = await page(null, { path: `?p=${w.country}` });
  await c.p.waitForFunction(id => { const f = document.getElementById('feed'), s = f.children[Math.round(f.scrollTop / f.clientHeight)]; return s && s.dataset.id === 'p' + id; }, w.country, { timeout: 6000 });
  assert.equal(await c.p.innerText('#scopes .scope.on'), 'Country');
  assert.deepEqual(c.errors, []); await c.ctx.close();

  // Signed out, Jordan's friends-only post can't open: said once, and today's question is still there.
  const s = await page(null, { path: `?p=${w.duo}` });
  await s.p.waitForFunction(() => /You can't see that post\. It's for friends or another place, or it's gone\./.test(document.getElementById('toast').textContent), null, { timeout: 6000 });
  assert.equal(new URL(s.p.url()).search, '');
  assert.equal(await showing(s.p), 'daily');
  await s.p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await s.p.waitForTimeout(900);
  assert.equal((await s.p.evaluate(() => window.__toasts)).filter(t => /can't see/.test(t)).length, 1, 'said once');
  assert.deepEqual(s.errors, []); await s.ctx.close();

  // Not a post id: it just comes off the address.
  const bad = await page(null, { path: '?p=abc&x=1' });
  assert.equal(new URL(bad.p.url()).search, '?x=1');
  assert.equal(await bad.p.evaluate(() => localStorage.getItem('es_linkPost')), null);
  assert.deepEqual(bad.errors, []); await bad.ctx.close();
});

// Google itself, a page on the stand-in: type an email and continue.
async function google(p, email) {
  await p.waitForURL(/\/fake-google/, { timeout: 5000 });
  await p.fill('#email', email);
  await Promise.all([p.waitForURL(u => u.pathname.startsWith('/verd/'), { timeout: 5000 }), p.click('#go')]);
  await p.waitForTimeout(1200);
}

test("joining from your post's link: friends right away, and the post opens once Jordan's app adds them back", async () => {
  const tok = await call(w.me.id, 'my_invite');
  // A new phone, 16, opens the link from the group chat.
  const { p, ctx, errors } = await page(null, { path: `?p=${w.duo}#i=${tok}&f=${w.me.code}&n=Jordan` });
  await p.waitForSelector('#acct:not([hidden])');
  assert.equal(await p.innerText('#atitle'), 'Jordan invited you');
  assert.equal(new URL(p.url()).search, '');
  await p.fill('#aname', 'Ava'); await p.click('#ago'); await google(p, 'ava@verd.test');
  await p.waitForFunction(() => window.__toasts.some(t => /You'll see the post as soon as Jordan opens Verd\./.test(t)), null, { timeout: 8000 });
  const said = await p.evaluate(() => window.__toasts);
  assert.ok(said.indexOf('You and Jordan are friends now.') >= 0 && said.indexOf('You and Jordan are friends now.') < said.findIndex(t => /as soon as Jordan/.test(t)), said.join(' | '));
  assert.ok(!said.some(t => /can't see/.test(t)), said.join(' | '));
  const ava = (await q("select id from auth.users where email = 'ava@verd.test'"))[0].id;
  // The month and year Ava gave before Google went with the account: friends' photo posts need 13 or older.
  assert.equal((await q('select born from public.profiles where id = $1', [ava]))[0].born != null, true, 'the birth month reached the database');
  // Jordan opens Verd: their app adds Ava back (as it does for anyone who joins from the link).
  await call(w.me.id, 'add_friend', [(await call(ava, 'my_profile')).code]);
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await p.waitForFunction(id => { const f = document.getElementById('feed'), s = f.children[Math.round(f.scrollTop / f.clientHeight)]; return s && s.dataset.id === 'p' + id; }, w.duo, { timeout: 6000 });
  assert.equal(await p.innerText('#scopes .scope.on'), 'Friends');
  await photosIn(p, w.duo, 2);
  assert.equal(await p.evaluate(() => localStorage.getItem('es_linkPost')), 'null', 'done with');
  assert.deepEqual(errors, []); await ctx.close();
});
