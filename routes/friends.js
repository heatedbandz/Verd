// Friends (Thread 3): private asks to the people you choose, circles, and everyone you've added. Code-split: this
// file and friends.css download the first time Friends opens (router.js). Behind FEATURE_FRIENDS.
//
// Three tabs: Asks (what friends are waiting on you for, oldest first, then your own asks and their verdicts, and
// the weekly recap), Circles (named groups; joining needs a yes), People (adding friends, requests, everyone).
// /friends/<token> opens one ask; /friends?new=ask opens the composer; /friends?tab=people opens a tab.
//
// Friends content never leaves the people it was asked of: no share link carries an ask (Verdict on me is a picture,
// names hidden unless you switch them on), nothing is indexed, ranked or logged beyond "an ask was made, of this kind".
import { loadCss } from "../load-css.js";
import { el, icon, iconEl, store, toast, haptics, pluralize } from "../util.js";
import { openSheet, menu, confirmSheet } from "../sheet.js";
import { friendsData, KINDS, REACTIONS, compressPhoto, hashContact, timeLeft, ago, choiceLabels, verdictLine } from "../friends-data.js";
import { createOutbox } from "../outbox.js";
import { drawCard, shareCard } from "../share-card.js";
import { SHARE_STYLES, shareStyleFor } from "../theme.js";
import { avatarSvg, normalizeAvatar } from "../avatar.js";
import { metric } from "../metrics.js";
import { siteUrl } from "../api.js";
import { cleanName } from "../state.js";
import { facePhoto } from "../photos.js";

const styled = loadCss(new URL("../friends.css", import.meta.url).href);
import { flag } from "../flags.js";
const ASKS = flag("FEATURE_ASKS");   // friends' asks are off (flags.js): Friends is the people you've added and your circles
// With asks off, circles had nothing left to do: Close friends takes their place (one list, posts only they see).
const TABS = ASKS ? [["asks", "Asks"], ["circles", "Circles"], ["people", "People"]] : [["people", "People"], ["close", "Close friends"]];
const EMOJIS = ["💚", "🏠", "🎓", "💼", "⚽", "🎮", "🎵", "✈️", "🍕", "🔥", "🌙", "⭐"];
let root = null, ctx = null, F = null, S = null, offs = [], pending = new Set();

export default {
  async mount(r, c){ await styled; root = r; ctx = c; S = { tab: tabFromUrl(), feed: null, circles: null, people: null, recap: null, close: null, me: null, failed: false }; await start(); },
  update(r, c){ ctx = c; const t = tabFromUrl(); if (t !== S.tab){ S.tab = t; draw(); } deepLinks(); },
  unmount(){ offs.forEach(f => f()); offs = []; root = null; }
};

const tabFromUrl = () => { const t = new URLSearchParams(location.search).get("tab"); return TABS.some(x => x[0] === t) ? t : (S && S.tab) || TABS[0][0]; };
const say = e => { const m = (e && e.message) || "Something went wrong. Try again."; return m[0].toUpperCase() + m.slice(1).replace(/\.?$/, "."); };
const nameOf = p => !p ? "Someone" : p.by_link ? (p.name || "Someone") + " (from your link)" : p.name || (p.username ? "@" + p.username : "A friend");

// A face: the avatar they built, their picture, or their initial.
function face(p, size){
  const f = el("span", "fx-face" + (size ? " fx-" + size : "")); f.setAttribute("aria-hidden", "true");
  const a = p && p.look && p.look.avatar;
  if (a && a.shape) f.innerHTML = avatarSvg(normalizeAvatar(a, 50, ["streak", "oracle", "peacemaker"]));
  else if (p && p.avatar) f.textContent = p.avatar;
  else f.textContent = ((p && (p.name || p.username)) || "?").slice(0, 1).toUpperCase();
  if (p && p.code && ctx) facePhoto(f, p.code, ctx.backend);
  return f;
}
function who(p, sub){
  const w = el("div", "fx-who"), t = el("div");
  t.append(el("b", "", nameOf(p))); if (sub) t.append(el("small", "", sub));
  w.append(face(p), t); return w;
}
const btn = (label, cls, run) => { const b = el("button", "btn " + (cls || "btn-ghost"), label); b.type = "button"; if (run) b.onclick = run; return b; };

// ---------- Start ----------
async function start(){
  draw();
  if (!ctx.backend || ctx.backend.mode !== "live"){ S.failed = "device"; return draw(); }
  F = friendsData(ctx.backend, createOutbox);
  offs.push(F.on(ev => {
    if (ev.type === "sent" && ev.ask && ev.item.kind !== "link"){ pending.delete(ev.ask.token); placeAnswered(ev.ask); }
    if (ev.type === "dropped"){ pending.delete(ev.item.body.t); toast(say(ev.error)); loadFeed(); }
  }));
  try{ await ctx.backend.ensureSession(); }catch{ S.failed = "offline"; return draw(); }
  pending = new Set((await F.outbox.list()).map(x => x.body.t));
  metric("view_friends", { space: "friends" });
  await Promise.all([loadFeed(), ASKS ? loadCircles() : loadClose(), loadPeople()]);
  F.flush();
  deepLinks();
  F.recap().then(r => { S.recap = r; if (S.tab === "asks" || S.tab === "people") draw(); }).catch(() => {});
  ctx.backend.account().then(a => { S.me = a; }).catch(() => {});
}
async function loadFeed(){ try{ S.feed = await F.feed(); S.failed = false; }catch{ if (!S.feed) S.failed = "offline"; } draw(); }
async function loadCircles(){ try{ S.circles = await F.circles(); }catch{} if (S.tab === "circles") draw(); }
async function loadClose(){ try{ S.close = new Set(await F.closeFriends()); }catch{} if (S.tab === "close") draw(); }
async function loadPeople(){ try{ S.people = await F.friends(); }catch{} if (S.tab === "people" || S.tab === "close") draw(); }
function deepLinks(){
  if (!F) return;
  const q = new URLSearchParams(location.search), t = ctx.params && ctx.params[0];
  if (!ASKS){
    if (q.get("new") === "ask" || t){ q.delete("new"); history.replaceState(history.state, "", "/friends" + (q.toString() ? "?" + q : "")); if (t) toast("Asks aren't on Verd anymore."); }
    return;
  }
  if (q.get("new") === "ask"){ q.delete("new"); history.replaceState(history.state, "", "/friends" + (q.toString() ? "?" + q : "")); compose(); }
  else if (t) openAsk(t);
}
function setTab(t){
  S.tab = t; const q = new URLSearchParams(location.search); if (t === TABS[0][0]) q.delete("tab"); else q.set("tab", t);
  history.replaceState(history.state, "", location.pathname + (q.toString() ? "?" + q : ""));
  draw();
  if (t === "circles") loadCircles(); if (t === "close"){ loadClose(); loadPeople(); } if (t === "people") loadPeople();
}

// ---------- The page ----------
function draw(){
  if (!root) return;
  // What's being typed into a card (advice, a line on a take) survives the page redrawing around it.
  const drafts = [...root.querySelectorAll("[data-token] textarea, [data-token] input")].filter(x => x.value)
    .map(x => [x.closest("[data-token]").dataset.token, x.getAttribute("aria-label"), x.value, x === document.activeElement]);
  // So does a Rate my take choice made before its Send.
  const picked = [...root.querySelectorAll("[data-token] .fx-opts [aria-pressed=true]")]
    .map(b => [b.closest("[data-token]").dataset.token, [...b.parentNode.children].indexOf(b)]);
  const page = el("div", "fx"), head = el("div", "fx-head");
  head.append(el("h1", "fx-h1", "Friends"));
  if (ASKS){ const ask = btn("Ask", "btn-primary", () => compose()); ask.prepend(iconEl("plus")); head.append(ask); }
  const tabs = el("div", "fx-tabs"); tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "Friends");
  for (const [id, label] of TABS){
    const b = el("button", "fx-tab", label); b.type = "button"; b.setAttribute("role", "tab"); b.setAttribute("aria-selected", String(S.tab === id));
    b.id = "fx-tab-" + id; b.setAttribute("aria-controls", "fx-panel");
    const dot = id === "asks" ? (S.feed && S.feed.waiting.length) : id === "circles" ? (S.circles && S.circles.invites.length) : id === "people" ? (S.people && S.people.requests && S.people.requests.length) : 0;
    if (dot){ const d = el("span", "fx-dot"); d.setAttribute("aria-hidden", "true"); b.append(d); b.setAttribute("aria-label", label + ", " + dot + " new"); }
    b.onclick = () => setTab(id); tabs.append(b);
  }
  const panel = el("div"); panel.id = "fx-panel"; panel.setAttribute("role", "tabpanel"); panel.setAttribute("aria-labelledby", "fx-tab-" + S.tab);
  page.append(head, tabs, panel);
  if (S.failed === "device") panel.append(notice("Friends needs Verd's database", "This copy of Verd runs without one, so there's nobody to ask yet."));
  else if (S.failed === "offline" && !S.feed) panel.append(notice("Couldn't reach Verd", "Check your connection, then try again.", btn("Try again", "btn-primary", () => { S.failed = false; start(); })));
  else if (S.tab === "asks") asksPanel(panel);
  else if (S.tab === "circles") circlesPanel(panel);
  else if (S.tab === "close") closePanel(panel);
  else peoplePanel(panel);
  root.replaceChildren(page);
  for (const [t, i] of picked){
    const x = [...root.querySelectorAll("[data-token]")].find(c => c.dataset.token === t), b = x && x.querySelectorAll(".fx-opts .fx-opt")[i];
    if (b && !b.disabled){ b.parentNode.querySelectorAll(".fx-opt").forEach(y => y.setAttribute("aria-pressed", String(y === b))); x.querySelectorAll(".fx-gap > *").forEach(y => { y.hidden = false; }); }
  }
  for (const [t, label, v, focused] of drafts){
    const x = [...root.querySelectorAll("[data-token]")].find(c => c.dataset.token === t);
    const i = x && [...x.querySelectorAll("textarea, input")].find(y => y.getAttribute("aria-label") === label);
    if (i && !i.value){ i.value = v; i.hidden = false; i.dispatchEvent(new Event("input")); if (focused) i.focus({ preventScroll: true }); }
  }
}
function notice(h, p, action){ const c = el("div", "fx-card fx-empty"); c.append(el("h2", "fx-h2", h), el("p", "fx-p", p)); if (action) c.append(action); return c; }
const skeleton = n => { const f = document.createDocumentFragment(); for (let i = 0; i < n; i++) f.append(el("div", "fx-skel")); return f; };

// ---------- Asks ----------
function asksPanel(p){
  const f = S.feed;
  if (!f){ p.append(skeleton(3)); return; }
  if (!f.friends){
    p.append(notice("Ask the people who know you", "Friends see your asks, nobody else. Add a friend to start: send your invite link, or find them by @name.",
      btn("Add friends", "btn-primary", () => setTab("people"))));
  }
  const h = el("h2", "fx-h2", "Friends are waiting on you");
  if (f.waiting.length){ const n = el("span", "fx-count", String(f.waiting.length)); n.setAttribute("aria-label", f.waiting.length + " waiting"); h.append(" ", n); }
  p.append(h);
  if (!f.waiting.length) p.append(el("p", "fx-p", f.friends ? "You're all caught up. New asks from friends land here, oldest first." : "Asks from friends land here."));
  for (const a of f.waiting) p.append(askCard(a));

  const mine = el("h2", "fx-h2", "Your asks");
  mine.append(el("small", "", f.asks_left === 1 ? "1 ask left today" : f.asks_left + " asks left today"));
  p.append(mine);
  if (f.can_ask) p.append(blockedCard(f.can_ask));
  else if (!f.mine.length) p.append(notice("Need a second opinion?", "Approve me, pick for me, advice, guess my pick, rate my take. Only the friends you choose see it.",
    btn("Ask my friends", "btn-primary", () => compose())));
  for (const a of f.mine) p.append(askCard(a));
  if (S.recap && (S.recap.twin || S.recap.week.length || S.recap.asks || S.recap.answers)) p.append(recapCard(S.recap));
  if (f.answered.length){
    p.append(el("h2", "fx-h2", "You answered"));
    for (const a of f.answered.slice(0, 10)) p.append(askCard(a));
  }
}
function blockedCard(why){
  if (why === "age needed") return ageCard();
  const text = why === "asks are for 13 and older" ? "Asking friends is for people 13 and older. You can still answer." : say({ message: why });
  return notice("You can't ask right now", text);
}
// Asks are 13+: the month and year you were born, once (the same question posting asks).
function ageCard(){
  const c = el("div", "fx-card"); c.append(el("h2", "fx-h2", "First, your birthday"), el("p", "fx-p", "Asking friends is for people 13 and older. Only the month and year, and only once."));
  const row = el("div", "fx-row"), m = el("select", "fx-input"), y = el("input", "fx-input");
  m.setAttribute("aria-label", "Month"); ["Month", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].forEach((t, i) => { const o = el("option", "", t); o.value = String(i); m.append(o); });
  y.type = "number"; y.inputMode = "numeric"; y.placeholder = "Year"; y.setAttribute("aria-label", "Year"); y.min = "1900"; y.max = String(new Date().getFullYear());
  const go = btn("Save", "btn-primary", async () => {
    if (!+m.value || !+y.value){ toast("Pick a month and type a year."); return; }
    go.disabled = true;
    try{ await ctx.backend.rpc("set_birth", { y: +y.value, m: +m.value }, true); await loadFeed(); }catch(e){ toast(say(e)); go.disabled = false; }
  });
  row.append(m, y, go); c.append(row); return c;
}

// One ask, as a card. Friends' asks you haven't answered can be answered right here; anything else opens.
function askCard(a){
  const c = el("article", "fx-card"); c.dataset.token = a.token;
  const top = el("div", "fx-ask-top");
  top.append(a.mine ? who(S.me || { name: "You" }, a.anonymous ? "You · answers anonymous" : "You") : who(a.author, a.asked_you ? "Asked you for advice" : a.anonymous ? "Answers stay anonymous" : null));
  const k = el("span", "fx-kind"); k.innerHTML = icon(KINDS[a.kind].icon); k.append(KINDS[a.kind].label); top.append(k);
  const answering = !a.mine && !a.my_answer && a.open, h = el("h3", "fx-q");
  // An ask you're not answering here opens: its question is the button (the whole card is a bigger target for a tap).
  if (answering) h.textContent = a.body;
  else { const open = el("button", "fx-q-open", a.body); open.type = "button"; open.onclick = () => openAsk(a.token, a); h.append(open); }
  c.append(top, h);
  if (a.context) c.append(el("p", "fx-ctx", a.context));
  if (pending.has(a.token)){ const w = el("p", "fx-wait"); w.innerHTML = icon("offline"); w.append("Your answer is saved and goes when you're back online."); c.append(w); }
  else if (answering) c.append(answerBox(a));
  else c.append(verdictBox(a));
  const meta = el("div", "fx-meta");
  meta.append(el("span", "", a.open ? timeLeft(a.expires) : "Closed"), el("span", "", ago(a.t) + " ago"));
  if (a.mine && a.link) meta.append(el("span", "", "Link on"));
  c.append(meta);
  if (!answering){
    c.classList.add("fx-open");
    c.onclick = e => { if (!e.target.closest("button,a,input,textarea")) openAsk(a.token, a); };
  }
  return c;
}

// The answer controls for one ask.
function answerBox(a, after){
  const box = el("div");
  const send = async (c, words) => {
    haptics.light();
    box.querySelectorAll("button,textarea,input").forEach(x => { x.disabled = true; });
    a.my_answer = { choice: c, body: words || null };   // optimistic: it shows as answered at once
    let went = false;
    try{ went = await F.answer(a.token, c, words); }catch{}
    metric("friend_answer", { kind: a.kind });
    if (!went){ pending.add(a.token); toast("Saved. It goes when you're back online."); draw(); }
    if (after) after();
  };
  if (a.kind === "advice"){
    const t = el("textarea", "fx-text"); t.maxLength = 140; t.placeholder = "Your advice, in a line or two"; t.setAttribute("aria-label", "Your advice");
    const row = el("div", "fx-row"), left = el("span", "fx-left", "140");
    t.oninput = () => { left.textContent = String(140 - t.value.length); };
    const go = btn("Send", "btn-primary", () => { if (!t.value.trim()){ t.focus(); return; } send(null, t.value.trim()); });
    row.append(left, go); box.append(t, row); return box;
  }
  const labels = choiceLabels(a), opts = el("div", "fx-opts" + (labels.length === 3 ? " fx-3" : ""));
  // Rate my take: pick, then one optional line, then Send.
  const words = el("input", "fx-input"); words.maxLength = 140; words.placeholder = "Add one line (optional)"; words.setAttribute("aria-label", "Add one line");
  const go = btn("Send", "btn-primary", () => { const i = [...opts.children].findIndex(x => x.getAttribute("aria-pressed") === "true"); if (i >= 0) send(i, words.value.trim()); });
  words.hidden = go.hidden = true;
  labels.forEach((label, i) => {
    const o = a.options && a.options[i], photo = o && (o.img || o.thumb);
    const b = el("button", "fx-opt" + (photo ? " fx-photo-opt" : "")); b.type = "button";
    if (photo){ photoTile(b, a, i, o); b.append(el("span", "", label)); b.setAttribute("aria-label", label); }
    else b.textContent = label;
    b.onclick = () => {
      if (a.kind === "rate"){ opts.querySelectorAll(".fx-opt").forEach(x => x.setAttribute("aria-pressed", String(x === b))); words.hidden = false; go.hidden = false; words.focus(); return; }
      send(i, null);
    };
    opts.append(b);
  });
  box.append(opts);
  if (a.kind === "rate"){ const row = el("div", "fx-row fx-gap"); row.append(words, go); box.append(row); }
  return box;
}
// A photo option: the tiny blurred preview at once, the photo itself when it arrives (blur-up).
const photoCache = new Map();
function photoTile(b, a, i, o){
  if (o.thumb){ const blur = el("i", "fx-blur"); blur.style.backgroundImage = "url(" + JSON.stringify(o.thumb) + ")"; b.append(blur); }
  if (!o.img) return;
  const img = el("img"); img.alt = ""; img.decoding = "async"; b.append(img);
  if (!photoCache.has(a.token)) photoCache.set(a.token, F.photos(a.token).catch(() => null));
  photoCache.get(a.token).then(ph => { const src = ph && ph[String(i)]; if (!src) return; img.onload = () => img.classList.add("in"); img.src = src; });
}

// The tally, as bars (after you've answered, or on your own ask).
function verdictBox(a){
  const box = el("div");
  if (a.kind === "advice"){ box.append(el("p", "fx-verdict", verdictLine(a))); return box; }
  if (!a.tally){ box.append(el("p", "fx-verdict", a.my_answer ? "Answered. The verdict shows here." : verdictLine(a))); return box; }
  const labels = choiceLabels(a), n = a.tally.reduce((x, y) => x + y, 0) || 1, top = Math.max(...a.tally);
  const bars = el("div", "fx-bars");
  a.tally.forEach((k, i) => {
    const r = el("div", "fx-bar" + (a.my_answer && a.my_answer.choice === i ? " mine" : "") + (k === top && k ? " lead" : ""));
    const fill = el("i"); r.append(fill, el("span", "", labels[i] + (a.kind === "guess" && a.asker_pick === i ? " · their pick" : "")), el("b", "", Math.round(100 * k / n) + "%"));
    requestAnimationFrame(() => requestAnimationFrame(() => fill.style.setProperty("--k", String(k / n))));
    bars.append(r);
  });
  box.append(bars, el("p", "fx-verdict", verdictLine(a)));
  if (a.kind === "guess" && a.my_answer && a.asker_pick != null) box.append(el("p", "fx-p", a.my_answer.choice === a.asker_pick ? "You guessed right. +5 XP" : "Not this time."));
  return box;
}
// Your answer landed: the ask moves from waiting to answered, with its verdict.
function placeAnswered(view){
  if (!S.feed) return;
  S.feed.waiting = S.feed.waiting.filter(x => x.token !== view.token);
  S.feed.answered = [view, ...S.feed.answered.filter(x => x.token !== view.token)];
  draw();
  if (openDetail && openDetail.token === view.token) openDetail.redraw(view);
}

// ---------- One ask, opened ----------
let openDetail = null;
async function openAsk(t, have){
  let a = have || null;
  if (!a || a.replies === undefined || (a.mine || a.my_answer)){
    try{ a = await F.get(t); }catch(e){ if (!a){ toast(say(e)); return; } }
  }
  if (!a){ toast("This ask is closed or isn't for you."); if (location.pathname !== "/friends") history.replaceState(history.state, "", "/friends"); return; }
  if (location.pathname !== "/friends/" + a.token) history.replaceState(history.state, "", "/friends/" + a.token + location.search);
  openSheet({ title: a.mine ? "Your ask" : KINDS[a.kind].label, cls: "sheet-tall",
    onClose(){ openDetail = null; if (location.pathname !== "/friends") history.replaceState(history.state, "", "/friends" + location.search); loadFeed(); },
    build(body, close){
      const redraw = v => { a = v || a; body.replaceChildren(detail(a, close, redraw)); };
      openDetail = { token: a.token, redraw };
      redraw(a);
    } });
}
function detail(a, close, redraw){
  const box = el("div");
  box.append(a.mine ? el("p", "fx-faint", (a.anonymous ? "Answers are anonymous. " : "") + (a.open ? timeLeft(a.expires) : "Closed")) : who(a.author, a.open ? timeLeft(a.expires) : "Closed"));
  box.append(el("h3", "fx-q", a.body));
  if (a.context) box.append(el("p", "fx-ctx", a.context));
  if (!a.mine && !a.my_answer && a.open) box.append(answerBox(a, async () => { const v = await F.get(a.token).catch(() => null); if (v) redraw(v); }));
  else box.append(verdictBox(a));
  if (a.mine || a.my_answer) box.append(reactRow(a, null, a.reactions, a.my_reactions, redraw));
  if (a.replies && a.replies.length){
    const list = el("div", "fx-replies");
    for (const r of a.replies) list.append(replyRow(a, r, redraw));
    box.append(list);
  }
  if (a.mine) box.append(authorTools(a, close, redraw));
  return box;
}
function replyRow(a, r, redraw){
  const row = el("div", "fx-reply" + (a.helpful === r.id ? " best" : ""));
  const labels = choiceLabels(a), name = r.mine ? "You" : r.who ? nameOf(r.who) : a.anonymous ? "Anonymous" : r.by_link ? "Someone with the link" : "A friend";
  const top = el("div", "fx-ask-top"); top.append(who(r.mine ? (S.me || r.who) : r.who || { name }, (r.choice != null && labels[r.choice] ? labels[r.choice] + " · " : "") + ago(r.t)));
  if (r.who && !r.mine) top.firstChild.querySelector("b").textContent = name;
  if (!r.who) top.firstChild.querySelector("b").textContent = name;
  if (a.helpful === r.id){ const b = el("span", "fx-best"); b.innerHTML = icon("check"); b.append("Most helpful"); top.append(b); }
  row.append(top);
  if (r.hidden && !r.body) row.append(el("p", "fx-hidden", "Hidden after reports."));
  else if (r.body) row.append(el("p", "", r.body));
  row.append(reactRow(a, r.id, r.reactions, r.my_reactions, redraw));
  const tools = el("div", "fx-tools");
  if (a.mine && a.kind === "advice" && !a.helpful && !r.hidden && !r.mine){
    tools.append(btn("Most helpful", "btn-ghost", async e => { e.currentTarget.disabled = true; try{ redraw(await F.helpful(a.token, r.id)); toast("Marked most helpful. That counts toward their Advisor stat."); }catch(x){ toast(say(x)); } }));
  }
  if (!r.mine && !r.reported){
    const rep = btn("Report", "btn-ghost", () => menu("Report this reply", [
      { label: "It's mean", icon: "flag", run: () => report(r, "mean") },
      { label: "It's spam", icon: "flag", run: () => report(r, "spam") },
      { label: "Something else", icon: "flag", run: () => report(r, "other") }]));
    tools.append(rep);
  }
  const report = async (rr, why) => { try{ await F.report(rr.id, why); toast("Thanks. Enough reports hide a reply for everyone."); redraw(await F.get(a.token)); }catch(e){ toast(say(e)); } };
  if (tools.children.length) row.append(tools);
  return row;
}
// Kind reactions only: 👍 ❤️ 😂 🤝 💡. Tap again to take one back.
function reactRow(a, rid, counts, mine, redraw){
  const row = el("div", "fx-reacts"); counts = counts || {}; mine = mine || [];
  for (const e of REACTIONS){
    const n = counts[e] || 0, b = el("button", "fx-react", e + (n ? " " + n : "")); b.type = "button";
    b.setAttribute("aria-pressed", String(mine.includes(e))); b.setAttribute("aria-label", "React " + e + (n ? ", " + n : ""));
    b.onclick = async () => { b.disabled = true; try{ redraw(await F.react(a.token, rid, e)); }catch(x){ toast(say(x)); b.disabled = false; } };
    row.append(b);
  }
  return row;
}
function authorTools(a, close, redraw){
  const t = el("div", "fx-tools");
  if (a.open && a.expires < a.max_expires - 60000) t.append(btn("Keep open 3 days", "btn-ghost", async () => { try{ redraw(await F.extend(a.token, 72)); toast("Open until " + new Date(a.max_expires).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) + "."); }catch(e){ toast(say(e)); } }));
  if (a.open) t.append(btn(a.link ? "Link: on" : "Answer by link", "btn-ghost", async () => {
    try{
      const tok = await F.link(a.token, !a.link);
      redraw(await F.get(a.token));
      if (tok) shareLink(tok, a);
      else toast("The link is off. It doesn't open anymore.");
    }catch(e){ toast(say(e)); }
  }));
  if (a.link) t.append(btn("Share link", "btn-ghost", () => shareLink(a.link, a)));
  t.append(btn("Share Verdict on me", "btn-primary", () => verdictOnMe(a)));
  if (a.open) t.append(btn("Close now", "btn-ghost", async () => { try{ redraw(await F.extend(a.token, 0)); }catch(e){ toast(say(e)); } }));
  t.append(btn("Take it down", "btn-ghost", async () => {
    if (!(await confirmSheet({ title: "Take this ask down?", body: "It's gone for everyone, replies and link included.", yes: "Take it down", danger: true }))) return;
    try{ await F.remove(a.token); close(); toast("Taken down."); loadFeed(); }catch(e){ toast(say(e)); }
  }));
  return t;
}
// The link for friends who aren't on Verd: /f/<token>. Only this one ask, nothing else of yours.
async function shareLink(tok, a){
  const url = siteUrl().replace(/\/?$/, "/") + "f/" + tok, text = "Help me decide: " + a.body;
  metric("invite_created", { what: "ask_link" });
  try{ if (navigator.share){ await navigator.share({ title: "Verd", text, url }); return; } }catch(e){ if (e && e.name === "AbortError") return; }
  try{ await navigator.clipboard.writeText(url); toast("Link copied. Anyone with it can answer this one ask."); }catch{ toast(url); }
}
// Verdict on me: a picture of how the ask went. Names stay off unless you turn them on for this card.
function verdictOnMe(a){
  const look = store.get("look", {}) || {}, level = (store.get("statsLite", null) || {}).level || 1;
  let style = shareStyleFor(look.share, level), names = false;
  openSheet({ title: "Verdict on me", sub: "A picture to share. Names are off unless you turn them on.", build(body, close){
    const styles = el("div", "fx-chips");
    for (const [id, s] of Object.entries(SHARE_STYLES)){ const open = shareStyleFor(id, level) === id, c = el("button", "fx-chip", open ? s.name : s.name + " · Level " + s.level); c.type = "button"; c.disabled = !open; c.setAttribute("aria-pressed", String(id === style)); c.onclick = () => { style = id; styles.querySelectorAll(".fx-chip").forEach(x => x.setAttribute("aria-pressed", String(x === c))); }; styles.append(c); }
    const sw = el("label", "fx-switch"), t = el("span"), cb = el("input", "switch"); cb.type = "checkbox"; cb.onchange = () => { names = cb.checked; };
    t.append(el("b", "", "Show names"), el("small", "", a.anonymous ? "This ask was anonymous, so names stay off." : "Off by default. Friends' names go on the picture only if you say so."));
    if (a.anonymous) cb.disabled = true;
    sw.append(t, cb);
    const go = btn("Share", "btn-primary", async () => {
      go.disabled = true;
      const labels = choiceLabels(a), lines = [];
      const replies = (a.replies || []).filter(r => !r.hidden);
      if (names) replies.slice(0, 4).forEach(r => lines.push((r.who ? nameOf(r.who) : "A friend") + ": " + [r.choice != null ? labels[r.choice] : null, r.body].filter(Boolean).join(", ")));
      else lines.push(pluralize(a.n, "friend answered", "friends answered"));
      if (a.kind === "advice" && a.helpful){ const h = replies.find(r => r.id === a.helpful); if (h && h.body) lines.unshift("Most helpful: “" + h.body + "”"); }
      const blob = await drawCard({ style, kicker: "Verdict on me", title: a.body, big: verdictLine(a),
        rows: a.tally ? a.tally.map((k, i) => [labels[i], k]) : [], lines, foot: "Asked my friends on Verd" });
      metric("share_tap", { what: "verdict_on_me" });
      const how = await shareCard(blob, "verdict-on-me.png");
      if (how !== "cancelled"){ close(); if (how === "saved") toast("Saved the picture."); }
      go.disabled = false;
    });
    body.append(el("p", "fx-faint", "Style"), styles, sw, go);
  } });
}

// ---------- Asking ----------
function compose(pre = {}){
  if (!F) return;
  const f = S.feed;
  if (f && f.can_ask){ openSheet({ title: "Ask my friends", build(b){ b.append(blockedCard(f.can_ask)); } }); return; }
  if (f && f.asks_left <= 0){ toast("That's 3 asks today. Your next ones can go tomorrow."); return; }
  const d = { kind: pre.kind || null, body: "", context: "", opts: [{ text: "" }, { text: "" }], imgs: [], circles: new Set(), all: false,
              anonymous: false, hours: 24, askOf: pre.askOf || null, link: false };
  if (!d.askOf && S.circles){ const def = S.circles.mine.find(c => c.default && c.count); if (def) d.circles.add(def.id); else d.all = true; }
  openSheet({ title: "Ask my friends", cls: "sheet-tall", build(body, close){
    const step = () => { body.replaceChildren(d.kind ? form(d, close, step) : kinds(d, step)); };
    step();
  } });
}
function kinds(d, step){
  const box = el("div", "fx-kinds");
  for (const [id, k] of Object.entries(KINDS)){
    if (d.askOf && id !== "advice") continue;
    const b = el("button", "fx-kindbtn"); b.type = "button";
    const t = el("span"); t.append(el("b", "", k.label), el("small", "", k.sub));
    b.append(iconEl(k.icon), t); b.onclick = () => { d.kind = id; step(); };
    box.append(b);
  }
  return box;
}
// A labelled field. A form control gets a <label>; a group of buttons (chips) gets a named group instead, so each
// button keeps its own name.
function field(label, input, hint){
  const control = input.matches && input.matches("input,textarea,select");
  const f = el(control ? "label" : "div", "fx-field"); if (!control){ f.setAttribute("role", "group"); f.setAttribute("aria-label", label); }
  f.append(el("span", "", label), input); if (hint) f.append(hint); return f;
}
function form(d, close, step){
  const box = el("div"), k = KINDS[d.kind];
  const back = btn("Change kind", "btn-ghost", () => { d.kind = null; step(); }); back.prepend(iconEl("left"));
  box.append(back, el("h3", "fx-h2", k.label));
  if (d.kind === "guess"){
    box.append(el("p", "fx-p", "Your friends guess how you'll answer today's question. Ask before you answer it: once you do, the guesses are scored."));
  } else {
    const q = el("textarea", "fx-text"); q.maxLength = 200; q.value = d.body; q.required = true;
    q.placeholder = { approve: "Should I wear the green jacket tonight?", pick: "Which one should I get?", advice: "How do I ask for a raise?", rate: "Pineapple belongs on pizza." }[d.kind];
    q.oninput = () => { d.body = q.value; };
    box.append(field(d.kind === "rate" ? "Your take" : "Your question", q));
    if (d.kind !== "pick"){
      const cx = el("textarea", "fx-text"); cx.maxLength = 300; cx.value = d.context; cx.placeholder = "Anything that helps them answer (optional)"; cx.oninput = () => { d.context = cx.value; };
      box.append(field("Context", cx));
    }
  }
  if (d.kind === "pick") box.append(optionsEditor(d));
  box.append(audience(d));
  // How long it stays open.
  const hours = el("div", "fx-chips");
  for (const [h, label] of [[24, "24 hours"], [72, "3 days"]]){ const c = el("button", "fx-chip", label); c.type = "button"; c.setAttribute("aria-pressed", String(d.hours === h)); c.onclick = () => { d.hours = h; hours.querySelectorAll(".fx-chip").forEach(x => x.setAttribute("aria-pressed", String(x === c))); }; hours.append(c); }
  box.append(field("Open for", hours));
  const go = btn("Ask", "btn-primary", async () => {
    if (d.kind !== "guess" && !d.body.trim()){ toast("Write your question first."); return; }
    go.disabled = true; go.textContent = "Asking…";
    try{
      const r = await F.ask({ kind: d.kind, body: d.body.trim(), context: d.context.trim(), circles: [...d.circles], all: d.all, anonymous: d.anonymous, hours: d.hours,
        askOf: d.askOf, link: d.link, opts: d.kind === "pick" ? d.opts.map(o => ({ text: o.text.trim(), thumb: o.thumb || null })) : [], imgs: d.kind === "pick" ? d.opts.map((o, i) => d.imgs[i] || "") : [] });
      metric("friend_ask_created", { kind: d.kind });
      haptics.success(); close(true); toast("Asked. Answers show up here as they come in.");
      await loadFeed();
      if (d.link) shareLink(r.token, { body: d.body || "Guess my pick" });
    }catch(e){ toast(say(e)); go.disabled = false; go.textContent = "Ask"; }
  });
  go.style.width = "100%"; box.append(go);
  return box;
}
// Pick for me: 2 to 4 options, words and/or a photo each. Photos are made small on the phone first.
function optionsEditor(d){
  const wrap = el("div", "fx-field"); wrap.append(el("span", "", "Options"));
  const list = el("div");
  const redraw = () => {
    list.replaceChildren();
    d.opts.forEach((o, i) => {
      const row = el("div", "fx-optrow"), t = el("input", "fx-input"); t.maxLength = 40; t.placeholder = "Option " + (i + 1); t.value = o.text; t.oninput = () => { o.text = t.value; };
      t.setAttribute("aria-label", "Option " + (i + 1));
      const th = el("span", "fx-thumb"); th.hidden = !o.thumb; if (o.thumb) th.style.backgroundImage = "url(" + JSON.stringify(o.thumb) + ")";
      const file = el("input"); file.type = "file"; file.accept = "image/*"; file.className = "visually-hidden"; file.id = "fx-ph-" + i;
      const ph = el("label", "btn btn-ghost", o.thumb ? "Change" : "Photo"); ph.htmlFor = file.id; ph.prepend(iconEl("plus"));
      file.onchange = async () => {
        const f0 = file.files && file.files[0]; if (!f0) return;
        ph.textContent = "…";
        try{ const c = await compressPhoto(f0); d.imgs[i] = c.b64; o.thumb = c.thumb; redraw(); }catch{ toast("That photo didn't open. Try another."); redraw(); }
      };
      row.append(th, t, ph, file);
      if (d.opts.length > 2){ const x = el("button", "icon-btn"); x.type = "button"; x.innerHTML = icon("close"); x.setAttribute("aria-label", "Remove option " + (i + 1)); x.onclick = () => { d.opts.splice(i, 1); d.imgs.splice(i, 1); redraw(); }; row.append(x); }
      list.append(row);
    });
    if (d.opts.length < 4) list.append(btn("Add an option", "btn-ghost", () => { d.opts.push({ text: "" }); redraw(); }));
  };
  redraw(); wrap.append(list); return wrap;
}
// Who sees it: your circles, all your friends, or (advice) one friend. Plus the link and anonymous answers.
function audience(d){
  const box = el("div");
  const mine = (S.circles && S.circles.mine) || [];
  const chips = el("div", "fx-chips");
  const anonSwitch = el("label", "fx-switch"), anonIn = el("input", "switch"); anonIn.type = "checkbox";
  const refresh = () => {
    chips.querySelectorAll(".fx-chip").forEach(c => c.setAttribute("aria-pressed", String(c.dataset.id === "all" ? d.all : d.circles.has(+c.dataset.id))));
    const size = mine.filter(c => d.circles.has(c.id)).reduce((n, c) => n + c.count, 0);
    const ok = !d.all && d.circles.size > 0 && size <= 20;
    anonIn.disabled = !ok; anonSwitch.classList.toggle("off", !ok); if (!ok){ d.anonymous = false; anonIn.checked = false; }
  };
  if (d.askOf){
    const f = ((S.people && S.people.friends) || []).find(x => x.code === d.askOf);
    box.append(field("Asking", who(f || { name: "Your friend" }, "Only they see it")));
  } else {
    for (const c of mine){
      const b = el("button", "fx-chip"); b.type = "button"; b.dataset.id = String(c.id);
      const sw = el("span", "fx-swatch fx-c" + (c.color || 0)); b.append(sw, document.createTextNode((c.emoji ? c.emoji + " " : "") + c.name + " · " + c.count));
      b.onclick = () => { if (d.circles.has(c.id)) d.circles.delete(c.id); else { d.circles.add(c.id); d.all = false; } refresh(); };
      chips.append(b);
    }
    const all = el("button", "fx-chip", "All friends"); all.type = "button"; all.dataset.id = "all";
    all.onclick = () => { d.all = !d.all; if (d.all) d.circles.clear(); refresh(); };
    chips.append(all);
    box.append(field("Who sees it", chips, mine.every(c => !c.count) ? el("small", "fx-faint", "Your circles are empty. Ask all friends, or fill a circle in the Circles tab.") : null));
  }
  const link = el("label", "fx-switch"), lt = el("span"), li = el("input", "switch"); li.type = "checkbox"; li.checked = d.link; li.onchange = () => { d.link = li.checked; };
  lt.append(el("b", "", "Friends not on Verd can answer"), el("small", "", "You get a link for this one ask. They answer without an account."));
  link.append(lt, li);
  const at = el("span"); at.append(el("b", "", "Anonymous answers"), el("small", "", "Nobody sees who said what, you included. Only in circles of 20 or fewer, and replies have to stay kind."));
  anonIn.onchange = () => { d.anonymous = anonIn.checked; };
  anonSwitch.append(at, anonIn);
  box.append(link); if (!d.askOf) box.append(anonSwitch);
  refresh();
  return box;
}

// ---------- Close friends: one list, picked from your friends ----------
// They're never asked or told. Posts to Close friends (the composer's second choice) reach only them.
function closePanel(p){
  const h = el("h2", "fx-h2", "Close friends"); h.append(el("small", "", "Posts to Close friends reach only them. Nobody is told they're on it."));
  p.append(h);
  const pe = S.people;
  if (!pe || !S.close){ p.append(skeleton(2)); return; }
  if (!pe.friends.length){ p.append(notice("Add friends first", "Close friends are picked from your friends.", btn("Find friends", "btn-primary", () => setTab("people")))); return; }
  const list = el("div", "fx-card fx-list");
  const sorted = [...pe.friends].sort((a, b) => (S.close.has(b.code) ? 1 : 0) - (S.close.has(a.code) ? 1 : 0));
  for (const f of sorted){
    const it = el("div", "fx-item"), on = S.close.has(f.code);
    it.append(who(f, on ? "Close friend" : null));
    const b = btn(on ? "Remove" : "Add", on ? "btn-ghost" : "btn-primary", async () => {
      b.disabled = true;
      try{ S.close = new Set(await F.setClose(f.code, !on)); draw(); }
      catch(e){ b.disabled = false; toast(say(e)); }
    });
    b.setAttribute("aria-label", (on ? "Remove " : "Add ") + nameOf(f) + (on ? " from" : " to") + " close friends");
    it.append(b); list.append(it);
  }
  p.append(el("p", "fx-p fx-note", S.close.size ? pluralize(S.close.size, "close friend", "close friends") + "." : "Nobody yet. Add the friends you'd tell first."), list);
}

// ---------- The monthly recap: who you agreed with most, last 30 days ----------
function monthCard(r){
  const c = el("section", "fx-card fx-recap"); c.setAttribute("aria-label", "Your month with friends");
  c.append(el("span", "fx-tag", "Your month with friends"));
  const top = r.month.slice(0, 3), w = el("div", "fx-week");
  for (const p of top){ const row = el("div"); row.append(el("span", "", nameOf(p)), el("span", "", Math.round(100 * p.agree / p.of) + "% alike")); w.append(row); }
  c.append(w, el("p", "fx-faint", pluralize(r.month_answers || 0, "answer", "answers") + " in the last 30 days."));
  c.append(btn("Share", "btn-ghost", async () => {
    const best = top[0];
    const lines = [pluralize(r.month_answers || 0, "daily answer", "daily answers") + " this month"];
    if (best) lines.unshift("My closest match agrees with me " + Math.round(100 * best.agree / best.of) + "% of the time");
    const blob = await drawCard({ style: (store.get("look", {}) || {}).share || "theme", kicker: "Verd", title: "My month with friends", big: best ? Math.round(100 * best.agree / best.of) + "%" : "", lines, foot: "Names stay off this card" });
    metric("share_tap", { what: "friends_month" });
    await shareCard(blob, "friends-month.png");
  }));
  return c;
}

// ---------- The weekly recap ----------
function recapCard(r){
  const c = el("section", "fx-card fx-recap"); c.setAttribute("aria-label", "Weekly Friends Recap");
  c.append(el("span", "fx-tag", "Weekly Friends Recap"));
  const pair = el("div", "fx-pair");
  const slot = (label, p) => { const s = el("div", "fx-stat"); if (p){ s.append(face(p)); const t = el("div"); t.append(el("b", "", nameOf(p)), el("small", "", label + " · " + Math.round(100 * p.agree / p.shared) + "%")); s.append(t); } else s.append(el("small", "", label + ": answer a few more days together")); return s; };
  pair.append(slot("Twin", r.twin), slot("Opposite", r.opposite && (!r.twin || r.opposite.code !== r.twin.code) ? r.opposite : null));
  c.append(pair);
  if (r.week.length){
    const w = el("div", "fx-week");
    for (const p of r.week.slice(0, 5)){ const row = el("div"); row.append(el("span", "", nameOf(p)), el("span", "", p.agree + " of " + p.of + " alike")); w.append(row); }
    c.append(el("p", "fx-faint", "This week"), w);
  }
  c.append(el("p", "fx-p", [pluralize(r.asks, "ask", "asks"), pluralize(r.answers, "answer", "answers"), pluralize(r.helpful, "most-helpful reply", "most-helpful replies")].join(" · ")));
  c.append(btn("Share the recap", "btn-ghost", async () => {
    const lines = [];
    if (r.twin) lines.push("My Twin agrees with me " + Math.round(100 * r.twin.agree / r.twin.shared) + "% of the time");
    if (r.opposite) lines.push("My Opposite: " + Math.round(100 * r.opposite.agree / r.opposite.shared) + "% alike");
    lines.push(pluralize(r.answers, "answer", "answers") + " to friends this week");
    const blob = await drawCard({ style: (store.get("look", {}) || {}).share || "theme", kicker: "Weekly Friends Recap", title: "My week with friends", big: r.twin ? "Twin found" : "", lines, foot: "Names stay off this card" });
    metric("share_tap", { what: "friends_recap" });
    await shareCard(blob, "friends-recap.png");
  }));
  return c;
}

// ---------- Circles ----------
function circlesPanel(p){
  const c = S.circles;
  if (!c){ p.append(skeleton(2)); return; }
  if (c.invites.length){
    p.append(el("h2", "fx-h2", "Invites"));
    for (const inv of c.invites){
      const row = el("div", "fx-card fx-item");
      row.append(circleBadge(inv, "From " + nameOf(inv.owner)));
      const side = el("div", "fx-side");
      side.append(btn("No", "btn-ghost", async () => { await F.replyCircle(inv.id, false).catch(e => toast(say(e))); loadCircles(); }),
                  btn("Join", "btn-primary", async () => { await F.replyCircle(inv.id, true).catch(e => toast(say(e))); toast("You're in " + inv.name + "."); loadCircles(); loadFeed(); }));
      row.append(side); p.append(row);
    }
  }
  const h = el("h2", "fx-h2", "Your circles"); h.append(el("small", "", "Ask a circle instead of everyone. People join only if they say yes."));
  p.append(h);
  const list = el("div", "fx-card fx-list");
  for (const x of c.mine){
    const b = el("button", "fx-item"); b.type = "button";
    b.append(circleBadge(x, pluralize(x.count, "person", "people")));
    const side = el("div", "fx-side"); side.append(iconEl("right")); b.append(side);
    b.onclick = () => circleSheet(x);
    list.append(b);
  }
  p.append(list, btn("New circle", "btn-primary", () => circleEditor(null)));
  if (c.member_of.length){
    p.append(el("h2", "fx-h2", "Circles you're in"));
    const l2 = el("div", "fx-card fx-list");
    for (const x of c.member_of){
      const row = el("div", "fx-item"); row.append(circleBadge(x, nameOf(x.owner) + "'s circle"));
      const side = el("div", "fx-side");
      side.append(btn("More", "btn-ghost", () => menu(x.name, [
        { label: x.notify ? "Mute asks from this circle" : "Unmute this circle", icon: "info", run: async () => { await F.circleNotify(x.id, !x.notify).catch(e => toast(say(e))); loadCircles(); } },
        { label: "Leave circle", icon: "close", danger: true, run: async () => { await F.leaveCircle(x.id).catch(e => toast(say(e))); toast("You left " + x.name + "."); loadCircles(); } }])));
      row.append(side); l2.append(row);
    }
    p.append(l2);
  }
}
function circleBadge(x, sub){
  const w = el("div", "fx-who"), e = el("span", "fx-circle-emoji", x.emoji || "•");
  e.append(el("i", "fx-swatch fx-c" + (x.color || 0))); e.setAttribute("aria-hidden", "true");
  const t = el("div"); t.append(el("b", "", x.name), el("small", "", sub)); w.append(e, t); return w;
}
function circleSheet(x){
  openSheet({ title: x.name, build(body, close){
    const friends = ((S.people && S.people.friends) || []);
    body.append(circleBadge(x, pluralize(x.count, "person", "people")));
    const list = el("div", "fx-list");
    for (const m of x.members){
      const row = el("div", "fx-item"); row.append(who(m, m.status === "invited" ? "Invited, hasn't said yes yet" : "In the circle"));
      row.append(btn("Remove", "btn-ghost", async () => { await F.leaveCircle(x.id, m.code).catch(e => toast(say(e))); await loadCircles(); close(); circleSheet(S.circles.mine.find(c => c.id === x.id)); }));
      list.append(row);
    }
    if (!x.members.length) list.append(el("p", "fx-p", "Nobody yet. Invite friends; they join when they say yes."));
    body.append(list);
    const out = friends.filter(f => !x.members.some(m => m.code === f.code));
    if (out.length){
      const pick = new Set(), chips = el("div", "fx-chips");
      for (const f of out){ const c = el("button", "fx-chip"); c.type = "button"; c.append(face(f, "sm"), document.createTextNode(nameOf(f))); c.setAttribute("aria-pressed", "false");
        c.onclick = () => { if (pick.has(f.code)) pick.delete(f.code); else pick.add(f.code); c.setAttribute("aria-pressed", String(pick.has(f.code))); }; chips.append(c); }
      body.append(field("Invite friends", chips), btn("Send invites", "btn-primary", async () => {
        if (!pick.size) return;
        try{ const n = await F.invite(x.id, [...pick]); toast(pluralize(n, "invite", "invites") + " sent."); await loadCircles(); close(); }catch(e){ toast(say(e)); }
      }));
    }
    const tools = el("div", "fx-tools");
    tools.append(btn("Edit", "btn-ghost", () => { close(true); circleEditor(x); }));
    tools.append(btn(x.notify ? "Mute this circle's asks" : "Unmute", "btn-ghost", async () => { await F.circleNotify(x.id, !x.notify).catch(e => toast(say(e))); loadCircles(); close(); }));
    if (!x.default) tools.append(btn("Delete", "btn-ghost", async () => {
      if (!(await confirmSheet({ title: "Delete " + x.name + "?", body: "Asks already sent to it stay with the people who got them.", yes: "Delete", danger: true }))) return;
      await F.deleteCircle(x.id).catch(e => toast(say(e))); loadCircles();
    }));
    body.append(tools);
  } });
}
function circleEditor(x){
  const d = { name: x ? x.name : "", color: x ? x.color : 1, emoji: x ? x.emoji : EMOJIS[1] };
  openSheet({ title: x ? "Edit circle" : "New circle", build(body, close){
    const n = el("input", "fx-input"); n.maxLength = 30; n.value = d.name; n.placeholder = "Roommates"; n.oninput = () => { d.name = n.value; };
    const colors = el("div", "fx-chips");
    for (let i = 0; i < 8; i++){ const c = el("button", "fx-chip"); c.type = "button"; c.append(el("span", "fx-swatch fx-c" + i)); c.setAttribute("aria-label", "Colour " + (i + 1)); c.setAttribute("aria-pressed", String(d.color === i));
      c.onclick = () => { d.color = i; colors.querySelectorAll(".fx-chip").forEach((y, j) => y.setAttribute("aria-pressed", String(j === i))); }; colors.append(c); }
    const emo = el("div", "fx-chips");
    for (const e of EMOJIS){ const c = el("button", "fx-chip", e); c.type = "button"; c.setAttribute("aria-pressed", String(d.emoji === e)); c.onclick = () => { d.emoji = e; emo.querySelectorAll(".fx-chip").forEach(y => y.setAttribute("aria-pressed", String(y === c))); }; emo.append(c); }
    const save = btn(x ? "Save" : "Make circle", "btn-primary", async () => {
      if (!d.name.trim()){ n.focus(); return; }
      try{ await F.saveCircle(x ? x.id : null, d.name.trim(), d.color, d.emoji); close(); await loadCircles(); toast(x ? "Saved." : "Circle made. Invite friends to it."); }catch(e){ toast(say(e)); }
    });
    body.append(field("Name", n), field("Colour", colors), field("Emoji", emo), save);
  } });
}

// ---------- People ----------
function peoplePanel(p){
  const pe = S.people;
  // Add by @name.
  const add = el("div", "fx-card");
  add.append(el("h2", "fx-h2", "Add a friend"));
  const row = el("div", "fx-row"), q = el("input", "fx-input"); q.placeholder = "@username"; q.setAttribute("aria-label", "Their @username"); q.autocapitalize = "off"; q.autocomplete = "off";
  const found = el("div", "fx-list");
  const find = btn("Find", "btn-primary", async () => {
    const n = q.value.trim().replace(/^@/, ""); if (!n) return;
    try{
      const r = await F.findUser(n);
      found.replaceChildren(r ? personRow(r, r.friends ? "Friends" : r.you_asked ? "Request sent" : r.they_asked ? "Added you" : null) : el("p", "fx-p", "Nobody by that name. Usernames are 3 to 20 letters, numbers or _."));
    }catch(e){ toast(say(e)); }
  });
  q.onkeydown = e => { if (e.key === "Enter") find.click(); };
  row.append(q, find); add.append(row, found);
  const share = el("div", "fx-tools");
  share.append(btn("Share invite link", "btn-ghost", () => invite(false)), btn("QR code", "btn-ghost", () => invite(true)), btn("From contacts", "btn-ghost", contacts));
  add.append(share);
  p.append(add);
  if (!pe){ p.append(skeleton(2)); return; }
  if (pe.requests && pe.requests.length){
    p.append(el("h2", "fx-h2", "Added you"));
    const l = el("div", "fx-card fx-list");
    for (const r of pe.requests){
      const it = el("div", "fx-item"); it.append(who(r, r.mutual_friends ? pluralize(r.mutual_friends, "friend", "friends") + " in common" : null));
      const s = el("div", "fx-side");
      s.append(btn("Not now", "btn-ghost", async () => { await F.declineFriend(r.code).catch(e => toast(say(e))); loadPeople(); }),
               btn("Add back", "btn-primary", async () => { await F.addFriend(r.code).catch(e => toast(say(e))); toast("You're friends now."); loadPeople(); loadFeed(); }));
      it.append(s); l.append(it);
    }
    p.append(l);
  }
  // Your friends as a number (and a few faces); tapping it shows the whole list.
  if (pe.friends.length){
    const c = el("button", "fx-card fx-count"); c.type = "button";
    const faces = el("span", "fx-faces"); pe.friends.slice(0, 4).forEach(f => faces.append(face(f, "sm")));
    const t = el("span", "fx-count-t"); t.append(el("b", "", String(pe.friends.length)), el("span", "", pe.friends.length === 1 ? "friend" : "friends"));
    c.append(t, faces, iconEl("right"));
    c.setAttribute("aria-label", pluralize(pe.friends.length, "friend", "friends") + ". Show the list");
    c.onclick = () => friendsSheet(pe.friends);
    p.append(c, el("p", "fx-p fx-note", "Only your friends see what you post to Friends, and your answers."));
  } else p.append(el("h2", "fx-h2", "Friends"), el("p", "fx-p", "Nobody yet. Friends see each other's answers; strangers never do."));
  if (S.recap && S.recap.month && S.recap.month.length) p.append(monthCard(S.recap));
  if (pe.suggestions && pe.suggestions.length){
    const hs = el("h2", "fx-h2", "People you may know"); hs.append(el("small", "", "People who chose to show up here."));
    p.append(hs);
    const l = el("div", "fx-card fx-list"); for (const s of pe.suggestions) l.append(personRow(s, pluralize(s.mutual_friends || 0, "friend", "friends") + " in common")); p.append(l);
  }
  if (pe.sent && pe.sent.length){
    p.append(el("h2", "fx-h2", "Waiting on them"));
    const l = el("div", "fx-card fx-list"); for (const s of pe.sent) l.append(personRow(s, "Request sent")); p.append(l);
  }
  if (pe.blocked) p.append(btn("Blocked (" + pe.blocked + ")", "btn-ghost", blockedSheet));
}
function friendsSheet(list){
  openSheet({ title: pluralize(list.length, "friend", "friends"), build(body, close){
    const l = el("div", "fx-list");
    for (const f of list){
      const b = el("button", "fx-item"); b.type = "button";
      b.append(who(f, [f.agree != null && f.shared ? Math.round(100 * f.agree / f.shared) + "% alike" : null, f.answered ? "Answered today" : null].filter(Boolean).join(" · ") || null));
      b.append(iconEl("right")); b.onclick = () => { close(true); friendCard(f); }; l.append(b);
    }
    body.append(l);
  } });
}
function personRow(r, sub){
  const it = el("div", "fx-item"); it.append(who(r, sub));
  if (!r.friends && sub !== "Request sent") it.append(btn(r.they_asked ? "Add back" : "Add", "btn-primary", async e => {
    e.currentTarget.disabled = true;
    try{ const x = await F.addFriend(r.code); toast(x && x.status === "friends" ? "You're friends now." : "Request sent. You're friends when they add you back."); loadPeople(); loadFeed(); }catch(x){ toast(say(x)); }
  }));
  return it;
}
async function invite(qr){
  let tok = null, me = S.me;
  try{ [tok, me] = await Promise.all([F.myInvite().catch(() => null), me ? me : ctx.backend.account()]); S.me = me; }catch{}
  const code = me && me.code;
  if (!code){ toast("Your invite is ready after your first answer."); return; }
  // The name the invite shows ("Maya invited you"): the first name you gave Verd, else your @name; nothing else of yours.
  const shown = cleanName(store.get("myName", "")) || (me.username ? "@" + me.username : "");
  const url = siteUrl() + "#" + (tok ? "i=" + tok + "&" : "") + "f=" + code + (shown ? "&n=" + encodeURIComponent(shown) : "");
  // The reward event (and, through it, the invite_created measurement).
  if (ctx.emitEvent) ctx.emitEvent("invite_created", { what: qr ? "qr" : "link" });
  if (!qr){
    try{ if (navigator.share){ await navigator.share({ title: "Verd", text: "Join me on Verd. Sign in and we're friends right away.", url }); return; } }catch(e){ if (e && e.name === "AbortError") return; }
    try{ await navigator.clipboard.writeText(url); toast("Invite link copied."); }catch{ toast(url); }
    return;
  }
  let qrcode = null; try{ qrcode = (await import("../qr-lite.js")).qrcode; }catch{ toast("Couldn't load the QR code. Check your connection."); return; }
  openSheet({ title: "Your QR code", sub: "A friend points their camera here to add you.", build(body){
    const q = qrcode(0, "M"); q.addData(url); q.make();
    const n = q.getModuleCount(), pad = 4, size = n + pad * 2; let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += "M" + (c + pad) + " " + (r + pad) + "h1v1h-1z";
    const box = el("div", "fx-qr");
    box.innerHTML = '<svg viewBox="0 0 ' + size + " " + size + '" role="img" aria-label="QR code for your invite link" shape-rendering="crispEdges"><rect width="' + size + '" height="' + size + '" fill="var(--color-ink)"/><path d="' + d + '" fill="var(--color-bg)"/></svg>';
    body.append(box);
  } });
}
// Contacts, opt-in both ways: you can be found by your own number or email only if you say so, and looking up your
// contacts sends only hashes (nothing readable leaves the phone).
function contacts(){
  const picker = "contacts" in navigator && "ContactsManager" in window;
  openSheet({ title: "Find friends from contacts", build(body, close){
    body.append(el("p", "fx-p", "Only scrambled codes (hashes) of numbers and emails leave your phone. Nobody can find you this way unless you turn it on below."));
    const me = el("input", "fx-input"); me.placeholder = "Your phone number or email"; me.autocomplete = "tel";
    const on = btn("Let people with my number find me", "btn-ghost", async () => {
      const h = await hashContact(me.value); if (!h){ toast("Type a phone number or an email."); return; }
      try{ await F.setContacts([h]); toast("On. People who have this in their contacts can find you."); }catch(e){ toast(say(e)); }
    });
    const off = btn("Turn off", "btn-ghost", async () => { try{ await F.setContacts([]); toast("Off. Nobody can find you from their contacts."); }catch(e){ toast(say(e)); } });
    body.append(field("Be findable (optional)", me), el("div", "fx-tools")); body.lastChild.append(on, off);
    const results = el("div", "fx-list");
    if (picker){
      body.append(btn("Choose contacts to look up", "btn-primary", async () => {
        let picked = [];
        try{ picked = await navigator.contacts.select(["tel", "email"], { multiple: true }); }catch{ return; }
        const vals = picked.flatMap(c => [...(c.tel || []), ...(c.email || [])]).slice(0, 1000);
        const hs = (await Promise.all(vals.map(hashContact))).filter(Boolean);
        try{
          const r = await F.matchContacts([...new Set(hs)]);
          results.replaceChildren(...(r.length ? r.map(p => personRow({ ...p, friends: p.friend }, p.friend ? "Friends" : "In your contacts")) : [el("p", "fx-p", "None of them can be found yet. Send them your invite link.")]));
        }catch(e){ toast(say(e)); }
      }));
    } else body.append(el("p", "fx-faint", "This browser can't share contacts with web pages. Your invite link or QR code works everywhere."));
    body.append(results);
  } });
}
async function blockedSheet(){
  let list = []; try{ list = await F.blocks(); }catch{}
  openSheet({ title: "Blocked", build(body, close){
    if (!list || !list.length){ body.append(el("p", "fx-p", "Nobody.")); return; }
    for (const b of list){ const r = el("div", "fx-item"); r.append(who(b)); r.append(btn("Unblock", "btn-ghost", async () => { await F.unblock(b.code).catch(e => toast(say(e))); close(); loadPeople(); })); body.append(r); }
  } });
}

// A friend's card: one line on how often you agree (once you share enough days). Since 2026-12-07 there's no Twin or
// Opposite, shared streak, Advisor count, level or Nudge. Mute, remove, block or report, each one tap.
async function friendCard(f){
  let c = null; try{ c = await F.card(f.code); }catch{}
  if (!c){ toast("Couldn't open their card."); return; }
  openSheet({ title: nameOf(c), build(body, close){
    const top = el("div", "fx-profile"); top.append(face(c, "lg"), el("h3", "", nameOf(c)));
    if (c.username) top.append(el("p", "fx-faint", "@" + c.username));
    if (c.bio) top.append(el("p", "fx-p", c.bio));
    top.append(el("p", "fx-agree", c.agree != null && c.shared ? "You agree " + Math.round(100 * c.agree / c.shared) + "% of the time" : "After 3 days of answering, you'll see how often you agree."));
    body.append(top);
    const t = el("div", "fx-tools");
    t.append(btn(c.muted ? "Unmute" : "Mute", "btn-ghost", async () => { try{ await F.mute(c.code, !c.muted); toast(c.muted ? "Unmuted." : "Muted. Their asks wait at the end and nothing from them pings you."); close(); }catch(e){ toast(say(e)); } }));
    t.append(btn("More", "btn-ghost", () => menu(nameOf(c), [
      { label: "Remove friend", icon: "close", run: async () => { if (await confirmSheet({ title: "Remove " + nameOf(c) + "?", body: "You stop seeing each other's answers and asks.", yes: "Remove", danger: true })){ await F.removeFriend(c.code).catch(e => toast(say(e))); loadPeople(); loadFeed(); } } },
      { label: "Block", icon: "close", danger: true, run: async () => { if (await confirmSheet({ title: "Block " + nameOf(c) + "?", body: "They can't add you, ask you or see your answers. They aren't told.", yes: "Block", danger: true })){ await F.block(c.code).catch(e => toast(say(e))); loadPeople(); loadFeed(); } } },
      { label: "Report", icon: "flag", danger: true, run: async () => { await F.reportUser(c.code, "friends").catch(e => toast(say(e))); toast("Thanks. A person will look at it."); } }])));
    body.append(t);
  } });
}
