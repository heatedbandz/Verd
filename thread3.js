// Thread 3's hooks into the app: Friends, rewards and customization, plugged into the contract Thread 1 left
// (CHANGELOG-thread-1.md). routes/index.js imports this file; it stays small, and everything with any weight
// (Predict, the XP chip, Me's cards, Settings' sections, the pages) downloads only when it's first needed.
//
// All of it sits behind FEATURE_FRIENDS (flags.js), so nothing here shows until that flag is on. Measurement
// (metrics.js) is the exception: it runs whatever the flag, so the KPIs have a baseline from before Friends.
import { registerRoute, registerMeSection, registerSettingsSection, registerStart } from "./router.js";
import { registerBeforeReveal, registerTodaySection } from "./today.js";
import { registerTourCard } from "./tour.js";
import { flag } from "./flags.js";
import { el, icon, store, idle } from "./util.js";
import { S, mine, answeredDays } from "./state.js";
import { watchPage } from "./metrics.js";

const ON = "FEATURE_FRIENDS", on = () => flag(ON);
let ctx = null;
const live = () => ctx && ctx.backend && ctx.backend.mode === "live";
// The look as this phone has it (look-sync.js keeps it; read raw here so Today's first download stays small).
const localLook = () => store.get("look", null) || {};
const calmMode = () => document.documentElement.classList.contains("calm");   // Settings > Display (Thread 1)
// A failed download (no signal) is quiet here: each caller below has nothing to show without it, and tries again next time.
const predictJs = () => import("./predict.js");
const quiet = p => p.catch(() => null);
const meJs = () => import("./me-rewards.js");
const settingsJs = () => import("./settings-look.js");

// ---------- Pages ----------
registerRoute({ name: "friend-link", path: "/f", flag: ON, title: "A friend's ask", load: () => import("./routes/f.js") });
registerRoute({ name: "admin", path: "/admin", title: "Numbers", load: () => import("./routes/admin.js") });

// After the page's own load, plus a pause, when the browser is idle: for work nobody is waiting on.
const settled = (fn, pause = 0) => {
  const go = () => setTimeout(() => idle(fn), pause);
  if (document.readyState === "complete") go(); else addEventListener("load", go, { once: true });
};
// Once a section is on screen (Me and Settings put the whole page together before showing it): the page's own
// content paints first, then the extras load. Gives up waiting after about two seconds and loads anyway.
const onScreen = (node, fn, frames = 120) => {
  if (node.isConnected || frames <= 0) requestAnimationFrame(() => setTimeout(fn, 0));
  else requestAnimationFrame(() => onScreen(node, fn, frames - 1));
};
// Opened straight at Settings, its own sections have the connection to themselves until the page settles; arriving
// from another page, the extras load as soon as they're on screen.
const whenShown = (node, fn) => performance.now() < 5000 ? settled(fn, 600) : onScreen(node, fn);

// ---------- At start ----------
registerStart(async c => {
  ctx = c;
  watchPage();
  idle(addBackInvited);
  if (!on()) return;
  // The look is on the page before the first paint (index.html's first script); the account's copy waits until the
  // page has loaded and settled, so neither the download nor the call competes with what the page itself needs.
  settled(() => quiet(import("./look-sync.js")).then(m => m && m.syncLook(c)), 3000);
  installPrompt();
  idle(async () => {
    if (!live() || !c.backend.signedIn()) return;
    const m = await quiet(predictJs());   // so Predict opens at once on the first tap
    if (m && !calmMode()) m.xpChip(c);
    // Opening Verd counts as opening its notifications (they stop after 3 days of not being opened).
    c.backend.rpc("my_notifications", {}, true).then(n => { store.set("inboxUnread", ((n && n.items) || []).filter(x => !x.read).length); paintBell(); }).catch(() => {});
    friendsWaiting();
  });
});
// The bell on Today's top bar: For you (friends answered, someone wants your take, the verdict dropped), one tap away
// in a sheet. Signed-in only, since notes need an account; a dot with how many are unread.
function paintBell(){
  const b = document.getElementById("bellChip"); if (!b) return;
  const show = on() && live() && ctx.backend.signedIn();
  b.hidden = !show; if (!show) return;
  const n = store.get("inboxUnread", 0) || 0, dot = b.querySelector(".chip-dot");
  dot.hidden = !n; dot.textContent = n > 9 ? "9+" : String(n);
  b.setAttribute("aria-label", n ? "For you, " + n + " new" : "For you");
  b.onclick = () => meJs().then(m => m.openInbox(ctx, paintBell));
}
addEventListener("verd:signedin", () => paintBell());

// Whoever joined with your invite link is your friend from their side; your app adds them back the next time it opens,
// as the link promised ("we're friends right away"). Never someone you declined or blocked: they aren't in requests.
async function addBackInvited(){
  if (!live() || !ctx.backend.signedIn() || !ctx.backend.myFriends) return;
  let fr = null; try{ fr = await ctx.backend.myFriends(); }catch{ return; }
  for (const r of (fr && fr.requests) || []) if (r.invited) await ctx.backend.addFriend(r.code).catch(() => {});
}
// The account's look, when it changes elsewhere, and calm mode turning the XP chip off and on.
addEventListener("verd:look", e => {
  const slot = document.getElementById("xpSlot");
  if (!slot) return;
  if (calmMode()) slot.replaceChildren();
  else if (live() && ctx.backend.signedIn() && !slot.childNodes.length) quiet(predictJs()).then(m => m && m.xpChip(ctx));
});

// ---------- Today: Predict the split, then the verdict's texture ----------
// Not on the very first answer: a first visit goes straight to its verdict. From the next day on, a guess first.
const answeredBefore = day => Object.keys(S.myVotes || {}).some(k => k !== day);
registerBeforeReveal(async (slot, info) => {
  if (!on() || !live() || localLook().predict === false || !answeredBefore(info.day)) return;
  const m = await quiet(predictJs());
  return m && m.runPredict(slot, info, ctx);
});
document.addEventListener("verd:verdict", e => {
  if (!on()) return;
  quiet(predictJs()).then(m => {
    if (!m) return;
    m.texture(e.detail || {});
    if (!calmMode()) setTimeout(() => m.xpChip(ctx, { after: true }), 900);
    maybeInstall();
  });
});

// Below the verdict: friends waiting on you, the weekly recap on Sundays, and a reason to come back tomorrow.
registerTodaySection({ id: "friends-waiting", order: 6, render(sec){
  if (!on()) return false;
  const w = store.get("friendsWaiting", null);
  const sunday = new Date().toLocaleDateString("en-US", { weekday: "short", timeZone: "America/Los_Angeles" }) === "Sun";
  if (!(w && w.n) && !(sunday && w && w.friends)) return false;
  // One row, like the other places under the question: who's waiting, and one tap to them.
  const a = el("a", "tlink-card row-link"), t = el("span");
  t.append(el("b", "", w.n ? (w.n === 1 ? (w.first || "A friend") + " is waiting for your take" : w.n + " friends' asks are waiting on you") : "Your week with friends"),
    el("small", "", w.n ? "Answer their asks in Friends" : "See your Weekly Friends Recap"));
  a.href = "/friends"; a.dataset.route = ""; a.innerHTML = icon("friends"); a.append(t);
  if (w.n){ const n = el("b", "row-count", w.n > 9 ? "9+" : String(w.n)); a.append(n); }
  a.insertAdjacentHTML("beforeend", icon("right"));
  sec.classList.add("tcard-flat"); sec.append(a);
} });
registerTodaySection({ id: "tomorrow", order: 25, render(sec){
  if (!on() || !mine() || calmMode()) return false;
  const s = store.get("statsLite", null), reasons = [];
  const pr = store.get("prediction", null);
  if (pr && pr.day === S.todayKey) reasons.push("Your guess of " + pr.g + "% is scored at midnight.");
  if (s){
    if (s.streak) reasons.push("Answer tomorrow for a " + (s.streak + 1) + "-day streak" + (s.freezes ? " (" + s.freezes + (s.freezes === 1 ? " freeze" : " freezes") + " held)." : "."));
    if (s.next_level && s.next_level - s.xp <= 60) reasons.push((s.next_level - s.xp) + " XP to level " + (s.level + 1) + (s.next_reward ? ": " + s.next_reward + "." : "."));
  }
  if (!reasons.length) return false;
  const h = el("h2", "tcard-h"); h.innerHTML = icon("calendar") + "<span>Tomorrow</span>";
  sec.append(h, el("p", "tcard-p", reasons.slice(0, 2).join(" ")));
} });

// How many friends' asks wait on you, kept on this phone so Today can say so in its first paint.
async function friendsWaiting(){
  try{
    const { friendsData } = await import("./friends-data.js");
    const f = await friendsData(ctx.backend).feed();
    const w = (f && f.waiting) || [];
    store.set("friendsWaiting", { n: w.length, first: w[0] && w[0].author && (w[0].author.name || (w[0].author.username ? "@" + w[0].author.username : null)), friends: !!(f && f.friends), t: Date.now() });
  }catch{}
}

// ---------- Me and Settings ----------
// Without an account there's nothing to fetch, so Me draws one card at once in Me's own style (no download, nothing
// moving when it lands) instead of four that each say "nothing yet". With one, a placeholder holds the place.
const account = c => c.backend && c.backend.mode === "live" && c.backend.signedIn();
const lazy = (load, name, opts = {}) => (root, c) => {
  if (opts.calmNote && calmMode()){ root.append(el("h2", "", "Level"), el("p", "", "Calm mode is on: streaks, XP and badges are hidden. Turn it off in Settings, under Display.")); return; }
  if (opts.hideInCalm && calmMode()) return false;
  if (!account(c)){
    if (!opts.guest) return false;
    root.append(el("h2", "", "Level"), el("p", "", "Answer today's question to start earning XP. Every level gives you something: a theme, a title or a piece for your avatar."),
      el("p", "", "Badges, your stats and your opinion type show here as you earn them."));
    return;
  }
  // Each card stays out of sight until it's ready, and they come in top to bottom: a card only ever lands below the
  // ones already showing, so nothing on screen moves (Me is compact enough that these start inside the first screen).
  root.hidden = true; root.append(el("span"));
  const ready = load().then(m => m[name](root, c)).catch(() => root.replaceChildren());
  meChain = meChain.then(() => ready).then(() => { if (!opts.quietUntilLoaded && root.childNodes.length) root.hidden = false; });
  if (opts.last) meChain = meChain.then(() => dispatchEvent(new CustomEvent("verd:me-extras")));
};
let meChain = Promise.resolve();
registerMeSection({ id: "inbox", order: 44, flag: ON, render: lazy(meJs, "renderInbox", { quietUntilLoaded: true }) });
registerMeSection({ id: "level", order: 45, flag: ON, render: lazy(meJs, "renderLevel", { calmNote: true, guest: true }) });
registerMeSection({ id: "badges", order: 46, flag: ON, render: lazy(meJs, "renderBadges", { hideInCalm: true }) });
registerMeSection({ id: "stats", order: 47, flag: ON, render: lazy(meJs, "renderStats", { hideInCalm: true }) });
registerMeSection({ id: "type", order: 48, flag: ON, render: lazy(meJs, "renderType", { last: true }) });

const section = (title, sub, name) => (root, c) => {
  const card = el("section", "rw-card"), h = el("h2", "rw-h", title), body = el("div");
  if (sub) h.append(el("small", "", sub));
  card.id = "settings-" + name.replace(/^render/, "").toLowerCase(); card.append(h, body); root.replaceChildren(card);
  // Settings' own sections come first: these load once the page is on screen.
  whenShown(root, () => settingsJs().then(m => m.styled.then(() => m[name](body, c))).catch(() => body.append(el("p", "rw-p", "Couldn't load this. Check your connection."))));
};
registerSettingsSection({ id: "look", order: 45, flag: ON, render: section("Look", "Themes and accents unlock as you level up", "renderLook") });
registerSettingsSection({ id: "avatar", order: 46, flag: ON, render: section("Avatar and profile", "What friends see next to your name", "renderAvatar") });
registerSettingsSection({ id: "home", order: 47, flag: ON, render: section("Home", "Where Verd opens and what's under the question", "renderHome") });
registerSettingsSection({ id: "feel", order: 48, flag: ON, render: section("Feel", null, "renderFeel") });
registerSettingsSection({ id: "notify", order: 49, flag: ON, render: section("Notifications", "One a day at most, unless you choose more", "renderNotify") });

// ---------- The first-run tour ----------
registerTourCard({ id: "friends", flag: ON, order: 4, title: "Friends", body: "Ask your friends anything: approve me, pick for me, advice. Only the people you pick see it." });
registerTourCard({ id: "rewards", flag: ON, order: 8, title: "Earn as you go", body: "Answers earn XP. Levels unlock themes, titles and avatar pieces. Nothing is for sale." });

// ---------- Add to home screen: after your third day, asked at most twice ----------
let deferred = null;
function installPrompt(){
  addEventListener("beforeinstallprompt", e => { e.preventDefault(); deferred = e; });
  addEventListener("appinstalled", () => { store.set("installAsked", 9); deferred = null; });
}
const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const ios = () => /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios/i.test(navigator.userAgent);
function maybeInstall(){
  const asked = store.get("installAsked", 0), last = store.get("installAskedAt", 0);
  if (standalone() || asked >= 2 || answeredDays() < 3 || Date.now() - last < 3 * 864e5) return;
  if (!deferred && !ios()) return;
  setTimeout(async () => {
    if (!ctx || !ctx.openSheet) return;
    store.set("installAsked", asked + 1); store.set("installAskedAt", Date.now());
    ctx.openSheet({ title: "Put Verd on your home screen", sub: "One tap to today's question, and it opens like an app.",
      build(body, close){
        if (deferred){
          const add = el("button", "btn btn-primary", "Add Verd"); add.type = "button";
          add.onclick = async () => { const d = deferred; deferred = null; close(); try{ await d.prompt(); }catch{} };
          body.append(add);
        } else {
          body.append(el("p", "rw-p", "Tap the Share button at the bottom of Safari, then “Add to Home Screen”."));
        }
        const no = el("button", "btn btn-ghost", "Not now"); no.type = "button"; no.onclick = close; body.append(no);
      } });
  }, 2500);
}
