// /admin: Verd's numbers on one page (Workstream 16), for moderators only. The database checks that on every call
// (admin_metrics); for anyone else this page says so and shows nothing. Code-split like every route; not in the nav.
//
// The KPIs are this week's against last week's and against Verd's first week of measuring (the baseline). Below them,
// each day's count of every measured moment, and the last scheduled jobs. Totals only: no person, id or words.
import { loadCss } from "../load-css.js";
import { el, toast } from "../util.js";
import { METRICS } from "../metrics.js";

const styled = loadCss(new URL("../rewards.css", import.meta.url).href);
let root = null, ctx = null, days = 14;
export default {
  async mount(r, c){ await styled; root = r; ctx = c; await load(); },
  update(r, c){ ctx = c; },
  unmount(){ root = null; }
};

const KPIS = [
  ["time_to_first_vote_ms", "Time to first vote", v => v == null ? "–" : (v / 1000).toFixed(1) + " s", "lower"],
  ["vote_rate", "Vote rate", pct, "higher", "of visits to the question that voted"],
  ["share_rate", "Share rate", pct, "higher", "of verdicts seen that were shared"],
  ["next_day_return_rate", "Next-day return", pct, "higher", "of visitors back the next day"],
  ["friend_ask_answer_rate", "Friend asks answered", pct, "higher", "of asks with at least one answer"],
  ["guest_to_account_rate", "Guest to account", pct, "higher", "of sign-in prompts that ended signed in"],
  ["friend_guest_answers", "Guest answers via links", v => v == null ? "–" : String(v), "higher"],
  ["sessions", "Visits measured", v => v == null ? "–" : String(v), "higher", "a browser on a day"]
];
function pct(v){ return v == null ? "–" : v + "%"; }

async function load(){
  if (!root) return;
  const box = el("div", "ad"); box.append(el("h1", "", "Verd's numbers"));
  root.replaceChildren(box);
  if (!ctx.backend || ctx.backend.mode !== "live"){ box.append(el("p", "rw-p", "The numbers live in the database. This copy of Verd has none.")); return; }
  let a = null; try{ a = await ctx.backend.account(true); }catch{}
  if (!a || !a.moderator){ box.append(el("p", "rw-p", "This page is for Verd's moderators.")); return; }
  box.append(el("p", "rw-p", "Loading…"));
  let m;
  try{ m = await ctx.backend.rpc("admin_metrics", { days }, true); }
  catch(e){ box.lastChild.textContent = "Couldn't load the numbers. " + ((e && e.message) || ""); return; }
  box.lastChild.remove();
  box.append(el("p", "rw-faint", m.since ? "Measuring since " + new Date(m.since).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) +
    ". This week is the last 7 days; the baseline is the first 7 days measured." : "Nothing measured yet. Numbers appear as people use Verd."));
  const kpis = el("div", "ad-kpis");
  for (const [k, name, fmt, better, sub] of KPIS){
    const now = m.now && m.now[k], before = m.before && m.before[k], base = m.baseline && m.baseline[k];
    const c = el("div", "ad-kpi"); c.append(el("small", "", name), el("b", "", fmt(now)));
    const delta = (x, label) => {
      if (now == null || x == null) return label + " –";
      const d = now - x, up = d > 0, good = better === "higher" ? up : !up;
      return label + " " + fmt(x) + (d ? (up ? " ↑" : " ↓") + (good ? "" : " (worse)") : " (same)");
    };
    c.append(el("em", "", delta(before, "Last week")), el("em", "", delta(base, "Baseline")));
    if (sub) c.append(el("em", "", sub));
    kpis.append(c);
  }
  box.append(kpis);
  // Each day's counts.
  const names = METRICS.filter(n => (m.daily || []).some(d => d.counts && d.counts[n]));
  box.append(el("h2", "rw-h", "Every day, last " + days + " days"));
  if (!names.length) box.append(el("p", "rw-p", "No moments logged in this span."));
  else {
    const t = el("table", "ad-table"), head = el("tr");
    head.append(el("th", "", "Day"), ...names.map(n => el("th", "", n.replace(/_/g, " "))));
    t.append(head);
    for (const d of m.daily){ const r = el("tr"); r.append(el("td", "", d.day), ...names.map(n => el("td", "", String((d.counts && d.counts[n]) || 0)))); t.append(r); }
    const wrap = el("div", "ad-scroll"); wrap.append(t); box.append(wrap);
  }
  // The scheduled jobs.
  box.append(el("h2", "rw-h", "Scheduled jobs, latest 10"));
  if (!m.jobs || !m.jobs.length) box.append(el("p", "rw-p", "No job has run yet."));
  else {
    const t = el("table", "ad-table"), head = el("tr"); head.append(el("th", "", "Job"), el("th", "", "When"), el("th", "", "Result")); t.append(head);
    for (const j of m.jobs){
      const r = el("tr");
      r.append(el("td", "", j.job), el("td", "", new Date(j.t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })),
        el("td", "", j.error ? "Failed: " + j.error : typeof j.result === "object" ? JSON.stringify(j.result) : String(j.result ?? "done")));
      t.append(r);
    }
    const wrap = el("div", "ad-scroll"); wrap.append(t); box.append(wrap);
  }
  const more = el("div", "st-seg"); more.style.marginTop = "var(--space-4)";
  for (const n of [7, 14, 30, 90]){
    const b = el("button", "", n + " days"); b.type = "button"; b.setAttribute("aria-pressed", String(n === days));
    b.onclick = () => { days = n; load().catch(() => toast("Couldn't load. Try again.")); };
    more.append(b);
  }
  box.append(more);
}
