// Load test for Debates: the feed, a debate page, picking a side, posting an argument, upvoting and the boards, at
// 50 times Verd's expected peak, on a database with 50 times the expected data, while the ranking job runs.
// Budget: p95 under 200 ms for every call. Results go to docs/perf/debates-load.json.
//
// Each call goes through a pool of 20 connections (about what Supabase's API keeps for a small project) the way
// PostgREST makes it: a transaction, the caller's role and claims, the forwarded address, then the function. The
// time counted includes waiting for a connection. Calls start on a fixed schedule whether or not earlier ones have
// finished, so a slow database shows up as queueing, not as a politely slower test.
//
//   node tests/load-debates.mjs [--seconds 20] [--x 50]     (needs Postgres; about a minute)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import pg from 'pg';
import { seedSql } from '../scripts/seed-debates.mjs';
import { PACIFIC_ALREADY } from './fake-supabase.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? Number(process.argv[i + 1]) : d; };
const SECONDS = arg('seconds', 20), X = arg('x', 50), BUDGET = 200;
// Verd's expected peak (a busy evening): people reading the feed and debate pages, picking sides, writing, upvoting.
// Calls a second, before multiplying by X.
const PEAK = { debates_feed: 1, get_debate: 1, my_debater: 0.5, pick_side: 0.5, post_argument: 0.2, upvote_argument: 0.5, debates_board: 0.2 };
// The data at the same multiple: about 6 open debates, 60 people, 1,200 votes and 120 arguments at a normal peak.
const DATA = { debates: 6 * X, users: 60 * X, votesPer: 200, argsPer: 20, upvotesPer: 100 };
const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres', DB = 'verd_load_debates';

const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
const pool = new pg.Pool({ connectionString: url.toString(), max: 20 });
const admin = (sql, args) => pool.query(sql, args);
await admin(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
await admin(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
await admin(PACIFIC_ALREADY);
await admin(`insert into public.app_config (key, value) values ('posting_paused', 0), ('auto_approve', 1) on conflict (key) do update set value = excluded.value`);
await admin(seedSql());

console.log(`# Building ${X}x data: ${DATA.debates} open debates, ${DATA.users} people…`);
let t0 = Date.now();
await admin(`insert into auth.users (id, is_anonymous, email, created_at)
  select gen_random_uuid(), false, 'load' || i || '@example.com', now() - interval '30 days' from generate_series(1, $1) i`, [DATA.users]);
await admin(`select verd_private.ensure_profile(id) from auth.users`);
await admin(`update public.profiles p set born = (extract(year from now())::int - 20) * 12, username = 'load' || substr(md5(p.id::text), 1, 10)`);
const users = (await admin(`select id from auth.users order by email`)).rows.map(r => r.id);
// One moderator, so posting is open (posting_open needs someone to review).
await admin(`insert into public.moderators (user_id) values ($1) on conflict do nothing`, [users[0]]);
// The last 1,000 people are kept fresh for writing during the test.
const fresh = users.splice(users.length - Math.min(1000, Math.floor(users.length / 3)));
await admin(`insert into public.debates (kind, title, side_a, side_b, topic, status, opens_at, closes_at, created_at)
  select case when i % 5 = 0 then 'versus' else 'debate' end, 'Load debate number ' || i || ': is this a fair question?',
         case when i % 5 = 0 then 'This one' else 'For' end, case when i % 5 = 0 then 'That one' else 'Against' end,
         'takes', 'open', now() - make_interval(mins => i % 1200), now() + interval '20 hours', now() - make_interval(mins => i % 1200)
    from generate_series(1, $1) i`, [DATA.debates]);
const debates = (await admin(`select id from public.debates where status = 'open' and kind <> 'fixit' order by id`)).rows.map(r => r.id);
await admin(`insert into public.debate_votes (debate_id, user_id, side, first_side, weight, created_at)
  select d.id, u.id, (abs(hashtext(d.id || u.id::text)) % 2)::smallint, (abs(hashtext(d.id || u.id::text)) % 2)::smallint, 1, now() - make_interval(secs => abs(hashtext(u.id::text || d.id)) % 72000)
    from public.debates d cross join lateral (select id from auth.users where email not like '%-fresh' order by md5(id::text || d.id) limit $1) u
   where d.status = 'open' and d.kind <> 'fixit' and u.id <> all($2::uuid[])`, [DATA.votesPer, fresh]);
await admin(`insert into public.arguments (debate_id, user_id, side, body, votes, created_at)
  select v.debate_id, v.user_id, v.side, 'A reasoned argument for this side, number ' || row_number() over (), 0, v.created_at
    from (select v.*, row_number() over (partition by v.debate_id order by v.created_at) n from public.debate_votes v) v where v.n <= $1`, [DATA.argsPer]);
await admin(`insert into public.argument_votes (argument_id, user_id, other, created_at)
  select a.id, v.user_id, v.side <> a.side, v.created_at from public.arguments a
    join lateral (select * from public.debate_votes v where v.debate_id = a.debate_id and v.user_id <> a.user_id order by md5(v.user_id::text || a.id) limit $1) v on true`, [Math.round(DATA.upvotesPer / DATA.argsPer)]);
await admin(`update public.arguments a set votes = x.n, votes_other = x.o from (select argument_id, count(*) n, count(*) filter (where other) o from public.argument_votes group by 1) x where x.argument_id = a.id`);
await admin('analyze');
const counts = (await admin(`select (select count(*) from public.debates)::int debates, (select count(*) from public.debate_votes)::int votes,
  (select count(*) from public.arguments)::int arguments, (select count(*) from public.argument_votes)::int upvotes, (select count(*) from auth.users)::int people`)).rows[0];
const args = (await admin(`select id from public.arguments`)).rows.map(r => r.id);
console.log(`# Data ready in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${JSON.stringify(counts)}`);

// The ranking job on this data, on its own.
const rankTimes = [];
for (let i = 0; i < 3; i++) { const s = performance.now(); await admin('select verd_private.job_refresh_ranks()'); rankTimes.push(performance.now() - s); }
// Mark the jobs as just run so the app's own calls don't start them mid-test (the test starts one itself, below).
await admin(`insert into verd_private.job_log (job, ms, result) values ('close_debates', 0, '{}')`);

const rand = a => a[Math.floor(Math.random() * a.length)];
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
async function call(uid, fn, params) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('role', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.headers', $3, true)`,
      [uid ? 'authenticated' : 'anon', JSON.stringify(uid ? { sub: uid, role: 'authenticated' } : { role: 'anon' }), JSON.stringify({ 'x-forwarded-for': ip() })]);
    const r = await c.query(`select public.${fn}(${params.map((_, i) => '$' + (i + 1)).join(', ')}) as r`, params);
    await c.query('commit');
    return r.rows[0].r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
const BOARDS = ['debates', 'questions', 'debaters'];
const BODIES = ['Mornings are when most people focus best, so the schedule should follow that.', 'Cost matters more than anything else here, and this side is cheaper.',
  'People who tried both usually end up preferring this one after a month.', 'The other side ignores how this works for people with long commutes.',
  'Safety comes first, and the numbers on this are pretty clear.', 'It is fairer to everyone, not just the people who shout the loudest.'];
let writer = 0;
const OPS = {
  debates_feed: () => call(rand([null, rand(users)]), 'debates_feed', [rand(['hot', 'new', 'top', 'rising', 'versus']), 30]),
  get_debate: () => call(rand([null, rand(users)]), 'get_debate', [rand(debates)]),
  my_debater: () => call(rand(users), 'my_debater', []),
  pick_side: () => call(rand(users), 'pick_side', [rand(debates), Math.round(Math.random())]),
  post_argument: async () => {
    const uid = fresh[writer++ % fresh.length], did = rand(debates), side = Math.round(Math.random());
    await call(uid, 'pick_side', [did, side]);
    return call(uid, 'post_argument', [did, rand(BODIES) + ' (' + writer + ')']);
  },
  upvote_argument: () => call(rand(users), 'upvote_argument', [rand(args), true]),
  debates_board: () => call(rand([null, rand(users)]), 'debates_board', [rand(BOARDS)])
};

const times = Object.fromEntries(Object.keys(OPS).map(k => [k, []])), refused = Object.fromEntries(Object.keys(OPS).map(k => [k, {}])), failed = [];
const pending = [];
console.log(`# Running ${SECONDS} s at ${X}x: ${Object.entries(PEAK).map(([k, v]) => `${k} ${v * X}/s`).join(', ')}`);
t0 = performance.now();
let rankDuringLoad = null;
const timers = Object.entries(PEAK).map(([op, rate]) => {
  const every = 1000 / (rate * X);
  let next = t0 + Math.random() * every;
  return setInterval(() => {
    const now = performance.now();
    while (next <= now && now - t0 < SECONDS * 1000) {
      const started = next; next += every;
      pending.push(OPS[op]().then(() => times[op].push(performance.now() - started), e => {
        // A rule saying no (one argument per debate, your own argument, the other side) is a fast, correct answer.
        if (e.code === '22023') { refused[op][e.message] = (refused[op][e.message] || 0) + 1; times[op].push(performance.now() - started); }
        else failed.push(`${op}: ${e.code} ${e.message}`);
      }));
    }
  }, 5);
});
// Halfway through, the five-minute ranking job runs, as it would.
setTimeout(() => { const s = performance.now(); pending.push(admin('select verd_private.job_refresh_ranks()').then(() => { rankDuringLoad = performance.now() - s; })); }, SECONDS * 500);
await new Promise(r => setTimeout(r, SECONDS * 1000 + 20));
timers.forEach(clearInterval);
await Promise.all(pending);

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.ceil(p / 100 * s.length) - 1)] : null; };
const r1 = v => v == null ? null : Math.round(v * 10) / 10;
const rows = Object.entries(times).map(([op, t]) => ({ call: op, per_second: PEAK[op] * X, calls: t.length, p50_ms: r1(pct(t, 50)), p95_ms: r1(pct(t, 95)), p99_ms: r1(pct(t, 99)), max_ms: r1(Math.max(...t)), rule_refusals: refused[op] }));
const ok = rows.every(r => r.p95_ms != null && r.p95_ms < BUDGET) && !failed.length;
const out = { when: new Date().toISOString(), multiple: X, seconds: SECONDS, pool: 20, budget_p95_ms: BUDGET, data: counts,
  rank_job_ms: { alone: rankTimes.map(r1), during_load: r1(rankDuringLoad) }, calls: rows, failures: failed.slice(0, 20), pass: ok,
  machine: 'Postgres 16 on the cloud test machine (local socket); Supabase adds about 20 to 60 ms of network per call' };
mkdirSync(new URL('../docs/perf/', import.meta.url), { recursive: true });
writeFileSync(new URL('../docs/perf/debates-load.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.table(rows.map(({ rule_refusals, ...r }) => r));
console.log(`# ranking job: ${out.rank_job_ms.alone.join(', ')} ms alone, ${out.rank_job_ms.during_load} ms during the load`);
if (failed.length) console.log('# failures:\n' + failed.slice(0, 10).join('\n'));
console.log(ok ? `# PASS: every call's p95 is under ${BUDGET} ms at ${X}x` : `# FAIL`);
await pool.end();
process.exit(ok ? 0 : 1);
