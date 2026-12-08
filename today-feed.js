// The feed under today's question: what people are asking, for the tab you're on (Friends, World, Country, State,
// Near me), answered and talked about right where you are. Each post's answers are buttons and its comments open in
// place; nothing sends you to another page to take part. Debates and today's answered question live in Explore.
// (Friends' asks are off: FEATURE_ASKS in flags.js.)
//
// Downloads once the browser is idle after Today is up (today.js loadExtras), so the question's first paint and first
// tap stay as fast as before. It draws into #tfeed (index.html), which #below's redraws never touch, so a half-written
// comment survives a new vote count.
import { loadCss } from "./load-css.js";
import { $, el, icon, store, toast, haptics, pluralize } from "./util.js";
import { myPlace, placeSet } from "./state.js";
import { currentScope } from "./today.js";
import { metric } from "./metrics.js";
import { postAnswers, postCounts, pickIndex, shares, canEdit } from "./core.js";

const styled = loadCss(new URL("./feed.css", import.meta.url).href);
const STEP = 8;   // cards added at a time as you near the end
const TAB = { friends: "your friends", world: "the world", country: "your country", state: "people near you" };
const SEES = { friends: ["friends", "close"], world: ["world"], country: ["country", "state", "city"], state: ["state", "city"], city: ["city"] };
let ctx = null, box = null, data = null, loadedAt = 0, io = null, started = false, drawn = null;

const live = () => ctx && ctx.backend && ctx.backend.mode === "live";
const n = v => Math.max(0, +v || 0);
const pct = (a, b) => a + b ? Math.round(a * 100 / (a + b)) : 50;
const placeArgs = () => { const p = myPlace(); return { cc: p.country || "XX", st: p.state || null, ci: p.city || null }; };
const pid = p => +String(p.id).replace(/^p/, "");
const ago = t => { const m = Math.max(1, Math.round((Date.now() - t) / 60000)); return m < 60 ? m + "m" : m < 1440 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d"; };
function link(href, cls, text){ const a = el("a", cls, text); a.href = href; a.dataset.route = ""; return a; }
function btn(cls, text, run){ const b = el("button", cls, text); b.type = "button"; if (run) b.onclick = run; return b; }
const signedIn = () => !!(ctx.backend.signedIn && ctx.backend.signedIn());

export async function mountFeed(c){
  ctx = c; box = $("tfeed");
  if (!box || started || !live()) return;
  started = true;
  await styled;
  box.replaceChildren(skeleton());   // grey shapes while the first posts load
  addEventListener("verd:scope", () => { if (Date.now() - loadedAt > 60000) load().then(draw); else draw(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkNew(); });
  addEventListener("verd:posted", () => load().then(draw));
  addEventListener("verd:unfold", () => draw());
  setInterval(() => { if (document.visibilityState === "visible") checkNew(); }, 60000);
  pullToRefresh();
  await load(); draw();
}

// ---------- Fresh posts: a "new posts" pill instead of the page jumping, and pull down to refresh (2026-12-07) ----------
let fresh = null, checking = false;
async function checkNew(){
  if (checking || !data || Date.now() - loadedAt < 30000) return;
  checking = true;
  try{
    const r = await ctx.backend.rpc("get_posts", placeArgs()).catch(() => null);
    if (!r || !r.posts) return;
    const known = new Set(data.posts.map(p => String(p.id)));
    const scope = currentScope();
    const added = r.posts.filter(p => !known.has(String(p.id)) && !p.mine && SEES[scope].includes(p.scope));
    fresh = r; loadedAt = Date.now();
    if (added.length) showPill(added.length); else { applyFresh(false); }
  } finally { checking = false; }
}
function applyFresh(scroll){
  if (!fresh) return;
  data = { ...data, posts: fresh.posts || [], open: fresh.open !== false }; fresh = null;
  hidePill(); draw();
  if (scroll && box) box.scrollIntoView({ block: "start", behavior: "smooth" });
}
let pill = null;
function showPill(k){
  if (!pill){ pill = btn("tf-pill", ""); pill.onclick = () => applyFresh(true); document.body.append(pill); }
  pill.innerHTML = icon("up"); pill.append(el("span", "", k === 1 ? "1 new post" : k + " new posts"));
  pill.hidden = false;
}
function hidePill(){ if (pill) pill.hidden = true; }
// At the very top of Home, pulling down past the line reloads the feed.
function pullToRefresh(){
  let y0 = null, dy = 0, mark = null;
  const onHome = () => document.documentElement.dataset.route === "today" && !document.querySelector("dialog[open]");
  addEventListener("touchstart", e => { y0 = onHome() && scrollY <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
  addEventListener("touchmove", e => {
    if (y0 == null) return;
    dy = e.touches[0].clientY - y0;
    if (dy > 12){
      if (!mark){ mark = el("div", "tf-pull"); mark.innerHTML = icon("up"); document.body.append(mark); }
      mark.style.transform = "translate(-50%," + Math.min(64, dy / 2) + "px) rotate(" + (dy > 80 ? 0 : 180) + "deg)";
      mark.classList.toggle("ready", dy > 80);
    }
  }, { passive: true });
  addEventListener("touchend", async () => {
    const go = y0 != null && dy > 80; y0 = null;
    if (mark){ mark.classList.add("spin"); }
    if (go){ haptics.light(); try{ await load(); hidePill(); fresh = null; draw(); }catch{} }
    if (mark){ mark.remove(); mark = null; }
  }, { passive: true });
}
function skeleton(){
  const w = el("div", "tf-list");
  for (let i = 0; i < 3; i++){ const c = el("div", "tf-card tf-skel"); c.append(el("i", "s1"), el("i", "s2"), el("i", "s3")); w.append(c); }
  w.setAttribute("aria-busy", "true"); w.setAttribute("aria-label", "Loading posts");
  return w;
}

// ---------- Loading: everything once, then each tab is a filter ----------
async function load(){
  const b = ctx.backend;
  const [posts, debates, asks] = await Promise.all([
    b.rpc("get_posts", placeArgs()).catch(() => null),
    null,   // debates moved to Explore (2026-12-07)
    ctx.flag("FEATURE_ASKS") && signedIn() ? friendsAsks() : []
  ]);
  data = {
    posts: (posts && posts.posts) || [], open: !posts || posts.open !== false,
    debates: ((debates && !debates.off && debates.items) || []).filter(d => d && d.status === "open"),
    asks: asks || []
  };
  loadedAt = Date.now();
}

// Latest (newest first, as the database sends them) or Top (most flamed in the last day first, then the rest).
let sort = store.get("feedSort", "latest") === "top" ? "top" : "latest";
const DAY = 864e5;
function sorted(list){
  if (sort !== "top") return list;
  const now = Date.now(), score = p => n(p.likes) * 3 + n(p.total) + (p.comments || []).length * 2;
  const recent = list.filter(p => now - p.t < DAY), older = list.filter(p => now - p.t >= DAY);
  const by = (a, b) => score(b) - score(a) || b.t - a.t;
  return [...recent.sort(by), ...older.sort(by)];
}
function sortBar(){
  const w = el("div", "tf-sort"); w.setAttribute("role", "group"); w.setAttribute("aria-label", "Sort posts");
  for (const [k, label] of [["latest", "Latest"], ["top", "Top"]]){
    const b = btn("tf-sort-b", label, () => { if (sort === k) return; sort = k; store.set("feedSort", k); draw(); });
    b.setAttribute("aria-pressed", String(sort === k)); w.append(b);
  }
  return w;
}

function itemsFor(scope){
  if (!data) return [];
  const posts = sorted(data.posts.filter(p => SEES[scope].includes(p.scope) && (!p.status || p.status === "approved" || p.mine))).map(p => ({ type: "post", p }));
  if (scope === "friends") return [...data.asks.map(a => ({ type: "ask", a })), ...posts];
  return posts;   // debates live in Explore since 2026-12-07, not in the World feed
}

function draw(){
  if (!box) return;
  const scope = currentScope();
  if (io){ io.disconnect(); io = null; }
  const list = el("div", "tf-list"), more = el("div", "tf-more");
  box.replaceChildren(composer(scope), sortBar(), list);
  drawn = scope;
  // Answered on an earlier visit: the question lives in Explore now, with one line here pointing to it.
  if (document.documentElement.classList.contains("q-done")) list.append(doneLine());
  const local = scope === "country" || scope === "state" || scope === "city";
  if (local && !placeSet()){ list.append(emptyCard("See what people near you are saying", "Add your country, state and city, and this tab fills with posts from there.", link("/settings#place", "btn btn-primary", "Set my place"))); return; }
  if (scope === "friends" && !signedIn()){ list.append(emptyCard("Your friends, in one feed", "Sign in, add your friends, and what they post shows up here.", btn("btn btn-primary", "Sign in", () => ctx.signIn && ctx.signIn("friends")))); return; }
  if (scope === "friends") list.append(suggestStrip());
  const items = itemsFor(scope);
  if (!items.length){
    list.append(scope === "friends"
      ? emptyCard("Nothing from friends yet", "Post something for them, or add more friends.", link("/friends?tab=people", "btn btn-ghost", "Find friends"))
      : emptyCard("Nothing here yet", "Be the first to post for " + TAB[scope] + ".", null));
    return;
  }
  let shown = 0;
  const add = () => {
    for (const it of items.slice(shown, shown + STEP)){ try{ list.append(it.type === "post" ? postCard(it.p) : it.type === "debate" ? debateCard(it.d) : askCard(it.a)); }catch{} }
    shown += STEP;
    if (shown >= items.length){ if (io){ io.disconnect(); io = null; } more.replaceWith(endCard()); }
  };
  box.append(more); add();
  if (shown < items.length && "IntersectionObserver" in window){
    io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) add(); }, { rootMargin: "800px 0px" });
    io.observe(more);
  } else while (shown < items.length) add();
  metric("feed_shown", { scope, n: items.length });
}

// People you may know (friends of 2 or more of your friends who chose to show up), at the top of the Friends tab.
// Fetched once a visit; it stays out of the way when there's nobody to suggest.
let suggest = null;
function suggestStrip(){
  const w = el("section", "tf-suggest"); w.hidden = true; w.setAttribute("aria-label", "People you may know");
  const fill = list => {
    const fresh = (list || []).filter(x => !x.added).slice(0, 8);
    if (!fresh.length){ w.hidden = true; return; }
    const row = el("div", "tf-suggest-row");
    for (const x of fresh){
      const c = el("div", "tf-sg"), name = x.username ? "@" + x.username : "Someone";
      const f = el("span", "tf-sg-face", (x.avatar || name.replace(/^@/, "").slice(0, 1).toUpperCase())); f.setAttribute("aria-hidden", "true");
      c.append(f, el("b", "", name), el("small", "", pluralize(x.mutual_friends || 0, "friend", "friends") + " in common"));
      const add = btn("btn btn-primary tf-sg-add", "Add", async () => {
        add.disabled = true;
        try{ await ctx.backend.rpc("add_friend", { c: x.code }, true); x.added = true; add.textContent = "Sent"; add.setAttribute("aria-label", "Request sent to " + name); metric("suggest_add"); }
        catch{ add.disabled = false; toast("Couldn't add them. Try again."); }
      });
      add.setAttribute("aria-label", "Add " + name);
      c.append(add); row.append(c);
    }
    w.replaceChildren(el("h3", "tf-suggest-h", "People you may know"), row); w.hidden = false;
  };
  if (suggest) fill(suggest);
  else ctx.backend.rpc("my_friends", {}, true).then(r => { suggest = (r && r.suggestions) || []; fill(suggest); }).catch(() => {});
  return w;
}

function doneLine(){
  const a = link("/explore", "tf-done", "");
  a.innerHTML = icon("check");
  a.append(el("span", "", "You answered today's question"), el("b", "", "See results"));
  return a;
}
function emptyCard(title, sub, action){
  const c = el("div", "tf-card tf-empty"); c.append(el("h3", "tf-title", title), el("p", "tf-sub", sub)); if (action) c.append(action); return c;
}
function endCard(){
  const e = el("div", "tf-end");
  e.append(el("p", "", "You're all caught up."));
  e.append(link("/explore", "btn btn-ghost", "More in Explore"));
  return e;
}

// ---------- Posting: one tap from the top of the feed, to the tab you're on ----------
function composer(scope){
  const c = btn("tf-compose", "");
  c.innerHTML = icon("plus");
  c.append(el("span", "", "Post to " + TAB[scope] + "…"));
  c.setAttribute("aria-label", "Post to " + TAB[scope]);
  c.onclick = () => import("./posts.js").then(m => m.compose(ctx, () => dispatchEvent(new Event("verd:posted")), scope));
  return c;
}

// ---------- A post: the question, its answers as buttons, and its comments right there ----------
// Two answers (Yes and No, its own two, or This one and That one) split one bar; a poll's 3 or 4 answers get a bar
// each. An advice post has no answers: friends answer in the comments, which open at once.
function postCard(p){
  const c = el("article", "tf-card tf-post" + (p.kind === "advice" ? " tf-advice" : ""));
  const shots = n(p.photos), labels = postAnswers(p);
  const kick = el("div", "tf-kick");
  kick.append(el("b", "", p.scope === "friends" ? "Friends" : p.scope === "close" ? "Close friends" : p.scope === "world" ? "World" : placeLabel(p.scope)), el("span", "", ago(p.t)));
  if (p.kind === "advice") kick.append(el("span", "tf-tag", "Advice"));
  if (p.edited) kick.append(el("span", "tf-edited", "edited"));
  if (p.mine) kick.append(el("span", "tf-tag", p.status && p.status !== "approved" ? (p.status === "pending" ? "Yours · waiting for review" : "Yours · " + p.status) : "Yours"));
  kick.append(moreBtn(p, c));
  c.append(kick, el("h3", "tf-title", p.body));
  if (shots) c.append(photoBox(p, shots, c));
  if (!labels.length){
    c.append(el("p", "tf-sub", p.mine ? "Your friends answer in the comments." : "Your friend wants advice. Answer in the comments."), commentBar(p, c));
    if (!p.mine || (p.comments || []).length) openComments(p, c);
    return c;
  }
  const sides = el("div", "tf-sides" + (labels.length === 3 ? " tf-3" : labels.length === 4 ? " tf-4" : "")), result = el("div", "tf-split-wrap");
  sides.setAttribute("role", "group"); sides.setAttribute("aria-label", "Answer: " + p.body);
  const paint = () => {
    const voted = p.my_vote != null || p.mine;
    sides.hidden = voted; result.replaceChildren();
    if (!voted){ result.append(el("p", "tf-sub", p.total ? pluralize(p.total, "answer", "answers") + " so far. Answer to see the split." : "Be the first to answer.")); return; }
    const k = postCounts(p), t = k.reduce((s, x) => s + x, 0), mine = pickIndex(p.my_vote);
    if (!t){ result.append(el("p", "tf-sub", "No answers yet.")); return; }
    result.append(labels.length === 2 ? splitBar(k[0], k[1], labels[0], labels[1], mine) : pollBars(k, labels, mine),
      el("p", "tf-sub", pluralize(t, "answer", "answers") + (p.close ? " · This one is splitting people." : "")));
  };
  labels.forEach((label, i) => {
    sides.append(btn("tf-side " + "abcd"[i], label, async () => {
      haptics.light(); sides.querySelectorAll("button").forEach(z => { z.disabled = true; });
      try{
        await ctx.backend.ensureSession();
        if (labels.length === 2){
          const r = await ctx.backend.rpc("judge_post", { pid: pid(p), yes: i === 0, ...placeArgs() }, true);
          p.my_vote = i === 0; p.yes = r.yes; p.no = r.no; p.counts = null; p.total = n(r.yes) + n(r.no);
        } else {
          const r = await ctx.backend.rpc("vote_post", { pid: pid(p), choice: i, ...placeArgs() }, true);
          p.my_vote = r.my_vote; p.counts = r.counts; p.total = postCounts(p).reduce((s, x) => s + x, 0);
        }
        paint();
        metric("feed_answer", { scope: p.scope, poll: labels.length > 2 ? 1 : 0 });
        if (!c.querySelector(".tf-cm-list")) openComments(p, c);   // straight into the conversation
      }catch(e){ sides.querySelectorAll("button").forEach(z => { z.disabled = false; }); toast(/no such post/.test((e && e.message) || "") ? "That post isn't up anymore." : "Couldn't count that. Try again."); }
    }));
  });
  paint();
  c.append(sides, result, commentBar(p, c));
  return c;
}
// A poll's answers once you've answered: one bar each, longest for the most picked.
function pollBars(k, labels, mine){
  const w = el("div", "tf-poll"), pc = shares(k), top = Math.max(1, ...k);
  labels.forEach((label, i) => {
    const row = el("div", "tf-poll-row" + (i === mine ? " mine" : "")), f = el("i");
    f.style.transform = "scaleX(" + (k[i] / top) + ")";
    row.append(f, el("span", "", label + (i === mine ? " ✓" : "")), el("b", "", pc[i] + "%"));
    w.append(row);
  });
  w.setAttribute("role", "img"); w.setAttribute("aria-label", labels.map((l, i) => pc[i] + "% " + l).join(", "));
  return w;
}
// A photo post's photos (friends only): their places are kept at once so nothing jumps, and the photos arrive a
// moment after the post, fetched once each.
const photoCache = new Map();
function photoBox(p, shots, c){
  const g = el("div", "tf-pics" + (shots === 2 ? " two" : ""));
  // Double-tap a photo to flame the post (a second double-tap doesn't take it back).
  let lastTap = 0;
  const flameIt = () => {
    const f = c && c.querySelector(".tf-flame"); if (!f) return;
    if (!p.liked) f.click(); else haptics.light();
    const burst = el("span", "tf-burst"); burst.innerHTML = icon("flame"); g.append(burst); setTimeout(() => burst.remove(), 700);
  };
  g.addEventListener("touchend", e => { if (e.touches.length) return; const now = Date.now(); if (now - lastTap < 300){ e.preventDefault(); lastTap = 0; flameIt(); } else lastTap = now; });
  g.addEventListener("dblclick", e => { e.preventDefault(); flameIt(); });
  const imgs = Array.from({ length: shots }, (_, i) => { const f = el("figure", "tf-pic"), im = el("img"); im.alt = shots === 2 ? (i ? "That one" : "This one") : "Photo"; im.decoding = "async"; f.append(im); g.append(f); return im; });
  const id = pid(p);
  if (!photoCache.has(id)) photoCache.set(id, ctx.backend.rpc("get_photos", { pid: id }, true).catch(() => { photoCache.delete(id); return null; }));
  photoCache.get(id).then(list => { if (!list) return; imgs.forEach((im, i) => { if (!list[i]) return; im.onload = () => im.classList.add("in"); im.src = "data:image/jpeg;base64," + list[i]; }); });
  return g;
}
const placeLabel = k => { const pl = myPlace(); return k === "city" ? pl.city || "City" : k === "state" ? pl.state || "State" : "Country"; };
function splitBar(a, b, la, lb, mine){
  const w = el("div", "tf-split-box"), p = pct(a, b), bar = el("div", "tf-split"), ba = el("i", "a"), bb = el("i", "b");
  ba.style.flexGrow = String(a + b ? p : 50); bb.style.flexGrow = String(a + b ? 100 - p : 50); bar.append(ba, bb);
  bar.setAttribute("role", "img"); bar.setAttribute("aria-label", p + "% " + la + ", " + (100 - p) + "% " + lb);
  const lab = el("div", "tf-splitlab");
  lab.append(el("span", "a", p + "% " + la + (mine === 0 ? " ✓" : "")), el("span", "b", (100 - p) + "% " + lb + (mine === 1 ? " ✓" : "")));
  w.append(lab, bar); return w;
}

// The comment button is the biggest thing on the card after the answers: one tap shows the conversation and a box to
// add to it, in the card itself.
function commentBar(p, c){
  const row = el("div", "tf-acts"), k = (p.comments || []).filter(x => !x.status || x.status === "approved" || x.mine).length;
  row.append(flameBtn(p));
  const b = btn("tf-act tf-cm-btn", "");
  b.innerHTML = icon("comment");
  b.append(el("span", "", k ? String(k) : ""));
  b.setAttribute("aria-label", k ? pluralize(k, "comment", "comments") : "Comment");
  b.setAttribute("aria-expanded", "false");
  b.onclick = () => { const open = c.querySelector(".tf-cm"); if (open){ open.remove(); b.setAttribute("aria-expanded", "false"); } else { openComments(p, c); } };
  const last = (p.comments || []).filter(x => x.status === "approved" || !x.status).slice(-1)[0];
  row.append(b);
  if (last){ const peek = btn("tf-peek", ""); peek.append(el("span", "", last.body)); peek.onclick = () => b.click(); row.append(peek); }
  return row;
}
// A flame (a like): one tap gives it, another takes it back. The count changes at once and settles on the database's.
function flameBtn(p){
  const f = btn("tf-act tf-flame", ""), num = el("span", "");
  f.innerHTML = icon("flame"); f.append(num);
  const paint = () => { const k = n(p.likes); num.textContent = k ? String(k) : ""; f.setAttribute("aria-pressed", String(!!p.liked)); f.setAttribute("aria-label", "Flame" + (k ? ", " + pluralize(k, "flame", "flames") : "")); };
  let busy = false;
  f.onclick = async () => {
    if (busy) return; busy = true;
    const was = !!p.liked; p.liked = !was; p.likes = n(p.likes) + (was ? -1 : 1); paint();
    if (!was){ haptics.light(); f.classList.remove("pop"); void f.offsetWidth; f.classList.add("pop"); }
    try{
      await ctx.backend.ensureSession();
      const r = await ctx.backend.rpc("like_post", { pid: pid(p), liked: !was, ...placeArgs() }, true);
      if (r){ p.likes = n(r.likes); p.liked = !!r.liked; paint(); }
      if (!was) metric("feed_flame", { scope: p.scope });
    }catch(e){ p.liked = was; p.likes = n(p.likes) + (was ? 1 : -1); paint(); toast(/no such post/.test((e && e.message) || "") ? "That post isn't up anymore." : "Couldn't do that. Try again."); }
    busy = false;
  };
  paint(); return f;
}
// The conversation under a post: comments in order, each with its replies under it (one level), a flame for each,
// and one box at the bottom that writes a comment or, after Reply, a reply.
function openComments(p, c){
  const b = c.querySelector(".tf-cm-btn"); if (b) b.setAttribute("aria-expanded", "true");
  const wrap = el("div", "tf-cm"), list = el("ul", "tf-cm-list");
  const labels = postAnswers(p);
  const sideName = s => s === 0 || s === 1 ? labels[s] || null : null;
  const shown = x => !x.status || x.status === "approved" || x.mine;
  let replyTo = null;
  const f = el("form", "tf-cm-form"), t = el("input", "tf-cm-in"), to = el("div", "tf-cm-to");
  to.hidden = true;
  const placeholder = () => p.kind === "advice" && !p.mine ? "Give your advice…" : "Add a comment…";
  t.maxLength = 200; t.placeholder = placeholder(); t.enterKeyHint = "send"; t.setAttribute("aria-label", "Add a comment");
  const setReply = x => {
    replyTo = x; to.replaceChildren(); to.hidden = !x;
    if (x){
      to.append(el("span", "", "Replying to " + (x.mine ? "yourself" : x.code ? "a friend" : "someone")));
      const cancel = btn("btn btn-text", "Cancel", () => { setReply(null); });
      to.append(cancel); t.placeholder = "Write a reply…"; t.focus();
    } else t.placeholder = placeholder();
  };
  const row = x => {
    const li = el("li", x.parent ? "tf-cm-reply" : ""), m = el("span", "tf-cm-m");
    m.append(el("b", "", x.mine ? "You" : x.code ? "A friend" : "Someone"));
    const s = sideName(x.side); if (s && !x.parent) m.append(el("span", "", s));
    if (x.mine && x.status && x.status !== "approved") m.append(el("span", "", "waiting for review"));
    const acts = el("div", "tf-cm-acts");
    if (x.id){
      acts.append(commentFlame(x));
      if (!x.status || x.status === "approved") acts.append(btn("tf-cm-reply-btn", "Reply", () => setReply(x)));
    }
    li.dataset.id = x.id || "";
    li.append(m, el("p", "", x.body), acts);
    return li;
  };
  const draw = () => {
    list.replaceChildren();
    const items = (p.comments || []).filter(shown);
    if (!items.length){ list.append(el("li", "tf-cm-none", p.kind === "advice" ? "No advice yet. Be the first." : "No comments yet. Start it.")); return; }
    const ids = new Set(items.map(x => x.id));
    for (const x of items.filter(x => !x.parent || !ids.has(x.parent))){
      list.append(row(x));
      for (const r of items.filter(y => y.parent && y.parent === x.id)) list.append(row(r));
    }
  };
  draw();
  const go = btn("btn btn-primary tf-cm-go", "Send"); go.type = "submit";
  f.append(t, go);
  f.onsubmit = async e => {
    e.preventDefault(); const body = t.value.trim(); if (body.length < 2){ t.focus(); return; }
    go.disabled = t.disabled = true;
    try{
      await ctx.backend.ensureSession();
      const args = { pid: pid(p), body, ...placeArgs() };
      if (replyTo && replyTo.id) args.reply_to = replyTo.id;
      const r = await ctx.backend.rpc("create_comment", args, true);
      const mine = pickIndex(p.my_vote);
      const x = { id: r && r.id, body, mine: true, status: (r && r.status) || "approved", side: mine === 0 || mine === 1 ? mine : null, t: Date.now(),
        parent: (r && r.parent) || (replyTo && (replyTo.parent || replyTo.id)) || null, likes: 0, liked: false };
      (p.comments = p.comments || []).push(x);
      t.value = ""; setReply(null); draw();
      const cb = c.querySelector(".tf-cm-btn"), lab = cb && cb.querySelector("span"), k = p.comments.filter(shown).length;
      if (lab){ lab.textContent = String(k); cb.setAttribute("aria-label", pluralize(k, "comment", "comments")); }
      metric("feed_comment", { scope: p.scope, reply: x.parent ? 1 : 0 });
      if (x.status !== "approved") toast("Posted. It shows to others once it's checked.");
    }catch(e2){
      const m = (e2 && e2.message) || "";
      if (/sign in|age needed/.test(m) && ctx.signIn){ ctx.signIn("comment"); }
      else toast(/blocked words/.test(m) ? "Keep it friendly: no slurs, contact details, links or threats." : /13 and older/.test(m) ? "Commenting is for 13 and older."
        : /judge it first/.test(m) ? "Answer it first, then comment." : /no such comment/.test(m) ? "That comment isn't up anymore." : /wait|slow/.test(m) ? "Wait a moment before the next one." : "Couldn't post that. Try again.");
    }finally{ go.disabled = t.disabled = false; }
  };
  wrap.append(list, to, f);
  c.append(wrap);
}
// A flame on a comment: like a post's, smaller.
function commentFlame(x){
  const f = btn("tf-cm-flame", ""), num = el("span", "");
  f.innerHTML = icon("flame"); f.append(num);
  const paint = () => { const k = n(x.likes); num.textContent = k ? String(k) : ""; f.setAttribute("aria-pressed", String(!!x.liked)); f.setAttribute("aria-label", "Flame this comment" + (k ? ", " + pluralize(k, "flame", "flames") : "")); };
  let busy = false;
  f.onclick = async () => {
    if (busy) return; busy = true;
    const was = !!x.liked; x.liked = !was; x.likes = n(x.likes) + (was ? -1 : 1); paint();
    if (!was) haptics.light();
    try{
      await ctx.backend.ensureSession();
      const r = await ctx.backend.rpc("like_comment", { cid: x.id, liked: !was, ...placeArgs() }, true);
      if (r){ x.likes = n(r.likes); x.liked = !!r.liked; paint(); }
    }catch{ x.liked = was; x.likes = n(x.likes) + (was ? 1 : -1); paint(); toast("Couldn't do that. Try again."); }
    busy = false;
  };
  paint(); return f;
}

// Edit your post's words, for 5 minutes after it went up.
function editPost(p, c){
  if (!canEdit(p)){ toast("Posts can be edited for 5 minutes."); return; }
  ctx.openSheet({ title: "Edit post", build(body, close){
    const t = el("textarea", "cp-text tf-edit-text"); t.maxLength = 200; t.rows = 3; t.value = p.body; t.setAttribute("aria-label", "Your post");
    const err = el("p", "err"); err.hidden = true; err.setAttribute("role", "alert");
    const save = btn("btn btn-primary", "Save", async () => {
      const text = t.value.trim(); err.hidden = true;
      if (text.length < 4){ err.hidden = false; err.textContent = "Posts are 4 to 200 characters."; return; }
      if (text === p.body){ close(); return; }
      save.disabled = true;
      try{
        await ctx.backend.ensureSession();
        const r = await ctx.backend.rpc("edit_post", { pid: pid(p), body: text }, true);
        p.body = (r && r.body) || text; p.edited = true; if (r && r.status) p.status = r.status;
        const h = c.querySelector(".tf-title"); if (h) h.textContent = p.body;
        const kick = c.querySelector(".tf-kick");
        if (kick && !kick.querySelector(".tf-edited")) kick.insertBefore(el("span", "tf-edited", "edited"), kick.querySelector(".tf-tag, .tf-dots"));
        close(); toast("Saved.");
      }catch(e){
        save.disabled = false; const m = (e && e.message) || ""; err.hidden = false;
        err.textContent = /5 minutes/.test(m) ? "Posts can be edited for 5 minutes. This one's past that." : /blocked words/.test(m) ? "Keep it friendly: no slurs, contact details, links or threats." : "Couldn't save that. Try again.";
      }
    });
    body.append(t, err, save);
    setTimeout(() => t.focus(), 0);
  } });
}

// Share and Report live under the three dots, not on the card.
function moreBtn(p, c){
  const b = btn("tf-dots", ""); b.innerHTML = icon("more"); b.setAttribute("aria-label", p.mine ? "More: edit, share" : "More: share, report");
  b.onclick = () => ctx.menu("Post", [
    canEdit(p) && { label: "Edit", sub: "For 5 minutes after posting", icon: "edit", run: () => editPost(p, c) },
    p.scope === "world" && (!p.status || p.status === "approved") && { label: "Share", sub: "Send it to someone", icon: "share", run: () => import("./share.js").then(m => m.sharePost(ctx, p)) },
    !p.mine && { label: "Report", sub: "Hide it and tell a moderator", icon: "flag", run: async () => {
      try{ await ctx.backend.ensureSession(); await ctx.backend.rpc("report_item", { what: "post", iid: pid(p), ...placeArgs() }, true); c.remove(); data.posts = data.posts.filter(x => x !== p); toast("Reported. It's hidden for you."); }
      catch{ toast("Couldn't report it. Try again."); }
    } }
  ].filter(Boolean));
  return b;
}

// ---------- A debate: pick a side right here ----------
function debateCard(d){
  const c = el("article", "tf-card tf-debate"), k = d.counts || {};
  const kick = el("div", "tf-kick"); kick.innerHTML = icon("debates");
  kick.append(el("b", "", d.kind === "fixit" ? "Fix it" : "Debate"));
  if (d.rank && d.rank <= 10) kick.append(el("span", "tf-tag", "#" + d.rank + " today"));
  else if (d.heat) kick.append(el("span", "tf-tag", "Heating up"));
  const title = link("/debates/" + d.id, "tf-title-link"); title.append(el("h3", "tf-title", d.title));
  c.append(kick, title);
  const args = () => { const a = link("/debates/" + d.id + "#args", "tf-act tf-cm-btn"); a.innerHTML = icon("comment");
    a.append(el("span", "", d.kind === "fixit" ? (n(k.solutions) ? pluralize(n(k.solutions), "fix", "fixes") : "Propose a fix") : n(k.args) ? pluralize(n(k.args), "argument", "arguments") : "Make the first argument"));
    const r = el("div", "tf-acts"); r.append(a); return r; };
  if (d.kind === "fixit"){ c.append(el("p", "tf-sub", "People are proposing fixes. Back the best one."), args()); return c; }
  d.counts = { ...k };
  const sides = el("div", "tf-sides"), result = el("div", "tf-split-wrap");
  sides.setAttribute("role", "group"); sides.setAttribute("aria-label", "Pick a side: " + d.title);
  const paint = () => {
    sides.querySelectorAll(".tf-side").forEach((b, i) => b.setAttribute("aria-pressed", String(d.my_side === i)));
    const a = n(d.counts.a), b = n(d.counts.b);
    result.replaceChildren(d.my_side != null ? splitBar(a, b, d.side_a, d.side_b, d.my_side) : el("p", "tf-sub", a + b ? pluralize(a + b, "vote", "votes") + ". Pick to see the split." : "Be the first to pick."));
  };
  async function pick(i){
    if (d.my_side === i) return;
    const before = { side: d.my_side, a: n(d.counts.a), b: n(d.counts.b) };
    if (d.my_side != null) d.counts[d.my_side ? "b" : "a"] = Math.max(0, n(d.counts[d.my_side ? "b" : "a"]) - 1);
    d.counts[i ? "b" : "a"] = n(d.counts[i ? "b" : "a"]) + 1; d.my_side = i;
    haptics.light(); paint();
    try{
      await ctx.backend.ensureSession();
      const r = await ctx.backend.rpc("pick_side", { did: d.id, side: i }, true);
      d.counts = { ...d.counts, ...r }; d.my_side = r.my_side; paint();
      metric("feed_pick", { kind: d.kind });
    }catch(x){ d.my_side = before.side; d.counts.a = before.a; d.counts.b = before.b; paint(); toast(debateSay(x)); }
  }
  sides.append(btn("tf-side a", d.side_a, () => pick(0)), btn("tf-side b", d.side_b, () => pick(1)));
  paint();
  c.append(sides, result, args());
  return c;
}
function debateSay(e){
  const m = String((e && e.message) || "");
  if (/age needed/.test(m)) return "Add your birth month on Me first. Debates are for 13 and up.";
  if (/13 and older/.test(m)) return "Debates are for 13 and up.";
  if (/^slow:/.test(m)) return "Lots of new accounts on this one right now. Try again in a minute.";
  if (/argued/.test(m)) return "You argued your side, so it's set.";
  return "Couldn't save that. Try again.";
}

// ---------- Friends' asks waiting on you (Friends tab) ----------
let F = null;
async function friendsAsks(){
  try{
    const [{ friendsData, KINDS, choiceLabels }, { createOutbox }] = await Promise.all([import("./friends-data.js"), import("./outbox.js")]);
    F = friendsData(ctx.backend, createOutbox); F.KINDS = KINDS; F.labels = choiceLabels;
    const f = await F.feed();
    return ((f && f.waiting) || []).filter(a => a && a.open !== false && !a.my_answer && KINDS[a.kind]).slice(0, 10);
  }catch{ return []; }
}
const nameOf = p => !p ? "A friend" : p.name || (p.username ? "@" + p.username : "A friend");
function askCard(a){
  const c = el("article", "tf-card tf-ask"), K = F.KINDS[a.kind];
  const kick = el("div", "tf-kick");
  kick.append(el("b", "", a.anonymous ? "A friend" : nameOf(a.author)), el("span", "", ago(a.t)), el("span", "tf-tag", K.label));
  c.append(kick, el("h3", "tf-title", a.body));
  if (a.context) c.append(el("p", "tf-sub", a.context));
  if ((a.options || []).some(o => o && (o.img || o.thumb))){ c.append(link("/friends/" + encodeURIComponent(a.token), "btn btn-ghost tf-wide", "See the photos and pick")); return c; }
  const done = text => { const p = el("p", "tf-sub tf-done"); p.innerHTML = icon("check"); p.append(text + " "); p.append(link("/friends", "", "See what they picked")); return p; };
  const send = async (holder, choice, words) => {
    haptics.light(); holder.querySelectorAll("button,input").forEach(x => { x.disabled = true; });
    let went = false;
    try{ went = await F.answer(a.token, choice, words); }catch{}
    metric("friend_answer", { kind: a.kind, from: "feed" });
    data.asks = data.asks.filter(x => x !== a);
    holder.replaceWith(done(went ? "Sent." : "Saved. It goes when you're back online."));
  };
  if (a.kind === "advice"){
    const f = el("form", "tf-cm-form"), t = el("input", "tf-cm-in"); t.maxLength = 140; t.placeholder = "Your advice, in a line"; t.setAttribute("aria-label", "Your advice for " + nameOf(a.author));
    const go = btn("btn btn-primary tf-cm-go", "Send"); go.type = "submit";
    f.onsubmit = e => { e.preventDefault(); const v = t.value.trim(); if (!v){ t.focus(); return; } send(f, null, v); };
    f.append(t, go); c.append(f); return c;
  }
  const labels = F.labels(a), opts = el("div", "tf-sides" + (labels.length > 2 ? " tf-3" : ""));
  opts.setAttribute("role", "group"); opts.setAttribute("aria-label", "Answer " + nameOf(a.author));
  labels.forEach((label, i) => opts.append(btn("tf-side " + (i ? "b" : "a"), label, () => send(opts, i, null))));
  c.append(opts);
  return c;
}
