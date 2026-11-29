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
