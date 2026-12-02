// Thread 3's review pictures and page speed, on the app as a build ships it.
//
// It builds the app the way Vercel does (Friends on by default) with the database pointed at the stand-in Supabase
// (tests/fake-supabase.mjs) on a real local Postgres with setup.sql loaded, and gives it a believable week: Jordan and
// five friends with @names, forty days of answers (twelve in a row now), a circle, asks of every kind waiting, Jordan's own asks answered,
// forty days of XP and the badges that go with it. Then:
//
//   pictures   every Friends, rewards and customization screen at 375, 768 and 1440 wide into
//              docs/review-after/thread-3/ (dark, as most phones show Verd, plus a light and a Sunset set on a phone)
//   lighthouse mobile Lighthouse (Moto G Power class, Slow 4G, 4x CPU, Lighthouse's own simulation) on the guest link
//              page, Today, Friends, Me and Settings into docs/perf/thread3-lighthouse.json. Friends, Me and Settings
//              are measured signed in, the way people see them, through a browser Lighthouse attaches to.
//
// The /admin picture is taken last, so its numbers are the moments this run itself logged: real measurement of the
// visits above, not made-up figures.
//
//   node tools/thread3-review.mjs [--shots] [--lighthouse] [--assert]   (both when neither is given; needs Postgres)
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, statSync, mkdtempSync } from "node:fs";
import { brotliCompressSync } from "node:zlib";
import { execSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join, extname } from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { startFakeSupabase, PACIFIC_ALREADY } from "../tests/fake-supabase.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const pg = createRequire(new URL("../tests/package.json", import.meta.url))("pg");   // the tests' own dependency
const ROOT = new URL("..", import.meta.url).pathname;
const args = process.argv.slice(2), ASSERT = args.includes("--assert");
const SHOTS = args.includes("--shots") || !args.includes("--lighthouse"), LH = args.includes("--lighthouse") || !args.includes("--shots");
const ADMIN_URL = process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/postgres", DB = "verd_thread3_review";
const SITE_PORT = 5197, DB_PORT = 54397, site = "http://localhost:" + SITE_PORT;
const OUT = ROOT + "docs/review-after/thread-3/";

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

// ---------- The build, served the way Vercel serves it ----------
const BUILD = mkdtempSync(join(tmpdir(), "verd-t3-build-"));
execSync(`npx vite build --outDir ${BUILD} --emptyOutDir`, { cwd: ROOT, stdio: "ignore", env: { ...process.env, VITE_SUPABASE_URL: fake.url, VITE_SUPABASE_KEY: fake.anonKey } });
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg" };
const server = createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]); if (p.endsWith("/")) p += "index.html";
  let f = join(BUILD, p); if (!f.startsWith(BUILD) || !existsSync(f) || statSync(f).isDirectory()) f = join(BUILD, "index.html");
  const raw = readFileSync(f), type = TYPES[extname(f)] || "application/octet-stream";
  const br = /text|javascript|json|svg|manifest/.test(type) && /br/.test(req.headers["accept-encoding"] || "");
  res.writeHead(200, { "Content-Type": type, ...(br ? { "Content-Encoding": "br" } : {}), "Cache-Control": /\/assets\//.test(p) ? "public, max-age=31536000, immutable" : "no-cache" });
  res.end(br ? brotliCompressSync(raw) : raw);
});
await new Promise(r => server.listen(SITE_PORT, r));

// Jordan's phone: signed in, the tour seen, twelve days of answers.
const signedIn = () => ({ es_sb: fake.sessionFor(me.id, false), es_born: JSON.stringify("1996-05"), es_toured: "true", es_myVotes: JSON.stringify(myVotes), es_installAsked: "2" });
const browser = await chromium.launch();
async function phoneFor(width, height, { items = signedIn(), scheme = "dark", look = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: scheme, locale: "en-US", timezoneId: "America/Los_Angeles", serviceWorkers: "block",
    isMobile: width < 700, hasTouch: width < 700 });
  const all = { ...items, ...(look ? { es_look: JSON.stringify(look) } : {}) };
  await ctx.addInitScript(all => { if (!sessionStorage.getItem("seeded")) { for (const [k, v] of Object.entries(all)) localStorage.setItem(k, v); sessionStorage.setItem("seeded", "1"); } }, all);
  return ctx;
}

const shots = [];
async function snap(page, name, { full = true } = {}) {
  await page.waitForTimeout(500);
  // A whole-page picture would show the floating nav wherever the window ended, so it's left out of those.
  if (full) await page.addStyleTag({ content: "#nav{display:none!important}" }).catch(() => {});
  const file = name + ".jpg";
  await page.screenshot({ path: OUT + file, fullPage: full, type: "jpeg", quality: 82 });
  shots.push(file);
}
const settle = page => page.waitForLoadState("networkidle").catch(() => {});

if (SHOTS) {
  rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
  for (const [w, h] of [[375, 812], [768, 1024], [1440, 900]]) {
    // Each width answers today afresh.
    await q("delete from public.votes where user_id = $1 and day = $2", [me.id, today]);
    await q("delete from public.predictions where user_id = $1 and day = $2", [me.id, today]);
    const ctx = await phoneFor(w, h);
    const page = await ctx.newPage();
    // Today, then Predict the split, then the verdict with its texture, the XP chip and the reason for tomorrow.
    await page.goto(site + "/"); await page.waitForSelector("#answers .ans"); await settle(page);
    await snap(page, `${w}-today`, { full: false });
    await page.locator("#answers .ans").first().click();
    await page.getByRole("slider", { name: "Your guess, in percent" }).waitFor();
    await page.getByRole("slider", { name: "Your guess, in percent" }).fill("72");
    await snap(page, `${w}-today-predict`, { full: false });
    await page.getByRole("button", { name: "Lock it in" }).click();
    await page.waitForFunction(() => document.querySelector("#qcard").dataset.state === "verdict", null, { timeout: 15000 });
    await page.waitForTimeout(1600);
    await snap(page, `${w}-today-verdict`);
    // Friends: the asks waiting, a friend's ask, compose, circles, people, a friend's card, your own ask's results.
    await page.goto(site + "/friends"); await page.waitForSelector("article.fx-card"); await settle(page);
    await snap(page, `${w}-friends-asks`);
    await page.goto(site + "/friends?tab=circles"); await page.waitForSelector(".fx-card"); await settle(page);
    await snap(page, `${w}-friends-circles`);
    await page.goto(site + "/friends?tab=people"); await page.waitForSelector(".fx-card"); await settle(page);
    await snap(page, `${w}-friends-people`);
    await page.locator("button.fx-item", { hasText: "River" }).first().click();
    await page.waitForSelector(".sheet"); await settle(page); await page.waitForTimeout(500);
    await snap(page, `${w}-friend-card`, { full: false });
    await page.goto(site + "/friends/" + job.token); await page.waitForSelector(".sheet, .fx-card"); await settle(page);
    await snap(page, `${w}-ask-results`, { full: false });
    await page.getByRole("button", { name: "Share Verdict on me" }).click().catch(() => {});
    await page.waitForTimeout(900);
    await snap(page, `${w}-verdict-on-me`, { full: false });
    await page.goto(site + "/friends?new=ask"); await page.waitForSelector(".sheet"); await settle(page);
    await page.locator(".sheet").last().getByRole("button", { name: /Pick for me/ }).first().click().catch(() => {});
    await page.locator(".sheet").last().getByRole("textbox", { name: /Your question/ }).fill("Which jacket for Saturday?").catch(() => {});
    await page.locator(".sheet").last().getByLabel("Option 1").fill("Denim").catch(() => {});
    await page.locator(".sheet").last().getByLabel("Option 2").fill("Bomber").catch(() => {});
    await page.waitForTimeout(400);
    await snap(page, `${w}-friends-compose`, { full: false });
    // Rewards on Me, and customization in Settings.
    await page.goto(site + "/me"); await page.waitForSelector(".rw-card"); await settle(page); await page.waitForTimeout(800);
    await snap(page, `${w}-me`);
    await page.goto(site + "/settings"); await page.waitForSelector(".rw-card"); await settle(page); await page.waitForTimeout(800);
    await snap(page, `${w}-settings`);
    await ctx.close();
    // The guest link: no account, answer, then the verdict and one invitation to join.
    const guest = await phoneFor(w, h, { items: {} });
    const g = await guest.newPage();
    await g.goto(site + "/f/" + job.token); await g.waitForSelector(".fx-answer"); await settle(g);
    await snap(g, `${w}-link-guest`);
    await g.getByRole("button", { name: "Yes" }).click();
    await g.getByRole("button", { name: "Send my answer" }).click();
    await g.waitForSelector(".fx-verdict-box", { timeout: 15000 }); await g.waitForTimeout(900);
    await snap(g, `${w}-link-guest-verdict`);
    await guest.close();
  }
  // Themes on a phone: Light (the system setting) and Sunset with its accent, on Today's verdict and Me.
  for (const [name, opts] of [["light", { scheme: "light", look: { theme: "light" } }], ["sunset", { look: { theme: "sunset", accent: "sun" } }], ["pure-black", { look: { theme: "black" } }]]) {
    const ctx = await phoneFor(375, 812, opts);
    const page = await ctx.newPage();
    for (const [n, path, sel] of [["friends", "/friends", "article.fx-card"], ["me", "/me", ".rw-card"], ["settings", "/settings", ".rw-card"]]) {
      await page.goto(site + path); await page.waitForSelector(sel); await settle(page); await page.waitForTimeout(600);
      await snap(page, `375-${name}-${n}`);
    }
    await ctx.close();
  }
}

// ---------- Lighthouse ----------
let lh = null;
if (LH) {
  const bin = process.env.LIGHTHOUSE_BIN ? [process.env.LIGHTHOUSE_BIN] : ["npx", "--yes", "lighthouse@12.6.1"];
  const dir = mkdtempSync(join(tmpdir(), "verd-t3-lh-"));
  const BUDGET = { performance: 90, accessibility: 95 };
  const PAGES = { "link (guest)": ["/f/" + job.token, false], "today (guest)": ["/", false], friends: ["/friends", true], me: ["/me", true], settings: ["/settings", true] };
  // A browser Lighthouse attaches to, with Jordan signed in on this site (Lighthouse keeps its storage: --disable-storage-reset).
  const profile = mkdtempSync(join(tmpdir(), "verd-t3-profile-"));
  const port = 9337;
  const ctx = await chromium.launchPersistentContext(profile, { headless: true, args: ["--remote-debugging-port=" + port] });
  const seed = await ctx.newPage(); await seed.goto(site + "/privacy");
  await seed.evaluate(items => { for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v); }, signedIn());
  await seed.close();
  const results = {}; let ok = true;
  for (const [name, [path, signed]] of Object.entries(PAGES)) {
    const out = join(dir, name.replace(/\W+/g, "-") + ".json");
    const flags = [site + path, "--quiet", "--output=json", "--output-path=" + out, "--only-categories=performance,accessibility,best-practices"];
    if (signed) flags.push("--port=" + port, "--disable-storage-reset");
    else flags.push("--chrome-flags=--headless=new --no-sandbox --disable-gpu");
    await promisify(execFile)(bin[0], [...bin.slice(1), ...flags], { env: { ...process.env, CHROME_PATH: chromium.executablePath() }, timeout: 240000, maxBuffer: 64 * 1024 * 1024 });
    const r = JSON.parse(readFileSync(out, "utf8")), a = r.audits, score = k => Math.round(r.categories[k].score * 100);
    results[name] = {
      url: path, signed_in: signed, performance: score("performance"), accessibility: score("accessibility"), best_practices: score("best-practices"),
      fcp_ms: Math.round(a["first-contentful-paint"].numericValue), lcp_ms: Math.round(a["largest-contentful-paint"].numericValue),
      tbt_ms: Math.round(a["total-blocking-time"].numericValue), cls: Math.round(a["cumulative-layout-shift"].numericValue * 1000) / 1000,
      transfer_kb: Math.round(a["total-byte-weight"].numericValue / 1024),
      accessibility_issues: Object.values(a).filter(x => x.score === 0 && r.categories.accessibility.auditRefs.some(ref => ref.id === x.id))
        .map(x => x.id + " (" + ((x.details && x.details.items) || []).map(i => i.node && i.node.selector).filter(Boolean).slice(0, 3).join("; ") + ")"),
      best_practices_issues: Object.values(a).filter(x => x.score === 0 && r.categories["best-practices"].auditRefs.some(ref => ref.id === x.id && ref.weight > 0))
        .map(x => x.id + " (" + ((x.details && x.details.items) || []).map(i => i.description || i.source || i.url || "").filter(Boolean).slice(0, 3).join("; ").slice(0, 300) + ")")
    };
    const x = results[name];
    if (x.performance < BUDGET.performance || x.accessibility < BUDGET.accessibility) ok = false;
    console.log(`${name.padEnd(14)} performance ${x.performance}  accessibility ${x.accessibility}  LCP ${x.lcp_ms} ms  TBT ${x.tbt_ms} ms  CLS ${x.cls}${x.accessibility_issues.length ? "  issues: " + x.accessibility_issues.join(", ") : ""}${x.best_practices_issues.length ? "  best practices: " + x.best_practices_issues.join(", ") : ""}`);
  }
  await ctx.close();
  rmSync(dir, { recursive: true, force: true }); rmSync(profile, { recursive: true, force: true });
  mkdirSync(ROOT + "docs/perf/", { recursive: true });
  lh = { when: new Date().toISOString(), lighthouse: "12.6.1, mobile, simulated Slow 4G and 4x CPU", budget: BUDGET, pass: ok, pages: results };
  writeFileSync(ROOT + "docs/perf/thread3-lighthouse.json", JSON.stringify(lh, null, 2) + "\n");
  console.log(ok ? "PASS: every page meets Performance 90+ and Accessibility 95+" : "FAIL: a page missed a budget");
}

// ---------- /admin, with what this run logged ----------
if (SHOTS) {
  const counts = await q("select name, count(*)::int as n from public.metric_events group by name order by name");
  for (const [w, h] of [[375, 812], [768, 1024], [1440, 900]]) {
    const ctx = await phoneFor(w, h);
    const page = await ctx.newPage();
    await page.goto(site + "/admin"); await page.waitForSelector(".ad-kpis", { timeout: 15000 }); await settle(page);
    await snap(page, `${w}-admin`);
    await ctx.close();
  }
  writeFileSync(OUT + "README.md", `# Thread 3 screens (Friends, rewards, customization)

Made by \`node tools/thread3-review.mjs --shots\` on ${today}, from the app as a build ships it (Friends on by default),
on a real database: Jordan and five friends with @names, forty days of answers (twelve in a row now), a circle, an ask of every kind
waiting, Jordan's own asks answered, and forty days of XP (level 6). Dark theme unless the name says otherwise; 375, 768 and 1440
are the window widths. The /admin pictures show what this run itself measured (${counts.map(c => c.name + " " + c.n).join(", ") || "nothing"}).

${shots.map(f => `- [${f}](${f})`).join("\n")}
`);
  console.log(shots.length + " pictures in docs/review-after/thread-3/");
}
await browser.close(); server.close(); await fake.close();
rmSync(BUILD, { recursive: true, force: true });
if (ASSERT && lh && !lh.pass) process.exit(1);
