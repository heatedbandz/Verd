// Screenshots for review (JPEG, to keep the repository small): every Thread 1 page at 375, 768 and 1440 wide, in the dark and light system themes (Verd is
// navy in both by design), with Reduce Motion on. The app runs against a throwaway local database (the real
// setup.sql behind tests/fake-supabase.mjs) seeded with test answers, so the numbers on screen are real counts of
// that test data, never made up by the page.
//
//   node tools/screens.mjs [folder=docs/review-after/thread-1]     (needs Postgres and Playwright)
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import pg from "../tests/node_modules/pg/lib/index.js";
import { startFakeSupabase, PACIFIC_ALREADY } from "../tests/fake-supabase.mjs";
import { serveSite, pointAt } from "../tests/serve.mjs";

const require = createRequire(new URL("../tests/", import.meta.url));
const { chromium } = require("playwright");
const ROOT = new URL("..", import.meta.url);
const OUT = new URL((process.argv[2] || "docs/review-after/thread-1").replace(/\/?$/, "/"), ROOT);
const ADMIN_URL = process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/postgres", DB = "verd_screens";
const SIZES = [[375, 812], [768, 1024], [1440, 900]];

const root = new pg.Client({ connectionString: ADMIN_URL }); await root.connect();
await root.query(`drop database if exists ${DB} with (force)`); await root.query(`create database ${DB}`); await root.end();
const url = new URL(ADMIN_URL); url.pathname = "/" + DB;
const setup = new pg.Pool({ connectionString: url.toString() });
await setup.query(readFileSync(new URL("tests/supabase-stub.sql", ROOT), "utf8"));
await setup.query(readFileSync(new URL("setup.sql", ROOT), "utf8"));
await setup.query(PACIFIC_ALREADY);
const today = (await setup.query("select verd_private.today()::text as d")).rows[0].d;
// Test answers: 61 today and 84 on each of the last few days, split unevenly, from test accounts.
await setup.query("insert into auth.users (id) select gen_random_uuid() from generate_series(1, 120)");
const ids = (await setup.query("select id from auth.users")).rows.map(r => r.id);
for (let k = 0; k <= 4; k++) for (let i = 0; i < (k ? 84 : 61); i++)
  await setup.query("insert into public.votes (day, user_id, choice, country) values ($1::date - $2::int, $3, $4, 'US')", [today, k, ids[i], (i * (k + 3)) % 5 < 3 ? 0 : 1]);
for (const [q, a, up] of [["Would you rather be a lighthouse keeper or a night train conductor?", ["Lighthouse", "Night train"], 7], ["Should cities ban cars from their centres?", null, 4], ["Is it okay to text someone happy birthday instead of calling?", null, 2]]){
  const it = (await setup.query("insert into public.queue_items (user_id, text, answers, topic, norm) values ($1, $2, $3, 'takes', $4) returning id", [ids[100 + up], q, a || ["Yes", "No"], q.toLowerCase().replace(/[^a-z0-9]/g, "")])).rows[0].id;
  for (let i = 0; i < up; i++) await setup.query("insert into public.queue_votes (item_id, user_id) values ($1, $2)", [it, ids[i]]);
}
await setup.end();

const fake = await startFakeSupabase({ databaseUrl: url.toString(), port: 54390 });
const site = await serveSite(8390, (p, body) => p === "/api.js" ? Buffer.from(pointAt(body.toString(), fake.url, fake.anonKey)) : body);
const browser = await chromium.launch();
mkdirSync(OUT, { recursive: true });
const shots = [];
const ready = p => p.waitForFunction(() => document.querySelectorAll("#navItems .nav-item").length, null, { timeout: 15000 });
async function shot(p, name){ await p.waitForTimeout(500); await p.screenshot({ path: new URL(name + ".jpg", OUT).pathname, type: "jpeg", quality: 82 }); shots.push(name); }

for (const scheme of ["dark", "light"]){
  for (const [w, h] of SIZES){
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, reducedMotion: "reduce", serviceWorkers: "block" });
    await ctx.addInitScript(() => { if (!sessionStorage.getItem("seeded")){ localStorage.setItem("es_toured", "true"); localStorage.setItem("es_saveOff", "999999"); sessionStorage.setItem("seeded", "1"); } });
    const p = await ctx.newPage(), tag = w + "-" + scheme;
    await p.goto("http://localhost:8390/"); await ready(p);
    await shot(p, tag + "-1-today");
    if (scheme === "light" && w !== 375){ await ctx.close(); continue; }   // light: Today and its verdict hold the same way
    await p.click("#answers .ans >> nth=0");
    await p.waitForFunction(() => ["verdict", "early-pct", "early"].includes(document.querySelector("#qcard").dataset.state), null, { timeout: 10000 });
    await shot(p, tag + "-2-verdict");
    if (scheme === "light"){ await ctx.close(); continue; }
    for (const [path, name] of [["/me", "3-me"], ["/settings", "4-settings"], ["/archive", "5-past-verdicts"], ["/queue", "6-ask-the-world"], ["/privacy", "7-privacy"]]){
      await p.goto("http://localhost:8390" + path);
      if (path !== "/privacy") await ready(p);
      await shot(p, tag + "-" + name);
    }
    await ctx.close();
  }
}
await browser.close(); site.close(); await fake.close();
writeFileSync(new URL("README.md", OUT), `# Thread 1 screenshots

Taken ${new Date().toISOString().slice(0, 10)} by \`node tools/screens.mjs\`: 375, 768 and 1440 wide, Reduce Motion on, against a throwaway
local database (the real \`setup.sql\`) holding test answers: 61 today before the screenshot's own, 84 on each earlier day,
and three test questions in the queue. Every number on screen is the database's count of that test data.

Verd is navy in both system themes by design (the light theme is opt-in, for Thread 3), so the light-theme shots
(\`*-light-*\`) show the layout holding when the phone or computer is set to light.

${shots.map(s => "- `" + s + ".jpg`").join("\n")}
`);
console.log(shots.length + " screenshots in " + OUT.pathname);
