// The friction walkthrough for a checkpoint: the BUILT app (Vite, its page CSP, the service worker) on an iPhone-sized
// Chromium, against the stand-in Supabase on a throwaway local database. It counts the taps, takes a screenshot at
// each step and lists everything the console said. Not a pass/fail test: it's what the checkpoint report's
// walkthrough is written from.
//
//   node tests/walkthrough.mjs <folder for screenshots>           from opening Verd to having an @name
//   node tests/walkthrough.mjs <folder for screenshots> friends   a brand-new phone opens a friend's invite link,
//                                                                 joins, and sees what that friend picked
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
const jsQR = require('jsqr');
const OUT = path.resolve(process.argv[2] || 'walkthrough'); mkdirSync(OUT, { recursive: true });
const FRIENDS = process.argv[3] === 'friends';
const ROOT = path.resolve(new URL('..', import.meta.url).pathname), DIST = path.join(OUT, 'dist');
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_walkthrough';
const FAKE_PORT = 54361, SITE_PORT = 4182, SITE = `http://localhost:${SITE_PORT}/`;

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
// A database function called as a signed-in person, the way the app calls it.
async function call(uid, fn, args = []) {
  const c = await pool.connect();
  try {
    await c.query('begin'); await c.query('set local role authenticated');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated' })]);
    const r = await c.query(`select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) as r`, args);
    await c.query('commit'); return r.rows[0].r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
// For the friends walk: Sam, signed in with an @name and a picture, answered today and has an invite link.
let sam = null;
if (FRIENDS) {
  const id = (await pool.query("insert into auth.users (id, is_anonymous, email) values (gen_random_uuid(), false, 'sam@verd.test') returning id")).rows[0].id;
  const code = (await call(id, 'my_profile')).code;
  await call(id, 'set_username', ['sam_v']); await call(id, 'set_my_name', ['Sam']); await call(id, 'set_avatar', ['🦊']);
  await pool.query("insert into public.votes (day, user_id, choice, country) values ($1, $2, 0, 'US')", [today, id]);
  sam = { id, code, tok: await call(id, 'my_invite') };
}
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
const phone = { ...devices['iPhone 14'], locale: 'en-US', timezoneId: 'America/Los_Angeles' };
const ctx = await browser.newContext(phone);
const listen = (page, said) => {
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') said.push(m.type() + ': ' + m.text()); });
  page.on('pageerror', e => said.push('page error: ' + e.message));
  page.on('requestfailed', r => said.push('request failed: ' + r.url() + ' ' + (r.failure() || {}).errorText));
};
const csp = () => document.addEventListener('securitypolicyviolation', e => console.error('CSP blocked ' + e.blockedURI + ' (' + e.violatedDirective + ')'));
await ctx.addInitScript(csp);
const p = await ctx.newPage(), said = [], steps = [];
listen(p, said);
let taps = 0, n = 0;
const tap = async (sel, why) => { await p.click(sel); taps++; steps.push(`tap ${taps}: ${why}`); };
const shot = async (name, page = p) => { await page.screenshot({ path: path.join(OUT, String(++n).padStart(2, '0') + '-' + name + '.png') }); steps.push('  screenshot ' + name); };

if (FRIENDS) await friendsWalk(); else await signupWalk();

// Two kinds of noise are the stand-ins' own: going offline on purpose, and Supabase Realtime, which the stand-in
// doesn't run (the browser logs each refused connection; on the real project the live channel connects).
const offline = s => /fake-google|ERR_INTERNET_DISCONNECTED|net::ERR_FAILED/.test(s), realtime = s => /\/realtime\/v1\/websocket/.test(s);
const noise = said.filter(s => !offline(s) && !realtime(s));
console.log('\nConsole: ' + (noise.length ? '\n' + noise.join('\n') : 'nothing (no errors, no warnings, no CSP blocks)'));
if (said.some(offline)) console.log('(while offline on purpose: ' + said.filter(offline).length + ' failed requests, as expected)');
if (said.some(realtime)) console.log('(the stand-in has no Realtime server: ' + said.filter(realtime).length + ' refused live-count connections, as expected here)');
await browser.close(); site.close(); await fake.close(); await pool.end();

// From opening Verd to having an @name, then Me, Search and Home, and the installed app offline.
async function signupWalk() {
  const t0 = Date.now();
  await p.goto(SITE); await p.waitForSelector('.slide[data-id=daily] h2');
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
}

// A brand-new phone opens Sam's invite link: age, first name, Google, and they're friends. Sam's app adds them back
// the next time Sam opens Verd. Then they answer today's question and see what Sam picked, next to everyone.
async function friendsWalk() {
  const t0 = Date.now(), link = `${SITE}#i=${sam.tok}&f=${sam.code}&n=Sam`;
  await p.goto(link); await p.waitForSelector('#acct:not([hidden])');
  steps.push(`opened Sam's invite link: "${await p.innerText('#atitle')}" in ${Date.now() - t0} ms. ${await p.innerText('#anote')}`);
  await p.waitForTimeout(500); await shot('invite-age');
  await p.selectOption('#amonth', '04'); taps++; steps.push(`tap ${taps}: month`);
  await p.selectOption('#ayear', String(new Date().getFullYear() - 16)); taps++; steps.push(`tap ${taps}: year`);
  await tap('#ago', 'Continue'); await p.waitForSelector('#acct:not([hidden]) #aname:not([hidden])'); await p.waitForTimeout(300);
  steps.push(`  "${await p.innerText('#atitle')}": ${await p.innerText('#anote')}`);
  await shot('invite-name');
  await p.fill('#aname', 'Ava'); steps.push('typed: Ava');
  await tap('#ago', 'Continue with Google');
  await p.waitForURL(/fake-google/); await p.fill('#email', 'ava@verd.test'); taps++; steps.push(`tap ${taps}: Google account (stand-in)`);
  await Promise.all([p.waitForURL(u => u.port === String(SITE_PORT)), p.click('#go')]);
  await p.waitForFunction(() => /friends now/.test(document.getElementById('toast').textContent), null, { timeout: 8000 });
  const toFriends = taps; await p.waitForTimeout(300); await shot('joined');
  steps.push('  toast: ' + await p.innerText('#toast'));
  const ava = (await pool.query("select id from auth.users where email = 'ava@verd.test'")).rows[0].id;
  const adds = async () => (await pool.query('select (select count(*) from public.friend_adds where user_id = $1 and code = $2)::int as ava_added_sam, (select count(*) from public.friend_adds f join public.profiles p on p.code = f.code where f.user_id = $3 and p.id = $1)::int as sam_added_ava', [ava, sam.code, sam.id])).rows[0];
  steps.push('  database: ' + JSON.stringify(await adds()));
  await tap('#navMe', 'Me'); await p.waitForTimeout(1200);
  await p.evaluate(() => document.getElementById('me').scrollTo(0, document.getElementById('friends').offsetTop - 20)); await p.waitForTimeout(300);
  await shot('me-waiting');
  steps.push('  friends: ' + (await p.innerText('#flist')).replace(/\n+/g, ' | '));

  // Sam opens Verd on their own phone: the app adds Ava back by itself, with nothing to accept.
  const samCtx = await browser.newContext(phone); await samCtx.addInitScript(csp);
  await samCtx.addInitScript(items => { if (!sessionStorage.getItem('seeded')) { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); } },
    { es_sb: fake.sessionFor(sam.id, false), es_born: JSON.stringify((new Date().getFullYear() - 17) + '-02'), es_myName: '"Sam"', es_nameSent: '"Sam"', es_imported: 'true',
      es_myVotes: JSON.stringify({ [today]: { choice: 0, country: 'US' } }) });
  const sp = await samCtx.newPage(); listen(sp, said);
  await sp.goto(SITE);
  await sp.waitForFunction(() => /joined from your invite/.test(document.getElementById('toast').textContent), null, { timeout: 8000 });
  await sp.waitForTimeout(300); await shot('sam-opens-verd', sp);
  steps.push(`Sam opens Verd: "${await sp.innerText('#toast')}"`);
  steps.push('  database: ' + JSON.stringify(await adds()));
  await samCtx.close();

  // Back on Ava's phone: Sam is a friend now. Then today's question.
  await tap('#navHome', 'Home'); await p.waitForTimeout(300); await tap('#navMe', 'Me'); await p.waitForTimeout(1200);
  await p.evaluate(() => document.getElementById('me').scrollTo(0, document.getElementById('friends').offsetTop - 20)); await p.waitForTimeout(300);
  await shot('me-friends');
  steps.push('  friends: ' + (await p.innerText('#flist')).replace(/\n+/g, ' | '));
  await tap('#navHome', 'Home'); await p.waitForTimeout(500);
  await tap('.slide[data-id=daily] .ans >> nth=0', 'answer'); await p.waitForSelector('[data-guess]'); await p.waitForTimeout(400);
  await tap('[data-guess=most]', 'guess "most"');
  await p.waitForSelector('.slide[data-id=daily] .fline', { timeout: 8000 }); await p.waitForTimeout(1800); await shot('verdict-friends');
  steps.push('  verdict: ' + (await p.innerText('.slide[data-id=daily]')).split('\n').filter(Boolean).slice(0, 8).join(' | '));
  steps.push('  fit: ' + (await p.$eval('.slide[data-id=daily]', s => [...s.classList].filter(c => c.startsWith('fit')).join(' ')) || 'full size'));
  await tap('.slide[data-id=daily] .fline', 'the friends line'); await p.waitForTimeout(1200); await shot('friends-slide');
  steps.push('  friends slide: ' + (await p.innerText('.slide[data-id=friends]')).split('\n').filter(Boolean).join(' | '));
  const toVotes = taps;

  // Ava's own invite as a QR code: the code loads only now, under the page's CSP, and a camera reads it.
  await tap('#navMe', 'Me'); await p.waitForTimeout(900);
  await tap('#qrBtn', 'QR code'); await p.waitForSelector('#ppl:not([hidden]) .qr svg', { timeout: 8000 }); await p.waitForTimeout(400); await shot('qr');
  const img = await p.$eval('#ppl .qr svg', async svg => {
    const im = new Image(), w = 400; im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await im.decode(); const c = document.createElement('canvas'); c.width = c.height = w;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, w); g.drawImage(im, 0, 0, w, w);
    return Array.from(g.getImageData(0, 0, w, w).data);
  });
  const read = jsQR(Uint8ClampedArray.from(img), 400, 400);
  steps.push('  a camera reads: ' + (read ? read.data : 'nothing'));
  await p.click('#pplClose');
  console.log(steps.join('\n'));
  console.log(`\n${toFriends} taps from opening Sam's link to being friends (plus typing a first name), including one on the stand-in Google page;`
    + ` ${toVotes} to see what Sam picked today, once Sam had opened Verd; ${taps} in all with the QR code.`);
}
