// What opening Verd feels like on a phone: pictures at moments after load, what blocks scrolling, what is under the fold.
//   node tools/open-probe.mjs <out> [fresh|signed]
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const S = JSON.parse(readFileSync("/tmp/verd-compact-state.json", "utf8"));
const OUT = (process.argv[2] || "/tmp/probe").replace(/\/?$/, "/"); mkdirSync(OUT, { recursive: true });
const MODE = process.argv[3] || "signed";
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, colorScheme: "dark", isMobile: true, hasTouch: true, timezoneId: "America/Los_Angeles", serviceWorkers: "block" });
const place = { es_country: '"US"', es_state: '"California"', es_city: '"Los Angeles"' };
if (MODE === "signed") await ctx.addInitScript(all => { if (!sessionStorage.getItem("seeded")) { for (const [k, v] of Object.entries(all)) localStorage.setItem(k, v); sessionStorage.setItem("seeded", "1"); } }, { ...S.signedIn, ...place });
const p = await ctx.newPage();
p.on("pageerror", e => console.log("pageerror", e.message));
const t0 = Date.now();
await p.goto(S.site + "/", { waitUntil: "commit" });
for (const t of [400, 1200, 3000]) { await p.waitForTimeout(Math.max(0, t - (Date.now() - t0))); await p.screenshot({ path: OUT + MODE + "-" + t + ".jpg", type: "jpeg", quality: 75 }); }
const info = await p.evaluate(() => {
  const cs = e => getComputedStyle(e);
  const el = document.scrollingElement;
  const fixed = [...document.querySelectorAll("body *")].filter(e => { const s = cs(e); return (s.position === "fixed") && s.display !== "none" && s.visibility !== "hidden" && e.offsetWidth * e.offsetHeight > 390 * 300 && !e.hidden; }).map(e => e.tagName + "." + e.className + "#" + e.id);
  return { html: document.documentElement.className + " " + [...document.documentElement.attributes].map(a => a.name + "=" + a.value).join(" "),
    overflow: [cs(document.documentElement).overflowY, cs(document.body).overflowY, cs(document.querySelector("main")).overflowY],
    touch: [cs(document.documentElement).touchAction, cs(document.body).touchAction, cs(document.querySelector("main")).touchAction],
    scrollH: el.scrollHeight, inner: innerHeight, bigFixed: fixed,
    state: document.querySelector("#qcard")?.dataset.state,
    qcardBottom: Math.round(document.querySelector("#qcard").getBoundingClientRect().bottom),
    below: [...document.querySelectorAll("#below > *")].map(e => (e.className || e.tagName) + "@" + Math.round(e.getBoundingClientRect().top) + (e.hidden ? "(hidden)" : "")).slice(0, 25) };
});
console.log(JSON.stringify(info, null, 1));
await p.mouse.wheel(0, 700); await p.waitForTimeout(600);
console.log("scrollY after wheel", await p.evaluate(() => scrollY));
await p.screenshot({ path: OUT + MODE + "-scrolled.jpg", type: "jpeg", quality: 75 });
await p.screenshot({ path: OUT + MODE + "-full.jpg", type: "jpeg", quality: 60, fullPage: true });
for (const t of ["friends", "city"]){ await p.evaluate(() => scrollTo(0, 0)); await p.click('.ftab[data-scope="' + t + '"]'); await p.waitForTimeout(900); await p.screenshot({ path: OUT + MODE + "-tab-" + t + ".jpg", type: "jpeg", quality: 60, fullPage: true }); }
await b.close();
