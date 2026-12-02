// Thread 3 in the database: Friends (circles, the five kinds of ask, the link page), the reward engine, settings
// and notifications, and measurement. Same rules as db-v2.test.mjs: a real local Postgres with setup.sql loaded
// twice, and every request run the way PostgREST runs it (SET ROLE anon|authenticated plus the JWT claims).
//
// The privacy tests try every way a browser could get at an ask it isn't in: the RPCs, a direct select, the link
// page, the feed, a friend's card, notifications and the numbers. Each has to come back empty or refused.
//
//   cd tests && npm install && node --test db-friends.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { XP, DAILY_CAP, levelStart, levelFor, tierFor, MAX_LEVEL, opinionType } from '../rewards.js';

const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_test_friends';
const here = p => new URL(p, import.meta.url);
let pool, today;

const day = (base, delta) => { const d = new Date(base + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + delta); return d.toISOString().slice(0, 10); };

async function as(role, uid, sql, params = []) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(uid ? { sub: uid, role } : { role })]);
    const r = await c.query(sql, params);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
const admin = (sql, params) => pool.query(sql, params);
const one = async (sql, params) => (await admin(sql, params)).rows[0];
const denied = async (promise, why) => {
  await assert.rejects(promise, e => { assert.equal(e.code, '42501', `${why}: expected permission denied, got ${e.code} ${e.message}`); return true; }, why);
};
const refused = async (promise, pattern, why) => {
  await assert.rejects(promise, e => { assert.match(e.message, pattern, `${why}: got ${e.code} ${e.message}`); return true; }, why);
};
const call = (uid, fn, args = [], role = 'authenticated') =>
  as(role, uid, `select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) as r`, args).then(r => r.rows[0].r);

// A person with a profile, a name and an age (asks are 13+). real: signed in with Google; otherwise anonymous.
async function person(name = null, { real = true, born = 1995 } = {}) {
  const id = randomUUID();
  await admin('insert into auth.users (id, is_anonymous, email) values ($1, $2, $3)', [id, !real, real ? id.slice(0, 8) + '@example.com' : null]);
  const code = (await call(id, 'my_profile')).code;
  if (name) await admin('update public.profiles set name = $2 where id = $1', [id, name]);
  if (born) await call(id, 'set_birth', [born, 6]);
  return { id, code, name };
}
const befriend = async (a, b) => { await call(a.id, 'add_friend', [b.code]); await call(b.id, 'add_friend', [a.code]); };
// A circle of a's with these people in it (each accepts the invite).
async function circle(owner, members, name = 'Roommates') {
  const cid = await call(owner.id, 'save_circle', [null, name, 2, '🏠']);
  await call(owner.id, 'circle_invite', [cid, members.map(m => m.code)]);
  for (const m of members) await call(m.id, 'circle_reply', [cid, true]);
  return cid;
}
// create_ask with named options.
const ask = (u, o) => call(u.id, 'create_ask', [o.kind, o.body ?? null, o.context ?? null, JSON.stringify(o.opts ?? []), o.circles ?? [],
  o.all ?? false, o.anonymous ?? false, o.hours ?? 24, o.askOf ?? null, o.imgs ?? [], o.link ?? false]);
const answer = (u, t, c = null, words = null) => call(u.id, 'answer_ask', [t, c, words]);
const feed = u => call(u.id, 'friends_feed');
// Moves someone's asks to yesterday, so a test can make more than today's 3.
const ageAsks = u => admin(`update public.friend_posts set created_at = created_at - interval '1 day' where author = $1 and created_at > now() - interval '12 hours'`, [u.id]);
// An answer to a past day's question, made on that day (late answers don't count for streaks).
const pastVote = (uid, d, c = 0) => admin(`insert into public.votes (day, user_id, choice, created_at) values ($1::date, $2, $3, $1::date + interval '20 hours')`, [d, uid, c]);
const stats = async u => (await one('select * from public.user_stats where user_id = $1', [u.id])) || {};
const xpOf = async (u, kind) => (await one('select coalesce(sum(xp), 0)::int as x from verd_private.xp_ledger where user_id = $1 and kind = $2', [u.id, kind])).x;
// The day's question has this many answers.
let answers = 2;

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL });
  await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`);
  await root.query(`create database ${DB}`);
  await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
  await admin(readFileSync(here('./supabase-stub.sql'), 'utf8'));
  const setup = readFileSync(here('../setup.sql'), 'utf8');
  await admin(setup);
  await admin(setup);   // running it twice must be safe
  today = (await one(`select verd_private.today()::text as d`)).d;
  answers = (await one('select array_length(q.answers, 1) as k from verd_private.question_for($1::date) q', [today])).k || 2;
});
after(async () => { await pool?.end(); });

// ---------- Privacy ----------

test('an ask reaches only its circle: nobody else gets it from any RPC, a direct read, the link page, the feed or a card', async () => {
  const maya = await person('Maya'), ben = await person('Ben'), cleo = await person('Cleo'), dan = await person('Dan');
  await befriend(maya, ben); await befriend(maya, cleo);         // dan is nobody's friend; cleo is a friend outside the circle
  const cid = await circle(maya, [ben]);
  const { token } = await ask(maya, { kind: 'approve', body: 'New haircut: yes or no?', circles: [cid] });
  assert.match(token, /^[a-z2-9]{12}$/);

  // Ben, in the circle, sees it.
  assert.equal((await call(ben.id, 'get_ask', [token])).body, 'New haircut: yes or no?');
  assert.equal((await feed(ben)).waiting.length, 1);

  // Cleo (a friend, not in the circle) and Dan (a stranger) get nothing, every way.
  for (const who of [cleo, dan]) {
    assert.equal(await call(who.id, 'get_ask', [token]), null, 'get_ask');
    assert.equal(await call(who.id, 'ask_photos', [token]), null, 'ask_photos');
    await denied(answer(who, token, 0), 'answering');
    await denied(call(who.id, 'react_ask', [token, null, '👍']), 'reacting');
    assert.equal((await feed(who)).waiting.length, 0, 'the feed');
    assert.equal((await as('authenticated', who.id, 'select token, body from public.friend_posts')).rows.length, 0, 'a direct read of asks');
    assert.equal((await as('authenticated', who.id, 'select body from public.friend_responses')).rows.length, 0, 'a direct read of replies');
    assert.equal(await call(who.id, 'link_ask', [token]), null, 'the link page, with the link off');
  }
  assert.equal(await call(dan.id, 'friend_card', [maya.code]), null, 'a stranger gets no card');
  // Nobody signed out gets anything, and nobody reads who wrote an ask, even when the row is theirs to see.
  await denied(as('anon', null, 'select body from public.friend_posts'), 'anon reads asks');
  await denied(as('anon', null, 'select body from public.friend_responses'), 'anon reads replies');
  assert.equal(await call(null, 'link_ask', [token], 'anon'), null, 'anon on the link page with the link off');
  assert.equal(await call(null, 'ask_photos', [token], 'anon'), null, 'anon photos with the link off');
  await denied(as('authenticated', ben.id, 'select author from public.friend_posts'), 'the author column');
  await denied(as('authenticated', ben.id, 'select user_id from public.friend_responses'), 'who replied');
  await denied(as('authenticated', ben.id, 'insert into public.friend_responses (post_id, user_id, choice) values (1, $1, 0)', [ben.id]), 'writing directly');
  // Ben's direct read gets the words only.
  assert.deepEqual((await as('authenticated', ben.id, 'select body from public.friend_posts')).rows, [{ body: 'New haircut: yes or no?' }]);

  // Measurement never carries an ask: the events table only knows an ask was made, and only moderators read totals.
  const logged = await one(`select payload from public.events where user_id = $1 and type = 'friend_ask_created'`, [maya.id]);
  assert.deepEqual(Object.keys(logged.payload).sort(), ['kind', 'post']);
  await denied(call(ben.id, 'admin_metrics', [7]), 'admin numbers for a non-moderator');
  await denied(as('authenticated', ben.id, 'select * from public.metric_events'), 'raw metrics');
  // A block cuts it off even inside the circle.
  await call(ben.id, 'block_user', [maya.code]);
  assert.equal(await call(ben.id, 'get_ask', [token]), null, 'after a block');
});

test('a circle invite has to be accepted before its asks arrive, and a no leaves no trace', async () => {
  const a = await person('Ana'), b = await person('Bo'), c = await person('Cy');
  await befriend(a, b); await befriend(a, c);
  const cid = await call(a.id, 'save_circle', [null, 'Gym', 4, '💪']);
  assert.equal(await call(a.id, 'circle_invite', [cid, [b.code, c.code, 'ZZZZZZ']]), 2, 'strangers and unknown codes are skipped');
  const { token } = await ask(a, { kind: 'rate', body: 'Pineapple on pizza is fine', circles: [cid] });
  assert.equal(await call(b.id, 'get_ask', [token]), null, 'invited, not in yet');
  const inv = await call(b.id, 'my_circles');
  assert.equal(inv.invites.length, 1);
  assert.equal(inv.invites[0].name, 'Gym');
  await call(b.id, 'circle_reply', [cid, true]);
  await call(c.id, 'circle_reply', [cid, false]);
  assert.ok(await call(b.id, 'get_ask', [token]), 'in after yes');
  assert.equal(await call(c.id, 'get_ask', [token]), null, 'no after no');
  const mine = (await call(a.id, 'my_circles')).mine;
  assert.equal(mine[0].name, 'Close friends', 'everyone gets a default circle, first');
  assert.equal(mine[0].default, true);
  const gym = mine.find(x => x.id === Number(cid));
  assert.deepEqual(gym.members.map(m => [m.name, m.status]), [['Bo', 'member']]);
  await refused(call(a.id, 'delete_circle', [mine[0].id]), /not a circle you can delete/, 'the default circle stays');
  await refused(call(b.id, 'circle_invite', [cid, [c.code]]), /not your circle/, 'only the owner invites');
  await call(b.id, 'leave_circle', [cid]);
  assert.equal(await call(b.id, 'get_ask', [token]), null, 'gone after leaving');
});

// ---------- The five kinds of ask ----------

test('Approve me?, Pick for me, Advice, Rate my take and their rules', async () => {
  const me = await person('Jo'), f1 = await person('Kai'), f2 = await person('Lu');
  await befriend(me, f1); await befriend(me, f2);
  // Approve me?: yes / no, and the tally shows only after you answer.
  const ap = await ask(me, { kind: 'approve', body: 'Wearing this to the wedding?', all: true });
  const before = await call(f1.id, 'get_ask', [ap.token]);
  assert.equal(before.tally, null, 'no tally before answering');
  assert.equal(before.replies, null, 'no replies before answering');
  await refused(answer(f1, ap.token, 2), /bad answer/, 'approve is 0 or 1');
  const after = await answer(f1, ap.token, 0, 'Love it');
  assert.deepEqual(after.tally, [1, 0]);
  await ageAsks(me);
  // Pick for me: 2 to 4 options, each with words or a photo.
  await refused(ask(me, { kind: 'pick', body: 'Which?', all: true, opts: [{ text: 'A' }] }), /2 to 4 options/, 'one option');
  await refused(ask(me, { kind: 'pick', body: 'Which?', all: true, opts: [1, 2, 3, 4, 5].map(n => ({ text: 'o' + n })) }), /2 to 4 options/, 'five');
  await refused(ask(me, { kind: 'pick', body: 'Which?', all: true, opts: [{ text: 'A' }, { text: '' }] }), /words or a photo/, 'an empty option');
  const pk = await ask(me, { kind: 'pick', body: 'Which jacket?', all: true, opts: [{ text: 'Green' }, { text: 'Black' }, { text: 'Tan' }] });
  await refused(answer(f1, pk.token, 3), /bad answer/, 'past the last option');
  assert.deepEqual((await answer(f1, pk.token, 2)).tally, [0, 0, 1]);
  // Advice: words, no choice.
  const ad = await ask(me, { kind: 'advice', body: 'How do I ask for a raise?', context: 'Two years in, good reviews.', all: true });
  await refused(answer(f1, ad.token, null, null), /write your advice/, 'advice needs words');
  const adv = await answer(f1, ad.token, null, 'Bring numbers and a date.');
  assert.equal(adv.my_answer.body, 'Bring numbers and a date.');
  await ageAsks(me);
  // Rate my take: agree / disagree / needs work, plus one line.
  const rt = await ask(me, { kind: 'rate', body: 'Cereal is a soup', all: true });
  assert.deepEqual((await answer(f2, rt.token, 2, 'Needs milk science')).tally, [0, 0, 1]);
  await refused(answer(f2, rt.token, 1, 'x'.repeat(141)), /blocked words/, 'one line is up to 140');
  await ageAsks(me);
  // Advice asked of one friend only.
  const direct = await ask(me, { kind: 'advice', body: 'Should I take the job?', askOf: f2.code });
  assert.equal(await call(f1.id, 'get_ask', [direct.token]), null, 'only the friend asked sees it');
  assert.equal((await call(f2.id, 'get_ask', [direct.token])).asked_you, true);
  await refused(ask(me, { kind: 'approve', body: 'x', askOf: f2.code }), /advice only/, 'direct asks are advice');
  // The author sees every reply with its name.
  const mine = await call(me.id, 'get_ask', [ap.token]);
  assert.deepEqual(mine.replies.map(r => [r.who.name, r.choice, r.body]), [['Kai', 0, 'Love it']]);
});

test('Guess my pick: ask before you answer, friends guess, and right guesses score once you answer', async () => {
  const me = await person('Guesser'), right = await person('Right'), wrong = await person('Wrong');
  await befriend(me, right); await befriend(me, wrong);
  const g = await ask(me, { kind: 'guess', all: true });
  const seen = await call(right.id, 'get_ask', [g.token]);
  assert.match(seen.body, /^Guess my pick: /);
  assert.equal(seen.options.length, answers, 'the options are today\'s answers');
  await answer(right, g.token, 1);
  await answer(wrong, g.token, 0);
  assert.equal(await xpOf(right, 'guess_right'), 0, 'nothing until the asker answers');
  await call(me.id, 'cast_vote', [today, 1, answers]);
  await refused(answer(wrong, g.token, 1), /guessing is closed/, 'no changing a guess after the reveal');
  const after = await call(right.id, 'get_ask', [g.token]);
  assert.equal(after.asker_pick, 1);
  assert.equal(await xpOf(right, 'guess_right'), XP.guess_right.xp);
  assert.equal(await xpOf(wrong, 'guess_right'), 0);
  await call(right.id, 'get_ask', [g.token]);   // settling again changes nothing
  assert.equal(await xpOf(right, 'guess_right'), XP.guess_right.xp);
  await refused(ask(me, { kind: 'guess', all: true }), /already answered today/, 'no guess ask after you answered');
});

test('three asks a day, 24 hours open by default and up to 3 days, then closed for everyone but the author', async () => {
  const me = await person('Busy'), f = await person('Pal');
  await befriend(me, f);
  const a1 = await ask(me, { kind: 'rate', body: 'One', all: true });
  await ask(me, { kind: 'rate', body: 'Two', all: true });
  await ask(me, { kind: 'rate', body: 'Three', all: true });
  await refused(ask(me, { kind: 'rate', body: 'Four', all: true }), /3 asks today/, 'the fourth');
  assert.equal((await feed(me)).asks_left, 0);
  const made = await one('select created_at, expires_at from public.friend_posts where token = $1', [a1.token]);
  assert.equal((made.expires_at - made.created_at) / 3600e3, 24, '24 hours by default');
  await refused(ask(await person('Other'), { kind: 'rate', body: 'x', all: true, hours: 73 }), /pick who to ask|1 to 72 hours/, 'more than 3 days');
  const ext = await call(me.id, 'extend_ask', [a1.token, 500]);
  assert.equal(ext.expires, ext.max_expires, 'extending stops at 3 days from when it was made');
  // Past its time: the friend can't see or answer it; the author still can.
  await admin(`update public.friend_posts set created_at = now() - interval '25 hours', expires_at = now() - interval '1 minute' where token = $1`, [a1.token]);
  assert.equal(await call(f.id, 'get_ask', [a1.token]), null);
  await denied(answer(f, a1.token, 0), 'answering after it closed');
  assert.equal((await call(me.id, 'get_ask', [a1.token])).open, false, 'the author still sees it, closed');
  // The job tidies old ones away.
  await admin(`update public.friend_posts set expires_at = now() - interval '31 days', created_at = now() - interval '32 days' where token = $1`, [a1.token]);
  await one('select verd_private.expire_asks()');
  assert.equal((await one('select count(*)::int as k from public.friend_posts where token = $1', [a1.token])).k, 0);
});

test('names: friends of friends stay unnamed, anonymous asks name nobody, and anonymous replies have to stay kind', async () => {
  const me = await person('Host'), a = await person('Amy'), b = await person('Bea');
  await befriend(me, a); await befriend(me, b);   // a and b are not friends with each other
  const cid = await circle(me, [a, b]);
  const open = await ask(me, { kind: 'approve', body: 'Named', circles: [cid] });
  await answer(a, open.token, 0, 'Yes');
  const seenByB = await answer(b, open.token, 1);
  assert.equal(seenByB.replies.find(r => !r.mine).who, null, 'b is not a\'s friend, so a stays unnamed to b');
  await befriend(a, b);
  assert.equal((await call(b.id, 'get_ask', [open.token])).replies.find(r => !r.mine).who.name, 'Amy', 'named once they are friends');
  // Anonymous: only in circles of 20 or fewer, never to all friends.
  await refused(ask(me, { kind: 'rate', body: 'x', all: true, anonymous: true }), /circles of 20 or fewer/, 'anonymous to all friends');
  const anon = await ask(me, { kind: 'rate', body: 'My new song is good', circles: [cid], anonymous: true });
  await refused(answer(a, anon.token, 1, 'you are so stupid'), /stay kind/, 'a mean anonymous reply');
  await answer(a, anon.token, 1, 'Chorus needs work');
  await answer(b, anon.token, 0);
  const forB = await call(b.id, 'get_ask', [anon.token]);
  assert.ok(forB.replies.filter(r => !r.mine).every(r => r.who === null), 'nobody named in an anonymous ask');
  assert.ok((await call(me.id, 'get_ask', [anon.token])).replies.every(r => r.who === null || r.mine), 'not even to the author');
  // 21 people in a circle is too many for anonymous.
  const big = [];
  for (let i = 0; i < 21; i++) { const p = await person('P' + i); await befriend(me, p); big.push(p); }
  const bigCircle = await circle(me, big, 'Everyone');
  await refused(ask(me, { kind: 'rate', body: 'x', circles: [bigCircle], anonymous: true }), /circles of 20 or fewer/, '21 people');
});

test('Most helpful goes once, to one reply, and becomes its writer\'s Advisor stat and XP', async () => {
  const me = await person('Asker'), helper = await person('Helper'), other = await person('Other');
  await befriend(me, helper); await befriend(me, other);
  const { token } = await ask(me, { kind: 'advice', body: 'Best way to learn guitar?', all: true });
  await answer(helper, token, null, 'Ten minutes a day, every day.');
  await answer(other, token, null, 'Just vibe.');
  const view = await call(me.id, 'get_ask', [token]);
  const rid = view.replies.find(r => r.who.name === 'Helper').id;
  await refused(call(helper.id, 'mark_helpful', [token, rid]), /not your ask/, 'only the author picks');
  const marked = await call(me.id, 'mark_helpful', [token, rid]);
  assert.equal(marked.helpful, rid);
  assert.equal(marked.replies[0].id, rid, 'the most helpful reply goes first');
  await refused(call(me.id, 'mark_helpful', [token, view.replies.find(r => r.who.name === 'Other').id]), /already picked/, 'once per ask');
  assert.equal((await stats(helper)).advisor_score, 1);
  assert.equal(await xpOf(helper, 'helpful_marked'), XP.helpful_marked.xp);
  assert.equal((await call(me.id, 'friend_card', [helper.code])).advisor, 1, 'shown on their card');
  const note = await one(`select text from public.notifications_outbox where user_id = $1 and kind = 'helpful'`, [helper.id]);
  assert.equal(note.text, 'Your advice was marked most helpful');
});

test('kind reactions only, reports collapse a reply at 3, and nudges are once a day per friend', async () => {
  const me = await person('Center'), r1 = await person('R1'), r2 = await person('R2'), r3 = await person('R3'), bad = await person('Bad');
  for (const p of [r1, r2, r3, bad]) await befriend(me, p);
  const { token } = await ask(me, { kind: 'rate', body: 'Mornings are best', all: true });
  const mine = await answer(bad, token, 1, 'Mornings are for losers lol');
  const rid = mine.replies.find(r => r.mine).id;
  for (const p of [r1, r2, r3]) await answer(p, token, 0);
  await refused(call(r1.id, 'react_ask', [token, rid, '👎']), /kind reactions only/, 'thumbs down');
  const reacted = await call(r1.id, 'react_ask', [token, null, '❤️']);
  assert.deepEqual(reacted.reactions, { '❤️': 1 });
  assert.deepEqual((await call(r1.id, 'react_ask', [token, null, '❤️'])).reactions, {}, 'tap again to take it back');
  await call(r1.id, 'report_reply', [rid, 'mean']);
  await call(r2.id, 'report_reply', [rid, 'mean']);
  assert.equal((await call(r3.id, 'get_ask', [token])).replies.find(r => r.id === rid).hidden, false, 'two is not enough');
  await call(r3.id, 'report_reply', [rid, 'mean']);
  const hiddenForR3 = (await call(r3.id, 'get_ask', [token])).replies.find(r => r.id === rid);
  assert.equal(hiddenForR3.hidden, true);
  assert.equal(hiddenForR3.body, null, 'its words are gone for everyone else');
  assert.equal((await call(bad.id, 'get_ask', [token])).replies.find(r => r.id === rid).body, 'Mornings are for losers lol', 'its writer still sees it');
  // Nudges.
  assert.equal(await call(me.id, 'nudge_friend', [r1.code]), 'sent');
  assert.equal(await call(me.id, 'nudge_friend', [r1.code]), 'already', 'once a day to one friend');
  assert.equal((await feed(r1)).nudges[0].name, 'Center');
  await refused(call(me.id, 'nudge_friend', [(await person('Stranger')).code]), /friends only/, 'strangers');
  await call(r2.id, 'mute_friend', [me.code, true]);
  await call(me.id, 'nudge_friend', [r2.code]);
  assert.equal((await feed(r2)).nudges.length, 0, 'a muted friend\'s nudge never shows');
  assert.equal((await one(`select status from public.notifications_outbox where user_id = $1 and kind = 'nudge'`, [r2.id])).status, 'dropped');
});

test('the link page: anyone with the link answers without an account, sees the verdict after, and is one answer', async () => {
  const me = await person('Linker'), friend = await person('Fr');
  await befriend(me, friend);
  const { token } = await ask(me, { kind: 'pick', body: 'Dinner?', all: true, link: true, opts: [{ text: 'Tacos' }, { text: 'Pho' }] });
  const page = await call(null, 'link_ask', [token], 'anon');
  assert.equal(page.asker, 'Linker');
  assert.equal(page.tally, null, 'no verdict before answering');
  assert.equal(page.author, undefined, 'nothing about the asker but a first name');
  await denied(as('anon', null, `select public.link_answer($1, 0::smallint)`, [token]), 'answering needs at least a quiet session');
  const guest = await person(null, { real: false, born: null });
  const done = await call(guest.id, 'link_answer', [token, 1, 'Pho every time', 'Sam']);
  assert.deepEqual(done.tally, [0, 1], 'the verdict right after');
  assert.equal(done.answered, true);
  await call(guest.id, 'link_answer', [token, 0, null, 'Sam']);
  assert.deepEqual((await call(guest.id, 'link_ask', [token])).tally, [0, 1], 'one answer per guest');
  assert.equal(await call(guest.id, 'get_ask', [token]), null, 'a guest gets the link page, not the ask itself');
  const forMe = await call(me.id, 'get_ask', [token]);
  assert.deepEqual(forMe.replies.map(r => [r.who.name, r.by_link]), [['Sam', true]], 'the author sees the name they gave');
  assert.equal(await one(`select count(*)::int as k from public.events where user_id = $1 and type = 'friend_answer'`, [guest.id]).then(r => r.k), 1);
  // A friend who opens the link answers as themselves.
  await call(friend.id, 'link_answer', [token, 0]);
  assert.equal((await call(friend.id, 'get_ask', [token])).my_answer.choice, 0);
  // Turning the link off closes the page.
  await call(me.id, 'ask_link', [token, false]);
  assert.equal(await call(null, 'link_ask', [token], 'anon'), null);
  await refused(call(guest.id, 'link_answer', [token, 0]), /closed/, 'after the link is off');
});

test('contacts: only hashes travel, only people who opted in can be found, and lookups are rationed', async () => {
  const me = await person('Finder'), them = await person('Findable'), shy = await person('Shy');
  const h = n => n.toString(16).padStart(64, '0');
  assert.equal(await call(them.id, 'set_contact_hashes', [[h(1), 'not-a-hash']]), 1, 'only real hashes are kept');
  const found = await call(me.id, 'match_contacts', [[h(1), h(2)]]);
  assert.deepEqual(found.map(p => [p.name, p.friend]), [['Findable', false]]);
  assert.equal(found[0].code, them.code);
  await call(shy.id, 'set_contact_hashes', [[]]);
  assert.deepEqual(await call(me.id, 'match_contacts', [[h(3)]]), [], 'nobody who did not opt in');
  await call(me.id, 'match_contacts', [[h(4)]]);
  await refused(call(me.id, 'match_contacts', [[h(5)]]), /enough searches/, 'three lookups an hour');
  await denied(as('authenticated', me.id, 'select * from public.contact_hashes'), 'reading hashes directly');
});

test('the friends recap: Twin and Opposite only with enough shared days, and nobody who keeps answers private', async () => {
  const me = await person('Me'), twin = await person('Twin'), opp = await person('Opp'), priv = await person('Priv');
  for (const p of [twin, opp, priv]) await befriend(me, p);
  for (let i = 1; i <= 4; i++) {
    const d = day(today, -i);
    await admin('insert into public.votes (day, user_id, choice) values ($1, $2, 0), ($1, $3, 0), ($1, $4, 1), ($1, $5, 0)', [d, me.id, twin.id, opp.id, priv.id]);
  }
  await call(priv.id, 'set_privacy', ['me', null]);
  const r = await call(me.id, 'friends_recap');
  assert.equal(r.twin.name, 'Twin');
  assert.equal(r.opposite.name, 'Opp');
  assert.ok(!r.week.some(x => x.name === 'Priv'), 'private answers stay private');
  const card = await call(me.id, 'friend_card', [twin.code]);
  assert.equal(card.agree, 4);
  assert.equal(card.shared, 4);
  assert.equal((await call(me.id, 'friend_card', [priv.code])).agree, null);
});

// ---------- The reward engine ----------

test('the database\'s XP table and caps are the ones rewards.js shows', async () => {
  const rules = (await admin('select kind, xp, grp, who from verd_private.reward_rules order by kind')).rows;
  assert.deepEqual(rules.map(r => [r.kind, r.xp, r.grp, r.who]),
    Object.entries(XP).sort(([a], [b]) => a < b ? -1 : 1).map(([k, r]) => [k, r.xp, r.group, r.who]));
  const caps = Object.fromEntries((await admin('select grp, cap from verd_private.reward_caps')).rows.map(r => [r.grp, r.cap]));
  assert.deepEqual(caps, DAILY_CAP);
  for (const L of [1, 2, 3, 5, 10, 25, 30]) {
    assert.equal((await one('select verd_private.level_start($1) as s', [L])).s, levelStart(L), 'level ' + L);
    assert.equal((await one('select verd_private.level_for($1) as l', [levelStart(L)])).l, levelFor(levelStart(L)).level, 'level for ' + L);
    assert.equal((await one('select verd_private.tier_for($1) as t', [L])).t, tierFor(L), 'tier ' + L);
  }
  assert.equal((await one('select verd_private.level_for(1000000000) as l')).l, MAX_LEVEL, 'the top level');
});

test('each event pays once, however often it is processed, and the daily cap holds', async () => {
  const u = await person('Voter'), author = await person('Author'), fan = await person('Fan');
  await call(u.id, 'cast_vote', [today, 0, answers]);
  assert.equal(await xpOf(u, 'vote'), 10);
  assert.equal(await xpOf(u, 'first_of_day'), 5);
  const e = await one(`select * from public.events where user_id = $1 and type = 'vote'`, [u.id]);
  await one(`select verd_private.apply_event(e) from public.events e where e.id = $1`, [e.id]);
  await one(`delete from verd_private.events_done where event_id = $1`, [e.id]);
  await one(`select verd_private.apply_event(e) from public.events e where e.id = $1`, [e.id]);
  await one('select verd_private.reward_catch_up(1000)');
  assert.equal(await xpOf(u, 'vote'), 10, 'processed three times, paid once');
  // Respect from the other side (4), an upvote from your own side (1), never from yourself.
  const up = (voter, opposing) => admin(`insert into public.events (user_id, type, payload) values ($1, 'argument_upvoted', $2)`,
    [voter, { argument_id: randomUUID(), author_id: author.id, debate_id: 1, opposing }]);
  await up(fan.id, true); await up(fan.id, false); await up(author.id, true);
  assert.equal(await xpOf(author, 'respect_received'), 4);
  assert.equal(await xpOf(author, 'upvote_received'), 1);
  assert.equal((await stats(author)).respect, 1);
  // The upvote cap: 40 a day.
  for (let i = 0; i < 12; i++) await up(fan.id, true);
  assert.equal((await one('select sum(l.xp)::int as x from verd_private.xp_ledger l join verd_private.reward_rules r using (kind) where l.user_id = $1 and r.grp = $2', [author.id, 'upvotes'])).x, DAILY_CAP.upvotes);
  // Events the app gives about you directly (Thread 2 sends Top 10 with you as the user).
  await admin(`insert into public.events (user_id, type, payload) values ($1, 'top10_entered', $2)`, [author.id, { kind: 'queue', item_id: 9, author_id: author.id }]);
  assert.equal(await xpOf(author, 'top10_entered'), 30);
  assert.equal((await stats(author)).top10, 1);
  // An event that arrived while the trigger was off is picked up by the catch-up.
  await admin('alter table public.events disable trigger events_apply');
  await admin(`insert into public.events (user_id, type, payload) values ($1, 'mind_changed', $2)`, [fan.id, { argument_id: randomUUID(), author_id: author.id, debate_id: 1, from_side: 0, to_side: 1 }]);
  await admin('alter table public.events enable trigger events_apply');
  assert.equal(await xpOf(author, 'mind_changed'), 0);
  await one('select verd_private.reward_catch_up(1000)');
  assert.equal(await xpOf(author, 'mind_changed'), 10);
  assert.equal((await stats(author)).minds_changed, 1);
  const me = await call(author.id, 'my_stats');
  assert.equal(me.xp, DAILY_CAP.upvotes + 30 + 10, 'upvotes capped at 40, Top 10, a changed mind');
  assert.equal(me.level, 2);
});

test('Predict the split: set before the reveal or just after voting, scored against the final split when the day closes', async () => {
  const u = await person('Oracle');
  await refused(call(u.id, 'set_prediction', [day(today, -1), 50, 0]), /closed/, 'only today');
  await call(u.id, 'set_prediction', [today, 40, 0]);
  await call(u.id, 'set_prediction', [today, 90, 0]);
  assert.equal((await one('select guess from public.predictions where user_id = $1', [u.id])).guess, 40, 'a prediction can\'t be changed');
  // Yesterday, scored: 10 people, 4 picked what u picked, so 40% and u guessed 41: a Mind reader.
  const y = day(today, -200);   // a closed day no other test uses
  const others = [];
  for (let i = 0; i < 9; i++) others.push(await person());
  await admin('insert into public.votes (day, user_id, choice) values ($1, $2, 0)', [y, u.id]);
  for (let i = 0; i < 9; i++) await admin('insert into public.votes (day, user_id, choice) values ($1, $2, $3)', [y, others[i].id, i < 3 ? 0 : 1]);
  await admin('insert into public.predictions (user_id, day, guess, choice) values ($1, $2, 41, 0)', [u.id, y]);
  await one('select verd_private.score_predictions(100)');
  await one('select verd_private.score_predictions(100)');
  assert.equal((await one('select off from public.predictions where user_id = $1 and day = $2', [u.id, y])).off, 1);
  assert.equal(await xpOf(u, 'predict_mind'), 25, 'within 3 points, once');
  const s = await call(u.id, 'my_stats');
  assert.equal(s.oracle3, 1);
  assert.equal(s.prediction.off, 1);
});

test('streaks: a freeze every 7 days, at most 2, used by itself on a missed day; weekend mode skips Saturdays and Sundays', async () => {
  const u = await person('Streaker');
  // 14 days answered, ending the day before yesterday. Yesterday was missed, so a freeze covered it by itself.
  for (let i = 15; i >= 2; i--) await pastVote(u.id, day(today, -i));
  await one('select verd_private.refresh_stats($1)', [u.id]);
  let s = await stats(u);
  assert.equal(s.streak, 14, 'still going: a freeze covers yesterday');
  assert.equal(s.freezes, 2, 'two held (one per 7 days, at most 2)');
  await admin('insert into public.votes (day, user_id, choice) values ($1, $2, 0)', [today, u.id]);
  await one('select verd_private.refresh_stats($1)', [u.id]);
  s = await stats(u);
  assert.equal(s.streak, 15);
  assert.equal(s.freezes, 1, 'answering today used the freeze for yesterday');
  assert.equal(s.longest_streak, 15);
  // Weekend mode: weekdays only, and a skipped weekend costs nothing.
  const w = await person('Weekdays');
  let n = 0;
  for (let i = 20; i >= 1; i--) {
    const d = day(today, -i), dow = new Date(d + 'T12:00:00Z').getUTCDay();
    if (dow === 0 || dow === 6) continue;
    await pastVote(w.id, d);
    n++;
  }
  await one('select verd_private.refresh_stats($1)', [w.id]);
  const plain = await stats(w);
  await call(w.id, 'save_settings', [{ weekend: true }]);
  const weekend = await stats(w);
  assert.equal(weekend.streak, n, 'every weekday in a row counts');
  assert.ok(plain.streak < n, 'without weekend mode the weekends break it (freezes cover only so many)');
});

test('opinion type after 5 answers, the same rule as rewards.js', async () => {
  const u = await person('Typed');
  const shares = [];
  for (let i = 1; i <= 6; i++) {
    const d = day(today, -i - 40);
    const crowd = [];
    for (let k = 0; k < 9; k++) crowd.push((await person()).id);
    await admin('insert into public.votes (day, user_id, choice) values ($1, $2, 0)', [d, u.id]);
    // 2 of the other 9 agree each day: u is with 3 of 10, a contrarian.
    for (let k = 0; k < 9; k++) await admin('insert into public.votes (day, user_id, choice) values ($1, $2, $3)', [d, crowd[k], k < 2 ? 0 : 1]);
    shares.push(30);
  }
  await one('select verd_private.refresh_stats($1)', [u.id]);
  assert.equal((await stats(u)).opinion_type, opinionType(shares).id);
  assert.equal(opinionType(shares).id, 'contrarian');
  // It holds for 14 days.
  await admin('update public.user_stats set opinion_type = $2 where user_id = $1', [u.id, 'moderate']);
  await one('select verd_private.refresh_stats($1)', [u.id]);
  assert.equal((await stats(u)).opinion_type, 'moderate', 'not worked out again inside 14 days');
});

// ---------- Settings and notifications ----------

test('settings: pinned badges must be yours, and earned titles become choices once earned', async () => {
  const u = await person('Settler');
  await refused(call(u.id, 'save_settings', [{ pinned: ['streak_3'] }]), /pin up to 3 badges you have/, 'not earned yet');
  const saved = await call(u.id, 'save_settings', [{ look: { theme: 'aurora', accent: 'sky' }, calm: true, landing: 'friends' }]);
  assert.equal(saved.look.theme, 'aurora');
  assert.equal(saved.calm, true);
  assert.equal(saved.landing, 'friends');
  assert.equal((await one('select verd_private.title_ok($1, $2) as ok', [u.id, 'veteran'])).ok, false);
  assert.equal((await one('select verd_private.title_ok($1, $2) as ok', [u.id, 'night_owl'])).ok, true, 'anyone can be a night owl');
  await admin('insert into verd_private.xp_ledger (user_id, event_id, kind, xp, day) values ($1, gen_random_uuid(), $2, 1700, $3)', [u.id, 'vote', today]);
  await admin(`insert into public.user_badges (user_id, badge_id) values ($1, 'streak_3')`, [u.id]);
  await one('select verd_private.refresh_stats($1)', [u.id]);
  assert.ok((await call(u.id, 'my_settings')).titles.includes('veteran'), 'level 10 earns Veteran');
  assert.equal((await one('select verd_private.title_ok($1, $2) as ok', [u.id, 'veteran'])).ok, true);
  assert.deepEqual((await call(u.id, 'save_settings', [{ pinned: ['streak_3'] }])).pinned, ['streak_3']);
  await denied(as('anon', null, `select public.save_settings('{}'::jsonb)`), 'signed out');
});

test('pushes: off until turned on, one a day by default, grouped, never in quiet hours, and they stop after 3 ignored days', async () => {
  const u = await person('Pushy'), f = await person('Friendo');
  await befriend(u, f);
  await call(u.id, 'save_settings', [{ tz: 'UTC' }]);
  const at = h => `${today}T${String(h).padStart(2, '0')}:30:00Z`;
  await one(`select verd_private.notify($1, 'friends', 'ask', $2, 'Friendo wants your take', '/friends', 'k1')`, [u.id, f.id]);
  await one(`select verd_private.notify($1, 'friends', 'answer', $2, 'Friendo answered your ask', '/friends', 'k2')`, [u.id, f.id]);
  await one(`select verd_private.notify($1, 'friends', 'answer', $2, 'Friendo answered your ask', '/friends', 'k2')`, [u.id, f.id]);
  assert.equal((await one('select verd_private.push_due($1, $2) as p', [u.id, at(12)])).p, null, 'pushes are off until you turn them on');
  await call(u.id, 'save_settings', [{ notify: { push: true } }]);
  assert.equal((await one('select verd_private.push_due($1, $2) as p', [u.id, at(23)])).p, null, 'quiet hours (22 to 8)');
  const p = (await one('select verd_private.push_due($1, $2) as p', [u.id, at(12)])).p;
  assert.equal(p.n, 2, 'the same thing told twice is kept once, and both go as one push');
  assert.equal(p.title, '2 things on Verd');
  await one(`select verd_private.notify($1, 'friends', 'ask', $2, 'Another', '/friends', 'k3')`, [u.id, f.id]);
  assert.equal((await one('select verd_private.push_due($1, $2) as p', [u.id, at(15)])).p, null, 'the cap is one a day');
  // Ranks are off by default; a muted friend never reaches you.
  await one(`select verd_private.notify($1, 'ranks', 'rank', null, 'You moved up', '/me', 'k4')`, [u.id]);
  assert.equal((await one(`select status from public.notifications_outbox where user_id = $1 and key = 'k4'`, [u.id])).status, 'dropped');
  // Three days of pushes not opened: stop.
  const v = await person('Ignorer');
  await call(v.id, 'save_settings', [{ tz: 'UTC', notify: { push: true } }]);
  for (let i = 3; i >= 1; i--) {
    await one(`select verd_private.notify($1, 'daily', 'daily', null, 'Today''s question is up', '/', $2)`, [v.id, 'd' + i]);
    const when = `${day(today, -i)}T12:30:00Z`;
    await admin(`update public.notifications_outbox set created_at = $2 where user_id = $1 and key = $3`, [v.id, when, 'd' + i]);
    assert.ok((await one('select verd_private.push_due($1, $2) as p', [v.id, when])).p, 'day ' + i);
  }
  await one(`select verd_private.notify($1, 'daily', 'daily', null, 'Today''s question is up', '/', 'd0')`, [v.id]);
  assert.equal((await one('select verd_private.push_due($1, $2) as p', [v.id, at(12)])).p, null, 'three ignored days: no fourth');
  await call(v.id, 'my_notifications');   // opening Verd counts as coming back
  assert.ok((await one('select verd_private.push_due($1, $2) as p', [v.id, at(12)])).p, 'back after opening');
});

// ---------- Measurement ----------

test('metrics: only known names and short known details are kept, from anyone, a few hundred an hour', async () => {
  const sid = 'sess_' + randomUUID().slice(0, 8);
  const n = await call(null, 'log_metrics', [sid, JSON.stringify([
    { n: 'view_question', p: { ms: 120 } },
    { n: 'vote', p: { ms: 3400, first: true, text: 'my secret answer' } },
    { n: 'something_else' }
  ])], 'anon');
  assert.equal(n, 2, 'an unknown name is skipped');
  const rows = (await admin('select name, props from public.metric_events where sid = $1 order by id', [sid])).rows;
  assert.deepEqual(rows.map(r => [r.name, r.props]), [['view_question', { ms: 120 }], ['vote', { ms: 3400, first: true }]], 'only whitelisted keys');
  await refused(call(null, 'log_metrics', ['x', '[]'], 'anon'), /bad id/, 'a bad session id');
  const mod = await person('Mod');
  await admin('insert into public.moderators (user_id) values ($1)', [mod.id]);
  const m = await call(mod.id, 'admin_metrics', [14]);
  assert.ok(m.now.sessions >= 1);
  assert.equal(m.now.vote_rate, 100);
  assert.equal(m.now.time_to_first_vote_ms, 3400);
});

test('jobs run safely any number of times', async () => {
  const a = await one('select verd_private.run_jobs() as r');
  const b = await one('select verd_private.run_jobs() as r');
  assert.equal(typeof a.r, 'object');
  assert.deepEqual(Object.keys(a.r).sort(), Object.keys(b.r).sort());
  assert.ok((await one("select count(*)::int as k from verd_private.job_log where jsonb_typeof(result) = 'object' and result ? 'error'")).k === 0, 'no job failed');
});
