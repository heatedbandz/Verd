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
