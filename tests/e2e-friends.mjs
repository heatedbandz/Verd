// The friends screens, driven in Chromium on an iPhone-sized page against fake-supabase.mjs, which runs the real
// setup.sql on a local Postgres. What Me shows from the database; finding people by their exact @name; friends'
// answers next to everyone's, and nothing for strangers or for someone who keeps their answers to themselves;
// remove, block, unblock, report, take back and Not now; the QR code; the nudge; the analytics events; and what a
// moderator sees of the people reported.
//
//   node --test tests/e2e-friends.mjs     (needs Postgres and Playwright)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';
import { serveSite, pointAt } from './serve.mjs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const jsQR = require('jsqr');
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_e2e_friends';
const QR = readFileSync(new URL('../node_modules/qrcode-generator/dist/qrcode.mjs', import.meta.url), 'utf8');
let fake, site, siteServer, browser, today;

const day = (base, delta) => { const d = new Date(base + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); };
const yearsAgo = (k, m = '01') => (new Date().getUTCFullYear() - k) + '-' + m;
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const q = async (sql, args = []) => (await fake.pool.query(sql, args)).rows;
const count = async (sql, args = []) => (await q(sql, args))[0].n;

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  const setup = new pg.Pool({ connectionString: url.toString() });
  await setup.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await setup.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await setup.query(PACIFIC_ALREADY);
  today = (await setup.query('select verd_private.today()::text as d')).rows[0].d;
  // 14 answers from other accounts, so today's verdict shows
  for (let i = 0; i < 14; i++) {
    const id = (await setup.query('insert into auth.users (id) values (gen_random_uuid()) returning id')).rows[0].id;
    await setup.query("insert into public.votes (day, user_id, choice, country) values ($1, $2, $3, 'US')", [today, id, i % 3 ? 0 : 1]);
  }
  await setup.end();
  fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54371 });
  siteServer = await serveSite(8095); site = 'http://localhost:8095';
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); siteServer?.close(); await fake?.close(); });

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
let seq = 0;
async function person({ username = null, name = null, avatar = null } = {}) {
  const id = (await q("insert into auth.users (id, is_anonymous, email) values (gen_random_uuid(), false, $1) returning id", ['p' + (++seq) + '@verd.test']))[0].id;
  const code = (await call(id, 'my_profile')).code;
  if (username) await call(id, 'set_username', [username]);
  if (name) await call(id, 'set_my_name', [name]);
  if (avatar) await call(id, 'set_avatar', [avatar]);
  return { id, code, username };
}
const befriend = async (a, b) => { await call(a.id, 'add_friend', [b.code]); await call(b.id, 'add_friend', [a.code]); };

// Jordan (me) and their people. River, Bo, Cy and Dee are friends; Cy keeps answers to themselves; Eli asked to be
// Jordan's friend; Jordan asked Fin; Gia is a friend of River and Bo (2 in common: a suggestion); Hal is a friend of
// River only (1 in common: never suggested). River, Bo, Cy and Hal answered today, and Jordan, River, Bo and Cy the
// last 5 days, so the matches are known: River 100% and Bo 60%. Cy keeps answers private, so there's none with Cy.
async function seed(k) {
  const w = {};
  w.me = await person({ username: 'jordan_' + k, name: 'Jordan', avatar: '🚀' });
  w.river = await person({ username: 'river_' + k, name: 'River', avatar: '🦊' });
  w.bo = await person({ username: 'bo_' + k, name: 'Bo', avatar: '🐼' });
  w.cy = await person({ username: 'cy_' + k, name: 'Cy', avatar: '🌵' });
  w.dee = await person({ username: 'dee_' + k, name: 'Dee' });
  w.eli = await person({ username: 'eli_' + k, name: 'Eli', avatar: '🎸' });
  w.fin = await person({ username: 'fin_' + k, name: 'Fin', avatar: '🐙' });
  w.gia = await person({ username: 'gia_' + k, name: 'Gia', avatar: '🌻' });
  w.hal = await person({ username: 'hal_' + k, name: 'Hal' });
  for (const f of ['river', 'bo', 'cy', 'dee']) await befriend(w.me, w[f]);
  await befriend(w.gia, w.river); await befriend(w.gia, w.bo); await befriend(w.hal, w.river);
  await call(w.cy.id, 'set_privacy', ['me']);
  await call(w.eli.id, 'add_friend', [w.me.code]);
  await call(w.me.id, 'add_friend', [w.fin.code]);
  for (let d = 1; d <= 5; d++)
    await q("insert into public.votes (day, user_id, choice, country) values ($1,$2,$3,'US'),($1,$4,$5,'US'),($1,$6,$7,'US'),($1,$8,0,'US')",
      [day(today, -d), w.me.id, d % 2, w.river.id, d % 2, w.bo.id, d === 1 ? 1 : 0, w.cy.id]);
  await q("insert into public.votes (day, user_id, choice, country) values ($1,$2,0,'US'),($1,$3,1,'US'),($1,$4,0,'US'),($1,$5,1,'US')",
    [today, w.river.id, w.bo.id, w.cy.id, w.hal.id]);
  return w;
}
// Jordan's phone: signed in, answered the last 5 days, not today yet.
async function page(w, { edit = js => js, routes = [], init = {} } = {}) {
  const ctx = await browser.newContext({ ...devices['iPhone 14'], locale: 'en-US', timezoneId: 'America/Los_Angeles', serviceWorkers: 'block' });
  await ctx.route('**/app.js', async route => { const r = await route.fetch(); await route.fulfill({ response: r, body: edit(pointAt(await r.text(), fake.url, fake.anonKey)) }); });
  // The QR maker is a bare import that only the build resolves: unbuilt, its module is served in its place.
  await ctx.route('**/qr-lite.js', route => route.fulfill({ contentType: 'text/javascript', body: QR }));
  for (const [glob, fn] of routes) await ctx.route(glob, fn);
  const myVotes = Object.fromEntries([1, 2, 3, 4, 5].map(d => [day(today, -d), { choice: d % 2, country: 'US' }]));
  await ctx.addInitScript(items => {
    if (!sessionStorage.getItem('seeded')) { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); }
    // The share sheet, as the phone's own: what Verd hands it is kept here.
    window.__shared = []; navigator.share = d => { window.__shared.push(d); return Promise.resolve(); };
  }, { es_sb: fake.sessionFor(w.me.id, false), es_myVotes: JSON.stringify(myVotes), es_imported: 'true', es_born: JSON.stringify(yearsAgo(16, '04')),
    es_myName: '"Jordan"', es_nameSent: '"Jordan"', es_stats: '"yes"', ...init });
  const p = await ctx.newPage(), errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(site + '/verd/'); await p.waitForSelector('.slide[data-id=daily] .ans'); await p.waitForTimeout(600);
  return { p, ctx, errors };
}
const openMe = async p => {
  await p.click('#navMe'); await p.waitForSelector('#flist .prow', { timeout: 5000 }); await p.waitForTimeout(500);
  await p.evaluate(() => document.getElementById('me').scrollTo(0, document.getElementById('friends').offsetTop - 20));
};
// Settings: the gear on Me. Who sees your answers, suggestions, Blocked and Review are there.
const openSettings = async p => {
  if (await p.$eval('#me', e => e.hidden)) await p.click('#navMe');
  await p.click('#meGear'); await p.waitForSelector('#settings:not([hidden])'); await p.waitForTimeout(400);
};
const toast = p => p.innerText('#toast');
// Answer today's question (the first answer), then take the guess if one is offered.
async function answer(p) {
  const opts = await p.$$eval('.slide[data-id=daily] .ans', b => b.map(x => x.innerText.trim().split('\n').pop()));
  await p.click('.slide[data-id=daily] .ans >> nth=0');
  const g = await p.waitForSelector('[data-guess]', { timeout: 1500 }).catch(() => null); if (g) await g.click();
  return opts;
}

test('Me lists friends from the database: matches, a request with a dot, a request you sent, and suggestions only at 2 friends in common', async () => {
  const w = await seed('a'), { p, ctx, errors } = await page(w);
  assert.equal(await p.$eval('#meDot', e => e.hidden), false, 'a request shows as a dot on Me');
  await openMe(p);
  const list = await p.innerText('#flist');
  assert.match(list, /River\n@river_a · Answered today\n100%\nmatch/);
  assert.match(list, /Bo\n@bo_a · Answered today\n60%\nmatch/);
  assert.match(list, /Cy\n@cy_a · Answered today\n/);
  assert.doesNotMatch(list, /@cy_a[^\n]*\n\d+%/, 'no match with someone who keeps their answers private: 0% or 100% would give them away');
  assert.match(list, /Dee\n@dee_a · Not yet today/);
  assert.match(list, /@fin_a\nRequest sent\. Waiting for them to accept\./);
  assert.doesNotMatch(list, /Fin\b/, 'no name for someone who hasn\'t added you back');
  assert.match(await p.innerText('#freqs'), /1 friend request\n🎸\nEli\n@eli_a · added you \d+m ago\nNo friends in common\nAccept\nNot now/i);
  const sug = await p.innerText('#fsug');
  assert.match(sug, /People you may know\n[\s\S]*@gia_a\n2 friends in common\nAdd/i);
  assert.doesNotMatch(sug, /hal_a/, 'one friend in common is not enough');
  assert.doesNotMatch(sug, /Gia\b/, 'a suggestion shows only the @name');
  const all = await p.innerText('#friends');
  for (const k of Object.keys(w).filter(k => k !== 'me')) assert.doesNotMatch(all, new RegExp(w[k].code), 'friend codes never show');
  // A friend's sheet: the match, friends in common and today, but never what they picked
  await p.click('#flist .pmain:has-text("@river_a")'); await p.waitForSelector('#ppl:not([hidden])'); await p.waitForTimeout(200);
  assert.match(await p.innerText('#ppl'), /Friend\n[\s\S]*River\n[\s\S]*@river_a\n[\s\S]*Same brain\. You agree on 100% of the questions you both answered\.\n[\s\S]*No friends in common\n[\s\S]*Answered today's question\.\n[\s\S]*Remove friend\nBlock @river_a\nReport @river_a/);
  assert.equal(await p.evaluate(() => document.activeElement.id), 'pplClose', 'focus moves into the sheet, and not onto Remove friend');
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  assert.equal(await p.$eval('#ppl', e => e.hidden), true, 'Escape closes it');
  await p.click('#flist .pmain:has-text("@cy_a")'); await p.waitForSelector('#ppl:not([hidden])'); await p.waitForTimeout(200);
  assert.match(await p.innerText('#ppl'), /Cy keeps their answers to themselves, so there's no match to show\./);
  assert.doesNotMatch(await p.innerText('#ppl'), /\d+%/);
  assert.deepEqual(errors, []); await ctx.close();
});

test('find by @name: the exact name only, never a part of one, never anyone with a block either way, and a limit per hour', async () => {
  const w = await seed('b'), { p, ctx, errors } = await page(w);
  await openMe(p);
  assert.equal(await p.$eval('#addMore', d => d.open), false, 'Me starts with it folded away');
  await p.click('#addMore summary'); await p.waitForSelector('#fuser', { state: 'visible' });
  const find = async v => {
    await p.fill('#fuser', v); await p.click('#ffindGo'); await p.waitForTimeout(800);
    return { note: await p.innerText('#fuserNote'), found: await p.innerText('#ffound') };
  };
  let r = await find('gia');
  assert.equal(r.found, ''); assert.equal(r.note, 'No one has @gia. Check the spelling with your friend.');
  r = await find('@Gia_B');
  assert.equal(await p.inputValue('#fuser'), 'gia_b', 'an @ and capitals are tidied away');
  assert.match(r.found, /^🌻\n@gia_b\n2 friends in common\nAdd$/);
  await call(w.hal.id, 'block_user', [w.me.code]);
  r = await find('hal_b');
  assert.equal(r.found, ''); assert.equal(r.note, 'No one has @hal_b. Check the spelling with your friend.', 'someone who blocked you is never found');
  await call(w.me.id, 'block_user', [w.eli.code]);
  r = await find('eli_b');
  assert.equal(r.found, '', 'nor someone you blocked');
  // Add from the result: a request, not a friendship
  r = await find('gia_b'); await p.click('#ffound button:text-is("Add")'); await p.waitForTimeout(1000);
  assert.equal(await toast(p), 'Request sent. @gia_b sees it on their Me tab.');
  assert.equal(await count('select count(*)::int as n from public.friend_adds where user_id = $1 and code = $2', [w.me.id, w.gia.code]), 1);
  assert.match(await p.innerText('#flist'), /@gia_b\nRequest sent\. Waiting for them to accept\./);
  // Someone who asked you is found as a request: Accept makes you friends
  r = await find('river_b');
  assert.match(r.found, /^🦊\nRiver\n@river_b/, 'a friend shows by name');
  // 60 searches an hour, then a plain no
  await q("insert into verd_private.lookups (user_id, kind) select $1, 'find' from generate_series(1, 60)", [w.me.id]);
  r = await find('bo_b');
  assert.equal(r.found, ''); assert.equal(r.note, "That's a lot of searches. Try again in a little while.");
  assert.deepEqual(errors, []); await ctx.close();
});

test("friends' answers: only once you've answered, only mutual friends, a private friend's pick never reaches the phone, and \"only me\" hides yours", async () => {
  const w = await seed('c'), { p, ctx, errors } = await page(w), got = [];
  p.on('response', async r => { if (/\/rpc\/friends_votes$/.test(r.url())) got.push(await r.json().catch(() => null)); });
  await p.waitForTimeout(800);
  assert.equal(await p.locator('.fline').count(), 0, 'nothing about friends before you answer');
  assert.equal(await p.locator('.slide[data-id=friends]').count(), 0);
  const opts = await answer(p);
  await p.waitForSelector('.slide[data-id=daily] .fline', { timeout: 8000 });
  assert.equal(await p.$eval('.slide[data-id=daily] .fline', b => b.lastChild.textContent), `River picked ${opts[0]} too`);
  await p.click('.slide[data-id=daily] .fline'); await p.waitForTimeout(1000);
  const slide = await p.innerText('.slide[data-id=friends]');
  assert.match(slide, /^Your friends · No\. \d+\n1 of 2 friends is with you\.\n/);
  assert.match(slide, new RegExp(esc(opts[0]) + '\\n1 friend\\nEveryone \\d+%\\n🦊\\nRiver\\n' + esc(opts[1]) + '\\n1 friend\\nEveryone \\d+%\\n🐼\\nBo'));
  assert.deepEqual(await p.$$eval('.slide[data-id=friends] .fopt', o => o.map(x => x.classList.contains('you'))), opts.map((_, i) => i === 0), 'your answer is marked');
  assert.match(slide, /Cy answered and keeps it private\./);
  assert.match(slide, /Not yet today: Dee\.\n+Send Dee today's question/);
  assert.doesNotMatch(slide, /Hal|Gia|Eli|Fin|hal_c|gia_c/, 'only mutual friends');
  assert.equal(await p.evaluate(() => { const f = document.getElementById('feed'), s = f.querySelector('.slide[data-id="friends"]'); return Math.abs(f.scrollTop - s.offsetTop) < 2; }), true, 'the line took you there');
  // What reached the phone: Cy answered but no pick; Dee no answer; nobody else at all
  const fv = got.filter(Boolean).pop(), by = Object.fromEntries(fv.friends.map(f => [f.code, f]));
  assert.deepEqual(Object.keys(by).sort(), [w.river.code, w.bo.code, w.cy.code, w.dee.code].sort());
  assert.equal(by[w.river.code].c, 0); assert.equal(by[w.bo.code].c, 1);
  assert.equal(by[w.cy.code].answered, true); assert.equal(by[w.cy.code].c ?? null, null, "a private friend's pick never leaves the database");
  assert.equal(by[w.dee.code].answered, false);
  // The nudge hands today's question to the phone's own share sheet. Verd sends nothing itself.
  await p.click('.slide[data-id=friends] button:has-text("Send Dee today\'s question")'); await p.waitForTimeout(400);
  const shared = await p.evaluate(() => window.__shared);
  assert.equal(shared.length, 1);
  assert.match(shared[0].text, /^Dee, today's Verd is up: .+\? What's your answer\?/);
  // River sees Jordan's pick; after "Only me", nobody does, though Jordan still counts in the totals
  const mine = async () => (await call(w.river.id, 'friends_votes')).friends.find(f => f.code === w.me.code);
  assert.equal((await mine()).c, 0);
  await openSettings(p);
  await p.click('#fset button:text-is("Only me")'); await p.waitForTimeout(900);
  assert.equal(await toast(p), 'Saved. Only you see your answers now.');
  assert.equal(await p.$eval('#fset button:text-is("Only me")', b => b.getAttribute('aria-pressed')), 'true');
  assert.equal((await mine()).c ?? null, null);
  assert.equal((await mine()).answered, true);
  const match = async () => (await call(w.river.id, 'my_friends')).friends.find(f => f.code === w.me.code);
  assert.deepEqual([(await match()).agree, (await match()).private], [null, true], "River can't work it out from how often they agree either");
  assert.equal((await call(w.me.id, 'my_friends')).friends.find(f => f.code === w.river.code).agree, 5, "Jordan still sees how often they agree with River, who shares");
  assert.deepEqual(errors, []); await ctx.close();
});

test('Not now, take back, remove, block, unblock and report: each one lands in the database, and nobody is told', async () => {
  const w = await seed('d'), { p, ctx, errors } = await page(w);
  await openMe(p);
  const adds = (a, b) => count('select count(*)::int as n from public.friend_adds where user_id = $1 and code = $2', [a.id, b.code]);
  // Not now: hidden on every phone, and Eli isn't told
  await p.click('#freqs button:text-is("Not now")'); await p.waitForTimeout(900);
  assert.equal(await toast(p), "Request hidden. Eli isn't told.");
  assert.equal(await count('select count(*)::int as n from public.friend_declines where user_id = $1 and from_user = $2', [w.me.id, w.eli.id]), 1);
  assert.equal(await p.$eval('#freqs', e => e.hidden), true); assert.equal(await p.$eval('#meDot', e => e.hidden), true);
  assert.equal(await adds(w.eli, w.me), 1, 'their add is left alone: they just never see a yes');
  // Take back a request you sent
  await p.click('#flist .pmain:has-text("@fin_d")'); await p.waitForSelector('#ppl:not([hidden])');
  await p.click('#ppl button:text-is("Take back request")'); await p.waitForTimeout(900);
  assert.equal(await toast(p), "Request taken back. They aren't told.");
  assert.equal(await adds(w.me, w.fin), 0);
  // Remove a friend: asked first, then over for both of you
  await p.click('#flist .pmain:has-text("@river_d")'); await p.waitForSelector('#ppl:not([hidden])');
  await p.click('#ppl .acts button:text-is("Remove friend")');
  assert.match(await p.innerText('#ppl'), /Remove River\?\n[\s\S]*You'll stop seeing each other's answers and how often you agree\. River isn't told\./);
  await p.click('#ppl .big:text-is("Remove")'); await p.waitForTimeout(900);
  assert.equal(await toast(p), "Removed. River isn't told.");
  assert.equal(await adds(w.me, w.river) + await adds(w.river, w.me), 0);
  assert.doesNotMatch(await p.innerText('#flist'), /River/);
  assert.equal(await p.$eval('#freqs', e => e.hidden), true, 'their old add does not come back as a request');
  // Report: a reason, then the offer to block
  await p.click('#flist .pmain:has-text("@cy_d")'); await p.waitForSelector('#ppl:not([hidden])');
  await p.click('#ppl .acts button:text-is("Report @cy_d")');
  await p.click('#ppl .reasons button:text-is("Being mean or bullying")'); await p.waitForTimeout(900);
  assert.match(await p.innerText('#ppl'), /Thanks for telling us\.\n[\s\S]*A moderator will take a look\. You can also block Cy, so you never see each other on Verd\./);
  assert.deepEqual(await q('select reason from public.user_reports where reporter = $1 and reported = $2', [w.me.id, w.cy.id]), [{ reason: 'Being mean or bullying' }]);
  await p.click('#ppl .big:text-is("Done")'); await p.waitForTimeout(300);
  assert.match(await p.innerText('#flist'), /Cy/, 'reporting is not removing');
  // Block: gone both ways, listed under Blocked; unblocking doesn't make you friends again
  await p.click('#flist .pmain:has-text("@bo_d")'); await p.waitForSelector('#ppl:not([hidden])');
  await p.click('#ppl .acts button:text-is("Block @bo_d")');
  assert.match(await p.innerText('#ppl'), /Block Bo\?\n[\s\S]*Neither of you can find, add or see the other on Verd: no requests, answers or posts\. Bo isn't told\./);
  await p.click('#ppl .big:text-is("Block")'); await p.waitForTimeout(1200);
  assert.equal(await toast(p), "Blocked. Bo isn't told.");
  assert.equal(await count('select count(*)::int as n from public.blocks where blocker = $1 and blocked = $2', [w.me.id, w.bo.id]), 1);
  assert.equal(await adds(w.me, w.bo) + await adds(w.bo, w.me), 0);
  assert.doesNotMatch(await p.innerText('#flist'), /Bo\b/);
  assert.ok(!(await call(w.bo.id, 'my_friends')).friends.some(f => f.code === w.me.code), "Bo's list doesn't have Jordan either");
  await openSettings(p);
  await p.click('#fset .frow.link:has-text("Blocked")'); await p.waitForSelector('#ppl:not([hidden]) .plist button');
  assert.match(await p.innerText('#ppl'), /People you blocked\n[\s\S]*Bo\nBlocked \d+m ago\nUnblock/);
  await p.click('#ppl .plist button:text-is("Unblock")'); await p.waitForTimeout(1000);
  assert.equal(await toast(p), "Unblocked. They aren't told.");
  assert.match(await p.innerText('#ppl'), /Nobody right now\./);
  assert.equal(await count('select count(*)::int as n from public.blocks where blocker = $1', [w.me.id]), 0);
  await p.click('#pplClose'); await p.waitForTimeout(300);
  await p.click('#setBack'); await p.waitForTimeout(600);
  assert.doesNotMatch(await p.innerText('#flist'), /Bo\b/, 'unblocking does not make you friends again');
  // Out of suggestions
  await openSettings(p);
  await p.click('#fset .tog'); await p.waitForTimeout(900);
  assert.equal(await toast(p), "Saved. You won't show up in suggestions.");
  assert.deepEqual(await q('select suggestable from public.profiles where id = $1', [w.me.id]), [{ suggestable: false }]);
  assert.equal(await p.$eval('#fset .tog', t => t.getAttribute('aria-checked')), 'false');
  assert.deepEqual(errors, []); await ctx.close();
});

test('your invite as a QR code a camera can read, made on the phone; the code it carries is a real invite of yours', async () => {
  const w = await seed('e'), { p, ctx, errors } = await page(w);
  await openMe(p);
  await p.click('#qrBtn'); await p.waitForSelector('#ppl:not([hidden]) .qr svg', { timeout: 5000 });
  assert.match(await p.innerText('#ppl'), /Add me on Verd\n[\s\S]*Your friend points their camera here and opens the link\. You're friends right away\.\n[\s\S]*Share invite link\nCopy link/);
  const px = await p.$eval('#ppl .qr svg', async svg => {
    const im = new Image(), n = 400; im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await im.decode(); const c = document.createElement('canvas'); c.width = c.height = n;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, n, n); g.drawImage(im, 0, 0, n, n);
    return Array.from(g.getImageData(0, 0, n, n).data);
  });
  const read = jsQR(Uint8ClampedArray.from(px), 400, 400);
  assert.ok(read, 'a camera can read it');
  const m = new RegExp('^' + esc(site) + '/verd/#i=([0-9a-f]{32})&f=' + w.me.code + '&n=Jordan$').exec(read.data);
  assert.ok(m, 'it opens your invite link: ' + read.data);
  assert.deepEqual(await q('select user_id from public.invites where token = $1', [m[1]]), [{ user_id: w.me.id }]);
  // Share hands the same link to the phone's share sheet
  await p.click('#ppl .big:text-is("Share invite link")'); await p.waitForTimeout(300);
  assert.equal((await p.evaluate(() => window.__shared)).pop().url, read.data);
  assert.deepEqual(errors, []); await ctx.close();
});

test('the friends events reach Google Analytics with one-word labels, and never a code, @name or name', async () => {
  const w = await seed('f'), layer = () => p.evaluate(() => (window.dataLayer || []).map(a => Array.from(a)).filter(a => a[0] === 'event').map(a => [a[1], a[2]]));
  const gtag = ['https://www.googletagmanager.com/**', r => r.fulfill({ contentType: 'text/javascript', body: 'window.__gtagLoaded = true;' })];
  const { p, ctx, errors } = await page(w, { edit: js => js.replace('gaId: ENV.VITE_GA_ID || ""', 'gaId: "G-TEST1234"'), routes: [gtag], init: { es_country: '"US"' } });
  await p.waitForFunction(() => window.__gtagLoaded, null, { timeout: 4000 });
  await openMe(p);
  await p.click('#fsug button:text-is("Add")'); await p.waitForTimeout(900);
  await p.click('#freqs button:text-is("Accept")'); await p.waitForTimeout(900);
  assert.equal(await toast(p), 'You and Eli are friends now.');
  await p.click('#qrBtn'); await p.waitForSelector('#ppl:not([hidden]) .qr svg'); await p.click('#pplClose');
  await p.click('#navHome'); await answer(p);
  await p.waitForSelector('.slide[data-id=daily] .fline', { timeout: 8000 }); await p.click('.slide[data-id=daily] .fline'); await p.waitForTimeout(900);
  await p.click('.slide[data-id=friends] button:has-text("Send them today\'s question")'); await p.waitForTimeout(300);
  const ev = await layer(), names = ev.map(e => e[0]);
  assert.deepEqual(ev.filter(e => /^friend_/.test(e[0])), [['friend_request_sent', { how: 'suggestion' }], ['friend_added', { how: 'request' }]]);
  assert.deepEqual(ev.filter(e => e[0] === 'share_clicked').map(e => e[1].what), ['invite_qr', 'nudge']);
  assert.ok(names.includes('vote_cast'));
  const sent = JSON.stringify(ev);
  for (const x of Object.values(w)) { assert.ok(!sent.includes(x.code), 'a friend code was sent'); if (x.username) assert.ok(!sent.includes(x.username), 'an @name was sent'); }
  assert.doesNotMatch(sent, /Jordan|River|Bo"|Eli|Gia|Dee/);
  assert.deepEqual(errors, []); await ctx.close();
});

test('a moderator sees who was reported from a friend\'s sheet and why, never who reported them, and can block them for 7 days', async () => {
  const w = await seed('g'), mod = await person({ username: 'mod_g', name: 'Mod' });
  await q('insert into public.moderators (user_id) values ($1)', [mod.id]);
  await call(w.me.id, 'report_user', [w.cy.code, 'Being mean or bullying']);
  await call(w.river.id, 'report_user', [w.cy.code, 'Spam or scams']);
  // Players never see it
  const me = await page(w);
  await openSettings(me.p); await me.p.waitForTimeout(500);
  assert.equal(await me.p.$eval('#review', e => e.hidden), true);
  await me.ctx.close();
  const { p, ctx, errors } = await page(w, { init: { es_sb: fake.sessionFor(mod.id, false), es_myName: '"Mod"', es_nameSent: '"Mod"' } });
  await openSettings(p); await p.waitForSelector('#review:not([hidden]) .ritem', { timeout: 5000 });
  // Other tests here report people too, so Cy's row is the one looked at.
  assert.match(await p.innerText('#reviewNote'), /^Nothing waiting\. New posts and comments show up here before anyone else sees them\. \d+ (person was|people were) reported in the last 30 days\.$/);
  assert.match(await p.innerText('#reviewList'), /^Reported people\n/);
  const cy = '#reviewList .ritem:has-text("@cy_g")', row = async () => (await p.innerText(cy)).replace(/\n+/g, '\n');
  assert.match(await row(), /^🌵\n@cy_g\n2 reports · last one \d+m ago · Nothing posted\n(Spam or scams · Being mean or bullying|Being mean or bullying · Spam or scams)\nBlock for 7 days$/);
  assert.doesNotMatch(await p.innerText('#reviewList'), /jordan_g|river_g|Jordan|River|Cy\b/, 'who reported them, or their name');
  await p.click(cy + ' button:text-is("Block for 7 days")');
  assert.equal(await p.$eval(cy + ' .racts button', b => b.textContent), 'Tap again to block for 7 days', 'one tap never blocks');
  assert.equal(await count('select count(*)::int as n from public.bans where user_id = $1', [w.cy.id]), 0);
  await p.click(cy + ' button:text-is("Tap again to block for 7 days")'); await p.waitForTimeout(1000);
  const [ban] = await q("select round(extract(epoch from until - now()) / 86400) as days from public.bans where user_id = $1", [w.cy.id]);
  assert.equal(+ban.days, 7);
  assert.match(await row(), /^🌵\n@cy_g\n[^\n]*\n[^\n]*\nBlocked for now: no posts, comments or friend requests\.$/);
  await assert.rejects(call(w.cy.id, 'add_friend', [w.hal.code]), /friend requests are paused/, 'their friend requests stop');
  assert.ok((await call(w.me.id, 'my_friends')).friends.some(f => f.code === w.cy.code), 'friends they already have stay');
  assert.deepEqual(errors, []); await ctx.close();
});
