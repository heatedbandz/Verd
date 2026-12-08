// Verd's entry point: the one file every visit downloads. It wires Today (already painted by index.html), the nav,
// the + sheet, the connection chip, the save-your-streak card, the tour, keyboard shortcuts and swipes, and starts
// the router. Every other screen (Me, Settings, the archive, the queue, Debates, Friends) and every sheet that isn't
// needed for the first answer (sign-in, sharing, comments, reports) downloads when first opened.
import { $, el, store, toast, calm, idle, haptics, icon } from "./util.js";
import { flag } from "./flags.js";
import { startRouter, navigate, navRoutes, createsFor, railFor, currentRoute, prefetch, prefetchIdle, swipeRoutes, runStarts, routeFor } from "./router.js";
import "./routes/index.js";
import { makeBackend, CONFIG, LIVE } from "./api.js";
import { setEventSink, emitEvent } from "./events.js";
import { tourCards } from "./tour.js";
import { S, mine, saveVote, dropVote, qFor, learnQ, guessCountry, under13, myPlace } from "./state.js";
import { mountToday, checkToday, tick as tickToday, loadExtras, todayQuestion, scopeOptions, setScope, retryToday, vote as voteToday, setPending } from "./today.js";
import { openSheet, menu, sheetOpen } from "./sheet.js";
import { catchEarly, startErrors } from "./errors.js";

if (CONFIG.sentryDsn) catchEarly();

// ---------- The database (or none) ----------
// A vote is only ever counted against the words that were tapped: before it's sent, the database confirms the day's
// question (once per day per phone, unless it changes).
const confirmed = new Map();
const backend = makeBackend({
  onSession(google){ if (google) account(true); },
  async confirmQuestion(day, text){
    if (confirmed.get(day) === text) return true;
    const r = await backend.question(day);   // offline: throws, and the vote waits in the outbox
    if (r && r.text){ learnQ(r); confirmed.set(day, r.text); return r.text === text; }
    return true;
  },
  onSent(item){ if (item.kind === "vote") account(true); },
  onDrop(item, e){
    if (item.kind === "vote"){
      dropVote(item.body.d);
      toast(e && e.status === 409 ? "Today's question just changed. Tap your answer again." : "That answer couldn't be counted. Tap it again.");
      document.dispatchEvent(new CustomEvent("verd:dropped", { detail: item }));
    }
  }
});

// Who you are, from the database: your @name, streak, whether you moderate. Cached on this phone for the nav and Me.
let acct = store.get("acct", null), acctAt = 0;
async function account(force){
  if (backend.mode !== "live" || !backend.signedIn()) return null;
  if (!force && acct && Date.now() - acctAt < 60000) return acct;
  try{
    acct = await backend.account(true); acctAt = Date.now();
    store.set("acct", { real: acct.real, username: acct.username, avatar: acct.avatar, moderator: acct.moderator, editor: acct.editor, code: acct.code });
    if (typeof acct.streak === "number") store.set("dbStreak", { day: S.todayKey, n: acct.streak });
    dispatchEvent(new CustomEvent("verd:account", { detail: acct }));
  }catch{}
  return acct;
}
const isReal = () => !!(acct && acct.real);

// ---------- What every screen gets ----------
const ctx = {
  backend, flag, toast, navigate, openSheet, menu, account, isReal,
  emitEvent: (type, payload) => { const u = backend.user(); return emitEvent(u && u.id, type, payload); },
  signIn: why => import("./signin.js").then(m => m.openSignIn(ctx, why)),
  share: () => import("./share.js"),
  askFriend: () => import("./share.js").then(m => m.askFriend(ctx)),
  shareVerdict: () => import("./share.js").then(m => m.shareVerdict(ctx)),
  openComments: day => import("./comments.js").then(m => m.openComments(ctx, day || S.todayKey)),
  report: (what, id, label) => import("./report.js").then(m => m.openReport(ctx, what, id, label)),
  contact: opts => import("./report.js").then(m => m.openContact(ctx, opts)),
  openMore, openScope, refreshRail: () => drawRail(), refreshNav: () => drawNav()
};
setEventSink((t, p) => backend.recordEvent(t, p));

// ---------- The nav ----------
// From the route registry, so Debates and Friends appear when their flags are on. The + sits in the middle.
function drawNav(){
  const box = $("navItems"), items = navRoutes(), plus = $("navPlus");
  const want = items.map(r => r.name).join(",");
  if (box.dataset.items !== want){
    const links = items.map(r => {
      const a = el("a", "nav-item"); a.href = r.path; a.dataset.route = ""; a.dataset.nav = r.name;
      a.innerHTML = icon(r.nav.icon) + "<span>" + r.nav.label + "</span>";
      a.addEventListener("pointerenter", () => prefetch(r.name), { passive: true });
      a.addEventListener("touchstart", () => prefetch(r.name), { passive: true });
      if (r.name === "me") a.append(Object.assign(el("b", "nav-dot"), { hidden: true }));
      return a;
    });
    const mid = Math.ceil(links.length / 2);
    box.replaceChildren(...links.slice(0, mid), plus, ...links.slice(mid));
    box.dataset.items = want;
  }
  const cur = currentRoute();
  box.querySelectorAll(".nav-item").forEach(a => { if (a.dataset.nav === cur) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  const c = createsFor(space());
  plus.setAttribute("aria-label", c.length === 1 ? c[0].label : "Create");
  plus.querySelector("span").textContent = c.length === 1 ? c[0].label : "New";
  plus.hidden = !c.length;
}
// The space a route belongs to (what + creates, which rail shows): Today, Debates or Friends.
function space(){
  const r = currentRoute();
  return r === "debates" || r === "friends" ? r : "today";
}
$("navPlus").onclick = () => {
  const c = createsFor(space());
  if (c.length === 1) return c[0].run(ctx);
  menu("Create", c.map(x => ({ label: x.label, sub: x.sub, icon: x.icon, run: () => x.run(ctx) })));
};
// Friend requests waiting: a number on Me (9+ past nine). Thread 3's Friends page takes over when its flag is on.
async function navDot(){
  if (backend.mode !== "live" || !backend.signedIn()) return;
  try{
    const f = await backend.myFriends(), n = (f && f.requests || []).length, dot = document.querySelector('.nav-item[data-nav="me"] .nav-dot');
    if (!dot) return;
    dot.hidden = !n; dot.textContent = n > 9 ? "9+" : String(n);
    dot.setAttribute("aria-label", n + (n === 1 ? " friend request" : " friend requests"));
  }catch{}
}

// ---------- The rail (1080px and wider, the same width as the wide layout in app.css) ----------
function drawRail(){
  const box = $("rail"), r = railFor(space());
  if (!matchMedia("(min-width: 1080px)").matches){ box.replaceChildren(); return; }
  box.replaceChildren();
  if (r) try{ r.render(box, ctx); }catch{}
}
matchMedia("(min-width: 1080px)").addEventListener("change", drawRail);

// ---------- Connection ----------
let offline = false;
function drawNet(){
  const n = $("net"), down = offline || !navigator.onLine;
  n.hidden = !down;
  if (down) $("netText").textContent = navigator.onLine ? "Can't reach Verd" : "You're offline";
}
document.addEventListener("verd:offline", e => { offline = !!e.detail; drawNet(); });
addEventListener("online", () => { offline = false; drawNet(); });
addEventListener("offline", drawNet);
$("netRetry").onclick = () => { offline = false; drawNet(); retryToday(); };

// ---------- The scope chip and the overflow menu on Today ----------
function openScope(){
  const { out, nearMe } = scopeOptions(), now = store.get("scope", "world");
  openSheet({ title: "Whose answers", build(body, close){
    const list = el("div", "radio-list");
    for (const o of out){
      const l = el("label", "radio"), r = el("input"); r.type = "radio"; r.name = "scope"; r.value = o.key; r.checked = o.key === now;
      r.onchange = () => { setScope(o.key); close(); };
      const t = el("span", "menu-text"); t.append(el("b", "", o.label), el("small", "", o.sub)); l.append(r, t); list.append(l);
    }
    body.append(list);
    if (nearMe){
      body.append(el("p", "sheet-p", placeLine()));
      const a = el("a", "btn btn-ghost btn-wide", "Set my place"); a.href = "/settings#place"; a.dataset.route = ""; a.onclick = () => close(true);
      body.append(a);
    }
  } });
}
const placeLine = () => under13() ? "Your country shows once 30 people there have answered." :
  "Add your country, state and city in Settings. Each shows here once 30 people there have answered.";
function openMore(){
  const q = todayQuestion(), m = mine();
  menu("More", [
    q && { label: "Share", sub: m ? "Send your verdict to someone" : "Send today's question to someone", icon: "share", run: () => m ? ctx.shareVerdict() : ctx.askFriend() },
    m && { label: "Story picture", sub: "Your answer, sized for Instagram and Snapchat stories", icon: "save", run: () => import("./share.js").then(s => s.saveCard(ctx)) },
    { label: "Copy link", sub: "Today's question, without your answer", icon: "link", run: () => import("./share.js").then(s => s.copyDayLink(ctx)) },
    q && q.from_queue && { label: "Report this question", sub: "Offensive, spam, personal or a duplicate", icon: "flag", run: () => ctx.report("day", S.todayKey, q.text) },
    q && !q.from_queue && { label: "Report a problem", sub: "Something wrong with today's question", icon: "flag", run: () => ctx.report("day", S.todayKey, q.text) }
  ]);
}

// ---------- After the first verdict: the tour, then the offer to save your streak ----------
document.addEventListener("verd:verdict", e => {
  const first = e.detail && e.detail.first;
  if (first && !store.get("toured", false)) setTimeout(() => showTour(), calm() ? 200 : 900);
  else setTimeout(saveCard, calm() ? 200 : 900);
});
function showTour(){
  const cards = tourCards(); if (!cards.length || sheetOpen()) return saveCard();
  store.set("toured", true);
  let i = 0;
  openSheet({ title: "Welcome to Verd", label: "A quick tour", onClose: () => setTimeout(saveCard, 300), build(body, close){
    const step = el("p", "tour-step"), h = el("h3", "sheet-title"), p = el("p", "tour-body"), row = el("div", "sheet-actions");
    const skip = el("button", "btn btn-ghost", "Skip"), next = el("button", "btn btn-primary"); skip.type = next.type = "button";
    const draw = () => { const c = cards[i]; step.textContent = (i + 1) + " of " + cards.length; h.textContent = c.title; p.textContent = c.body; next.textContent = i === cards.length - 1 ? "Got it" : "Next"; };
    skip.onclick = () => close(); next.onclick = () => { if (i < cards.length - 1){ i++; draw(); next.focus(); } else close(); };
    row.append(skip, next); body.append(step, h, p, row); draw();
  } });
}
// "Save your streak so you keep it on every device." A guest on the live site, after a verdict, at most once a day;
// Not now puts it away for 3 days. A card fixed above the nav, so nothing on the page moves.
async function saveCard(){
  if (backend.mode !== "live" || !mine() || under13() || sheetOpen() || $("saveCard")) return;
  if (store.get("saveAsked", "") === S.todayKey || store.get("saveOff", -1) > S.today) return;
  const a = await account(); if (a && a.real) return;
  const s = await backend.authSettings(); if (!(s && s.external && s.external.google)) return;
  store.set("saveAsked", S.todayKey);
  const card = el("section", "save-card"); card.id = "saveCard"; card.setAttribute("role", "region"); card.setAttribute("aria-label", "Save your streak");
  card.append(el("p", "", "Save your streak so you keep it on every device."));
  const row = el("div", "row-actions"), go = el("button", "btn btn-primary", "Save my streak"), no = el("button", "btn btn-ghost", "Not now");
  go.type = no.type = "button";
  const gone = () => card.remove();
  go.onclick = () => { gone(); ctx.signIn("streak"); };
  no.onclick = () => { store.set("saveOff", S.today + 3); gone(); };
  row.append(no, go); card.append(row); document.body.append(card);
}

// ---------- Invite links: #f=CODE&n=Name (and i=token: friends at once) ----------
async function takeInvite(){
  const h = new URLSearchParams(location.hash.slice(1)), code = (h.get("f") || "").trim().toUpperCase();
  if (!h.has("f")) return;
  history.replaceState(history.state, "", location.pathname + location.search);
  if (!/^[A-Z2-9]{6}$/.test(code) || backend.mode !== "live") return;
  const name = String(h.get("n") || "").replace(/[^\p{L}\p{M}\p{N} '’@._-]/gu, "").trim().slice(0, 24), tok = (h.get("i") || "").toLowerCase();
  store.set("invite", { code, name, tok: /^[0-9a-f]{32}$/.test(tok) ? tok : null, at: Date.now() });
  inviteSheet();
}
function inviteSheet(){
  const inv = store.get("invite", null); if (!inv || Date.now() - inv.at > 7 * 864e5){ store.set("invite", null); return; }
  const who = inv.name || "A friend";
  openSheet({ title: who + " invited you", sub: "Join and you see how your answers compare. Nothing else is shared.", build(body, close){
    const row = el("div", "sheet-actions"), no = el("button", "btn btn-ghost", "Not now"), go = el("button", "btn btn-primary", "Join " + (inv.name || "them"));
    no.type = go.type = "button";
    no.onclick = () => close();
    go.onclick = async () => {
      go.disabled = true;
      try{
        await backend.ensureSession();
        const r = inv.tok ? await backend.acceptInvite(inv.tok) : await backend.addFriend(inv.code);
        store.set("invite", null); close(true);
        if (r && r.own){ toast("That's your own invite link."); return; }
        toast(inv.tok || (r && r.status === "friends") ? "You and " + who + " are friends now." : "Request sent. " + who + " sees it on their Me page.");
        ctx.emitEvent("invite_created", { kind: "joined" }).catch(() => {});
      }catch(e){
        go.disabled = false;
        if (/invite expired/.test((e && e.message) || "")){ store.set("invite", null); close(true); toast("That invite has run out. Ask " + who + " for a new link."); }
        else toast("Couldn't join. Check your connection and try again.");
      }
    };
    row.append(no, go); body.append(row);
  } });
}
addEventListener("hashchange", takeInvite);

// ---------- Keyboard ----------
// 1-4 (or the arrows, then Enter) answer; J and K move between cards; G then T, D, F or M goes to a space; ? lists them.
let gPressed = 0;
document.addEventListener("keydown", e => {
  if (e.metaKey || e.ctrlKey || e.altKey || sheetOpen()) return;
  const t = e.target; if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
  const k = e.key, onToday = currentRoute() === "today";
  if (Date.now() - gPressed < 900){
    gPressed = 0;
    const to = { t: "/", d: "/debates", f: "/friends", m: "/me" }[k.toLowerCase()];
    if (to){ const r = routeFor(to); if (r && (!r.flag || flag(r.flag))){ e.preventDefault(); navigate(to); } }
    return;
  }
  if (k === "g" || k === "G"){ gPressed = Date.now(); return; }
  if (k === "?"){ e.preventDefault(); keysSheet(); return; }
  if (onToday && /^[1-4]$/.test(k)){ const b = $("answers").querySelectorAll(".ans")[+k - 1]; if (b && !b.disabled){ e.preventDefault(); voteToday(+k - 1); } return; }
  if (onToday && /^Arrow(Left|Right|Up|Down)$/.test(k) && (t === document.body || (t.classList && t.classList.contains("ans")))){
    const btns = [...$("answers").querySelectorAll(".ans")]; if (!btns.length || btns[0].disabled) return;
    e.preventDefault();
    const at = btns.indexOf(document.activeElement), back = k === "ArrowLeft" || k === "ArrowUp";
    btns[at < 0 ? (back ? btns.length - 1 : 0) : (at + (back ? btns.length - 1 : 1)) % btns.length].focus();
    return;
  }
  if (k === "j" || k === "k"){
    const cards = [...document.querySelectorAll('[data-view]:not([hidden]) .qcard, [data-view]:not([hidden]) .tcard, [data-view]:not([hidden]) .sec, [data-view]:not([hidden]) .arc-item')];
    if (!cards.length) return;
    e.preventDefault();
    const next = k === "j" ? cards.find(c => c.getBoundingClientRect().top > 12) : [...cards].reverse().find(c => c.getBoundingClientRect().top < -4);
    (next || (k === "j" ? cards[cards.length - 1] : cards[0])).scrollIntoView({ block: "start", behavior: calm() ? "auto" : "smooth" });
  }
});
function keysSheet(){
  const rows = [["1", "2"], "Pick the first or second answer", ["←", "→"], "Move between answers, then Enter", ["J", "K"], "Next or previous card",
    ["G", "T"], "Home", ["G", "M"], "Me", ["?"], "This list"];
  if (flag("FEATURE_DEBATES")) rows.splice(8, 0, ["G", "D"], "Debates");
  if (flag("FEATURE_FRIENDS")) rows.splice(8, 0, ["G", "F"], "Friends");
  openSheet({ title: "Keyboard shortcuts", build(body){
    const dl = el("dl", "keys");
    for (let i = 0; i < rows.length; i += 2){ const dt = el("dt"); rows[i].forEach(x => dt.append(el("kbd", "", x))); dl.append(dt, el("dd", "", rows[i + 1])); }
    body.append(dl);
  } });
}

// ---------- Swiping between spaces (Today, Debates, Friends) ----------
let sx = 0, sy = 0, st = 0, swipeOk = false;
addEventListener("touchstart", e => {
  const t = e.touches[0], tgt = e.target;
  swipeOk = e.touches.length === 1 && !sheetOpen() && !(tgt.closest && tgt.closest(".tabs, input, textarea, select, .no-swipe"));
  sx = t.clientX; sy = t.clientY; st = Date.now();
}, { passive: true });
addEventListener("touchend", e => {
  if (!swipeOk) return; swipeOk = false;
  const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
  if (Math.abs(dx) < 80 || Math.abs(dy) > 50 || Date.now() - st > 600) return;
  const list = swipeRoutes(), i = list.findIndex(r => r.name === currentRoute());
  if (i < 0) return;
  const to = list[i + (dx < 0 ? 1 : -1)];
  if (to){ haptics.light(); navigate(to.path); }
}, { passive: true });

// ---------- Page speed from real phones ----------
// LCP, INP, CLS and Verd's own marks, sent once when the page is put away. Only with a session that already exists:
// measuring never makes an account.
const rum = { v: {} };
try{
  new PerformanceObserver(l => { const e = l.getEntries().at(-1); if (e) rum.v.lcp = Math.round(e.startTime); }).observe({ type: "largest-contentful-paint", buffered: true });
  let cls = 0; new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) cls += e.value; rum.v.cls = Math.round(cls * 1000); }).observe({ type: "layout-shift", buffered: true });
  new PerformanceObserver(l => { for (const e of l.getEntries()) if (e.interactionId) rum.v.inp = Math.max(rum.v.inp || 0, Math.round(e.duration)); }).observe({ type: "event", durationThreshold: 16, buffered: true });
  const nav = performance.getEntriesByType("navigation")[0]; if (nav) rum.v.ttfb = Math.round(nav.responseStart);
  new PerformanceObserver(l => { for (const e of l.getEntries()) if (e.name === "first-contentful-paint") rum.v.fcp = Math.round(e.startTime); }).observe({ type: "paint", buffered: true });
}catch{}
let rumSent = false;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden" || rumSent || backend.mode !== "live" || !backend.signedIn()) return;
  rumSent = true;
  for (const n of ["time_to_question_visible", "today_ready"]){ const m = performance.getEntriesByName(n)[0]; if (m) rum.v[n] = Math.round(m.startTime); }
  for (const n of ["vote_to_verdict_ms", "time_to_first_vote"]){ const m = performance.getEntriesByName(n)[0]; if (m) rum.v[n] = Math.round(m.duration); }
  backend.recordRum({ v: rum.v, route: currentRoute() || "today" }).catch(() => {});
});

// ---------- Starting ----------
// Each step of the start is its own short task (a yield between them), so no task in the first seconds runs long
// enough to hold up a tap: Today first, then the router, then the nav and the rest.
const yieldNow = () => new Promise(r => "scheduler" in window && scheduler.yield ? scheduler.yield().then(r) : setTimeout(r, 0));
(async function start(){
  mountToday(ctx);
  await yieldNow();
  // A fresh open of "/" goes to the space you picked to land on (Thread 3's es_look.landing), when it's switched on.
  const land = (store.get("look", null) || {}).landing;
  if (location.pathname === "/" && !location.search && (land === "debates" || land === "friends") && flag(land === "debates" ? "FEATURE_DEBATES" : "FEATURE_FRIENDS"))
    history.replaceState(history.state, "", "/" + land);
  // Links from before the rebuild, and the share pages: /?d=<day> is that day's results (today's is Today itself),
  // /?p=<id> is a post. The #part (an invite) stays.
  const old = new URLSearchParams(location.search), od = old.get("d") || "", op = old.get("p") || "";
  if (location.pathname === "/" && /^\d{4}-\d{2}-\d{2}$/.test(od))
    history.replaceState(history.state, "", (od === S.todayKey ? "/" : "/archive?d=" + od) + location.hash);
  else if (location.pathname === "/" && /^[1-9]\d{0,17}$/.test(op))
    history.replaceState(history.state, "", "/archive?tab=posts&p=" + op + location.hash);
  // Back from Google? Finish that first: it decides who "you" are for everything after.
  const back = backend.mode === "live" ? await backend.finishSignIn() : null;
  if (back === "away") return;
  await startRouter({ ctx: () => ctx, onChange(name, r, how){
    drawNav(); drawRail();
    if (how !== "start" && how !== "same"){ const m = $("main"); if (m && document.activeElement !== m && how === "nav") m.focus({ preventScroll: true }); }
  } });
  await yieldNow();
  drawNav(); drawRail(); drawNet();
  await yieldNow();
  runStarts(ctx);
  if (back) import("./signin.js").then(m => m.afterSignIn(ctx, back));
  takeInvite();
  if (store.get("deleted", false)){ store.set("deleted", null); setTimeout(() => toast("Your account is deleted. Verd starts fresh on this browser."), 400); }
  const day = checkToday().then(() => { const q = qFor(S.today); if (q.known) confirmed.set(S.todayKey, q.text); });
  idle(() => {
    loadExtras(); account().then(() => navDot()); prefetchIdle(["me"]);
    startErrors(CONFIG.sentryDsn, CONFIG.release || undefined, CONFIG.env);
    if (CONFIG.gaId) import("./analytics.js").then(a => { if (under13() || store.get("stats", "") === "no") return a.stopAnalytics();
      if (!a.asksFirst(guessCountry()) || store.get("stats", "") === "yes") a.startAnalytics(CONFIG.gaId); });
  });
  // A vote made before the database was reachable, or before a reload, that never went: send it once.
  if (LIVE) day.then(() => {
    const m = mine(), q = todayQuestion();
    if (m && store.get("sent", "") !== S.todayKey && q && backend.outbox) backend.outbox.has("vote:" + S.todayKey).then(has => {
      if (has){ setPending(true); backend.outbox.flush().catch(() => {}); }   // saved with no signal before a reload
      else if (!m.q || m.q === q.text) backend.vote(S.todayKey, m.choice, q.answers.length, myPlace(), q.text).catch(() => {});
      else if (!has && m.q && m.q !== q.text){ dropVote(S.todayKey); toast("Today's question changed. Tap your answer again."); }
    });
  });
  if (store.get("invite", null) && !location.hash.includes("f=")) setTimeout(inviteSheet, 600);
  setInterval(tickToday, 30000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible"){ tickToday(); checkToday(); } });
})();

// ---------- Works offline ----------
// sw.js keeps the app on the phone, so it opens with no connection; answers wait in the outbox.
if ("serviceWorker" in navigator && document.querySelector('link[rel="manifest"]')){
  const register = () => navigator.serviceWorker.register("/sw.js").catch(() => {});
  if (document.readyState === "complete") register(); else addEventListener("load", register);
}

export { ctx, saveVote };
