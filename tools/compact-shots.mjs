// Pictures of every main screen from the running review server (tools/compact-review.mjs), signed in as Jordan.
//   node tools/compact-shots.mjs <folder> [widths=375,768,1440] [--full]
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const pg = createRequire(new URL("../tests/package.json", import.meta.url))("pg");
const S = JSON.parse(readFileSync("/tmp/verd-compact-state.json", "utf8"));
const OUT = (process.argv[2] || "/tmp/shots").replace(/\/?$/, "/"); mkdirSync(OUT, { recursive: true });
const WIDTHS = (process.argv[3] || "375,768,1440").split(",").map(Number), FULL = process.argv.includes("--full");
const H = { 375: 812, 390: 844, 768: 1024, 1024: 768, 1440: 900 };
const db = new pg.Client({ connectionString: "postgres://postgres:postgres@localhost:5432/verd_compact_review" }); await db.connect();
const me = (await db.query("select id from public.profiles where name = 'Jordan'")).rows[0].id;
const browser = await chromium.launch();
const settle = p => p.waitForLoadState("networkidle").catch(() => {});
for (const w of WIDTHS){
  await db.query("delete from public.votes where user_id = $1 and day = $2", [me, S.today]);
  await db.query("delete from public.predictions where user_id = $1 and day = $2", [me, S.today]);
  const ctx = await browser.newContext({ viewport: { width: w, height: H[w] || 900 }, deviceScaleFactor: 1, colorScheme: "dark", locale: "en-US", timezoneId: "America/Los_Angeles", serviceWorkers: "block", isMobile: w < 700, hasTouch: w < 700, reducedMotion: "reduce" });
  await ctx.addInitScript(all => { if (!sessionStorage.getItem("seeded")) { for (const [k, v] of Object.entries(all)) localStorage.setItem(k, v); sessionStorage.setItem("seeded", "1"); } }, S.signedIn);
  const page = await ctx.newPage();
  const errs = []; page.on("pageerror", e => errs.push(e.message));
  const snap = async (name, full = FULL) => { await page.waitForTimeout(700);
    const sw = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 ? document.documentElement.scrollWidth : 0);
    if (sw) console.log(`  ! ${w}-${name}: sideways scroll ${sw}px`);
    await page.screenshot({ path: OUT + `${w}-${name}.jpg`, fullPage: full, type: "jpeg", quality: 80 }); };
  await page.goto(S.site + "/"); await page.waitForSelector("#answers .ans"); await settle(page);
  await snap("1-today");
  await page.locator("#answers .ans").first().click();
  const slider = page.getByRole("slider", { name: "Your guess, in percent" });
  if (await slider.waitFor({ timeout: 6000 }).then(() => true, () => false)){ await slider.fill("70"); await page.getByRole("button", { name: "Lock it in" }).click(); }
  await page.waitForFunction(() => document.querySelector("#qcard").dataset.state === "verdict", null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500); await snap("2-verdict"); await snap("2-verdict-full", true);
  for (const [name, path, sel] of [["3-debates", "/debates", ".db-card"], ["4-debate", "/debates/1", ".db-arg, .db-note"], ["5-friends", "/friends", ".fx-card"], ["6-me", "/me", ".rw-card"], ["7-settings", "/settings", ".page-head"], ["8-archive", "/archive", ".page-head"]]){
    await page.goto(S.site + path); await page.waitForSelector(sel, { timeout: 15000 }).catch(() => console.log("  ? no " + sel + " on " + path)); await settle(page);
    await snap(name); if (!FULL) await snap(name + "-full", true);
  }
  if (errs.length) console.log("  errors at " + w + ": " + errs.join(" | "));
  await ctx.close();
}
await browser.close(); await db.end(); console.log("done " + OUT);
