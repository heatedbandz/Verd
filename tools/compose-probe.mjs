// The new post page on a phone: empty, with two photos, posted, and the photo post in the Friends feed.
//   node tools/compose-probe.mjs <out> <photo.jpg> [photo2.jpg]   (tools/compact-review.mjs must be running)
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const S = JSON.parse(readFileSync("/tmp/verd-compact-state.json", "utf8"));
const OUT = (process.argv[2] || "/tmp/compose").replace(/\/?$/, "/"); mkdirSync(OUT, { recursive: true });
const PICS = process.argv.slice(3);
const W = +(process.env.W || 390), H = +(process.env.H || 844);
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, colorScheme: "dark", isMobile: W < 700, hasTouch: true, timezoneId: "America/Los_Angeles", serviceWorkers: "block" });
await ctx.addInitScript(all => { if (!sessionStorage.getItem("seeded")) { for (const [k, v] of Object.entries(all)) localStorage.setItem(k, v); sessionStorage.setItem("seeded", "1"); } },
  { ...S.signedIn, es_country: '"US"', es_state: '"California"', es_city: '"Los Angeles"' });
const p = await ctx.newPage();
const errs = []; p.on("pageerror", e => errs.push(e.message));
await p.goto(S.site + "/"); await p.waitForSelector(".tf-compose", { timeout: 15000 });
await p.click('.ftab[data-scope="friends"]'); await p.waitForTimeout(500);
await p.click(".tf-compose"); await p.waitForSelector("dialog.compose");
await p.waitForTimeout(400); await p.screenshot({ path: OUT + "1-empty.png" });
const box = await p.evaluate(() => { const r = document.querySelector("dialog.compose").getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
console.log("dialog box", box, "viewport", W, H);
await p.fill(".cp-text", "Which fit for Saturday?");
if (PICS.length){ await p.setInputFiles('dialog.compose input[type=file]', PICS); await p.waitForSelector(".cp-pic img"); await p.waitForTimeout(500); }
await p.screenshot({ path: OUT + "2-filled.png" });
console.log("who pressed", await p.getAttribute('.cp-chip[aria-pressed="true"]', "data-scope"), "answers hidden", await p.evaluate(() => document.querySelector(".cp-answers").hidden));
await p.click(".cp-go"); await p.waitForSelector("dialog.compose", { state: "detached", timeout: 15000 });
await p.waitForTimeout(1500);
const card = p.locator(".tf-post", { hasText: "Which fit for Saturday?" }).first();
await card.scrollIntoViewIfNeeded(); await p.waitForTimeout(1200);
await p.screenshot({ path: OUT + "3-feed.png" });
console.log("feed photos loaded", await card.locator(".tf-pic img.in").count(), "sides", await card.locator(".tf-side").allTextContents(), "errors", errs);
await b.close();
