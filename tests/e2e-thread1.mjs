// Thread 1's promises, driven in Chromium against fake-supabase.mjs (the real setup.sql on a local Postgres):
//   - a guest sees today's question in the page itself, answers with no account, and gets the read
//   - signing in after the verdict keeps the vote (the guest account is the one Google is linked to)
//   - a vote with no signal waits in the outbox and is counted once, however often it's tapped or the page reloaded
//   - Ask the world: a question is submitted, upvoted by someone who has answered 3 days, and becomes the day's question
//   - Friends is out of sight while its flag is off and shows when on; Debates is on by default (Thread 2)
//
//   cd tests && node --test e2e-thread1.mjs     (needs Postgres and Playwright)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';
import { serveSite, pointAt } from './serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_thread1';
const PORT = 8191;
let fake, site, siteServer, browser, today;

const day = (base, delta) => { const d = new Date(base + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); };
const q = (sql, args) => fake.pool.query(sql, args);
async function newUser(){ return (await q('insert into auth.users (id) values (gen_random_uuid()) returning id')).rows[0].id; }
const votesOf = async (d, uid) => (await q('select user_id, choice from public.votes where day = $1' + (uid ? ' and user_id = $2' : ''), uid ? [d, uid] : [d])).rows;
// Everyone else's answers today, so the guest's lands on a full verdict (50 or more).
async function crowd(n){ for (let i = 0; i < n; i++) await q("insert into public.votes (day, user_id, choice, country) values ($1, $2, $3, 'US')", [today, await newUser(), i % 3 ? 0 : 1]); }

// A fresh browser (its own storage). init: what the app keeps in localStorage, as values (es_ is added to the keys). Service workers are
// blocked unless a test asks, so each run starts from the network.
async function open(path = '/', { init = {}, sw = false, viewport = { width: 390, height: 844 } } = {}){
  const ctx = await browser.newContext({ viewport, serviceWorkers: sw ? 'allow' : 'block' });
  const items = Object.fromEntries(Object.entries(init).map(([k, v]) => [k.startsWith('es_') ? k : 'es_' + k, JSON.stringify(v)]));
  if (Object.keys(items).length) await ctx.addInitScript(items => { if (!sessionStorage.getItem('seeded')){ for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); } }, items);
  const p = await ctx.newPage(), errors = [], asked = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('request', r => asked.push(new URL(r.url()).pathname));
  await p.goto(site + path);
  // The app has started: the nav is drawn after the router, and the answers are on the card.
  await p.waitForFunction(() => document.querySelectorAll('#navItems .nav-item').length && document.querySelectorAll('#answers .ans').length >= 2);
  return { p, ctx, errors, asked };
}
const state = p => p.$eval('#qcard', c => c.dataset.state);
const waitState = (p, s) => p.waitForFunction(s => s.split('|').includes(document.querySelector('#qcard').dataset.state), s, { timeout: 8000 })
  .catch(async e => { throw new Error('card state ' + await state(p) + ' (wanted ' + s + '): ' + await p.textContent('#status') + ' | toast: ' + await p.textContent('#toast')); });
const session = p => p.evaluate(() => JSON.parse(localStorage.getItem('es_sb') || 'null'));
const uidOf = s => s && JSON.parse(Buffer.from(s.at.split('.')[1], 'base64url').toString()).sub;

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
  fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54331 });
  siteServer = await serveSite(PORT, (p, body) => p === '/api.js' ? Buffer.from(pointAt(body.toString(), fake.url, fake.anonKey)) : body);
  site = 'http://localhost:' + PORT;
  browser = await chromium.launch();
  await crowd(49);   // everyone else's answers today: the first guest's lands on the 50th, the verdict
});
after(async () => { await browser?.close(); siteServer?.close(); await fake?.close(); });

test('a guest sees the question with no script, answers with no account, and gets the verdict', async () => {
  // The page as served has a real h1 (the build writes the day's question into it: first-paint.test.mjs).
  const raw = await (await fetch(site + '/')).text();
  assert.match(raw, /<h1 class="q[^"]*" id="qText"/);
  const { p, ctx, errors } = await open();
  const text = await p.$eval('#qText', h => h.textContent);
  const dbq = (await q('select text from public.questions where active_date = $1', [today])).rows[0];
  assert.equal(text, dbq.text, 'the page shows the database\'s question for today');
  assert.equal(await state(p), 'open');
  assert.ok(!fake.calls.includes('POST /auth/v1/signup'), 'no account made just by looking');
  await p.click('#answers .ans >> nth=0');
  await waitState(p, 'verdict');
  assert.ok(fake.calls.includes('POST /auth/v1/signup'), 'the vote made a guest session');
  const me = uidOf(await session(p));
  assert.deepEqual((await votesOf(today, me)).map(v => v.choice), [0]);
  // Percentages on the answers, and no sign-in asked for before the verdict.
  const vals = await p.$$eval('#answers .ans-val', xs => xs.map(x => x.textContent));
  assert.ok(vals.every(v => /^\d+%$/.test(v)), 'percentages: ' + vals.join(', '));
  assert.equal(await p.$('.sheet'), null);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('signing in after the verdict keeps the vote, on the same account', async () => {
  const { p, ctx, errors } = await open('/', { init: { toured: true, born: '1999-04' } });
  await p.click('#answers .ans >> nth=1');
  await waitState(p, 'verdict|early-pct|early');
  const guest = uidOf(await session(p));
  assert.deepEqual((await votesOf(today, guest)).map(v => v.choice), [1]);
  // The offer comes after the verdict, as a card above the nav.
  await p.waitForSelector('#saveCard', { timeout: 6000 });
  assert.match(await p.textContent('#saveCard'), /Save your streak so you keep it on every device\./);
  await p.click('#saveCard >> text=Save my streak');
  await p.waitForSelector('.btn-google', { timeout: 6000 }).catch(async () => { throw new Error('no Google button. Errors: ' + errors.join(' / ') + ' | sheet: ' + await p.evaluate(() => document.querySelector('.sheet')?.innerText) + ' | toast: ' + await p.textContent('#toast')); });
  await p.click('.btn-google');
  await p.waitForURL(/fake-google/);
  await p.fill('#email', 'keeps-vote@example.com');
  await Promise.all([p.waitForURL(u => u.origin === site && !u.search.includes('code=')), p.click('#go')]);
  // Answered on an earlier load, today's question lives in Explore (2026-12-07).
  await p.goto(site + '/explore');
  await p.waitForSelector('#qcard', { state: 'visible' });
  await p.waitForFunction(() => document.querySelector('#qcard').dataset.state !== 'open');
  const after = uidOf(await session(p));
  assert.equal(after, guest, 'Google was linked to the guest account');
  const u = (await q('select is_anonymous, email from auth.users where id = $1', [after])).rows[0];
  assert.equal(u.is_anonymous, false); assert.equal(u.email, 'keeps-vote@example.com');
  assert.deepEqual((await votesOf(today, after)).map(v => v.choice), [1], 'still exactly one vote, the same one');
  assert.equal(await p.$$eval('#answers .ans[aria-pressed="true"]', xs => xs.map(x => x.dataset.i).join()), '1', 'the page still shows the answer');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a vote with no signal waits in the outbox and is counted once', async () => {
  const { p, ctx, errors } = await open('/');
  // A guest session first, so the vote is the only thing waiting.
  await p.evaluate(() => fetch('/').then(() => 1));
  fake.setOffline(true);
  await p.click('#answers .ans >> nth=0');
  await waitState(p, 'waiting');
  const waiting = await p.evaluate(() => new Promise(r => { const o = indexedDB.open('verd'); o.onsuccess = () => { const t = o.result.transaction('outbox').objectStore('outbox').getAll(); t.onsuccess = () => r(t.result.map(x => x.key)); }; o.onerror = () => r(null); }));
  assert.deepEqual(waiting, ['vote:' + today]);
  assert.match(await p.textContent('#status'), /Your answer is saved\.\s*It counts as soon as you're back online\./);
  assert.deepEqual(await p.$$eval('#answers .ans-val', xs => xs.map(x => x.textContent).filter(t => /%|^\d/.test(t))), [], 'no counts while it isn\'t in');
  // Tapped again and reloaded while offline: still one item, still nothing sent.
  await p.reload(); await p.waitForFunction(() => document.querySelectorAll('#navItems .nav-item').length);
  await waitState(p, 'waiting');
  const again = await p.evaluate(() => new Promise(r => { const o = indexedDB.open('verd'); o.onsuccess = () => { const t = o.result.transaction('outbox').objectStore('outbox').getAll(); t.onsuccess = () => r(t.result.length); }; }));
  assert.equal(again, 1);
  fake.setOffline(false);
  await p.evaluate(() => dispatchEvent(new Event('online')));
  await waitState(p, 'verdict');
  const me = uidOf(await session(p));
  assert.ok(me, 'a guest session once back');
  assert.deepEqual((await votesOf(today, me)).map(v => v.choice), [0], 'counted once');
  // Another flush (back from the background, another online event) sends nothing more.
  await p.evaluate(() => { dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')); });
  await p.waitForTimeout(800);
  assert.equal((await votesOf(today, me)).length, 1);
  assert.deepEqual(errors, []);
  await ctx.close();
});

// Debates (Thread 2) and Friends (Thread 3) are on by default since their checks passed (flags.js). Each still waits to
// download until it's opened, and ?flags=-name turns one off outside production.
test('the bottom bar is Home, Explore, + and Me; Debates open from Explore without loading on Today, stay out of sight when switched off, and load when opened', async () => {
  const dflt = await open('/');
  assert.deepEqual(await dflt.p.$$eval('#navItems > *', xs => xs.map(x => x.dataset.nav || x.id)), ['today', 'explore', 'navPlus', 'me']);
  assert.ok(!dflt.asked.some(x => /routes\/(debates|friends)\.js$/.test(x)), 'their code waits until opened: ' + dflt.asked.filter(x => /routes\//.test(x)).join(', '));
  await dflt.p.click('#navItems [data-nav="explore"]');
  await dflt.p.getByRole('link', { name: /All debates/ }).click();
  await dflt.p.waitForURL(/\/debates$/);
  await dflt.p.waitForSelector('.db-chips');
  assert.ok(dflt.asked.some(x => /routes\/debates\.js$/.test(x)), 'its code downloads when opened');
  assert.deepEqual(dflt.errors, []);
  await dflt.ctx.close();
  // Switched off (outside production): no nav item, the not-found screen, and the code never downloaded.
  const off = await open('/?flags=-debates,-friends');
  assert.deepEqual(await off.p.$$eval('#navItems .nav-item', xs => xs.map(x => x.dataset.nav)), ['today', 'explore', 'me']);
  assert.equal(await off.p.getAttribute('#navPlus', 'aria-label'), 'Create');
  for (const path of ['/debates', '/friends']){
    await off.p.goto(site + path);
    await off.p.waitForSelector('.nf-h');
    assert.equal(await off.p.textContent('.nf-h'), 'Nothing here', path + ' shows the not-found screen');
  }
  assert.ok(!off.asked.some(x => /routes\/(debates|friends)\.js$/.test(x)), 'their code is never downloaded: ' + off.asked.filter(x => /routes\//.test(x)).join(', '));
  assert.deepEqual(off.errors, []);
  await off.ctx.close();
});

test('the feed: grey shapes while it loads, Latest or Top, a "new posts" pill instead of a jump, and an end line', async () => {
  const author = await newUser(), fans = [await newUser(), await newUser(), await newUser()];
  const post = async (body, agoMin) => (await q("insert into public.posts (user_id, body, scope, status, created_at) values ($1, $2, 'world', 'approved', now() - make_interval(mins => $3)) returning id", [author, body, agoMin])).rows[0].id;
  await post('Is cereal a soup?', 5);
  const loved = await post('Should phones be banned at dinner?', 120);
  for (const f of fans) await q('insert into public.post_likes (post_id, user_id) values ($1, $2)', [loved, f]);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.clock.install();
  await p.goto(site + '/');
  await p.waitForSelector('.tf-post');
  const titles = () => p.$$eval('.tf-post .tf-title', xs => xs.map(x => x.textContent));
  assert.deepEqual((await titles()).slice(0, 2), ['Is cereal a soup?', 'Should phones be banned at dinner?'], 'Latest: newest first');
  await p.getByRole('button', { name: 'Top', exact: true }).click();
  assert.equal((await titles())[0], 'Should phones be banned at dinner?', 'Top: most flamed first');
  await p.getByRole('button', { name: 'Latest', exact: true }).click();
  await p.getByText("You're all caught up.").waitFor();
  // Someone posts: after a minute a pill says so, and the list doesn't move until it's tapped.
  await post('Pineapple on pizza?', 0);
  await p.clock.fastForward(61000);
  await p.getByRole('button', { name: '1 new post' }).waitFor();
  assert.equal((await titles())[0], 'Is cereal a soup?', 'nothing jumps before the tap');
  await p.getByRole('button', { name: '1 new post' }).click();
  await p.waitForFunction(() => document.querySelector('.tf-post .tf-title').textContent === 'Pineapple on pizza?');
  assert.equal(await p.locator('.tf-pill:visible').count(), 0, 'the pill goes away');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Ask the world: a question is submitted, upvoted, and becomes the day\'s question', async () => {
  const asker = await open('/queue?ask=1');
  await asker.p.waitForSelector('#askText');
  const text = 'Would you rather be a lighthouse keeper or a night train conductor for a year?';
  await asker.p.fill('#askText', text);
  const inputs = await asker.p.$$('.sheet .opts .input');
  await inputs[0].fill('Lighthouse'); await inputs[1].fill('Night train');
  await asker.p.click('.sheet >> text=Add to the queue');
  await asker.p.waitForSelector('#toast:not([hidden])', { timeout: 6000 }).catch(async () => { throw new Error('no toast; the form says: ' + await asker.p.textContent('.sheet .err')); });
  assert.match(await asker.p.textContent('#toast'), /Added\. It's #1 in the queue\./);
  const item = (await q('select id, user_id, status, answers from public.queue_items where text = $1', [text])).rows[0];
  assert.equal(item.status, 'queued'); assert.deepEqual(item.answers, ['Lighthouse', 'Night train']);
  assert.equal(item.user_id, uidOf(await session(asker.p)));
  // The asker can't upvote their own question. (Rows on the queue page: Today has its own short list of the top three.)
  await asker.p.waitForSelector('[data-view="queue"] .qlist .qrow');
  assert.match(await asker.p.textContent('[data-view="queue"] .qlist .qrow'), /Yours/);
  await asker.ctx.close();

  // Someone who has answered 3 daily questions upvotes it.
  const voter = await newUser();
  for (const d of [1, 2, 3]) await q("insert into public.votes (day, user_id, choice, country) values ($1, $2, 0, 'US')", [day(today, -d), voter]);
  const v = await open('/queue', { init: { sb: JSON.parse(fake.sessionFor(voter)) } });
  await v.p.waitForSelector('[data-view="queue"] .qlist .qrow .upv');
  await v.p.click('[data-view="queue"] .qlist .qrow .upv');
  await v.p.waitForFunction(() => document.querySelector('[data-view="queue"] .qlist .qrow .upv').getAttribute('aria-pressed') === 'true');
  await v.p.waitForTimeout(600);
  assert.equal((await q('select upvotes from public.queue_items where id = $1', [item.id])).rows[0].upvotes, 1);
  // Upvoting twice (a retry, a double tap that ends on "up") is still one upvote.
  await v.p.evaluate(() => dispatchEvent(new Event('online'))); await v.p.waitForTimeout(400);
  assert.equal((await q('select count(*)::int as n from public.queue_votes where item_id = $1', [item.id])).rows[0].n, 1);
  assert.deepEqual(v.errors, []);
  await v.ctx.close();

  // Two more upvoters (the minimum is 3), all before the cutoff that starts the day; then the day is decided.
  for (let i = 0; i < 2; i++) await q('insert into public.queue_votes (item_id, user_id) values ($1, $2)', [item.id, await newUser()]);
  await q("update public.queue_items set created_at = verd_private.day_start($1) - interval '2 hours' where id = $2", [today, item.id]);
  await q("update public.queue_votes set created_at = verd_private.day_start($1) - interval '1 hour' where item_id = $2", [today, item.id]);
  const builtIn = (await q('select text from public.questions where active_date = $1', [today])).rows[0].text;
  await q('delete from public.queue_days where day = $1', [today]);
  assert.equal((await q('select verd_private.open_day($1) as w', [today])).rows[0].w, String(item.id));
  const now = (await q('select text, created_by from public.questions where active_date = $1', [today])).rows[0];
  assert.equal(now.text, text); assert.equal(now.created_by, item.user_id);
  assert.equal((await q('select count(*)::int as n from public.questions where text = $1', [builtIn])).rows[0].n, 1, 'the built-in question moved to a later day, not lost');
  assert.equal((await q('select status from public.queue_items where id = $1', [item.id])).rows[0].status, 'promoted');

  // The page shows the promoted question, swapped in place over the built-in one it had in its HTML.
  const reader = await open('/');
  await reader.p.waitForFunction(t => document.querySelector('#qText').textContent === t, text, { timeout: 8000 });
  assert.deepEqual(await reader.p.$$eval('#answers .ans-label', xs => xs.map(x => x.textContent)), ['Lighthouse', 'Night train']);
  assert.deepEqual(reader.errors, []);
  await reader.ctx.close();
});

test('with no database, nothing but your own answer is shown: no counts, no percentages, no verdict', async () => {
  const plain = await serveSite(PORT + 10);   // api.js with no database settings, like a copy on someone's computer
  try{
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const p = await ctx.newPage(), errors = [], db = [];
    p.on('pageerror', e => errors.push(e.message));
    p.on('request', r => { if (!r.url().startsWith('http://localhost:' + (PORT + 10))) db.push(r.url()); });
    await p.goto('http://localhost:' + (PORT + 10) + '/');
    await p.waitForFunction(() => document.querySelectorAll('#navItems .nav-item').length);
    await p.click('#answers .ans >> nth=1');
    await waitState(p, 'device');
    const card = await p.innerText('#qcard');
    assert.match(card, /isn't connected to its database, so there are no other votes to show/);
    assert.doesNotMatch(card, /\d\s*%|\bvotes so far\b|verdict is in/i, 'no number that could look like other people\'s answers');
    assert.equal(await p.$$eval('#answers .ans', xs => xs.every(x => x.disabled)), true, 'the answer is locked');
    await p.reload(); await p.waitForFunction(() => document.querySelectorAll('#navItems .nav-item').length);
    assert.equal(await p.$eval('#answers .ans[data-i="1"]', b => b.getAttribute('aria-pressed')), 'true', 'kept on this browser');
    assert.deepEqual(db, [], 'it asks no other site for anything');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally { plain.close(); }
});
