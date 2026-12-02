// Screenshots for review (JPEG, to keep the repository small), at 375, 768 and 1440 wide with Reduce Motion on:
//   Today: a first visit (cold), the end of the page before answering, after the vote, the end of the page after
//   answering, a return visit painted from what the phone kept (cached), and the database out of reach (offline error).
//   Me: as a guest who has answered, empty (a first visit straight to Me), and signed in.
//   Settings, Past verdicts, the queue flow (the list, the form, your question's status after sending), Privacy.
//   Today and its verdict again in the light system theme (Verd is navy in both by design).
// The app runs against a throwaway local database (the real setup.sql behind tests/fake-supabase.mjs, whose Google
// is a test stand-in) seeded with test answers, so the numbers on screen are real counts of that test data, never
// made up by the page.
//
//   node tools/screens.mjs [folder=docs/review-after/thread-1]     (needs Postgres and Playwright)
import { readFileSync, mkdirSync, writeFileSync, readdirSync, rmSync } from "node:fs";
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
// One question each width sends to the queue (each from its own guest).
const ASKS = { 375: ["Would you rather live by the sea or in the mountains?", "The sea", "The mountains"],
  768: ["Would you rather have a garden or a balcony?", "A garden", "A balcony"], 1440: ["Should museums be free to get into?", "Free", "Charge"] };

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
const SITE = "http://localhost:8390", DBURL = fake.url.replace(/\/$/, "") + "/**";
const browser = await chromium.launch();
mkdirSync(OUT, { recursive: true });
for (const f of readdirSync(OUT)) if (f.endsWith(".jpg")) rmSync(new URL(f, OUT));
const shots = [];
const ready = p => p.waitForFunction(() => document.querySelectorAll("#navItems .nav-item").length, null, { timeout: 15000 });
const mounted = (p, view) => p.waitForSelector('[data-view="' + view + '"][data-mounted] .page-head h1', { timeout: 15000 });
async function shot(p, name){ await p.waitForTimeout(500); await p.screenshot({ path: new URL(name + ".jpg", OUT).pathname, type: "jpeg", quality: 82 }); shots.push(name); }
async function context(w, h, scheme, init = {}){
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, reducedMotion: "reduce", serviceWorkers: "block" });
  // Seen the tour, the save-your-streak card put off (so neither covers a screenshot), and old enough to sign in.
  await ctx.addInitScript(init => { if (!sessionStorage.getItem("seeded")){ for (const [k, v] of Object.entries(init)) localStorage.setItem(k, v); sessionStorage.setItem("seeded", "1"); } },
    { es_toured: "true", es_saveOff: "999999", es_born: '"1999-04"', ...init });
  return ctx;
}
// The end of Today: scrolled until its last card is at the bottom of the screen.
async function toEnd(p){ await p.waitForSelector("#today .tcard-end", { timeout: 10000 }); await p.evaluate(() => document.querySelector("#today .tcard-end").scrollIntoView({ block: "end" })); }

for (const [w, h] of SIZES){
  const tag = w + "-dark-";
  let ctx = await context(w, h, "dark"), p = await ctx.newPage();
  // Today, a first visit.
  await p.goto(SITE + "/"); await ready(p);
  await shot(p, tag + "01-today-cold");
  await toEnd(p); await shot(p, tag + "02-today-end-not-answered");
  await p.evaluate(() => scrollTo(0, 0));
  await p.click("#answers .ans >> nth=0");
  await p.waitForFunction(() => ["verdict", "early-pct", "early"].includes(document.querySelector("#qcard").dataset.state), null, { timeout: 10000 });
  await shot(p, tag + "03-today-after-vote");
  await p.waitForSelector("#today .tcard-end .countdown", { timeout: 10000 });
  await toEnd(p); await shot(p, tag + "04-today-end-answered");
  // A return visit with the database slow to answer: what shows is what this phone kept.
  await p.route(DBURL, async r => { await new Promise(res => setTimeout(res, 4000)); await r.continue().catch(() => {}); });
  await p.reload(); await ready(p); await p.evaluate(() => scrollTo(0, 0));
  await shot(p, tag + "05-today-cached");
  await p.unrouteAll({ behavior: "ignoreErrors" });
  // The database out of reach: the kept question, the answer, and Can't reach Verd with Retry.
  await p.route(DBURL, r => r.abort("connectionrefused"));
  await p.reload(); await ready(p);
  await p.waitForSelector("#net:not([hidden])", { timeout: 15000 });
  await p.evaluate(() => scrollTo(0, 0));
  await shot(p, tag + "06-offline-error");
  await p.unrouteAll({ behavior: "ignoreErrors" });
  await p.goto(SITE + "/"); await ready(p);
  // Me as a guest who has answered, Settings, Past verdicts.
  for (const [path, view, name] of [["/me", "me", "07-me-guest"], ["/settings", "settings", "10-settings"], ["/archive", "archive", "11-past-verdicts"]]){
    await p.goto(SITE + path); await mounted(p, view); await shot(p, tag + name);
  }
  // The queue: the list, the form filled in, then your question's place in the queue.
  await p.goto(SITE + "/queue"); await mounted(p, "queue"); await p.waitForSelector('[data-view="queue"] .qlist .qrow');
  await shot(p, tag + "12-queue");
  const [text, a, b] = ASKS[w];
  await p.goto(SITE + "/queue?ask=1"); await p.waitForSelector("#askText");
  await p.fill("#askText", text);
  const inputs = await p.$$(".sheet .opts .input"); await inputs[0].fill(a); await inputs[1].fill(b);
  await shot(p, tag + "13-queue-ask");
  await p.click(".sheet >> text=Add to the queue");
  await p.waitForSelector("#toast:not([hidden])", { timeout: 8000 }).catch(async () => { throw new Error(w + ": not sent; the form says: " + await p.textContent(".sheet .err").catch(() => "(no form)")); });
  await p.waitForSelector('[data-view="queue"] .item-t small', { timeout: 10000 });
  await p.evaluate(() => document.querySelector('[data-view="queue"] .item-t').scrollIntoView({ block: "center" }));
  await shot(p, tag + "14-queue-sent");
  await p.goto(SITE + "/privacy"); await shot(p, tag + "15-privacy");
  // Signed in: Continue with Google on Me (the test stand-in's page), back on Me.
  await p.goto(SITE + "/me"); await mounted(p, "me");
  await p.click('[data-view="me"] .btn-google');
  await p.waitForSelector(".sheet .btn-google, #email", { timeout: 8000 });
  if (await p.$(".sheet .btn-google")) await p.click(".sheet .btn-google");
  await p.waitForURL(/fake-google/);
  await p.fill("#email", "screens-" + w + "@example.com");
  await Promise.all([p.waitForURL(u => u.origin === SITE && !u.search.includes("code=")), p.click("#go")]);
  await p.goto(SITE + "/me"); await mounted(p, "me");
  await p.waitForFunction(() => !document.querySelector('[data-view="me"] .btn-google'), null, { timeout: 10000 });
  await shot(p, tag + "09-me-signed-in");
  await ctx.close();
  // Me empty: someone's first visit, straight to Me, nothing answered yet.
  ctx = await context(w, h, "dark"); p = await ctx.newPage();
  await p.goto(SITE + "/me"); await mounted(p, "me");
  await shot(p, tag + "08-me-empty");
  await ctx.close();
  // The light system theme: Today, and at 375 its verdict.
  ctx = await context(w, h, "light"); p = await ctx.newPage();
  await p.goto(SITE + "/"); await ready(p);
  await shot(p, w + "-light-01-today-cold");
  if (w === 375){
    await p.click("#answers .ans >> nth=1");
    await p.waitForFunction(() => ["verdict", "early-pct", "early"].includes(document.querySelector("#qcard").dataset.state), null, { timeout: 10000 });
    await shot(p, w + "-light-03-today-after-vote");
  }
  await ctx.close();
}
await browser.close(); site.close(); await fake.close();
shots.sort();
writeFileSync(new URL("README.md", OUT), `# Thread 1 screenshots

Taken ${new Date().toISOString().slice(0, 10)} by \`node tools/screens.mjs\`: 375, 768 and 1440 wide, Reduce Motion on, against a throwaway
local database (the real \`setup.sql\`) holding test answers: 61 today before the screenshot's own, 84 on each earlier day,
and three test questions in the queue, plus one more each width sends. Every number on screen is the database's count
of that test data. "Signed in" uses the tests' stand-in for Google's page.

- \`01-today-cold\`: a first visit. \`02-today-end-not-answered\`: the end of Today before answering.
- \`03-today-after-vote\`: the verdict. \`04-today-end-answered\`: the end of Today after answering.
- \`05-today-cached\`: a return visit with the database slow to answer, painted from what the phone kept.
- \`06-offline-error\`: the database out of reach: the kept question and answer, "Can't reach Verd" and Retry.
- \`07-me-guest\`, \`08-me-empty\` (a first visit straight to Me), \`09-me-signed-in\`.
- \`10-settings\`, \`11-past-verdicts\`, \`12-queue\`, \`13-queue-ask\` (the form), \`14-queue-sent\` (your question's place), \`15-privacy\`.

Verd is navy in both system themes by design (the light theme is opt-in, for Thread 3), so the light-theme shots
(\`*-light-*\`) show the layout holding when the phone or computer is set to light.

${shots.map(s => "- `" + s + ".jpg`").join("\n")}
`);
console.log(shots.length + " screenshots in " + OUT.pathname);
