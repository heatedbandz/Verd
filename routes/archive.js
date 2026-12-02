// Past verdicts: every daily question before today, newest first, searchable, with topic chips. The list itself is on
// the phone already (the page's questions plus what the database sent), so it shows and filters at once; each day's
// final count arrives in pages from get_archive as you scroll. /archive?d=<day> opens one day.
// A second tab has people's own questions to the world (posts): never friends' posts, which stay with friends.
import { el, store, toast, icon, pluralize } from "../util.js";
import { S, qFor, dayKey, dayOf, mine, topicName, myPlace } from "../state.js";
import { shares, sum, num } from "../core.js";

const PAGE = 30, EARLY = 25;
const ANS = ["a", "b", "c", "d"];
let root = null, ctx = null, res = new Map(), cursor = null, loading = false, done = false, query = "", topic = "", tab = "days", io = null;

export default {
  mount(r, c){ root = r; ctx = c; show(); },
  update(r, c){ root = r; ctx = c; show(); },
  unmount(){ if (io) io.disconnect(); root = null; }
};

function show(){
  const p = new URLSearchParams(location.search), d = p.get("d");
  if (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && d < S.todayKey && dayOf(d) >= 0) return dayPage(d);
  tab = p.get("tab") === "posts" ? "posts" : "days";
  list();
}

// ---------- The list ----------
function days(){
  const out = [];
  for (let n = S.today - 1; n >= 0; n--){ const q = qFor(n); out.push({ n, day: dayKey(n), ...q }); }
  return out;
}
function list(){
  document.title = "Past verdicts · Verd";
  const page = el("div", "page"), head = el("header", "page-head");
  head.append(el("h1", "", "Past verdicts")); page.append(head);
  const tabs = el("div", "tabs"); tabs.setAttribute("role", "tablist");
  for (const [k, label] of [["days", "Daily questions"], ["posts", "People's questions"]]){
    const t = el("button", "tab", label); t.type = "button"; t.setAttribute("role", "tab"); t.setAttribute("aria-selected", String(tab === k));
    t.onclick = () => { history.replaceState(history.state, "", "/archive" + (k === "posts" ? "?tab=posts" : "")); tab = k; list(); };
    tabs.append(t);
  }
  page.append(tabs);
  const body = el("div"); page.append(body);
  root.replaceChildren(page);
  if (tab === "posts") return import("../posts.js").then(m => m.drawPosts(body, ctx, new URLSearchParams(location.search).get("p")));
  const all = days();
  // Search
  const s = el("div", "search"), input = el("input", "input"); input.type = "search"; input.placeholder = "Search " + pluralize(all.length, "question", "questions"); input.value = query;
  input.setAttribute("aria-label", "Search past questions"); s.innerHTML = icon("search"); s.append(input); body.append(s);
  // Topic chips: a topic with 3 or more days gets its own chip; the rest are under More.
  const counts = {}; for (const x of all) counts[x.topic] = (counts[x.topic] || 0) + 1;
  const big = Object.keys(counts).filter(k => counts[k] >= 3).sort((a, b) => counts[b] - counts[a]), small = Object.keys(counts).filter(k => counts[k] < 3);
  const chips = el("div", "tabs"); chips.setAttribute("aria-label", "Topics");
  const chip = (k, label) => { const c = el("button", "tab", label); c.type = "button"; c.setAttribute("aria-pressed", String(topic === k)); c.onclick = () => { topic = topic === k ? "" : k; draw(); for (const x of chips.children) x.setAttribute("aria-pressed", String(x === c && topic === k)); }; return c; };
  chips.append(chip("", "All"));
  for (const k of big) chips.append(chip(k, topicName(k)));
  if (small.length) chips.append(chip("more", "More"));
  if (big.length) body.append(chips);
  const ul = el("ol", "arc"), end = el("p", "end"), sentinel = el("div");
  body.append(ul, sentinel, end);
  let shown = 0, match = [];
  const words = () => query.toLowerCase().split(/\s+/).filter(Boolean);
  function filter(){
    const w = words();
    match = all.filter(x => (!topic || (topic === "more" ? small.includes(x.topic) : x.topic === topic)) && w.every(t => (x.text + " " + x.answers.join(" ")).toLowerCase().includes(t)));
  }
  function more(){
    const next = match.slice(shown, shown + PAGE); shown += next.length;
    for (const x of next) ul.append(row(x));
    end.textContent = !match.length ? (query ? "Nothing matches “" + query + "”." : "No past questions yet.") : shown >= match.length ? (match.length > 3 ? "That's every one." : "") : "";
    fetchMore(match[Math.min(match.length - 1, shown + 10)]);
  }
  function draw(){ ul.replaceChildren(); shown = 0; filter(); more(); }
  let t = 0;
  input.oninput = () => { clearTimeout(t); t = setTimeout(() => { query = input.value.trim(); draw(); }, 120); };
  if (io) io.disconnect();
  io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting) && shown < match.length) more(); }, { rootMargin: "70% 0px" });
  io.observe(sentinel);
  draw();
}
function row(x){
  const li = el("li"), a = el("a", "arc-item"); a.href = "/archive?d=" + x.day; a.dataset.route = ""; a.dataset.day = x.day;
  a.append(el("p", "arc-d", "No. " + (x.n + 1) + " · " + fmt(x.day) + " · " + topicName(x.topic)), el("p", "arc-q", x.text));
  fill(a, x); li.append(a); return li;
}
const fmt = d => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
// The final count under a row: a split bar and the winner, or how many answered when it's too few to split.
function fill(a, x){
  for (const e of a.querySelectorAll(".split, .arc-v, .arc-me")) e.remove();
  const r = res.get(x.day) || store.get("res:" + x.day, null), w = r && r.world, my = mine(x.day);
  if (w && w.counts && sum(w.counts) >= 3){
    const c = w.counts, n = sum(c), p = shares(c), top = c.indexOf(Math.max(...c));
    const bar = el("div", "split"); bar.setAttribute("aria-hidden", "true");
    c.forEach((k, i) => { const s = el("i", "split-seg seg-" + ANS[i]); s.style.flexGrow = Math.max(k, 0.0001); bar.append(s); });
    a.append(bar, el("p", "arc-v", (n >= EARLY ? p[top] + "% picked " : num(c[top]) + " of " + num(n) + " picked ") + x.answers[top] + " · " + pluralize(n, "vote", "votes")));
  } else if (w) a.append(el("p", "arc-v", w.n ? pluralize(w.n, "vote", "votes") + ". Too few for a split." : "Nobody answered."));
  if (my) a.append(el("p", "arc-me", "You picked " + (x.answers[my.choice] || "an answer") + "."));
}
// Pages of final counts, newest first, until the day `want` has one.
async function fetchMore(want){
  const b = ctx.backend; if (b.mode !== "live" || loading || done || !want || res.has(want.day)) return;
  loading = true;
  try{
    const got = await b.archive(cursor, PAGE);
    if (!got || !got.length) done = true;
    for (const x of got || []){ res.set(x.day, x); store.set("res:" + x.day, { mode: "live", day: x.day, world: x.world }); cursor = x.day;
      const a = root && root.querySelector('.arc-item[data-day="' + x.day + '"]'); if (a) fill(a, { ...qFor(dayOf(x.day)), day: x.day }); }
  }catch{ toast("Couldn't load the counts. Check your connection."); }
  loading = false;
  if (want && !res.has(want.day) && !done) fetchMore(want);
}

// ---------- One day ----------
async function dayPage(d){
  const n = dayOf(d), q = qFor(n), page = el("div", "page"), head = el("header", "page-head");
  const back = el("a", "icon-btn"); back.href = "/archive"; back.dataset.route = ""; back.setAttribute("aria-label", "All past verdicts"); back.innerHTML = icon("left");
  head.append(back, el("h1", "", "No. " + (n + 1))); page.append(head);
  document.title = "No. " + (n + 1) + " · Verd";
  const card = el("article", "arc-item arc-open"); card.append(el("p", "arc-d", fmt(d) + " · " + topicName(q.topic)), el("p", "arc-q", q.text));
  const bars = el("div", "bars"); card.append(bars);
  page.append(card);
  const acts = el("div", "row-actions"), comments = el("button", "btn btn-ghost"), share = el("button", "btn btn-ghost");
  comments.type = share.type = "button"; comments.innerHTML = icon("ask") + "<span>Comments</span>"; share.innerHTML = icon("link") + "<span>Copy link</span>";
  comments.onclick = () => ctx.openComments(d);
  share.onclick = () => import("../share.js").then(m => m.copyOrShow(location.origin + "/archive?d=" + d, "Link copied."));
  acts.append(comments, share); page.append(acts);
  root.replaceChildren(page);
  let r = res.get(d) || store.get("res:" + d, null);
  const paint = () => {
    bars.replaceChildren();
    const w = r && r.world, my = mine(d);
    if (!w){ bars.append(el("p", "note", ctx.backend.mode === "live" ? "Loading the final count…" : "This copy of Verd isn't connected to its database, so there's no count to show.")); return; }
    if (!w.counts){ bars.append(el("p", "arc-v", w.n ? pluralize(w.n, "vote", "votes") + ". Too few for a split." : "Nobody answered this one.")); return; }
    const c = w.counts, total = sum(c), p = shares(c), most = Math.max(...c);
    q.answers.forEach((a, i) => {
      const bar = el("div", "bar ans-" + ANS[i]), fillEl = el("i"); fillEl.style.transform = "scaleX(" + (c[i] / Math.max(1, most)) + ")";
      bar.append(fillEl, el("span", "", a + (my && my.choice === i ? " · your pick" : "")), el("b", "", total >= EARLY ? p[i] + "%" : num(c[i])));
      bars.append(bar);
    });
    bars.append(el("p", "arc-v", pluralize(total, "vote", "votes") + (total < EARLY ? " · early read" : "")));
  };
  paint();
  if (ctx.backend.mode === "live") try{ r = await ctx.backend.results(d, q.answers.length, myPlace()); res.set(d, r); paint(); }catch{ if (!r){ bars.replaceChildren(el("p", "note", "Couldn't load the count. Check your connection.")); } }
}
