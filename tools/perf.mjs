// Measures a production build the way the budgets are written: a mid-range Android phone (Moto G Power class,
// 412x823 at DPR 2.625), Slow 4G (150 ms RTT, 1.6 Mbps down, 750 Kbps up) and the CPU slowed 4x.
//
//   node tools/perf.mjs <label> [--build] [--trace]
//
// It builds dist/ (with --build), serves it locally, opens it cold, then warm, then taps an answer, and writes
// docs/perf/<label>.json (and with --trace a Chrome performance trace, docs/perf/<label>-trace.json.gz, which opens in
// Chrome DevTools > Performance > Load profile). No database: the build runs on the phone alone, like the tests.
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { gzipSync, brotliCompressSync } from "node:zlib";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ROOT = new URL("..", import.meta.url).pathname, DIST = ROOT + "dist";
const label = process.argv[2] || "now", TRACE = process.argv.includes("--trace");
if (process.argv.includes("--build")) execSync("npm run build", { cwd: ROOT, stdio: "inherit", env: { ...process.env, VITE_SUPABASE_URL: "", VITE_SUPABASE_KEY: "" } });

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml" };
// Brotli, like the host: sizes and timings then match what a phone downloads.
function serve(port){
  const s = createServer((req, res) => {
    let p = decodeURIComponent(req.url.split("?")[0]); if (p.endsWith("/")) p += "index.html";
    let f = path.join(DIST, p); if (!f.startsWith(DIST) || !existsSync(f) || statSync(f).isDirectory()) f = path.join(DIST, "index.html");
    const raw = readFileSync(f), type = TYPES[path.extname(f)] || "application/octet-stream";
    const br = /text|javascript|json|svg|manifest/.test(type) && /br/.test(req.headers["accept-encoding"] || "");
    res.writeHead(200, { "Content-Type": type, ...(br ? { "Content-Encoding": "br" } : {}), "Cache-Control": /\/assets\//.test(p) ? "public, max-age=31536000, immutable" : "no-cache" });
    res.end(br ? brotliCompressSync(raw) : raw);
  });
  return new Promise(r => s.listen(port, () => r(s)));
}

// What the first load downloads before anything is tapped: the page and every script and style it pulls in.
function firstLoadBytes(){
  const html = readFileSync(DIST + "/index.html", "utf8");
  const files = [...html.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+\.(?:js|css))"/g)].map(m => m[1]);
  const seen = new Set(), queue = files.filter(f => f.endsWith(".js"));
  while (queue.length){ const f = queue.shift(); if (seen.has(f)) continue; seen.add(f);
    const src = readFileSync(DIST + "/" + f, "utf8");
    // static imports only (dynamic import() is on demand)
    for (const m of src.matchAll(/(?:^|[;\n}])\s*import\s*(?:[\w*{}\s,$]+from\s*)?["']\.\/([^"']+\.js)["']/g)) queue.push("assets/" + m[1]);
  }
  const js = [...seen].map(f => readFileSync(DIST + "/" + f));
  const gz = b => gzipSync(b, { level: 9 }).length;
  return { html_gz: gz(readFileSync(DIST + "/index.html")), js_files: [...seen], js_raw: js.reduce((a, b) => a + b.length, 0), js_gz: js.reduce((a, b) => a + gz(b), 0) };
}

const PHONE = { viewport: { width: 412, height: 823 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true,
  userAgent: "Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36" };
const SLOW_4G = { offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8 * .9, uploadThroughput: 750 * 1024 / 8 * .9 };

async function run(browser, base, warmFrom){
  const ctx = warmFrom || await browser.newContext(PHONE);
  const p = await ctx.newPage(), cdp = await ctx.newCDPSession(p);
  await cdp.send("Network.enable"); await cdp.send("Network.emulateNetworkConditions", SLOW_4G);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await p.addInitScript(() => {
    window.__perf = { lcp: 0, lcpEl: "", cls: 0, long: [], marks: {} };
    new PerformanceObserver(l => { for (const e of l.getEntries()){ window.__perf.lcp = e.startTime; window.__perf.lcpEl = e.element ? (e.element.tagName + (e.element.id ? "#" + e.element.id : "") + (e.element.className ? "." + String(e.element.className).split(" ").join(".") : "")) : ""; } }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__perf.cls += e.value; }).observe({ type: "layout-shift", buffered: true });
    new PerformanceObserver(l => { for (const e of l.getEntries()) window.__perf.long.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: "longtask", buffered: true });
  });
  if (TRACE && !warmFrom) await browser.startTracing(p, { path: ROOT + "docs/perf/" + label + "-trace.json", screenshots: true, categories: ["devtools.timeline", "v8.execute", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "toplevel", "blink.user_timing", "loading", "latencyInfo", "disabled-by-default-devtools.screenshot"] });
  const t0 = Date.now();
  await p.goto(base, { waitUntil: "load" });
  await p.waitForTimeout(5500);
  const out = await p.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0], paint = Object.fromEntries(performance.getEntriesByType("paint").map(e => [e.name, Math.round(e.startTime)]));
    const marks = Object.fromEntries(performance.getEntriesByType("mark").map(m => [m.name, Math.round(m.startTime)]));
    return { ttfb: Math.round(nav.responseStart), fcp: paint["first-contentful-paint"], lcp: Math.round(window.__perf.lcp), lcp_element: window.__perf.lcpEl,
      cls: +window.__perf.cls.toFixed(4), long_tasks_first_5s: window.__perf.long.filter(([s]) => s < 5000), dom_content_loaded: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd), marks };
  });
  // The vote: tap the first answer and watch frames until the verdict has settled (2 s).
  const vote = await p.evaluate(async () => {
    const b = document.querySelector("#today .ans, .slide[data-id=daily] .ans"); if (!b || b.disabled) return null;
    const frames = []; let last = performance.now(), on = true;
    const tick = t => { frames.push(t - last); last = t; if (on) requestAnimationFrame(tick); }; requestAnimationFrame(tick);
    const t0 = performance.now(); let firstPaint = null;
    b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); b.click();
    requestAnimationFrame(() => { firstPaint = performance.now() - t0; });
    await new Promise(r => setTimeout(r, 2000)); on = false;
    const long = frames.filter(f => f > 50).length, dropped = frames.filter(f => f > 34).length;
    return { tap_to_next_frame_ms: Math.round(firstPaint), frames: frames.length, frames_over_34ms: dropped, frames_over_50ms: long, worst_frame_ms: Math.round(Math.max(...frames)) };
  });
  if (TRACE && !warmFrom) await browser.stopTracing();
  await p.close();
  return { ...out, vote, wall_ms: Date.now() - t0, ctx };
}

mkdirSync(ROOT + "docs/perf", { recursive: true });
const server = await serve(8188), base = "http://localhost:8188/";
const browser = await chromium.launch();
const cold = await run(browser, base);
const warm = await run(browser, base, cold.ctx);
await browser.close(); server.close();
delete cold.ctx; delete warm.ctx;
if (TRACE){ const f = ROOT + "docs/perf/" + label + "-trace.json"; writeFileSync(f + ".gz", gzipSync(readFileSync(f))); execSync("rm " + JSON.stringify(f)); }
const result = { label, measured_at: new Date().toISOString(), profile: "412x823 DPR 2.625, Slow 4G (150 ms RTT, 1.6 Mbps), CPU 4x", bytes: firstLoadBytes(), cold, warm };
writeFileSync(ROOT + "docs/perf/" + label + ".json", JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
