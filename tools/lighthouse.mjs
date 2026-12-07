// Lighthouse on the production build, mobile (Lighthouse's own Moto G Power profile, Slow 4G, CPU 4x), served the way
// vercel.json serves it: the app's addresses get index.html, /privacy and /terms their pages, the same headers, and
// brotli. Fails when a score or a budget is missed (the gate in .github/workflows/lighthouse.yml).
//
// Each page is measured 3 times and the middle run counts (what Lighthouse CI does). Lighthouse slows the machine's
// own timings down 4 times, so on a shared GitHub machine one busy moment turns into hundreds of milliseconds of
// "blocking time" that the page doesn't have: the first run of this gate scored / at 81 with 742 ms of blocking time,
// and the next run, on the same code, 100 with 61 ms. When a page still misses, its longest tasks are printed.
//
//   node tools/lighthouse.mjs [--build] [--runs 3] [--out docs/perf/lighthouse-after.json]
// Needs Lighthouse (npm install --no-save lighthouse@12.8.2) and Chromium (Playwright's, or CHROME_PATH).
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from "node:fs";
import { brotliCompressSync } from "node:zlib";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const ROOT = new URL("..", import.meta.url).pathname, DIST = path.join(ROOT, "dist");
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
if (process.argv.includes("--build")) execSync("npm run build", { cwd: ROOT, stdio: "inherit", env: { ...process.env, VITE_SUPABASE_URL: "", VITE_SUPABASE_KEY: "" } });

// The budgets (Thread 1): scores, and the page's own numbers.
const SCORES = { performance: 0.9, accessibility: 0.95, "best-practices": 0.95, seo: 0.95 };
const BUDGETS = { "largest-contentful-paint": 1800, "cumulative-layout-shift": 0.02, "total-blocking-time": 150 };
// The brief's LCP budget (1.8 s, the question as the LCP element) is Today's, and holds for the static Privacy page too.
// Me, Past verdicts and Settings paint once their own code has arrived and run, so they get the brief's hard limit, 2.5 s.
const LCP_HARD = 2500, OWN_CODE = new Set(["/me", "/archive", "/settings"]);
const budgetFor = (page, k) => k === "largest-contentful-paint" && OWN_CODE.has(page) ? LCP_HARD : BUDGETS[k];
const PAGES = (arg("--pages") || "/,/me,/archive,/settings,/privacy").split(",");

const vercel = JSON.parse(readFileSync(path.join(ROOT, "vercel.json"), "utf8"));
const security = vercel.headers.find(h => h.source.startsWith("/((?!api")).headers;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p === "/" || /^\/(@[A-Za-z0-9_]{1,30}|(me|settings|explore|welcome|archive|queue|debates|friends)(\/.*)?)$/.test(p)) p = "/index.html";
  else if (p === "/privacy" || p === "/terms") p += ".html";
  const f = path.join(DIST, p);
  if (!f.startsWith(DIST) || !existsSync(f) || statSync(f).isDirectory()){ res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Not found"); }
  let body = readFileSync(f); const type = TYPES[path.extname(f)] || "application/octet-stream", head = { "Content-Type": type };
  for (const h of security) head[h.key] = h.value;
  head["Cache-Control"] = p.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate";
  if (/text|javascript|json|svg|manifest/.test(type) && /br/.test(req.headers["accept-encoding"] || "")){ body = brotliCompressSync(body); head["Content-Encoding"] = "br"; }
  res.writeHead(200, head); res.end(body);
});
await new Promise(r => server.listen(8300, r));

// Installed in the repo (CI), or in a folder of its own: LIGHTHOUSE_DIR=<folder with node_modules/lighthouse>.
async function from(name){
  try{ return await import(name); }catch(e){
    if (!process.env.LIGHTHOUSE_DIR) throw e;
    const dir = path.join(process.env.LIGHTHOUSE_DIR, "node_modules", name), pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    const x = pkg.exports && (pkg.exports["."] || pkg.exports), entry = typeof x === "string" ? x : (x && (x.import || x.default)) || pkg.main;
    return import(path.join(dir, typeof entry === "string" ? entry : pkg.main));
  }
}
const { default: lighthouse } = await from("lighthouse");
const chromeLauncher = await from("chrome-launcher");
const chromePath = process.env.CHROME_PATH || require("playwright").chromium.executablePath();
const chrome = await chromeLauncher.launch({ chromePath, chromeFlags: ["--headless=new", "--no-sandbox"] });
const out = {}, fails = [], RUNS = Math.max(1, +(arg("--runs") || 3));
for (const page of PAGES){
  const runs = [];
  for (let i = 0; i < RUNS; i++) runs.push((await lighthouse("http://localhost:8300" + page, { port: chrome.port, output: "json", logLevel: "error", formFactor: "mobile" })).lhr);
  const perf = l => l.categories.performance.score;
  const lhr = [...runs].sort((a, b) => perf(a) - perf(b))[Math.floor(runs.length / 2)], row = { scores: {}, metrics: {}, runs: runs.map(l => Math.round(perf(l) * 100)) };
  const before = fails.length;
  for (const [k, min] of Object.entries(SCORES)){ const s = lhr.categories[k].score; row.scores[k] = s; if (s < min) fails.push(page + " " + k + " " + Math.round(s * 100) + " (needs " + Math.round(min * 100) + ")"); }
  for (const k of Object.keys(BUDGETS)){ const max = budgetFor(page, k), v = lhr.audits[k].numericValue; row.metrics[k] = Math.round(v * 1000) / 1000; if (v > max) fails.push(page + " " + k + " " + Math.round(v * 1000) / 1000 + " (budget " + max + ")"); }
  row.lcpElement = (lhr.audits["largest-contentful-paint-element"]?.details?.items?.[0]?.items?.[0]?.node?.selector) || null;
  if (page === "/" && !/h1#qText/.test(row.lcpElement || "")) fails.push("/ the largest paint is " + row.lcpElement + ", not the question (h1#qText)");
  row.failedAudits = Object.values(lhr.audits).filter(a => a.score !== null && a.score < 1 && ["accessibility", "best-practices", "seo"].some(c => lhr.categories[c].auditRefs.some(x => x.id === a.id && x.weight > 0))).map(a => a.id);
  // What held the page up, when it missed: the longest tasks and whose code they ran.
  if (fails.length > before) row.longTasks = (lhr.audits["long-tasks"]?.details?.items || []).slice(0, 5).map(t => ({ url: t.url, ms: Math.round(t.duration), at: Math.round(t.startTime) }));
  out[page] = row;
  console.log(page.padEnd(10), Object.entries(row.scores).map(([k, v]) => k + " " + Math.round(v * 100)).join("  "), " LCP " + Math.round(row.metrics["largest-contentful-paint"]) + " ms  CLS " + row.metrics["cumulative-layout-shift"] + "  TBT " + Math.round(row.metrics["total-blocking-time"]) + " ms", " (performance by run: " + row.runs.join(", ") + ")", row.failedAudits.length ? " [" + row.failedAudits.join(", ") + "]" : "");
  for (const t of row.longTasks || []) console.log("    long task " + t.ms + " ms at " + t.at + " ms: " + t.url);
}
await chrome.kill(); server.close();
const file = arg("--out");
if (file){ mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true }); writeFileSync(path.join(ROOT, file), JSON.stringify({ when: new Date().toISOString(), lighthouse: "12.8.2", profile: "mobile (Moto G Power, Slow 4G, CPU 4x)", runsPerPage: RUNS, pages: out }, null, 2) + "\n"); }
if (fails.length){ console.error("\nMissed:\n  " + fails.join("\n  ")); process.exit(1); }
console.log("\nEvery page meets every score and budget.");
