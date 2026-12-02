// Today: the question, two (to four) big answers, the verdict, and a short finite page below it.
//
// The page paints the question before this file arrives (index.html), so this file takes over what's on screen:
// it never rebuilds the question, and answering never moves anything above the fold.
//
// For Thread 3, the Predict slot: <div id="predictSlot"> sits between the answers and the verdict, empty and taking no
// room until used.
//   import { registerBeforeReveal } from "./today.js";
//   registerBeforeReveal(async (slotEl, { day, choice, options }) => { ...resolve when set or skipped });
// The reveal waits for every registered promise (at most 15 seconds). With none registered it follows the tap at once.
import { $, el, store, toast, calm, afterPaint, haptics, countUp, icon, pluralize, idle } from "./util.js";
import { S, qFor, learnQ, pruneQ, dayKey, nextAt, mine, saveVote, dropVote, bumpStreak, streakShown, myPlace, placeSet, topicName,
  COUNTRIES, refreshDay, answeredDays } from "./state.js";
import { shares, sum, num, countdown } from "./core.js";
import { registerRail } from "./router.js";

const beforeReveal = [];
export function registerBeforeReveal(fn){ if (typeof fn === "function") beforeReveal.push(fn); }

// The early read and the verdict (Workstream 4): under 25 votes the raw counts ("3 of 4"), from 25 the percentages
// still called an early read, and from 50 the verdict. Below the database's minimum (3) only how many answered.
export const EARLY = 25, VERDICT = 50;
const LEVEL_NAMES = { world: "World", country: "Country", state: "State", city: "City" };

let ctx = null, q = null, res = null, unwatch = null, revealing = false, failed = false, scope = store.get("scope", "world");
// pending: your answer is saved on this phone but hasn't reached the database yet (no signal). The card says so and
// shows no counts until it's in, so a number never looks like it includes you when it doesn't.
let pending = false;
export function setPending(v){ if (pending !== v){ pending = v; paint(); } }
const ANS = ["a", "b", "c", "d"];

// ---------- What the numbers allow us to say ----------
// The level shown: the scope you picked when its split can be shown, else the world.
function level(r){
  if (!r) return null;
  if (scope !== "world" && r[scope] && r[scope].counts) return { key: scope, ...r[scope] };
  return r.world ? { key: "world", ...r.world } : null;
}
export function readOf(r, choice){
  const lv = level(r);
  if (!r || r.mode === "device") return { kind: "device" };
  if (!lv) return { kind: "loading" };
  if (!lv.counts) return { kind: "few", n: lv.n, min: (r.min && r.min.world) || 3 };
  const n = sum(lv.counts), p = shares(lv.counts), top = Math.max(...lv.counts);
  const kind = n >= VERDICT ? "verdict" : n >= EARLY ? "early-pct" : "early";
  const sorted = [...p].sort((a, b) => b - a), close = n >= EARLY && sorted[0] - sorted[1] <= 10;
  return { kind, n, counts: lv.counts, p, mine: choice, share: choice != null ? p[choice] : null, withMost: choice != null && lv.counts[choice] === top,
    winner: lv.counts.filter(c => c === top).length > 1 ? -1 : lv.counts.indexOf(top), close, level: lv.key };
}

// ---------- Painting ----------
const card = () => $("qcard");
function answerLabel(i){ return q.answers[i] + ". " + q.text; }
function paintQuestion(){
  const n = S.today + 1;
  $("qNo").textContent = "Today's question · No. " + n;
  if ($("qText").textContent !== q.text) $("qText").textContent = q.text;
  $("qText").classList.toggle("q-long", q.text.length > 90);
  $("qText").classList.toggle("q-mid", q.text.length > 55 && q.text.length <= 90);
  const asked = $("qAsked");
  asked.hidden = !q.from_queue;
  if (q.from_queue) asked.textContent = (q.asked_by ? "Asked by @" + q.asked_by : "Asked by someone on Verd") + " · #1 in the queue";
  const box = $("answers");
  let btns = [...box.querySelectorAll(".ans")];
  if (btns.length !== q.answers.length){ box.replaceChildren(); btns = q.answers.map(() => { const b = el("button", "ans"); b.type = "button"; b.append(el("span", "ans-fill"), el("span", "ans-label"), el("span", "ans-val")); box.append(b); return b; }); }
  box.classList.toggle("answers-many", q.answers.length > 2);
  btns.forEach((b, i) => {
    b.dataset.i = i; b.className = b.className.replace(/\bans-[abcd]\b/g, "").trim() + " ans-" + ANS[i];
    const l = b.querySelector(".ans-label"); if (l.textContent !== q.answers[i]) l.textContent = q.answers[i];
    b.setAttribute("aria-label", answerLabel(i));
  });
}

// The whole card from what's known: your answer, the results, and whether they could be loaded.
export function paint(){
  if (!q) return;
  const m = mine(), r = res, c = card(), btns = [...$("answers").querySelectorAll(".ans")];
  const read = m ? readOf(r, m.choice) : null, shown = m && read && !pending && ["early", "early-pct", "verdict"].includes(read.kind);
  c.dataset.state = !m ? "open" : revealing ? "sending" : pending ? "waiting" : read.kind;
  btns.forEach((b, i) => {
    const on = m && m.choice === i;
    b.classList.toggle("ans-mine", !!on);
    b.disabled = !!m;
    b.setAttribute("aria-pressed", on ? "true" : "false");
    const val = b.querySelector(".ans-val"), fill = b.querySelector(".ans-fill");
    if (shown && !revealing){
      const v = read.kind === "early" ? num(read.counts[i]) : read.p[i] + "%";
      if (val.textContent !== v){ if (val.dataset.anim !== "1" || calm()) val.textContent = v; }
      fill.style.transform = "scaleX(" + (read.counts[i] / Math.max(1, Math.max(...read.counts))) + ")";
      b.classList.toggle("ans-top", read.winner === i);
      b.setAttribute("aria-label", answerLabel(i) + ". " + (read.kind === "early" ? read.counts[i] + " of " + read.n : read.p[i] + " percent") + (on ? ". Your answer." : "."));
    } else {
      val.textContent = on && m ? "Your pick" : "";
      fill.style.transform = "scaleX(0)";
      b.classList.remove("ans-top");
      b.setAttribute("aria-label", answerLabel(i) + (on ? ". Your answer." : ""));
    }
  });
  paintStatus(m, read);
  $("vacts").classList.toggle("on", !!m && !revealing);
  paintScope();
  paintStreak();
}

function paintStatus(m, read){
  const main = $("statusMain"), sub = $("statusSub"), unlock = $("unlock");
  let a = "", b = "", bar = null;
  const total = res && res.world ? res.world.n : null;
  if (!m){
    a = "Pick one. Then see how the world answered.";
    b = total ? pluralize(total, "vote", "votes") + " so far" : "";
  } else if (revealing){
    a = "Your answer is in."; b = "Counting the votes…";
  } else if (pending){
    a = "Your answer is saved."; b = "It counts as soon as you're back online.";
  } else if (failed && (!read || read.kind === "loading")){
    a = "Your answer is in."; b = "Couldn't load the count. Pull down or tap Retry.";
  } else if (read.kind === "device"){
    a = "Your answer is in."; b = "This copy of Verd isn't connected to its database, so there are no other votes to show.";
  } else if (read.kind === "loading"){
    a = "Your answer is in."; b = "Counting the votes…";
  } else if (read.kind === "few"){
    a = read.n <= 1 ? "You're the first to answer." : "You're one of the first " + read.n + ".";
    b = "The split shows from " + read.min + " votes."; bar = read.n;
  } else {
    const where = read.level === "world" ? "" : " in " + placeName(read.level);
    if (read.kind === "early"){
      a = read.counts[m.choice] + " of " + read.n + " picked " + q.answers[m.choice] + where + ".";
      b = "Early read · " + pluralize(read.n, "vote", "votes");
    } else {
      a = (read.withMost ? "You're with the " : "You're in the ") + read.share + "%" + where + ".";
      const w = read.winner >= 0 ? (read.level === "world" ? "The world picked " : "Most picked ") + q.answers[read.winner] : "It's a tie";
      b = (read.kind === "early-pct" ? "Early read · " : "") + w + " · " + pluralize(read.n, "vote", "votes") + (read.close ? " · This one is splitting people." : "");
    }
    if (read.n < VERDICT) bar = read.n;
  }
  if (main.textContent !== a) main.textContent = a;
  if (sub.textContent !== b) sub.textContent = b;
  unlock.hidden = bar == null;
  if (bar != null){
    $("unlockFill").style.transform = "scaleX(" + Math.min(1, bar / VERDICT) + ")";
    $("unlockText").textContent = "Verdict unlocks at " + VERDICT + " votes. Send it to a friend.";
  }
}
const placeName = lv => { const p = myPlace(); return lv === "country" ? COUNTRIES[p.country] || "your country" : lv === "state" ? p.state || "your state" : p.city || "your city"; };

// The scope chip: World, and a place only once you've set one and it has enough votes to show.
function paintScope(){
  const lv = level(res), key = lv ? lv.key : "world";
  $("scopeLabel").textContent = key === "world" ? "World" : placeName(key);
}
export function scopeOptions(){
  const out = [{ key: "world", label: "World", sub: "Everyone on Verd", on: true }];
  if (!placeSet()) return { out, nearMe: true };
  for (const k of ["country", "state", "city"]){
    const lv = res && res[k];
    if (lv && lv.counts && sum(lv.counts) >= 3) out.push({ key: k, label: placeName(k), sub: LEVEL_NAMES[k], on: true });
  }
  return { out, nearMe: out.length === 1 };
}
export function setScope(k){ scope = k; store.set("scope", k); paint(); }

function paintStreak(){
  const n = streakShown(), chip = $("streakChip");
  chip.hidden = !n || document.documentElement.classList.contains("calm");
  if (!chip.hidden){ chip.innerHTML = icon("flame") + "<b>" + n + "</b>"; chip.setAttribute("aria-label", n + "-day streak"); }
}

// ---------- The vote ----------
// Tap feedback is CSS (:active, within the frame). The answer locks at once, the haptic ticks, and the vote goes to
// the outbox; the reveal follows when the count arrives. If the database says no for good, it's taken back.
export async function vote(i, from){
  if (!q || mine() || i == null || i < 0 || i >= q.answers.length) return;
  const day = S.todayKey, t0 = performance.now();
  try{ performance.mark("vote_tap"); }catch{}
  haptics.light();
  saveVote(day, { choice: i, t: Date.now(), q: q.text });
  revealing = true; failed = false;
  const { used, earned } = bumpStreak();
  paint();
  // The first answer is the explanation: the "what is a verd" card goes away for good.
  const ex = $("explainer"); if (ex && !ex.hidden){ ex.hidden = true; store.set("explained", true); }
  const btn = $("answers").querySelectorAll(".ans")[i]; if (btn && !calm()){ btn.classList.add("ans-pop"); setTimeout(() => btn.classList.remove("ans-pop"), 320); }
  if (from !== "early") afterPaint(() => { try{ performance.measure("time_to_first_vote", { start: 0, end: performance.now() }); }catch{} });
  document.dispatchEvent(new CustomEvent("verd:voted", { detail: { day, choice: i } }));
  // Thread 3's Predict slot runs before the reveal.
  if (beforeReveal.length){
    const slot = $("predictSlot");
    try{ await Promise.race([Promise.all(beforeReveal.map(fn => fn(slot, { day, choice: i, options: q.answers.slice() }))), new Promise(r => setTimeout(r, 15000))]); }catch{}
  }
  let sent = null;
  try{ sent = await ctx.backend.vote(day, i, q.answers.length, myPlace(), q.text); }catch{ sent = false; }
  if (!mine(day)){ revealing = false; paint(); return; }   // taken back (the outbox dropped it)
  revealing = false;
  pending = sent === false && ctx.backend.mode === "live";
  if (pending){
    toast("Saved. It'll send when you're back online.");
    document.dispatchEvent(new CustomEvent("verd:offline", { detail: true }));
  }
  if (used) setTimeout(() => toast("Streak freeze used. Your streak is safe."), 400);
  else if (earned) setTimeout(() => toast("You earned a streak freeze: one missed day won't break your streak."), 400);
  reveal(t0);
}

// The verdict arrives: the bars grow (transform only) and the numbers count up in under 600 ms.
function reveal(t0){
  const m = mine(), read = m ? readOf(res, m.choice) : null;
  paint(); paintBelow();
  if (pending) return;   // the reveal comes when the answer reaches the database
  if (read && ["early", "early-pct", "verdict"].includes(read.kind)){
    haptics.success();
    if (!calm()){
      $("answers").querySelectorAll(".ans").forEach((b, i) => {
        const val = b.querySelector(".ans-val"); val.dataset.anim = "1";
        countUp(val, read.kind === "early" ? read.counts[i] : read.p[i], read.kind === "early" ? "" : "%", 560);
        setTimeout(() => { delete val.dataset.anim; }, 600);
      });
    }
    keepShare(m, read);
    try{ performance.measure("vote_to_verdict_ms", { start: t0 || 0, end: performance.now() }); }catch{}
    document.dispatchEvent(new CustomEvent("verd:verdict", { detail: { day: S.todayKey, first: !store.get("hadVerdict", false), read } }));
    store.set("hadVerdict", true);
  }
}
// How your answer did once the count is in (your opinion type and your week use it).
function keepShare(m, read){
  if (!read || read.level !== "world" || read.n < EARLY) return;
  const share = read.p[m.choice], majority = read.withMost;
  if (m.share === share && m.majority === majority) return;
  saveVote(S.todayKey, { ...m, share, majority });
}

function onResults(r){
  if (r === null){ failed = true; paint(); document.dispatchEvent(new CustomEvent("verd:offline", { detail: true })); return; }
  failed = false; document.dispatchEvent(new CustomEvent("verd:offline", { detail: false }));
  const had = res, was = pending; res = r;
  if (r.mine != null) pending = false;
  // The database knows your answer from another phone: keep it here too.
  if (r.mine != null && !mine()){ saveVote(S.todayKey, { choice: r.mine, t: Date.now(), q: q.text }); }
  paintBelow();
  if (revealing) return;
  const m = mine(), before = had && m ? readOf(had, m.choice).kind : null, now = m ? readOf(r, m.choice).kind : null;
  const shows = k => ["early", "early-pct", "verdict"].includes(k);
  if (m && ((before && !shows(before)) || (was && !pending)) && shows(now)) reveal();
  else { paint(); if (m && now) keepShare(m, readOf(r, m.choice)); }
  paintBelow();
}

// ---------- Below the fold: a short, finite page ----------
const BELOW = [];
// Extra sections other threads can add between the built-in ones: { id, order, render(el, ctx) } (built-in: 10 yesterday,
// 20 tomorrow's question, 30 past verdicts, 40 ask the world, 90 the end).
export function registerTodaySection(s){ BELOW.push({ order: 50, ...s }); }
let yres = null, queueTop = store.get("queueTop", null), belowT = 0;
function paintBelow(){ clearTimeout(belowT); belowT = setTimeout(drawBelow, 30); }
function drawBelow(){
  const box = $("below"); if (!box || !q) return;
  // Thread 3's look settings (es_look): extras puts yesterday, queue and archive in your order; hidden leaves ids out.
  const look = store.get("look", null) || {}, order = Array.isArray(look.extras) ? look.extras : null, hide = new Set(Array.isArray(look.hidden) ? look.hidden : []);
  loadComments();
  const own = [{ id: "yesterday", order: 10, render: yesterdayCard }, { id: "queue", order: 20, render: queueCard }, { id: "archive", order: 30, render: archiveCard }];
  if (order) own.forEach(p => { const i = order.indexOf(p.id); if (i >= 0) p.order = 10 + i * 10; });
  const parts = [
    { id: "comments", order: 2, render: commentsCard },
    { id: "debate", order: 8, render: debateCard },
    ...own,
    { id: "ask", order: 40, render: askCard },
    ...BELOW,
    { id: "end", order: 90, render: endCard }
  ].filter(p => !p.id || p.id === "end" || !hide.has(p.id)).sort((a, b) => a.order - b.order);
  const frag = document.createDocumentFragment();
  for (const p of parts){ const sec = el("section", "tcard"); try{ if (p.render(sec, ctx) !== false && sec.childNodes.length) frag.append(sec); }catch{} }
  box.replaceChildren(frag);
}

// ---------- Comments, right under the verdict: one tap away, never two ----------
// The newest few show in the list itself; tapping any of them, "See all" or "Add yours" opens the full sheet. Open once
// you've answered (the database's rule: nobody is swayed before they pick).
let cm = null, cmDay = null, cmBusy = false;
function loadComments(force){
  const b = ctx && ctx.backend;
  if (!b || b.mode !== "live" || !mine() || cmBusy || (!force && cmDay === S.todayKey)) return;
  cmBusy = true;
  b.comments.list(S.todayKey, null).then(r => { cm = r; cmDay = S.todayKey; paintCommentBtn(); paintBelow(); }).catch(() => {}).finally(() => { cmBusy = false; });
}
addEventListener("verd:comments", () => loadComments(true));
const cmItems = () => (cmDay === S.todayKey && cm && cm.items) || [];
const cmCount = () => { const n = cmItems().length; return n >= 30 ? "30+" : n ? String(n) : ""; };
function paintCommentBtn(){
  const b = $("commentBtn"); if (!b) return;
  const n = cmCount(); b.querySelector(".icon-badge").textContent = n;
  b.setAttribute("aria-label", n ? "Comments, " + n : "Comments");
}
function commentsCard(sec){
  if (ctx.backend.mode !== "live") return false;
  const open = () => ctx.openComments(S.todayKey), items = cmItems();
  sec.classList.add("tcard-cm");
  const h = el("h2", "tcard-h"); h.innerHTML = icon("comment") + "<span>Comments</span>";
  if (!mine()){ sec.append(h, el("p", "tcard-p", "Answer to see what everyone is saying.")); return; }
  if (items.length){ const all = el("button", "tcard-more", "See all " + cmCount()); all.type = "button"; all.onclick = open; h.append(all); }
  sec.append(h);
  for (const c of items.slice(0, 2)){
    const r = el("button", "cm-row"); r.type = "button"; r.onclick = open;
    const m = el("span", "cm-m"); m.append(el("b", "", c.by ? "@" + c.by : "Someone on Verd"));
    if (q.answers[c.side] != null) m.append(el("span", "side side-" + ANS[c.side], q.answers[c.side]));
    r.append(m, el("span", "cm-t", c.body)); sec.append(r);
  }
  const add = el("button", "cm-add"); add.type = "button"; add.onclick = open;
  add.append(el("span", "", items.length ? "Add your take…" : "Say why you picked it…"));
  sec.append(add);
}

// ---------- The debate everyone's in right now, from the arena ----------
let hotDebate = store.get("hotDebate", null);
function debateCard(sec){
  if (!ctx.flag("FEATURE_DEBATES") || !hotDebate || !hotDebate.id) return false;
  const a = el("a", "tlink-card row-link"); a.href = "/debates/" + hotDebate.id; a.dataset.route = "";
  const t = el("span"); t.append(el("b", "", hotDebate.title), el("small", "", ["Hot in Debates", hotDebate.votes ? pluralize(hotDebate.votes, "vote", "votes") : "", hotDebate.args ? pluralize(hotDebate.args, "argument", "arguments") : ""].filter(Boolean).join(" · ")));
  a.innerHTML = icon("debates"); a.append(t); a.insertAdjacentHTML("beforeend", icon("right"));
  sec.classList.add("tcard-flat"); sec.append(a);
}
function loadDebate(){
  if (!ctx.flag("FEATURE_DEBATES") || ctx.backend.mode !== "live") return;
  ctx.backend.rpc("debates_feed", { f: "hot", lim: 1 }).then(r => {
    const d = r && !r.off && r.items && r.items[0];
    const k = (d && d.counts) || {};
    hotDebate = d ? { id: d.id, title: d.title, votes: (+k.a || 0) + (+k.b || 0), args: +k.args || +k.solutions || 0 } : null;
    store.set("hotDebate", hotDebate); paintBelow();
  }).catch(() => {});
}

function yesterdayCard(sec, opts = {}){
  const yq = qFor(S.today - 1), lv = yres && yres.world, counts = lv && lv.counts;
  if (S.today < 1) return false;
  sec.classList.add("tcard-yday");
  const h = el("h2", "tcard-h"); h.innerHTML = icon("archive") + "<span>Yesterday's verdict</span>"; sec.append(h);
  const link = el("a", "yday"); link.href = "/archive?d=" + dayKey(S.today - 1); link.dataset.route = "";
  link.append(el("p", "yday-q", yq.text));
  if (counts && sum(counts) >= 3){
    const p = shares(counts), top = counts.indexOf(Math.max(...counts)), n = sum(counts);
    const row = el("div", "split"); row.setAttribute("aria-hidden", "true");
    counts.forEach((c, i) => { const s = el("i", "split-seg seg-" + ANS[i]); s.style.flexGrow = Math.max(c, 0.0001); row.append(s); });
    link.append(row, el("p", "yday-v", (n >= EARLY ? p[top] + "% picked " : num(counts[top]) + " of " + num(n) + " picked ") + yq.answers[top] + (n >= EARLY ? "" : " (early read)") + "."));
    const my = mine(dayKey(S.today - 1));
    if (my) link.append(el("p", "yday-me", "You picked " + yq.answers[my.choice] + (n >= EARLY ? ", with " + p[my.choice] + "%." : ".")));
  } else link.append(el("p", "yday-v", lv ? (lv.n ? pluralize(lv.n, "vote", "votes") + ". Too few for a split." : "Nobody answered.") : "See how it ended."));
  sec.append(link);
  if (opts.rail) return;
}

function queueCard(sec){
  if (ctx.backend.mode !== "live" || !queueTop) return false;
  const items = (queueTop.items || []).slice(0, 3);
  const left = countdown(nextAt(S.today) - Date.now());
  // Nothing asked yet: one row to the queue. Questions waiting: the top three to upvote right here.
  if (!items.length){
    const a = el("a", "tlink-card row-link"); a.href = "/queue"; a.dataset.route = "";
    a.innerHTML = icon("up") + "<span><b>Pick tomorrow's question</b><small>Nobody has asked yet. The most upvoted runs as a daily question.</small></span>" + icon("right");
    sec.classList.add("tcard-flat"); sec.append(a); return;
  }
  const h = el("h2", "tcard-h"); h.innerHTML = icon("up") + "<span>Pick tomorrow's question</span>";
  const more = el("a", "tcard-more", queueTop.total > 3 ? "All " + queueTop.total : "Open"); more.href = "/queue"; more.dataset.route = ""; h.append(more);
  sec.append(h, el("p", "tcard-p", "The most upvoted with " + queueTop.min_upvotes + "+ upvotes runs tomorrow. Picked in " + left + "."));
  const list = el("ol", "qlist");
  for (const it of items) list.append(queueRow(it, queueTop));
  sec.append(list);
}
export function queueRow(it, meta, onChange){
  const li = el("li", "qrow"), up = el("button", "upv" + (it.upvoted ? " on" : "")); up.type = "button";
  const can = meta && meta.can_upvote && !it.mine;
  up.innerHTML = icon("up") + "<b>" + num(it.upvotes) + "</b>";
  up.setAttribute("aria-label", (it.upvoted ? "Remove your upvote. " : "Upvote. ") + num(it.upvotes) + " upvotes. " + it.text);
  up.setAttribute("aria-pressed", it.upvoted ? "true" : "false");
  up.onclick = async () => {
    if (it.mine){ toast("You can't upvote your own question."); return; }
    if (!can){ toast("Answer " + ((meta && meta.voter_days) || 3) + " daily questions to upvote. You've answered " + Math.max(meta ? meta.my_days : 0, answeredDays()) + "."); return; }
    const was = { upvoted: it.upvoted, upvotes: it.upvotes };
    it.upvoted = !it.upvoted; it.upvotes += it.upvoted ? 1 : -1; haptics.light();
    up.classList.toggle("on", it.upvoted); up.querySelector("b").textContent = num(it.upvotes); up.setAttribute("aria-pressed", it.upvoted ? "true" : "false");
    try{ await ctx.backend.queue.upvote(it.id, it.upvoted); if (onChange) onChange(it); }
    catch(e){ Object.assign(it, was); up.classList.toggle("on", it.upvoted); up.querySelector("b").textContent = num(it.upvotes); toast((e && e.message) || "Couldn't upvote. Try again."); }
  };
  const txt = el("div", "qrow-t");
  txt.append(el("p", "qrow-q", it.text), el("p", "qrow-m", "#" + it.rank + (it.asked_by ? " · @" + it.asked_by : "") + (it.mine ? " · Yours" : "")));
  li.append(up, txt);
  return li;
}

function archiveCard(sec){
  const a = el("a", "tlink-card row-link"); a.href = "/archive"; a.dataset.route = "";
  a.innerHTML = icon("search") + "<span><b>Past verdicts</b><small>Every daily question. Search them.</small></span>" + icon("right");
  sec.classList.add("tcard-flat"); sec.append(a);
}
function askCard(sec){
  const a = el("a", "tlink-card row-link"); a.href = "/queue?ask=1"; a.dataset.route = "";
  a.innerHTML = icon("globe") + "<span><b>Ask the world</b><small>The most upvoted becomes a daily question.</small></span>" + icon("right");
  sec.classList.add("tcard-flat"); sec.append(a);
}

// The end of Today. Not answered: back up to the question. Answered: when the next one opens, and what to do now.
function endCard(sec){
  const m = mine();
  sec.classList.add("tcard-end");
  if (!m){
    sec.append(el("h2", "tcard-h", "Today's question is waiting"), el("p", "tcard-p", "It takes ten seconds. Your answer shows you where you stand."));
    const b = el("button", "btn btn-primary", "Answer today's question"); b.type = "button";
    b.onclick = () => { scrollTo({ top: 0, behavior: calm() ? "auto" : "smooth" }); const f = $("answers").querySelector(".ans"); if (f) f.focus({ preventScroll: true }); };
    sec.append(b);
    return;
  }
  const left = countdown(nextAt(S.today) - Date.now());
  const p = el("p", "tcard-p"); p.append("You're in. The next question opens in ", el("b", "countdown", left), ".");
  sec.append(p);
  const nt = store.get("nextTopic", null);
  if (nt && nt.day === S.todayKey && nt.topic) sec.append(el("p", "tcard-p", "Tomorrow's topic: " + topicName(nt.topic) + "."));
  else if (nt && nt.day === S.todayKey && nt.fromQueue) sec.append(el("p", "tcard-p", "Tomorrow's question comes from the queue."));
  const row = el("div", "tcard-acts");
  const remind = el("button", "btn btn-ghost"); remind.type = "button"; remind.innerHTML = icon("calendar") + "<span>Remind me</span>";
  remind.onclick = () => remindMe();
  const ask = el("button", "btn btn-ghost"); ask.type = "button"; ask.innerHTML = icon("ask") + "<span>Ask a friend</span>";
  ask.onclick = () => ctx.askFriend();
  row.append(remind, ask);
  sec.append(row);
}

// Remind me: a calendar event at the moment the next question opens. No notifications, ever: your calendar reminds you.
export function remindMe(){
  const at = nextAt(S.today), stamp = t => new Date(t).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const url = location.origin + "/";
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Verd//Daily question//EN", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    "UID:verd-" + dayKey(S.today + 1) + "@" + location.hostname, "DTSTAMP:" + stamp(Date.now()), "DTSTART:" + stamp(at), "DTEND:" + stamp(at + 15 * 60000),
    "SUMMARY:Verd: today's question is out", "DESCRIPTION:One question for the whole world. Answer\\, then see the verdict. " + url, "URL:" + url,
    "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const a = el("a"); a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" })); a.download = "verd-tomorrow.ics";
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast("Added to your calendar file. Open it to save the reminder.");
}

// ---------- Desktop rail: yesterday's verdict and the countdown ----------
registerRail({ space: "today", render(box){
  const y = el("section", "tcard"); if (yesterdayCard(y, { rail: true }) !== false) box.append(y);
  const c = el("section", "tcard"), left = countdown(nextAt(S.today) - Date.now());
  c.append(el("h2", "tcard-h", "Next question"));
  const p = el("p", "rail-count"); p.append(el("b", "countdown", left)); c.append(p, el("p", "tcard-p", "A new question opens at midnight in Los Angeles."));
  box.append(c);
} });

// ---------- Starting up ----------
// ctx: { backend, toast, askFriend, shareVerdict, openMore, openScope, navigate }
export function mountToday(c){
  ctx = c;
  q = qFor(S.today);
  paintQuestion();
  // The page's own early-tap handlers (index.html) step aside: from here every tap goes through vote().
  $("answers").querySelectorAll(".ans").forEach(b => { b.onclick = null; });
  $("answers").addEventListener("click", e => { const b = e.target.closest(".ans"); if (b && !b.disabled) vote(+b.dataset.i); });
  $("shareBtn").onclick = () => ctx.shareVerdict();
  $("askBtn").onclick = () => ctx.askFriend();
  $("moreBtn").onclick = () => ctx.openMore();
  $("commentBtn").onclick = () => ctx.openComments(S.todayKey);
  $("scopeChip").onclick = () => ctx.openScope();
  const ex = $("explainer");
  if (ex){ const x = ex.querySelector("button"); if (x) x.onclick = () => { ex.hidden = true; store.set("explained", true); }; }
  watch();
  paint(); drawBelow();
  // An answer tapped before this file arrived (index.html kept it).
  const early = window.verdTap; window.verdTap = null;
  if (early && early.day === S.todayKey && early.q === q.text && !mine()) vote(early.i, "early");
  try{ performance.mark("today_ready"); }catch{}
}
function watch(){
  if (unwatch) unwatch();
  unwatch = ctx.backend.watch(S.todayKey, q.answers.length, myPlace(), onResults);
}
// Yesterday's final count (open to everyone) and the queue's top three, once the browser is idle.
export function loadExtras(){
  const b = ctx.backend; if (b.mode !== "live") return;
  if (S.today >= 1){
    const yk = dayKey(S.today - 1), yq = qFor(S.today - 1);
    yres = store.get("res:" + yk, null); if (yres) paintBelow();
    b.results(yk, yq.answers.length, myPlace()).then(r => { yres = r; paintBelow(); ctx.refreshRail && ctx.refreshRail(); }).catch(() => {});
  }
  refreshQueue();
  loadDebate();
}
export function refreshQueue(){
  const b = ctx.backend; if (b.mode !== "live") return Promise.resolve();
  return b.queue.list(3).then(r => { queueTop = r; store.set("queueTop", { ...r, at: Date.now() }); paintBelow(); }).catch(() => {});
}

// The database says which day it is and what today's question is. Another day (the phone's clock is off, or midnight
// passed): Today starts over on the right one. Another question for the same day (the queue picked it, or an editor
// changed it): the words are swapped in place, and an answer tapped on the old words is taken back before it's sent.
export async function checkToday(){
  const b = ctx.backend; if (b.mode !== "live") return;
  let r = null;
  try{ r = await b.question(); }catch{ return; }
  if (!r || !r.today) return;
  store.set("serverDay", { n: Math.round((Date.parse(r.today + "T00:00:00Z") - Date.parse(dayKey(0) + "T00:00:00Z")) / 864e5), until: r.next_at });
  store.set("nextTopic", { day: r.today, topic: r.next_topic || null, fromQueue: !!r.next_from_queue });
  learnQ(r); pruneQ(S.today);
  const dayMoved = refreshDay(), now = qFor(S.today);
  if (dayMoved || now.text !== q.text || now.asked_by !== q.asked_by){
    const m = mine();
    if (m && m.q && m.q !== now.text && ctx.backend.outbox && await ctx.backend.outbox.has("vote:" + S.todayKey)){
      await ctx.backend.outbox.remove("vote:" + S.todayKey); dropVote(S.todayKey);
      toast("Today's question just changed. Tap your answer again.");
    }
    q = now; res = null; paintQuestion(); watch(); paint(); paintBelow();
  }
}
// Called every minute: countdowns, and a new day at midnight.
export function tick(){
  if (refreshDay()){ q = qFor(S.today); res = null; paintQuestion(); watch(); paint(); checkToday(); }
  const left = countdown(nextAt(S.today) - Date.now());
  document.querySelectorAll(".countdown").forEach(e => { e.textContent = left; });
}
export const todayQuestion = () => q;
export const todayResults = () => res;
export const todayRead = () => { const m = mine(); return m ? readOf(res, m.choice) : null; };
export function retryToday(){ failed = false; paint(); ctx.backend.retry(); }
idle(() => {});
