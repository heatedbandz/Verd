// Lighthouse on the production build, mobile (Lighthouse's own Moto G Power profile, Slow 4G, CPU 4x), served the way
// vercel.json serves it: the app's addresses get index.html, /privacy and /terms their pages, the same headers, and
// brotli. Fails when a score or a budget is missed (the gate in .github/workflows/lighthouse.yml).
//
//   node tools/lighthouse.mjs [--build] [--out docs/perf/lighthouse-after.json]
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
const PAGES = ["/", "/me", "/archive", "/privacy"];

const vercel = JSON.parse(readFileSync(path.join(ROOT, "vercel.json"), "utf8"));
const security = vercel.headers.find(h => h.source.startsWith("/((?!api")).headers;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
const server = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p === "/" || /^\/(me|settings|archive|queue|debates|friends)(\/.*)?$/.test(p)) p = "/index.html";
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
const out = {}, fails = [];
for (const page of PAGES){
  const r = await lighthouse("http://localhost:8300" + page, { port: chrome.port, output: "json", logLevel: "error", formFactor: "mobile" });
  const lhr = r.lhr, row = { scores: {}, metrics: {} };
  for (const [k, min] of Object.entries(SCORES)){ const s = lhr.categories[k].score; row.scores[k] = s; if (s < min) fails.push(page + " " + k + " " + Math.round(s * 100) + " (needs " + Math.round(min * 100) + ")"); }
  for (const [k, max] of Object.entries(BUDGETS)){ const v = lhr.audits[k].numericValue; row.metrics[k] = Math.round(v * 1000) / 1000; if (v > max) fails.push(page + " " + k + " " + Math.round(v * 1000) / 1000 + " (budget " + max + ")"); }
  row.lcpElement = (lhr.audits["largest-contentful-paint-element"]?.details?.items?.[0]?.items?.[0]?.node?.selector) || null;
  row.failedAudits = Object.values(lhr.audits).filter(a => a.score !== null && a.score < 1 && ["accessibility", "best-practices", "seo"].some(c => lhr.categories[c].auditRefs.some(x => x.id === a.id && x.weight > 0))).map(a => a.id);
  out[page] = row;
  console.log(page.padEnd(10), Object.entries(row.scores).map(([k, v]) => k + " " + Math.round(v * 100)).join("  "), " LCP " + Math.round(row.metrics["largest-contentful-paint"]) + " ms  CLS " + row.metrics["cumulative-layout-shift"] + "  TBT " + Math.round(row.metrics["total-blocking-time"]) + " ms", row.failedAudits.length ? " [" + row.failedAudits.join(", ") + "]" : "");
}
await chrome.kill(); server.close();
const file = arg("--out");
if (file){ mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true }); writeFileSync(path.join(ROOT, file), JSON.stringify({ when: new Date().toISOString(), lighthouse: "12.8.2", profile: "mobile (Moto G Power, Slow 4G, CPU 4x)", pages: out }, null, 2) + "\n"); }
if (fails.length){ console.error("\nMissed:\n  " + fails.join("\n  ")); process.exit(1); }
console.log("\nEvery page meets every score and budget.");
