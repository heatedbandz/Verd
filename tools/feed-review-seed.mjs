// Posts for the feed review (tools/compact-review.mjs must be running): a believable day of people's questions in
// every tab (World, the US, California, Los Angeles, and Jordan's friends), with answers and comments, so
// tools/open-probe.mjs and the screenshots show a real feed.   node tools/feed-review-seed.mjs
import { createRequire } from "node:module";
const pg = createRequire(new URL("../tests/package.json", import.meta.url))("pg");
const db = new pg.Client({ connectionString: "postgres://postgres:postgres@localhost:5432/verd_compact_review" }); await db.connect();
const q = async (s, a = []) => (await db.query(s, a)).rows;
const ppl = Object.fromEntries((await q("select name, id from public.profiles")).map(r => [r.name, r.id]));
const others = [];
for (let i = 0; i < 24; i++){ const r = await q("insert into auth.users (id, is_anonymous, email) values (gen_random_uuid(), false, 'feed' || $1 || '@verd.test') on conflict do nothing returning id", [i]); if (r[0]) others.push(r[0].id); }
if (!others.length) others.push(...(await q("select id from auth.users where email like 'feed%'")).map(r => r.id));
await q("delete from public.posts where user_id in (select id from auth.users where email like 'feed%') or user_id = any($1)", [Object.values(ppl)]);
const POSTS = [
  ["world", "Is it rude to wear headphones while someone's talking to you?", null, null, 40, 0.62, ["Depends if it's one ear", "Literally the worst", "I do this and I'm sorry"]],
  ["friends", "Should I dye my hair blue before the trip?", "Do it", "Don't", 6, 0.8, ["DO IT", "blue is so you"], "Sam"],
  ["world", "Would you rather have unlimited flights or unlimited food?", "Flights", "Food", 55, 0.44, ["food obviously", "flights and eat everywhere"]],
  ["city", "Best taco spot in LA is a truck, not a restaurant.", "Truck", "Restaurant", 18, 0.83, ["Leo's on La Brea, done"]],
  ["world", "Pineapple on pizza is fine.", null, null, 70, 0.51, ["it's a fruit, it's fine", "never in my house", "with jalapeño it's elite"]],
  ["state", "Is In-N-Out overrated?", "Overrated", "Deserved", 22, 0.36, []],
  ["friends", "Movie night Friday: horror or comedy?", "Horror", "Comedy", 5, 0.4, ["comedy, I can't sleep after horror"], "Priya"],
  ["country", "Should the school year be year-round?", null, null, 30, 0.3, ["summer is sacred"]],
  ["world", "Texting back right away: green flag or try-hard?", "Green flag", "Try-hard", 33, 0.7, ["green flag every time"]],
  ["city", "Is the Metro actually usable now?", null, null, 12, 0.42, []],
  ["world", "Would you live without your phone for a year for $50k?", "Easy", "No way", 48, 0.58, ["I'd go insane by week two", "easiest money ever"]]
];
let mins = 4;
for (const [scope, body, a, b, votes, yesShare, comments, by] of POSTS){
  const author = by ? ppl[by] : others[Math.floor(Math.random() * others.length)];
  const [p] = await q(`insert into public.posts (user_id, body, scope, country, state, city, status, opt_a, opt_b, created_at)
    values ($1, $2, $3, 'US', verd_private.place('California'), verd_private.place('Los Angeles'), 'approved', $4, $5, now() - make_interval(mins => $6)) returning id`, [author, body, scope, a, b, mins]);
  mins += 7 + Math.floor(Math.random() * 30);
  const voters = scope === "friends" ? Object.entries(ppl).filter(([n]) => n !== "Jordan" && n !== by).map(([, id]) => id) : others;
  for (let i = 0; i < Math.min(votes, voters.length); i++) await q("insert into public.post_votes (post_id, user_id, v) values ($1, $2, $3) on conflict do nothing", [p.id, voters[i], i < votes * yesShare ? 1 : -1]);
  let k = 0;
  for (const c of comments) await q("insert into public.comments (post_id, user_id, body, side, status, created_at) values ($1, $2, $3, $4, 'approved', now() - make_interval(mins => $5))", [p.id, voters[k++ % voters.length], c, k % 2, 30 - k]);
}
console.log("seeded", POSTS.length, "posts");
await db.end();
