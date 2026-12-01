// Checkpoint 4: the real app.js against the stand-in Supabase (fake-supabase.mjs, a real local Postgres with
// setup.sql), for what v2 adds on top of e2e-live.mjs: keeping your streak with an @name (the anonymous account
// becomes a Google one and nothing is lost), the Day 1 card, the streak chip, the database's own question for
// today, deleting an account, the editors' queue, share pages and their pictures, live counts, anonymous stats
// and the bot check. Google, Google Analytics, Cloudflare and Supabase Realtime are stand-ins here too.
//
//   cd tests && npm install && node --test e2e-v2.mjs
//   (needs Postgres 14+; set DATABASE_URL, default postgres://postgres:postgres@localhost:5432/postgres)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';
import { serveSite, pointAt } from './serve.mjs';
import { dayIndex } from '../core.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_e2e_v2';
let fake, siteServer, site, browser, today, start;

const day = (base, delta) => { const d = new Date(base + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); };
const yearsAgo = (n, m = '01') => (new Date().getUTCFullYear() - n) + '-' + m;
const q1 = (sql, params) => fake.pool.query(sql, params).then(r => r.rows[0]);

// A phone. init: localStorage to start with. edit(js): changes app.js on its way (a setting a build would set).
// routes: [glob, handler] pairs for the other sites the page talks to.
async function page({ init = {}, path = '', edit = js => js, routes = [], timezoneId, viewport = { width: 390, height: 844 }, offline = false } = {}) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block', ...(timezoneId ? { timezoneId } : {}) });
  if (offline) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false }));
  await ctx.route('**/app.js', async route => {
    const r = await route.fetch();
    await route.fulfill({ response: r, body: edit(pointAt(await r.text(), fake.url, fake.anonKey)) });
  });
  for (const [glob, handler] of routes) await ctx.route(glob, handler);
  if (Object.keys(init).length) await ctx.addInitScript(items => { if (!sessionStorage.getItem('seeded')) { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); } }, init);
  const p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto(site + '/verd/' + path); await p.waitForSelector('.slide[data-id=daily] .ans'); await p.waitForTimeout(500);
  return { p, ctx, errors };
}
// Settings: the gear on Me. Sign-in, the question queue, stats and deleting your account are there.
const settings = async p => { await p.click('#navMe'); await p.click('#meGear'); await p.waitForSelector('#settings:not([hidden])'); };
const tap = async (p, i = 0) => {
  const b = await p.$$('.slide[data-id=daily] .ans:not(:disabled)'); await b[i].click();
  const g = await p.waitForSelector('[data-guess]', { timeout: 1500 }).catch(() => null); if (g) await g.click();
};
const uidOf = async p => fake.userOf(JSON.parse(await p.evaluate(() => localStorage.getItem('es_sb'))).at);
async function google(p, email) {
  await p.waitForURL(/\/fake-google/, { timeout: 5000 });
  await p.fill('#email', email);
  await Promise.all([p.waitForURL(u => u.pathname.startsWith('/verd/'), { timeout: 5000 }), p.click('#go')]);
  await p.waitForTimeout(1200);
}
// An account made here, with answers on the days given, and a phone that's signed in to it.
async function account({ real = false, email = null, days = [] } = {}) {
  const id = (await q1('insert into auth.users (id, is_anonymous, email) values (gen_random_uuid(), $1, $2) returning id', [!real, email])).id;
  // Each answer came in on its own day (noon in Los Angeles), so it counts for the streak.
  for (const d of days) await fake.pool.query("insert into public.votes (day, user_id, choice, country, created_at) values ($1, $2, 0, 'US', ($1::date + time '20:00') at time zone 'UTC')", [d, id]);
  const myVotes = Object.fromEntries(days.map(d => [d, { choice: 0, country: 'US' }]));
  return { id, init: { es_sb: fake.sessionFor(id, !real), es_myVotes: JSON.stringify(myVotes), es_imported: 'true', es_born: JSON.stringify(yearsAgo(30, '04')) } };
}

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  const setup = new pg.Pool({ connectionString: url.toString() });
  await setup.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await setup.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await setup.query(PACIFIC_ALREADY);
  today = (await setup.query('select verd_private.today()::text as d')).rows[0].d;
  await setup.end();
  start = JSON.parse(/id="verd-data">([\s\S]*?)<\/script>/.exec(readFileSync(new URL('../index.html', import.meta.url), 'utf8'))[1]).start;
  fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54341 });
  siteServer = await serveSite(8097); site = 'http://localhost:8097';
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); siteServer?.close(); await fake?.close(); });

// ---------- Keeping your streak ----------

test('answering anonymously, then getting an @name, keeps every answer and the streak on the same account', async () => {
  const a = await account({ days: [day(today, -2), day(today, -1)] });
  const { p, ctx, errors } = await page({ init: a.init });
  await tap(p, 0);
  // The Day N card comes up once the answer is in, with the database's streak: 3 days.
  await p.waitForSelector('#nudge:not([hidden])', { timeout: 4000 });
  assert.equal(await p.innerText('#nudgeTitle'), 'Day 3. Keep it going.');
  assert.equal(await p.innerText('#chipN'), '3');
  await p.click('#nudgeGo'); await p.waitForSelector('#signup:not([hidden])');
  const sheet = await p.innerText('#signup');
  assert.match(sheet, /2 of 3[\s\S]*Keep your streak/, 'the age is known on this phone, so step 1 is done');
  assert.match(sheet, new RegExp('Your 3 answers, with today\'s to No\\. ' + (dayIndex(today, start) + 1)));
  assert.match(sheet, /Your 3-day streak/);
  await p.click('#suGo'); await google(p, 'streak@verd.test');
  // Back from Google: the same account, now with Google on it, and step 3.
  await p.waitForSelector('#signup:not([hidden]) #suName');
  assert.match(await p.innerText('#signup'), /3 of 3[\s\S]*Pick your @name/);
  await p.fill('#suName', 'ab'); await p.waitForTimeout(100);
  assert.match(await p.innerText('#suStatus'), /Use 3 to 20 letters/);
  assert.equal(await p.$eval('#suDone', b => b.disabled), true);
  await p.fill('#suName', 'Streak.Er!'); await p.waitForSelector('#suDone:not([disabled])');
  assert.equal(await p.inputValue('#suName'), 'streaker', 'lower case, and only letters, numbers and _');
  assert.match(await p.innerText('#suStatus'), /@streaker is free\./);
  await p.click('#signup .emojis button[aria-label="Fox"]');
  await p.click('#signup .seg button[data-k=me]');
  assert.match(await p.innerText('#signup'), /Nobody sees what you picked\. You still count in the totals\./);
  await p.click('#suDone'); await p.waitForSelector('#signup', { state: 'hidden' });
  assert.match(await p.innerText('#toast'), /You're @streaker\. Your streak is saved\./);
  assert.equal(await uidOf(p), a.id, 'still the same account');
  const u = await q1('select is_anonymous, email from auth.users where id = $1', [a.id]);
  assert.deepEqual(u, { is_anonymous: false, email: 'streak@verd.test' });
  const votes = (await fake.pool.query('select day::text as d from public.votes where user_id = $1 order by day', [a.id])).rows.map(r => r.d);
  assert.deepEqual(votes, [day(today, -2), day(today, -1), today], 'every answer is still there, once');
  const prof = await q1('select username, avatar, vote_visibility as who_sees, born from public.profiles where id = $1', [a.id]);
  assert.deepEqual({ ...prof, born: undefined }, { username: 'streaker', avatar: '🦊', who_sees: 'me', born: undefined });
  assert.equal(prof.born, (new Date().getUTCFullYear() - 30) * 12 + 3, 'the age from this phone went with the account');
  assert.equal(await p.innerText('#chipN'), '3');
  assert.equal(await p.innerText('#navFace'), '🦊', 'your picture on the Me button');
  await p.click('#navMe'); await p.waitForFunction(() => document.getElementById('profName').textContent === '@streaker');
  assert.equal(await p.innerText('#profSub'), 'Only you see your answers', 'Me shows who you are and who sees your answers');
  await p.click('#meGear'); await p.waitForSelector('#ident:not([hidden])');
  assert.match(await p.innerText('#account'), /@streaker[\s\S]*Only you see your answers/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the Day 1 card: once a day after you answer, Not now puts it away for 3 days, and never under 13', async () => {
  const { p, ctx, errors } = await page({ init: { es_born: JSON.stringify(yearsAgo(20)) } });
  assert.equal(await p.$eval('#chip', e => e.hidden), true, 'no streak chip before your first answer');
  await tap(p, 1);
  await p.waitForSelector('#nudge:not([hidden])', { timeout: 4000 });
  assert.equal(await p.innerText('#nudgeTitle'), 'Day 1. Your streak starts now.');
  assert.equal(await p.innerText('#chipN'), '1');
  assert.equal(await p.getAttribute('#chip', 'aria-label'), '1-day streak');
  // It sits above the nav, which still works.
  const nav = await p.$eval('.nav', e => e.getBoundingClientRect().top), card = await p.$eval('#nudge', e => e.getBoundingClientRect().bottom);
  assert.ok(card <= nav, 'the card covers the nav');
  await p.click('#nudgeNo');
  assert.equal(await p.$eval('#nudge', e => e.hidden), true);
  assert.equal(await p.evaluate(() => +localStorage.getItem('es_nudgeOff')), dayIndex(today, start) + 3);
  await p.reload(); await p.waitForTimeout(2000);
  assert.equal(await p.$eval('#nudge', e => e.hidden), true, 'not again today');
  assert.deepEqual(errors, []);
  await ctx.close();

  const young = await page({ init: { es_born: JSON.stringify(yearsAgo(11)) } });
  await tap(young.p, 0); await young.p.waitForTimeout(2500);
  assert.equal(await young.p.$eval('#nudge', e => e.hidden), true, 'no sign-up offer for someone under 13');
  assert.equal(await young.p.innerText('#chipN'), '1', 'the streak itself still counts');
  assert.deepEqual(young.errors, []);
  await young.ctx.close();
});

// ---------- The database's question for today ----------

test("an editor's question for today replaces the page's own: it reloads once, and a tap on the old one is asked again", async () => {
  const old = await q1('select text, answers, topic from public.questions where active_date = $1', [today]);
  await fake.pool.query("update public.questions set text = 'Is this the editors question?', answers = '{Yes,No,Maybe}', topic = 'life' where active_date = $1", [today]);
  try {
    // The database answers slowly, so there's time to tap the question this page painted from its own list.
    let release; const held = new Promise(r => { release = r; });
    const slow = ['**/rest/v1/rpc/get_question', async route => { await held; await route.continue(); }];
    const { p, ctx, errors } = await page({ routes: [slow] });
    assert.equal(await p.innerText('.slide[data-id=daily] h2'), old.text, 'first paint: the page\'s own guess');
    await p.click('.slide[data-id=daily] .ans');
    await p.waitForTimeout(300); release();
    await p.waitForFunction(() => document.querySelector('.slide[data-id=daily] h2')?.textContent === 'Is this the editors question?', null, { timeout: 6000 });
    await p.waitForSelector('#toast:not([hidden])');
    assert.equal(await p.innerText('#toast'), "Today's question just loaded. Tap your answer again.");
    assert.equal((await p.$$('.slide[data-id=daily] .ans')).length, 3);
    assert.deepEqual(await p.evaluate(() => JSON.parse(localStorage.getItem('es_outbox') || '[]')), [], 'the tap on the old question was never sent');
    assert.equal(await p.evaluate(() => localStorage.getItem('es_sb')), null, 'not even an account was made for it');
    // Now it counts, on the right question.
    const before = (await q1('select count(*)::int as n from public.votes where day = $1 and choice = 2', [today])).n;
    await tap(p, 2); await p.waitForTimeout(900);
    assert.equal((await q1('select count(*)::int as n from public.votes where day = $1 and choice = 2', [today])).n, before + 1);
    // Opened again: no reload this time, the question is remembered.
    let loads = 0; p.on('load', () => loads++);
    await p.reload(); await p.waitForTimeout(1500);
    assert.equal(loads, 1);
    assert.equal(await p.innerText('.slide[data-id=daily] h2'), 'Is this the editors question?');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await fake.pool.query('update public.questions set text = $2, answers = $3, topic = $4 where active_date = $1', [today, old.text, old.answers, old.topic]);
    await fake.pool.query('delete from public.votes where day = $1 and choice >= $2', [today, old.answers.length]);
  }
});

// ---------- Deleting an account ----------

test('deleting your account: it asks first, then the account and its answers are gone and this phone starts fresh', async () => {
  const a = await account({ days: [day(today, -1)] });
  const { p, ctx, errors } = await page({ init: a.init });
  await tap(p, 0); await p.waitForTimeout(800);
  await settings(p); await p.waitForSelector('#delAcct:not([hidden])');
  await p.click('#delAcct'); await p.waitForSelector('#acct:not([hidden])');
  assert.match(await p.innerText('#acct'), /Delete your account\?[\s\S]*removed for good, on every phone\. This can't be undone\./);
  await p.click('#aclose');
  assert.ok(await q1('select id from auth.users where id = $1', [a.id]), 'closing the sheet deletes nothing');
  await p.click('#delAcct'); await p.waitForSelector('#acct:not([hidden])');
  await Promise.all([p.waitForEvent('load'), p.click('#ago')]);
  await p.waitForSelector('#toast:not([hidden])');
  assert.equal(await p.innerText('#toast'), 'Your account is deleted. Verd starts fresh on this phone.');
  assert.equal(await q1('select id from auth.users where id = $1', [a.id]), undefined);
  assert.equal((await q1('select count(*)::int as n from public.votes where user_id = $1', [a.id])).n, 0);
  const left = await p.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('es_')).map(k => [k, localStorage.getItem(k)])));
  for (const k of ['es_sb', 'es_me', 'es_dbStreak', 'es_born', 'es_imported', 'es_sent']) assert.equal(left[k], undefined, k + ' is left on the phone');
  assert.ok(!left.es_myVotes || left.es_myVotes === '{}', 'answers are left on the phone: ' + left.es_myVotes);
  assert.equal(await p.$eval('#chip', e => e.hidden), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

// ---------- The editors' queue ----------

test('editors fill days to come from Settings, and can take one back off', async () => {
  const a = await account({ real: true, email: 'editor@verd.test' });
  await fake.pool.query('insert into public.editors (user_id) values ($1)', [a.id]);
  const { p, ctx, errors } = await page({ init: a.init });
  await settings(p); await p.waitForSelector('#queue:not([hidden])');
  await p.waitForFunction(() => document.getElementById('queueNote').textContent);
  assert.match(await p.innerText('#queueNote'), /days? (is|are) ready from tomorrow|Nothing is queued for tomorrow yet/);
  // The bank runs months ahead, so the list starts with the next 14 days and the rest is one tap away.
  const planned = (await fake.pool.query('select count(*)::int as n from public.questions where active_date > $1', [today])).rows[0].n;
  assert.ok(planned > 14, 'the bank runs well ahead: ' + planned);
  assert.equal(await p.locator('#queueList .qrow').count(), 14);
  assert.equal(await p.innerText('#queueMore'), 'Show all ' + planned + ' days');
  // A day far down the list shows once it's queued.
  const d = day(today, 90);
  await p.fill('#qday', d); await p.fill('#qtext', 'Would you rather   have a robot or a dragon?'); await p.fill('#qanswers', 'Robot, Dragon');
  await p.selectOption('#qtopic', 'future');
  await p.click('#qadd'); await p.waitForTimeout(700);
  assert.match(await p.innerText('#toast'), /^Queued for /);
  assert.deepEqual(await q1('select text, answers, topic from public.questions where active_date = $1', [d]),
    { text: 'Would you rather have a robot or a dragon?', answers: ['Robot', 'Dragon'], topic: 'future' });
  const row = p.locator('#queueList .qrow', { hasText: 'robot or a dragon' });
  assert.match(await row.innerText(), /Robot · Dragon · Space & future/);
  await p.fill('#qday', today); await p.fill('#qtext', 'Can today change?'); await p.fill('#qanswers', 'Yes, No'); await p.click('#qadd');
  assert.equal(await p.innerText('#qerr'), 'Pick a day from tomorrow on.');
  await row.locator('button').click();
  assert.equal(await row.locator('button').innerText(), 'Tap to remove', 'one tap only arms it');
  await row.locator('button').click(); await p.waitForTimeout(600);
  assert.equal(await q1('select text from public.questions where active_date = $1', [d]), undefined);
  assert.equal(await p.locator('#queueList .qrow', { hasText: 'robot or a dragon' }).count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

// ---------- Share pages ----------

test('share pages: a picture of the question and its answers, never the results, and nothing for days to come', async () => {
  process.env.VITE_SUPABASE_URL = fake.url; process.env.VITE_SUPABASE_KEY = fake.anonKey;
  const share = await import('../api/share.js'), og = await import('../api/og.js');
  const q = await q1('select text, answers from verd_private.question_for($1)', [today]);
  const at = (fn, d) => fn.GET(new Request('https://verd.example/api/x?d=' + d));
  const r = await at(share, today), html = await r.text();
  assert.equal(r.status, 200);
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  assert.ok(html.includes(`<meta property="og:title" content="${esc(q.text)}">`), html);
  assert.ok(html.includes(`<meta property="og:image" content="https://verd.example/api/og?d=${today}">`));
  assert.ok(html.includes('summary_large_image'));
  assert.ok(html.includes(esc(q.answers.join(', '))), 'the answers are in the description');
  assert.doesNotMatch(html, /\d\s*%|\bvotes?\b \d/, 'no results');
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  // The day goes along even today: the page is cached for a week, and once the day is over the same link opens its results.
  assert.equal(script, `location.replace("https://verd.example/?d=${today}"+location.hash)`, 'today: straight to the app, invite and all');
  assert.ok(r.headers.get('content-security-policy').includes(`script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'`), 'only that script may run');
  const y = day(today, -1), ry = await at(share, y);
  assert.ok((await ry.text()).includes(`location.replace("https://verd.example/?d=${y}"+location.hash)`), 'an older day opens its results');
  for (const d of [day(today, 1), '2026-02-30', 'tomorrow', day(start, -1)]) {
    assert.equal((await at(share, d)).status, 404, 'share ' + d);
    assert.equal((await at(og, d)).status, 404, 'picture ' + d);
  }
  const img = await at(og, today), png = Buffer.from(await img.arrayBuffer());
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  // With the database out of reach: a plain page, kept briefly, and no picture made from a guess.
  fake.setOffline(true);
  try {
    const off = await at(share, today);
    assert.equal(off.status, 200);
    assert.match(off.headers.get('cache-control'), /max-age=60/);
    assert.ok((await off.text()).includes('<title>What&#39;s the Verd?</title>'));
    assert.equal((await at(og, today)).status, 503);
  } finally { fake.setOffline(false); }
});

test("a link to an older day opens that day's results over today's question", async () => {
  const y = day(today, -1), no = dayIndex(y, start) + 1;
  const { p, ctx, errors } = await page({ path: '?d=' + y + '#f=K7MPX2' });
  await p.waitForSelector('#dayview:not([hidden])');
  assert.ok((await p.innerText('#dayview')).startsWith('No. ' + no + ' · '));
  assert.equal(new URL(p.url()).search, '', 'the day comes off the address');
  await p.keyboard.press('Escape');
  assert.equal(await p.$eval('#dayview', e => e.hidden), true);
  assert.deepEqual(errors, []);
  await ctx.close();
  // Today's own date (a share link from today) is just today's question.
  const t = await page({ path: '?d=' + today + '#f=K7MPX2' });
  await t.p.waitForTimeout(400);
  assert.equal(await t.p.$eval('#dayview', e => e.hidden), true, "today's link opens no day view");
  assert.equal(new URL(t.p.url()).search, '');
  assert.deepEqual(t.errors, []);
  await t.ctx.close();
});

// ---------- Live counts ----------

test('live counts: once you answer, the day\'s private channel moves the numbers as people answer', async () => {
  // Supabase Realtime is a stand-in that records what the app asked for and lets the test send totals.
  const stub = `export class RealtimeClient {
    constructor(url, opts){ window.__rt = { url, opts, channels: [] }; }
    channel(topic, params){ const ch = { topic, params, handlers: [], on(type, filter, cb){ this.handlers.push({ type, filter, cb }); return this; }, subscribe(){ this.subscribed = true; return this; } };
      window.__rt.channels.push(ch); return ch; }
  }`;
  const route = ['**/live-lite.js', r => r.fulfill({ contentType: 'text/javascript', body: stub })];
  const { p, ctx, errors } = await page({ routes: [route] });
  await p.waitForTimeout(300);
  assert.equal(await p.evaluate(() => !!window.__rt), false, 'nothing is joined before you answer');
  await tap(p, 0); await p.waitForFunction(() => window.__rt && window.__rt.channels.length, null, { timeout: 4000 });
  const rt = await p.evaluate(async () => ({ url: window.__rt.url, apikey: window.__rt.opts.params.apikey, token: await window.__rt.opts.accessToken(),
    channels: window.__rt.channels.map(c => ({ topic: c.topic, priv: c.params.config.private, on: c.handlers.map(h => h.type + ':' + h.filter.event), subscribed: c.subscribed })) }));
  assert.equal(rt.url, fake.url.replace('http', 'ws') + '/realtime/v1');
  assert.equal(rt.apikey, fake.anonKey);
  assert.equal(rt.token, JSON.parse(await p.evaluate(() => localStorage.getItem('es_sb'))).at, 'joins with your own session');
  assert.deepEqual(rt.channels, [{ topic: 'results:' + today, priv: true, on: ['broadcast:totals'], subscribed: true }]);
  const send = world => p.evaluate(([d, world]) => window.__rt.channels[0].handlers[0].cb({ payload: { day: d, world } }), [today, world]);
  await send({ n: 412, counts: [300, 112] }); await p.waitForTimeout(1600);
  assert.match(await p.innerText('.slide[data-id=daily]'), /Live · 412 answers/);
  assert.deepEqual(await p.$$eval('.slide[data-id=daily] .apct', es => es.map(e => e.textContent)), ['73%', '27%']);
  await send({ n: 9, counts: null }); await p.waitForTimeout(300);
  assert.match(await p.innerText('.slide[data-id=daily]'), /Live · 412 answers/, 'an older, smaller count never takes over');
  await p.evaluate(d => window.__rt.channels[0].handlers[0].cb({ payload: { day: d, world: { n: 999, counts: [999, 0] } } }), day(today, -1)); await p.waitForTimeout(300);
  assert.match(await p.innerText('.slide[data-id=daily]'), /Live · 412 answers/, 'another day\'s totals are ignored');
  assert.deepEqual(errors, []);
  await ctx.close();
});

// ---------- Anonymous stats ----------

test('anonymous stats: asked first in Europe, nothing loads before a yes, a no sticks, and events carry no personal data', async () => {
  let loads = 0;
  const gtag = ['https://www.googletagmanager.com/**', r => { loads++; r.fulfill({ contentType: 'text/javascript', body: 'window.__gtagLoaded = true;' }); }];
  const edit = js => js.replace('gaId: ENV.VITE_GA_ID || ""', 'gaId: "G-TEST1234"');
  const init = { es_born: JSON.stringify(yearsAgo(25)), es_nudgeOff: '99999' };
  const no = await page({ init, edit, routes: [gtag], timezoneId: 'Europe/Paris' });
  await tap(no.p, 0); await no.p.waitForSelector('#stats:not([hidden])', { timeout: 5000 });
  assert.match(await no.p.innerText('#stats'), /Count your visit\?[\s\S]*no name, no email, no ads/);
  const [yesBox, noBox] = await Promise.all(['#statsYes', '#statsNo'].map(s => no.p.$eval(s, e => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), getComputedStyle(e).backgroundColor]; })));
  assert.deepEqual(yesBox, noBox, 'Yes and No look the same: no nudging');
  assert.ok(yesBox[1] >= 44, 'big enough to tap');
  assert.equal(loads, 0, 'nothing from Google before a yes');
  await no.p.click('#statsNo');
  assert.equal(await no.p.$eval('#stats', e => e.hidden), true);
  await no.p.reload(); await no.p.waitForTimeout(3500);
  assert.equal(await no.p.$eval('#stats', e => e.hidden), true, 'a no is kept');
  assert.equal(loads, 0);
  await settings(no.p); await no.p.waitForFunction(() => document.getElementById('statsSet').textContent);
  assert.equal(await no.p.innerText('#statsSet'), 'Anonymous stats are off. Turn on');
  assert.deepEqual(no.errors, []);
  await no.ctx.close();

  const yes = await page({ init, edit, routes: [gtag], timezoneId: 'Europe/Paris' });
  await tap(yes.p, 1); await yes.p.waitForSelector('#stats:not([hidden])', { timeout: 5000 });
  await yes.p.click('#statsYes'); await yes.p.waitForFunction(() => window.__gtagLoaded, null, { timeout: 3000 });
  assert.equal(loads, 1);
  const layer = await yes.p.evaluate(() => window.dataLayer.map(a => Array.from(a)));
  const config = layer.find(a => a[0] === 'config');
  assert.deepEqual(config.slice(1), ['G-TEST1234', { allow_google_signals: false, allow_ad_personalization_signals: false, page_location: site + '/verd/' }]);
  const events = layer.filter(a => a[0] === 'event');
  const names = new Set(events.map(a => a[1]));
  for (const n of ['question_viewed', 'vote_cast']) assert.ok(names.has(n), 'kept from before the yes, then sent: ' + n);
  assert.ok(events.some(a => a[1] === 'vote_cast' && a[2].question === dayIndex(today, start) + 1 && a[2].answers === 2), JSON.stringify(events));
  const q = await yes.p.innerText('.slide[data-id=daily] h2'), sent = JSON.stringify(layer), uid = await uidOf(yes.p);
  for (const secret of [q, uid, 'K7MPX2', '@']) assert.ok(!sent.includes(secret), 'sent ' + secret);
  for (const [, , params] of events) for (const v of Object.values(params || {})) assert.ok(typeof v === 'number' || /^[a-z_]{1,20}$/.test(v), 'only numbers and one-word labels: ' + v);
  await settings(yes.p); await yes.p.waitForFunction(() => document.getElementById('statsSet').textContent);
  assert.equal(await yes.p.innerText('#statsSet'), 'Anonymous stats are on. Turn off');
  await yes.p.click('#statsSet');
  assert.equal(await yes.p.innerText('#statsSet'), 'Anonymous stats are off. Turn on');
  assert.equal(await yes.p.evaluate(() => window['ga-disable-G-TEST1234']), true);
  assert.deepEqual(yes.errors, []);
  await yes.ctx.close();

  // Outside Europe it counts from the start, and under 13 never.
  loads = 0;
  const us = await page({ init: { ...init, es_country: JSON.stringify('US') }, edit, routes: [gtag], timezoneId: 'America/Chicago' });
  await us.p.waitForFunction(() => window.__gtagLoaded, null, { timeout: 4000 });
  await tap(us.p, 0); await us.p.waitForTimeout(3000);
  assert.equal(await us.p.$eval('#stats', e => e.hidden), true, 'no question outside Europe');
  await us.ctx.close();
  loads = 0;
  const kid = await page({ init: { ...init, es_born: JSON.stringify(yearsAgo(11)), es_country: JSON.stringify('US') }, edit, routes: [gtag], timezoneId: 'America/Chicago' });
  await tap(kid.p, 0); await kid.p.waitForTimeout(3000);
  assert.equal(loads, 0, 'nothing for someone under 13');
  await settings(kid.p); await kid.p.waitForTimeout(200);
  assert.equal(await kid.p.$eval('#statsSet', e => e.hidden), true);
  await kid.ctx.close();
});

// ---------- The bot check ----------

test('the bot check: with a site key, the first answer waits for Cloudflare and its token goes with the sign-up', async () => {
  const stub = `window.turnstile = { render(el, o){ window.__ts = o; window.__tsEl = el; setTimeout(() => window.__tsTap ? o['before-interactive-callback']() : o.callback('tok-quiet'), 50); return 'w1'; }, remove(id){ window.__tsRemoved = id; } };`;
  let loads = 0;
  const cf = ['https://challenges.cloudflare.com/**', r => { loads++; r.fulfill({ contentType: 'text/javascript', body: stub }); }];
  const edit = js => js.replace('turnstileKey: ENV.VITE_TURNSTILE_SITE_KEY || ""', 'turnstileKey: "1x00000000000000000000AA"');
  const quiet = await page({ edit, routes: [cf] });
  assert.equal(loads, 0, "Cloudflare isn't asked until an account is needed");
  fake.signups.length = 0;
  await tap(quiet.p, 0); await quiet.p.waitForTimeout(900);
  assert.equal(loads, 1);
  assert.deepEqual(fake.signups, [{ data: {}, gotrue_meta_security: { captcha_token: 'tok-quiet' } }]);
  assert.equal(await quiet.p.evaluate(() => window.__ts.sitekey + ' ' + window.__ts.appearance + ' ' + window.__ts.action), '1x00000000000000000000AA interaction-only signup');
  assert.equal(await quiet.p.$eval('#captcha', e => e.hidden), true, 'nobody saw it');
  assert.equal(await quiet.p.evaluate(() => JSON.parse(localStorage.getItem('es_outbox')).length), 0, 'the answer went');
  assert.deepEqual(quiet.errors, []);
  await quiet.ctx.close();

  // When Cloudflare wants a tap, a card asks; the answer waits, then goes.
  const unsure = await page({ edit, routes: [cf], init: { es_nudgeOff: '99999' } });
  await unsure.p.evaluate(() => { window.__tsTap = true; });
  fake.signups.length = 0;
  await unsure.p.click('.slide[data-id=daily] .ans >> nth=1'); await unsure.p.waitForSelector('#captcha:not([hidden])', { timeout: 3000 });
  assert.match(await unsure.p.innerText('#captcha'), /One quick check[\s\S]*Your answer is saved and goes right after\./);
  assert.equal(fake.signups.length, 0);
  await unsure.p.evaluate(() => window.__ts.callback('tok-tapped')); await unsure.p.waitForTimeout(900);
  await unsure.p.click('[data-guess]');
  assert.equal(await unsure.p.$eval('#captcha', e => e.hidden), true);
  assert.deepEqual(fake.signups.map(s => s.gotrue_meta_security.captcha_token), ['tok-tapped']);
  assert.equal(await unsure.p.evaluate(() => JSON.parse(localStorage.getItem('es_outbox')).length), 0);
  assert.deepEqual(unsure.errors, []);
  await unsure.ctx.close();
});


test("on short phones today's slide fits: the question clears the logo, the words clear the answers, the answers clear the card", async () => {
  // Enough answers from other test accounts for a verdict (this database is thrown away after the run).
  for (let i = 0; i < 14; i++) {
    const id = (await q1('insert into auth.users (id) values (gen_random_uuid()) returning id')).id;
    await fake.pool.query("insert into public.votes (day, user_id, choice, country) values ($1, $2, $3, 'US')", [today, id, i % 3 ? 0 : 1]);
  }
  // Positions once the animations that move things have finished (the live dot's beat never does, and moves nothing).
  const where = p => p.evaluate(async () => {
    await Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
    const s = document.querySelector('.slide[data-id=daily]'), b = e => e.getBoundingClientRect();
    const words = [...s.querySelector('.sbody').children].filter(e => e.offsetParent), card = [...document.querySelectorAll('#nudge, #stats')].find(c => !c.hidden);
    // At the last step the words may scroll in their own box: then the box is what has to stay clear.
    const box = getComputedStyle(s.querySelector('.sbody')).overflowY === 'auto' ? b(s.querySelector('.sbody')) : null;
    return { logo: b(document.querySelector('.top .brand')).bottom, first: box ? box.top : b(words[0]).top, last: box ? box.bottom : b(words.at(-1)).bottom,
      answers: b(s.querySelector('.answers')), nav: b(document.querySelector('.nav')).top, card: card ? b(card).top : null,
      fit: [...s.classList].filter(c => c.startsWith('fit')).join(' ') || 'full size' };
  });
  const check = (r, at) => {
    at += ', ' + r.fit;
    assert.ok(r.first >= r.logo - 0.5, at + ': the question runs into the logo');
    assert.ok(r.last <= r.answers.top + 0.5, at + ': the words run into the answers');
    assert.ok(r.answers.bottom <= (r.card ?? r.nav) + 0.5, at + ': the answers run under the ' + (r.card ? 'card' : 'nav'));
  };
  // Safari with its bars on an iPhone 14, a 12 mini and an SE, a small Android phone, then the first iPhone SE,
  // too short for the Day 1 card and the verdict together: that one doesn't get the card (Me has the same button).
  for (const [w, h, cardFits] of [[390, 664, true], [375, 629, true], [375, 548, true], [360, 560, true], [320, 460, false]]) {
    const { p, ctx, errors } = await page({ viewport: { width: w, height: h }, init: { es_born: JSON.stringify(yearsAgo(20)) } });
    check(await where(p), `${w}x${h} before answering`);
    await p.click('.slide[data-id=daily] .ans >> nth=0'); await p.waitForSelector('[data-guess]');
    check(await where(p), `${w}x${h} guessing`);
    await p.click('[data-guess=most]'); await p.waitForSelector('.slide[data-id=daily] .answers.counted');
    const shown = await p.waitForSelector('#nudge:not([hidden])', { timeout: 3500 }).then(() => true, () => false);
    assert.equal(shown, cardFits, `${w}x${h}: the Day 1 card ${cardFits ? "didn't show" : 'showed without room for it'}`);
    check(await where(p), `${w}x${h} verdict${shown ? ' with the Day 1 card' : ''}`);
    assert.equal(await p.$eval('.slide[data-id=daily] .sfoot', e => getComputedStyle(e).display === 'none'), shown, 'the footer line steps aside only under the card');
    if (shown) { await p.click('#nudgeNo'); check(await where(p), `${w}x${h} verdict after Not now`); }
    assert.deepEqual(errors.filter(e => !/realtime/.test(e)), []);
    await ctx.close();
  }
});

test("offline, the count doesn't say Live and your picture stays in the nav", async () => {
  const acct = await account({ real: true, email: 'offline@verd.test', days: [day(today, -1), today] });
  await fake.pool.query("insert into public.profiles (id, code, username, avatar) values ($1, 'QWRTYZ', 'offliner', '🚀')", [acct.id]);
  // Today's verdict has been seen, and there are enough answers for one (from test accounts, in this test database).
  const seen = JSON.parse(acct.init.es_myVotes); seen[today] = { ...seen[today], guess: 'most', seen: true };
  for (let n = +(await q1('select count(*) from public.votes where day = $1', [today])).count; n < 12; n++) {
    const id = (await q1('insert into auth.users (id) values (gen_random_uuid()) returning id')).id;
    await fake.pool.query("insert into public.votes (day, user_id, choice, country) values ($1, $2, 1, 'US')", [today, id]);
  }
  const { p, ctx, errors } = await page({ init: { ...acct.init, es_myVotes: JSON.stringify(seen), es_nudgeOff: '99999' } });
  await p.waitForSelector('.slide[data-id=daily] .live'); await p.waitForTimeout(600);
  assert.match(await p.innerText('.slide[data-id=daily] .live'), /^Live · \d+ answers?$/);
  assert.equal(await p.$eval('#navFace', e => e.hidden ? '' : e.textContent), '🚀');
  await ctx.setOffline(true); await p.waitForTimeout(300);
  assert.match(await p.innerText('.slide[data-id=daily] .live'), /^\d+ answers?$/, 'offline, the saved count is not live');
  assert.equal(await p.$$eval('.slide[data-id=daily] .live i', e => e.length), 0, 'and has no pulsing dot');
  await ctx.setOffline(false); await p.waitForTimeout(1500);
  assert.match(await p.innerText('.slide[data-id=daily] .live'), /^Live · /, 'back online, it is live again');
  await p.click('#navMe'); await p.waitForTimeout(500);
  assert.equal(await p.innerText('#answered + small'), 'questions answered');
  assert.deepEqual(errors.filter(e => !/ERR_INTERNET_DISCONNECTED|Failed to fetch|realtime/i.test(e)), []);
  await ctx.close();
  // Opened offline (the installed app starts from its saved copy; here the phone says it's offline and Supabase can't
  // be reached): the nav keeps this phone's copy of your picture, and the saved count isn't called live.
  const off = await page({ init: { ...acct.init, es_myVotes: JSON.stringify(seen), es_nudgeOff: '99999', es_me: JSON.stringify({ username: 'offliner', avatar: '🚀', who: 'friends' }) },
    routes: [[fake.url + '/**', r => r.abort('internetdisconnected')]] , offline: true });
  await off.p.waitForTimeout(800);
  assert.equal(await off.p.$eval('#navFace', e => e.hidden ? '' : e.textContent), '🚀', "the nav keeps this phone's copy of your picture");
  assert.equal(await off.p.$eval('#net', e => e.hidden ? '' : e.innerText.trim()), 'Offline');
  await off.ctx.close();
});
