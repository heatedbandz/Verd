// Lighthouse on the Debates pages, the way the budgets are written: mobile (Moto G Power class, Slow 4G, CPU 4x
// slower, Lighthouse's own simulation), the Debates code as a build ships it (one minified file, gzipped), on the
// harness database with seeded debates, votes and arguments. Writes docs/perf/debates-lighthouse.json.
// Budgets: Performance 90+, Accessibility 95+. With --assert it exits 1 if any page misses one (CI uses that).
//
//   node tools/lighthouse-debates.mjs [--assert]      (needs Postgres; Lighthouse comes from npx, or LIGHTHOUSE_BIN)
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { startHarness } from "../tests/debates-harness.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ASSERT = process.argv.includes("--assert"), BUDGET = { performance: 90, accessibility: 95 };
// The fake database gets any free port: a fixed one in the system's range for outgoing connections (32768 and up)
// was sometimes already taken by this script's own database connections, and the run failed with EADDRINUSE.
const h = await startHarness({ port: 5194, fakePort: 0, bundle: true });
const q = async (sql, args) => (await h.admin.query(sql, args)).rows;

// Something to show: twelve people voting and arguing on the open debates, and one closed into its verdict.
const people = [];
for (let i = 0; i < 12; i++) people.push((await h.account({ name: "lh_person" + i })).id);
const open = await q(`select id, kind from public.debates where status = 'open' order by id`);
const debate = open.find(d => d.kind === "debate"), fix = open.find(d => d.kind === "fixit");
for (const d of open.filter(d => d.kind !== "fixit"))
  for (let i = 0; i < 12; i++) await q(`insert into public.debate_votes (debate_id, user_id, side, first_side) values ($1, $2, $3, $3) on conflict do nothing`, [d.id, people[i], i % 3 === 2 ? 1 : 0]);
for (let i = 0; i < 6; i++) await q(`insert into public.arguments (debate_id, user_id, side, body, votes) values ($1, $2, $3, $4, $5)`,
  [debate.id, people[i], i % 3 === 2 ? 1 : 0, ["Teens are wired to sleep later; an 8 AM start fights biology.", "Districts that moved to 8:30 saw attendance go up.",
    "A later start pushes practice and jobs later, so kids just sleep later too.", "Fewer kids driving half-asleep is reason enough.", "Most parents' jobs start at 8 or 9 anyway.",
    "Buses run in tiers; moving one school moves the others."][i], 12 - i]);
await q(`insert into public.solutions (debate_id, user_id, body, votes) values ($1, $2, 'Open a second grab-and-go line for sandwiches', 6), ($1, $3, 'Stagger lunch by grade, five minutes apart', 4)`, [fix.id, people[0], people[1]]);
await q(`update public.debates set closes_at = now() - interval '1 minute', opens_at = now() - interval '25 hours' where id = $1`, [open.find(d => d.kind === "versus").id]);
await q(`select verd_private.job_close_debates()`); await q(`select verd_private.job_refresh_ranks()`);
await q(`insert into verd_private.job_log (job, ms, result) values ('close_debates', 0, '{}')`);
const closed = (await q(`select id from public.debates where status = 'closed' order by id limit 1`))[0].id;

const PAGES = { feed: "/debates", debate: "/debates/" + debate.id, fixit: "/debates/" + fix.id, verdict: `/debates/${closed}/verdict`, top10: "/debates/top" };
const bin = process.env.LIGHTHOUSE_BIN ? [process.env.LIGHTHOUSE_BIN] : ["npx", "--yes", "lighthouse@12.6.1"];
const dir = mkdtempSync(join(tmpdir(), "verd-lh-"));
const results = {};
let ok = true;
for (const [name, path] of Object.entries(PAGES)) {
  const out = join(dir, name + ".json");
  // Async: the harness (its web server and database stand-in) runs in this same process and must keep answering.
  await promisify(execFile)(bin[0], [...bin.slice(1), h.url + path, "--quiet", "--output=json", "--output-path=" + out, "--only-categories=performance,accessibility,best-practices",
    "--chrome-flags=--headless=new --no-sandbox --disable-gpu"], { env: { ...process.env, CHROME_PATH: chromium.executablePath() }, timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  const r = JSON.parse(readFileSync(out, "utf8")), a = r.audits, score = k => Math.round(r.categories[k].score * 100);
  results[name] = {
    url: path, performance: score("performance"), accessibility: score("accessibility"), best_practices: score("best-practices"),
    fcp_ms: Math.round(a["first-contentful-paint"].numericValue), lcp_ms: Math.round(a["largest-contentful-paint"].numericValue),
    tbt_ms: Math.round(a["total-blocking-time"].numericValue), cls: Math.round(a["cumulative-layout-shift"].numericValue * 1000) / 1000,
    transfer_kb: Math.round(a["total-byte-weight"].numericValue / 1024),
    accessibility_issues: Object.values(a).filter(x => x.score === 0 && r.categories.accessibility.auditRefs.some(ref => ref.id === x.id)).map(x => x.id)
  };
  if (results[name].performance < BUDGET.performance || results[name].accessibility < BUDGET.accessibility) ok = false;
  console.log(`${name.padEnd(8)} performance ${results[name].performance}  accessibility ${results[name].accessibility}  LCP ${results[name].lcp_ms} ms  TBT ${results[name].tbt_ms} ms  CLS ${results[name].cls}${results[name].accessibility_issues.length ? "  issues: " + results[name].accessibility_issues.join(", ") : ""}`);
}
rmSync(dir, { recursive: true, force: true });
await h.close();
mkdirSync(new URL("../docs/perf/", import.meta.url), { recursive: true });
writeFileSync(new URL("../docs/perf/debates-lighthouse.json", import.meta.url), JSON.stringify({ when: new Date().toISOString(), lighthouse: "12.6.1, mobile, simulated Slow 4G and 4x CPU",
  budget: BUDGET, pass: ok, pages: results }, null, 2) + "\n");
console.log(ok ? "PASS: every Debates page meets Performance 90+ and Accessibility 95+" : "FAIL: a page missed a budget");
if (ASSERT && !ok) process.exit(1);
