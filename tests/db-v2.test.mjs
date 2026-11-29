// The v2 database (supabase/migrations after the live baseline), attacked the way a browser would, on a real
// local Postgres with setup.sql loaded twice. Same rules as db.test.mjs: every request runs like PostgREST runs it,
// SET ROLE anon|authenticated plus the JWT claims, in one transaction.
//
//   cd tests && npm install && node db-v2.test.mjs
//   (needs Postgres 14+; set DATABASE_URL, default postgres://postgres:postgres@localhost:5432/postgres)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_test_v2';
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
async function user(real = false) {
  const id = randomUUID();
  await admin('insert into auth.users (id, is_anonymous, email) values ($1, $2, $3)', [id, !real, real ? id.slice(0, 8) + '@example.com' : null]);
  return id;
}
const denied = async (promise, why) => {
  await assert.rejects(promise, e => { assert.equal(e.code, '42501', `${why}: expected permission denied, got ${e.code} ${e.message}`); return true; }, why);
};
const refused = async (promise, pattern, why) => {
  await assert.rejects(promise, e => { assert.match(e.message, pattern, `${why}: got ${e.code} ${e.message}`); return true; }, why);
};
const call = (uid, fn, args = [], role = 'authenticated') =>
  as(role, uid, `select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) as r`, args).then(r => r.rows[0].r);
const vote = (uid, d, c, n = 2) => call(uid, 'cast_vote', [d, c, n]);
const migration = name => readFileSync(here('../supabase/migrations/' + name), 'utf8');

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
});
after(async () => { await pool?.end(); });

// ---------- Midnight Pacific ----------

test('the switch to Pacific time waits for a moment when both clocks show the same day', async () => {
  const at = async t => (await one('select verd_private.first_shared_moment($1) as t', [t])).t.toISOString();
  assert.equal(await at('2026-12-01T03:00:00Z'), '2026-12-01T08:00:00.000Z', 'at 7 PM Pacific it waits for midnight Pacific');
  assert.equal(await at('2026-12-01T12:00:00Z'), '2026-12-01T12:00:00.000Z', 'at 4 AM Pacific both say Dec 1: right away');
  assert.equal(await at('2026-12-01T08:00:00Z'), '2026-12-01T08:00:00.000Z', 'exactly midnight Pacific');
  assert.equal(await at('2027-06-01T03:00:00Z'), '2027-06-01T07:00:00.000Z', 'in summer midnight Pacific is 7 AM UTC');
  const { ok } = await one(`select verd_private.day_of(pacific_from) = (pacific_from at time zone 'utc')::date as ok from verd_private.clock`);
  assert.ok(ok, 'installing it did not move the day that was open');
});

test('running the file again keeps the moment it first chose', async () => {
  const before = (await one('select pacific_from from verd_private.clock')).pacific_from;
  await admin(migration('20261129000100_pacific_day.sql'));
  assert.equal((await one('select pacific_from from verd_private.clock')).pacific_from.getTime(), before.getTime());
});

test('across the switch no day goes back or is skipped, the open question lasts 32 hours, and the countdown is right', async () => {
  const saved = (await one('select pacific_from from verd_private.clock')).pacific_from;
  try {
    await admin(`update verd_private.clock set pacific_from = '2026-12-01T08:00:00Z'`);   // as if first run at 7 PM Pacific on Nov 30
    const { rows } = await admin(`select t, verd_private.day_of(t)::text as d, verd_private.next_day_at(t) as nx
                                    from generate_series('2026-11-29T00:00:00Z'::timestamptz, '2026-12-05T00:00:00Z', interval '1 minute') t
                                   order by t`);
    const starts = new Map();
    let prev = null;
    for (const r of rows) {
      if (prev && r.d !== prev) {
        assert.equal(r.d, day(prev, 1), `after ${prev} came ${r.d} at ${r.t.toISOString()}`);
        starts.set(r.d, r.t.getTime());
      }
      prev = r.d;
    }
    const hours = d => (starts.get(day(d, 1)) - starts.get(d)) / 3600e3;
    assert.equal(starts.get('2026-12-01'), Date.parse('2026-12-01T00:00:00Z'), 'Dec 1 opens at 4 PM Pacific on Nov 30, the old way');
    assert.equal(hours('2026-11-30'), 24);
    assert.equal(hours('2026-12-01'), 32, 'the question open across the switch stays open 32 hours');
    assert.equal(hours('2026-12-02'), 24);
    assert.equal(starts.get('2026-12-03'), Date.parse('2026-12-03T08:00:00Z'), 'then every day opens at midnight Pacific');
    for (const r of rows) {
      const next = starts.get(day(r.d, 1));
      if (next) assert.equal(r.nx.getTime(), next, `countdown at ${r.t.toISOString()}`);
    }
  } finally {
    await admin('update verd_private.clock set pacific_from = $1', [saved]);
  }
});

test('the streak counts an answer cast late on its Pacific day, and follows whichever clock is in use', async () => {
  const saved = (await one('select pacific_from from verd_private.clock')).pacific_from;
  try {
    const u = await user();
    const T = (await one(`select (now() at time zone 'America/Los_Angeles')::date::text as d`)).d;
    const pacific = (d, hm) => `${d} ${hm} America/Los_Angeles`;
    // T-2 answered at 11:30 PM Pacific on T-1, still inside the one-day grace when days follow Pacific time.
    await admin(`insert into public.votes (day, user_id, choice, created_at) values
                   ($1, $4, 0, $5::timestamptz), ($2, $4, 1, $6::timestamptz), ($3, $4, 0, now())`,
                [day(T, -2), day(T, -1), T, u, pacific(day(T, -1), '23:30'), pacific(day(T, -1), '12:00')]);
    await admin(`update verd_private.clock set pacific_from = '2026-11-01T08:00:00Z'`);
    assert.equal((await one('select verd_private.streak($1) as s', [u])).s, 3, 'Pacific days: all three count');
    await admin(`update verd_private.clock set pacific_from = 'infinity'`);
    assert.equal((await one('select verd_private.streak($1) as s', [u])).s, 2, 'UTC days: that answer came 2 days late');
  } finally {
    await admin('update verd_private.clock set pacific_from = $1', [saved]);
  }
});

// ---------- Questions ----------

const builtIn = () => JSON.parse(readFileSync(here('../index.html'), 'utf8').match(/<script[^>]*id="verd-data"[^>]*>([\s\S]*?)<\/script>/)[1]);
const realAccount = async () => user(true);

test('the database has the 40 questions the site asked, on the days it asked them, then the 14 approved ones', async () => {
  const data = builtIn();
  const { rows } = await admin(`select active_date::text as d, text, answers, topic from public.questions order by active_date`);
  assert.equal(rows.length, 54);
  data.questions.forEach(([text, answers, topic], i) => {
    assert.deepEqual(rows[i], { d: day(data.start, i), text, answers, topic }, 'built-in question ' + (i + 1));
  });
  assert.equal(rows[40].d, '2026-12-27');
  assert.equal(rows[40].text, 'Is water wet?');
  assert.equal(rows[53].d, '2027-01-09');
});

test('anyone can read today\'s question and earlier ones, but not the days still to come', async () => {
  const q = await call(null, 'get_question', [null], 'anon');
  const row = await one(`select text, answers from public.questions where active_date = $1`, [today]);
  assert.equal(q.day, today);
  assert.equal(q.today, today);
  assert.equal(q.text, row.text);
  assert.deepEqual(q.answers, row.answers);
  assert.equal(q.rerun_of, null);
  assert.equal(q.next_at, (await one(`select verd_private.ms(verd_private.next_day_at(now())) as t`)).t * 1, 'the countdown comes from the database clock');
  assert.ok(q.next_at > Date.now() && q.next_at <= Date.now() + 32 * 3600e3);
  assert.equal((await call(null, 'get_question', ['2026-11-18'], 'anon')).text, 'Cats or dogs?');
  await refused(call(null, 'get_question', [day(today, 1)], 'anon'), /not out yet/, 'tomorrow');
  assert.equal((await call(null, 'get_question', ['2026-01-01'], 'anon')).text, null, 'nothing before the first question');
});

test('a day nobody queued reruns an older question, the same one for everyone, and says so', async () => {
  const at = async d => one(`select text, rerun_of::text as r from verd_private.question_for($1)`, [d]);
  assert.deepEqual(await at('2027-01-10'), { text: 'Would you rather be able to fly or be invisible?', r: '2026-11-17' });
  assert.deepEqual(await at('2027-01-11'), { text: 'Cats or dogs?', r: '2026-11-18' });
  assert.deepEqual(await at('2027-01-10'), await at('2027-01-10'));
  assert.equal((await at('2027-01-09')).r, null, 'a queued day is not a rerun');
});

test('the archive shows past days, newest first, with final results only where enough people answered', async () => {
  const d1 = '2026-11-20', d2 = '2026-11-19';   // days no other test answers
  for (let i = 0; i < 12; i++) await admin('insert into public.votes (day, user_id, choice) values ($1, $2, $3)', [d1, await user(), i % 3 === 0 ? 1 : 0]);
  for (let i = 0; i < 3; i++) await admin('insert into public.votes (day, user_id, choice) values ($1, $2, 0)', [d2, await user()]);
  const list = await call(null, 'get_archive', ['2026-11-21', 3], 'anon');
  assert.deepEqual(list.map(x => x.day), [d1, d2, '2026-11-18'], 'newest first, from the day before');
  assert.equal((await call(null, 'get_archive', [null, 1], 'anon'))[0].day, day(today, -1), 'by default it starts yesterday: today stays out');
  assert.equal(list[0].world.n, 12);
  assert.deepEqual(list[0].world.counts, [8, 4]);
  assert.equal(list[1].world.n, 3);
  assert.equal(list[1].world.counts, null, 'under 10 answers: no split');
  assert.equal(list[0].text, (await one('select text from public.questions where active_date = $1', [d1])).text);
  assert.ok(!/user_id|choice/.test(JSON.stringify(list)), 'totals only');
  assert.equal((await call(null, 'get_archive', [null, 500], 'anon')).length, Math.min(30, (await one(`select count(*)::int as k from public.questions where active_date < $1`, [today])).k));
  assert.deepEqual((await call(null, 'get_archive', [d1, 1], 'anon')).map(x => x.day), [d2], 'pages back from a day');
});

test('a vote has to be one of the day\'s own answers', async () => {
  const u = await user();
  const k = (await one(`select array_length(answers, 1) as k from public.questions where active_date = $1`, [today])).k;
  await refused(vote(u, today, k, 4), /bad answer/, 'an answer past the end');
  const r = await vote(u, today, 0, k);
  assert.equal(r.mine, 0);
});

test('my_votes gives back only your own answers, and whether each came in on time', async () => {
  const a = await user(), b = await user();
  await vote(a, today, 1);
  await vote(b, today, 0);
  await admin(`insert into public.votes (day, user_id, choice, created_at) values ($1, $2, 0, now())`, [day(today, -5), a]);   // came in days late
  const mine = await call(a, 'my_votes');
  assert.deepEqual(mine.map(v => [v.d, v.c, v.on_time]), [[today, 1, true], [day(today, -5), 0, false]]);
  await denied(call(null, 'my_votes', [], 'anon'), 'anon my_votes');
});

test('only editors queue questions, only for days still to come, and the queue says how many days are ready', async () => {
  const anonEditor = await user();
  await admin('insert into public.editors (user_id) values ($1)', [anonEditor]);
  const stranger = await realAccount(), ed = await realAccount(), mod = await realAccount();
  await admin('insert into public.editors (user_id) values ($1)', [ed]);
  await admin('insert into public.moderators (user_id) values ($1)', [mod]);
  const later = day(today, 60);
  for (const who of [anonEditor, stranger]) {
    await refused(call(who, 'question_queue'), /editors only/, 'not an editor');
    await refused(call(who, 'queue_question', [later, 'Is this a test question?', ['Yes', 'No'], 'takes']), /editors only/, 'not an editor');
  }
  await denied(call(null, 'question_queue', [], 'anon'), 'anon queue');
  const q = await call(ed, 'queue_question', [later, '  Is   this a test question? ', [' Yes ', 'No'], 'Takes']);
  assert.deepEqual(q.queue.find(x => x.day === later), { day: later, text: 'Is this a test question?', answers: ['Yes', 'No'], topic: 'takes' });
  const ready = (await one(`select count(*)::int as k from public.questions where active_date > $1 and active_date <= '2027-01-09'`, [today])).k;
  assert.equal(q.days_ready, ready, 'days ready in a row from tomorrow');
  assert.equal(q.first_gap, day(today, ready + 1));
  const replaced = await call(mod, 'queue_question', [later, 'Is this the second test?', ['Yes', 'No', 'Maybe'], 'life']);
  assert.equal(replaced.queue.find(x => x.day === later).text, 'Is this the second test?', 'a moderator is an editor, and a queued day can change');
  await refused(call(ed, 'queue_question', [today, 'Is today changeable?', ['Yes', 'No'], 'takes']), /only days still to come/, 'today');
  await refused(call(ed, 'queue_question', [day(today, -3), 'Is the past changeable?', ['Yes', 'No'], 'takes']), /only days still to come/, 'past');
  await refused(call(ed, 'queue_question', [day(today, 400), 'Is next year fine?', ['Yes', 'No'], 'takes']), /a year ahead/, 'too far');
  await refused(call(ed, 'queue_question', [later, 'Two answers the same?', ['Yes', 'yes'], 'takes']), /bad question/, 'same answers');
  await refused(call(ed, 'queue_question', [later, 'One answer?', ['Yes'], 'takes']), /bad question/, 'one answer');
  await refused(call(ed, 'queue_question', [later, 'Are you a faggot?', ['Yes', 'No'], 'takes']), /blocked words/, 'slur');
  const gone = await call(ed, 'unqueue_question', [later]);
  assert.ok(!gone.queue.some(x => x.day === later));
  await refused(call(ed, 'unqueue_question', [today]), /only days still to come/, 'today stays');
  assert.equal((await one('select count(*)::int as k from public.questions where active_date = $1', [today])).k, 1);
});

// ---------- People ----------

// A player with a profile (and a username or name when given). real: signed in with Google.
async function person({ real = true, username = null, name = null } = {}) {
  const id = await user(real);
  const code = (await call(id, 'my_profile')).code;
  if (username) await call(id, 'set_username', [username]);
  if (name) await call(id, 'set_my_name', [name]);
  return { id, code };
}
const befriend = async (a, b) => { await call(a.id, 'add_friend', [b.code]); await call(b.id, 'add_friend', [a.code]); };
const requestsOf = async u => (await as('authenticated', u.id, 'select * from public.friend_requests()')).rows;
const matchesOf = async (u, codes) => (await as('authenticated', u.id, 'select * from public.friend_match($1)', [codes])).rows;

test('usernames: only for accounts signed in with Google, 3 to 20 of a-z 0-9 _, nothing reserved or rude, one owner each', async () => {
  const anonymous = await user(), a = await realAccount(), b = await realAccount();
  await denied(as('anon', null, "select public.set_username('someone_x')"), 'the anon role sets a username');
  await denied(as('anon', null, "select public.username_check('someone_x')"), 'the anon role checks a username');
  await refused(call(anonymous, 'set_username', ['anon_kid']), /sign in with Google first/, 'an anonymous account takes a username');
  await refused(call(anonymous, 'username_check', ['anon_kid']), /sign in with Google first/, 'an anonymous account checks one');
  assert.equal(await call(a, 'set_username', ['  @Sam_Lee ']), 'sam_lee', 'cleaned: no @, no spaces, lower case');
  for (const bad of ['ab', '1234', 'sam-lee', 'sam lee', 'x'.repeat(21), 'émile', '']) {
    await refused(call(b, 'set_username', [bad]), /bad username/, `"${bad}"`);
  }
  for (const no of ['admin', 'Verd', 'moderator', 'support']) await refused(call(b, 'set_username', [no]), /username not allowed/, no);
  for (const rude of ['n1gga', 'big_fag', 'horny_teen', 'call_5551234567']) {
    await refused(call(b, 'set_username', [rude]), /blocked words/, rude);
  }
  await refused(call(b, 'set_username', ['SAM_LEE']), /username taken/, 'taken, whatever the case');
  assert.equal(await call(a, 'set_username', ['sam_lee']), 'sam_lee', 'keeping your own is fine');
  assert.equal(await call(a, 'set_username', ['sam_l']), 'sam_l');
  assert.equal(await call(b, 'set_username', ['sam_lee']), 'sam_lee', 'an old username is free again');
  assert.equal((await call(b, 'my_profile')).username, 'sam_lee');
  // The check while someone picks one
  assert.deepEqual(await call(b, 'username_check', ['fresh_pick']), { name: 'fresh_pick', ok: true, why: null, suggestions: [] });
  assert.equal((await call(b, 'username_check', ['sam_lee'])).ok, true, 'your own is yours');
  const taken = await call(b, 'username_check', ['Sam_L']);
  assert.equal(taken.ok, false); assert.equal(taken.why, 'username taken');
  assert.ok(taken.suggestions.length >= 1 && taken.suggestions.length <= 3, 'a few free ones like it');
  for (const s of taken.suggestions) {
    assert.match(s, /^[a-z0-9_]{3,20}$/);
    assert.equal((await one('select count(*)::int as n from public.profiles where username = $1', [s])).n, 0, s + ' is free');
  }
  assert.equal((await call(b, 'username_check', ['admin'])).why, 'username not allowed');
  assert.deepEqual(await call(b, 'username_check', ['n1gga']), { name: 'n1gga', ok: false, why: 'blocked words', suggestions: [] },
                   'nothing suggested from a slur');
  const c = await realAccount();
  for (let i = 0; i < 120; i++) await call(c, 'username_check', ['pick_' + i]);
  await refused(call(c, 'username_check', ['pick_x']), /enough searches/, 'the 121st check in an hour');
});

test('pictures and privacy: one of the listed emoji, and answers seen by friends unless set to only me', async () => {
  const u = await user();
  assert.equal(await call(u, 'set_avatar', ['🦊']), '🦊');
  for (const bad of ['💩', '<b>', '🦊🦊', 'fox']) await refused(call(u, 'set_avatar', [bad]), /bad avatar/, bad);
  const p = await call(u, 'my_profile');
  assert.equal(p.avatar, '🦊');
  assert.equal(p.who_sees, 'friends', 'friends see your answers unless you say otherwise');
  assert.equal(p.in_suggestions, true);
  assert.equal(p.username, null); assert.equal(p.editor, false); assert.equal(p.streak, 0);
  assert.deepEqual(await call(u, 'set_privacy', ['me']), { who_sees: 'me', in_suggestions: true });
  assert.deepEqual((await as('authenticated', u, 'select public.set_privacy(in_suggestions => false) as r')).rows[0].r,
                   { who_sees: 'me', in_suggestions: false }, 'leaving one out keeps it');
  await refused(call(u, 'set_privacy', ['everyone']), /bad setting/, 'everyone is not a choice');
  assert.equal(await call(u, 'set_avatar', [null]), null);
  await denied(as('anon', null, "select public.set_avatar('🦊')"), 'the anon role sets a picture');
  await denied(as('anon', null, "select public.set_privacy('me')"), 'the anon role sets privacy');
});

test('finding someone by @username: the exact name only, a few searches an hour, never across a block', async () => {
  const a = await person({ username: 'river_k', name: 'River' }), b = await person({ real: false });
  const c = await person({ username: 'cedar_k' });
  const find = (u, n) => call(u.id, 'find_user', [n]);
  await denied(as('anon', null, "select public.find_user('river_k')"), 'the anon role searches');
  assert.deepEqual(await find(b, 'river_k'), { code: a.code, username: 'river_k', avatar: null, name: null, mutual_friends: 0,
                                               friends: false, you_asked: false, they_asked: false }, 'a stranger: no name');
  assert.equal((await find(b, '  @RIVER_K ')).code, a.code, 'typed with @, spaces or capitals');
  assert.equal(await find(b, 'river'), null, 'no partial matches');
  assert.equal(await find(b, 'river_%'), null, 'no patterns');
  assert.equal(await find(a, 'river_k'), null, 'never yourself');
  await call(a.id, 'add_friend', [b.code]);
  const asked = await find(b, 'river_k');
  assert.equal(asked.name, 'River', 'they added you, so you see their name');
  assert.equal(asked.they_asked, true);
  await befriend(a, c); await befriend(b, c); await call(b.id, 'add_friend', [a.code]);
  const fr = await find(b, 'river_k');
  assert.equal(fr.friends, true); assert.equal(fr.mutual_friends, 1, 'one friend in common');
  // A few an hour: 10 without signing in, 60 with Google
  const d = await person({ real: false }), e = await person();
  for (let i = 0; i < 10; i++) await find(d, 'nobody_' + i);
  await refused(find(d, 'river_k'), /enough searches/, 'the 11th search in an hour, not signed in');
  for (let i = 0; i < 60; i++) await find(e, 'nobody_' + i);
  await refused(find(e, 'river_k'), /enough searches/, 'the 61st search in an hour, with Google');
  await admin(`update verd_private.lookups set at = now() - interval '61 minutes' where user_id = $1`, [d.id]);
  assert.equal((await find(d, 'river_k')).code, a.code, 'an hour later it works again');
  // A block either way and they look like nobody has the name
  await call(a.id, 'block_user', [b.code]);
  assert.equal(await find(b, 'river_k'), null, 'blocked by them');
  await call(a.id, 'block_user', [c.code]);
  assert.equal(await find(a, 'cedar_k'), null, 'someone you blocked');
});

test('adding a friend: a request or a yes, at most 50, a few new requests an hour, and a no or a removal sticks', async () => {
  const a = await person({ name: 'Ash' }), b = await person({ name: 'Bo', username: 'bo_b' });
  const add = (u, code) => call(u.id, 'add_friend', [code]);
  assert.deepEqual(await add(a, b.code), { code: b.code, username: 'bo_b', avatar: null, name: null, status: 'requested' });
  assert.deepEqual((await requestsOf(b)).map(r => [r.code, r.name]), [[a.code, 'Ash']]);
  assert.deepEqual(await add(b, a.code), { code: a.code, username: null, avatar: null, name: 'Ash', status: 'friends' });
  assert.equal((await add(a, b.code)).status, 'friends', 'adding again changes nothing');
  assert.equal((await matchesOf(a, [b.code]))[0].username, 'bo_b', 'friends see each other\'s username');
  await refused(add(a, a.code), /no such person/, 'yourself');
  await refused(add(a, 'ZZZZZZ'), /no such person/, 'a code nobody has');
  await refused(add(a, 'junk'), /no such person/, 'not a code');
  await denied(as('anon', null, "select public.add_friend('AAAAAA')"), 'the anon role adds a friend');
  // Saying no
  const c = await person(), d = await person();
  await add(c, d.code);
  assert.equal(await call(d.id, 'decline_friend', [c.code]), 'declined');
  assert.deepEqual(await requestsOf(d), [], 'a no hides the request');
  await call(c.id, 'set_friends', [[d.code]]);   // c's app saves its list again
  assert.deepEqual(await requestsOf(d), [], 'and it stays hidden');
  assert.equal((await add(d, c.code)).status, 'friends', 'until d adds c after all');
  // Removing a friend
  assert.equal(await call(a.id, 'remove_friend', [b.code]), 'removed');
  assert.deepEqual(await matchesOf(a, [b.code]), []);
  assert.deepEqual(await matchesOf(b, [a.code]), [], 'over for both');
  assert.equal((await add(b, a.code)).status, 'requested', 'b can ask again');
  assert.deepEqual(await requestsOf(a), [], 'but a removed b, so a does not see it');
  assert.equal((await add(a, b.code)).status, 'friends', 'until a adds b back');
  // 20 new requests an hour; saying yes is never limited
  const e = await person(), strangers = [];
  for (let i = 0; i < 21; i++) strangers.push(await person({ real: false }));
  for (let i = 0; i < 20; i++) await add(e, strangers[i].code);
  await refused(add(e, strangers[20].code), /enough friend requests/, 'the 21st new request in an hour');
  const fan = await person(); await add(fan, e.code);
  assert.equal((await add(e, fan.code)).status, 'friends', 'a yes after the limit');
  await admin(`update public.friend_adds set added_at = now() - interval '61 minutes' where user_id = $1`, [e.id]);
  assert.equal((await add(e, strangers[20].code)).status, 'requested', 'an hour later');
  // Blocked from posting by a moderator: no new requests, yeses still work
  const f = await person(), g = await person(), h = await person();
  await admin('insert into public.bans (user_id, reason) values ($1, $2)', [f.id, 'test']);
  await refused(add(f, g.code), /paused/, 'a banned account asks a stranger');
  assert.equal(await call(f.id, 'set_friends', [[g.code]]), 0, 'or saves a stranger in its list');
  await add(h, f.code);
  assert.equal((await add(f, h.code)).status, 'friends', 'a banned account can still say yes');
  // A full list
  const k = await person();
  await admin(`insert into public.friend_adds (user_id, code)
               select $1, 'FULL' || chr(65 + i / 24) || chr(65 + i % 24) from generate_series(0, 49) i`, [k.id]);
  await refused(add(k, a.code), /friend list is full/, 'the 51st');
});

test('blocking: the friendship and requests end, both people vanish for each other everywhere, and the list keeps only what you saw', async () => {
  const a = await person({ name: 'Ari', username: 'ari_x' }), b = await person({ name: 'Bex', username: 'bex_x' });
  const c = await person({ name: 'Cy', username: 'cy_x' }), d = await person({ name: 'Dee', username: 'dee_x' });
  await befriend(a, b);
  await call(c.id, 'add_friend', [a.code]);   // c asked a, so a saw c's name
  const tok = await call(a.id, 'my_invite');
  const post = (u, scope, body) =>
    one(`insert into public.posts (user_id, body, scope, status, country) values ($1, $2, $3, 'approved', 'US') returning id`, [u.id, body, scope])
      .then(r => Number(r.id));
  const feed = async u => (await call(u.id, 'get_posts', ['US'])).posts;
  const ids = async u => (await feed(u)).map(p => Number(p.id));
  const commentsOn = async (u, pid) => (await feed(u)).find(p => Number(p.id) === pid).comments.length;
  const bWorld = await post(b, 'world', 'Is a hot dog a sandwich?'), bFriends = await post(b, 'friends', 'Pizza tonight?');
  const dWorld = await post(d, 'world', 'Is cereal a soup?');
  await admin(`insert into public.comments (post_id, user_id, body, status) values ($1, $2, 'obviously not', 'approved')`, [dWorld, b.id]);
  assert.ok((await ids(a)).includes(bWorld) && (await ids(a)).includes(bFriends), 'before: a sees both of b\'s posts');
  assert.equal(await commentsOn(a, dWorld), 1, 'and b\'s comment');

  assert.equal(await call(a.id, 'block_user', [b.code]), 'blocked');
  assert.deepEqual(await matchesOf(a, [b.code]), []);
  assert.deepEqual(await matchesOf(b, [a.code]), [], 'the friendship is over both ways');
  assert.equal((await one(`select count(*)::int as n from public.friend_adds
                            where (user_id = $1 and code = $2) or (user_id = $3 and code = $4)`, [a.id, b.code, b.id, a.code])).n, 0);
  await refused(call(b.id, 'add_friend', [a.code]), /no such person/, 'b adds a');
  await refused(call(a.id, 'add_friend', [b.code]), /no such person/, 'a adds b');
  assert.equal(await call(b.id, 'set_friends', [[a.code]]), 0, 'the current app saving a in b\'s list');
  assert.deepEqual((await requestsOf(a)).map(r => r.code), [c.code], 'only c\'s request is left');
  assert.equal(await call(b.id, 'find_user', ['ari_x']), null);
  assert.equal(await call(a.id, 'find_user', ['bex_x']), null);
  await refused(call(b.id, 'accept_invite', [tok]), /invite expired/, 'b opens a\'s invite link');
  const after = await ids(a);
  assert.ok(!after.includes(bWorld) && !after.includes(bFriends), 'a no longer sees b\'s posts');
  assert.equal(await commentsOn(a, dWorld), 0, 'or b\'s comments under other posts');
  assert.equal(await commentsOn(d, dWorld), 1, 'everyone else still does');
  const aWorld = await post(a, 'world', 'Cats or dogs?');
  assert.ok(!(await ids(b)).includes(aWorld), 'b does not see a\'s posts either');
  assert.ok((await ids(d)).includes(aWorld));
  await refused(call(b.id, 'judge_post', [aWorld, true]), /no such post/, 'b judges a\'s post');

  await call(a.id, 'block_user', [c.code]);
  await call(a.id, 'block_user', [d.code]);   // a only had d's code
  assert.deepEqual((await call(a.id, 'my_blocks')).map(x => [x.code, x.username, x.name]),
                   [[d.code, null, null], [c.code, 'cy_x', 'Cy'], [b.code, 'bex_x', 'Bex']],
                   'newest first, and only what a could already see: nothing about d');
  assert.equal(await call(a.id, 'unblock_user', [b.code]), 'unblocked');
  assert.deepEqual((await call(a.id, 'my_blocks')).map(x => x.code), [d.code, c.code]);
  assert.deepEqual(await matchesOf(a, [b.code]), [], 'unblocking does not make them friends again');
  assert.equal((await call(b.id, 'add_friend', [a.code])).status, 'requested', 'but b can ask again');
  await refused(call(a.id, 'block_user', [a.code]), /no such person/, 'yourself');
  await denied(as('anon', null, "select public.block_user('AAAAAA')"), 'the anon role blocks');
  await denied(as('authenticated', a.id, 'select * from public.blocks'), 'reading blocks');
  await denied(as('authenticated', a.id, 'select * from public.friend_declines'), 'reading declines');
});

test('reporting a person: one report each, a few a day, and moderators see who was reported but never by whom', async () => {
  const mod = await person(), r = await person(), x = await person({ username: 'x_mark', name: 'Xan' });
  await admin('insert into public.moderators (user_id) values ($1)', [mod.id]);
  assert.equal(await call(r.id, 'report_user', [x.code, 'mean to me']), 'reported');
  assert.equal(await call(r.id, 'report_user', [x.code, '  said rude things  ']), 'reported');
  assert.deepEqual((await admin('select reason from public.user_reports where reported = $1', [x.id])).rows, [{ reason: 'said rude things' }],
                   'one report per person, with the newest reason');
  const r2 = await person();
  await call(r2.id, 'report_user', [x.code, 'he is a n1gga']);
  assert.equal((await one('select reason from public.user_reports where reporter = $1', [r2.id])).reason, null, 'a slur in a reason is not kept');
  await refused(call(r.id, 'report_user', [r.code]), /no such person/, 'yourself');
  const many = await person();
  for (let i = 0; i < 10; i++) await call(many.id, 'report_user', [(await person({ real: false })).code]);
  await refused(call(many.id, 'report_user', [x.code]), /enough reports/, 'the 11th report today');
  await refused(call(r.id, 'reported_people'), /moderators only/, 'a player reads reports');
  const seen = await call(mod.id, 'reported_people');
  const xs = seen.find(p => p.code === x.code);
  assert.equal(xs.reports, 2); assert.equal(xs.username, 'x_mark'); assert.deepEqual(xs.reasons, ['said rude things']);
  assert.equal(xs.blocked, false); assert.deepEqual(xs.track, { approved: 0, turned_down: 0 });
  const text = JSON.stringify(seen);
  for (const secret of [r.id, r2.id, x.id, 'Xan', '@example.com']) assert.ok(!text.includes(secret), 'reports show ' + secret);
  // Blocking them from posting and from sending friend requests
  const waiting = await one(`insert into public.posts (user_id, body, scope) values ($1, 'hello world', 'world') returning id`, [x.id]);
  await refused(call(r.id, 'ban_person', [x.code, 3, 'spam']), /moderators only/, 'a player bans');
  assert.equal(await call(mod.id, 'ban_person', [x.code, 3, 'spam']), 'blocked');
  assert.equal((await one('select status from public.posts where id = $1', [waiting.id])).status, 'rejected', 'their waiting post is turned down');
  assert.equal((await call(mod.id, 'reported_people')).find(p => p.code === x.code).blocked, true);
  assert.equal((await call(x.id, 'my_profile')).blocked, true);
  await refused(call(x.id, 'add_friend', [r.code]), /paused/, 'no new friend requests while blocked');
  await refused(call(mod.id, 'ban_person', [mod.code]), /moderators cannot be blocked/, 'a moderator');
  await refused(call(r.id, 'clear_username', [x.code]), /moderators only/, 'a player clears a username');
  assert.equal(await call(mod.id, 'clear_username', [x.code]), 'cleared');
  assert.equal((await call(x.id, 'my_profile')).username, null, 'a username that is not OK can be taken away');
  await denied(as('authenticated', r.id, 'select * from public.user_reports'), 'reading reports');
});
