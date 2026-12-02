// The first 15 debates in the arena: 6 Debates, 4 Versus and 5 Fix-it issues across Verd's topics, written by Verd
// (no author), in plain two-sided wording. Five open at once, five at the next midnight Pacific, five the night after.
// Safe to run twice: each has a seed_key, and one already there is left as it is (votes and all).
//
//   node scripts/seed-debates.mjs --sql        prints the SQL, to paste into Supabase > SQL Editor
//   DATABASE_URL=postgres://... node scripts/seed-debates.mjs     runs it (needs the tests' pg: cd tests && npm ci)
//
// Rules the wording follows: no slang that needs decoding, nothing that attacks a group of people, nothing that is
// only there to start a fight, nothing about a private person. tests/seed-debates.test.mjs screens every line with
// the same screening the app uses.
import { fileURLToPath } from "node:url";

export const SEEDS = [
  // [key, kind, topic, title, side_a, side_b, wave]
  ["s01-school-start", "debate", "school", "Should school start at 9 a.m. instead of 8?", "For", "Against", 0],
  ["s02-phones-class", "debate", "tech", "Should phones be put away for the whole school day?", "For", "Against", 0],
  ["s03-textbooks", "fixit", "school", "Students can't afford their textbooks", null, null, 0],
  ["s04-pizza-tacos", "versus", "food", "Pizza or tacos: which is the better Friday dinner?", "Pizza", "Tacos", 0],
  ["s05-athletes-paid", "debate", "sports", "Should college athletes be paid a salary?", "For", "Against", 0],
  ["s06-rent-buy", "debate", "money", "Is renting a home smarter than buying one?", "For", "Against", 1],
  ["s07-early-late", "versus", "life", "Early bird or night owl: who gets more done?", "Early bird", "Night owl", 1],
  ["s08-lonely-city", "fixit", "life", "People feel lonely after moving to a new city", null, null, 1],
  ["s09-streaming", "debate", "music", "Is streaming better for musicians than selling albums?", "For", "Against", 1],
  ["s10-saving", "fixit", "money", "Young people find it hard to start saving money", null, null, 1],
  ["s11-ai-jobs", "debate", "future", "Will AI create more jobs than it replaces?", "Yes", "No", 2],
  ["s12-sneakers-boots", "versus", "style", "Sneakers or boots for everyday wear?", "Sneakers", "Boots", 2],
  ["s13-group-chats", "fixit", "tech", "Busy group chats bury the messages that matter", null, null, 2],
  ["s14-past-future", "versus", "rather", "Would you rather visit the past or the future?", "The past", "The future", 2],
  ["s15-transit", "fixit", "future", "Buses and trains are too slow for people to give up their cars", null, null, 2]
];

const q = v => v == null ? "null" : "'" + String(v).replace(/'/g, "''") + "'";
export function seedSql(){
  const rows = SEEDS.map(([key, kind, topic, title, a, b, wave]) =>
    `  (${q(key)}, ${q(kind)}, ${q(topic)}, ${q(title)}, ${q(a)}, ${q(b)}, ${wave})`).join(",\n");
  return `-- Verd: the first 15 debates (scripts/seed-debates.mjs). Safe to run twice.
with seed (seed_key, kind, topic, title, side_a, side_b, wave) as (values
${rows}
), opens as (
  select s.*, case when s.wave = 0 then now()
                   else verd_private.next_day_at(now()) + make_interval(days => s.wave - 1) end as at
    from seed s
)
insert into public.debates (seed_key, kind, topic, title, side_a, side_b, status, opens_at, closes_at)
select seed_key, kind, topic, title, side_a, side_b, case when wave = 0 then 'open' else 'scheduled' end,
       at, at + make_interval(hours => coalesce(verd_private.cfg('debate_hours'), 24))
  from opens
on conflict (seed_key) do nothing;
select count(*) || ' seed debates in the arena (' || count(*) filter (where status = 'open') || ' open now, '
       || count(*) filter (where status = 'scheduled') || ' scheduled)' as result
  from public.debates where seed_key is not null;
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)){
  if (process.argv.includes("--sql") || !process.env.DATABASE_URL){ process.stdout.write(seedSql()); }
  else {
    const { default: pg } = await import("../tests/node_modules/pg/lib/index.js");
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await c.connect();
    const r = await c.query(seedSql());
    console.log([].concat(r).pop().rows[0].result);
    await c.end();
  }
}
