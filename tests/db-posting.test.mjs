// Batch 4, posting and comments (20261207000100_posting_and_comments.sql): polls with 2 to 4 answers, advice posts
// for friends, a 5-minute edit, replies one level deep and flames on comments. Same rules as db-flames.test.mjs:
// a real local Postgres with setup.sql loaded twice, every request run the way PostgREST runs it.
//
//   cd tests && npm install && node --test db-posting.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_test_posting';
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
  // Posting open, posts live at once, no gaps between writes (each test writes quickly).
  const mod = await person('Mod');
  await admin('insert into public.moderators (user_id) values ($1) on conflict do nothing', [mod.id]);
  await admin(`update public.app_config set value = 0 where key in ('posting_paused', 'post_gap_seconds', 'comment_gap_seconds', 'public_wait_start', 'public_wait_min')`);
  await admin(`update public.app_config set value = 1 where key = 'auto_approve'`);
});
after(async () => { await pool?.end(); });

const find = async (u, pid) => (await call(u.id, 'get_posts', ['US', null, null])).posts.find(p => String(p.id) === String(pid));
const v2 = (u, body, scope, opts = null, kind = 'post') => call(u.id, 'create_post_v2', [body, scope, 'US', null, null, opts, kind, null]);

test('a poll has 2 to 4 answers, each answer is counted, and the split shows once you answer', async () => {
  const a = await person('Ava'), b = await person('Ben'), c = await person('Cy');
  await refused(v2(a, 'Best pizza topping?', 'friends', ['Cheese']), /2 to 4 answers/, 'one answer');
  await refused(v2(a, 'Best pizza topping?', 'friends', ['A', 'B', 'C', 'D', 'E']), /2 to 4 answers/, 'five answers');
  await refused(v2(a, 'Best pizza topping?', 'friends', ['Ham', 'ham', 'Corn']), /different answers/, 'the same answer twice');
  const { id } = await v2(a, 'Best pizza topping?', 'world', ['Cheese', 'Ham', 'Corn', 'Kale']);
  let seen = await find(b, id);
  assert.deepEqual([seen.a, seen.b, seen.c, seen.d, seen.kind], ['Cheese', 'Ham', 'Corn', 'Kale', 'post']);
  assert.equal(seen.counts, null, 'no split before you answer');
  await refused(call(a.id, 'vote_post', [id, 2, 'US', null, null]), /own post/, 'not on your own post');
  await refused(call(b.id, 'vote_post', [id, 4, 'US', null, null]), /bad answer/, 'no fifth answer');
  assert.deepEqual((await call(b.id, 'vote_post', [id, 2, 'US', null, null])).counts, [0, 0, 1, 0]);
  assert.deepEqual((await call(b.id, 'vote_post', [id, 0, 'US', null, null])).counts, [0, 0, 1, 0], 'one answer per person');
  await call(c.id, 'vote_post', [id, 0, 'US', null, null]);
  seen = await find(b, id);
  assert.deepEqual(seen.counts, [1, 0, 1, 0]); assert.equal(seen.total, 2); assert.equal(seen.my_vote, 2);
  assert.deepEqual((await find(a, id)).counts, [1, 0, 1, 0], 'the owner sees the split');
  // A two-answer post still works with judge_post, and vote_post refuses an answer it does not have.
  const two = await v2(a, 'Tea or coffee?', 'world', ['Tea', 'Coffee']);
  await refused(call(b.id, 'vote_post', [two.id, 2, 'US', null, null]), /bad answer/, 'no third answer');
  assert.equal((await call(b.id, 'judge_post', [two.id, false, 'US', null, null])).no, 1);
  // A plain Yes or No post, as before.
  const yn = await v2(a, 'Is cereal a soup?', 'friends');
  assert.equal((await find(a, yn.id)).c, null);
});

test('an advice post goes to friends only, has no answers, and friends comment without answering first', async () => {
  const a = await person('Ava'), b = await person('Ben'), c = await person('Cy');
  await befriend(a, b);
  await refused(v2(a, 'Should I take the job?', 'world', null, 'advice'), /friends/, 'advice to the world');
  await refused(v2(a, 'Should I take the job?', 'friends', ['Yes', 'No'], 'advice'), /no answers/, 'advice with answers');
  await refused(v2(a, 'Should I take the job?', 'friends', null, 'rant'), /bad kind/, 'unknown kind');
  const { id } = await v2(a, 'Should I take the job?', 'friends', null, 'advice');
  assert.equal((await find(b, id)).kind, 'advice');
  assert.equal(await find(c, id), undefined, 'a stranger does not see it');
  await refused(call(b.id, 'vote_post', [id, 0, 'US', null, null]), /bad answer/, 'nothing to answer');
  const r = await call(b.id, 'create_comment', [id, 'Take it, you deserve it', 'US', null, null, null]);
  assert.equal(r.status, 'approved');
  // A normal post still wants an answer before a comment.
  const n = await v2(a, 'Is a hot dog a sandwich?', 'friends');
  await refused(call(b.id, 'create_comment', [n.id, 'No way', 'US', null, null, null]), /judge it first/, 'comment before answering');
});

test('you can edit your own post for 5 minutes, and it says edited', async () => {
  const a = await person('Ava'), b = await person('Ben');
  const { id } = await v2(a, 'Is cereal a sopu?', 'world');
  await refused(call(b.id, 'edit_post', [id, 'Is cereal a soup?']), /no such post/, 'someone else edits it');
  await refused(call(a.id, 'edit_post', [id, 'no']), /4 to 200/, 'too short');
  assert.equal((await call(a.id, 'edit_post', [id, 'Is cereal a soup?'])).body, 'Is cereal a soup?');
  const seen = await find(b, id);
  assert.equal(seen.body, 'Is cereal a soup?'); assert.equal(seen.edited, true);
  await admin(`update public.posts set created_at = now() - interval '6 minutes' where id = $1`, [id]);
  await refused(call(a.id, 'edit_post', [id, 'Is milk a soup?']), /5 minutes/, 'too late');
  await denied(as('anon', null, `select public.edit_post(${id}, 'Is it a soup?')`), 'signed out');
});

test('replies stay one level deep, and comments take flames', async () => {
  const a = await person('Ava'), b = await person('Ben'), c = await person('Cy');
  const { id } = await v2(a, 'Is a taco a sandwich?', 'world');
  await call(b.id, 'judge_post', [id, true, 'US', null, null]);
  await call(c.id, 'judge_post', [id, false, 'US', null, null]);
  const top = await call(b.id, 'create_comment', [id, 'Obviously yes', 'US', null, null, null]);
  assert.equal(top.parent, null);
  const reply = await call(c.id, 'create_comment', [id, 'Obviously not', 'US', null, null, top.id]);
  assert.equal(reply.parent, top.id);
  const deeper = await call(a.id, 'create_comment', [id, 'You two again', 'US', null, null, reply.id]);
  assert.equal(deeper.parent, top.id, 'a reply to a reply hangs under the first comment');
  const other = await v2(a, 'Is soup a drink?', 'world');
  await refused(call(a.id, 'create_comment', [other.id, 'Wrong post', 'US', null, null, top.id]), /no such comment/, 'reply across posts');
  assert.deepEqual(await call(a.id, 'like_comment', [top.id, true, 'US', null, null]), { likes: 1, liked: true });
  assert.deepEqual(await call(c.id, 'like_comment', [top.id, true, 'US', null, null]), { likes: 2, liked: true });
  assert.deepEqual(await call(c.id, 'like_comment', [top.id, false, 'US', null, null]), { likes: 1, liked: false });
  const seen = (await find(b, id)).comments;
  assert.deepEqual(seen.map(x => [x.body, x.parent]), [['Obviously yes', null], ['Obviously not', top.id], ['You two again', top.id]]);
  assert.equal(seen[0].likes, 1); assert.equal(seen[0].liked, false);
  assert.equal((await find(a, id)).comments[0].liked, true);
  const fp = await v2(a, 'Friends only question?', 'friends');
  const fc = await call(a.id, 'create_comment', [fp.id, 'My own note', 'US', null, null, null]);
  await refused(call(b.id, 'like_comment', [fc.id, true, 'US', null, null]), /no such comment/, 'a stranger flames a friends comment');
  await denied(as('anon', null, `select public.like_comment(${top.id}, true)`), 'signed out');
  await denied(as('authenticated', b.id, 'select * from public.comment_likes'), 'read the likes table');
});

// ---------- Batch 5: close friends, a profile link, your posts, the monthly recap ----------
test('close friends: picked from your friends, and only they see a close-friends post', async () => {
  const a = await person('Ava'), b = await person('Ben'), c = await person('Cy'), d = await person('Dee');
  await befriend(a, b); await befriend(a, c);
  await refused(call(a.id, 'set_close_friend', [d.code, true]), /only friends/, 'a stranger');
  assert.deepEqual(await call(a.id, 'set_close_friend', [b.code, true]), [b.code]);
  assert.deepEqual(await call(a.id, 'my_close_friends'), [b.code]);
  const { id } = await v2(a, 'Can I tell you something?', 'close');
  assert.equal((await one('select scope from public.posts where id = $1', [id])).scope, 'close');
  assert.ok(await find(b, id), 'a close friend sees it');
  assert.equal(await find(c, id), undefined, 'another friend does not');
  assert.equal(await find(d, id), undefined, 'a stranger does not');
  assert.equal((await find(b, id)).code, a.code, 'and sees who posted it');
  const adv = await v2(a, 'Should I move cities?', 'close', null, 'advice');
  assert.ok(await find(b, adv.id), 'advice can go to close friends');
  // Taken off the list, or no longer friends: they stop seeing it.
  assert.deepEqual(await call(a.id, 'set_close_friend', [b.code, false]), []);
  assert.equal(await find(b, id), undefined);
  await call(a.id, 'set_close_friend', [b.code, true]);
  await call(b.id, 'remove_friend', [a.code]);
  assert.equal(await find(b, id), undefined, 'not friends anymore');
  assert.deepEqual(await call(a.id, 'my_close_friends'), [], 'drops off the list');
  await denied(as('authenticated', a.id, 'select * from public.close_friends'), 'read the table');
  await denied(as('anon', null, 'select public.my_close_friends()'), 'signed out');
});

test('a profile link: an http(s) address, shown to you and to friends', async () => {
  const a = await person('Ava'), b = await person('Ben');
  await befriend(a, b);
  await refused(call(a.id, 'set_profile_link', ['not a link']), /look like a link/, 'spaces');
  await refused(call(a.id, 'set_profile_link', ['javascript:alert(1)']), /look like a link/, 'a script');
  assert.deepEqual(await call(a.id, 'set_profile_link', ['ava.example.com/music']), { link: 'https://ava.example.com/music' });
  assert.equal((await call(a.id, 'my_profile')).link, 'https://ava.example.com/music');
  assert.equal((await call(b.id, 'friend_card', [a.code])).link, 'https://ava.example.com/music');
  assert.deepEqual(await call(a.id, 'set_profile_link', ['']), { link: null });
});

test('my posts: only your own, newest first, with how they did', async () => {
  const a = await person('Ava'), b = await person('Ben');
  const one1 = await v2(a, 'First one here?', 'world');
  const two = await v2(a, 'Best pizza topping?', 'world', ['Cheese', 'Ham', 'Corn']);
  await call(b.id, 'vote_post', [two.id, 2, 'US', null, null]);
  await call(b.id, 'like_post', [two.id, true, 'US', null, null]);
  await call(b.id, 'create_comment', [two.id, 'Corn for sure', 'US', null, null, null]);
  await v2(b, 'Not yours?', 'world');
  const mine = await call(a.id, 'my_posts');
  assert.deepEqual(mine.map(p => p.id), [two.id, one1.id]);
  assert.deepEqual([mine[0].counts, mine[0].likes, mine[0].comments, mine[0].c], [[0, 0, 1, 0], 1, 1, 'Corn']);
});

test('the recap counts the last 30 days with each friend', async () => {
  const a = await person('Ava'), b = await person('Ben');
  await befriend(a, b);
  for (const u of [a, b]) await admin(`update public.profiles set vote_visibility = 'friends' where id = $1`, [u.id]);
  for (let k = 1; k <= 6; k++) {
    await admin(`insert into public.votes (day, user_id, choice) values (verd_private.today() - $2::int, $1, 0) on conflict do nothing`, [a.id, k]);
    await admin(`insert into public.votes (day, user_id, choice) values (verd_private.today() - $2::int, $1, $3) on conflict do nothing`, [b.id, k, k === 1 ? 1 : 0]);
  }
  const r = await call(a.id, 'friends_recap');
  assert.deepEqual(r.month.map(x => [x.code, x.agree, x.of]), [[b.code, 5, 6]]);
  assert.equal(r.month_answers, 6);
});

// ---------- Batch 6: grouped alerts ----------
test('alerts: flames and comments on one post are one line, naming the latest friend; replies and comment flames tell the commenter', async () => {
  const a = await person('Ava'), b = await person('Ben'), c = await person('Cy'), d = await person('Dee');
  await befriend(a, d);
  const items = async u => (await call(u.id, 'my_notifications')).items.filter(x => ['flame', 'comment', 'reply', 'comment_flame'].includes(x.kind));
  const { id } = await v2(a, 'Is a hot dog a sandwich?', 'world');
  await call(b.id, 'like_post', [id, true, 'US', null, null]);
  assert.deepEqual((await items(a)).map(x => [x.text, x.n]), [['Someone flamed your post', 1]], 'a stranger is Someone');
  await call(b.id, 'like_post', [id, false, 'US', null, null]);
  await call(b.id, 'like_post', [id, true, 'US', null, null]);
  await call(c.id, 'like_post', [id, true, 'US', null, null]);
  await call(d.id, 'like_post', [id, true, 'US', null, null]);
  assert.deepEqual((await items(a)).map(x => [x.text, x.n, x.link]), [['Dee and 2 others flamed your post', 3, '/me?post=' + id]], 'one line, a tap twice counts once');
  await call(a.id, 'like_post', [id, true, 'US', null, null]);
  assert.equal((await items(a)).length, 1, 'your own flame tells nobody');
  // Comments, and a reply to Ben's comment: Ava hears of both comments, Ben of the reply.
  await call(b.id, 'judge_post', [id, true, 'US', null, null]);
  await call(c.id, 'judge_post', [id, false, 'US', null, null]);
  const top = await call(b.id, 'create_comment', [id, 'Obviously yes', 'US', null, null, null]);
  await call(c.id, 'create_comment', [id, 'Obviously not', 'US', null, null, top.id]);
  assert.deepEqual((await items(a)).map(x => x.text).sort(), ['Dee and 2 others flamed your post', 'Someone and 1 other commented on your post']);
  assert.deepEqual((await items(b)).map(x => x.text), ['Someone replied to your comment']);
  await call(d.id, 'like_comment', [top.id, true, 'US', null, null]);
  assert.deepEqual((await items(b)).map(x => x.text).sort(), ['Someone flamed your comment', 'Someone replied to your comment']);
  // Read ones stay apart from new ones.
  await call(a.id, 'notifications_read');
  const e = await person('Eli');
  await call(e.id, 'like_post', [id, true, 'US', null, null]);
  const now = await items(a);
  assert.deepEqual(now.filter(x => !x.read).map(x => [x.text, x.n]), [['Someone flamed your post', 1]]);
});
