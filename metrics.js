// Measurement (Workstream 16): a few named moments, logged by Verd itself to its own database (log_metrics). No
// third-party tracker, no account id (the request goes signed out), no words anyone wrote: a random id for this
// browser, the moment's name, and a few short details (ms, space, kind, how, what, step, first). Browsers that send
// Global Privacy Control or Do Not Track send nothing.
//
//   import { metric } from "./metrics.js";
//   metric("vote", { ms: 3400, first: true });
//
// The names are the database's list (public.metric_events); anything else is dropped here and there. The admin page
// (/admin, moderators only) shows the totals and the KPIs.
import { CONFIG, LIVE } from "./api.js";

export const METRICS = Object.freeze([
  "view_question", "vote", "view_verdict", "predict_set", "share_tap", "invite_created", "signin_prompt_shown",
  "signin_completed", "friend_ask_created", "friend_answer_guest", "debate_argument_posted", "mind_changed",
  "queue_submit", "queue_upvote", "top10_entered", "return_next_day", "push_opt_in", "view_friends", "friend_answer", "view_debates"
]);
const KEYS = ["ms", "space", "kind", "how", "what", "step", "first"];
const quiet = () => { try{ return navigator.globalPrivacyControl === true || navigator.doNotTrack === "1"; }catch{ return false; } };

let queue = [], timer = 0, sid = null;
function sessionId(){
  if (sid) return sid;
  try{
    sid = localStorage.getItem("es_sid");
    if (!sid){ sid = "s" + (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 24); localStorage.setItem("es_sid", sid); }
  }catch{ sid = "t" + Math.random().toString(36).slice(2, 14); }
  return sid;
}
// Only the allowed keys, short values only (the database checks again).
export function cleanProps(p){
  const o = {};
  for (const k of KEYS){
    const v = p && p[k];
    if (typeof v === "number" && isFinite(v)) o[k] = Math.round(v);
    else if (typeof v === "boolean") o[k] = v;
    else if (typeof v === "string" && v.length <= 24) o[k] = v;
  }
  return o;
}
export function metric(name, props = {}){
  if (!METRICS.includes(name) || quiet()) return false;
  queue.push({ n: name, p: cleanProps(props) });
  try{ dispatchEvent(new CustomEvent("verd:metric-logged", { detail: { name, props: cleanProps(props) } })); }catch{}
  clearTimeout(timer);
  if (queue.length >= 20) flush(); else timer = setTimeout(flush, 3000);
  return true;
}
export function flush(){
  clearTimeout(timer);
  if (!queue.length) return;
  const batch = queue.splice(0, 20);
  if (!LIVE) return;
  try{
    fetch(CONFIG.supabaseUrl.replace(/\/+$/, "") + "/rest/v1/rpc/log_metrics", {
      method: "POST", keepalive: true,
      headers: { apikey: CONFIG.supabaseKey, "Content-Type": "application/json" },
      body: JSON.stringify({ sid: sessionId(), batch })
    }).catch(() => {});
  }catch{}
  if (queue.length) flush();
}
if (typeof addEventListener === "function"){
  addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
}

// The page's own moments, from the events Today and the rest already send (today.js, events.js).
let started = false;
export function watchPage(){
  if (started) return; started = true;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  try{
    const last = localStorage.getItem("es_lastDay");
    const y = new Date(Date.now() - 864e5).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
    if (last === y) metric("return_next_day");
    localStorage.setItem("es_lastDay", today);
  }catch{}
  if (location.pathname === "/") metric("view_question", { ms: performance.now() });
  document.addEventListener("verd:voted", () => {
    let first = false; try{ first = !localStorage.getItem("es_votedOnce"); localStorage.setItem("es_votedOnce", "1"); }catch{}
    metric("vote", { ms: performance.now(), first, space: "today" });
  });
  document.addEventListener("verd:verdict", e => metric("view_verdict", { first: !!(e.detail && e.detail.first) }));
  addEventListener("verd:event", e => {
    const d = e.detail || {};
    if (d.type === "share") metric("share_tap", { what: (d.payload && d.payload.what) || "verdict" });
    // Thread 1 names the kind of invite "kind" (link, qr, ask_friend, joined); Friends names it "what".
    if (d.type === "invite_created"){ const p = d.payload || {}; metric("invite_created", { what: p.what || p.kind || "link" }); }
    if (d.type === "queue_submit") metric("queue_submit");
    if (d.type === "queue_upvote") metric("queue_upvote");
  });
  // Screens that don't import this file ask for a moment by window event: "verd:metric" (Thread 1's sign-in sheet)
  // or "verd:metric-request" (Debates). Each is logged once; what's logged is announced as "verd:metric-logged".
  const ask = e => { const d = e.detail || {}; if (typeof d.name === "string") metric(d.name, d.props || {}); };
  addEventListener("verd:metric", ask);
  addEventListener("verd:metric-request", ask);
}
