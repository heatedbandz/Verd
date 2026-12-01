// Life after the opening, driven in Chromium at iPhone size: the drift behind a slide (only on screen, never in the
// background, out of the way while a vote lands), the light from a tap, the percentage landing, the VERDICT IN stamp
// (once a day, never after a reload), the streak and badge moments (and nothing for a missed day), the picture on an
// empty feed, everything still and finished with Reduce Motion on, and the frames it all costs with the CPU slowed 4×.
//
//   node --test tests/motion.mjs     (needs Postgres and Playwright)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';
import { serveSite, pointAt } from './serve.mjs';
import { shares } from '../core.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_motion', PORT = 8096;
const DATA = JSON.parse(/id="verd-data">([\s\S]*?)<\/script>/.exec(readFileSync(new URL('../index.html', import.meta.url), 'utf8'))[1]);
let fake, site, browser, pool, today, seeded = [];

// Today in Los Angeles, and its number counted from the first question (how app.js counts days).
const la = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
const dayN = () => Math.round((Date.parse(la() + 'T00:00:00Z') - Date.parse(DATA.start + 'T00:00:00Z')) / 864e5);
const keyOf = n => new Date(Date.parse(DATA.start + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  pool = new pg.Pool({ connectionString: url.toString() });
  await pool.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await pool.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await pool.query(PACIFIC_ALREADY);
  today = (await pool.query('select verd_private.today()::text as d')).rows[0].d;
  const user = async () => (await pool.query('insert into auth.users (id) values (gen_random_uuid()) returning id')).rows[0].id;
  for (const [choice, k] of [8, 4].entries()) for (let i = 0; i < k; i++) {
    const id = await user(); seeded.push(id);
    await pool.query('insert into public.votes (day, user_id, choice, country) values ($1, $2, $3, $4)', [today, id, choice, 'US']);
  }
  // One person's post, so the feed has its tabs (and an empty one to look at).
  await pool.query(`insert into public.posts (user_id, body, scope, status, country, color, reviewed_at) values ($1, 'Pineapple on pizza?', 'world', 'approved', 'US', 0, now())`, [await user()]);
  fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54396 });
  site = await serveSite(PORT);
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); site?.close(); await fake?.close(); await pool?.end(); });

// A phone. db: on the stand-in database (else no database at all, so this phone counts its own streak).
async function open({ db = true, reduce = false, items = {} } = {}) {
  await pool.query('delete from public.votes where day = $1 and not (user_id = any($2))', [today, seeded]);   // the same 12 answers every time
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
    reducedMotion: reduce ? 'reduce' : 'no-preference', locale: 'en-US', timezoneId: 'America/Los_Angeles' });
  if (db) await ctx.route('**/app.js', async route => { const r = await route.fetch(); await route.fulfill({ response: r, body: pointAt(await r.text(), fake.url, fake.anonKey) }); });
  await ctx.addInitScript(items => {
    if (!sessionStorage.getItem('seeded')) { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); }
    // every light from a tap that comes up, and the frame clock
    window.__blooms = 0;
    new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.classList && n.classList.contains('bloom')) window.__blooms++; })
      .observe(document, { childList: true, subtree: true });
    window.__frames = ms => new Promise(res => { const ts = [], t0 = performance.now(); const f = t => { ts.push(t); if (t - t0 < ms) requestAnimationFrame(f); else res(ts); }; requestAnimationFrame(f); });
  }, { es_nudgeOff: '99999', es_stats: '"yes"', es_born: '"2009-04"', es_country: '"US"', es_intro: JSON.stringify(JSON.stringify(la())), ...items });
  const p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(`http://localhost:${PORT}/verd/`); await p.waitForSelector('.slide[data-id=daily] .ans'); await p.waitForTimeout(900);
  return { p, ctx, errors };
}
const answerAndGuess = async p => { await p.click('.slide[data-id=daily] .ans'); await (await p.waitForSelector('[data-guess=most]')).click(); };
const drift = p => p.evaluate(() => document.getAnimations().filter(a => a.animationName === 'drift').map(a => a.playState));
const stampOn = (p, i) => p.evaluate(i => { const a = document.querySelectorAll('.slide[data-id=daily] .apct')[i];
  const s = getComputedStyle(a, '::after'); return { content: s.content, opacity: s.opacity, bg: s.backgroundColor }; }, i);

test('the vote: a light blooms from the tap, the percentage lands on the real number, and VERDICT IN stamps your answer', async () => {
  const { p, ctx, errors } = await open();
  await answerAndGuess(p);
  await p.waitForSelector('.slide[data-id=daily] .ans.mine.stamp', { timeout: 3000 });
  await p.waitForTimeout(900);
  assert.ok(await p.evaluate(() => window.__blooms) >= 2, 'a light for the answer and one for the guess');
  assert.equal(await p.locator('.bloom').count(), 0, 'and they clean up after themselves');
  const shown = await p.$$eval('.slide[data-id=daily] .apct', es => es.map(e => e.textContent));
  assert.deepEqual(shown, shares([9, 4]).map(x => x + '%'), 'lands exactly on the database\'s numbers, and the stamp is not part of the number');
  assert.equal(await p.locator('.slide[data-id=daily] .apct.land').count(), 2);
  const mine = await stampOn(p, 0), other = await stampOn(p, 1);
  assert.match(mine.content, /Verdict\\A in|Verdict\n in/i); assert.equal(mine.opacity, '1');
  assert.equal(other.content, 'none', 'only your answer is stamped');
  assert.equal(await p.locator('.stamp,.stamped').count(), 1);
  // once a day: a reload (or coming back later) shows the verdict without the stamp
  await p.reload(); await p.waitForSelector('.slide[data-id=daily] .apct'); await p.waitForTimeout(1500);
  assert.equal(await p.locator('.stamp,.stamped').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('the drift: only on the slides on screen, still in the background, and out of the way while a vote lands', async () => {
  const { p, ctx, errors } = await open();
  const on = await drift(p);
  assert.ok(on.length >= 1 && on.length <= 2, 'one slide on screen (two mid-swipe), not the whole feed: ' + on.length);
  assert.ok(on.every(s => s === 'running'));
  const hide = hidden => p.evaluate(h => { Object.defineProperty(document, 'visibilityState', { value: h ? 'hidden' : 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
  await hide(true); assert.ok((await drift(p)).every(s => s === 'paused'), 'paused while Verd is in the background');
  await hide(false); assert.ok((await drift(p)).every(s => s === 'running'));
  await p.click('.slide[data-id=daily] .ans'); await p.waitForTimeout(150);
  assert.deepEqual(await drift(p), [], 'steps out while the vote lands');
  await p.waitForTimeout(2700); assert.ok((await drift(p)).length >= 1, 'and comes back after');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Reduce Motion: nothing moves or blooms, and the verdict still looks finished', async () => {
  const { p, ctx, errors } = await open({ reduce: true });
  assert.deepEqual(await drift(p), []);
  await answerAndGuess(p); await p.waitForTimeout(400);
  assert.equal(await p.evaluate(() => window.__blooms), 0);
  assert.equal(await p.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').length), 0, 'nothing is animating');
  assert.deepEqual(await p.$$eval('.slide[data-id=daily] .apct', es => es.map(e => e.textContent)), shares([9, 4]).map(x => x + '%'));
  const mine = await stampOn(p, 0);
  assert.notEqual(mine.content, 'none', 'the stamp is there, still'); assert.equal(mine.opacity, '1');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('streak: a ring and a pop when it grows, and nothing at all after a missed day', async () => {
  const n = dayN();
  // answered yesterday, on a 3-day streak: today makes 4
  let { p, ctx } = await open({ db: false, items: { es_streakState: JSON.stringify({ v: 2, last: n - 1, streak: 3, freezes: 0, best: 3 }), es_chipLast: '3' } });
  await p.click('.slide[data-id=daily] .ans'); await p.waitForSelector('#chip:not([hidden])', { timeout: 3000 });
  assert.equal(await p.textContent('#chipN'), '4');
  assert.ok(await p.evaluate(() => document.getElementById('chip').classList.contains('up')), 'the streak grew: ring and pop');
  await ctx.close();
  // last answered 5 days ago with no freezes: a fresh start, with no celebration and nothing said about it
  ({ p, ctx } = await open({ db: false, items: { es_streakState: JSON.stringify({ v: 2, last: n - 5, streak: 3, freezes: 0, best: 3 }), es_chipLast: '3' } }));
  await p.click('.slide[data-id=daily] .ans'); await p.waitForSelector('#chip:not([hidden])', { timeout: 3000 });
  assert.equal(await p.textContent('#chipN'), '1');
  assert.ok(!await p.evaluate(() => document.getElementById('chip').classList.contains('up')));
  assert.doesNotMatch(await p.evaluate(() => document.body.innerText), /\blost\b|broke|missed/i);
  await ctx.close();
});

test('a badge going up: its medal pops in the message, and again on Me the first time you look', async () => {
  const n = dayN(), myVotes = {};
  for (let k = 1; k <= 9; k++) myVotes[keyOf(n - k)] = { choice: 0, country: 'US', q: 'An earlier question' };   // the next answer is the 10th
  const { p, ctx, errors } = await open({ db: false, items: { es_myVotes: JSON.stringify(myVotes), es_badgeLv: JSON.stringify({ answers: 1 }) } });
  await p.click('.slide[data-id=daily] .ans');
  await p.waitForFunction(() => document.getElementById('toast').dataset.medal, null, { timeout: 5000 });
  assert.equal(await p.textContent('#toast'), 'Answers badge: up to Silver!', 'the words are as they were');
  assert.deepEqual(await p.evaluate(() => { const t = document.getElementById('toast'); return [t.dataset.medal, t.classList.contains('t2')]; }), ['S', true]);
  await p.click('#navMe'); await p.waitForSelector('#badges .badge');
  assert.equal(await p.locator('#badges .badge.fresh').count(), 1, 'the new level pops on Me');
  assert.equal(await p.locator('#badges .badge.fresh .tiers i.on').count(), 2, 'two of its five levels are lit');
  await p.click("#navHome"); await p.click('#navMe'); await p.waitForSelector('#badges .badge');
  assert.equal(await p.locator('#badges .badge.fresh').count(), 0, 'only the first time');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('an empty feed shows a picture of what will be there, not a bare line', async () => {
  const { p, ctx } = await open();
  await p.click('#scopes .scope:text-is("City")'); await p.waitForTimeout(400);
  const end = '.slide[data-id=end]';
  assert.match(await p.textContent(end), /Where are you\?/);
  assert.equal(await p.locator(end + ' .eart[aria-hidden=true] i').count(), 3);
  await ctx.close();
});

test('frames with the CPU slowed 4×: the drift costs none, and the reveal no more than it did before', async () => {
  const idle = [], reveal = [];
  for (let run = 0; run < 3; run++) {
    const { p, ctx } = await open(); await p.waitForTimeout(2500);
    const cdp = await ctx.newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const gaps = ts => ts.slice(1).map((t, i) => t - ts[i]);
    idle.push(gaps(await p.evaluate(() => window.__frames(3000))).filter(g => g > 20).length);
    await p.click('.slide[data-id=daily] .ans'); await p.waitForSelector('[data-guess]'); await p.waitForTimeout(500);
    const fr = p.evaluate(() => window.__frames(1800)); await p.click('[data-guess=most]');
    reveal.push(gaps(await fr).filter(g => g > 20).length);
    await ctx.close();
  }
  console.log(`# frames over 20 ms (4× CPU), per run: sitting on the question ${idle.join(', ')}; the reveal ${reveal.join(', ')}`);
  // Before this change: no long frames sitting on the question, and one in the reveal (the cross-fade starting), every
  // run. The middle of three runs is what's compared, so one stray frame from the machine itself doesn't fail it.
  const mid = l => [...l].sort((a, b) => a - b)[1];
  assert.ok(mid(idle) === 0, 'the drift causes long frames');
  assert.ok(mid(reveal) <= 1, 'the reveal has more long frames than before');
});
