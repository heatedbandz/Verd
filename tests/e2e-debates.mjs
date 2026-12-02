// End to end: the Debates screens in a real browser against the stand-in Supabase on a real Postgres
// (debates-harness.mjs). Posting a debate; picking a side and posting one argument; upvoting an opposing-side
// argument; "Changed my mind" with undo; Fix-it solution voting and merging; a debate closing into its verdict page;
// a report auto-hiding an item at 3 reports; the pile-on guard slowing a burst from new accounts. Every screen is also
// checked for console errors, tap targets under 44px and sideways scrolling at 375 wide.
//
//   cd tests && node --test e2e-debates.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startHarness } from './debates-harness.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
let H, browser;

before(async () => { H = await startHarness({ port: 5191, fakePort: 54391 }); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await H?.close(); });

// A page signed in as `who` (an account from H.account), 390 wide unless said otherwise.
async function open(who, path = '/debates', viewport = { width: 390, height: 844 }) {
  const ctx = await browser.newContext({ viewport });
  if (who) await ctx.addInitScript(t => localStorage.setItem('dbh_token', t), who.token);
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  await page.goto(H.url + path);
  await page.evaluate(() => window.__ready);
  return page;
}
const settle = page => page.waitForFunction(() => !document.querySelector('[aria-busy="true"], .db-skel'), null, { timeout: 8000 });
const q1 = (sql, p) => H.admin.query(sql, p).then(r => r.rows[0]);
// Optimistic screens change before the database answers: wait for the database itself.
async function until(sql, p, test, what) {
  for (let i = 0; i < 50; i++) { const r = await q1(sql, p); if (test(r)) return r; await new Promise(r => setTimeout(r, 100)); }
  assert.fail('timed out waiting for ' + what);
}
async function checkLayout(page, what) {
  const r = await page.evaluate(() => {
    const small = [];
    for (const e of document.querySelectorAll('.db button, .db a.db-btn, .db .db-chip, .db .db-tab, .db select'))
      { const b = e.getBoundingClientRect(); if (b.width && b.height && (b.height < 43.5 || b.width < 43.5)) small.push((e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 30) + ' ' + Math.round(b.width) + 'x' + Math.round(b.height)); }
    return { small, wide: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  assert.deepEqual(r.small, [], what + ': tap targets under 44px');
  assert.equal(r.wide, false, what + ': scrolls sideways');
  assert.deepEqual(page.errors, [], what + ': console errors');
}

test('the feed shows real numbers, every filter works, and the list has an end', async () => {
  const page = await open(null);
  await settle(page);
  assert.ok(await page.locator('.db-item').count() >= 5, 'the seed debates are there');
  assert.equal(await page.getByText('No votes yet. Pick a side and start it.').count() > 0, true, 'zero is said honestly');
  for (const f of ['New', 'Top Today', 'Rising', 'Fix-it', 'Versus', 'Verdicts', 'Hot']) {
    await page.getByRole('button', { name: f, exact: true }).click();
    await settle(page);
    assert.ok(await page.locator('.db-list > li').count() >= 1, f + ' shows something (items or a next step)');
    await checkLayout(page, 'feed ' + f);
  }
  assert.ok(await page.getByText(/That's every open debate/).count() === 1, 'the feed ends');
});

test('posting a debate, picking a side, one argument, and the split appears only after picking', async () => {
  const me = await H.account({ name: 'first_poster' });
  const page = await open(me, '/debates?new=debate');
  await page.getByLabel('Title').fill('Should every school have a four-day week?');
  await page.getByRole('button', { name: 'Post it' }).click();
  await page.waitForSelector('h1.db-title');
  assert.equal(await page.locator('h1.db-title').textContent(), 'Should every school have a four-day week?');
  assert.match(page.url(), /\/debates\/\d+$/);
  assert.equal(await page.locator('.db-split').count(), 0, 'no split before picking');
  // Typing straight after picking: the side's confirmation repaints the page, and the words and the button stay.
  await page.route('**/rest/v1/rpc/pick_side', async r => { await new Promise(f => setTimeout(f, 800)); await r.continue(); });
  const confirmed = page.waitForResponse(r => /\/rpc\/pick_side$/.test(r.url()));
  await page.getByRole('button', { name: 'For', exact: true }).first().click();
  const words = 'A shorter week leaves time to rest, so the four days are sharper.';
  await page.getByLabel(/Your argument for For/).fill(words);
  await confirmed; await page.waitForTimeout(150);
  assert.equal(await page.getByLabel(/Your argument for For/).inputValue(), words, 'what was typed survives the repaint');
  await page.waitForSelector('.db-split');
  await page.getByRole('button', { name: 'Post argument' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.db-arg p')].some(p => /shorter week/.test(p.textContent)));
  const id = Number(page.url().split('/').pop());
  await until(`select count(*)::int n from public.arguments where debate_id = $1`, [id], r => r.n === 1, 'the argument saved');
  assert.equal(await page.locator('#dba').count(), 0, 'one argument each: the box is gone');
  await page.reload(); await page.evaluate(() => window.__ready); await settle(page);
  assert.equal(await page.locator('.db-arg').count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Edit' }).count(), 1, 'editable for 5 minutes');
  await checkLayout(page, 'debate page');
});

test('upvoting the other side\'s argument counts as Respect; "Changed my mind" moves your side and undo puts it back', async () => {
  const author = await H.account({ name: 'pro_writer' }), other = await H.account({ name: 'con_reader' });
  const id = Number((await q1(`select id from public.debates where seed_key = 's01-school-start'`)).id);
  const a = await open(author, '/debates/' + id); await settle(a);
  await a.getByRole('button', { name: 'For', exact: true }).first().click(); await a.waitForSelector('.db-split');
  await a.getByLabel(/Your argument for/).fill('Teenagers sleep later by biology. A later start fits how they work.');
  await a.getByRole('button', { name: 'Post argument' }).click();
  await a.waitForFunction(() => document.querySelectorAll('.db-arg').length === 1 && !/new/.test(document.querySelector('.db-arg').textContent));
  await a.waitForTimeout(300);
  const b = await open(other, '/debates/' + id); await settle(b);
  await b.getByRole('button', { name: 'Against', exact: true }).first().click(); await b.waitForSelector('.db-split');
  await b.locator('.db-col.a .db-vote[aria-label^="Upvote"]').click();
  await b.getByText(/Respect\. Upvoting the other side/).waitFor();
  const ev = await q1(`select payload from public.events where type = 'argument_upvoted' and user_id = $1`, [other.id]);
  assert.equal(ev.payload.opposing, true);
  await b.getByRole('button', { name: 'Changed my mind' }).click();
  await b.getByText('Noted. That argument just changed a mind.').waitFor();
  assert.equal((await q1(`select side from public.debate_votes where debate_id = $1 and user_id = $2`, [id, other.id])).side, 0);
  assert.equal(await b.locator('.db-side.a').getAttribute('aria-pressed'), 'true');
  await b.getByRole('button', { name: /Changed my mind · Undo/ }).click();
  await b.waitForFunction(() => document.querySelector('.db-side.b').getAttribute('aria-pressed') === 'true');
  await b.waitForTimeout(400);
  assert.equal((await q1(`select side from public.debate_votes where debate_id = $1 and user_id = $2`, [id, other.id])).side, 1);
  assert.equal((await q1(`select count(*)::int n from public.mind_changes where debate_id = $1`, [id])).n, 0);
  await checkLayout(b, 'debate after mind change');
});

test('Fix-it: propose, back a fix, and the author merges a duplicate', async () => {
  const author = await H.account({ name: 'fix_author' }), s1 = await H.account({ name: 'fixer_one' }), s2 = await H.account({ name: 'fixer_two' }), voter = await H.account();
  const id = Number((await q1(`insert into public.debates (kind, title, topic, author_id) values ('fixit', 'The bus to school is always late', 'school', $1) returning id`, [author.id])).id);
  for (const [who, text] of [[s1, 'Add a second bus on the busiest route.'], [s2, 'Put one more bus on the busy route.']]) {
    const p = await open(who, '/debates/' + id); await settle(p);
    await p.getByLabel('Propose a fix').fill(text);
    await p.getByRole('button', { name: 'Propose' }).click();
    await p.waitForFunction(t => [...document.querySelectorAll('.db-sol p')].some(x => x.textContent === t), text);
    await p.waitForTimeout(300);
  }
  const v = await open(voter, '/debates/' + id); await settle(v);
  await v.getByLabel('Propose a fix').fill('Text parents when the bus is running');   // half-written when they vote
  await v.locator('.db-sol .db-vote[aria-label^="Back this fix"]').first().click();
  await v.waitForFunction(() => document.querySelector('.db-sol .db-vote[aria-pressed="true"]'));
  await v.waitForTimeout(300);
  assert.equal(await v.getByLabel('Propose a fix').inputValue(), 'Text parents when the bus is running', 'a vote landing keeps a half-written fix');
  const a = await open(author, '/debates/' + id); await settle(a);
  const sel = a.locator('select[aria-label="Merge this fix into another"]').nth(1);
  const target = await sel.locator('option').nth(1).getAttribute('value');
  await sel.selectOption(target);
  await a.getByText('Merged. Its backers moved over.').waitFor();
  await a.waitForFunction(() => document.querySelectorAll('.db-sol').length === 1);
  assert.match(await a.locator('.db-sol .db-by').textContent(), /1 similar fix merged in/);
  await checkLayout(a, 'fix-it');
});

test('a debate closes into its verdict page, with a share card', async () => {
  const author = await H.account({ name: 'verdict_author' }), people = await Promise.all([1, 2, 3].map(() => H.account()));
  const id = Number((await q1(`insert into public.debates (kind, title, side_a, side_b, topic, author_id) values ('versus', 'Cats or dogs for a first pet?', 'Cats', 'Dogs', 'life', $1) returning id`, [author.id])).id);
  for (const [i, p] of people.entries()) await H.admin.query(`insert into public.debate_votes (debate_id, user_id, side, first_side) values ($1, $2, $3, $3)`, [id, p.id, i ? 0 : 1]);
  await H.admin.query(`insert into public.arguments (debate_id, user_id, side, body, votes) values ($1, $2, 0, 'Cats look after themselves, which suits a busy family.', 2)`, [id, people[1].id]);
  await H.admin.query(`update public.debates set closes_at = now() - interval '1 second' where id = $1`, [id]);
  await H.admin.query(`delete from verd_private.job_log where job = 'close_debates'`);
  const page = await open(null, '/debates/' + id); await settle(page);
  await page.getByText('Verdict', { exact: true }).waitFor();
  assert.match(await page.locator('.db-big').textContent(), /Cats wins, 67%/);
  assert.equal(await page.getByText('A small crowd decided this one. Every vote was a real person.').count(), 1);
  assert.equal(await page.getByRole('heading', { name: 'Top arguments' }).count(), 1);
  assert.ok(await page.getByText('MVP').count() >= 1);
  assert.equal(await page.getByRole('button', { name: 'Share the verdict' }).count(), 1);
  assert.equal(await page.getByRole('link', { name: 'See open debates' }).count(), 1, 'a next step, never a dead end');
  await page.goto(H.url + '/debates/' + id + '/verdict'); await page.evaluate(() => window.__ready); await settle(page);
  assert.match(await page.locator('.db-big').textContent(), /Cats wins/);
  await checkLayout(page, 'verdict');
});

test('three reports hide an argument for everyone', async () => {
  const w = await H.account({ name: 'reported_writer' });
  const id = Number((await q1(`select id from public.debates where seed_key = 's05-athletes-paid'`)).id);
  await H.admin.query(`insert into public.debate_votes (debate_id, user_id, side, first_side) values ($1, $2, 0, 0)`, [id, w.id]);
  await H.admin.query(`insert into public.arguments (debate_id, user_id, side, body) values ($1, $2, 0, 'They bring in the money, so they should share it.')`, [id, w.id]);
  for (let i = 0; i < 3; i++) {
    const r = await H.account({ real: false });
    const p = await open(r, '/debates/' + id); await settle(p);
    await p.locator('.db-arg .db-more').first().click();
    await p.getByRole('button', { name: 'Report', exact: true }).click();
    await p.getByText(/Reported\. It's hidden for you/).waitFor();
    assert.equal(await p.locator('.db-arg').count(), 0, 'hidden for the reporter at once');
    await p.waitForTimeout(250);
  }
  const anyone = await open(null, '/debates/' + id); await settle(anyone);
  assert.equal(await anyone.locator('.db-arg').count(), 0, 'hidden for everyone at 3 reports');
  const mod = await H.account({ mod: true, name: 'mod_two' });
  const m = await open(mod, '/debates/review'); await settle(m);
  await m.getByText('They bring in the money, so they should share it.').waitFor();
  await checkLayout(m, 'review queue');
});

test('the pile-on guard slows a burst of new accounts on one side', async () => {
  const id = Number((await q1(`select id from public.debates where seed_key = 's02-phones-class'`)).id);
  for (let i = 0; i < 5; i++) {
    const n = await H.account({ hours: 1 });
    await H.admin.query(`insert into public.debate_votes (debate_id, user_id, side, first_side, weight) values ($1, $2, 1, 1, 0.3)`, [id, n.id]);
    await H.admin.query(`insert into public.arguments (debate_id, user_id, side, body) values ($1, $2, 1, $3)`, [id, n.id, 'Phones help in emergencies, number ' + i]);
  }
  const late = await H.account({ hours: 2, name: 'late_newcomer' });
  const p = await open(late, '/debates/' + id); await settle(p);
  await p.getByRole('button', { name: 'Against', exact: true }).first().click(); await p.waitForSelector('.db-split');
  await p.getByLabel(/Your argument for/).fill('Students can call home when something goes wrong.');
  await p.getByRole('button', { name: 'Post argument' }).click();
  await p.getByText(/getting a rush of new accounts, so posting is slowed/).waitFor();
  assert.equal((await q1(`select count(*)::int n from public.arguments where debate_id = $1 and user_id = $2`, [id, late.id])).n, 0);
});

test('boards, Hall of Fame, rules and search hold up at 375, 768 and 1440 wide', async () => {
  for (const width of [375, 768, 1440]) for (const path of ['/debates/top', '/debates/hall', '/debates/rules', '/debates/search?q=school', '/debates?new=fix']) {
    const p = await open(null, path, { width, height: 900 }); await settle(p);
    await checkLayout(p, path + ' at ' + width);
    await p.context().close();
  }
  const p = await open(null, '/debates/top'); await settle(p);
  assert.equal(await p.getByText(/Ranks start once 10 debates are getting votes/).count(), 1, 'below 10, no ranks and an honest note');
});
