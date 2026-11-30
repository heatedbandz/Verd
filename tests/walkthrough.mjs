// The friction walkthrough for a checkpoint: the BUILT app (Vite, its page CSP, the service worker) on an iPhone-sized
// Chromium, against the stand-in Supabase on a throwaway local database, from opening Verd to having an @name.
// It counts the taps, takes a screenshot at each step and lists everything the console said. Not a pass/fail test:
// it's what the checkpoint report's walkthrough is written from.
//
//   node tests/walkthrough.mjs <folder for screenshots>
//   (needs Postgres 14+; set DATABASE_URL, default postgres://postgres:postgres@localhost:5432/postgres)
import { readFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const OUT = path.resolve(process.argv[2] || 'walkthrough'); mkdirSync(OUT, { recursive: true });
const ROOT = path.resolve(new URL('..', import.meta.url).pathname), DIST = path.join(OUT, 'dist');
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_walkthrough';
const FAKE_PORT = 54361, SITE_PORT = 4182;

// A throwaway database with setup.sql, on Pacific days, and 14 answers from other test accounts so today's verdict shows.
const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
const pool = new pg.Pool({ connectionString: url.toString() });
await pool.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
await pool.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
await pool.query(PACIFIC_ALREADY);
const today = (await pool.query('select verd_private.today()::text as d')).rows[0].d;
for (let i = 0; i < 14; i++) {
  const id = (await pool.query('insert into auth.users (id) values (gen_random_uuid()) returning id')).rows[0].id;
  await pool.query('insert into public.votes (day, user_id, choice, country) values ($1, $2, $3, $4)', [today, id, i % 3 ? 0 : 1, 'US']);
}
await pool.end();
const fake = await startFakeSupabase({ databaseUrl: url.toString(), port: FAKE_PORT });

// The real build, pointed at the stand-in, served the way Vercel serves it (brotli, cache headers).
execFileSync('npx', ['vite', 'build', '--outDir', DIST, '--emptyOutDir'], { cwd: ROOT, stdio: 'ignore',
  env: { ...process.env, VITE_SUPABASE_URL: fake.url, VITE_SUPABASE_KEY: fake.anonKey, NO_COLOR: '1' } });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.map': 'application/json' };
const site = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(DIST, p);
  if (!f.startsWith(DIST) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  let body = readFileSync(f); const h = { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" };
  if (/\.(html|js|json|webmanifest)$/.test(f)) { body = zlib.brotliCompressSync(body); h['Content-Encoding'] = 'br'; }
  res.writeHead(200, h); res.end(body);
}).listen(SITE_PORT);

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 14'], locale: 'en-US', timezoneId: 'America/Los_Angeles' });
await ctx.addInitScript(() => document.addEventListener('securitypolicyviolation', e => console.error('CSP blocked ' + e.blockedURI + ' (' + e.violatedDirective + ')')));
const p = await ctx.newPage(), said = [], steps = [];
p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') said.push(m.type() + ': ' + m.text()); });
p.on('pageerror', e => said.push('page error: ' + e.message));
p.on('requestfailed', r => said.push('request failed: ' + r.url() + ' ' + (r.failure() || {}).errorText));
let taps = 0, n = 0;
const tap = async (sel, why) => { await p.click(sel); taps++; steps.push(`tap ${taps}: ${why}`); };
const shot = async name => { await p.screenshot({ path: path.join(OUT, String(++n).padStart(2, '0') + '-' + name + '.png') }); steps.push('  screenshot ' + name); };

const t0 = Date.now();
await p.goto(`http://localhost:${SITE_PORT}/`); await p.waitForSelector('.slide[data-id=daily] h2');
steps.push(`opened: today's question on screen in ${Date.now() - t0} ms (${await p.innerText('.slide[data-id=daily] h2')})`);
await p.waitForTimeout(800); await shot('open');
await tap('.slide[data-id=daily] .ans >> nth=0', 'answer'); await p.waitForSelector('[data-guess]'); await p.waitForTimeout(500); await shot('guess');
await tap('[data-guess=most]', 'guess "most"'); await p.waitForTimeout(2200); await shot('verdict');
steps.push('  verdict: ' + (await p.innerText('.slide[data-id=daily]')).split('\n').filter(Boolean).slice(0, 6).join(' | '));
const card = await p.waitForSelector('#nudge:not([hidden])', { timeout: 5000 }).then(() => p.innerText('#nudgeTitle'), () => null);
steps.push(card ? '  card: ' + card : '  (no Day 1 card)');
steps.push('  fit: ' + (await p.$eval('.slide[data-id=daily]', s => [...s.classList].filter(c => c.startsWith('fit')).join(' ')) || 'full size'));
await p.waitForTimeout(400); await shot('day1-card');
await tap('#nudgeGo', 'Get my @name'); await p.waitForSelector('#signup:not([hidden])'); await p.waitForTimeout(400); await shot('signup-1-age');
await p.selectOption('#suMonth', '04'); taps++; steps.push(`tap ${taps}: month`);
await p.selectOption('#suYear', String(new Date().getFullYear() - 16)); taps++; steps.push(`tap ${taps}: year`);
await tap('#suNext', 'Continue'); await p.waitForTimeout(300); await shot('signup-2-google');
await tap('#suGo', 'Continue with Google');
await p.waitForURL(/fake-google/); await p.fill('#email', 'walkthrough@verd.test'); taps++; steps.push(`tap ${taps}: Google account (stand-in)`);
await Promise.all([p.waitForURL(u => u.port === String(SITE_PORT)), p.click('#go')]);
await p.waitForSelector('#signup:not([hidden]) #suName', { timeout: 8000 }); await p.waitForTimeout(400); await shot('signup-3-name');
await p.fill('#suName', 'walker'); steps.push('typed: walker');
await p.waitForSelector('#suDone:not([disabled])'); await shot('signup-3-free');
await tap('#signup .emojis button[aria-label="Rocket"]', 'picture');
await tap('#suDone', 'Done'); const toName = taps; await p.waitForSelector('#signup', { state: 'hidden' }); await p.waitForTimeout(300); await shot('done-toast');
steps.push('  toast: ' + await p.innerText('#toast'));
await tap('#navMe', 'Me'); await p.waitForTimeout(900); await shot('me');
await tap('#navSearch', 'Search'); await p.waitForTimeout(700); await shot('search');
await tap('#navHome', 'Home'); await p.waitForTimeout(500);
// Offline, then back: the installed app keeps working.
await p.evaluate(async () => { await navigator.serviceWorker.ready; });
await ctx.setOffline(true); await p.reload(); await p.waitForSelector('.slide[data-id=daily] h2'); await p.waitForTimeout(600); await shot('offline');
steps.push('  offline: ' + (await p.$eval('#net', e => e.hidden ? 'no banner' : e.textContent.trim())));
await ctx.setOffline(false);

console.log(steps.join('\n'));
console.log(`\n${toName} taps from opening Verd to an @name (plus typing it), including one on the stand-in Google page; ${taps} in all with Me, Search and Home.`);
// Two kinds of noise are the stand-ins' own: going offline on purpose, and Supabase Realtime, which the stand-in
// doesn't run (the browser logs each refused connection; on the real project the live channel connects).
const offline = s => /fake-google|ERR_INTERNET_DISCONNECTED|net::ERR_FAILED/.test(s), realtime = s => /\/realtime\/v1\/websocket/.test(s);
const noise = said.filter(s => !offline(s) && !realtime(s));
console.log('\nConsole: ' + (noise.length ? '\n' + noise.join('\n') : 'nothing (no errors, no warnings, no CSP blocks)'));
if (said.some(offline)) console.log('(while offline on purpose: ' + said.filter(offline).length + ' failed requests, as expected)');
if (said.some(realtime)) console.log('(the stand-in has no Realtime server: ' + said.filter(realtime).length + ' refused live-count connections, as expected here)');
await browser.close(); site.close(); await fake.close();
