// Ask the world (the question queue) and its daily promotion, plus the contact inbox, on a real local Postgres with
// setup.sql loaded. Every request runs like PostgREST runs it: SET ROLE plus the JWT claims, in one transaction.
//
//   cd tests && node --test db-queue.test.mjs     (needs Postgres; DATABASE_URL, default postgres://postgres:postgres@localhost:5432/postgres)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_test_queue';
let pool, today;

const day = (base, delta) => { const d = new Date(base + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); };
async function as(role, uid, sql, params = []){
  const c = await pool.connect();
  try{
    await c.query('begin'); await c.query(`set local role ${role}`);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(uid ? { sub: uid, role } : { role })]);
    const r = await c.query(sql, params); await c.query('commit'); return r;
  }catch(e){ await c.query('rollback').catch(() => {}); throw e; }
  finally{ c.release(); }
}
const admin = (sql, params) => pool.query(sql, params);
const one = async (sql, params) => (await admin(sql, params)).rows[0];
const call = (uid, fn, args = [], role = 'authenticated') =>
  as(role, uid, `select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) as r`, args).then(r => r.rows[0].r);
const refused = (p, re, why) => assert.rejects(p, e => { assert.match(e.message, re, why + ': ' + e.message); return true; }, why);
async function user(){ const id = randomUUID(); await admin('insert into auth.users (id) values ($1)', [id]); return id; }
// Someone who has answered n daily questions before today (so they may upvote from 3).
async function voter(n = 3){ const id = await user(); for (let d = 1; d <= n; d++) await admin("insert into public.votes (day, user_id, choice, country) values ($1, $2, 0, 'US')", [day(today, -d), id]); return id; }
// Puts an item and its upvotes before the cutoff that starts day d, the way they'd be if made the evening before.
async function beforeCutoff(id, d){
  await admin("update public.queue_items set created_at = verd_private.day_start($1) - interval '3 hours' where id = $2", [d, id]);
  await admin("update public.queue_votes set created_at = verd_private.day_start($1) - interval '2 hours' where item_id = $2", [d, id]);
}
const decide = d => one('select verd_private.open_day($1) as w', [d]).then(r => r.w == null ? null : Number(r.w));
const questionOn = d => one('select text, created_by, source_item from public.questions where active_date = $1', [d]);
// open_day only decides a day that has started. The tests decide days in the past that the schedule hasn't decided
// yet (nothing ran them), so each starts clean.
async function fresh(d){ await admin('delete from public.queue_days where day = $1', [d]); }

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
  await pool.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await pool.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
  await pool.query("update verd_private.clock set pacific_from = '-infinity'");
  today = (await one('select verd_private.today()::text as d')).d;
});
after(async () => { await pool?.end(); });

test('asking: the automated rules check runs first, and a question is in the queue straight away', async () => {
  const a = await user();
  await refused(call(a, 'submit_question', ['Why?', null, 'takes']), /10 to 140/, 'too short');
  await refused(call(a, 'submit_question', ['SHOULD EVERYONE SHOUT ALL THE TIME?', null, 'takes']), /all caps/, 'shouting');
  await refused(call(a, 'submit_question', ['Is this site good https://spam.example.com?', null, 'takes']), /friendly/, 'a link');
  await refused(call(a, 'submit_question', ['Pick a colour for the sky today?', ['Blue', 'Blue'], 'takes']), /2 to 4 different/, 'the same answer twice');
  await refused(call(a, 'submit_question', ['Is a hot dog a sandwich', null, 'food']), /asked already/, 'a question Verd already asked');
  await refused(call(null, 'submit_question', ['Would anyone answer this without a session?', null, 'takes'], 'anon'), /sign in first|permission denied/, 'no session');
  const r = await call(a, 'submit_question', ['  would you   rather   have a tail or wings  ', ['A tail', 'Wings'], 'rather']);
  assert.equal(r.text, 'Would you rather have a tail or wings?', 'tidied: spaces, capital, question mark');
  assert.deepEqual(r.answers, ['A tail', 'Wings']);
  await refused(call(await user(), 'submit_question', ['Would you rather have a tail or wings?', null, 'rather']), /asked already/, 'a duplicate in the queue');
  await call(a, 'submit_question', ['Should every town have a free library?', null, 'life']);
  await call(a, 'submit_question', ['Is it rude to recline your seat on a plane?', null, 'takes']);
  await refused(call(a, 'submit_question', ['Is cereal a soup or a salad really?', null, 'food']), /3 questions today/, 'a fourth today');
  const list = await call(null, 'queue_list', [20, null, null], 'anon');
  assert.ok(list.items.some(x => x.text === 'Would you rather have a tail or wings?'), 'public at once');
  assert.ok(list.items.every(x => !('user_id' in x)), 'never says who asked, beyond an @name they chose');
  assert.equal(list.can_upvote, false);
});

test('upvoting: only after 3 answered days, never your own, once each, and it can be taken back', async () => {
  const asker = await user();
  const { id } = await call(asker, 'submit_question', ['Would you rather explore the deep sea or outer space?', ['Deep sea', 'Outer space'], 'rather']);
  const newbie = await voter(2), regular = await voter(3);
  await refused(call(newbie, 'upvote_question', [id, true]), /answer 3 daily questions/, 'two days answered');
  await refused(call(asker, 'upvote_question', [id, true]), /own question/, 'your own');
  assert.equal((await call(regular, 'upvote_question', [id, true])).upvotes, 1);
  assert.equal((await call(regular, 'upvote_question', [id, true])).upvotes, 1, 'twice is once');
  assert.equal((await call(regular, 'upvote_question', [id, false])).upvotes, 0, 'taken back');
  assert.equal((await call(regular, 'upvote_question', [id, true])).upvotes, 1);
  const seen = await call(regular, 'queue_list', [50, null, null]);
  assert.equal(seen.can_upvote, true); assert.equal(seen.items.find(x => x.id === id).upvoted, true);
});

test('the list pages by upvotes then age, with no repeats or gaps', async () => {
  const all = (await call(null, 'queue_list', [50, null, null], 'anon')).items;
  const got = []; let cur = null;
  for (;;){
    const page = (await call(null, 'queue_list', [2, cur && cur.upvotes, cur && cur.id], 'anon')).items;
    if (!page.length) break;
    got.push(...page); cur = page[page.length - 1];
  }
  assert.deepEqual(got.map(x => x.id), all.map(x => x.id));
  for (let i = 1; i < all.length; i++) assert.ok(all[i - 1].upvotes > all[i].upvotes || (all[i - 1].upvotes === all[i].upvotes && all[i - 1].id < all[i].id), 'ordered');
});

test('promotion: the top question with enough upvotes before the cutoff becomes that day\'s question', async () => {
  const d = day(today, -1);   // a day that has started; nothing decided it in this database
  await fresh(d);
  const builtIn = await questionOn(d);
  assert.equal(builtIn.created_by, null, 'a built-in question to replace');
  const asker = await user(), other = await user();
  const top = (await call(asker, 'submit_question', ['Would you rather time travel to the past or the future?', ['Past', 'Future'], 'rather'])).id;
  const second = (await call(other, 'submit_question', ['Should phones be banned at concerts?', null, 'music'])).id;
  const late = (await call(other, 'submit_question', ['Is it okay to clap when a plane lands?', null, 'takes'])).id;
  for (let i = 0; i < 4; i++) await call(await voter(), 'upvote_question', [top, true]);
  for (let i = 0; i < 3; i++) await call(await voter(), 'upvote_question', [second, true]);
  for (let i = 0; i < 9; i++) await call(await voter(), 'upvote_question', [late, true]);
  await beforeCutoff(top, d); await beforeCutoff(second, d);
  // "late" has the most upvotes, but it was asked after the day began, so it waits for a later day.
  assert.equal(await decide(d), top);
  const now = await questionOn(d);
  assert.equal(now.text, 'Would you rather time travel to the past or the future?');
  assert.equal(now.created_by, asker); assert.equal(Number(now.source_item), top);
  assert.equal((await one('select status, promoted_for::text as d from public.queue_items where id = $1', [top])).d, d);
  const moved = await one('select active_date::text as d from public.questions where text = $1', [builtIn.text]);
  assert.ok(moved && moved.d > d, 'the built-in question moved to a free day after the last, not lost');
  // Deciding again changes nothing.
  assert.equal(await decide(d), null);
  assert.equal((await questionOn(d)).text, now.text);
  // Credited by @name when the asker has one, in the day's own question.
  const q = await call(null, 'get_question', [d], 'anon').catch(() => null);
  if (q) assert.equal(q.text, now.text);
});

test('promotion: upvotes after the cutoff don\'t count, too few means no change, and a day not started waits', async () => {
  const d = day(today, -2); await fresh(d);
  const before = await questionOn(d);
  const id = (await call(await user(), 'submit_question', ['Would you rather never be cold or never be hot again?', ['Never cold', 'Never hot'], 'rather'])).id;
  for (let i = 0; i < 2; i++) await call(await voter(), 'upvote_question', [id, true]);
  await beforeCutoff(id, d);
  // A third upvote, but after the cutoff.
  await call(await voter(), 'upvote_question', [id, true]);
  await admin("update public.queue_votes set created_at = verd_private.day_start($1) + interval '1 hour' where item_id = $2 and created_at = (select max(created_at) from public.queue_votes where item_id = $2)", [d, id]);
  assert.equal(await decide(d), null, 'two upvotes before the cutoff are fewer than the minimum of 3');
  assert.equal((await questionOn(d)).text, before.text);
  assert.ok(await one('select 1 as y from public.queue_days where day = $1 and item_id is null', [d]), 'the day is decided either way');
  assert.equal((await one('select status from public.queue_items where id = $1', [id])).status, 'queued', 'still waiting for a later day');
  assert.equal(await decide(day(today, 2)), null, 'a day that hasn\'t started is never decided early');
  assert.equal(await one('select 1 as y from public.queue_days where day = $1', [day(today, 2)]), undefined);
});

test('promotion: an editor\'s question and a removed question are never replaced or promoted', async () => {
  const d = day(today, -3); await fresh(d);
  await admin("update public.questions set created_by = (select id from auth.users limit 1) where active_date = $1", [d]);   // an editor's pick
  const ed = await questionOn(d);
  const mod = await user(); await admin('insert into public.moderators (user_id) values ($1)', [mod]);
  const good = (await call(await user(), 'submit_question', ['Would you rather live without music or without movies?', ['No music', 'No movies'], 'rather'])).id;
  const bad = (await call(await user(), 'submit_question', ['Should homework be done on weekends at all?', null, 'school'])).id;
  for (const id of [good, bad]) for (let i = 0; i < 5; i++) await call(await voter(), 'upvote_question', [id, true]);
  for (let i = 0; i < 2; i++) await call(await voter(), 'upvote_question', [bad, true]);
  await beforeCutoff(good, d); await beforeCutoff(bad, d);
  await call(mod, 'moderate_item', ['queue', bad, 'remove', 'duplicate']);
  assert.equal(await decide(d), null, 'an editor\'s day stays as it is');
  assert.equal((await questionOn(d)).text, ed.text);
  const d2 = day(today, -4); await fresh(d2);
  await beforeCutoff(good, d2);
  assert.equal(await decide(d2), good, 'the removed one, with more upvotes, is passed over');
  assert.equal((await one('select status from public.queue_items where id = $1', [bad])).status, 'removed');
});

test('contact: anyone with a session writes a few a day; only moderators read the inbox', async () => {
  const guest = await user(), mod = await user();
  await admin('insert into public.moderators (user_id) values ($1)', [mod]);
  await refused(call(guest, 'send_contact', ['hey', null, 'other']), /between 5 and 1000/, 'too short');
  await refused(call(guest, 'send_contact', ['Please look at this one', 'javascript:alert(1)', 'report']), /link does not look right/, 'a script link');
  await refused(call(guest, 'send_contact', ['Please look at this one', null, 'gossip']), /bad topic|check|violates/, 'an unknown topic');
  for (const t of ['appeal', 'report', 'bug']) await call(guest, 'send_contact', ['Message about ' + t + ' here', '/archive?d=' + today, t]);
  await refused(call(guest, 'send_contact', ['One more message today', null, 'idea']), /enough messages/, 'a fourth');
  await refused(call(guest, 'contact_inbox', []), /moderators only|permission denied/, 'a person reading the inbox');
  await refused(call(null, 'contact_inbox', [], 'anon'), /permission denied|moderators only/, 'anonymous');
  const inbox = await call(mod, 'contact_inbox', []);
  const mine = inbox.filter(m => m.body.startsWith('Message about'));
  assert.equal(mine.length, 3); assert.ok(mine.every(m => m.link === '/archive?d=' + today));
  await call(mod, 'close_contact', [mine[0].id]);
  assert.equal((await call(mod, 'contact_inbox', [])).filter(m => m.body.startsWith('Message about')).length, 2, 'done ones leave the inbox');
});
