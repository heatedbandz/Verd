// Thread 3 end to end: Friends, rewards and customization, driven in Chromium on an iPhone-sized page against
// fake-supabase.mjs (the real setup.sql on a local Postgres). FEATURE_FRIENDS is switched on the way a preview does
// it (es_flags). Friends' asks are off in the app (FEATURE_ASKS); the ask tests switch them back on the same way, since
// the code and the database keep them, and one test checks they're gone with the flag off. Each test makes its own
// people, so they don't lean on each other.
//
//   A circle, a friend who says yes to it, and an invite link that makes a new friend
//   The five kinds of ask, each answered by a friend from their Friends page
//   A guest answers by link with no account, sees the verdict, and is invited to join once
//   Most helpful counts toward the friend's Advisor stat and tells them under For you
//   An ask that runs out of time closes, leaves the waiting list, and its link stops opening
//   A theme change applies at once, with no reload; a refused accent says why
//   A Friends reply made with no signal waits in its outbox and goes when the signal is back
//   Predict the split before the reveal, saved before the vote; never on the very first answer
//
//   node --test tests/e2e-thread3.mjs     (needs Postgres and Playwright)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { startFakeSupabase, PACIFIC_ALREADY } from './fake-supabase.mjs';
import { serveSite, pointAt } from './serve.mjs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_e2e_thread3';
const QR = readFileSync(new URL('../node_modules/qrcode-generator/dist/qrcode.mjs', import.meta.url), 'utf8');
const PORT = 8097, DB_PORT = 54377;
let fake, siteServer, browser, today;
const site = 'http://localhost:' + PORT;

const q = async (sql, args = []) => (await fake.pool.query(sql, args)).rows;
const one = async (sql, args = []) => (await q(sql, args))[0];

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  const setup = new pg.Pool({ connectionString: url.toString() });
  await setup.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await setup.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await setup.query(PACIFIC_ALREADY);
  today = (await setup.query('select verd_private.today()::text as d')).rows[0].d;
  // 60 answers from other accounts, so today's verdict shows the moment someone answers.
  for (let i = 0; i < 60; i++) {
    const id = (await setup.query('insert into auth.users (id) values (gen_random_uuid()) returning id')).rows[0].id;
    await setup.query("insert into public.votes (day, user_id, choice, country) values ($1, $2, $3, 'US')", [today, id, i % 4 ? 0 : 1]);
  }
  await setup.end();
  fake = await startFakeSupabase({ databaseUrl: url.toString(), port: DB_PORT });
  siteServer = await serveSite(PORT);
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
// Someone signed in with Google, with a name and an age (asks are 13+).
async function person(name) {
  const id = randomUUID();
  await q('insert into auth.users (id, is_anonymous, email) values ($1, false, $2)', [id, id.slice(0, 8) + '@verd.test']);
  const code = (await call(id, 'my_profile')).code;
  await q('update public.profiles set name = $2 where id = $1', [id, name]);
  await call(id, 'set_birth', [1996, 5]);
  return { id, code, name };
}
const befriend = async (a, b) => { await call(a.id, 'add_friend', [b.code]); await call(b.id, 'add_friend', [a.code]); };
const ask = (u, o) => call(u.id, 'create_ask', [o.kind, o.body ?? null, o.context ?? null, JSON.stringify(o.opts ?? []), o.circles ?? [],
  o.all ?? true, o.anonymous ?? false, o.hours ?? 24, o.askOf ?? null, o.imgs ?? [], o.link ?? false]);
const ageAsks = u => q(`update public.friend_posts set created_at = created_at - interval '1 day', expires_at = expires_at - interval '1 day' + interval '2 days'
                         where author = $1 and created_at > now() - interval '12 hours'`, [u.id]);
const waitFor = async (fn, what, ms = 12000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail('timed out waiting for ' + what); await new Promise(r => setTimeout(r, 120)); }
};

// A phone: signed in as `who` (or a guest with no session), Friends switched on, the tour already seen.
async function phone(who, { device = 'iPhone 14', votes = null, asks = true } = {}) {
  const ctx = await browser.newContext({ ...devices[device], locale: 'en-US', timezoneId: 'America/Los_Angeles', serviceWorkers: 'block' });
  await ctx.route('**/api.js', async route => { const r = await route.fetch(); await route.fulfill({ response: r, body: pointAt(await r.text(), fake.url, fake.anonKey) }); });
  await ctx.route('**/qr-lite.js', route => route.fulfill({ contentType: 'text/javascript', body: QR }));
  const items = { es_flags: JSON.stringify(asks ? 'friends,asks' : 'friends'), es_toured: 'true' };
  if (who) { items.es_sb = fake.sessionFor(who.id, false); items.es_born = JSON.stringify('1996-05'); }
  if (votes) items.es_myVotes = JSON.stringify(votes);
  await ctx.addInitScript(items => {
    if (!sessionStorage.getItem('seeded')) { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); }
    window.__shared = []; navigator.share = d => { window.__shared.push(d); return Promise.resolve(); };
  }, items);
  const page = await ctx.newPage();
  page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
  return { ctx, page };
}
const sheet = page => page.locator('.sheet').last();

test('with friends\' asks off: no Ask button or Asks tab, Friends opens on People, and an ask link says asks are gone', async () => {
  const me = await person('Jordan'), river = await person('River');
  await befriend(me, river);
  const a = await ask(me, { kind: 'pick', body: 'Which jacket?', opts: [{ text: 'Green' }, { text: 'Black' }], link: true });
  const { ctx, page } = await phone(river, { asks: false });
  await page.goto(site + '/friends');
  await page.getByRole('tab', { name: 'People' }).waitFor();
  assert.equal(await page.getByRole('tab', { name: /Asks/ }).count(), 0, 'no Asks tab');
  assert.equal(await page.getByRole('button', { name: 'Ask', exact: true }).count(), 0, 'no Ask button');
  assert.equal(await page.getByRole('tab', { name: 'People' }).getAttribute('aria-selected'), 'true', 'opens on People');
  await page.goto(site + '/f/' + a.token);
  await page.getByText("Asks aren't on Verd anymore").waitFor();
  assert.equal(await page.getByText('Which jacket?').count(), 0, 'the ask itself never shows');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('a circle, a friend who says yes to it, and an invite link that makes a new friend', async () => {
  const me = await person('Jordan'), river = await person('River'), kai = await person('Kai');
  await befriend(me, river);
  const handle = 'jordan' + me.code.slice(0, 5).toLowerCase();
  await call(me.id, 'set_username', [handle]);
  const { ctx, page } = await phone(me);
  await page.goto(site + '/friends?tab=circles');
  await page.getByRole('button', { name: 'New circle' }).click();
  await sheet(page).getByPlaceholder('Roommates').fill('Roommates');
  await sheet(page).getByRole('button', { name: 'Make circle' }).click();
  await page.getByRole('button', { name: /Roommates/ }).click();
  await sheet(page).getByRole('button', { name: 'River' }).click();
  await sheet(page).getByRole('button', { name: 'Send invites' }).click();
  await page.getByText('1 invite sent.').waitFor();
  const cid = (await one(`select id from public.circles where owner = $1 and name = 'Roommates'`, [me.id])).id;
  assert.equal((await one('select status from public.circle_members where circle_id = $1 and user_id = $2', [cid, river.id])).status, 'invited',
    'nobody is in a circle until they say yes');

  // River says yes from their own Circles tab.
  const r = await phone(river);
  await r.page.goto(site + '/friends?tab=circles');
  await r.page.getByText('From Jordan').waitFor();
  await r.page.getByRole('button', { name: 'Join' }).click();
  await r.page.getByText("You're in Roommates.").waitFor();
  assert.equal((await one('select status from public.circle_members where circle_id = $1 and user_id = $2', [cid, river.id])).status, 'member');
  await r.page.getByText("Circles you're in").waitFor();

  // Jordan's invite link, opened by Kai: one tap and they're friends.
  await page.goto(site + '/friends?tab=people');
  await page.getByRole('button', { name: 'Share invite link' }).click();
  const shared = await waitFor(() => page.evaluate(() => window.__shared[0]), 'the invite link');
  assert.equal(shared.url, site + '/#i=' + /i=([a-z0-9]+)/.exec(shared.url)[1] + '&f=' + me.code + '&n=' + encodeURIComponent('@' + handle),
    'the link carries the invite, the code and the @name, nothing else');
  const k = await phone(kai);
  await k.page.goto(shared.url);
  await k.page.getByRole('button', { name: 'Join @' + handle }).click();
  await k.page.getByText('You and @' + handle + ' are friends now.').waitFor();
  // Jordan's app adds Kai back the next time it opens: no request to accept.
  await page.reload();
  await waitFor(async () => (await call(me.id, 'my_friends')).friends.some(f => f.code === kai.code), 'Kai is Jordan\'s friend');
  assert.deepEqual([...page.errors, ...r.page.errors, ...k.page.errors], []);
  await ctx.close(); await r.ctx.close(); await k.ctx.close();
});

test('the five kinds of ask, each answered by a friend from their Friends page', async () => {
  const me = await person('Jordan'), river = await person('River');
  await befriend(me, river);
  const { ctx, page } = await phone(me);
  await page.goto(site + '/friends');
  const made = async () => (await one('select count(*)::int as n from public.friend_posts where author = $1', [me.id])).n;
  const compose = async (kind, fill) => {
    const n = await made();
    await page.locator('.fx-head').getByRole('button', { name: 'Ask' }).click();
    await sheet(page).getByRole('button', { name: new RegExp(kind) }).click();
    await fill(sheet(page));
    await sheet(page).getByRole('button', { name: 'Ask', exact: true }).click();
    try { await waitFor(async () => (await made()) === n + 1, kind + ' asked'); }
    catch (e) { assert.fail(kind + ' was not asked: ' + (await page.locator('#toast').textContent().catch(() => ''))); }
    await page.locator('.sheet').waitFor({ state: 'detached' }).catch(() => {});
  };
  await compose('Approve me\\?', async s => s.getByRole('textbox', { name: /Your question/ }).fill('Should I dye my hair green?'));
  await compose('Pick for me', async s => {
    await s.getByRole('textbox', { name: /Your question/ }).fill('Dinner tonight?');
    await s.getByLabel('Option 1').fill('Tacos'); await s.getByLabel('Option 2').fill('Ramen');
  });
  await compose('Advice', async s => s.getByRole('textbox', { name: /Your question/ }).fill('How do I start running?'));
  await ageAsks(me);   // 3 a day: the next two count as tomorrow's
  await page.reload();
  await compose('Guess my pick', async () => {});
  await compose('Rate my take', async s => s.getByRole('textbox', { name: /Your take/ }).fill('Cereal is a soup.'));
  assert.equal((await one('select count(*)::int as n from public.friend_posts where author = $1', [me.id])).n, 5);

  // River answers all five from the waiting list, oldest first.
  const r = await phone(river);
  await r.page.goto(site + '/friends');
  const card = text => r.page.locator('article.fx-card', { hasText: text });
  await card('Should I dye my hair green?').getByRole('button', { name: 'Yes' }).click();
  await card('Dinner tonight?').getByRole('button', { name: 'Ramen' }).click();
  await card('How do I start running?').getByRole('textbox', { name: 'Your advice' }).fill('Start with ten minutes, three times a week.');
  await card('How do I start running?').getByRole('button', { name: 'Send' }).click();
  const guess = card("Guess my pick");
  await guess.locator('.fx-opt').first().click();
  await card('Cereal is a soup.').getByRole('button', { name: 'Disagree' }).click();
  await card('Cereal is a soup.').getByRole('textbox', { name: 'Add one line' }).fill('Soup is hot.');
  await card('Cereal is a soup.').getByRole('button', { name: 'Send' }).click();
  await waitFor(async () => (await one('select count(*)::int as n from public.friend_responses where user_id = $1', [river.id])).n === 5, 'five answers', 15000)
    .catch(async e => { const got = await q('select p.kind from public.friend_responses r join public.friend_posts p on p.id = r.post_id where r.user_id = $1', [river.id]);
      throw new Error(e.message + '; answered: ' + got.map(x => x.kind).join(', ') + '; errors: ' + r.page.errors.join(' | ')); });
  const rows = await q(`select p.kind, r.choice, r.body from public.friend_responses r join public.friend_posts p on p.id = r.post_id where r.user_id = $1 order by p.kind`, [river.id]);
  assert.deepEqual(rows.map(x => [x.kind, x.choice, x.body]), [
    ['advice', null, 'Start with ten minutes, three times a week.'], ['approve', 0, null], ['guess', 0, null], ['pick', 1, null], ['rate', 1, 'Soup is hot.']]);
  await r.page.getByRole('heading', { name: 'You answered' }).waitFor();
  await r.page.getByText('1 of 1 said yes').waitFor();

  // Jordan sees the verdicts on their own asks.
  await page.reload();
  await page.getByText('1 of 1 said yes').waitFor();
  await page.getByText('Most picked Ramen, 1 of 1').waitFor();
  assert.deepEqual([...page.errors, ...r.page.errors], []);
  await ctx.close(); await r.ctx.close();
});

test('a guest answers by link with no account, sees the verdict, and is invited to join once', async () => {
  const me = await person('Jordan'), river = await person('River');
  await befriend(me, river);
  const a = await ask(me, { kind: 'pick', body: 'Which jacket?', opts: [{ text: 'Green' }, { text: 'Black' }], link: true });
  await call(river.id, 'answer_ask', [a.token, 1, null]);
  const g = await phone(null);
  await g.page.goto(site + '/f/' + a.token);
  await g.page.getByText('Jordan asked you').waitFor();
  assert.equal(await g.page.locator('meta[name="robots"][content="noindex"]').count(), 1, 'never indexed');
  await g.page.getByRole('button', { name: 'Green' }).click();
  await g.page.getByLabel(/Your first name/).fill('Sam');
  await g.page.getByRole('button', { name: 'Send my answer' }).click();
  await g.page.getByText('The verdict so far').waitFor();
  await g.page.getByText('A tie, 2 answers').waitFor();
  await g.page.getByRole('heading', { name: 'Get your own verdicts' }).waitFor();
  const r = await one(`select r.by_link, r.link_name, r.choice, u.is_anonymous from public.friend_responses r join public.friend_posts p on p.id = r.post_id
                        join auth.users u on u.id = r.user_id where p.token = $1 and r.by_link`, [a.token]);
  assert.deepEqual(r, { by_link: true, link_name: 'Sam', choice: 0, is_anonymous: true }, 'a quiet guest session, the name only Jordan sees');
  await waitFor(async () => (await one(`select count(*)::int as n from public.metric_events where name = 'friend_answer_guest'`)).n === 1, 'the guest answer measured');
  await g.page.reload();
  await g.page.getByText('The verdict so far').waitFor();
  assert.equal(await g.page.getByRole('heading', { name: 'Get your own verdicts' }).count(), 0, 'the invitation shows once');
  // Jordan sees who answered from the link.
  const v = await call(me.id, 'get_ask', [a.token]);
  assert.ok(v.replies.some(x => x.by_link && /Sam/.test(JSON.stringify(x))), 'Jordan sees Sam\'s name');
  assert.deepEqual(g.page.errors, []);
  await g.ctx.close();
});

test('Most helpful counts toward the friend\'s Advisor stat and tells them under For you', async () => {
  const me = await person('Jordan'), river = await person('River'), bo = await person('Bo');
  await befriend(me, river); await befriend(me, bo);
  const a = await ask(me, { kind: 'advice', body: 'Best way to learn guitar?' });
  await call(river.id, 'answer_ask', [a.token, null, 'Fifteen minutes a day, every day.']);
  await call(bo.id, 'answer_ask', [a.token, null, 'Learn songs you love.']);
  const { ctx, page } = await phone(me);
  await page.goto(site + '/friends/' + a.token);
  const reply = sheet(page).locator('.fx-reply', { hasText: 'Fifteen minutes a day' });
  await reply.getByRole('button', { name: 'Most helpful' }).click();
  await page.getByText('Marked most helpful. That counts toward their Advisor stat.').waitFor();
  await sheet(page).locator('.fx-reply.best', { hasText: 'Fifteen minutes a day' }).waitFor();
  assert.equal(await sheet(page).getByRole('button', { name: 'Most helpful' }).count(), 0, 'one Most helpful per ask');
  await waitFor(async () => (await call(river.id, 'my_stats')).advisor === 1, 'River\'s Advisor stat');
  assert.equal((await call(bo.id, 'my_stats')).advisor, 0);
  const r = await phone(river);
  await r.page.goto(site + '/me');
  // River is told, under For you on Me (where notes show until a push sender is on), and can clear the list.
  const forYou = r.page.locator('section.rw-card', { has: r.page.getByRole('heading', { name: 'For you' }) });
  await forYou.getByRole('link', { name: 'Your advice was marked most helpful' }).waitFor();
  await forYou.getByRole('button', { name: 'Mark all read' }).click();
  await forYou.waitFor({ state: 'detached' });
  assert.equal((await one('select count(*)::int as n from public.notifications_outbox where user_id = $1 and read_at is null', [river.id])).n, 0);
  assert.deepEqual([...page.errors, ...r.page.errors], []);
  await ctx.close(); await r.ctx.close();
});

test('an ask that runs out of time closes, leaves the waiting list, and its link stops opening', async () => {
  const me = await person('Jordan'), river = await person('River');
  await befriend(me, river);
  const a = await ask(me, { kind: 'approve', body: 'Bangs?', link: true });
  const b = await ask(me, { kind: 'approve', body: 'Road trip this weekend?' });
  const r = await phone(river);
  await r.page.goto(site + '/friends');
  await r.page.getByText('Bangs?').waitFor();
  // A day and an hour later.
  await q(`update public.friend_posts set created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour' where token = $1`, [a.token]);
  await q('select verd_private.expire_asks()');
  await r.page.reload();
  await r.page.getByText('Road trip this weekend?').waitFor();
  assert.equal(await r.page.getByText('Bangs?').count(), 0, 'gone from the waiting list');
  const { ctx, page } = await phone(me);
  await page.goto(site + '/friends');
  await page.locator('article.fx-card', { hasText: 'Bangs?' }).getByText('Closed').waitFor();
  assert.equal((await one('select link_on from public.friend_posts where token = $1', [a.token])).link_on, false, 'the link is off');
  const g = await phone(null);
  await g.page.goto(site + '/f/' + a.token);
  await g.page.getByRole('heading', { name: 'This ask is closed' }).waitFor();
  await r.page.close(); await ctx.close(); await r.ctx.close(); await g.ctx.close();
  void b;
});

test('a theme change applies at once, with no reload; a refused accent says why', async () => {
  const me = await person('Jordan');
  const { ctx, page } = await phone(me);
  await page.goto(site + '/settings');
  await page.evaluate(() => { window.__sameLoad = true; });
  // Settings is a few rows that open in place: open Theme.
  await page.locator('summary.set-row', { hasText: /^Theme/ }).click();
  const bg = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-bg').trim());
  const before = await bg();
  await page.getByRole('button', { name: /^Navy/ }).click();
  await waitFor(async () => (await bg()) === '#07101f', 'Navy on the page');
  assert.notEqual(before, '#07101f');
  await page.getByRole('button', { name: /^Light/ }).click();
  await waitFor(async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'Light on the page');
  const sun = page.getByRole('button', { name: /^Sun, too hard to read on Light/ });
  assert.equal(await sun.isDisabled(), true, 'Sun is refused on Light, and says why');
  assert.equal(await page.evaluate(() => window.__sameLoad), true, 'no reload');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('es_look')).theme), 'light');
  await waitFor(async () => ((await call(me.id, 'my_settings')).look || {}).theme === 'light', 'the look on the account');
  // A new phone starts with it.
  const p2 = await phone(me);
  await p2.page.goto(site + '/');
  await waitFor(async () => (await p2.page.evaluate(() => document.documentElement.dataset.theme)) === 'light', 'the account\'s look on a new phone');
  assert.deepEqual([...page.errors, ...p2.page.errors], []);
  await ctx.close(); await p2.ctx.close();
});

test('a Friends reply made with no signal waits in its outbox and goes when the signal is back', async () => {
  const me = await person('Jordan'), river = await person('River');
  await befriend(me, river);
  const a = await ask(me, { kind: 'approve', body: 'New phone or keep the old one?' });
  const r = await phone(river);
  await r.page.goto(site + '/friends');
  const card = r.page.locator('article.fx-card', { hasText: 'New phone or keep the old one?' });
  await card.waitFor();
  await r.ctx.setOffline(true);
  await card.getByRole('button', { name: 'No' }).click();
  await r.page.getByText("Your answer is saved and goes when you're back online.").waitFor();
  assert.equal((await one('select count(*)::int as n from public.friend_responses r join public.friend_posts p on p.id = r.post_id where p.token = $1', [a.token])).n, 0);
  assert.equal(await r.page.evaluate(() => JSON.parse(localStorage.getItem('es_friendsOutbox')).length), 1, 'kept on the phone');
  await r.ctx.setOffline(false);
  await waitFor(async () => (await one('select count(*)::int as n from public.friend_responses r join public.friend_posts p on p.id = r.post_id where p.token = $1', [a.token])).n === 1, 'the answer sent once back online');
  assert.equal((await one('select choice from public.friend_responses r join public.friend_posts p on p.id = r.post_id where p.token = $1', [a.token])).choice, 1);
  await waitFor(async () => (await r.page.evaluate(() => JSON.parse(localStorage.getItem('es_friendsOutbox') || '[]').length)) === 0, 'the outbox empty');
  assert.deepEqual(r.page.errors, []);
  await r.ctx.close();
});

test('Predict the split before the reveal, saved before the vote; never on the very first answer', async () => {
  // A first-ever answer goes straight to its verdict.
  const first = await phone(null);
  await first.page.goto(site + '/');
  await first.page.locator('#answers .ans').first().click();
  await first.page.waitForFunction(() => document.querySelector('#qcard').dataset.state === 'verdict', null, { timeout: 12000 });
  assert.equal(await first.page.getByRole('slider', { name: 'Your guess, in percent' }).count(), 0, 'no Predict on a first answer');
  await first.ctx.close();
  // Someone who answered yesterday gets a guess first.
  const me = await person('Jordan');
  const yesterday = (await one("select ($1::date - 1)::text as d", [today])).d;
  await q("insert into public.votes (day, user_id, choice, country) values ($1, $2, 1, 'US')", [yesterday, me.id]);
  const { ctx, page } = await phone(me, { votes: { [yesterday]: { choice: 1, t: Date.now() - 864e5 } } });
  await page.goto(site + '/');
  await page.locator('#answers .ans').first().click();
  const slider = page.getByRole('slider', { name: 'Your guess, in percent' });
  await slider.waitFor();
  await slider.fill('70');
  await page.getByRole('button', { name: 'Lock it in' }).click();
  await page.getByText('Your guess:').waitFor();
  const p = await one('select guess, choice from public.predictions where user_id = $1 and day = $2', [me.id, today]);
  assert.deepEqual(p, { guess: 70, choice: 0 });
  await waitFor(async () => (await one('select count(*)::int as n from public.votes where user_id = $1 and day = $2', [me.id, today])).n === 1, 'the vote');
  const pAt = (await one('select created_at from public.predictions where user_id = $1', [me.id])).created_at;
  const vAt = (await one('select created_at from public.votes where user_id = $1 and day = $2', [me.id, today])).created_at;
  assert.ok(pAt <= vAt, 'the guess was in before the vote');
  // No XP anywhere since 2026-12-07: the guess is just a guess.
  await page.waitForTimeout(1500);
  assert.equal((await page.locator('#xpSlot').innerText()).trim(), '', 'no XP chip in the top bar');
  assert.equal(await page.getByText(/\bXP\b/).count(), 0, 'no XP words on the page');
  assert.deepEqual(page.errors, []);
  await ctx.close();
});

test('posting and comments: a draft that comes back, a 3-answer poll, a reply and a comment flame, a 5-minute edit, and advice from friends', async () => {
  const mod = await person('Mod');
  await q('insert into public.moderators (user_id) values ($1) on conflict do nothing', [mod.id]);
  await q(`update public.app_config set value = 0 where key in ('posting_paused', 'post_gap_seconds', 'comment_gap_seconds', 'public_wait_start', 'public_wait_min')`);
  await q(`update public.app_config set value = 1 where key = 'auto_approve'`);
  const me = await person('Sam'), river = await person('Rae');
  await befriend(me, river);

  // Sam starts a post, leaves, and comes back to it; then makes it a poll to friends with three answers.
  const a = await phone(me, { asks: false });
  await a.page.addInitScript(() => localStorage.setItem('es_scope', JSON.stringify('friends')));
  await a.page.goto(site + '/');
  await a.page.locator('.tf-compose').click();
  await a.page.getByLabel('Your question').fill('Best pizza toping?');
  await a.page.keyboard.press('Escape');
  await a.page.locator('.sheet').waitFor({ state: 'detached' }).catch(() => {});
  await a.page.locator('.tf-compose').click();
  await a.page.getByText('Your draft is back.').waitFor();
  assert.equal(await a.page.getByLabel('Your question').inputValue(), 'Best pizza toping?');
  assert.equal(await a.page.locator('.cp-who [data-who="friends"]').getAttribute('aria-pressed'), 'true');
  await a.page.getByLabel('First answer').fill('Cheese');
  await a.page.getByLabel('Second answer').fill('Ham');
  await a.page.getByRole('button', { name: '+ Add an answer' }).click();
  await a.page.getByLabel('Third answer').fill('Corn');
  await a.page.locator('.cp-go').click();
  await a.page.getByText('Posted.').waitFor();
  const post = await one(`select id, opt_a, opt_b, opt_c, scope, kind from public.posts where user_id = $1`, [me.id]);
  assert.deepEqual([post.opt_a, post.opt_b, post.opt_c, post.scope, post.kind], ['Cheese', 'Ham', 'Corn', 'friends', 'post']);
  assert.equal(await a.page.evaluate(() => localStorage.getItem('es_postDraft')), null, 'the draft is gone once posted');

  // Sam fixes the typo within 5 minutes.
  const mine = a.page.locator('.tf-post', { hasText: 'Best pizza toping?' });
  await mine.waitFor();
  await mine.locator('.tf-dots').click();
  await a.page.getByRole('button', { name: /Edit/ }).click();
  await a.page.getByLabel('Your post').fill('Best pizza topping?');
  await sheet(a.page).getByRole('button', { name: 'Save', exact: true }).click();
  await a.page.locator('.tf-post', { hasText: 'Best pizza topping?' }).locator('.tf-edited').waitFor();

  // Rae picks the third answer, sees a bar for each, comments, replies, and flames a comment.
  const b = await phone(river, { asks: false });
  await b.page.addInitScript(() => localStorage.setItem('es_scope', JSON.stringify('friends')));
  await b.page.goto(site + '/');
  const card = b.page.locator('.tf-post', { hasText: 'Best pizza topping?' });
  await card.waitFor();
  assert.equal(await card.locator('.tf-edited').count(), 1, 'friends see it was edited');
  assert.deepEqual(await card.locator('.tf-side').allTextContents(), ['Cheese', 'Ham', 'Corn']);
  await card.getByRole('button', { name: 'Corn' }).click();
  await card.locator('.tf-poll-row').first().waitFor();
  assert.deepEqual(await card.locator('.tf-poll-row').allTextContents(), ['Cheese0%', 'Ham0%', 'Corn ✓100%']);
  await card.getByLabel('Add a comment').fill('Corn all day');
  await card.getByRole('button', { name: 'Send' }).click();
  await card.getByText('Corn all day').waitFor();
  await card.getByRole('button', { name: 'Reply' }).first().click();
  await card.getByText('Replying to yourself').waitFor();
  await card.getByLabel('Add a comment').fill('Seriously though');
  await card.getByRole('button', { name: 'Send' }).click();
  await card.locator('li.tf-cm-reply', { hasText: 'Seriously though' }).waitFor();
  const top = await one(`select id from public.comments where body = 'Corn all day'`);
  assert.equal((await one(`select parent_id from public.comments where body = 'Seriously though'`)).parent_id, top.id);
  await card.getByRole('button', { name: 'Flame this comment' }).first().click();
  await waitFor(async () => (await one('select count(*)::int as k from public.comment_likes where comment_id = $1', [top.id])).k === 1, 'the comment flame');

  // Sam asks friends for advice; Rae answers in the comments without picking anything.
  await a.page.locator('.tf-compose').click();
  await a.page.getByRole('button', { name: 'Ask my friends for advice' }).click();
  assert.equal(await a.page.locator('.cp-answers').isHidden(), true, 'no answers on an advice post');
  await a.page.getByLabel('Your question').fill('Should I take the night shift?');
  await a.page.locator('.cp-go').click();
  await a.page.getByText('Asked. Your friends answer in the comments.').waitFor();
  assert.equal((await one(`select kind, scope from public.posts where body = 'Should I take the night shift?'`)).kind, 'advice');
  await b.page.reload();
  const adv = b.page.locator('.tf-post', { hasText: 'Should I take the night shift?' });
  await adv.waitFor();
  assert.equal(await adv.locator('.tf-tag', { hasText: 'Advice' }).count(), 1);
  assert.equal(await adv.locator('.tf-side').count(), 0, 'nothing to pick');
  await adv.getByLabel('Add a comment').fill('Only if the pay is better');
  await adv.getByRole('button', { name: 'Send' }).click();
  await adv.getByText('Only if the pay is better').waitFor();
  assert.deepEqual([...a.page.errors, ...b.page.errors], []);
  await a.ctx.close(); await b.ctx.close();
});

test('friends and profile: close friends and a post only they see, people you may know, bio and link, your posts grid, Settings in a few rows', async () => {
  const mod = await person('Mod2');
  await q('insert into public.moderators (user_id) values ($1) on conflict do nothing', [mod.id]);
  await q(`update public.app_config set value = 0 where key in ('posting_paused', 'post_gap_seconds', 'comment_gap_seconds', 'public_wait_start', 'public_wait_min')`);
  await q(`update public.app_config set value = 1 where key = 'auto_approve'`);
  const me = await person('Kai'), near = await person('Lee'), other = await person('Mo'), fof = await person('Nia');
  await q(`update public.profiles set username = 'nia_x' where id = $1`, [fof.id]);
  await q(`update public.profiles set username = 'kai_x' where id = $1`, [me.id]);
  await befriend(me, near); await befriend(me, other);
  await befriend(fof, near); await befriend(fof, other);   // Nia is a friend of 2 of Kai's friends
  const a = await phone(me, { asks: false });
  await a.page.addInitScript(() => localStorage.setItem('es_scope', JSON.stringify('friends')));

  // Close friends: picked on the Friends page.
  await a.page.goto(site + '/friends?tab=close');
  await a.page.getByRole('button', { name: 'Add Lee to close friends' }).click();
  await a.page.getByRole('button', { name: 'Remove Lee from close friends' }).waitFor();
  assert.deepEqual(await call(me.id, 'my_close_friends'), [near.code]);

  // A post to Close friends: Lee sees it, Mo doesn't.
  await a.page.goto(site + '/');
  await a.page.locator('.tf-compose').click();
  await a.page.locator('.cp-who [data-who="close"]').click();
  await a.page.getByLabel('Your question').fill('Should I text them back?');
  await a.page.locator('.cp-go').click();
  await a.page.getByText('Posted.').waitFor();
  assert.equal((await one(`select scope from public.posts where body = 'Should I text them back?'`)).scope, 'close');
  const seen = async who => (await call(who.id, 'get_posts', ['US', null, null])).posts.some(p => p.body === 'Should I text them back?');
  assert.equal(await seen(near), true); assert.equal(await seen(other), false);
  await a.page.locator('.tf-post', { hasText: 'Should I text them back?' }).locator('.tf-kick', { hasText: 'Close friends' }).waitFor();

  // People you may know, at the top of the Friends tab.
  const strip = a.page.locator('.tf-suggest');
  await strip.getByText('@nia_x').waitFor();
  await strip.getByRole('button', { name: 'Add @nia_x' }).click();
  await strip.getByRole('button', { name: 'Request sent to @nia_x' }).waitFor();

  // Me: bio and link, and the posts grid.
  await a.page.goto(site + '/me');
  await a.page.getByRole('button', { name: 'Add a bio and link' }).click();
  await sheet(a.page).getByLabel('Bio', { exact: true }).fill('Night shift nurse');
  await sheet(a.page).getByLabel('One link').fill('kai.example.com');
  await sheet(a.page).getByRole('button', { name: 'Save', exact: true }).click();
  await a.page.locator('a.prof-link', { hasText: 'kai.example.com' }).waitFor();
  assert.equal(await a.page.locator('a.prof-link').getAttribute('href'), 'https://kai.example.com');
  await a.page.locator('.me-tile', { hasText: 'Should I text them back?' }).click();
  await sheet(a.page).getByText('Close friends · 0 answers').waitFor();
  await a.page.keyboard.press('Escape');

  // Settings: four rows up top, the rest under More.
  await a.page.goto(site + '/settings');
  await a.page.locator('.set-label', { hasText: 'More' }).waitFor();
  const top = await a.page.locator('.page > .set-list').first().locator('summary.set-row b').allTextContents();
  assert.deepEqual(top, ['Account', 'Notifications', 'Privacy', 'Theme']);
  assert.deepEqual([...a.page.errors], []);
  await a.ctx.close();
});

test('alerts, links and welcome: flames on a post come as one grouped line that opens the post, your own @link, someone else\'s, and the welcome page', async () => {
  const mod = await person('Mod3');
  await q('insert into public.moderators (user_id) values ($1) on conflict do nothing', [mod.id]);
  await q(`update public.app_config set value = 0 where key in ('posting_paused', 'post_gap_seconds', 'comment_gap_seconds', 'public_wait_start', 'public_wait_min')`);
  await q(`update public.app_config set value = 1 where key = 'auto_approve'`);
  const me = await person('Ola'), f1 = await person('Pia'), f2 = await person('Quin');
  await q(`update public.profiles set username = 'ola_x' where id = $1`, [me.id]);
  await q(`update public.profiles set username = 'pia_x' where id = $1`, [f1.id]);
  await befriend(me, f1); await befriend(me, f2);
  await call(me.id, 'create_post_v2', ['Bangs or no bangs?', 'friends', 'US', null, null, null, 'post', null]);
  const pid = (await one(`select id from public.posts where body = 'Bangs or no bangs?'`)).id;
  await call(f1.id, 'like_post', [pid, true]); await call(f2.id, 'like_post', [pid, true]);

  // One line for both flames, and it opens the post on Me.
  const a = await phone(me, { asks: false });
  await a.page.goto(site + '/');
  await a.page.getByRole('button', { name: /^For you, \d+ new$/ }).click();
  const line = sheet(a.page).getByRole('link', { name: /^(Pia|Quin) and 1 other flamed your post$/ });
  await line.waitFor();
  await line.click();
  await a.page.waitForURL(u => u.pathname === '/me');
  await sheet(a.page).getByText('Bangs or no bangs?').waitFor();
  await a.page.keyboard.press('Escape');

  // Your own link, from Me's More menu: copy it for your bio.
  await a.page.goto(site + '/@ola_x');
  await a.page.getByRole('button', { name: 'Copy my link' }).waitFor();
  await a.page.getByText(/\/@ola_x$/).waitFor();
  assert.deepEqual([...a.page.errors], []);
  await a.ctx.close();

  // Someone else's link, opened by a guest: Add friend asks them to sign in, and a line on what Verd is.
  const g = await phone(null, { asks: false });
  await g.page.goto(site + '/@pia_x');
  await g.page.getByRole('heading', { name: '@pia_x' }).waitFor();
  await g.page.getByRole('button', { name: 'Add friend' }).waitFor();
  await g.page.getByRole('heading', { name: "What's Verd?" }).waitFor();
  await g.page.goto(site + '/@nobody_here');
  await g.page.getByText('Nobody on Verd goes by @nobody_here.').waitFor();
  await g.page.goto(site + '/welcome');
  await g.page.getByRole('heading', { name: 'One question a day. See where everyone lands.' }).waitFor();
  await g.page.getByRole('button', { name: 'Continue with Google' }).waitFor();
  await g.page.getByRole('link', { name: "Answer today's question" }).click();
  await g.page.waitForURL(u => u.pathname === '/');
  assert.deepEqual([...g.page.errors], []);
  await g.ctx.close();
});
