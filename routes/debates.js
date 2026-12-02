// Debates: the public arena (Thread 2). Downloaded only when the Debates route first opens and only while
// FEATURE_DEBATES is on (router.js, flags.js). One module serves every Debates address:
//   /debates                 the feed, with filter chips (Hot · New · Top Today · Rising · Fix-it · Versus)
//   /debates?new=debate|fix  the composer        /debates/top     the Top 10 boards
//   /debates/<id>            a debate            /debates/hall    the Hall of Fame
//   /debates/<id>/verdict    its verdict         /debates/rules   Community Rules
//   /debates/review          the moderators' queue
// The links people share are /d/<id> and /d/<id>/verdict: api/d.js answers those with preview tags and a public
// verdict page, then sends a person on to /debates/<id>.
// Data comes only from ctx.backend.rpc (the database functions in supabase/migrations/*_debates.sql). Votes,
// arguments and upvotes show at once (optimistic) and are put back if the database says no. Live numbers repaint at
// most once every 1.5 seconds. Nothing from Friends is read or shown here.
import { CSS } from "../debates/style.js";
import { RULES } from "../debates/rules.js";
import { shareCard } from "../debates/share.js";
import { LIMITS, HELP, screen, tierFor, TIERS, crowdLine, closesIn, sortArgs, canEdit, batcher, RANK } from "../debates-core.js";

const FILTERS = [["hot", "Hot"], ["new", "New"], ["top", "Top Today"], ["rising", "Rising"], ["fixit", "Fix-it"], ["versus", "Versus"], ["closed", "Verdicts"]];
const KIND = { debate: "Debate", fixit: "Fix-it", versus: "Versus" };
const TOPICS = [["takes", "Hot takes"], ["school", "School"], ["food", "Food"], ["style", "Style"], ["sports", "Sports"], ["music", "Music"],
  ["money", "Money"], ["tech", "Tech"], ["future", "Future"], ["life", "Life"], ["rather", "Would you rather"], ["dating", "Dating"]];
const ICON = {
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  mind: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5"/></svg>',
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>',
  talk: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 17h-7l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 5 5z"/></svg>',
  crown: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l4 4 5-7 5 7 4-4-2 11H5z"/></svg>'
};

// ---------- Small helpers ----------
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const btn = (cls, text, onclick, icon) => { const b = el("button", "db-btn " + (cls || "")); b.type = "button"; if (icon) b.innerHTML = ICON[icon]; if (text) b.append(document.createTextNode(text)); if (onclick) b.onclick = onclick; return b; };
const link = (href, cls, text) => { const a = el("a", cls, text); a.href = href; a.dataset.route = ""; return a; };
const n = x => Number(x || 0);
const pct = (a, b) => a + b ? Math.round(a * 100 / (a + b)) : 0;
const by = (handle, verd) => verd ? "From Verd" : handle ? "@" + handle : "Someone";
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("reduce-motion");

function sparkline(points){
  const ranks = (points || []).map(p => p.r).filter(r => r != null);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 64 24"); svg.setAttribute("class", "db-spark"); svg.setAttribute("aria-hidden", "true");
  if (ranks.length < 2) return svg;
  const max = Math.max(...ranks), min = Math.min(...ranks), span = Math.max(1, max - min);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  path.setAttribute("points", ranks.map((r, i) => `${(i * 64 / (ranks.length - 1)).toFixed(1)},${(2 + (r - min) * 20 / span).toFixed(1)}`).join(" "));
  svg.append(path); return svg;
}
function rankBadge(d, ready){
  if (!ready || !d.rank || d.status !== "open") return null;
  const s = el("span", "db-rank"); s.append("#" + d.rank + " today");
  if (d.rank_prev && d.rank_prev !== d.rank){
    const up = d.rank_prev > d.rank, m = el("span", up ? "db-up" : "db-down", (up ? "▲" : "▼") + Math.abs(d.rank_prev - d.rank));
    m.setAttribute("aria-label", (up ? "up " : "down ") + Math.abs(d.rank_prev - d.rank)); s.append(m);
  }
  return s;
}
function splitBar(a, b, d){
  const box = el("div"), bar = el("div", "db-split"), pa = pct(a, b);
  const ba = el("b", "a"), bb = el("b", "b"); ba.style.flexGrow = String(a + b ? pa : 50); bb.style.flexGrow = String(a + b ? 100 - pa : 50);
  bar.append(ba, bb); bar.setAttribute("role", "img"); bar.setAttribute("aria-label", a + b ? `${pa}% ${d.side_a}, ${100 - pa}% ${d.side_b}` : "No votes yet");
  const lab = el("div", "db-splitlab");
  lab.append(el("span", "a", (a + b ? pa + "% " : "") + d.side_a), el("span", "b", (a + b ? (100 - pa) + "% " : "") + d.side_b));
  box.append(lab, bar); return box;
}
const plural = (k, one, many) => k + " " + (k === 1 ? one : many);
function friendly(e){
  const m = String((e && e.message) || "");
  // The database doesn't have Debates yet (its setup hasn't been run): say so plainly, not "check your connection".
  if (e && (e.status === 404 || e.code === "PGRST202" || /could not find the function/i.test(m))) return "Debates are being set up. Check back soon.";
  if (/^blocked:(\w+)/.test(m)) return HELP[m.split(":")[1]] || HELP.blocked_terms;
  if (/^slow:(\d+)/.test(m)) return `This debate is getting a rush of new accounts, so posting is slowed. Try again in ${m.split(":")[1]} seconds.`;
  if (/sign in/.test(m)) return "Save your progress with Google sign-in on Me to write in Debates.";
  if (/age needed/.test(m)) return "Add your birth month on Me first. Debates are for 13 and up.";
  if (/13 and older/.test(m)) return "Writing in Debates is for 13 and up.";
  if (/blocked for you/.test(m)) return "Posting is paused for your account.";
  if (/posting is closed|debates are closed/.test(m)) return "Debates are paused right now.";
  if (/slow down/.test(m)) return "You've written a lot this hour. Take a breather and come back soon.";
  if (/limit of new debates/.test(m)) return "That's your limit of new debates for today. Try again tomorrow.";
  if (/one argument per debate/.test(m)) return "One argument each. Edit yours instead.";
  if (/5 minutes/.test(m)) return "Arguments can be edited for 5 minutes after posting.";
  if (/argued the other side/.test(m)) return "You argued the other side, so your side is set.";
  if (/closed/.test(m)) return "This one is closed. See its verdict.";
  if (/pick a side/.test(m)) return "Pick a side first.";
  if (m && m.length < 90 && !/rpc|fetch|network|\d{3}/i.test(m)) return m.charAt(0).toUpperCase() + m.slice(1) + ".";
  return "Couldn't reach Verd. Check your connection and try again.";
}

// ---------- One mounted Debates screen ----------
function makeScreen(root, ctx){
  const S = { root, ctx, timers: [], alive: true, feed: null, filter: "hot", debate: null, argTab: "top", sideTab: 0, me: null, q: "" };
  const rpc = (name, args = {}, auth = false) => ctx.backend.rpc(name, args, auth);
  const go = path => ctx.navigate(path);
  let toastT;
  const toast = msg => {
    if (ctx.toast) return ctx.toast(msg);
    let t = document.querySelector(".db-toast"); if (!t){ t = el("div", "db-toast"); t.setAttribute("role", "status"); document.body.append(t); }
    t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600);
  };
  const box = el("div", "db"); root.replaceChildren(box);
  const clear = () => { S.timers.forEach(clearInterval); S.timers = []; };
  const every = (ms, fn) => { const t = setInterval(() => { if (document.visibilityState === "visible" && S.alive) fn(); }, ms); S.timers.push(t); };

  async function session(){ if (ctx.backend.ensureSession) await ctx.backend.ensureSession(); }

  // ---------- Header ----------
  function header(active){
    const h = el("header", "db-head"); h.append(el("h1", "", "Debates"));
    const f = el("form", "db-search"); f.setAttribute("role", "search");
    const lab = el("label", "db-sr", "Search debates, topics and people"); lab.htmlFor = "dbq";
    const i = el("input"); i.id = "dbq"; i.type = "search"; i.placeholder = "Search debates, topics, @names"; i.value = S.q; i.autocomplete = "off"; i.enterKeyHint = "search";
    f.innerHTML = ICON.search; f.append(lab, i);
    f.onsubmit = e => { e.preventDefault(); S.q = i.value.trim(); if (S.q.length >= 2) go("/debates/search?q=" + encodeURIComponent(S.q)); };
    const tabs = el("nav", "db-tabs"); tabs.setAttribute("aria-label", "Debates");
    // Hall of Fame and the Community Rules live under Settings > More (and at the end of the feed), not up here.
    const tabsFor = [["/debates", "Arena", "feed"], ["/debates/top", "Top 10", "top"]];
    if (active === "hall") tabsFor.push(["/debates/hall", "Hall of Fame", "hall"]);
    if (active === "rules") tabsFor.push(["/debates/rules", "Rules", "rules"]);
    for (const [href, name, key] of tabsFor){
      const a = link(href, "db-tab", name); if (key === active) a.setAttribute("aria-current", "page"); tabs.append(a);
    }
    if (S.me && S.me.is_mod){ const a = link("/debates/review", "db-tab", "Review"); if (active === "review") a.setAttribute("aria-current", "page"); tabs.append(a); }
    h.append(f, tabs); return h;
  }

  // ---------- Feed ----------
  function card(d, ready){
    const li = el("li"), a = link("/debates/" + d.id, "db-item"), c = el("article", "db-card");
    const kick = el("div", "db-kick"); kick.append(el("span", "db-kind " + d.kind, KIND[d.kind]));
    const rb = rankBadge(d, ready); if (rb) kick.append(rb);
    if (d.heat && d.status === "open"){ const h = el("span", "db-heat"); h.append(el("i"), "Heating up"); kick.append(h); }
    if (d.crowned_on) kick.append(el("span", "db-crown", "Debate of the Day"));
    if (d.status === "review") kick.append(el("span", "", "Waiting for a moderator"));
    c.append(kick, el("h2", "db-title", d.title));
    const k = d.counts || {}, a0 = n(k.a), b0 = n(k.b);
    if (d.kind !== "fixit" && d.my_side != null) c.append(splitBar(a0, b0, d));
    const meta = el("div", "db-meta");
    meta.append(el("span", "", d.kind === "fixit" ? (n(k.solutions) ? n(k.solutions) + (n(k.solutions) === 1 ? " fix proposed" : " fixes proposed") : "No fixes yet. Propose one.")
      : d.my_side != null ? crowdLine(a0 + b0) : a0 + b0 ? crowdLine(a0 + b0) + " · pick a side to see the split" : crowdLine(0)));
    if (n(k.args)){ const ar = el("span", "db-argn"); ar.innerHTML = ICON.talk; ar.append(n(k.args) + (n(k.args) === 1 ? " argument" : " arguments")); meta.append(ar); }
    if (n(k.minds)) meta.append(el("span", "", n(k.minds) + (n(k.minds) === 1 ? " mind changed" : " minds changed")));
    meta.append(el("span", "", d.status === "closed" ? "Verdict in" : closesIn(d.closes_at)));
    meta.append(el("span", "", by(d.by, d.verd)));
    c.append(meta); a.append(c); li.append(a); return li;
  }
  async function renderFeed(){
    clear(); box.replaceChildren(header("feed"));
    const chips = el("div", "db-chips"); chips.setAttribute("role", "group"); chips.setAttribute("aria-label", "Show");
    for (const [k, label] of FILTERS){
      const b = el("button", "db-chip", label); b.type = "button"; b.setAttribute("aria-pressed", String(S.filter === k));
      b.onclick = () => { S.filter = k; history.replaceState(history.state, "", "/debates" + (k === "hot" ? "" : "?f=" + k)); renderFeed(); };
      chips.append(b);
    }
    const grid = el("div", "db-grid"), main = el("div"), aside = el("aside", "db-aside");
    const list = el("ul", "db-list"); list.setAttribute("aria-busy", "true");
    for (let i = 0; i < 3; i++){ const s = el("li"); s.append(el("div", "db-skel")); list.append(s); }
    main.append(chips, list); grid.append(main, aside); box.append(grid);
    debaterCard(aside); miniBoard(aside);
    const load = async () => {
      try{
        const r = await rpc("debates_feed", { f: S.filter, lim: 40 });
        if (!S.alive) return;
        S.feed = r; list.removeAttribute("aria-busy");
        if (r && r.off){ list.replaceChildren(empty("Debates are paused right now.", "Today's question is still open.", link("/", "db-btn primary", "Go to today's question"))); return; }
        const items = (r && r.items) || [];
        if (!items.length){
          list.replaceChildren(empty(S.filter === "rising" ? "Nothing is climbing right now." : S.filter === "top" ? "Ranks start once debates get votes." : "Nothing here yet.",
            "Start one, or see what's open.", btn("primary", "Start a debate", () => go("/debates?new=debate")), btn("", "See all open debates", () => { S.filter = "hot"; renderFeed(); })));
          return;
        }
        list.replaceChildren(...items.map(d => card(d, r.board_ready)));
        for (const d of items) if (d.mine && d.rank && d.rank <= 10 && r.board_ready && !top10Seen.has(d.id)){ top10Seen.add(d.id); metric("top10_entered", { kind: d.kind }); }
        // The feed ends: a finished list, with what to do next.
        const end = el("li"), e = el("div", "db-card db-empty");
        e.append(el("h3", "", "That's every " + (S.filter === "closed" ? "verdict" : "open debate") + " for now."),
          el("p", "", r.board_ready ? "Check the Top 10, or start the next one." : `Ranks begin once 10 debates are going. ${n(r.ranked)} so far.`),
          link("/debates/top", "db-btn", "See the Top 10"));
        const foot = el("p", "db-foot"); foot.append(link("/debates/hall", "", "Hall of Fame"), " · ", link("/debates/rules", "", "Community rules"));
        e.append(foot);
        end.append(e); list.append(end);
      }catch(err){ list.removeAttribute("aria-busy"); list.replaceChildren(empty("Couldn't load debates.", friendly(err), btn("primary", "Try again", load))); }
    };
    await load();
    every(30000, load);
  }
  function empty(title, sub, ...actions){ const li = el("li"), c = el("div", "db-card db-empty"); c.append(el("h3", "", title)); if (sub) c.append(el("p", "", sub)); const r = el("div", "db-row"); r.append(...actions); c.append(r); li.append(c); return li; }

  async function debaterCard(into){
    try{
      const me = await rpc("my_debater", {}, true).catch(() => null);
      S.me = me ? { ...S.me, ...me } : S.me;
      if (!me || !S.alive) return;
      const t = tierFor(me.minds, me.respect), c = el("section", "db-card db-me"); c.setAttribute("aria-label", "Your debater rank");
      const row = el("div", "db-tier"), medal = el("div", "db-medal", t.name[0]);
      const seen = (() => { try{ return localStorage.getItem("db_tier"); }catch{ return null; } })();
      if (seen && seen !== t.name && !calm()) medal.classList.add("db-tierup");
      try{ localStorage.setItem("db_tier", t.name); }catch{}
      const txt = el("div"); txt.append(el("h3", "", t.name + (me.handle ? " · @" + me.handle : "")), el("p", "db-note", t.title));
      row.append(medal, txt); c.append(row);
      if (t.next){
        const bar = el("div", "db-bar"), fill = el("b"); const prev = TIERS[t.index].at, next = TIERS[t.index + 1].at;
        fill.style.transform = `scaleX(${Math.max(0.02, (t.points - prev) / (next - prev))})`; bar.append(fill);
        c.append(bar, el("p", "db-note", `${t.toNext} more to ${t.next}. A changed mind is worth 3, an upvote to the other side 1.`));
      } else c.append(el("p", "db-note", "Top tier. People listen when you talk."));
      const ch = me.challenge, chal = el("p", "db-note");
      chal.textContent = `This week: ${ch.name}, ${ch.done} of ${ch.goal}.` + (me.week && me.week.place ? ` You're #${me.week.place} on the week's board.` : "");
      c.append(chal);
      if (me.week && me.week.minds > 0) c.append(btn("small", "Share my week", () => shareCard("minds", { minds: me.week.minds }, location.origin + "/debates", `I changed ${plural(me.week.minds, "mind", "minds")} this week on Verd.`).then(r => r === "saved" && toast("Picture saved, link copied.")), "share"));
      into.prepend(c);
    }catch{}
  }
  async function miniBoard(into){
    try{
      const b = await rpc("debates_board", { board: "debates" });
      if (!S.alive || !b) return;
      const c = el("section", "db-card"); c.append(el("h2", "", b.ready ? "Top 10 today" : "Today's debates"));
      if (!b.ready) c.append(el("p", "db-note", `Ranks start once 10 debates are getting votes. ${b.qualifying} so far.`));
      c.append(boardList(b.items.slice(0, 5).map(d => ({ rank: b.ready ? d.rank : null, title: d.title, href: "/debates/" + d.id, spark: b.ready && d.spark, move: b.ready ? d : null }))));
      c.append(link("/debates/top", "db-link", "All boards"));
      into.append(c);
    }catch{}
  }
  function boardList(rows){
    const ol = el("ol", "db-board");
    for (const r of rows){
      const li = el("li"); if (r.me) li.className = "me";
      li.append(el("span", "n", r.rank ? "#" + r.rank : "·"));
      const mid = el("div"); mid.append(r.href ? link(r.href, "", r.title) : el("span", "", r.title)); if (r.sub) mid.append(el("div", "db-note", r.sub));
      li.append(mid);
      const right = el("div", "db-row");
      if (r.move){ const rb = rankBadge({ ...r.move, status: "open" }, true); if (rb && r.move.rank_prev && r.move.rank_prev !== r.move.rank) right.append(rb.lastChild); }
      if (r.spark) right.append(sparkline(r.spark));
      li.append(right); ol.append(li);
    }
    if (!rows.length){ const li = el("li"); li.append(el("span", "n", "·"), el("span", "db-note", "Nothing yet today. Be the first.")); ol.append(li); }
    return ol;
  }

  // ---------- Composer ----------
  function renderCompose(kind){
    clear(); box.replaceChildren(header(""));
    const back = btn("ghost db-back", "Back", () => history.length > 1 ? history.back() : go("/debates"), "back"); box.append(back);
    const c = el("section", "db-card"), f = el("form", "db-compose"); f.noValidate = true;
    let k = kind === "fix" ? "fixit" : "debate";
    c.append(el("h2", "", "Start something"));
    const kinds = el("div", "db-kinds"); kinds.setAttribute("role", "group"); kinds.setAttribute("aria-label", "Kind");
    const kb = [["debate", "Debate", "For or against a claim"], ["versus", "Versus", "A or B, fast"], ["fixit", "Fix-it", "A problem to solve"]].map(([v, name, sub]) => {
      const b = el("button"); b.type = "button"; b.append(name, el("small", "", sub)); b.onclick = () => { k = v; paint(); }; return [v, b]; });
    kinds.append(...kb.map(x => x[1]));
    const tl = el("label", "", "Title"); tl.htmlFor = "dbt";
    const t = el("textarea"); t.id = "dbt"; t.maxLength = LIMITS.topic[1]; t.rows = 2;
    const tc = el("div", "db-count");
    const sides = el("div", "db-sides");
    const sa = el("input"), sb = el("input"); sa.maxLength = sb.maxLength = LIMITS.side[1];
    sa.setAttribute("aria-label", "First side"); sb.setAttribute("aria-label", "Second side");
    sides.append(sa, sb);
    const top = el("select"); top.setAttribute("aria-label", "Topic");
    for (const [v, label] of TOPICS){ const o = el("option", "", label); o.value = v; top.append(o); }
    const err = el("p", "db-err"); err.setAttribute("role", "alert");
    const rules = el("p", "db-note"); rules.append("Keep it to ideas, not people you know. ", link("/debates/rules", "", "Community Rules"));
    const send = btn("primary", "Post it"); send.type = "submit";
    f.append(kinds, tl, t, tc, sides, top, rules, err, send); c.append(f); box.append(c);
    function paint(){
      for (const [v, b] of kb) b.setAttribute("aria-pressed", String(v === k));
      sides.hidden = k === "fixit";
      t.placeholder = k === "fixit" ? "Students can't afford their textbooks" : k === "versus" ? "Pizza or tacos: which is the better Friday dinner?" : "Should school start at 9 instead of 8?";
      sa.placeholder = k === "versus" ? "Pizza" : "For"; sb.placeholder = k === "versus" ? "Tacos" : "Against";
      tc.textContent = `${t.value.trim().length} / ${LIMITS.topic[1]}`; tc.classList.toggle("over", t.value.trim().length > LIMITS.topic[1]);
    }
    t.oninput = paint; paint(); setTimeout(() => t.focus({ preventScroll: true }), 50);
    f.onsubmit = async e => {
      e.preventDefault(); err.textContent = "";
      const title = t.value.trim(), a = sa.value.trim() || (k === "debate" ? "For" : ""), b = sb.value.trim() || (k === "debate" ? "Against" : "");
      const s = screen([title, a, b].join(" "), "topic");
      if (title.length < LIMITS.topic[0]){ err.textContent = "Give it a title of at least 8 characters."; return; }
      if (s.decision === "block"){ err.textContent = s.help; return; }
      if (k === "versus" && (!a || !b || a.toLowerCase() === b.toLowerCase())){ err.textContent = "Give two different sides."; return; }
      send.disabled = true;
      try{
        await session();
        const r = await rpc("start_debate", { kind: k, title, side_a: k === "fixit" ? null : a, side_b: k === "fixit" ? null : b, topic: top.value }, true);
        if (r.status === "rejected"){ err.textContent = HELP[r.why] || HELP.blocked_terms; send.disabled = false; return; }
        if (r.status === "review") toast("Thanks. A moderator will look at it before it opens.");
        go("/debates/" + r.id);
      }catch(x){ err.textContent = friendly(x); send.disabled = false; }
    };
  }

  // ---------- One debate ----------
  async function renderDebate(id, verdictView){
    // A debate opens straight to itself: a back link, then the question. The arena's search and tabs stay on the feed.
    clear(); box.replaceChildren();
    const back = btn("ghost db-back", "Debates", () => go("/debates"), "back");
    const page = el("div"); page.append(el("div", "db-skel")); box.append(back, page);
    let d;
    try{ d = await rpc("get_debate", { did: Number(id) }); }
    catch(x){ page.replaceChildren(empty("Couldn't open this debate.", friendly(x), btn("primary", "Try again", () => renderDebate(id, verdictView)))); return; }
    if (!S.alive) return;
    if (!d){ page.replaceChildren(empty("This debate isn't here.", "It may have been removed, or the link is wrong.", link("/debates", "db-btn primary", "See open debates"))); return; }
    S.debate = d;
    if (verdictView || d.status === "closed") return paintVerdict(page, d);
    paintDebate(page, d);
    // Live pulse: new numbers every 8 seconds while open and on screen; repainted at most once every 1.5 seconds.
    const paintCounts = batcher(next => { if (S.alive && S.debate && S.debate.id === next.id) liveCounts(page, next); });
    every(8000, async () => { try{ const nd = await rpc("get_debate", { did: Number(id) }); if (nd){ S.debate = { ...S.debate, counts: nd.counts, heat: nd.heat, rank: nd.rank, rank_prev: nd.rank_prev, status: nd.status }; paintCounts(S.debate); if (nd.status === "closed") renderDebate(id, true); } }catch{} });
  }
  function liveCounts(page, d){
    const s = page.querySelector("[data-live=split]"); if (s && d.my_side != null) s.replaceChildren(splitBar(n(d.counts.a), n(d.counts.b), d));
    const m = page.querySelector("[data-live=meta]"); if (m) m.replaceChildren(...metaBits(d));
    const k = page.querySelector("[data-live=kick]"); if (k) k.replaceChildren(...kickBits(d));
  }
  function kickBits(d){
    const out = [el("span", "db-kind " + d.kind, KIND[d.kind])];
    const rb = rankBadge(d, S.feed ? S.feed.board_ready : !!d.rank); if (rb){ out.push(rb); if (d.spark && d.spark.length > 1) out.push(sparkline(d.spark)); }
    if (d.heat){ const h = el("span", "db-heat"); h.append(el("i"), "Heating up"); out.push(h); }
    if (d.status === "review") out.push(el("span", "", "Waiting for a moderator. Only you can see it."));
    return out;
  }
  function metaBits(d){
    const k = d.counts || {}, out = [];
    if (d.kind === "fixit") out.push(el("span", "", n(k.solutions) + (n(k.solutions) === 1 ? " fix" : " fixes")));
    else out.push(el("span", "", crowdLine(n(k.a) + n(k.b))));
    if (n(k.minds)) out.push(el("span", "", n(k.minds) + (n(k.minds) === 1 ? " mind changed" : " minds changed")));
    out.push(el("span", "", closesIn(d.closes_at)), el("span", "", d.verd ? "From Verd" : "Started by " + by(d.by)));
    return out;
  }
  function paintDebate(page, d){
    const c = el("article", "db-card");
    const kick = el("div", "db-kick"); kick.dataset.live = "kick"; kick.append(...kickBits(d));
    const meta = el("div", "db-meta"); meta.dataset.live = "meta"; meta.append(...metaBits(d));
    c.append(kick, el("h1", "db-title", d.title), meta);
    const acts = el("div", "db-row"); acts.style.marginTop = "var(--space-3)";
    acts.append(btn("small", "Share", () => shareDebate(d), "share"));
    if (d.mine && d.rank && d.rank <= 10 && S.feed && S.feed.board_ready && !top10Seen.has(d.id)){ top10Seen.add(d.id); metric("top10_entered", { kind: d.kind }); }
    if (d.rank && S.feed && S.feed.board_ready && d.mine) acts.append(btn("small", `I'm #${d.rank} today`, () => shareCard("rank", { rank: d.rank, title: d.title }, location.origin + "/d/" + d.id, `My debate is #${d.rank} today on Verd.`)));
    acts.append(moreBtn("debate", d.id, null));
    c.append(acts); page.replaceChildren(c);
    if (d.kind === "fixit") return paintFixit(page, d);
    // Sides
    const sides = el("div", "db-sides"); sides.setAttribute("role", "group"); sides.setAttribute("aria-label", "Pick a side");
    const mk = (i, label) => { const b = el("button", "db-side " + (i ? "b" : "a")); b.type = "button"; b.append(label); b.setAttribute("aria-pressed", String(d.my_side === i)); b.onclick = () => pick(i); return b; };
    sides.append(mk(0, d.side_a), mk(1, d.side_b));
    const split = el("div"); split.dataset.live = "split";
    if (d.my_side != null) split.append(splitBar(n(d.counts.a), n(d.counts.b), d));
    else split.append(el("p", "db-note", "Pick a side to see how people split."));
    page.append(sides, split);
    async function pick(i){
      if (d.my_side === i) return;
      if (d.arguments.some(a => a.mine)){ toast("You argued your side, so it's set."); return; }
      const before = { side: d.my_side, a: n(d.counts.a), b: n(d.counts.b) };
      // Optimistic: the side and the split change at once.
      if (d.my_side != null) d.counts[d.my_side ? "b" : "a"] = Math.max(0, n(d.counts[d.my_side ? "b" : "a"]) - 1);
      d.counts[i ? "b" : "a"] = n(d.counts[i ? "b" : "a"]) + 1; d.my_side = i;
      paintDebate(page, d);
      try{ await session(); const r = await rpc("pick_side", { did: d.id, side: i }, true); d.counts = { ...d.counts, ...r }; d.my_side = r.my_side; paintDebate(page, d); }
      catch(x){ d.my_side = before.side; d.counts.a = before.a; d.counts.b = before.b; paintDebate(page, d); toast(friendly(x)); }
    }
    paintArguments(page, d);
  }
  function paintArguments(page, d){
    const old = page.querySelector(".db-args"); if (old) old.remove();
    const wrap = el("section", "db-args"); wrap.id = "args"; wrap.setAttribute("aria-label", "Arguments");
    wrap.append(el("h2", "", "Arguments"));
    const tabs = el("div", "db-argtabs"); tabs.setAttribute("role", "group"); tabs.setAttribute("aria-label", "Sort arguments");
    for (const [k, label] of [["top", "Top"], ["both", "Best of both sides"]]){
      const b = el("button", "db-chip", label); b.type = "button"; b.setAttribute("aria-pressed", String(S.argTab === k)); b.onclick = () => { S.argTab = k; paintArguments(page, d); }; tabs.append(b);
    }
    wrap.append(tabs);
    const mine = d.arguments.find(a => a.mine);
    if (d.my_side != null && !mine) wrap.append(composer(d, page));
    else if (d.my_side == null) wrap.append(el("p", "db-note", "Pick a side above to add your argument."));
    const sw = el("div", "db-sideswitch"); sw.setAttribute("role", "group"); sw.setAttribute("aria-label", "Side");
    const cols = el("div", "db-cols");
    for (const side of [0, 1]){
      const b = el("button", "db-chip", side ? d.side_b : d.side_a); b.type = "button"; b.setAttribute("aria-pressed", String(S.sideTab === side));
      b.onclick = () => { S.sideTab = side; paintArguments(page, d); }; sw.append(b);
      // "db-away", not hidden: app.css makes [hidden] win everywhere, and wide pages show both sides side by side.
      const col = el("div", "db-col " + (side ? "b" : "a") + (S.sideTab !== side ? " db-away" : ""));
      const list = sortArgs(d.arguments.filter(a => a.side === side), S.argTab);
      col.append(el("h3", "", (side ? d.side_b : d.side_a) + " · " + list.length));
      const ul = el("ul", "db-list"); ul.append(...list.map(a => { const li = el("li"); li.append(argCard(a, d, page)); return li; }));
      if (!list.length){ const li = el("li"); li.append(el("p", "db-note", d.my_side === side ? "No arguments here yet. Yours could be the first." : "No arguments here yet.")); ul.append(li); }
      col.append(ul); cols.append(col);
    }
    wrap.append(sw, cols); page.append(wrap);
  }
  function argCard(a, d, page){
    const c = el("article", "db-card db-arg " + (a.side ? "b" : "a"));
    c.append(el("p", "", a.body));
    const who = el("div", "db-by", (a.by ? "@" + a.by : "Someone") + (a.edited ? " · edited" : "") + (n(a.minds_changed) ? ` · changed ${a.minds_changed} ${n(a.minds_changed) === 1 ? "mind" : "minds"}` : ""));
    c.append(who);
    if (a.status === "review") c.append(el("p", "db-pending", "Waiting for a moderator. Only you can see it."));
    const acts = el("div", "db-acts");
    const up = el("button", "db-vote"); up.type = "button"; up.innerHTML = ICON.up; up.append(String(n(a.votes)));
    up.setAttribute("aria-pressed", String(!!a.upvoted)); up.setAttribute("aria-label", `Upvote, ${n(a.votes)} so far`);
    up.disabled = a.mine || a.status !== "live";
    up.onclick = async () => {
      const on = !a.upvoted; a.upvoted = on; a.votes = n(a.votes) + (on ? 1 : -1);
      if (d.my_side != null && d.my_side !== a.side) a.votes_other = n(a.votes_other) + (on ? 1 : -1);
      up.setAttribute("aria-pressed", String(on)); up.lastChild.textContent = String(a.votes);
      try{ await session(); const r = await rpc("upvote_argument", { aid: a.id, on_: on }, true); a.votes = r.votes; a.votes_other = r.votes_other; up.lastChild.textContent = String(r.votes);
        if (on && d.my_side != null && d.my_side !== a.side) toast("Respect. Upvoting the other side counts toward your rank."); }
      catch(x){ a.upvoted = !on; a.votes = n(a.votes) + (on ? -1 : 1); up.setAttribute("aria-pressed", String(!on)); up.lastChild.textContent = String(a.votes); toast(friendly(x)); }
    };
    acts.append(up);
    const iArgued = d.arguments.some(x => x.mine);
    const changedHere = d.my_change && d.my_change.argument_id === a.id;
    if (!a.mine && a.status === "live" && !iArgued && (changedHere || (d.my_side != null && d.my_side !== a.side && !d.my_change))){
      const m = el("button", "db-vote mind"); m.type = "button"; m.innerHTML = ICON.mind;
      m.append(changedHere ? "Changed my mind · Undo" : "Changed my mind"); m.setAttribute("aria-pressed", String(!!changedHere));
      m.onclick = async () => {
        const undo = !!changedHere, prev = { side: d.my_side, change: d.my_change, minds: n(a.minds_changed), counts: { ...d.counts } };
        if (undo){ d.my_side = d.my_change.from_side; d.my_change = null; a.minds_changed = Math.max(0, n(a.minds_changed) - 1); d.counts.minds = Math.max(0, n(d.counts.minds) - 1); }
        else { d.my_change = { argument_id: a.id, from_side: d.my_side }; d.my_side = a.side; a.minds_changed = n(a.minds_changed) + 1; d.counts.minds = n(d.counts.minds) + 1; }
        if (!undo){ d.counts[prev.side ? "b" : "a"] = Math.max(0, n(d.counts[prev.side ? "b" : "a"]) - 1); d.counts[a.side ? "b" : "a"] = n(d.counts[a.side ? "b" : "a"]) + 1; }
        else { d.counts[a.side ? "b" : "a"] = Math.max(0, n(d.counts[a.side ? "b" : "a"]) - 1); d.counts[d.my_side ? "b" : "a"] = n(d.counts[d.my_side ? "b" : "a"]) + 1; }
        paintDebate(page, d);
        try{
          await session();
          const r = undo ? await rpc("undo_mind", { did: d.id }, true) : await rpc("change_mind", { aid: a.id }, true);
          d.counts = { ...d.counts, ...r }; d.my_side = r.my_side; paintDebate(page, d);
          if (!undo){ toast("Noted. That argument just changed a mind."); metric("mind_changed"); }
        }catch(x){ d.my_side = prev.side; d.my_change = prev.change; a.minds_changed = prev.minds; d.counts = prev.counts; paintDebate(page, d); toast(friendly(x)); }
      };
      acts.append(m);
    }
    if (a.mine && canEdit(a.created_at)){ acts.append(btn("small ghost", "Edit", () => editArg(a, d, page))); }
    if (!a.mine) acts.append(moreBtn("argument", a.id, a.by));
    c.append(acts); return c;
  }
  // What someone is typing survives a repaint (their side being confirmed, a vote landing): kept per debate, with
  // the cursor, until it's sent. Without this the server's reply could wipe a half-written argument.
  function keepDraft(t, key){
    const saved = drafts.get(key);
    if (saved){
      t.value = saved.v;
      if (saved.focus) queueMicrotask(() => { if (t.isConnected){ t.focus({ preventScroll: true }); try{ t.setSelectionRange(saved.s, saved.e); }catch{} } });
    }
    const save = () => drafts.set(key, { v: t.value, s: t.selectionStart, e: t.selectionEnd, focus: document.activeElement === t });
    for (const ev of ["input", "select", "keyup", "focus"]) t.addEventListener(ev, save);
    // A real blur (not the box being replaced) means they moved on.
    t.addEventListener("blur", () => setTimeout(() => { const x = drafts.get(key); if (x && t.isConnected) x.focus = false; }));
  }
  function composer(d, page, existing){
    const f = el("form", "db-card db-compose"); f.noValidate = true;
    const side = d.my_side ? d.side_b : d.side_a;
    const l = el("label", "", existing ? "Edit your argument" : `Your argument for ${side}`); l.htmlFor = "dba";
    const t = el("textarea"); t.id = "dba"; t.maxLength = LIMITS.argument[1] + 40; t.rows = 3; t.value = existing ? existing.body : "";
    t.placeholder = "Make your best case in 280 characters.";
    const cnt = el("div", "db-count"); const err = el("p", "db-err"); err.setAttribute("role", "alert");
    const note = el("p", "db-note"); note.append("One argument each, editable for 5 minutes. ", link("/debates/rules", "", "Community Rules"));
    const send = btn("primary", existing ? "Save" : "Post argument"); send.type = "submit";
    const paint = () => { const k = t.value.trim().length; cnt.textContent = `${k} / ${LIMITS.argument[1]}`; cnt.classList.toggle("over", k > LIMITS.argument[1]); send.disabled = k < LIMITS.argument[0] || k > LIMITS.argument[1]; };
    if (!existing) keepDraft(t, "a" + d.id);
    t.oninput = paint; paint();
    f.append(l, t, cnt, note, err, send);
    f.onsubmit = async e => {
      e.preventDefault(); err.textContent = "";
      const body = t.value.trim(), s = screen(body, "argument");
      if (s.decision === "block"){ err.textContent = s.help; return; }
      send.disabled = true; if (!existing) drafts.delete("a" + d.id);   // a failure puts the words back below
      // Optimistic: it's in the list at once.
      const temp = existing || { id: "new", side: d.my_side, body, votes: 0, votes_other: 0, minds_changed: 0, by: S.me && S.me.handle, mine: true, status: "live", created_at: Date.now() };
      if (existing) existing.body = body; else d.arguments.push(temp);
      paintArguments(page, d);
      try{
        await session();
        const r = existing ? await rpc("edit_argument", { aid: existing.id, body }, true) : await rpc("post_argument", { did: d.id, body }, true);
        temp.id = r.id; temp.status = r.status; temp.edited = !!existing;
        if (!existing) metric("debate_argument_posted", { kind: "argument" });
        if (r.status === "review") toast("Posted. A moderator will look before others see it.");
        paintArguments(page, d);
      }catch(x){
        if (!existing) d.arguments = d.arguments.filter(a => a !== temp);
        paintArguments(page, d);
        const again = page.querySelector("#dba"); if (again){ again.value = body; again.dispatchEvent(new Event("input")); }
        const er = page.querySelector(".db-args .db-err"); if (er) er.textContent = friendly(x); else toast(friendly(x));
      }
    };
    return f;
  }
  function editArg(a, d, page){
    const wrap = page.querySelector(".db-args"); const f = composer(d, page, a);
    wrap.insertBefore(f, wrap.children[1]); f.querySelector("textarea").focus();
  }

  // ---------- Fix-it ----------
  function paintFixit(page, d){
    const old = page.querySelector(".db-fix"); if (old) old.remove();
    const wrap = el("section", "db-fix"); wrap.setAttribute("aria-label", "Solutions");
    wrap.append(el("h2", "", "Proposed fixes"), el("p", "db-note", "Vote for the fixes you'd back. The most-backed one gets the Best fix crown when this closes."));
    const f = el("form", "db-card db-compose"); f.noValidate = true;
    const l = el("label", "", "Propose a fix"); l.htmlFor = "dbs";
    const t = el("textarea"); t.id = "dbs"; t.rows = 2; t.placeholder = "Your fix in 140 characters."; t.maxLength = LIMITS.solution[1] + 20;
    const cnt = el("div", "db-count"), err = el("p", "db-err"); err.setAttribute("role", "alert");
    const send = btn("primary", "Propose"); send.type = "submit";
    const paint = () => { const k = t.value.trim().length; cnt.textContent = `${k} / ${LIMITS.solution[1]}`; cnt.classList.toggle("over", k > LIMITS.solution[1]); send.disabled = k < LIMITS.solution[0] || k > LIMITS.solution[1]; };
    keepDraft(t, "s" + d.id);
    t.oninput = paint; paint();
    const note = el("p", "db-note"); note.append(link("/debates/rules", "", "Community Rules"));
    f.append(l, t, cnt, note, err, send);
    f.onsubmit = async e => {
      e.preventDefault(); err.textContent = "";
      const body = t.value.trim(), s = screen(body, "solution");
      if (s.decision === "block"){ err.textContent = s.help; return; }
      send.disabled = true;
      drafts.delete("s" + d.id);   // a failure puts the words back below
      const temp = { id: "new", body, votes: 0, by: S.me && S.me.handle, mine: true, status: "live", merged: 0 };
      d.solutions.push(temp); paintFixit(page, d);
      try{ await session(); const r = await rpc("post_solution", { did: d.id, body }, true); temp.id = r.id; temp.status = r.status; metric("debate_argument_posted", { kind: "fix" }); paintFixit(page, d); if (r.status === "review") toast("Proposed. A moderator will look before others see it."); }
      catch(x){ d.solutions = d.solutions.filter(s => s !== temp); paintFixit(page, d); const er = page.querySelector(".db-fix .db-err"); if (er) er.textContent = friendly(x); const tt = page.querySelector("#dbs"); if (tt){ tt.value = body; tt.dispatchEvent(new Event("input")); } }
    };
    wrap.append(f);
    const ul = el("ul", "db-list");
    const sols = [...d.solutions].sort((x, y) => n(y.votes) - n(x.votes));
    for (const s of sols){
      const li = el("li"), c = el("article", "db-card db-sol");
      const v = el("button", "db-vote"); v.type = "button"; v.innerHTML = ICON.up; v.append(String(n(s.votes)));
      v.setAttribute("aria-pressed", String(!!s.voted)); v.setAttribute("aria-label", `Back this fix, ${n(s.votes)} so far`); v.disabled = s.mine || s.status !== "live";
      v.onclick = async () => {
        const on = !s.voted; s.voted = on; s.votes = n(s.votes) + (on ? 1 : -1); v.setAttribute("aria-pressed", String(on)); v.lastChild.textContent = String(s.votes);
        try{ await session(); const r = await rpc("vote_solution", { sid: s.id, on_: on }, true); s.votes = r.votes; v.lastChild.textContent = String(r.votes); }
        catch(x){ s.voted = !on; s.votes = n(s.votes) + (on ? -1 : 1); v.setAttribute("aria-pressed", String(!on)); v.lastChild.textContent = String(s.votes); toast(friendly(x)); }
      };
      const body = el("div"); body.append(el("p", "", s.body), el("div", "db-by", (s.by ? "@" + s.by : "Someone") + (s.merged ? ` · ${s.merged} similar ${s.merged === 1 ? "fix" : "fixes"} merged in` : "")));
      if (s.status === "review") body.append(el("p", "db-pending", "Waiting for a moderator. Only you can see it."));
      const acts = el("div", "db-acts");
      if (d.can_merge && sols.length > 1 && s.status === "live"){
        const sel = el("select"); sel.setAttribute("aria-label", "Merge this fix into another");
        sel.append(Object.assign(el("option", "", "Merge into…"), { value: "" }));
        for (const o of sols) if (o !== s && o.status === "live") sel.append(Object.assign(el("option", "", o.body.slice(0, 48)), { value: String(o.id) }));
        sel.className = "db-btn small"; sel.onchange = async () => {
          if (!sel.value) return;
          try{ await rpc("merge_solution", { from_id: s.id, into_id: Number(sel.value) }, true); toast("Merged. Its backers moved over."); const nd = await rpc("get_debate", { did: d.id }); S.debate = nd; paintDebate(page, nd); }
          catch(x){ toast(friendly(x)); sel.value = ""; }
        };
        acts.append(sel);
      }
      if (!s.mine) acts.append(moreBtn("solution", s.id, s.by));
      body.append(acts); c.append(v, body); li.append(c); ul.append(li);
    }
    if (!sols.length){ const li = el("li"); li.append(el("p", "db-note", "No fixes yet. What would you try?")); ul.append(li); }
    wrap.append(ul); page.append(wrap);
  }

  // ---------- Verdict ----------
  function paintVerdict(page, d){
    const v = d.verdict || {};
    const c = el("article", "db-card db-verdict");
    const kick = el("div", "db-kick"); kick.append(el("span", "db-kind " + d.kind, KIND[d.kind]), el("span", "", "Verdict"));
    if (d.crowned_on) kick.append(el("span", "db-crown", "Debate of the Day"));
    c.append(kick, el("h1", "db-title", d.title));
    if (d.kind === "fixit"){
      if (v.best){
        const b = el("div", "db-card"); b.append(el("span", "db-crown", "Best fix"), el("p", "db-big", v.best.body), el("p", "db-by", (v.best.by ? "@" + v.best.by : "Someone") + ` · backed by ${v.best.votes}`));
        const det = el("details"); det.append(el("summary", "", "Implementation notes"));
        det.append(el("p", "", v.best.notes || "No notes yet."));
        const sol = (d.solutions || []).find(s => s.best);
        if (sol && sol.mine || d.mine){ const f = el("form", "db-compose"); const t = el("textarea"); t.value = v.best.notes || ""; t.maxLength = 500; t.setAttribute("aria-label", "Implementation notes"); const s = btn("small primary", "Save notes"); s.type = "submit"; f.append(t, s);
          f.onsubmit = async e => { e.preventDefault(); try{ await rpc("set_fix_notes", { sid: v.best.id, notes: t.value }, true); toast("Notes saved."); }catch(x){ toast(friendly(x)); } }; det.append(f); }
        b.append(det); c.append(b);
      } else c.append(el("p", "", "No fix got backing before this closed. The problem's still open: post it again any time."));
    } else {
      const total = n(v.total);
      c.append(el("p", "db-big", total ? (v.winner === "tie" ? "Dead even." : `${v.winner === "0" ? d.side_a : d.side_b} wins, ${Math.max(n(v.pa), n(v.pb))}%`) : "Nobody voted on this one."));
      if (total) c.append(splitBar(n(v.a), n(v.b), d));
      const stats = el("div", "db-stats");
      for (const [num, lab] of [[total, total === 1 ? "vote" : "votes"], [n(v.minds), n(v.minds) === 1 ? "mind changed" : "minds changed"], [v.rank ? "#" + v.rank : "–", "rank at close"]]){
        const s = el("div", "db-stat"); s.append(el("b", "", String(num)), el("span", "", lab)); stats.append(s);
      }
      c.append(stats);
      if (total && total < 10) c.append(el("p", "db-note", "A small crowd decided this one. Every vote was a real person."));
      if (v.mvp){ const m = el("div", "db-mvp"); m.append(el("div", "db-medal", "MVP"), el("p", "", `${v.mvp.by ? "@" + v.mvp.by : "Someone"} changed ${v.mvp.minds} ${v.mvp.minds === 1 ? "mind" : "minds"} with ${plural(n(v.mvp.votes), "upvote", "upvotes")}`)); c.append(m); }
      if (v.top && v.top.length){
        c.append(el("h2", "", "Top arguments"));
        const ul = el("ul", "db-list");
        for (const a of v.top){ const li = el("li"), ac = el("article", "db-card db-arg " + (a.side ? "b" : "a")); ac.append(el("p", "", a.body), el("div", "db-by", `${a.side ? d.side_b : d.side_a} · ${a.by ? "@" + a.by : "Someone"} · ${plural(n(a.votes), "upvote", "upvotes")}${a.minds_changed ? ` · ${plural(n(a.minds_changed), "mind", "minds")} changed` : ""}`)); li.append(ac); ul.append(li); }
        c.append(ul);
      }
    }
    const acts = el("div", "db-row");
    acts.append(btn("primary", "Share the verdict", () => shareCard("verdict", { title: d.title, side_a: d.side_a, side_b: d.side_b, pa: n(v.pa), pb: n(v.pb), minds: n(v.minds), top: v.top, rank: v.rank },
      location.origin + "/d/" + d.id + "/verdict", `The verdict on “${d.title}”`).then(r => { if (r === "saved") toast("Picture saved, link copied."); rpc("share_debate", { did: d.id }, true).catch(() => {}); }), "share"),
      link("/debates", "db-btn", "See open debates"));
    c.append(acts); page.replaceChildren(c);
  }
  function shareDebate(d){
    const url = location.origin + "/d/" + d.id;
    (async () => {
      try{ if (navigator.share){ await navigator.share({ title: d.title, text: `Pick a side: ${d.title}`, url }); rpc("share_debate", { did: d.id }, true).catch(() => {}); return; } }catch(e){ if (e && e.name === "AbortError") return; }
      try{ await navigator.clipboard.writeText(url); toast("Link copied."); rpc("share_debate", { did: d.id }, true).catch(() => {}); }catch{ toast(url); }
    })();
  }

  // ---------- Report, mute ----------
  function moreBtn(kind, id, handle){
    const b = el("button", "db-vote db-more"); b.type = "button"; b.innerHTML = ICON.more; b.setAttribute("aria-label", "More");
    b.onclick = () => sheet([
      ["Report", async () => { try{ await session(); await rpc("report_debate_item", { kind, iid: id, reason: null }, true); hideLocally(kind, id); toast("Reported. It's hidden for you, and a moderator will look."); }catch(x){ toast(friendly(x)); } }],
      ...(handle ? [["Mute @" + handle, async () => { try{ await session(); await rpc("mute_handle", { h: handle, on_: true }, true); toast(`Muted. You won't see @${handle} in Debates.`); if (S.debate) renderDebate(S.debate.id); }catch(x){ toast(friendly(x)); } }]] : [])
    ], b);
    return b;
  }
  function hideLocally(kind, id){
    const d = S.debate;
    if (kind === "debate"){ go("/debates"); return; }
    if (!d) return;
    if (kind === "argument") d.arguments = d.arguments.filter(a => a.id !== id);
    if (kind === "solution") d.solutions = d.solutions.filter(s => s.id !== id);
    const page = box.lastChild; paintDebate(page, d);
  }
  function sheet(items, from){
    const s = el("div", "db-sheet"), inner = el("div"); inner.setAttribute("role", "dialog"); inner.setAttribute("aria-modal", "true"); inner.setAttribute("aria-label", "Options");
    const close = () => { s.remove(); document.removeEventListener("keydown", esc); if (from) from.focus(); };
    const esc = e => { if (e.key === "Escape") close(); };
    for (const [label, fn] of items) inner.append(btn("", label, () => { close(); fn(); }));
    inner.append(btn("ghost", "Cancel", close));
    s.onclick = e => { if (e.target === s) close(); };
    s.append(inner); document.body.append(s); document.addEventListener("keydown", esc); inner.querySelector("button").focus();
  }

  // ---------- Boards ----------
  async function renderTop(){
    clear(); box.replaceChildren(header("top"));
    const grid = el("div", "db-boards"); box.append(grid);
    const names = [["debates", "Top 10 Debates Today"], ["questions", "Top 10 Questions Today"], ["debaters", "Top Debaters This Week"], ["oracles", "Top Oracles This Week"]];
    // One placeholder, then every board at once: nothing on the page jumps as the boards arrive one by one.
    grid.append(el("div", "db-skel"));
    const got = await Promise.all(names.map(([k]) => rpc("debates_board", { board: k }).catch(x => ({ failed: x }))));
    if (!S.alive) return;
    const cards = names.map(([k, title], i) => [k, title, el("section", "db-card"), got[i]]);
    grid.replaceChildren(...cards.map(x => x[2]));
    cards.forEach(([k, title, c, b]) => {
      if (b.failed){ c.replaceChildren(el("h2", "", title), el("p", "db-note", friendly(b.failed))); return; }
      const ready = b.ready;
      const h = el("h2", "", ready ? title : k === "debates" ? "Today's debates" : k === "questions" ? "Questions in the queue" : title);
      const parts = [h];
      if (!ready){
        const why = { debates: `Ranks start once 10 debates are getting votes. ${b.qualifying} so far.`,
          questions: b.source === false ? "The question queue isn't open yet." : `Ranks start once 10 questions in the queue have upvotes. ${b.qualifying} so far.`,
          debaters: `This board fills as people change minds and upvote the other side. ${b.qualifying} on it so far.`,
          oracles: b.source === false ? "Predictions open soon. Then the sharpest guessers show here (5 predictions minimum)." : `Needs 5 predictions each. ${b.qualifying} people so far.` }[k];
        parts.push(el("p", "db-note", why));
      }
      let rows = [];
      if (k === "debates") rows = b.items.map(d => ({ rank: ready ? d.rank : null, title: d.title, href: "/debates/" + d.id, spark: ready && d.spark, move: ready ? d : null }));
      if (k === "questions") rows = b.items.map(q => ({ rank: ready ? q.rank : null, title: q.text, sub: (q.by ? "Asked by @" + q.by : "") + (q.votes ? ` · ${plural(n(q.votes), "upvote", "upvotes")}` : ""), href: "/queue" }));
      if (k === "debaters") rows = b.items.map(p => ({ rank: ready ? p.rank : null, title: "@" + p.by, sub: `${plural(n(p.minds), "mind", "minds")} changed · ${n(p.respect)} respect`, me: p.me }));
      if (k === "oracles") rows = b.items.map(p => ({ rank: ready ? p.rank : null, title: "@" + p.by, sub: `${p.accuracy}% accurate over ${plural(p.made, "prediction", "predictions")}`, me: p.me }));
      parts.push(boardList(rows));
      if (k === "debaters" && b.items.some(p => p.me && p.rank)){ const me = b.items.find(p => p.me); parts.push(btn("small", `Share: I'm #${me.rank} this week`, () => shareCard("rank", { rank: me.rank, title: "Top Debaters this week" }, location.origin + "/debates/top", `I'm #${me.rank} on Verd's Top Debaters this week.`), "share")); }
      c.replaceChildren(...parts);
    });
  }
  async function renderHall(){
    clear(); box.replaceChildren(header("hall"));
    const page = el("div", "db-hall"); page.append(el("div", "db-skel")); box.append(page);
    let h; try{ h = await rpc("hall_of_fame"); }catch(x){ page.replaceChildren(empty("Couldn't load the Hall of Fame.", friendly(x), btn("primary", "Try again", renderHall))); return; }
    const sec = (title, rows, none) => { const c = el("section", "db-card"); c.append(el("h2", "", title)); c.append(rows.length ? boardList(rows) : el("p", "db-note", none)); return c; };
    page.replaceChildren(
      sec("Debates of the Day", h.debates.map(d => ({ title: d.title, sub: d.day + (d.by ? " · Started by @" + d.by : " · From Verd"), href: "/debates/" + d.id + "/verdict" })), "The first Debate of the Day is crowned at midnight Pacific. It could be yours."),
      sec("Questions of the Day by players", h.questions.map(q => ({ title: q.text, sub: q.day + " · Asked by @" + q.by })), "When a player's question becomes the daily question, it's honored here."),
      sec("Top debaters by week", h.debaters.map(p => ({ rank: p.rank, title: "@" + p.by, sub: p.week + ` · ${plural(n(p.detail.minds), "mind", "minds")} changed` })), "Each week's top three debaters land here."));
  }
  function renderRules(){
    clear(); box.replaceChildren(header("rules"));
    const c = el("section", "db-card db-prose"); c.append(el("h2", "", "Community Rules"), el("p", "", RULES.intro));
    const ol = el("ol"); for (const r of RULES.rules) ol.append(el("li", "", r)); c.append(ol);
    c.append(el("h3", "", "What happens when something breaks them"), el("p", "", RULES.enforcement), el("h3", "", "Think we got it wrong?"), el("p", "", RULES.appeal));
    c.append(link("/debates", "db-btn primary", "Back to the arena")); box.append(c);
  }
  async function renderSearch(q){
    S.q = q; clear(); box.replaceChildren(header("feed"));
    const page = el("div", "db-grid"), main = el("div"); page.append(main); box.append(page);
    if (q.length < 2){ main.append(empty("Search the arena", "Type at least two letters.")); return; }
    main.append(el("div", "db-skel"));
    let r; try{ r = await rpc("debates_search", { q }); }catch(x){ main.replaceChildren(empty("Search didn't work.", friendly(x), btn("primary", "Try again", () => renderSearch(q)))); return; }
    const parts = [el("h2", "", `Results for “${q}”`)];
    if (r.topics.length){ const t = el("div", "db-chips"); for (const x of r.topics){ const b = el("span", "db-chip", (TOPICS.find(y => y[0] === x.topic) || [0, x.topic])[1] + ` · ${x.open} open`); t.append(b); } parts.push(t); }
    if (r.debates.length){ const ul = el("ul", "db-list"); ul.append(...r.debates.map(d => card(d, false))); parts.push(ul); }
    if (r.people.length){ const c = el("section", "db-card"); c.append(el("h3", "", "People")); for (const p of r.people) c.append(el("p", "", "@" + p.by)); parts.push(c); }
    if (!r.topics.length && !r.debates.length && !r.people.length) parts.push(empty("Nothing matched.", "Try another word, or start a debate about it.", btn("primary", "Start a debate", () => go("/debates?new=debate"))));
    const me = S.me || await rpc("my_debater", {}, true).catch(() => null);
    if (me && me.handle){
      const c = el("section", "db-card db-row"), l = el("label", "db-row"), cb = el("input"); cb.type = "checkbox"; cb.checked = !!me.searchable; cb.style.width = cb.style.height = "var(--space-6)";
      l.append(cb, `Let people find @${me.handle} in Debates search`); c.append(l);
      cb.onchange = async () => { try{ await rpc("set_searchable", { on_: cb.checked }, true); me.searchable = cb.checked; toast(cb.checked ? "People can find you in search." : "You're hidden from search."); }catch(x){ cb.checked = !cb.checked; toast(friendly(x)); } };
      parts.push(c);
    }
    main.replaceChildren(...parts);
  }
  async function renderReview(){
    clear(); box.replaceChildren(header("review"));
    const page = el("div"); box.append(page);
    let q; try{ q = await rpc("debate_mod_queue", {}, true); }catch(x){ page.append(empty("Only moderators can see this.", friendly(x))); return; }
    const items = [...q.debates, ...q.arguments, ...q.solutions];
    page.append(el("p", "db-note", `${items.length} waiting · ${q.held_votes} votes held for the anti-gaming check`));
    const ul = el("ul", "db-list");
    for (const it of items){
      const li = el("li"), c = el("article", "db-card"); c.append(el("div", "db-kick", `${it.kind} · ${it.why}${it.reports ? ` · ${it.reports} reports` : ""}`), el("p", "", it.text), el("div", "db-by", it.by ? "@" + it.by : "Someone"));
      const r = el("div", "db-row");
      for (const [dec, label] of [["keep", "Keep"], ["remove", "Remove"]]) r.append(btn(dec === "keep" ? "small" : "small ghost", label, async () => { try{ await rpc("debate_mod_decide", { kind: it.kind, iid: it.id, decision: dec }, true); li.remove(); }catch(x){ toast(friendly(x)); } }));
      c.append(r); li.append(c); ul.append(li);
    }
    if (!items.length) ul.append(empty("All clear.", "Nothing waiting."));
    page.append(ul);
  }

  // ---------- Which screen ----------
  function route(params, search){
    const q = new URLSearchParams(search || location.search);
    S.debate = null;
    const [first, second] = params || [];
    if (q.get("new")) return renderCompose(q.get("new"));
    if (first === "top") return renderTop();
    if (first === "hall") return renderHall();
    if (first === "rules") return renderRules();
    if (first === "review") return renderReview();
    if (first === "search") return renderSearch(q.get("q") || "");
    if (first && /^\d+$/.test(first)) return renderDebate(first, second === "verdict");
    S.filter = FILTERS.some(f => f[0] === q.get("f")) ? q.get("f") : "hot";
    return renderFeed();
  }
  return { route, destroy(){ S.alive = false; clear(); } };
}

// Counts for Verd's own measurement (Thread 3's metrics.js listens for this): a name and a few short props, never
// ids or words. Nothing happens if nobody is listening.
function metric(name, props){ try{ dispatchEvent(new CustomEvent("verd:metric-request", { detail: { name, props: props || {} } })); }catch{} }
// "Your debate made the Top 10" is counted once per debate in this browser.
const top10Seen = new Set();
const drafts = new Map();   // half-written arguments and fixes, by debate (keepDraft)

let styled = false;
const screens = new WeakMap();
export default {
  mount(root, ctx){
    if (!styled){ const s = document.createElement("style"); s.dataset.debates = ""; s.textContent = CSS; document.head.append(s); styled = true; }
    const sc = makeScreen(root, ctx); screens.set(root, sc);
    metric("view_debates");
    return sc.route(ctx.params, location.search);
  },
  update(root, ctx){ const sc = screens.get(root); if (sc) return sc.route(ctx.params, location.search); },
  unmount(root){ const sc = root && screens.get(root); if (sc) sc.destroy(); }
};
export { RANK };
