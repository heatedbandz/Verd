// Debates in the database (supabase/migrations/*_debates.sql), on a real local Postgres with setup.sql loaded twice,
// called the way a browser would (SET ROLE plus the JWT claims, one transaction). Covers the ranking formula
// matching debates-core.js, account-age weights, anti-gaming holds, the pile-on guard, auto-hide at 3 reports,
// verdicts, Fix-it merging, the scheduled jobs (each run twice changes nothing), and the row rules.
//
//   cd tests && node --test db-debates.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { rankScore, accountWeight, verdictOf } from '../debates-core.js';

const ADMIN_URL = process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
const DB = 'verd_test_debates';
const here = p => new URL(p, import.meta.url);
let pool;

async function as(role, uid, sql, params = []) {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(uid ? { sub: uid, role } : { role })]);
    if (as.ip) await c.query(`select set_config('request.headers', $1, true)`, [JSON.stringify({ 'x-forwarded-for': as.ip })]);
    const r = await c.query(sql, params);
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally { c.release(); }
}
const admin = (sql, params) => pool.query(sql, params);
const one = async (sql, params) => (await admin(sql, params)).rows[0];
const call = (uid, fn, args = [], role = uid ? 'authenticated' : 'anon') =>
  as(role, uid, `select public.${fn}(${args.map((_, i) => '$' + (i + 1)).join(', ')}) as r`, args).then(r => r.rows[0].r);
// An account made `hours` ago. real: signed in with Google, 13+, so it can write.
async function user({ real = false, hours = 24 * 30, name } = {}) {
  const id = randomUUID();
  await admin(`insert into auth.users (id, is_anonymous, email, created_at) values ($1, $2, $3, now() - make_interval(hours => $4))`,
    [id, !real, real ? id.slice(0, 8) + '@example.com' : null, hours]);
  if (real) {
    await admin(`select verd_private.ensure_profile($1)`, [id]);
    await admin(`update public.profiles set born = (extract(year from now())::int - 20) * 12, username = $2 where id = $1`, [id, name || 'u' + id.slice(0, 8).replace(/-/g, '')]);
  }
  return id;
}
const refused = async (promise, pattern, why) => {
  await assert.rejects(promise, e => { assert.match(e.message, pattern, `${why}: got ${e.code} ${e.message}`); return true; }, why);
};
const denied = async (promise, why) => {
  await assert.rejects(promise, e => { assert.equal(e.code, '42501', `${why}: expected permission denied, got ${e.code} ${e.message}`); return true; }, why);
};
const newDebate = async (author, title = 'Should school start at 9 instead of 8?', kind = 'debate', a = null, b = null) =>
  (await call(author, 'start_debate', [kind, title, a, b, 'school'])).id;

before(async () => {
  const root = new pg.Client({ connectionString: ADMIN_URL });
  await root.connect();
  await root.query(`drop database if exists ${DB} with (force)`);
  await root.query(`create database ${DB}`);
  await root.end();
  const url = new URL(ADMIN_URL); url.pathname = '/' + DB;
  pool = new pg.Pool({ connectionString: url.toString(), max: 6 });
  await admin(readFileSync(here('./supabase-stub.sql'), 'utf8'));
  const setup = readFileSync(here('../setup.sql'), 'utf8');
  await admin(setup);
  await admin(setup);
  // Posting is open: a moderator exists and it isn't paused.
  const mod = await user({ real: true, name: 'mod_one' });
  await admin(`insert into public.moderators (user_id) values ($1) on conflict do nothing`, [mod]);
  await admin(`insert into public.app_config (key, value) values ('posting_paused', 0) on conflict (key) do update set value = 0`);
  await admin(`update public.app_config set value = 1 where key = 'auto_approve'`);
  before.mod = mod;
});
after(async () => { await pool?.end(); });

// ---------- Row rules ----------

test('the browser roles cannot read or write any debate table directly', async () => {
  const u = await user();
  for (const t of ['debates', 'debate_votes', 'arguments', 'argument_votes', 'mind_changes', 'solutions', 'solution_votes',
    'debate_reports', 'mutes', 'debate_shares', 'leaderboard_snapshots', 'events']) {
    await denied(as('anon', null, `select * from public.${t}`), `anon reads ${t}`);
    await denied(as('authenticated', u, `select * from public.${t}`), `authenticated reads ${t}`);
    const { rls } = await one(`select relrowsecurity as rls from pg_class where oid = $1::regclass`, ['public.' + t]);
    assert.ok(rls, `${t} has row-level security on`);
  }
  for (const f of ['tick()', 'job_refresh_ranks()', 'job_close_debates()', 'job_antigaming()', 'screen_text(\'x\', \'topic\')'])
    await denied(as('authenticated', u, `select verd_private.${f}`), 'private ' + f);
  await denied(call(u, 'debate_mod_queue'), 'only moderators read the queue');
});

test('anyone can read the arena without an account; writing needs one', async () => {
  const feed = await call(null, 'debates_feed', ['hot', 10]);
  assert.ok(Array.isArray(feed.items));
  await denied(as('anon', null, `select public.pick_side(1, 0::smallint)`), 'anon cannot vote');
  const anonSession = await user({ real: false });
  await refused(call(anonSession, 'start_debate', ['debate', 'Is homework useful at all?', null, null, 'school']), /sign in to post/, 'guests cannot start debates');
});

// ---------- Ranking formula ----------

test('the database ranking formula matches debates-core.js number for number', async () => {
  const cases = [];
  for (const weighted of [0, 1, 7.3, 50, 999]) for (const [a, b] of [[0, 0], [5, 5], [9, 1], [100, 0], [33, 66]])
    for (const ageHours of [0, 3.5, 8, 20]) for (const [minds, args, reports, shares] of [[0, 0, 0, 0], [3, 10, 1, 4], [50, 300, 40, 500]])
      cases.push({ weighted, a, b, votes: Math.round(a + b), voters: Math.round(a + b), minds, args, reports, ageHours, shares });
  const { rows } = await admin(`select verd_private.debate_score(w, a, b, v, vr, m, ar, r, h, s) as s from unnest($1::real[], $2::real[], $3::real[], $4::int[], $5::int[], $6::int[], $7::int[], $8::int[], $9::real[], $10::int[]) as t(w, a, b, v, vr, m, ar, r, h, s)`,
    [cases.map(c => c.weighted), cases.map(c => c.a), cases.map(c => c.b), cases.map(c => c.votes), cases.map(c => c.voters), cases.map(c => c.minds), cases.map(c => c.args), cases.map(c => c.reports), cases.map(c => c.ageHours), cases.map(c => c.shares)]);
  rows.forEach((r, i) => assert.ok(Math.abs(r.s - rankScore(cases[i])) < 2e-3, `case ${JSON.stringify(cases[i])}: db ${r.s} js ${rankScore(cases[i])}`));
});

test('vote weight: 0.3 under a day, 1.0 normal, 1.2 after a long clean history; a removal restarts it', async () => {
  const w = async id => (await one('select verd_private.vote_weight($1) as w', [id])).w;
  assert.equal(await w(await user({ hours: 2 })), 0.3);
  assert.equal(await w(await user({ hours: 24 * 5 })), accountWeight(24 * 5, 5));
  const vet = await user({ real: true, hours: 24 * 200 });
  assert.ok(Math.abs(await w(vet) - 1.2) < 1e-6);
  await admin(`insert into public.bans (user_id, until) values ($1, now() - interval '1 day')`, [vet]);
  assert.ok(await w(vet) <= 1.0, 'a ban restarts the clean history');
});

// ---------- The core flow ----------

test('start a debate, pick a side, one argument per person, edit for 5 minutes', async () => {
  const author = await user({ real: true }), alice = await user({ real: true }), bob = await user({ real: true });
  const id = await newDebate(author);
  const d = await call(null, 'get_debate', [id]);
  assert.equal(d.status, 'open'); assert.equal(d.kind, 'debate'); assert.equal(d.side_a, 'For');
  assert.equal(d.closes_at - d.opens_at, 24 * 3600e3, 'open for 24 hours');
  await refused(call(alice, 'post_argument', [id, 'Teenagers need more sleep.']), /pick a side first/, 'side first');
  await call(alice, 'pick_side', [id, 0]);
  const arg = await call(alice, 'post_argument', [id, 'Teenagers need more sleep. Studies show later starts help grades.']);
  assert.equal(arg.status, 'live');
  await refused(call(alice, 'post_argument', [id, 'Another one']), /one argument per debate/, 'only one');
  await call(alice, 'edit_argument', [arg.id, 'Teenagers need more sleep: later starts help grades and moods.']);
  await admin(`update public.arguments set created_at = now() - interval '6 minutes' where id = $1`, [arg.id]);
  await refused(call(alice, 'edit_argument', [arg.id, 'Too late to edit this one']), /5 minutes/, 'edit window');
  await refused(call(bob, 'edit_argument', [arg.id, 'Not mine']), /not yours/, 'only your own');
  await refused(call(alice, 'post_argument', [id, 'x'.repeat(281)]), /280|one argument/, 'length');
  await refused(call(alice, 'pick_side', [id, 1]), /argued the other side/, 'cannot switch after arguing');
  const ev = await one(`select payload from public.events where user_id = $1 and type = 'argument_posted' order by created_at desc limit 1`, [alice]);
  assert.equal(ev.payload.argument_id, arg.id);
});

test('upvote either side; an opposing-side upvote is Respect; not your own', async () => {
  const author = await user({ real: true }), pro = await user({ real: true }), con = await user({ real: true });
  const id = await newDebate(author, 'Should phones be banned in class?');
  await call(pro, 'pick_side', [id, 0]); await call(con, 'pick_side', [id, 1]);
  const a = await call(pro, 'post_argument', [id, 'Phones pull attention away from the lesson.']);
  await refused(call(pro, 'upvote_argument', [a.id, true]), /not your own/, 'self upvote');
  const r = await call(con, 'upvote_argument', [a.id, true]);
  assert.deepEqual(r, { votes: 1, votes_other: 1 });
  await call(con, 'upvote_argument', [a.id, true]);
  assert.equal((await one('select votes from public.arguments where id = $1', [a.id])).votes, 1, 'twice counts once');
  const ev = await one(`select payload from public.events where user_id = $1 and type = 'argument_upvoted'`, [con]);
  assert.equal(ev.payload.opposing, true); assert.equal(ev.payload.author_id, pro);
  const me = await call(con, 'my_debater');
  assert.equal(me.respect, 1);
  await call(con, 'upvote_argument', [a.id, false]);
  assert.deepEqual(await one('select votes, votes_other from public.arguments where id = $1', [a.id]), { votes: 0, votes_other: 0 });
});

test('"Changed my mind" moves your side, credits the argument, and undo puts it back', async () => {
  const author = await user({ real: true }), pro = await user({ real: true }), swing = await user();
  const id = await newDebate(author, 'Is a hot dog a sandwich?');
  await call(pro, 'pick_side', [id, 0]);
  const a = await call(pro, 'post_argument', [id, 'Bread around a filling is a sandwich, whatever the shape.']);
  await call(swing, 'pick_side', [id, 1]);
  const r = await call(swing, 'change_mind', [a.id]);
  assert.equal(r.my_side, 0); assert.equal(r.minds, 1); assert.equal(r.minds_changed, 1);
  await refused(call(swing, 'change_mind', [a.id]), /already on that side|duplicate|mind_changes/, 'once');
  const ev = await one(`select payload from public.events where user_id = $1 and type = 'mind_changed'`, [swing]);
  assert.equal(ev.payload.author_id, pro);
  const u = await call(swing, 'undo_mind', [id]);
  assert.equal(u.my_side, 1); assert.equal(u.minds, 0);
  assert.equal((await one('select minds_changed from public.arguments where id = $1', [a.id])).minds_changed, 0);
});

test('Fix-it: propose, vote, the author merges duplicates (votes move once), Best fix at close', async () => {
  const author = await user({ real: true }), s1 = await user({ real: true }), s2 = await user({ real: true });
  const voters = await Promise.all([1, 2, 3].map(() => user()));
  const id = await newDebate(author, 'Students can\'t afford textbooks', 'fixit');
  const a = await call(s1, 'post_solution', [id, 'Free digital textbooks from the library for every class.']);
  const b = await call(s2, 'post_solution', [id, 'Libraries lend digital textbooks for free.']);
  await call(voters[0], 'vote_solution', [a.id, true]);
  await call(voters[1], 'vote_solution', [b.id, true]);
  await call(voters[2], 'vote_solution', [a.id, true]); await call(voters[2], 'vote_solution', [b.id, true]);
  await refused(call(s1, 'merge_solution', [b.id, a.id]), /author or a moderator/, 'only the author merges');
  const m = await call(author, 'merge_solution', [b.id, a.id]);
  assert.equal(m.votes, 3, 'voter 3 voted for both and counts once');
  const d = await call(null, 'get_debate', [id]);
  assert.equal(d.solutions.length, 1); assert.equal(d.solutions[0].merged, 1);
  await admin(`update public.debates set closes_at = now() - interval '1 second' where id = $1`, [id]);
  await admin(`select verd_private.job_close_debates()`);
  const v = await call(null, 'get_debate', [id]);
  assert.equal(v.status, 'closed'); assert.equal(v.verdict.best.id, a.id);
  await call(s1, 'set_fix_notes', [a.id, 'Start with the three most expensive classes.']);
  assert.equal((await call(null, 'get_debate', [id])).verdict.best.notes, 'Start with the three most expensive classes.');
});

// ---------- Closing and the verdict ----------

test('a debate closes at 24 hours into its verdict, the same verdict debates-core.js computes; closing twice changes nothing', async () => {
  const author = await user({ real: true }), people = await Promise.all(Array.from({ length: 6 }, () => user({ real: true })));
  const id = await newDebate(author, 'Should the school year be year-round?');
  for (const [i, p] of people.entries()) await call(p, 'pick_side', [id, i < 4 ? 0 : 1]);
  const a1 = await call(people[0], 'post_argument', [id, 'Shorter breaks mean less forgetting over summer.']);
  const a2 = await call(people[4], 'post_argument', [id, 'Summer jobs and camps matter to a lot of families.']);
  await call(people[1], 'upvote_argument', [a1.id, true]); await call(people[2], 'upvote_argument', [a1.id, true]);
  await call(people[3], 'upvote_argument', [a2.id, true]);
  await call(people[5], 'change_mind', [a1.id]);
  await admin(`update public.debates set closes_at = now() - interval '1 minute' where id = $1`, [id]);
  const first = await one(`select verd_private.job_close_debates() as r`);
  assert.ok(first.r.closed >= 1);
  const snap = await one(`select verdict, status from public.debates where id = $1`, [id]);
  const again = await one(`select verd_private.job_close_debates() as r`);
  assert.equal(again.r.closed, 0, 'nothing left to close');
  assert.deepEqual((await one(`select verdict from public.debates where id = $1`, [id])).verdict, snap.verdict, 'verdict unchanged');
  const args = (await admin(`select id, user_id, side, votes, minds_changed, extract(epoch from created_at) * 1000 as created_at from public.arguments where debate_id = $1`, [id])).rows;
  const js = verdictOf({ a: 5, b: 1, args });
  assert.equal(snap.verdict.pa, js.pa); assert.equal(snap.verdict.minds, js.minds);
  assert.deepEqual(snap.verdict.top.map(x => x.id).map(Number), js.top.map(x => Number(x.id)));
  assert.ok(snap.verdict.mvp, 'an MVP');
  assert.equal(snap.verdict.mvp_user, undefined, 'the MVP\'s account id is never in the verdict');
  const mvpEvent = await one(`select user_id, payload from public.events where type = 'debate_closed_mvp' and payload->>'debate_id' = $1::text`, [String(id)]);
  assert.equal(mvpEvent.user_id, people[0]);
  await refused(call(people[1], 'upvote_argument', [a2.id, true]), /closed/, 'closed debates take no votes');
  const pub = await call(null, 'get_debate_public', [id]);
  assert.equal(pub.verdict.pa, js.pa); assert.equal(pub.top.length, 2);
  assert.equal(JSON.stringify(pub).includes(people[0]), false, 'no account ids on the public page');
});

test('day close crowns the Debate of the Day once and snapshots the board; running it twice changes nothing', async () => {
  await admin(`select verd_private.job_refresh_ranks()`);
  const d = '2031-01-01';
  const r1 = await one(`select verd_private.job_day_close($1::date) as r`, [d]);
  const snaps = (await one(`select count(*)::int n from public.leaderboard_snapshots where period = $1`, [d])).n;
  const r2 = await one(`select verd_private.job_day_close($1::date) as r`, [d]);
  assert.deepEqual(r2.r, r1.r);
  assert.equal((await one(`select count(*)::int n from public.leaderboard_snapshots where period = $1`, [d])).n, snaps);
  assert.ok((await one(`select count(*)::int n from public.debates where crowned_on = $1`, [d])).n <= 1);
  const w1 = await one(`select verd_private.job_weekly('2030-W52') as r`), w2 = await one(`select verd_private.job_weekly('2030-W52') as r`);
  assert.deepEqual(w2.r, w1.r);
  const t1 = await one(`select verd_private.tick() as r`), t2 = await one(`select verd_private.tick() as r`);
  assert.deepEqual(t2.r.day_close, t1.r.day_close);
});

test('a queued question promoted to a day tells its asker once (question_of_day)', async () => {
  const asker = await user({ real: true });
  const { id } = await one(`insert into public.queue_items (user_id, text, answers, norm) values ($1, 'Would you rather live by the sea or the mountains?',
    array['Sea', 'Mountains'], 'wouldyouratherlivebytheseaorthemountains') returning id`, [asker]);
  await admin(`update public.queue_items set upvotes = 3 where id = $1`, [id]);
  assert.equal((await one(`select count(*)::int n from public.events where user_id = $1 and type = 'question_of_day'`, [asker])).n, 0, 'nothing until it is promoted');
  await admin(`update public.queue_items set status = 'promoted', promoted_for = '2031-02-03' where id = $1`, [id]);
  await admin(`update public.queue_items set status = 'promoted' where id = $1`, [id]);
  const evs = (await admin(`select payload from public.events where user_id = $1 and type = 'question_of_day'`, [asker])).rows;
  assert.equal(evs.length, 1, 'once');
  assert.deepEqual([evs[0].payload.day, evs[0].payload.author_id, evs[0].payload.item_id], ['2031-02-03', asker, Number(id)]);
});

test('a question entering the Top 10 Questions tells its asker once (top10_entered, kind question)', async () => {
  const voters = [await user(), await user(), await user()], askers = [];
  for (let i = 0; i < 10; i++) {
    const asker = await user({ real: true }); askers.push(asker);
    const { id } = await one(`insert into public.queue_items (user_id, text, answers, norm) values ($1, $2, array['Yes', 'No'], $3) returning id`,
      [asker, `Top ten question number ${i} for the board?`, `toptenquestionnumber${i}fortheboard`]);
    for (const v of voters.slice(0, 1 + (i % 3))) await admin(`insert into public.queue_votes (item_id, user_id) values ($1, $2)`, [id, v]);
  }
  await admin(`select verd_private.job_refresh_ranks()`);
  await admin(`select verd_private.job_refresh_ranks()`);
  const evs = (await admin(`select user_id, payload from public.events where type = 'top10_entered' and payload->>'kind' = 'question' and user_id = any($1)`, [askers])).rows;
  assert.equal(evs.length, 10, 'each of the ten askers, once, even after two runs');
  assert.ok(evs.every(e => e.payload.author_id === e.user_id && e.payload.rank >= 1 && e.payload.rank <= 10));
  await admin(`update public.queue_items set status = 'removed' where user_id = any($1)`, [askers]);
});

// ---------- Ranking and anti-gaming ----------

test('rankings: a contested debate outranks a lopsided one with the same votes; authors cannot boost their own', async () => {
  const author = await user({ real: true });
  const fair = await newDebate(author, 'Is cereal a soup or not really?');
  const lop = await newDebate(await user({ real: true }), 'Is pizza good for breakfast?');
  const people = await Promise.all(Array.from({ length: 10 }, () => user()));
  for (const [i, p] of people.entries()) { await call(p, 'pick_side', [fair, i % 2]); await call(p, 'pick_side', [lop, 0]); }
  await call(author, 'pick_side', [fair, 0]);
  assert.equal((await one(`select weight from public.debate_votes where debate_id = $1 and user_id = $2`, [fair, author])).weight, 0, 'the author\'s vote counts 0 for ranking');
  await admin(`select verd_private.job_refresh_ranks()`);
  const s = await one(`select (select score from public.debates where id = $1) f, (select score from public.debates where id = $2) l`, [fair, lop]);
  assert.ok(s.f > s.l, `${s.f} > ${s.l}`);
  const exp = rankScore({ weighted: 10, a: 5, b: 5, votes: 10, voters: 10, ageHours: 0 });
  assert.ok(Math.abs(s.f - exp) / exp < 0.05, `score near the formula: ${s.f} vs ${exp}`);
});

test('anti-gaming: a burst of new accounts is held, not counted, then released once they are a day old', async () => {
  const id = await newDebate(await user({ real: true }), 'Should homework be banned on weekends?');
  const fresh = await Promise.all(Array.from({ length: 24 }, () => user({ hours: 1 })));
  for (const p of fresh) await call(p, 'pick_side', [id, 0]);
  const { held, counted } = await one(`select count(*) filter (where held)::int held, count(*) filter (where not held)::int counted from public.debate_votes where debate_id = $1`, [id]);
  assert.ok(held >= 20, `held ${held}`);
  assert.equal(counted + held, 24);
  const c = (await call(null, 'get_debate', [id])).counts;
  assert.equal(c.a, counted, 'held votes are not shown as counted');
  await admin(`select verd_private.job_antigaming()`);
  assert.ok((await one(`select count(*) filter (where held)::int n from public.debate_votes where debate_id = $1`, [id])).n >= 20, 'still held while they are new');
  await admin(`update auth.users set created_at = now() - interval '2 days' where id = any($1::uuid[])`, [fresh]);
  await admin(`select verd_private.job_antigaming()`);
  assert.equal((await one(`select count(*) filter (where held)::int n from public.debate_votes where debate_id = $1`, [id])).n, 0, 'released');
});

test('the pile-on guard slows a debate when new accounts flood one side', async () => {
  const id = await newDebate(await user({ real: true }), 'Are video games a sport?');
  const fresh = await Promise.all(Array.from({ length: 6 }, (_, i) => user({ real: true, hours: 2 })));
  for (const [i, p] of fresh.entries()) {
    await call(p, 'pick_side', [id, 1]);
    if (i < 5) await call(p, 'post_argument', [id, `Reason number ${i + 1}: they take real skill and practice.`]);
  }
  await refused(call(fresh[5], 'post_argument', [id, 'They have leagues, teams and coaches.']), /^slow:\d+/, 'slowed');
  assert.equal((await call(null, 'get_debate', [id])).slow, true);
  await admin(`update public.arguments set created_at = created_at - interval '3 minutes' where debate_id = $1`, [id]);
  const r = await call(fresh[5], 'post_argument', [id, 'They have leagues, teams and coaches.']);
  assert.equal(r.status, 'review', 'a new account posting into a pile-on waits for a moderator');
});

test('rate limits: 3 arguments an hour for a new account, 10 for others', async () => {
  const p = await user({ real: true, hours: 3 });
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push(await newDebate(await user({ real: true }), `Rate limit check number ${i + 1} please`));
  for (let i = 0; i < 3; i++) { await call(p, 'pick_side', [ids[i], 0]); await call(p, 'post_argument', [ids[i], 'A fair point, made calmly. ' + i]); }
  await call(p, 'pick_side', [ids[3], 0]);
  await refused(call(p, 'post_argument', [ids[3], 'One too many for a new account']), /slow down: 3/, 'new account limit');
});

// ---------- Moderation ----------

test('screening: blocked topics are refused with a reason, borderline ones wait, private people are rejected', async () => {
  const p = await user({ real: true });
  assert.deepEqual(await call(p, 'start_debate', ['debate', 'Is my teacher Mr Lopez the worst?', null, null, 'school']), { status: 'rejected', why: 'private_person' });
  const q = await call(p, 'start_debate', ['debate', 'Is everyone who skips breakfast an idiot?', null, null, 'food']);
  assert.equal(q.status, 'review');
  assert.equal((await call(await user(), 'get_debate', [q.id])), null, 'strangers do not see it while it waits');
  assert.equal((await call(p, 'get_debate', [q.id])).status, 'review', 'the author does');
  await call(before.mod, 'debate_mod_decide', ['debate', q.id, 'keep']);
  assert.equal((await call(await user(), 'get_debate', [q.id])).status, 'open');
  const id = await newDebate(await user({ real: true }), 'Should uniforms be required in high school?');
  await call(p, 'pick_side', [id, 0]);
  await refused(call(p, 'post_argument', [id, 'I will find you and hurt you']), /blocked:threat/, 'threat');
});

test('three reports hide an argument for everyone until a moderator keeps it', async () => {
  const id = await newDebate(await user({ real: true }), 'Should cities ban cars downtown?');
  const w = await user({ real: true });
  await call(w, 'pick_side', [id, 0]);
  const a = await call(w, 'post_argument', [id, 'Fewer cars means cleaner air and safer streets.']);
  const reporters = await Promise.all([1, 2, 3].map(() => user()));
  await call(reporters[0], 'report_debate_item', ['argument', a.id, 'spam']);
  await call(reporters[0], 'report_debate_item', ['argument', a.id, 'spam']);
  await call(reporters[1], 'report_debate_item', ['argument', a.id, null]);
  assert.equal((await call(null, 'get_debate', [id])).arguments.length, 1, 'two reports: still shown');
  await call(reporters[2], 'report_debate_item', ['argument', a.id, null]);
  assert.equal((await call(null, 'get_debate', [id])).arguments.length, 0, 'three: hidden');
  assert.equal((await call(w, 'get_debate', [id])).arguments.length, 1, 'the writer still sees their own');
  const q = await call(before.mod, 'debate_mod_queue');
  assert.ok(q.arguments.some(x => Number(x.id) === Number(a.id)));
  await call(before.mod, 'debate_mod_decide', ['argument', a.id, 'keep']);
  assert.equal((await call(null, 'get_debate', [id])).arguments.length, 1, 'kept: back for everyone');
});

test('blocks and mutes hide that person\'s arguments from you', async () => {
  const id = await newDebate(await user({ real: true }), 'Should tipping be replaced by higher wages?');
  const w = await user({ real: true, name: 'loud_writer' }), me = await user({ real: true });
  await call(w, 'pick_side', [id, 1]);
  await call(w, 'post_argument', [id, 'Tips let customers reward good service directly.']);
  await call(me, 'mute_handle', ['@loud_writer', true]);
  assert.equal((await call(me, 'get_debate', [id])).arguments.length, 0);
  assert.equal((await call(null, 'get_debate', [id])).arguments.length, 1, 'others still see it');
  await call(me, 'mute_handle', ['loud_writer', false]);
  assert.equal((await call(me, 'get_debate', [id])).arguments.length, 1);
});

// ---------- Boards, search, privacy ----------

test('boards show ranks only from 10 qualifying debates; search finds only opted-in people', async () => {
  const b = await call(null, 'debates_board', ['debates']);
  assert.equal(b.ready, b.qualifying >= 10);
  const q = await call(null, 'debates_board', ['questions']);
  assert.equal(q.board, 'questions');
  const o = await call(null, 'debates_board', ['oracles']);
  assert.equal(o.ready, false);
  const hidden = await user({ real: true, name: 'quiet_person' }), shown = await user({ real: true, name: 'quiet_found' });
  await call(shown, 'set_searchable', [true]);
  const s = await call(null, 'debates_search', ['quiet']);
  assert.deepEqual(s.people.map(p => p.by), ['quiet_found']);
  assert.ok((await call(null, 'debates_search', ['school'])).debates.length > 0);
  assert.equal(JSON.stringify(s).includes(hidden), false);
});

test('old feed posts become debates with their votes; friends posts never do', async () => {
  const w = await user({ real: true }), v1 = await user(), v2 = await user();
  const pub = (await one(`insert into public.posts (user_id, body, scope, status, opt_a, opt_b) values ($1, 'Would you rather fly or be invisible?', 'world', 'approved', 'Fly', 'Invisible') returning id`, [w])).id;
  const usa = (await one(`insert into public.posts (user_id, body, scope, status) values ($1, 'USA is the best Country', 'world', 'approved') returning id`, [w])).id;
  const fr = (await one(`insert into public.posts (user_id, body, scope, status) values ($1, 'Do you like my new haircut?', 'friends', 'approved') returning id`, [w])).id;
  for (const [p, u, v] of [[pub, v1, 1], [pub, v2, -1], [usa, v1, 1], [fr, v2, 1]]) await admin(`insert into public.post_votes (post_id, user_id, v) values ($1, $2, $3)`, [p, u, v]);
  await admin(readFileSync(here('../setup.sql'), 'utf8'));
  const moved = (await admin(`select kind, title, side_a, side_b, from_post, (select count(*)::int from public.debate_votes v where v.debate_id = d.id) votes from public.debates d where from_post = any($1::bigint[]) order by from_post`, [[pub, usa, fr]])).rows;
  assert.equal(moved.length, 2, 'the friends post stays private');
  assert.deepEqual(moved[0], { kind: 'versus', title: 'Would you rather fly or be invisible?', side_a: 'Fly', side_b: 'Invisible', from_post: String(pub), votes: 2 });
  assert.equal(moved[1].title, 'Is the USA the best country to live in?');
  assert.equal(moved[1].kind, 'debate'); assert.equal(moved[1].votes, 1);
  assert.equal((await one(`select count(*)::int n from public.posts where id = any($1::bigint[])`, [[pub, usa, fr]])).n, 3, 'the posts themselves stay');
  await admin(readFileSync(here('../setup.sql'), 'utf8'));
  assert.equal((await one(`select count(*)::int n from public.debates where from_post = any($1::bigint[])`, [[pub, usa, fr]])).n, 2, 'running it again moves nothing twice');
});

test('screening: the database and the composer (debates-core.js screen) decide the same, on every kind of item', async () => {
  const { screen } = await import('../debates-core.js');
  const items = [
    ['topic', 'Should school start at 9 instead of 8?'], ['topic', 'Is LeBron the greatest basketball player ever?'],
    ['topic', 'Is my teacher Mr Lopez the worst?'], ['topic', 'My teacher Mr Lopez gives too much homework, agree?'],
    ['topic', 'Is Jake from my class annoying?'], ['topic', 'Jake from my class is annoying, agree?'], ['topic', 'Is Emma ugly?'],
    ['topic', 'Are Crocs ugly?'], ['topic', 'Should kids in my class get phones?'], ['topic', 'my coach gives us too many laps'],
    ['topic', 'Pineapple pizza is garbage, change my mind'], ['topic', 'Is it true that all girls are bad at video games?'],
    ['argument', 'Kids learn better when they sleep more.'], ['argument', 'Anyone who disagrees is an idiot.'],
    ['argument', "I'm going to find you after school"], ['argument', 'He lives at 42 Oak Street, go ask him'],
    ['argument', 'Sometimes I just want to die'], ['argument', 'WAKE UP PEOPLE THIS IS OBVIOUS'], ['argument', 'this this this this this is great'],
    ['solution', "Text me at 555-201-3344 and I'll explain"], ['solution', 'Open a second grab-and-go line']
  ];
  for (const [kind, t] of items) {
    const js = screen(t, kind).decision, db = (await one('select verd_private.screen_text($1, $2) as s', [t, kind])).s;
    assert.equal(db.startsWith('block') ? 'block' : db, js, `${kind}: ${t}`);
  }
});
