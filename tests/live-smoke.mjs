// Opens Verd in Chromium against the REAL database without answering, so nothing is stored.
// Passes when the app runs live, the database answers today's count, no account is made just by looking,
// and nothing logs an error. GitHub runs it after every change (.github/workflows/live-check.yml).
//
//   cd tests && SUPABASE_KEY=sb_publishable_... node live-smoke.mjs     the live project (live-project.json), with
//        its publishable key (GitHub: the LIVE_SUPABASE_KEY variable). SUPABASE_URL names another project.
//   (needs Playwright with Chromium, and a network that reaches the project)
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { serveSite, pointAt } from './serve.mjs';

// The page gets its database the way a build would give it (api.js reads it from the host's settings).
const url = (process.env.SUPABASE_URL || JSON.parse(readFileSync(new URL('../live-project.json', import.meta.url), 'utf8')).url).replace(/\/+$/, '');
const key = process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || '';
if (!key) { console.error('Set SUPABASE_KEY to the project\'s publishable key (and SUPABASE_URL for a project other than the live one).'); process.exit(2); }
console.log('Opening Verd against ' + url + '\n');

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
let failed = 0;
const check = (ok, what, detail = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + what + (ok ? '' : '  ' + detail)); if (!ok) failed++; };

const server = await serveSite(8099, (p, body) => p === '/api.js' ? Buffer.from(pointAt(body.toString(), url, key)) : body);
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
const p = await ctx.newPage(), errors = [], calls = [];
p.on('pageerror', e => errors.push(e.message));
p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
const failedLoads = [];   // what a "Failed to load resource" error was about: method, path (never the query) and status
p.on('response', r => { const what = r.request().method() + ' ' + new URL(r.url()).pathname + ' ' + r.status();
  if (r.url().startsWith(url + '/')) calls.push(what); if (r.status() >= 400) failedLoads.push(what); });
await p.goto('http://localhost:8099/');
await p.waitForFunction(() => document.querySelectorAll('#navItems .nav-item').length, null, { timeout: 15000 }).catch(() => {});
await p.waitForTimeout(4000);
const status = (await p.innerText('#status')).replace(/\s+/g, ' ').trim();
// Me and Settings open from the nav. Looking asks the database nothing that makes an account.
await p.click('#navItems [data-nav="me"]'); await p.waitForSelector('.page-head h1', { timeout: 8000 }).catch(() => {});
const me = await p.textContent('.page-head h1').catch(() => '');
await p.goto('http://localhost:8099/settings'); await p.waitForSelector('.page-head h1', { timeout: 8000 }).catch(() => {});
const settings = await p.textContent('.page-head h1').catch(() => '');
await p.waitForTimeout(1000);

check(calls.some(c => /^POST \/rest\/v1\/rpc\/get_results 200$/.test(c)), "the app runs live: the database answers today's count", calls.join(', ') || 'no calls');
check(!calls.some(c => /\/auth\/v1\/signup/.test(c)), 'no account is made just by looking', calls.join(', '));
check(/^Pick one\. Then see how the world answered\./.test(status), "today's question is open with its count line", status.slice(0, 160));
check(me === 'Me' && settings === 'Settings', 'Me and Settings open', me + ' / ' + settings);
check(await p.$eval('#net', n => n.hidden).catch(() => true), 'no connection warning on screen');
// Thread 1's database changes (supabase/migrations/20261202*) go into the live project before this code reaches
// main. If one is missing, the app keeps working without it, and this names what to run.
const missing = [...new Set(failedLoads.filter(f => /^POST \/rest\/v1\/rpc\/\w+ 404$/.test(f)).map(f => f.split(' ')[1].split('/').pop()))];
if (missing.length) console.log('NOTE these database functions are not in the live project yet: ' + missing.join(', ') + '. Run the newest supabase/migrations in the SQL editor.');
check(errors.length === 0, 'no console errors', errors.join(' | ') + (failedLoads.length ? '  [failed: ' + failedLoads.join(', ') + ']' : ''));

await browser.close(); server.close();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed: Verd runs live against its database.');
process.exit(failed ? 1 : 0);
