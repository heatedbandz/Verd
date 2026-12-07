// Settings: your place, calm mode and motion, privacy, help (About, Contact, Privacy, Terms, shortcuts), your account,
// and the tools editors and moderators use. Downloaded the first time it opens.
import { el, store, toast, icon, pluralize } from "../util.js";
import { sectionsFor } from "../router.js";
import { allFlags } from "../flags.js";
import { CONFIG } from "../api.js";
import { S, COUNTRIES, guessCountry, ageOk, under13, answeredDays, TOPICS, topicName, dayKey } from "../state.js";

let root = null, ctx = null, acct = null, drawing = 0;
const redraw = () => { if (root && root.isConnected && !root.closest("[hidden]")) draw(); };
for (const e of ["verd:account", "verd:signedin", "verd:profile"]) addEventListener(e, redraw);

export default {
  mount(r, c){ root = r; ctx = c; draw(); },
  update(r, c){ root = r; ctx = c; draw(); },
  unmount(){ root = null; }
};

async function draw(){
  const me = ++drawing, b = ctx.backend;
  acct = b.mode === "live" && b.signedIn() ? await ctx.account() : null;
  if (me !== drawing || !root) return;
  const page = el("div", "page"), head = el("header", "page-head");
  const back = el("a", "icon-btn"); back.href = "/me"; back.dataset.route = ""; back.setAttribute("aria-label", "Back to Me"); back.innerHTML = icon("left");
  head.append(back, el("h1", "", "Settings")); page.append(head);
  // Settings is a short list of rows, each one opening in place (like a phone's own Settings). What most people change
  // comes first; help, the rules, the legal pages and the editors' and moderators' tools sit under More, out of the way.
  const parts = [
    { order: 5, render: account, sub: () => acct && acct.real ? "Signed in" + (acct.username ? " as @" + acct.username : "") : "Sign in to keep your streak" },
    { order: 10, render: place, more: true, sub: () => "Country, state and city" },
    { order: 20, render: display, more: true, sub: () => "Calm mode and motion" },
    { order: 30, render: privacy, sub: () => "Who sees your picks" },
    { order: 40, render: help, more: true, sub: () => "About, contact, community rules, Hall of Fame, privacy policy, terms" },
    { order: 60, render: editors, more: true, sub: () => "Upcoming daily questions" },
    { order: 70, render: moderators, more: true, sub: () => "Reports, waiting comments, messages" },
    ...sectionsFor("settings")
  ].sort((x, y) => x.order - y.order);
  const main = el("div", "set-list"), more = el("div", "set-list");
  for (const p of parts){
    const sec = el("section", "sec");
    try{ if (await p.render(sec, ctx) !== false && sec.childNodes.length) (p.more ? more : main).append(fold(sec, p.sub && p.sub())); }catch(e){ console.error(e); }
  }
  page.append(main);
  if (more.childNodes.length) page.append(el("h2", "set-label", "More"), more);
  if (me !== drawing || !root) return;
  root.replaceChildren(page);
  const want = location.hash.slice(1);
  if (want){ const p = root.querySelector("#" + CSS.escape(want)); if (p){ const d = p.closest("details"); if (d) d.open = true; p.scrollIntoView({ block: "start" }); } }
}
// A section as one row: its heading is the row, its contents open under it. Thread 3's sections draw their own card
// (.rw-card with .rw-h); the row takes that heading too, so nothing is boxed twice.
function fold(sec, sub){
  const d = el("details", "set-item"), s = el("summary", "set-row"), t = el("span", "set-t"), body = el("div", "set-body");
  const h = sec.querySelector(":scope > h2, :scope > .rw-card > .rw-h");
  let title = "", small = sub || "";
  if (h){ const sm = h.querySelector("small"); if (sm){ if (!small) small = sm.textContent; sm.remove(); } title = h.textContent.trim(); h.remove(); }
  t.append(el("b", "", title)); if (small) t.append(el("small", "", small));
  s.append(t); s.insertAdjacentHTML("beforeend", icon("right"));
  const id = sec.id || (sec.querySelector(":scope > .rw-card[id]") || {}).id;
  if (id){ d.id = id; sec.removeAttribute("id"); const c = sec.querySelector(":scope > .rw-card[id]"); if (c) c.removeAttribute("id"); }
  body.append(sec);
  d.append(s, body);
  return d;
}
const switchRow = (label, sub, on, change) => {
  const l = el("label", "switch-row"), t = el("span"), s = el("input", "switch"); s.type = "checkbox"; s.checked = on; s.setAttribute("role", "switch");
  t.append(label); if (sub) t.append(el("small", "", sub));
  s.onchange = () => change(s.checked, s);
  l.append(t, s); return l;
};

// ---------- Your place ----------
function place(sec){
  sec.id = "place";
  sec.append(el("h2", "", "Your place"), el("p", "", "Pick where you are to see how people near you answered. Each place shows once 30 people there have answered."));
  const cf = el("label", "field"), cc = el("select", "input");
  // A plain comparison: the names are plain ASCII, and localeCompare would load the collation data first (30 ms on a slow phone).
  Object.entries(COUNTRIES).sort((a, b) => a[0] === "XX" ? 1 : b[0] === "XX" ? -1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0).forEach(([k, v]) => cc.add(new Option(v, k)));
  cc.value = guessCountry(); cc.onchange = () => { store.set("country", cc.value); toast("Saved."); };
  cf.append(el("span", "field-l", "Country"), cc); sec.append(cf);
  if (!ageOk()){
    if (under13()){ sec.append(el("p", "note", "State and city are for 13 and older.")); return; }
    sec.append(el("p", "note", "State and city need your birth month and year first, so nobody under 13 shares where they live."));
    const go = el("button", "btn btn-ghost", "Add my birth month and year"); go.type = "button"; go.onclick = () => ageSheet(); sec.append(go);
    return;
  }
  for (const [k, label, ph] of [["state", "State or region", "e.g. California"], ["city", "City", "e.g. Los Angeles"]]){
    const f = el("label", "field"), i = el("input", "input"); i.type = "text"; i.maxLength = 60; i.value = store.get(k, ""); i.placeholder = ph; i.autocomplete = k === "city" ? "address-level2" : "address-level1";
    i.onchange = () => { store.set(k, i.value.trim()); toast("Saved."); };
    f.append(el("span", "field-l", label), i); sec.append(f);
  }
}
function ageSheet(){
  import("../signin.js").then(({ ageSelects, saveBorn }) => ctx.openSheet({ title: "Your birth month and year", sub: "Never shown to anyone.", build(body, close){
    const { m, y } = ageSelects(), two = el("div", "opts"), lm = el("label", "field"), ly = el("label", "field");
    lm.append(el("span", "field-l", "Month"), m); ly.append(el("span", "field-l", "Year"), y); two.append(lm, ly);
    const go = el("button", "btn btn-primary btn-wide", "Save"); go.type = "button"; go.disabled = !(m.value && y.value);
    m.onchange = y.onchange = () => { go.disabled = !(m.value && y.value); };
    go.onclick = async () => { saveBorn(y.value + "-" + m.value); if (acct && acct.real && !acct.age_given) try{ await ctx.backend.setBirth(+y.value, +m.value); }catch{} close(); draw(); };
    body.append(two, go);
  } }));
}

// ---------- Calm mode and motion ----------
function display(sec){
  const h = document.documentElement;
  sec.append(el("h2", "", "Display"));
  sec.append(switchRow("Calm mode", "Hides streaks and the reminders to keep them. Verd never nags either way.", h.classList.contains("calm"), on => {
    store.set("calm", on || null); h.classList.toggle("calm", on); toast(on ? "Calm mode is on." : "Calm mode is off.");
  }));
  sec.append(switchRow("Reduce motion", "No animations. Verd also follows your system's setting.", h.classList.contains("reduce-motion"), on => {
    store.set("motion", on ? "reduce" : null); h.classList.toggle("reduce-motion", on);
  }));
}

// ---------- Privacy ----------
function privacy(sec){
  sec.append(el("h2", "", "Privacy"));
  if (acct && acct.real){
    const f = el("div", "field"); f.append(el("span", "field-l", "Who sees what you picked"));
    const list = el("div", "radio-list");
    for (const [k, t, sub] of [["friends", "Friends", "Friends see your picks. Everyone else only sees totals."], ["me", "Only me", "Nobody sees your picks. You still count in the totals."]]){
      const l = el("label", "radio"), r = el("input"); r.type = "radio"; r.name = "who"; r.value = k; r.checked = (acct.who_sees || "friends") === k;
      r.onchange = async () => { try{ await ctx.backend.setPrivacy(k, null); await ctx.account(true); toast("Saved."); }catch{ toast("Couldn't save. Check your connection."); } };
      const tt = el("span", "menu-text"); tt.append(el("b", "", t), el("small", "", sub)); l.append(r, tt); list.append(l);
    }
    f.append(list); sec.append(f);
    sec.append(switchRow("Suggest me to friends of friends", "People with friends in common can see your @name in suggestions.", acct.in_suggestions !== false, async (on, s) => {
      try{ await ctx.backend.setPrivacy(null, on); await ctx.account(true); }catch{ s.checked = !on; toast("Couldn't save. Check your connection."); }
    }));
  } else sec.append(el("p", "", "Your answers are counted in totals only. Nobody sees what you picked."));
  if (CONFIG.gaId && !under13()){
    const on = store.get("stats", "") === "yes" || (store.get("stats", "") !== "no");
    sec.append(switchRow("Anonymous usage stats", "Page views and taps, never your answers, names or friends.", on, yes => {
      store.set("stats", yes ? "yes" : "no");
      import("../analytics.js").then(a => yes ? a.startAnalytics(CONFIG.gaId) : a.stopAnalytics());
    }));
  }
  sec.append(el("p", "note", "Friends' content is only ever shown to friends: never in share links, search, rankings or exports."));
}

// ---------- Help ----------
function help(sec){
  sec.append(el("h2", "", "Help"));
  const list = el("div", "menu");
  const item = (label, sub, ic, run, href) => {
    const b = el(href ? "a" : "button", "menu-item"); if (href){ b.href = href; if (href.startsWith("/debates")) b.dataset.route = ""; } else b.type = "button";
    b.innerHTML = icon(ic); const t = el("span", "menu-text"); t.append(el("b", "", label), el("small", "", sub)); b.append(t);
    if (run) b.onclick = run; list.append(b);
  };
  item("About Verd", "What it is and how it works", "info", about);
  item("Contact", "Questions, appeals, something not working", "ask", () => ctx.contact({}));
  item("Keyboard shortcuts", "On a computer: answer, move and switch with keys", "keyboard", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "?" })));
  if (ctx.flag("FEATURE_DEBATES")){
    item("Community rules", "How to argue on Verd, and what gets removed", "flag", null, "/debates/rules");
    item("Hall of Fame", "The debates and debaters that changed the most minds", "debates", null, "/debates/hall");
  }
  item("Privacy policy", "What Verd keeps and why", "info", null, "/privacy");
  item("Terms", "The rules for using Verd", "info", null, "/terms");
  sec.append(list);
}
function about(){
  const f = allFlags();
  ctx.openSheet({ title: "About Verd", build(body){
    body.append(el("p", "sheet-p", "One question a day for the whole world. Answer in ten seconds, then see the world's verdict. A new question opens at midnight in Los Angeles."),
      el("p", "sheet-p", "Counts are real: nothing is made up. Under 25 answers you see the raw count, from 25 an early read, and from 50 the verdict."),
      el("p", "note", "Version " + (CONFIG.release || "local") + " · " + CONFIG.env + Object.entries(f).filter(([, v]) => v).map(([k]) => " · " + k.replace(/^FEATURE_/, "").toLowerCase() + " on").join("")));
  } });
}

// ---------- Editors: the question schedule and page speed ----------
async function editors(sec){
  if (!(acct && acct.editor)) return false;
  sec.append(el("h2", "", "Question schedule"));
  const note = el("p"), list = el("ul", "list"), form = el("form");
  sec.append(note, list);
  const fmt = d => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  let all = false;
  const show = q => {
    note.textContent = (q.days_ready ? pluralize(q.days_ready, "day is", "days are") + " ready from tomorrow. " : "Nothing is queued for tomorrow yet. ") + "The first open day is " + fmt(q.first_gap) + ". A day nobody fills reruns an older question.";
    list.replaceChildren();
    for (const x of all ? q.queue : q.queue.slice(0, 14)){
      const li = el("li", "item"), t = el("span", "item-t"), del = el("button", "btn btn-ghost", "Remove"); del.type = "button";
      t.append(el("b", "", fmt(x.day) + ": " + x.text), el("small", "", x.answers.join(" · ") + " · " + topicName(x.topic)));
      del.onclick = async () => {
        if (!(await import("../sheet.js").then(m => m.confirmSheet({ title: "Remove " + fmt(x.day) + "?", body: "That day reruns an older question unless you add one.", yes: "Remove", danger: true })))) return;
        try{ show(await ctx.backend.editors.remove(x.day)); }catch{ toast("Couldn't remove it. Try again."); }
      };
      li.append(t, del); list.append(li);
    }
    if (q.queue.length > 14){ const m = el("button", "btn btn-text", all ? "Show the next 14 days" : "Show all " + q.queue.length + " days"); m.type = "button"; m.onclick = () => { all = !all; show(q); }; const li = el("li", "item"); li.append(m); list.append(li); }
  };
  try{ show(await ctx.backend.editors.list()); }catch{ note.textContent = "Couldn't load the schedule. Check your connection."; }
  const df = el("label", "field"), day = el("input", "input"); day.type = "date"; day.min = dayKey(S.today + 1); day.value = dayKey(S.today + 1); df.append(el("span", "field-l", "Day"), day);
  const qf = el("label", "field"), text = el("input", "input"); text.maxLength = 140; text.placeholder = "The question"; qf.append(el("span", "field-l", "Question"), text);
  const af = el("label", "field"), ans = el("input", "input"); ans.placeholder = "Yes, No"; af.append(el("span", "field-l", "Answers, separated by commas"), ans);
  const tf = el("label", "field"), topic = el("select", "input"); for (const [k, v] of TOPICS) topic.add(new Option(v, k)); topic.value = "takes"; tf.append(el("span", "field-l", "Topic"), topic);
  const err = el("p", "err"), go = el("button", "btn btn-primary btn-wide", "Add to the schedule"); err.hidden = true; go.type = "submit";
  form.append(df, qf, af, tf, err, go);
  form.onsubmit = async e => {
    e.preventDefault(); const a = ans.value.split(",").map(x => x.trim()).filter(Boolean), say = m => { err.textContent = m; err.hidden = !m; };
    if (!day.value || day.value <= S.todayKey) return say("Pick a day from tomorrow on.");
    if (text.value.trim().length < 5) return say("Write the question first.");
    if (a.length < 2 || a.length > 4) return say("Give 2 to 4 answers, separated by commas.");
    say(""); go.disabled = true;
    try{ show(await ctx.backend.editors.add(day.value, text.value.trim(), a, topic.value)); text.value = ans.value = ""; toast("Added for " + fmt(day.value) + "."); }
    catch(x){ const m = (x && x.message) || ""; say(/blocked words/.test(m) ? "Keep it friendly: no slurs, contact details, links or threats." : /a year ahead/.test(m) ? "At most a year ahead." : /bad question/.test(m) ? "Check the question and its answers." : "Couldn't add it. Check your connection."); }
    go.disabled = false;
  };
  sec.append(el("h3", "sec-h", "Add a question"), form);
  // Page speed from real phones, the last 7 days.
  try{
    const s = await ctx.backend.editors.speed(), rows = Object.entries(s || {});
    if (rows.length){
      sec.append(el("h3", "sec-h", "Page speed on real phones (75th percentile, 7 days)"));
      const g = el("div", "stats"), name = { lcp: "Largest paint (ms)", inp: "Tap response (ms)", cls: "Layout shift (×1000)", ttfb: "First byte (ms)", fcp: "First paint (ms)", time_to_question_visible: "Question on screen (ms)", vote_to_verdict_ms: "Vote to verdict (ms)", today_ready: "Today ready (ms)", time_to_first_vote: "Time to first vote (ms)" };
      for (const [k, v] of rows){ const t = el("div", "stat"); t.append(el("b", "", String(Math.round(v.p75))), el("span", "", (name[k] || k) + " · " + pluralize(v.n, "sample", "samples"))); g.append(t); }
      sec.append(g);
    }
  }catch{}
}

// ---------- Moderators ----------
async function moderators(sec){
  if (!(acct && acct.moderator)) return false;
  const b = ctx.backend;
  sec.append(el("h2", "", "Moderation"));
  const box = el("div"); sec.append(box);
  let f = null, inbox = [], posts = null, people = [];
  try{ [f, inbox, posts, people] = await Promise.all([b.moderation.flagged(), b.rpc("contact_inbox", {}, true).catch(() => []), b.moderation.posts().catch(() => null), b.moderation.people().catch(() => [])]); }
  catch{ box.append(el("p", "", "Couldn't load what's waiting. Check your connection.")); return; }
  const refresh = () => draw();
  const act = (label, cls, fn) => { const x = el("button", "btn " + cls, label); x.type = "button"; x.onclick = async () => { x.disabled = true; try{ await fn(); }catch{ toast("Couldn't save that. Try again."); } refresh(); }; return x; };
  // Reported queue questions and comments: most reported first, with each reason's count.
  const rep = f.reported || [], wait = f.waiting || [];
  box.append(el("h3", "sec-h", rep.length ? pluralize(rep.length, "reported item", "reported items") : "Nothing reported"));
  for (const x of rep){
    const card = el("div", "item"), t = el("span", "item-t");
    t.append(el("b", "", x.text || "(gone)"), el("small", "", (x.kind === "queue" ? "Queue question" : "Comment") + " · " + pluralize(x.reports, "report", "reports") + " · " +
      Object.entries(x.reasons || {}).map(([k, n]) => k + " " + n).join(", ") + (x.hidden ? " · hidden until you decide" : "")));
    card.append(t, act("Keep", "btn-ghost", () => b.moderation.decide(x.kind, x.id, "keep")), act("Remove", "btn-danger", () => b.moderation.decide(x.kind, x.id, "remove", "Removed by a moderator")));
    box.append(card);
  }
  if (wait.length){
    box.append(el("h3", "sec-h", pluralize(wait.length, "comment waiting", "comments waiting")));
    for (const x of wait){ const card = el("div", "item"), t = el("span", "item-t"); t.append(el("b", "", x.text), el("small", "", "On " + x.day));
      card.append(t, act("Approve", "btn-primary", () => b.moderation.decide("day_comment", x.id, "approve")), act("Remove", "btn-danger", () => b.moderation.decide("day_comment", x.id, "remove"))); box.append(card); }
  }
  if (posts && ((posts.waiting || []).length || (posts.reported || []).length)){
    box.append(el("h3", "sec-h", "Posts and post comments"));
    for (const x of [...(posts.waiting || []).map(p => ({ ...p, how: "waiting" })), ...(posts.reported || []).map(p => ({ ...p, how: "reported" }))]){
      const card = el("div", "item"), t = el("span", "item-t");
      t.append(el("b", "", x.body), el("small", "", (x.kind === "post" ? "Post" : "Comment") + (x.how === "reported" ? " · " + pluralize(x.reports, "report", "reports") : " · waiting")));
      card.append(t);
      if (x.how === "reported") card.append(act("Keep", "btn-ghost", () => b.moderation.decidePost(x.kind, x.id, "keep")), act("Remove", "btn-danger", () => b.moderation.decidePost(x.kind, x.id, "remove", "Removed by a moderator")));
      else card.append(act("Approve", "btn-primary", () => b.moderation.decidePost(x.kind, x.id, "approve")), act("Reject", "btn-danger", () => b.moderation.decidePost(x.kind, x.id, "reject", "Didn't meet the rules")));
      box.append(card);
    }
  }
  if (people.length){
    box.append(el("h3", "sec-h", pluralize(people.length, "person reported", "people reported") + " (30 days)"));
    for (const x of people){ const card = el("div", "item"), t = el("span", "item-t"); t.append(el("b", "", x.username ? "@" + x.username : "No @name yet"), el("small", "", pluralize(x.reports, "report", "reports") + (x.reasons && x.reasons.length ? " · " + [...new Set(x.reasons)].join(", ") : "")));
      card.append(t); if (!x.blocked) card.append(act("Block 7 days", "btn-danger", () => b.moderation.blockPerson(x.code, 7, "Blocked for 7 days by a moderator"))); box.append(card); }
  }
  box.append(el("h3", "sec-h", inbox.length ? pluralize(inbox.length, "message", "messages") + " in Contact" : "No messages in Contact"));
  for (const x of inbox){
    const card = el("div", "item"), t = el("span", "item-t");
    t.append(el("b", "", x.body), el("small", "", x.topic + " · " + (x.from ? "@" + x.from : x.account ? "an account" : "a guest") + (x.link ? " · " + x.link : "")));
    card.append(t, act("Done", "btn-ghost", () => b.rpc("close_contact", { mid: x.id }, true))); box.append(card);
  }
}

// ---------- Your account ----------
function account(sec){
  const b = ctx.backend;
  sec.append(el("h2", "", "Account"));
  if (b.mode !== "live"){ sec.append(el("p", "", "This copy of Verd isn't connected to its database. Everything stays on this browser.")); return; }
  if (!(acct && acct.real)){
    sec.append(el("p", "", "You're playing as a guest. Your " + (answeredDays() ? pluralize(answeredDays(), "answer", "answers") + " and streak are" : "streak is") + " kept on this browser only."));
    if (!under13()){ const go = el("button", "btn btn-google btn-wide"); go.type = "button"; go.innerHTML = icon("user") + "<span>Continue with Google</span>"; go.onclick = () => ctx.signIn("me"); sec.append(go); }
  } else {
    sec.append(el("p", "", "Signed in with Google" + (acct.username ? " as @" + acct.username : "") + ". Your name and email are never shown on Verd."));
    const out = el("button", "btn btn-ghost btn-wide", "Sign out on this browser"); out.type = "button";
    out.onclick = async () => {
      if (!(await import("../sheet.js").then(m => m.confirmSheet({ title: "Sign out here?", body: "Your account stays as it is. Sign in again with Google to get it back on this browser.", yes: "Sign out" })))) return;
      b.signOutHere(); store.set("acct", null); store.set("dbStreak", null); toast("Signed out on this browser."); location.assign("/");
    };
    sec.append(out);
  }
  if (b.signedIn()){
    const del = el("button", "btn btn-text", "Delete my account"); del.type = "button"; del.classList.add("danger"); del.onclick = deleteAccount; sec.append(del);
  }
}
// Two steps: first exactly what goes, then a second, deliberate tap.
function deleteAccount(){
  const n = answeredDays();
  ctx.openSheet({ title: "Delete your account?", build(body, close){
    body.append(el("p", "sheet-p", "This removes, for good and on every device:"));
    const ul = el("ul", "list");
    for (const x of [n ? pluralize(n, "answer", "answers") + " and your streak" : "Your answers and your streak", "Your @name, picture, bio and title", "Your friends, friend requests and invites",
      "Your comments, posts and questions in the queue, and your upvotes", "Your reports and messages to Verd"]) ul.append(el("li", "item", x));
    body.append(ul, el("p", "note", "Totals you were part of stay, without you in them. This can't be undone."));
    const row = el("div", "sheet-actions"), no = el("button", "btn btn-ghost", "Keep my account"), go = el("button", "btn btn-danger", "Continue"); no.type = go.type = "button";
    no.onclick = () => close();
    go.onclick = () => {
      body.replaceChildren(el("p", "sheet-p", "Last step. Type DELETE to delete your account."));
      const i = el("input", "input"); i.autocomplete = "off"; i.setAttribute("aria-label", "Type DELETE"); i.setAttribute("autocapitalize", "characters");
      const fin = el("button", "btn btn-danger btn-wide", "Delete for good"); fin.type = "button"; fin.disabled = true;
      i.oninput = () => { fin.disabled = i.value.trim().toUpperCase() !== "DELETE"; };
      fin.onclick = async () => {
        fin.disabled = true;
        try{ await ctx.backend.deleteAccount(); }catch{ fin.disabled = false; toast("Couldn't delete it. Check your connection and try again."); return; }
        try{ for (const k of Object.keys(localStorage)) if (k.startsWith("es_")) localStorage.removeItem(k); }catch{}
        store.set("deleted", true); location.replace("/");
      };
      body.append(i, fin); i.focus();
    };
    row.append(no, go); body.append(row);
  } });
}
