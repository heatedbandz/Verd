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

test('going live: held, days stay on UTC like the old site even through setup.sql; released, they move at the next moment both clocks agree', async () => {
  const saved = (await one('select pacific_from from verd_private.clock')).pacific_from;
  // Each file is several statements: what it says is the last one's result.
  const goLive = async name => { const r = await admin(readFileSync(here('../supabase/go-live/' + name), 'utf8')); return [].concat(r).pop().rows[0].result; };
  try {
    await admin('delete from verd_private.clock');   // the live database before v2 has no clock
    assert.match(await goLive('1-before-setup.sql'), /^Held/);
    await admin(readFileSync(here('../setup.sql'), 'utf8'));
    assert.ok((await one(`select pacific_from = 'infinity' as held from verd_private.clock`)).held, 'setup.sql keeps the hold');
    const at = async t => (await one('select verd_private.day_of($1)::text as d, verd_private.next_day_at($1) as nx', [t]));
    const evening = await at('2026-12-01T03:00:00Z');   // 7 PM Pacific on Nov 30: the old site is already on Dec 1
    assert.equal(evening.d, '2026-12-01');
    assert.equal(evening.nx.toISOString(), '2026-12-02T00:00:00.000Z', 'the next question at midnight UTC, as before');
    assert.match(await goLive('1-before-setup.sql'), /^Held/, 'running it again changes nothing');
    const released = await goLive('2-after-switch.sql');
    const { pacific_from: pf, due } = await one('select pacific_from, verd_private.first_shared_moment(now()) as due from verd_private.clock');
    assert.ok(Number.isFinite(pf.getTime()) && Math.abs(pf - due) < 60e3, 'released at the first moment both clocks agree');
    assert.match(released, /^New questions come at midnight Pacific from \w+ \d+, \d+:\d\d [AP]M Pacific\.$/);
    assert.match(await goLive('1-before-setup.sql'), /^Not held/, 'and holding again afterwards never moves the day back');
  } finally {
    await admin('update verd_private.clock set pacific_from = $1', [saved]);
  }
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

// The page holds the same 164, so it can paint today's question before the database answers, and it agrees with the
// database on every day until an editor queues something new.
test('the database has the questions the site asked, on the days it asked them, then the sharper ones to February 28, then 60 more to April 29, and so does the page', async () => {
  const data = builtIn();
  assert.equal(data.questions.length, 164);
  const { rows } = await admin(`select active_date::text as d, text, answers, topic from public.questions order by active_date`);
  assert.equal(rows.length, 164);
  data.questions.forEach(([text, answers, topic], i) => {
    assert.deepEqual(rows[i], { d: day(data.start, i), text, answers, topic }, 'built-in question ' + (i + 1));
  });
  assert.equal(rows[13].text, 'Is it okay to text while someone is talking to you?', 'November 30 ran as it was');
  assert.equal(rows[14].d, '2026-12-01');
  assert.equal(rows[14].text, 'Would you want to know what everyone really thinks of you?');
  assert.equal(rows[103].d, '2027-02-28');
  assert.equal(rows[163].d, '2027-04-29', 'the seed questions (scripts/seed-questions.mjs) run to April 29');
  assert.equal(new Set(rows.map(r => r.text.toLowerCase())).size, rows.length, 'no question twice');
  assert.ok(!rows.some(r => /^(Summer or winter|Tea or coffee|Books or movies|Is water wet|Pancakes or waffles)\?$/.test(r.text)), 'the plain this-or-that picks are gone');
});

// The sharper questions replace a day only while nobody has answered it, nobody queued it, and it still holds the
// question it was given: running the file again on a database with answers and editors changes none of those days.
test('the sharper questions never change a day people answered or an editor queued', async () => {
  const file = migration('20261201000100_sharper_questions.sql');
  const was = async d => one(`select text, answers, topic, created_by from public.questions where active_date = $1`, [d]);
  const [answered, queued, plain] = ['2026-12-01', '2026-12-02', '2026-12-03'];
  const keep = { [answered]: await was(answered), [queued]: await was(queued), [plain]: await was(plain) };
  const ed = await realAccount();
  try {
    // As if the file hadn't run yet: the three days hold their first questions again.
    await admin(`update public.questions set text = 'Summer or winter?', answers = array['Summer', 'Winter'], topic = 'takes' where active_date = $1`, [answered]);
    await admin(`update public.questions set text = 'Would you trust a self-driving car with your life?', answers = array['Yes', 'Not yet'], topic = 'tech', created_by = $2 where active_date = $1`, [queued, ed]);
    await admin(`update public.questions set text = 'Do you believe in aliens?', answers = array['Yes', 'No', 'Not sure'], topic = 'future' where active_date = $1`, [plain]);
    const voter = await user();
    await admin(`insert into public.votes (day, user_id, choice) values ($1, $2, 0)`, [answered, voter]);
    await admin(file);
    assert.equal((await was(answered)).text, 'Summer or winter?', 'answered: kept under its answers');
    assert.equal((await was(queued)).text, 'Would you trust a self-driving car with your life?', "an editor's day: kept");
    assert.deepEqual(await was(plain), keep[plain], 'nobody answered or queued it: the sharper question');
    await admin(file);
    assert.deepEqual(await was(plain), keep[plain], 'running it again changes nothing more');
    await admin(`delete from public.votes where day = $1 and user_id = $2`, [answered, voter]);
  } finally {
    for (const d of [answered, queued]) await admin(`update public.questions set text = $2, answers = $3, topic = $4, created_by = $5 where active_date = $1`,
      [d, keep[d].text, keep[d].answers, keep[d].topic, keep[d].created_by]);
  }
  assert.deepEqual(await was(answered), keep[answered]);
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
  // Tomorrow's topic comes with today's question, for the line at the end of the feed; tomorrow's words don't.
  assert.equal(q.next_topic, (await one(`select topic from verd_private.question_for($1::date + 1)`, [today])).topic);
  assert.ok(q.next_topic && !JSON.stringify(q).includes((await one(`select text from verd_private.question_for($1::date + 1)`, [today])).text));
  assert.equal((await call(null, 'get_question', ['2026-11-18'], 'anon')).next_topic, undefined, 'only with today\'s question');
  await refused(call(null, 'get_question', [day(today, 1)], 'anon'), /not out yet/, 'tomorrow');
  assert.equal((await call(null, 'get_question', ['2026-01-01'], 'anon')).text, null, 'nothing before the first question');
});

test('a day nobody queued reruns an older question, the same one for everyone, and says so', async () => {
  const at = async d => one(`select text, rerun_of::text as r from verd_private.question_for($1)`, [d]);
  assert.deepEqual(await at('2027-04-30'), { text: 'Would you rather be able to fly or be invisible?', r: '2026-11-17' });
  assert.deepEqual(await at('2027-05-01'), { text: 'Cats or dogs?', r: '2026-11-18' });
  assert.deepEqual(await at('2027-04-30'), await at('2027-04-30'));
  assert.equal((await at('2027-04-29')).r, null, 'a queued day is not a rerun');
});

test('the page works out every day the way the database does, before and after an editor queues one', async () => {
  const { questionFor } = await import('../core.js');
  const data = builtIn(), rows = Object.fromEntries(data.questions.map((q, i) => [i, q]));
  const check = async (rows, from, to, why) => {
    for (let n = from; n <= to; n++){
      const db = await one(`select text, answers, topic from verd_private.question_for($1::date)`, [day(data.start, n)]), q = questionFor(n, rows);
      assert.deepEqual({ text: q[0], answers: q[1], topic: q[2] }, db, why + ', day ' + n);
    }
  };
  await check(rows, 0, 200, 'built in');
  // A phone learns a queued day from the database (es_rows); after that it agrees on that day and every one after it.
  const ed = await realAccount(); await admin('insert into public.editors (user_id) values ($1)', [ed]);
  const n = data.questions.length + 10, d = day(data.start, n), q = ['Is this a queued test day?', ['Yes', 'No'], 'life'];
  await call(ed, 'queue_question', [d, q[0], q[1], q[2]]);
  await check({ ...rows, [n]: q }, 40, n + 80, 'queued');
  await call(ed, 'unqueue_question', [d]);
  await check(rows, 40, n + 80, 'taken off the queue again');
});

test('the sign-up sheet offers exactly the pictures the database accepts', async () => {
  const js = readFileSync(here('../signin.js'), 'utf8'), list = JSON.parse(/const AVATARS = (\[[\s\S]*?\]\]);/.exec(js)[1]);
  assert.deepEqual(list.map(([e]) => e), (await one('select verd_private.avatars() as a')).a);
  assert.equal(new Set(list.map(([, label]) => label)).size, list.length, 'each has its own label for screen readers');
});

test('the archive shows past days, newest first, with final results only where enough people answered', async () => {
  const d1 = '2026-11-20', d2 = '2026-11-19';   // days no other test answers
  for (let i = 0; i < 12; i++) await admin('insert into public.votes (day, user_id, choice) values ($1, $2, $3)', [d1, await user(), i % 3 === 0 ? 1 : 0]);
  for (let i = 0; i < 2; i++) await admin('insert into public.votes (day, user_id, choice) values ($1, $2, 0)', [d2, await user()]);
  const list = await call(null, 'get_archive', ['2026-11-21', 3], 'anon');
  assert.deepEqual(list.map(x => x.day), [d1, d2, '2026-11-18'], 'newest first, from the day before');
  assert.equal((await call(null, 'get_archive', [null, 1], 'anon'))[0].day, day(today, -1), 'by default it starts yesterday: today stays out');
  assert.equal(list[0].world.n, 12);
  assert.deepEqual(list[0].world.counts, [8, 4]);
  assert.equal(list[1].world.n, 2);
  assert.equal(list[1].world.counts, null, 'under 3 answers (min_world): no split');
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
  const later = day('2027-04-29', 20);   // after the questions that run to April 29
  for (const who of [anonEditor, stranger]) {
    await refused(call(who, 'question_queue'), /editors only/, 'not an editor');
    await refused(call(who, 'queue_question', [later, 'Is this a test question?', ['Yes', 'No'], 'takes']), /editors only/, 'not an editor');
  }
  await denied(call(null, 'question_queue', [], 'anon'), 'anon queue');
  const q = await call(ed, 'queue_question', [later, '  Is   this a test question? ', [' Yes ', 'No'], 'Takes']);
  assert.deepEqual(q.queue.find(x => x.day === later), { day: later, text: 'Is this a test question?', answers: ['Yes', 'No'], topic: 'takes' });
  const ready = (await one(`select count(*)::int as k from public.questions where active_date > $1 and active_date <= '2027-04-29'`, [today])).k;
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

// ---------- Friends' answers ----------

const todaysAnswers = async () => (await call(null, 'get_question', [], 'anon')).answers.length;

test('friends\' answers: mutual friends only, after you answer today, and never from someone who keeps them to themselves', async () => {
  const me = await person({ name: 'Mo' }), fay = await person({ name: 'Fay' }), gus = await person({ name: 'Gus' });
  const shy = await person({ name: 'Shy' }), asker = await person({ name: 'Ask' }), stranger = await person({ name: 'Str' });
  await befriend(me, fay); await befriend(me, gus); await befriend(me, shy);
  await call(asker.id, 'add_friend', [me.code]);   // asked, not answered yet: not a friend
  await call(shy.id, 'set_privacy', ['me']);
  const n = await todaysAnswers();
  await vote(fay.id, today, 1, n); await vote(shy.id, today, 0, n); await vote(asker.id, today, 0, n); await vote(stranger.id, today, 1, n);
  const fv = () => call(me.id, 'friends_votes');
  const before = await fv();
  assert.equal(before.open, false); assert.equal(before.mine, null);
  assert.deepEqual(before.friends.map(f => [f.name, f.answered, f.c]), [['Fay', true, null], ['Shy', true, null], ['Gus', false, null]],
                   'before you answer: who answered, never what');
  await vote(me.id, today, 0, n);
  const after = await fv();
  assert.equal(after.open, true); assert.equal(after.mine, 0);
  assert.deepEqual(after.friends.map(f => [f.name, f.answered, f.private, f.c]),
                   [['Fay', true, false, 1], ['Shy', true, true, null], ['Gus', false, false, null]], 'Shy keeps it to themselves');
  const text = JSON.stringify(after);
  assert.ok(!text.includes(asker.code) && !text.includes(stranger.code), 'only mutual friends');
  const past = day(today, -3);
  await admin('insert into public.votes (day, user_id, choice) values ($1, $2, 1)', [past, gus.id]);
  assert.equal((await call(me.id, 'friends_votes', [past])).friends.find(f => f.name === 'Gus').c, 1, 'a day that is over is open');
  await refused(call(me.id, 'friends_votes', [day(today, 1)]), /not out yet/, 'tomorrow');
  await call(fay.id, 'block_user', [me.code]);
  assert.ok(!(await fv()).friends.some(f => f.name === 'Fay'), 'a block hides them');
  await denied(as('anon', null, 'select public.friends_votes()'), 'the anon role');
});

// ---------- The friends list ----------

test('the friends list: friends with how often you agree and whether they answered today, requests both ways, and nothing across a block', async () => {
  const me = await person({ name: 'Mo', username: 'mo_m' }), ana = await person({ name: 'Ana', username: 'ana_a' });
  const ben = await person({ name: 'Ben' }), dot = await person({ name: 'Dot', username: 'dot_d' }), eve = await person({ name: 'Eve', username: 'eve_e' });
  await call(ana.id, 'set_avatar', ['🦊']); await call(dot.id, 'set_avatar', ['🐼']);
  await befriend(me, ana); await befriend(me, ben); await befriend(ana, ben);
  await call(me.id, 'add_friend', [dot.code]);    // sent, not answered
  await call(eve.id, 'add_friend', [me.code]);    // a request
  await befriend(eve, ana);
  await call(ana.id, 'set_privacy', ['me']);
  const n = await todaysAnswers();
  await vote(ana.id, today, 1, n);
  for (const [k, mc, ac, bc] of [[1, 0, 0, 1], [2, 1, 1, null], [3, 0, 1, 0]]) {
    await admin('insert into public.votes (day, user_id, choice) values ($1, $2, $3)', [day(today, -k), me.id, mc]);
    await admin('insert into public.votes (day, user_id, choice) values ($1, $2, $3)', [day(today, -k), ana.id, ac]);
    if (bc !== null) await admin('insert into public.votes (day, user_id, choice) values ($1, $2, $3)', [day(today, -k), ben.id, bc]);
  }
  const list = () => call(me.id, 'my_friends');
  const l = await list();
  assert.deepEqual(l.friends, [
    { code: ana.code, username: 'ana_a', avatar: '🦊', name: 'Ana', shared: 3, agree: null, answered: true, private: true, mutual_friends: 1 },
    { code: ben.code, username: null, avatar: null, name: 'Ben', shared: 2, agree: null, answered: false, private: false, mutual_friends: 1 }],
    'agreement only from 3 shared answers and never with someone who keeps their answers private, today only as answered or not, and the friends you share');
  // Mo shares their answers, so Ana (who doesn't) still sees how often they agree
  assert.equal((await call(ana.id, 'my_friends')).friends.find(f => f.code === me.code).agree, 2, 'Mo shares, so Ana sees how often they agree');
  assert.deepEqual((await matchesOf(me, [ana.code])).map(r => [r.shared, r.agree]), [[3, null]], 'apps that ask by codes get no agreement with Ana either');
  assert.deepEqual((await matchesOf({ id: ana.id }, [me.code])).map(r => [r.shared, r.agree]), [[3, 2]]);
  assert.deepEqual(l.sent.map(s => [s.code, s.username, s.avatar, s.name, s.invited]), [[dot.code, 'dot_d', '🐼', undefined, false]], 'a request you sent: never their name');
  assert.ok(Number.isInteger(l.sent[0].t));
  assert.deepEqual(l.requests.map(r => [r.code, r.name, r.username, r.mutual_friends, r.invited]), [[eve.code, 'Eve', 'eve_e', 1, false]]);
  assert.equal(l.blocked, 0);
  assert.ok(!JSON.stringify(l).includes('Dot'), 'Dot never added you, so their name stays theirs');
  // Taking back a request you sent costs nothing later; removing a friend sticks
  assert.equal(await call(me.id, 'remove_friend', [dot.code]), 'removed');
  assert.deepEqual((await list()).sent, []);
  await call(dot.id, 'add_friend', [me.code]);
  assert.deepEqual((await list()).requests.map(r => r.code), [dot.code, eve.code], 'their own request still shows, newest first');
  await call(me.id, 'decline_friend', [dot.code]);
  await call(me.id, 'remove_friend', [ben.code]);
  assert.deepEqual((await list()).friends.map(f => f.code), [ana.code]);
  await call(ben.id, 'add_friend', [me.code]);
  assert.deepEqual((await list()).requests.map(r => r.code), [eve.code], 'a removed friend asking again does not show, and neither does a no');
  // A block either way: gone from every list
  await call(eve.id, 'block_user', [me.code]); await call(me.id, 'block_user', [ana.code]);
  const after = await list();
  assert.deepEqual([after.friends, after.requests], [[], []]);
  assert.equal(after.blocked, 1, 'how many you blocked, not who blocked you');
  // Joined from someone's invite link: waiting for their app to add you back, and the list says so
  const cat = await person({ name: 'Cat', username: 'cat_c' });
  await call(me.id, 'accept_invite', [await call(cat.id, 'my_invite')]);
  assert.deepEqual((await list()).sent.map(s => [s.code, s.invited]), [[cat.code, true]]);
  // Somebody with no friend code yet, and the browser signed out
  assert.deepEqual(await call(await user(), 'my_friends'), { friends: [], sent: [], requests: [], suggestions: [], blocked: 0 });
  await denied(as('anon', null, 'select public.my_friends()'), 'the anon role');
});

test('friend suggestions: friends of 2 or more of your friends, with an @username, who stay in suggestions, and only their count in common', async () => {
  const me = await person({ username: 'sun_s' }), a = await person({ name: 'Al' }), b = await person({ name: 'Bea' }), c = await person({ name: 'Cal' });
  await befriend(me, a); await befriend(me, b); await befriend(me, c);
  const fof = async (opts, ...of) => { const x = await person(opts); for (const f of of) await befriend(x, f); return x; };
  const three = await fof({ username: 'three_t', name: 'Tia' }, a, b, c), two = await fof({ username: 'two_t' }, a, b);
  const one = await fof({ username: 'one_o' }, a), anonymous = await fof({ real: false }, a, b), nameless = await fof({}, a, b);
  const shy = await fof({ username: 'shy_s' }, a, b), banned = await fof({ username: 'ban_b' }, a, b);
  const iBlocked = await fof({ username: 'blk_one' }, a, b), blockedMe = await fof({ username: 'blk_two' }, a, b);
  const declined = await fof({ username: 'no_thanks' }, a, b), asked = await fof({ username: 'asked_a' }, a, b), asker = await fof({ username: 'asker_a' }, a, b);
  await call(shy.id, 'set_privacy', [null, false]);
  await admin('insert into public.bans (user_id, reason) values ($1, $2)', [banned.id, 'test']);
  await call(me.id, 'block_user', [iBlocked.code]); await call(blockedMe.id, 'block_user', [me.code]);
  await call(declined.id, 'add_friend', [me.code]); await call(me.id, 'decline_friend', [declined.code]);
  await call(declined.id, 'remove_friend', [me.code]);   // they took their request back: only your no is left
  await call(me.id, 'add_friend', [asked.code]); await call(asker.id, 'add_friend', [me.code]);
  const s = (await call(me.id, 'my_friends')).suggestions;
  assert.deepEqual(s, [{ code: three.code, username: 'three_t', avatar: null, mutual_friends: 3 },
                       { code: two.code, username: 'two_t', avatar: null, mutual_friends: 2 }], 'most in common first');
  assert.ok(!JSON.stringify(s).includes('Tia'), 'no names');
  for (const x of [one, anonymous, nameless, shy, banned, iBlocked, blockedMe, declined, asked, asker])
    assert.ok(!s.some(y => y.code === x.code), 'not suggested: ' + x.code);
  // Stepping out of suggestions works right away, and adding a suggestion moves it to sent
  await call(two.id, 'set_privacy', [null, false]);
  assert.deepEqual((await call(me.id, 'my_friends')).suggestions.map(x => x.code), [three.code]);
  await call(me.id, 'add_friend', [three.code]);
  const l = await call(me.id, 'my_friends');
  assert.deepEqual(l.suggestions, []); assert.ok(l.sent.some(x => x.code === three.code));
  // At most 10
  const many = await person({ username: 'many_m' }), p = await person(), q = await person();
  await befriend(many, p); await befriend(many, q);
  for (let i = 0; i < 12; i++) await fof({ username: 'pal_' + i }, p, q);
  assert.equal((await call(many.id, 'my_friends')).suggestions.length, 10);
});

// ---------- Live counts ----------

// What a Realtime client on this channel would be allowed to read (the check Realtime runs when someone joins).
async function hear(role, uid, topic) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    await c.query(`select set_config('request.jwt.claims', $1, true), set_config('realtime.topic', $2, true)`,
                  [JSON.stringify(uid ? { sub: uid, role } : { role }), topic]);
    const r = await c.query('select count(*)::int as k from realtime.messages where topic = $1', [topic]);
    await c.query('commit');
    return r.rows[0].k;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

test('live counts: each answer sends the world totals to results:<day>, at most every 3 seconds, heard only by that day\'s voters', async () => {
  const topic = 'results:' + today, n = await todaysAnswers();
  const sent = async () => (await admin('select payload from realtime.messages where topic = $1 order by id', [topic])).rows.map(r => r.payload);
  const answered = async () => (await one('select count(*)::int as k from public.votes where day = $1', [today])).k;
  const lastSendAgo = s => admin(`update verd_private.live_sent set sent_at = now() - make_interval(secs => $2) where day = $1`, [today, s]);
  await admin('delete from verd_private.live_sent');
  const before = (await sent()).length;
  const a = await user(), b = await user(), c = await user(), outsider = await user();
  await vote(a, today, 0, n);
  let msgs = await sent();
  assert.equal(msgs.length, before + 1, 'an answer sends the totals');
  assert.equal(msgs.at(-1).day, today);
  assert.equal(msgs.at(-1).world.n, await answered());
  if (await answered() < 10) assert.equal(msgs.at(-1).world.counts, null, 'under 10 answers: how many, never the split');
  await lastSendAgo(1);
  await vote(b, today, 1, n);
  assert.equal((await sent()).length, before + 1, 'one second after a send, the next answer waits');
  await admin(`update verd_private.live_sent set sent_at = now() + interval '1 hour' where day = $1`, [today]);   // hold sends while filling up
  for (let k = await answered(); k < 12; k++) await admin('insert into public.votes (day, user_id, choice) values ($1, $2, 0)', [today, await user()]);
  await lastSendAgo(4);
  await vote(c, today, 1, n);
  msgs = await sent();
  assert.equal(msgs.length, before + 2, 'after 3 seconds the next answer sends again');
  const w = msgs.at(-1).world;
  assert.equal(w.n, await answered(), 'with every answer so far');
  assert.equal(w.counts.length, n);
  assert.equal(w.counts.reduce((x, y) => x + y, 0), w.n, 'and the split, now that there are 10');
  // Who can hear it
  assert.ok(await hear('authenticated', a, topic) > 0, 'someone who answered today hears today');
  assert.equal(await hear('authenticated', outsider, topic), 0, 'someone who has not answered hears nothing');
  assert.equal(await hear('anon', null, topic), 0, 'no sign-in, nothing');
  const yesterday = 'results:' + day(today, -1), junk = 'results:2026-13-45';
  await admin(`select realtime.send('{}'::jsonb, 'totals', $1, true), realtime.send('{}'::jsonb, 'totals', $2, true)`, [yesterday, junk]);
  assert.equal(await hear('authenticated', a, yesterday), 0, 'a day you did not answer');
  assert.equal(await hear('authenticated', a, junk), 0, 'a channel name that is not a day');
  assert.equal(await hear('authenticated', a, 'friends:' + today), 0, 'any other channel');
  await assert.rejects(as('authenticated', a, `insert into realtime.messages (topic, extension, event, payload, private)
                                               values ($1, 'broadcast', 'totals', '{"world":{"n":999}}', true)`, [topic]),
                       /row-level security|permission denied/, 'nobody but the database sends on it');
  // Without Realtime an answer still goes in
  await admin('alter function realtime.send(jsonb, text, text, boolean) rename to send_off');
  try {
    await lastSendAgo(4);
    assert.ok((await vote(outsider, today, 0, n)).mine === 0, 'the vote counts even when the send fails');
  } finally {
    await admin('alter function realtime.send_off(jsonb, text, text, boolean) rename to send');
  }
});

// ---------- Deleting an account ----------

test('deleting your account removes the sign-in and everything that hangs off it, and takes your code off friend lists', async () => {
  const me = await person({ username: 'gone_soon', name: 'Gone' }), f = await person(), other = await person();
  const n = await todaysAnswers();
  await befriend(me, f);
  await vote(me.id, today, 0, n);
  await call(me.id, 'block_user', [other.code]);
  await call(me.id, 'report_user', [other.code, 'test']);
  await call(other.id, 'report_user', [me.code, 'test']);
  await call(me.id, 'decline_friend', [other.code]);
  const tok = await call(me.id, 'my_invite');
  await call(me.id, 'find_user', ['nobody_here']);
  const post = await one(`insert into public.posts (user_id, body, scope, status) values ($1, 'my last post', 'world', 'approved') returning id`, [me.id]);
  await admin(`insert into public.post_votes (post_id, user_id, v) values ($1, $2, 1)`, [post.id, f.id]);
  await refused(call(me.id, 'delete_account'), /confirm first/, 'not without saying sure');
  await refused(call(me.id, 'delete_account', [false]), /confirm first/, 'sure = false');
  await denied(as('anon', null, 'select public.delete_account(true)'), 'the anon role');
  assert.equal(await call(me.id, 'delete_account', [true]), 'deleted');
  // Every column anywhere that points at a user: nothing left with this id
  const refs = (await admin(`select kcu.table_schema as s, kcu.table_name as t, kcu.column_name as c
                               from information_schema.referential_constraints rc
                               join information_schema.key_column_usage kcu on kcu.constraint_name = rc.constraint_name
                                                                            and kcu.constraint_schema = rc.constraint_schema
                               join information_schema.constraint_column_usage ccu on ccu.constraint_name = rc.unique_constraint_name
                                                                                   and ccu.constraint_schema = rc.unique_constraint_schema
                              where ccu.table_schema = 'auth' and ccu.table_name = 'users'`)).rows;
  assert.ok(refs.length >= 15, 'found the tables that point at users');
  for (const { s, t, c } of refs) {
    assert.equal((await one(`select count(*)::int as k from ${s}.${t} where ${c} = $1`, [me.id])).k, 0, `${s}.${t}.${c} still has the account`);
  }
  assert.equal((await one('select count(*)::int as k from auth.users where id = $1', [me.id])).k, 0, 'the sign-in is gone');
  assert.equal((await one('select count(*)::int as k from public.friend_adds where code = $1', [me.code])).k, 0, 'the code is off every list');
  assert.equal((await one('select count(*)::int as k from verd_private.lookups where user_id = $1', [me.id])).k, 0, 'searches too');
  assert.deepEqual(await matchesOf(f, [me.code]), [], 'gone from their friends');
  assert.equal(await call(f.id, 'find_user', ['gone_soon']), null, 'the username is free');
  await refused(call(f.id, 'accept_invite', [tok]), /invite expired/, 'their invite link stops working');
});

// ---------- Locks ----------

// Everything the browser may call. A new function has to be added here on purpose, after checking who may call it.
// ---------- Link previews ----------

// A post as the tables hold it, made directly (posting itself is tested in db.test.mjs).
async function rawPost(uid, body, { scope = 'world', status = 'approved', color = 2, a = null, b = null, photos = 0, age = '1 hour', kept = null } = {}) {
  return (await one(`insert into public.posts (user_id, body, scope, status, country, state, city, color, opt_a, opt_b, photos, created_at, kept_at)
    values ($1, $2, $3, $4, 'US', 'California', 'Fresno', $5, $6, $7, $8, now() - $9::interval, $10) returning id`,
    [uid, body, scope, status, color, a, b, photos, age, kept])).id;
}

test("a post's link preview: a World post that's up gives its question, answers and colour and nothing else; every other post gives null", async () => {
  const [writer, banned, r1, r2, r3] = [await realAccount(), await realAccount(), await realAccount(), await realAccount(), await realAccount()];
  const preview = id => call(null, 'get_post_preview', [id], 'anon');
  const world = await rawPost(writer, 'Lamborghini or Ferrari?', { color: 1, a: 'Lamborghini', b: 'Ferrari' });
  const yesNo = await rawPost(writer, 'Should school start at 9 AM?', { color: 9 });
  assert.deepEqual(await preview(world), { text: 'Lamborghini or Ferrari?', opt_a: 'Lamborghini', opt_b: 'Ferrari', color: 1 });
  assert.deepEqual(await preview(yesNo), { text: 'Should school start at 9 AM?', opt_a: null, opt_b: null, color: 9 }, 'no answers of its own: Yes and No');
  // Everything else is the same null as an id that isn't there, so a guess learns nothing.
  const hiddenByReports = await rawPost(writer, 'Reported three times?');
  for (const u of [r1, r2, r3]) await admin(`insert into public.reports (kind, item_id, user_id) values ('post', $1, $2)`, [hiddenByReports, u]);
  const keptAfterReports = await rawPost(writer, 'Kept by a moderator?', { kept: new Date(Date.now() + 1000) });
  for (const u of [r1, r2, r3]) await admin(`insert into public.reports (kind, item_id, user_id) values ('post', $1, $2)`, [keptAfterReports, u]);
  const byBanned = await rawPost(banned, 'Written by someone blocked from posting?');
  await admin(`insert into public.bans (user_id, until, reason) values ($1, now() + interval '7 days', 'test')`, [banned]);
  const none = {
    friends: await rawPost(writer, 'Friends only?', { scope: 'friends' }),
    photos: await rawPost(writer, 'Which one?', { scope: 'friends', photos: 2 }),
    country: await rawPost(writer, 'Only for the United States?', { scope: 'country' }),
    state: await rawPost(writer, 'Only for California?', { scope: 'state' }),
    city: await rawPost(writer, 'Only for Fresno?', { scope: 'city' }),
    pending: await rawPost(writer, 'Waiting for review?', { status: 'pending' }),
    rejected: await rawPost(writer, 'Turned down?', { status: 'rejected' }),
    removed: await rawPost(writer, 'Taken down?', { status: 'removed' }),
    old: await rawPost(writer, 'Older than the feed?', { age: '15 days' }),
    hiddenByReports, byBanned, missing: 987654321
  };
  for (const [what, id] of Object.entries(none)) assert.equal(await preview(id), null, what);
  assert.deepEqual(await preview(keptAfterReports), { text: 'Kept by a moderator?', opt_a: null, opt_b: null, color: 2 }, 'kept by a moderator after its reports: shown again');
  // A deleted post is gone, and with it its preview.
  await admin('delete from public.posts where id = $1', [world]);
  assert.equal(await preview(world), null, 'deleted');
  // Only the website's picture maker calls it, signed out: nobody signed in needs it.
  await denied(call(writer, 'get_post_preview', [yesNo]), 'signed in');
});

const CALLABLE = {
  anon: ['get_archive(before date, lim integer)', 'get_board(d date, n smallint, cc text, st text)', 'get_post_preview(pid bigint)',
         'get_posts(cc text, st text, ci text)', 'get_question(d date)', 'get_results(d date, n smallint, cc text, st text, ci text)'],
  authenticated: [
    'accept_invite(tok text)', 'add_friend(c text)', 'ban_author(what text, iid bigint, for_days integer, why text)',
    'ban_person(c text, for_days integer, why text)', 'block_user(c text)',
    'cast_vote(d date, c smallint, n smallint, cc text, st text, ci text)', 'clear_username(c text)',
    'create_comment(pid bigint, body text, cc text, st text, ci text, reply_to bigint)',
    'create_post(body text, color smallint, scope text, cc text, st text, ci text, opt_a text, opt_b text, pics text[])',
    'decline_friend(c text)', 'delete_account(sure boolean)', 'delete_mine(what text, iid bigint)', 'find_user(n text)',
    'friend_match(codes text[])', 'friend_requests()', 'friends_votes(d date)', 'get_archive(before date, lim integer)',
    'get_board(d date, n smallint, cc text, st text)', 'get_photos(pid bigint)', 'get_posts(cc text, st text, ci text)',
    'get_question(d date)', 'get_results(d date, n smallint, cc text, st text, ci text)', 'import_votes(items jsonb)',
    'judge_post(pid bigint, yes boolean, cc text, st text, ci text)', 'my_blocks()', 'my_friends()', 'my_invite()', 'my_profile()', 'my_votes()',
    'question_queue()', 'queue_question(d date, q text, answers text[], topic text)', 'remove_friend(c text)',
    'report_item(what text, iid bigint, cc text, st text, ci text)', 'report_user(c text, why text)', 'reported_people()',
    'review_item(what text, iid bigint, decision text, why text)', 'review_queue()', 'set_avatar(a text)', 'set_birth(y integer, m integer)',
    'set_friends(codes text[])', 'set_my_name(n text)', 'set_privacy(who_sees text, in_suggestions boolean)', 'set_username(n text)',
    'suggest_question(q text, answers text[])', 'unblock_user(c text)', 'unqueue_question(d date)', 'username_check(n text)'],
};
// Added by the rebuild threads. Each thread keeps its own list, so their changes never clash; the test compares the
// union, sorted, with what the database allows.
const ADDED = {
  // Thread 1 (foundation and Today): reward events, the question queue, comments on the daily question, reports with
  // reasons, page speed from real phones, bio and title, and Contact.
  thread1: {
    anon: ['day_comments(d date, before_id bigint, lim integer)', 'queue_list(lim integer, after_upvotes integer, after_id bigint)'],
    authenticated: [
      'add_day_comment(d date, body text)',
      'close_contact(mid bigint)',
      'contact_inbox()',
      'day_comments(d date, before_id bigint, lim integer)',
      'delete_day_comment(cid bigint)',
      'flag_item(kind text, iid bigint, reason text)',
      'flagged_items()',
      'moderate_item(kind text, iid bigint, decision text, why text)',
      'my_queue()',
      'queue_list(lim integer, after_upvotes integer, after_id bigint)',
      'record_event(t text, p jsonb)',
      'record_rum(m jsonb)',
      'rum_summary()',
      'send_contact(body text, link text, topic text)',
      'set_profile(bio text, title text)',
      'submit_question(q text, answers text[], topic text)',
      'upvote_question(qid bigint, up boolean)',
      'withdraw_question(qid bigint)']
  },
  // Thread 3 (Friends, rewards, customization).
  thread3: {
    anon: ['ask_photos(t text)', 'link_ask(t text)', 'log_metrics(sid text, batch jsonb)'],
    authenticated: [
      'admin_metrics(days integer)',
      'answer_ask(t text, c smallint, words text)',
      'ask_link(t text, yes boolean)',
      'ask_photos(t text)',
      'badges_seen()',
      'circle_invite(cid bigint, codes text[])',
      'circle_notify(cid bigint, yes boolean)',
      'circle_reply(cid bigint, yes boolean)',
      'create_ask(kind text, body text, context text, opts jsonb, circle_ids bigint[], all_friends boolean, anonymous boolean, hours integer, ask_of text, imgs text[], link boolean)',
      'delete_ask(t text)',
      'delete_circle(cid bigint)',
      'extend_ask(t text, hours integer)',
      'friend_card(c text)',
      'friends_feed()',
      'friends_recap()',
      'get_ask(t text)',
      'leave_circle(cid bigint, c text)',
      'link_answer(t text, c smallint, words text, nm text)',
      'link_ask(t text)',
      'log_metrics(sid text, batch jsonb)',
      'mark_helpful(t text, rid bigint)',
      'match_contacts(hs text[])',
      'mute_friend(c text, yes boolean)',
      'my_circles()',
      'my_notifications()',
      'my_seasons()',
      'my_settings()',
      'my_stats()',
      'notifications_read()',
      'nudge_friend(c text)',
      'push_subscribe(endpoint text, p256dh text, auth_key text)',
      'push_unsubscribe(endpoint text)',
      'react_ask(t text, rid bigint, e text)',
      'report_reply(rid bigint, why text)',
      'save_circle(cid bigint, n text, col smallint, emo text)',
      'save_settings(s jsonb)',
      'set_contact_hashes(hs text[])',
      'set_prediction(d date, g smallint, c smallint)']
  },
  // Flames (likes) on posts and profile photos: 20261203000100_flames_and_profile_photos.sql. Signed in only.
  flames: {
    anon: [],
    authenticated: ['like_post(pid bigint, liked boolean, cc text, st text, ci text)', 'profile_photos(codes text[])', 'set_profile_photo(pic text)']
  },
  // Posting and comments (Batch 4): 20261207000100_posting_and_comments.sql. Signed in only.
  posting: {
    anon: [],
    authenticated: ['create_post_v2(body text, scope text, cc text, st text, ci text, opts text[], kind text, pics text[])',
      'edit_post(pid bigint, body text)', 'like_comment(cid bigint, liked boolean, cc text, st text, ci text)',
      'vote_post(pid bigint, choice integer, cc text, st text, ci text)']
  },
  // Friends and profile (Batch 5): 20261208000100_friends_and_profile.sql. Signed in only.
  profile: {
    anon: [],
    authenticated: ['my_close_friends()', 'my_posts()', 'set_close_friend(c text, on_ boolean)', 'set_profile_link(link text)']
  },
  // Thread 2 (Debates, ranks and Top 10): 20261202100000_debates.sql. Reading the arena needs no account.
  thread2: {
    anon: ['debates_board(board text)', 'debates_feed(f text, lim integer)', 'debates_search(q text)', 'get_debate(did bigint)',
      'get_debate_public(did bigint)', 'hall_of_fame()'],
    authenticated: [
      'change_mind(aid bigint)', 'debate_mod_decide(kind text, iid bigint, decision text)', 'debate_mod_queue()', 'debates_board(board text)',
      'debates_feed(f text, lim integer)', 'debates_search(q text)', 'edit_argument(aid bigint, body text)', 'get_debate(did bigint)',
      'get_debate_public(did bigint)', 'hall_of_fame()', 'merge_solution(from_id bigint, into_id bigint)', 'mute_handle(h text, on_ boolean)',
      'mute_user(c text, on_ boolean)', 'my_debater()', 'pick_side(did bigint, side smallint)', 'post_argument(did bigint, body text)',
      'post_solution(did bigint, body text)', 'release_held_votes(did bigint)', 'report_debate_item(kind text, iid bigint, reason text)',
      'set_fix_notes(sid bigint, notes text)', 'set_searchable(on_ boolean)', 'share_debate(did bigint)',
      'start_debate(kind text, title text, side_a text, side_b text, topic text)', 'undo_mind(did bigint)',
      'upvote_argument(aid bigint, on_ boolean)', 'vote_solution(sid bigint, on_ boolean)']
  }
};
const allowed = role => [...new Set([...CALLABLE[role], ...Object.values(ADDED).flatMap(t => t[role])])].sort();

test('every table is locked: row level security on, and no browser role can read or write one directly', async () => {
  const rels = (await admin(`select n.nspname as s, c.relname as t, c.relkind as k, c.relrowsecurity as rls
                               from pg_class c join pg_namespace n on n.oid = c.relnamespace
                              where c.relkind in ('r', 'p', 'v', 'm', 'f') and n.nspname in ('public', 'verd_private', 'verd_live')
                              order by 1, 2`)).rows;
  assert.ok(rels.filter(r => r.s === 'public').length >= 20, 'found the tables');
  assert.deepEqual(rels.filter(r => !['r', 'p'].includes(r.k)).map(r => r.t), [], 'no views anyone could read through');
  const u = await user();
  for (const { s, t, rls } of rels) {
    if (s === 'public') assert.ok(rls, `${s}.${t} has row level security off`);
    for (const role of ['anon', 'authenticated']) {
      for (const p of ['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) {
        assert.equal((await one('select has_table_privilege($1, $2, $3) as ok', [role, `${s}.${t}`, p])).ok, false, `${role} may ${p} ${s}.${t}`);
      }
    }
    await denied(as('authenticated', u, `select * from ${s}.${t} limit 1`), `reading ${s}.${t}`);
    await denied(as('anon', null, `select * from ${s}.${t} limit 1`), `reading ${s}.${t} signed out`);
  }
  const seqs = (await admin(`select n.nspname || '.' || c.relname as q from pg_class c join pg_namespace n on n.oid = c.relnamespace
                              where c.relkind = 'S' and n.nspname in ('public', 'verd_private')`)).rows;
  for (const { q } of seqs) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await one(`select has_sequence_privilege($1, $2, 'usage') or has_sequence_privilege($1, $2, 'select')
                                  or has_sequence_privilege($1, $2, 'update') as ok`, [role, q])).ok, false, `${role} may use ${q}`);
    }
  }
});

test('only the listed functions can be called from the browser, each runs with a fixed search path, and nothing private is callable', async () => {
  const fns = (await admin(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as f,
                                   has_function_privilege('anon', p.oid, 'execute') as anon,
                                   has_function_privilege('authenticated', p.oid, 'execute') as auth,
                                   p.prosecdef as definer, p.proconfig as cfg
                              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                             where n.nspname = 'public' order by 1`)).rows;
  assert.deepEqual(fns.filter(f => f.anon).map(f => f.f), allowed('anon'), 'signed out');
  assert.deepEqual(fns.filter(f => f.auth).map(f => f.f), allowed('authenticated'), 'signed in (anonymous counts)');
  for (const f of fns) assert.ok(f.definer && (f.cfg || []).includes('search_path=public'), f.f + ' runs without a fixed search path');
  const hidden = (await admin(`select n.nspname || '.' || p.proname as f, has_function_privilege('anon', p.oid, 'execute') as anon,
                                      has_function_privilege('authenticated', p.oid, 'execute') as auth
                                 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                where n.nspname in ('verd_private', 'verd_live') order by 1`)).rows;
  assert.deepEqual(hidden.filter(f => f.anon || f.auth).map(f => [f.f, f.anon, f.auth]), [['verd_live.may_hear', false, true]],
                   'only the Realtime check, for signed-in people');
  for (const [schema, role, usable] of [['verd_private', 'anon', false], ['verd_private', 'authenticated', false],
                                        ['verd_live', 'anon', false], ['verd_live', 'authenticated', true]]) {
    assert.equal((await one(`select has_schema_privilege($1, $2, 'usage') as ok`, [role, schema])).ok, usable, `${role} on ${schema}`);
  }
});
