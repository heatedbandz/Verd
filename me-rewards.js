// Me, with Thread 3 on: your level and XP, badges (earned ones, and locked ones as silhouettes with how to get them),
// your stats and seasons, and your opinion type. Each is a section Me draws (router.js registerMeSection); this file
// loads the first time Me opens.
import { loadCss } from "./load-css.js";
import { el, icon, toast, pluralize, countUp, store } from "./util.js";
import { TYPES, LEVEL_REWARDS, levelStart, MAX_LEVEL } from "./rewards.js";
import { drawCard, shareCard } from "./share-card.js";
import { shareStyleFor } from "./theme.js";
import { metric } from "./metrics.js";

const styled = loadCss(new URL("./rewards.css", import.meta.url).href);
let cache = null, at = 0;
// One my_stats call serves every section drawn at once.
export function stats(ctx, force){
  if (!ctx || !ctx.backend || ctx.backend.mode !== "live") return Promise.resolve(null);
  if (!force && cache && Date.now() - at < 5000) return cache;
  at = Date.now();
  cache = (ctx.backend.signedIn() ? ctx.backend.rpc("my_stats", {}, true) : Promise.resolve(null)).catch(() => null);
  cache.then(s => { if (s) store.set("statsLite", { ...(store.get("statsLite", null) || {}), xp: s.xp, level: s.level, next_level: s.next_level, streak: s.streak, freezes: s.freezes, t: Date.now() }); });
  return cache;
}
const card = (title, sub) => { const c = el("section", "rw-card"), h = el("h2", "rw-h", title); if (sub) h.append(el("small", "", sub)); c.append(h); return c; };
const empty = (c, text) => { c.append(el("p", "rw-p", text)); return c; };
const BADGE_ICONS = { streak: "flame", rare: "takes", oracle: "future", peacemaker: "check", advisor: "ask", first50: "today", top10: "up", qotd: "calendar" };

export async function renderLevel(root, ctx){
  await styled;
  const c = card("Level"); c.id = "level"; root.replaceChildren(c);
  const s = await stats(ctx);
  if (!s){ empty(c, "Answer today's question to start earning XP. Every level gives you something: a theme, a title or a piece for your avatar."); return; }
  const next = s.next_level, span = (next || s.xp) - s.level_start, k = next ? Math.max(0, Math.min(1, (s.xp - s.level_start) / span)) : 1;
  const row = el("div", "rw-level"), big = el("div", "rw-big"), n = el("b", "", String(s.level));
  big.style.setProperty("--k", String(k)); big.append(n);
  const txt = el("div"), strong = el("strong", "", "0"); countUp(strong, s.xp, " XP");
  txt.append(strong, el("p", "", s.tier + (s.today_xp ? " · +" + s.today_xp + " today" : "")));
  row.append(big, txt); c.append(row);
  const bar = el("div", "rw-bar"), fill = el("i"); fill.style.setProperty("--k", String(k)); bar.append(fill); c.append(bar);
  const up = Object.entries(LEVEL_REWARDS).find(([L]) => +L > s.level);
  c.append(el("p", "rw-faint", next ? (next - s.xp) + " XP to level " + (s.level + 1) + (up ? ". At level " + up[0] + ": " + up[1].label[0].toLowerCase() + up[1].label.slice(1) + "." : ".") : "Level " + MAX_LEVEL + ". The top."));
  if (s.recent && s.recent.length){
    const list = el("div", "rw-list");
    for (const r of s.recent.slice(0, 5)){ const d = el("div"); d.append(el("span", "", label(r.kind)), el("b", "", "+" + r.xp)); list.append(d); }
    c.append(list);
  }
}
const LABELS = { vote: "Answered the question", first_of_day: "First answer of the day", ask_answered: "Answered a friend", debate_vote: "Picked a side",
  predict_close: "Close prediction", predict_mind: "Mind reader", guess_right: "Guessed a friend's pick", respect_received: "Respect from the other side",
  upvote_received: "Upvote", mind_changed: "Changed a mind", helpful_marked: "Most helpful reply", top10_entered: "Made the Top 10", question_of_day: "Question of the Day" };
const label = k => LABELS[k] || k;

export async function renderBadges(root, ctx){
  await styled;
  const c = card("Badges", "Earned, never bought"); root.replaceChildren(c);
  const s = await stats(ctx);
  if (!s){ empty(c, "Badges show here as you earn them: streaks, rare takes, predictions, most-helpful advice and more."); return; }
  const pinned = new Set((store.get("profileLook", {}) || {}).pinned || []);
  const grid = el("div", "rw-badges");
  for (const b of s.badges){
    const x = el("button", "rw-badge" + (b.earned ? "" : " locked") + (b.fresh ? " fresh" : "")); x.type = "button";
    const m = el("span", "rw-medal"); m.innerHTML = icon(BADGE_ICONS[b.family] || "check");
    x.append(m, el("b", "", b.name + (b.step > 1 ? " " + b.step : "")), el("small", "", b.earned ? "Earned " + new Date(b.t).toLocaleDateString([], { month: "short", day: "numeric" }) : b.how));
    if (b.earned) x.setAttribute("aria-pressed", String(pinned.has(b.id)));
    x.onclick = () => b.earned ? toast(pinned.has(b.id) ? "Pinned to your profile. Change pins in Settings." : "Pin up to 3 badges to your profile in Settings.") : toast(b.how);
    grid.append(x);
  }
  c.append(grid);
  if (s.badges.some(b => b.fresh)) ctx.backend.rpc("badges_seen", {}, true).catch(() => {});
}

export async function renderStats(root, ctx){
  await styled;
  const c = card("Your stats"); root.replaceChildren(c);
  const s = await stats(ctx);
  if (!s){ empty(c, "Your streak, predictions and more show here once you've answered."); return; }
  const g = el("div", "rw-stats");
  const st = (v, t) => { const x = el("div", "rw-stat"); x.append(el("b", "", v), el("small", "", t)); g.append(x); };
  st(String(s.streak), s.streak ? "day streak" : "Your streak is resting");
  st(String(s.longest), "longest streak");
  st(String(s.freezes), s.freezes === 1 ? "streak freeze held" : "streak freezes held");
  st(s.oracle_n ? s.oracle_accuracy + "%" : "–", s.oracle_n ? "prediction accuracy (" + s.oracle_n + ")" : "prediction accuracy");
  st(String(s.oracle3), "Mind reader guesses");
  st(String(s.respect), "Respect from the other side");
  st(String(s.minds_changed), "minds changed");
  st(String(s.advisor), "Advisor (most helpful)");
  st(String(s.minority), "rare-side answers");
  c.append(g);
  if (s.oracles && s.oracles.length){
    const best = s.oracles[0];
    c.append(el("p", "rw-p", (best.me ? "You're" : (best.name || "@" + best.username) + " is") + " this month's best oracle among your friends (" + best.accuracy + "% accurate)."));
  }
  try{
    const z = await ctx.backend.rpc("my_seasons", {}, true);
    const rank = list => { const i = list.findIndex(x => x.me); return i < 0 ? null : [i + 1, list.length]; };
    const w = rank(z.week), m = rank(z.month), list = el("div", "rw-list");
    const line = (t, v) => { const d = el("div"); d.append(el("span", "", t), el("b", "", v)); list.append(d); };
    if (w && w[1] > 1) line("This week among friends", "#" + w[0] + " of " + w[1]);
    if (m && m[1] > 1) line("This month among friends", "#" + m[0] + " of " + m[1]);
    if (z.best.week) line("Best weekly finish", "#" + z.best.week.rank + " of " + z.best.week.of);
    if (z.best.month) line("Best monthly finish", "#" + z.best.month.rank + " of " + z.best.month.of);
    if (list.children.length){ c.append(el("h3", "rw-h", "Seasons"), list, el("p", "rw-faint", "Weekly boards start fresh every Monday, monthly ones on the 1st. Your best finish is kept.")); }
  }catch{}
}

// For you: Verd's own inbox. What friends asked or answered, yesterday's verdict, Sunday's recap, the daily cap and
// quiet hours applied (verd_private.notify). A push to the phone is a copy of one of these, and only once Verd's push
// sender is switched on; until then this is where they show. Unread ones only; nothing unread, no card.
// Friends' asks are off (flags.js FEATURE_ASKS): their notes ("River answered your ask", "Leo wants your take") don't show.
const ASK_KINDS = new Set(["ask", "ask_direct", "answer", "helpful", "nudge"]);
export const inboxItems = (n, flag) => ((n && n.items) || []).filter(x => flag("FEATURE_ASKS") || !ASK_KINDS.has(x.kind));
export async function renderInbox(root, ctx){
  await styled;
  let n = null; try{ n = await ctx.backend.rpc("my_notifications", {}, true); }catch{}
  // The same note several times ("River answered your ask") shows once, with how many.
  const items = [], seen = new Map();
  for (const x of inboxItems(n, ctx.flag).filter(x => !x.read)){
    // Flames, comments and replies come already grouped ("Sam and 2 others flamed your post"); this folds repeats.
    const had = seen.get(x.text); if (had){ had.dup++; continue; }
    const it = { ...x, dup: 1 }; seen.set(x.text, it); items.push(it);
  }
  items.splice(6);
  store.set("inboxUnread", items.length);
  if (!items.length){ root.replaceChildren(); root.hidden = true; return; }
  const card = el("section", "rw-card"), list = el("ul", "rw-inbox");
  const when = t => { const m = Math.max(1, Math.round((Date.now() - t) / 60000)); return m < 60 ? m + "m" : m < 1440 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d"; };
  for (const it of items){
    const li = el("li"), a = el("a", "", it.dup > 1 ? it.text + " (" + it.dup + ")" : it.text); a.href = it.link || "/"; a.dataset.route = "";
    li.append(a, el("small", "", when(it.t) + " ago")); list.append(li);
  }
  const done = el("button", "btn btn-ghost", "Mark all read"); done.type = "button";
  done.onclick = async () => { done.disabled = true; try{ await ctx.backend.rpc("notifications_read", {}, true); }catch{} store.set("inboxUnread", 0); root.replaceChildren(); root.hidden = true; };
  card.append(el("h2", "rw-h", "For you"), list, done);
  root.replaceChildren(card); root.hidden = false;
}

// For you, as a sheet from the bell on Today: every note from the last while, unread first, each one tap to its place.
export async function openInbox(ctx, after){
  await styled;
  let n = null; try{ n = await ctx.backend.rpc("my_notifications", {}, true); }catch{}
  const all = inboxItems(n, ctx.flag), unread = all.filter(x => !x.read).length;
  const when = t => { const m = Math.max(1, Math.round((Date.now() - t) / 60000)); return m < 60 ? m + "m" : m < 1440 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d"; };
  ctx.openSheet({ title: "For you", build(body, close){
    if (!all.length){ body.append(el("p", "sheet-p", "Nothing yet. Flames and comments on your posts, friend requests and yesterday's verdict show up here.")); return; }
    const list = el("ul", "rw-inbox");
    for (const x of all.slice(0, 20)){
      const li = el("li", x.read ? "read" : ""), a = el("a", "", x.text); a.href = x.link || "/"; a.dataset.route = ""; a.onclick = () => close(true);
      li.append(a, el("small", "", when(x.t) + " ago")); list.append(li);
    }
    body.append(list);
    if (unread){
      const done = el("button", "btn btn-ghost btn-wide", "Mark all read"); done.type = "button";
      done.onclick = async () => { done.disabled = true; try{ await ctx.backend.rpc("notifications_read", {}, true); }catch{} store.set("inboxUnread", 0); if (after) after(); close(); };
      body.append(done);
    }
  } });
}

export async function renderType(root, ctx){
  await styled;
  const c = card("Opinion type", "For fun"); root.replaceChildren(c);
  const s = await stats(ctx);
  const t = s && s.opinion_type && TYPES[s.opinion_type];
  if (!t){ empty(c, "After 5 answers with a verdict, you get an opinion type from how your picks line up with everyone's. It's for fun, and it moves as you do."); return; }
  c.append(el("p", "rw-type", t.name), el("p", "rw-p", t.line),
    el("p", "rw-faint", "Entertainment only. Worked out from your answers' share of everyone's, updated every 14 days" + (s.opinion_at ? " (last " + new Date(s.opinion_at + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" }) + ")." : ".")));
  const share = el("button", "btn btn-ghost", "Share my type"); share.type = "button";
  share.onclick = async () => {
    const blob = await drawCard({ style: shareStyleFor((store.get("look", {}) || {}).share, s.level), kicker: "My opinion type", title: t.name, lines: [t.line, "For fun, from " + pluralize(s.answered, "answer", "answers") + " on Verd"], foot: "What's yours?" });
    metric("share_tap", { what: "opinion_type" });
    await shareCard(blob, "opinion-type.png");
  };
  c.append(share);
}
export { levelStart };
