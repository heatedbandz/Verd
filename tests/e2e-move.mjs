// Moving from Verd's old address to the new site, in Chromium, with two sites on this machine standing in for them:
// http://127.0.0.1:8201/Verd/ plays the old address (GitHub Pages) and http://localhost:8202/ the new site.
// To the browser they're different sites, like heatedbandz.github.io and vercel.app, so neither can read what the
// other saved. The old address first serves the real old Verd (main before v2, from git) against fake-supabase.mjs,
// then switches to forward/, the way .github/workflows/pages.yml switches it.
//
// A phone that used the old Verd comes over with its sign-in (the same account), answers, streak, name and
// friends; its old offline copy takes itself off; and the old address never talks to the database again. Links
// opened at the old address still work, new visitors go straight through, nothing already saved on the new site is
// replaced, and neither a made-up link carrying someone else's sign-in nor a copy meant for another tab gets in.
//
//   node --test tests/e2e-move.mjs     (needs Postgres, Playwright, and this repo's git history)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';
import { serveSite, pointAt } from './serve.mjs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const OLD_VERD = 'e96c73bda009a7a256af202057d5a31de797bb8d';   // what pages.yml serves until the switch
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_e2e_move';
const OLD = 'http://127.0.0.1:8201/Verd/', NEW = 'http://localhost:8202/';
const OLD_SITE = new URL(OLD).origin, NEW_SITE = new URL(NEW).origin;
const LIVE_HOST = new URL(JSON.parse(readFileSync(new URL('../live-project.json', import.meta.url), 'utf8')).url).host;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.md': 'text/plain' };
let fake, oldServer, newServer, browser, today;
let mode = 'old', holdCarry = false;   // what the old address serves: the old Verd, or forward/
const served = [];                     // every page the old address served, as "mode /path"

const day = (base, delta) => { const d = new Date(base + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); };
const q = async (sql, args = []) => (await fake.pool.query(sql, args)).rows;
const git = new Map();
const fromGit = p => { if (!git.has(p)) { try { git.set(p, execFileSync('git', ['show', OLD_VERD + ':' + p], { cwd: ROOT, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { git.set(p, null); } } return git.get(p); };

// The old address. Until the switch: the old Verd's own files, its database settings swapped for the stand-in's.
// After it: forward/ with the new address filled in, and the old core.js, manifest and icons (as pages.yml does).
function oldFile(p) {
  const name = p.slice(1);
  if (mode === 'old') {
    const raw = fromGit(name);
    if (!raw || p !== '/app.js') return raw;
    const js = raw.toString().replace(/supabaseUrl: "[^"]*"/, 'supabaseUrl: ' + JSON.stringify(fake.url)).replace(/supabaseKey: "[^"]*"/, 'supabaseKey: ' + JSON.stringify(fake.anonKey));
    if (!js.includes(fake.url) || js.includes(LIVE_HOST)) throw new Error('the old app.js is not pointed at the stand-in');
    return Buffer.from(js);
  }
  if (name === 'carry.html' && holdCarry) return Buffer.from('<!doctype html><title>held</title><p>held');
  if (['index.html', '404.html', 'carry.html', 'hop.js', 'app.js', 'sw.js'].includes(name))
    return Buffer.from(readFileSync(path.join(ROOT, 'forward', name), 'utf8').replaceAll('__NEW_ADDRESS__', NEW));
  if (name === 'core.js' || name === 'manifest.webmanifest' || name.startsWith('icons/')) return fromGit(name);
  return null;
}
function startOld(port) {
  const s = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (!p.startsWith('/Verd/')) { res.writeHead(404); return res.end(); }
    p = p.slice('/Verd'.length); if (p.endsWith('/')) p += 'index.html';
    served.push(mode + ' ' + p);
    let body = oldFile(p), status = 200, type = TYPES[path.extname(p)] || 'application/octet-stream';
    if (!body && mode === 'forward') { body = oldFile('/404.html'); status = 404; type = 'text/html'; }   // like GitHub Pages
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(body);
  });
  return new Promise(r => s.listen(port, '127.0.0.1', () => r(s)));
}

before(async () => {
  assert.ok(fromGit('app.js'), 'the old Verd (' + OLD_VERD + ') is in this repo\'s history');
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  const setup = new pg.Pool({ connectionString: url.toString() });
  await setup.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await setup.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await setup.query(PACIFIC_ALREADY);
  today = (await setup.query('select verd_private.today()::text as d')).rows[0].d;
  await setup.end();
  fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54381 });
  oldServer = await startOld(8201);
  // The new site: this repo as it is, pointed at the stand-in, and asking the old address above for what phones saved.
  newServer = await serveSite(8202, (p, body) => {
    if (p === '/api.js') return pointAt(body.toString(), fake.url, fake.anonKey);
    if (p === '/moved.js') {
      const js = body.toString();
      if (!js.includes('"https://heatedbandz.github.io/Verd/"')) throw new Error('moved.js no longer names the old address');
      return js.replace('"https://heatedbandz.github.io/Verd/"', JSON.stringify(OLD));
    }
    return body;
  });
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); oldServer?.close(); newServer?.close(); await fake?.close(); });

// A phone. It never reaches a real Supabase project: everything here talks to the stand-in.
async function phone() {
  const ctx = await browser.newContext({ ...devices['iPhone 14'], locale: 'en-US', timezoneId: 'America/Los_Angeles' });
  ctx.reached = [];
  ctx.on('request', r => { if (/supabase\.co/.test(r.url())) ctx.reached.push(r.url()); });
  return ctx;
}
// Everything a site saved on this phone, from a page of that site that doesn't send anyone anywhere.
async function savedOn(ctx, site) {
  const p = await ctx.newPage(); await p.goto(site + 'manifest.webmanifest');
  const s = await p.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('es_')).map(k => [k, localStorage.getItem(k)])));
  await p.close(); return s;
}
async function saveOn(ctx, site, items) {
  const p = await ctx.newPage(); await p.goto(site + 'manifest.webmanifest');
  await p.evaluate(items => { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); }, items);
  await p.close();
}
async function account() {
  const id = (await q('insert into auth.users (id) values (gen_random_uuid()) returning id'))[0].id;
  const c = await fake.pool.connect();
  try {
    await c.query('begin'); await c.query('set local role authenticated');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: id, role: 'authenticated' })]);
    const code = (await c.query('select public.my_profile() as r')).rows[0].r.code;
    await c.query('commit'); return { id, code };
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
}
const carries = from => served.slice(from).filter(s => s === 'forward /carry.html').length;
const fromOld = () => fake.from.filter(f => f.startsWith(OLD_SITE + ' ')).length;
const until = async (ok, ms = 10000) => { const end = Date.now() + ms; while (!(await ok())) { if (Date.now() > end) throw new Error('timed out'); await new Promise(r => setTimeout(r, 100)); } };
// Running against the database: the old Verd says Live; the new one has drawn its nav (after its router started).
const live = p => p.waitForFunction(() => /^Live/.test(document.getElementById('mode')?.textContent || '') || document.querySelectorAll('#navItems .nav-item').length > 0, null, { timeout: 15000 });

test('a phone that used the old Verd moves with its sign-in, answers, streak, name and friends, and the old address never uses them again', async () => {
  mode = 'old';
  const ctx = await phone(), p = await ctx.newPage(), friend = await account();
  await p.goto(OLD); await live(p);
  const picked = (await p.innerText('.slide[data-id=daily] .ans >> nth=0')).trim();
  await p.click('.slide[data-id=daily] .ans:not(:disabled) >> nth=0');
  await p.waitForFunction(() => JSON.parse(localStorage.getItem('es_outbox') || '[]').length === 0 && (JSON.parse(localStorage.getItem('es_sb') || 'null') || {}).rt, null, { timeout: 10000 });
  await p.click('#navMe'); await p.fill('#myname', 'Robin'); await p.dispatchEvent('#myname', 'change');
  await p.goto(OLD + '?from=link#f=' + friend.code + '&n=Sam'); await live(p);
  await until(async () => (await q('select 1 from public.friend_adds where user_id = $1 and code = $2', [fake.userOf(JSON.parse(await p.evaluate(() => localStorage.getItem('es_sb'))).at), friend.code])).length > 0);
  await p.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });   // the old offline copy is in
  const before = await savedOn(ctx, OLD), uid = fake.userOf(JSON.parse(before.es_sb).at);
  assert.ok(uid, 'the old Verd signed in');
  assert.equal(JSON.parse(before.es_myVotes)[today].choice, 0);
  // The three days before today were answered too (on those days), so the database counts a 4-day streak.
  for (const k of [1, 2, 3]) await q("insert into public.votes (day, user_id, choice, country, created_at) values ($1::date, $2, 1, 'US', $1::date + interval '12 hours')", [day(today, -k), uid]);

  // The switch. The next launch opens the old offline copy, which finds sw.js changed, takes itself off and reloads.
  mode = 'forward'; const mark = served.length, db = fake.from.length;
  await p.goto(OLD);
  await p.waitForURL(NEW, { timeout: 20000 }); await live(p);
  // Today's answer came along: the new site shows it picked, with no second tap.
  await p.waitForSelector('#answers .ans[aria-pressed="true"]', { timeout: 10000 });
  // (by its place: the old Verd's built-in wording for today may differ from the database's, which the new site shows)
  assert.equal(await p.getAttribute('#answers .ans[aria-pressed="true"]', 'data-i'), '0', 'the first answer, ' + picked + ' on the old site');
  assert.equal(p.url(), NEW, 'nothing it carried stays in the address bar');
  assert.equal(carries(mark), 1, 'the new site asked for the copy once');
  const after = await savedOn(ctx, NEW);
  assert.equal(fake.userOf(JSON.parse(after.es_sb).at), uid, 'the same account, signed in');
  assert.equal(JSON.parse(after.es_myVotes)[today].choice, 0, "today's answer");
  assert.equal(JSON.parse(after.es_myName), 'Robin');
  assert.equal(JSON.parse(after.es_nicks)[friend.code], 'Sam');
  assert.ok(JSON.parse(after.es_friends).includes(friend.code), 'the friend');
  await p.click('#navItems [data-nav="me"]');
  await p.waitForFunction(() => /\b4\s+day streak/.test(document.querySelector('.page')?.innerText || ''), null, { timeout: 10000 });   // the database's count, for the same account
  const newCalls = fake.from.slice(db).filter(f => f.startsWith(NEW_SITE + ' '));
  assert.ok(!newCalls.some(f => / \/auth\/v1\/signup$/.test(f)), 'no new account was made: ' + newCalls.join(', '));
  assert.ok(newCalls.some(f => / \/rest\/v1\/rpc\//.test(f)), 'the new site used the account');

  // The old offline copy is gone, and from now on the old address only forwards: it never touches the database.
  const look = await ctx.newPage(); await look.goto(OLD + 'manifest.webmanifest');
  assert.equal(await look.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0, 'no offline copy left at the old address');
  await look.close();
  await p.waitForTimeout(500);
  const quiet = fromOld(), again = served.length;
  for (const link of [OLD, OLD + 'index.html', OLD + 'README.md']) { await p.goto(link); await p.waitForURL(NEW, { timeout: 10000 }); await live(p); }
  assert.equal(fromOld(), quiet, 'the old address made no database calls');
  assert.equal(carries(again), 0, 'nothing is carried again once the new site has it');
  assert.deepEqual(ctx.reached, []);
  await ctx.close();
});

test('links opened at the old address still work: a day\'s results and an invite, for a phone that used it and for a new visitor', async () => {
  mode = 'forward';
  const friend = await account(), me = await account(), yday = day(today, -1);
  await q("insert into public.votes (day, user_id, choice, country, created_at) values ($1::date, $2, 0, 'US', $1::date + interval '12 hours')", [yday, me.id]);
  const link = OLD + '?d=' + yday + '#f=' + friend.code + '&n=Sam%20(cousin)';
  for (const used of [true, false]) {
    const ctx = await phone(), p = await ctx.newPage(), mark = served.length;
    if (used) await saveOn(ctx, OLD, { es_sb: fake.sessionFor(me.id), es_myVotes: JSON.stringify({ [yday]: { choice: 0, country: 'US' } }) });
    await p.goto(link);
    await p.waitForURL(u => u.href.startsWith(NEW) && !/moved\.html/.test(u.href), { timeout: 15000 }); await live(p);
    await p.waitForURL(u => u.pathname === '/archive' && u.searchParams.get('d') === yday, { timeout: 10000 });   // yesterday's results open
    await p.waitForSelector('.page-head h1');
    const s = await savedOn(ctx, NEW);
    const inv = JSON.parse(s.es_invite || '{}');
    assert.deepEqual([inv.code, inv.name], [friend.code, 'Sam cousin'], 'the invite was taken (a name keeps letters and spaces)');
    assert.equal(carries(mark), used ? 1 : 0, used ? 'its saved data came over' : 'a new visitor goes straight through');
    if (used) assert.equal(fake.userOf(JSON.parse(s.es_sb).at), me.id);
    else assert.equal(s.es_sb, undefined, 'a new visitor has no sign-in until their first answer');
    assert.deepEqual(ctx.reached, []);
    await ctx.close();
  }
});

test('nothing already saved on the new site is replaced', async () => {
  mode = 'forward';
  const a = await account(), b = await account(), ctx = await phone(), p = await ctx.newPage(), mark = served.length;
  await saveOn(ctx, OLD, { es_sb: fake.sessionFor(a.id), es_myVotes: JSON.stringify({ [day(today, -1)]: { choice: 1, country: 'US' } }), es_myName: '"Old me"' });
  await saveOn(ctx, NEW, { es_sb: fake.sessionFor(b.id), es_myVotes: JSON.stringify({ [day(today, -2)]: { choice: 0, country: 'US' } }), es_myName: '"New me"' });
  await p.goto(OLD); await p.waitForURL(NEW, { timeout: 15000 }); await live(p);
  const s = await savedOn(ctx, NEW);
  assert.equal(fake.userOf(JSON.parse(s.es_sb).at), b.id);
  assert.equal(JSON.parse(s.es_myName), 'New me');
  assert.equal(carries(mark), 0, 'the old copy was never asked for');
  await ctx.close();
});

test("a made-up link can't sign anyone in, and a copy only lands in the tab that asked for it, once", async () => {
  mode = 'forward';
  const intruder = await account(), me = await account();
  const forged = data => encodeURIComponent(JSON.stringify(data));
  // Someone sends a link with their own account in it, hoping to read what you answer next.
  {
    const ctx = await phone(), p = await ctx.newPage();
    await p.goto(NEW + 'moved.html#carryn=' + 'ab'.repeat(16) + '&back=&carry=' + forged({ es_sb: fake.sessionFor(intruder.id), es_myName: '"Mallory"' }));
    await p.waitForURL(NEW, { timeout: 10000 });
    const s = await savedOn(ctx, NEW);
    assert.equal(s.es_sb, undefined); assert.equal(s.es_myName, undefined);
    assert.deepEqual(ctx.reached, []);
    await ctx.close();
  }
  // A real copy, asked for in one tab, opened in another: refused there. In its own tab it lands, and only once.
  const ctx = await phone(), a = await ctx.newPage();
  await saveOn(ctx, OLD, { es_sb: fake.sessionFor(me.id), es_myVotes: JSON.stringify({ [day(today, -1)]: { choice: 1, country: 'US' } }) });
  holdCarry = true;
  await a.goto(OLD); await a.waitForURL(/\/Verd\/carry\.html#n=[0-9a-f]{32}&back=$/, { timeout: 10000 });
  const nonce = /#n=([0-9a-f]{32})/.exec(a.url())[1];
  holdCarry = false;
  const copy = forged(await savedOn(ctx, OLD));
  const b = await ctx.newPage();
  await b.goto(NEW + 'moved.html#carryn=' + nonce + '&back=&carry=' + copy); await b.waitForURL(NEW, { timeout: 10000 });
  assert.equal((await savedOn(ctx, NEW)).es_sb, undefined, 'not in another tab');
  await a.reload(); await a.waitForURL(NEW, { timeout: 10000 });   // carry.html, for real this time
  assert.equal(fake.userOf(JSON.parse((await savedOn(ctx, NEW)).es_sb).at), me.id, 'in the tab that asked');
  // The same copy again, after this phone's own sign-in has moved on: never taken twice.
  await saveOn(ctx, NEW, { es_sb: 'null', es_myVotes: '{}' });
  await a.goto(NEW + 'moved.html#carryn=' + nonce + '&back=&carry=' + copy); await a.waitForURL(NEW, { timeout: 10000 });
  assert.equal(JSON.parse((await savedOn(ctx, NEW)).es_sb), null, 'a used code is spent');
  await ctx.close();
});

test("pages that aren't there any more forward too, a huge save still brings what matters, and nothing goes round in circles", async () => {
  mode = 'forward';
  {
    const ctx = await phone(), p = await ctx.newPage();
    await p.goto(OLD + 'PLAN.md?x=1#f=ZZZZZZ');
    await p.waitForURL(NEW + '?x=1', { timeout: 10000 });   // the app took the (unknown) friend code off
    await ctx.close();
  }
  {
    const me = await account(), ctx = await phone(), p = await ctx.newPage(), mark = served.length;
    await saveOn(ctx, OLD, { es_sb: fake.sessionFor(me.id), es_myVotes: JSON.stringify({ [day(today, -1)]: { choice: 1, country: 'US' } }), es_draft: JSON.stringify('x'.repeat(300000)) });
    await p.goto(OLD); await p.waitForURL(NEW, { timeout: 15000 });
    const s = await savedOn(ctx, NEW);
    assert.equal(carries(mark), 1);
    assert.equal(fake.userOf(JSON.parse(s.es_sb).at), me.id);
    assert.equal(JSON.parse(s.es_myVotes)[day(today, -1)].choice, 1);
    assert.equal(s.es_draft, undefined, 'the long draft stayed behind');
    await ctx.close();
  }
  {
    // The new site asks, and the old address has nothing: it opens Verd, and doesn't ask again in this tab.
    const ctx = await phone(), p = await ctx.newPage(), mark = served.length;
    await p.goto(NEW + 'moved.html#back=' + encodeURIComponent('?d=' + day(today, -1)));
    await p.waitForURL(u => u.href.startsWith(NEW) && !/moved\.html/.test(u.href), { timeout: 10000 });
    assert.equal(carries(mark), 1);
    await p.goto(NEW + 'moved.html#back='); await p.waitForURL(NEW, { timeout: 10000 });
    assert.equal(carries(mark), 1, 'asked once per tab');
    await ctx.close();
  }
});
