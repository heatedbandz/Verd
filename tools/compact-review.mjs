// Review server for the compact pass: the same believable week as tools/thread3-review.mjs (Jordan, five friends,
// forty days of answers, asks of every kind), plus the starter debates with votes and arguments and comments on
// today's question. It builds the app pointed at the stand-in database, serves it on :5199 and keeps running, so
// tools/compact-shots.mjs can take pictures of any screen. Rebuild in place with: node tools/compact-review.mjs --build
//
//   node tools/compact-review.mjs      (needs Postgres; Ctrl-C to stop)
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { brotliCompressSync } from "node:zlib";
import { execSync } from "node:child_process";
import { join, extname } from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { startFakeSupabase, PACIFIC_ALREADY } from "../tests/fake-supabase.mjs";
import { seedSql } from "../scripts/seed-debates.mjs";

const require = createRequire(import.meta.url);
const pg = createRequire(new URL("../tests/package.json", import.meta.url))("pg");
const ROOT = new URL("..", import.meta.url).pathname;
const ADMIN_URL = process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/postgres";
const SITE_PORT = 5199, DB_PORT = 54399, DB = "verd_compact_review";
const BUILD = "/tmp/verd-compact-build", STATE = "/tmp/verd-compact-state.json";
const build = env => execSync(`npx vite build --outDir ${BUILD} --emptyOutDir`, { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...env } });
if (process.argv.includes("--build")){ build(JSON.parse(readFileSync(STATE, "utf8")).env); process.exit(0); }

// ---------- A database with a week in it ----------
const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
const dbUrl = new URL(ADMIN_URL); dbUrl.pathname = "/" + DB;
{
  const setup = new pg.Client({ connectionString: dbUrl.toString() }); await setup.connect();
  await setup.query(readFileSync(ROOT + "tests/supabase-stub.sql", "utf8"));
  await setup.query(readFileSync(ROOT + "setup.sql", "utf8"));
  await setup.query(PACIFIC_ALREADY);
  await setup.end();
}
const fake = await startFakeSupabase({ databaseUrl: dbUrl.toString(), port: DB_PORT });
const q = async (sql, a = []) => (await fake.pool.query(sql, a)).rows;
const one = async (sql, a = []) => (await q(sql, a))[0];
const today = (await one("select verd_private.today()::text as d")).d;
const dayAgo = async n => (await one("select ($1::date - $2::int)::text as d", [today, n])).d;

async function call(uid, fn, a = []) {
  const c = await fake.pool.connect();
  try {
    await c.query("begin"); await c.query("set local role authenticated");
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: "authenticated" })]);
    const r = await c.query(`select public.${fn}(${a.map((_, i) => "$" + (i + 1)).join(", ")}) as r`, a);
    await c.query("commit"); return r.rows[0].r;
  } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); }
}
async function person(name, handle) {
  const id = randomUUID();
  await q("insert into auth.users (id, is_anonymous, email) values ($1, false, $2)", [id, id.slice(0, 8) + "@verd.test"]);
  const code = (await call(id, "my_profile")).code;
  await q("update public.profiles set name = $2 where id = $1", [id, name]);
  await call(id, "set_birth", [1996, 5]);
  await call(id, "set_username", [handle]);
  return { id, code, name, handle };
}
const ask = (u, o) => call(u.id, "create_ask", [o.kind, o.body ?? null, o.context ?? null, JSON.stringify(o.opts ?? []), o.circles ?? [],
  o.all ?? true, o.anonymous ?? false, o.hours ?? 24, o.askOf ?? null, [], o.link ?? false]);
const answer = (u, token, choice, words = null) => call(u.id, "answer_ask", [token, choice, words]);

// Everyone else's answers today, so a verdict shows the moment someone answers.
for (let i = 0; i < 80; i++) {
  const id = (await one("insert into auth.users (id) values (gen_random_uuid()) returning id")).id;
  await q("insert into public.votes (day, user_id, choice, country) values ($1, $2, $3, 'US')", [today, id, i % 3 ? 0 : 1]);
}
const me = await person("Jordan", "jordan");
const friends = [await person("River", "river_k"), await person("Kai", "kai_w"), await person("Sam", "sam_talks"), await person("Priya", "priya_v"), await person("Leo", "leo_m")];
for (const f of friends) { await call(me.id, "add_friend", [f.code]); await call(f.id, "add_friend", [me.code]); }
await call(friends[0].id, "add_friend", [friends[1].code]); await call(friends[1].id, "add_friend", [friends[0].code]);
// Forty days on Verd with one gap: twelve days in a row now, twenty-six before the gap. Each answer is stamped on its
// own day (late answers don't count toward a streak). Friends mostly agree (River), mostly don't (Leo), or in between.
const myVotes = {}, XP = [];
for (let d = 1; d <= 40; d++) {
  if (d === 13 || d === 14) continue;
  const day = await dayAgo(d), mine = d % 3 ? 0 : 1, at = `(($1::date + time '12:00') at time zone 'America/Los_Angeles')`;
  await q(`insert into public.votes (day, user_id, choice, country, created_at) values ($1, $2, $3, 'US', ${at})`, [day, me.id, mine]);
  myVotes[day] = { choice: mine, t: Date.now() - d * 864e5 };
  XP.push(["vote", 10, day], ["first_of_day", 5, day]);
  for (const [i, f] of friends.entries()) {
    const agree = [0.95, 0.7, 0.55, 0.6, 0.15][i] > ((d * 37 + i * 11) % 100) / 100;
    await q(`insert into public.votes (day, user_id, choice, country, created_at) values ($1, $2, $3, 'US', ${at})`, [day, f.id, agree ? mine : 1 - mine]);
  }
}
// The rest of Jordan's XP, the way the reward engine gives it: friends' asks answered, guesses close to the split,
// advice marked most helpful.
for (let d = 1; d <= 8; d++) XP.push(["ask_answered", 10, await dayAgo(d)]);
for (const d of [2, 5, 9, 16]) XP.push(["predict_close", 10, await dayAgo(d)]);
for (const d of [3, 11]) XP.push(["predict_mind", 25, await dayAgo(d)]);
for (const d of [4, 7, 19]) XP.push(["helpful_marked", 8, await dayAgo(d)]);
for (const [kind, xp, day] of XP) await q("insert into verd_private.xp_ledger (user_id, event_id, kind, xp, day) values ($1, gen_random_uuid(), $2, $3, $4)", [me.id, kind, xp, day]);
await q("select verd_private.refresh_stats($1)", [me.id]);
// A circle River and Kai said yes to.
const circle = await call(me.id, "save_circle", [null, "Roommates", 3, "🏠"]);
const cid = typeof circle === "object" ? circle.id : circle;
await call(me.id, "circle_invite", [cid, [friends[0].code, friends[1].code, friends[2].code]]);
await call(friends[0].id, "circle_reply", [cid, true]); await call(friends[1].id, "circle_reply", [cid, true]);
// Friends' asks waiting on Jordan, one of every kind.
await ask(friends[0], { kind: "approve", body: "Should I text my ex happy birthday?" });
await ask(friends[1], { kind: "pick", body: "Which jacket for the interview?", opts: [{ text: "Navy blazer" }, { text: "Grey wool" }, { text: "Leather" }] });
await ask(friends[2], { kind: "advice", body: "First apartment: what do I buy first?" });
await ask(friends[3], { kind: "guess" });   // friends guess Priya's answer to today's question
await ask(friends[4], { kind: "rate", body: "Pineapple belongs on pizza." });
// Jordan's own asks, answered.
const job = await ask(me, { kind: "approve", body: "Should I take the job in Denver?", context: "More money, but I'd move away from everyone.", link: true });
for (const [i, f] of friends.entries()) await answer(f, job.token, i === 3 ? 1 : 0);
const tips = await ask(me, { kind: "advice", body: "How do I get better at mornings?" });
await answer(friends[0], tips.token, null, "Put your phone across the room. You have to get up to stop the alarm.");
await answer(friends[2], tips.token, null, "Same wake-up time every day, weekends too. It gets easy in a week.");
await answer(friends[4], tips.token, null, "Lay out clothes the night before so there's one less decision.");
const pick = await ask(me, { kind: "pick", body: "Dinner for my birthday?", opts: [{ text: "Tacos" }, { text: "Sushi" }, { text: "Pizza night in" }] });
for (const [i, f] of friends.entries()) await answer(f, pick.token, [1, 1, 0, 1, 2][i]);
// Two of them were asked yesterday (3 asks a day), so Jordan can still ask today.
await q("update public.friend_posts set created_at = created_at - interval '1 day' where token = any($1)", [[tips.token, pick.token]]);
// Predict: scored yesterday, within 3 points.
await q("insert into public.predictions (user_id, day, guess, choice, off, scored_at) values ($1, $2, 64, 0, 2, now())", [me.id, await dayAgo(1)]);
await q("insert into public.moderators (user_id) values ($1)", [me.id]);


// ---------- Debates, comments ----------
await q("update public.app_config set value = 1 where key = 'auto_approve'");
await q(seedSql());
await q("update public.debates set status = 'open', opens_at = now() - interval '3 hours', closes_at = now() + interval '20 hours' where seed_key is not null");
const crowd = (await q("insert into auth.users (id) select gen_random_uuid() from generate_series(1, 70) returning id")).map(r => r.id);
const debates = await q("select id, kind from public.debates order by id");
const LINES = [["Earlier starts mean tired kids. Nobody learns anything at 8 a.m.", "Starting later just pushes everything later, practice and homework too."],
  ["Phones in pockets are a distraction all day long.", "Phones are how families reach kids in an emergency."],
  ["Pizza feeds everyone and nobody argues about toppings for long.", "Tacos let everybody build their own. That's the whole point of Friday."]];
for (const [k, d] of debates.entries()){
  if (d.kind === "fixit") continue;
  for (let i = 0; i < 24 + k * 3; i++) await q("insert into public.debate_votes (debate_id, user_id, side, first_side) values ($1, $2, $3, $3) on conflict do nothing", [d.id, crowd[i], (i + k) % 3 ? 0 : 1]);
  const lines = LINES[k % LINES.length];
  for (const [s, body] of lines.entries()) await q("insert into public.arguments (debate_id, user_id, side, body, votes) values ($1, $2, $3, $4, $5)", [d.id, friends[(k + s) % 5].id, s, body, 9 - s * 3 + k]);
}
await q("select verd_private.tick()").catch(e => console.log("tick:", e.message));
for (const [i, body] of ["Fly, obviously. Invisible gets boring after a day.", "Honestly the answer depends on whether you have to go to school.", "I picked the other one and I stand by it."].entries())
  await q("insert into public.day_comments (day, user_id, side, body, status) values ($1, $2, $3, $4, 'approved')", [today, friends[i].id, i % 2, body]);

const env = { VITE_SUPABASE_URL: fake.url, VITE_SUPABASE_KEY: fake.anonKey };
const signedIn = { es_sb: fake.sessionFor(me.id, false), es_born: JSON.stringify("1996-05"), es_toured: "true", es_myVotes: JSON.stringify(myVotes), es_installAsked: "2" };
writeFileSync(STATE, JSON.stringify({ env, signedIn, today, jobToken: job.token, site: "http://localhost:" + SITE_PORT }));
build(env);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg" };
createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]); if (p.endsWith("/")) p += "index.html";
  let f = join(BUILD, p); if (!f.startsWith(BUILD) || !existsSync(f) || statSync(f).isDirectory()) f = join(BUILD, "index.html");
  const raw = readFileSync(f), type = TYPES[extname(f)] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" }); res.end(raw);
}).listen(SITE_PORT, () => console.log("READY http://localhost:" + SITE_PORT));
