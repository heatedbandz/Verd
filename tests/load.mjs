// Load test for the database calls Today and the queue make, run the way PostgREST runs them (a transaction, SET ROLE
// and the JWT claims) with many at once on a local Postgres loaded with setup.sql and a busy day: 20,000 answers
// today, 300 questions in the queue. Fails if the 95th percentile of any call is 200 ms or more.
//
//   node tests/load.mjs [requests=4000] [concurrency=16]     (needs Postgres; DATABASE_URL as in the other tests)
// Prints a table, and writes docs/perf/load-thread-1.json.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_load';
const TOTAL = +(process.argv[2] || 4000), CONC = +(process.argv[3] || 16), BUDGET = 200;

const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
const pool = new pg.Pool({ connectionString: url.toString(), max: CONC + 2 });
await pool.query(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
await pool.query(readFileSync(new URL('../setup.sql', import.meta.url), 'utf8'));
await pool.query("update verd_private.clock set pacific_from = '-infinity'");
const today = (await pool.query('select verd_private.today()::text as d')).rows[0].d;

// A busy day: 20,000 answers today from people across a few countries, and 3 days of history for the upvoters.
console.log('# seeding');
await pool.query(`insert into auth.users (id) select gen_random_uuid() from generate_series(1, 20000)`);
await pool.query(`insert into public.votes (day, user_id, choice, country)
  select $1::date, id, (row_number() over ()) % 2, (array['US','GB','FR','DE','BR','IN'])[1 + (row_number() over ()) % 6] from auth.users`, [today]);
const voters = (await pool.query('select id from auth.users limit 2000')).rows.map(r => r.id);
await pool.query(`insert into public.votes (day, user_id, choice, country) select $1::date - k, u.id, 0, 'US' from unnest($2::uuid[]) u(id), generate_series(1, 3) k`, [today, voters]);
await pool.query(`insert into public.queue_items (user_id, text, answers, topic, norm, upvotes)
  select u.id, 'Load test question number ' || n || '?', array['Yes','No'], 'takes', 'loadtestquestionnumber' || n, 0
  from generate_series(1, 300) n cross join lateral (select id from auth.users order by id offset 5000 + n limit 1) u`);
const items = (await pool.query('select id from public.queue_items')).rows.map(r => Number(r.id));
await pool.query('analyze');

async function as(uid, sql, args){
  const c = await pool.connect();
  try{
    await c.query('begin'); await c.query(`set local role ${uid ? 'authenticated' : 'anon'}`);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(uid ? { sub: uid, role: 'authenticated' } : { role: 'anon' })]);
    const r = await c.query(sql, args); await c.query('commit'); return r;
  }catch(e){ await c.query('rollback').catch(() => {}); throw e; }
  finally{ c.release(); }
}
async function newUser(){ const id = randomUUID(); await pool.query('insert into auth.users (id) values ($1)', [id]); return id; }

// The mix a busy morning sends: mostly reads of today's results, then answers, the question, the queue and upvotes.
const CALLS = [
  ['get_results (a guest looking)', 45, () => as(null, "select public.get_results($1::date, 2::smallint, 'US', null, null) as r", [today])],
  ['cast_vote (a new answer)', 20, async () => as(await newUser(), "select public.cast_vote($1::date, $2::smallint, 2::smallint, 'US', null, null) as r", [today, Math.random() < .5 ? 0 : 1])],
  ['get_question', 15, () => as(null, 'select public.get_question($1) as r', [today])],
  ['queue_list (first page)', 12, () => as(voters[Math.floor(Math.random() * voters.length)], 'select public.queue_list(20, null, null) as r', [])],
  ['upvote_question', 8, () => as(voters[Math.floor(Math.random() * voters.length)], 'select public.upvote_question($1, true) as r', [items[Math.floor(Math.random() * items.length)]])
    .catch(e => { if (!/own question/.test(e.message)) throw e; })]   // a few upvoters asked one of the questions themselves
];
const pick = () => { let r = Math.random() * 100; for (const c of CALLS){ if ((r -= c[1]) < 0) return c; } return CALLS[0]; };

console.log(`# ${TOTAL} requests, ${CONC} at a time`);
const times = Object.fromEntries(CALLS.map(c => [c[0], []])), errors = [];
let left = TOTAL;
const t0 = performance.now();
await Promise.all(Array.from({ length: CONC }, async () => {
  while (left-- > 0){
    const [name, , run] = pick(), s = performance.now();
    try{ await run(); times[name].push(performance.now() - s); }catch(e){ errors.push(name + ': ' + e.message); }
  }
}));
const secs = (performance.now() - t0) / 1000;
const pc = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.ceil(p / 100 * s.length) - 1)] : 0; };
const rows = Object.entries(times).map(([name, a]) => ({ name, n: a.length, p50: +pc(a, 50).toFixed(1), p95: +pc(a, 95).toFixed(1), p99: +pc(a, 99).toFixed(1) }));
const all = Object.values(times).flat();
rows.push({ name: 'all', n: all.length, p50: +pc(all, 50).toFixed(1), p95: +pc(all, 95).toFixed(1), p99: +pc(all, 99).toFixed(1) });
console.table(rows);
console.log(`# ${(all.length / secs).toFixed(0)} requests a second; ${errors.length} errors`);
mkdirSync(new URL('../docs/perf/', import.meta.url), { recursive: true });
writeFileSync(new URL('../docs/perf/load-thread-1.json', import.meta.url), JSON.stringify({ when: new Date().toISOString(), total: TOTAL, concurrency: CONC,
  seeded: { answersToday: 20000, queue: 300 }, perSecond: Math.round(all.length / secs), errors: errors.length, budgetMs: BUDGET, calls: rows }, null, 2) + '\n');
await pool.end();
const over = rows.filter(r => r.p95 >= BUDGET);
if (errors.length) { console.error('errors:', [...new Set(errors)].slice(0, 5)); process.exit(1); }
if (over.length) { console.error('p95 over ' + BUDGET + ' ms: ' + over.map(r => r.name + ' ' + r.p95).join(', ')); process.exit(1); }
console.log('# PASS: every p95 under ' + BUDGET + ' ms');
