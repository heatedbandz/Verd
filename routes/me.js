// Me: who you are on Verd, your opinion type, your numbers (only the ones you have), your week, and your friends.
// No zeros and no dashes: a number shows once there's something to count. A guest sees what signing in keeps, with
// the plain warning that clearing this browser loses it.
import { el, store, toast, icon, pluralize } from "../util.js";
import { sectionsFor } from "../router.js";
import { S, profileStats, recapData, streakShown, answeredDays, under13, dayKey, qFor, cleanName } from "../state.js";
import { facePhoto, setMyPhoto } from "../photos.js";

const TITLES = { night_owl: "Night owl", early_bird: "Early bird", hot_takes: "Hot takes", fence_sitter: "Fence sitter", devils_advocate: "Devil's advocate",
  optimist: "Optimist", realist: "Realist", question_asker: "Question asker" };
const TYPE_LINE = { "Rare thinker": "You often pick what few others pick.", "Free thinker": "You side with most people about half the time.", "Mainstream": "You usually pick what most people pick." };
const UNLOCK = 3;

let root = null, ctx = null, acct = null, friends = null, drawing = 0;
const on = () => root && root.isConnected && !root.closest("[hidden]");
const redraw = () => { if (on()) draw(); };
for (const e of ["verd:account", "verd:signedin", "verd:profile", "verd:votes", "verd:verdict"]) { addEventListener(e, redraw); document.addEventListener(e, redraw); }

export default {
  mount(r, c){ root = r; ctx = c; draw(); },
  update(r, c){ root = r; ctx = c; draw(); },
  unmount(){ root = null; }
};

async function draw(){
  const me = ++drawing, b = ctx.backend, live = b.mode === "live";
  acct = live && b.signedIn() ? await ctx.account() : null;
  if (me !== drawing || !root) return;
  const page = el("div", "page");
  const head = el("header", "page-head"); head.append(el("h1", "", "Me"));
  const gear = el("a", "icon-btn"); gear.href = "/settings"; gear.dataset.route = ""; gear.setAttribute("aria-label", "Settings"); gear.innerHTML = icon("gear");
  head.append(gear); page.append(head);
  // The things you go looking for, one tap each: they're off Today so the feed stays about people.
  const links = el("nav", "me-links"); links.setAttribute("aria-label", "More on Verd");
  // Friends live inside Me since 2026-12-07 (the bottom bar is Home, Explore, +, Me); past verdicts are in Explore.
  for (const [href, label, ic, f] of [["/friends", "Friends", "friends", "FEATURE_FRIENDS"], ["/friends?tab=people", "Find friends", "plus", "FEATURE_FRIENDS"]]){
    if (f && !ctx.flag(f)) continue;
    const a = el("a", "me-link"); a.href = href; a.dataset.route = ""; a.innerHTML = icon(ic); a.append(el("span", "", label)); links.append(a);
  }
  page.append(links);
  // With FEATURE_FRIENDS on, Thread 3's own Opinion type and Your stats cards (from the database) take the place of
  // these two, so Me never shows the same thing twice.
  const mine = !ctx.flag("FEATURE_FRIENDS");
  const parts = [
    { order: 10, render: profile },
    ...(mine ? [{ order: 20, render: opinionType }, { order: 30, render: numbers }] : []),
    { order: 35, render: week },
    { order: 38, render: postsGrid },
    { order: 40, render: friendsSection },
    ...sectionsFor("me")
  ].sort((x, y) => x.order - y.order);
  for (const p of parts){ const sec = el("section", "sec"); if (p.id) sec.id = p.id; try{ if (await p.render(sec, ctx) !== false && sec.childNodes.length) page.append(sec); }catch{} }
  const foot = el("a", "tlink-card"); foot.href = "/settings"; foot.dataset.route = "";
  foot.innerHTML = icon("gear") + "<span><b>Settings</b><small>Account, look, notifications, privacy, help and more</small></span>" + icon("right");
  // With Thread 3's cards still landing above it, the Settings row waits for them (or 4 seconds), so it never jumps.
  if (ctx.flag("FEATURE_FRIENDS") && ctx.backend.mode === "live" && ctx.backend.signedIn()){
    foot.hidden = true; const show = () => { foot.hidden = false; };
    addEventListener("verd:me-extras", show, { once: true }); setTimeout(show, 4000);
  }
  page.append(foot);
  if (me === drawing && root) root.replaceChildren(page);
}

// ---------- You ----------
function profile(sec){
  const real = !!(acct && acct.real), b = ctx.backend;
  const top = el("div", "prof"), face = el("span", "face face-lg");
  if (acct && acct.avatar) face.textContent = acct.avatar; else face.innerHTML = icon("user");
  face.setAttribute("aria-hidden", "true");
  if (real && acct.code) facePhoto(face, acct.code, b);
  const t = el("div", "prof-t");
  t.append(el("p", "prof-name", real && acct.username ? "@" + acct.username : real ? "Signed in" : "Guest"));
  t.append(el("p", "prof-sub", real ? "Signed in with Google" : b.mode === "live" ? "Playing as a guest" : "On this browser"));
  if (real && acct.bio) t.append(el("p", "prof-bio", acct.bio));
  if (real && acct.link){ const a = el("a", "prof-link", acct.link.replace(/^https?:\/\//, "").replace(/\/$/, "")); a.href = acct.link; a.target = "_blank"; a.rel = "noopener nofollow ugc"; t.append(a); }
  top.append(face, t); sec.append(top);
  // How many friends, as a number; tapping it shows the whole list.
  if (real && ctx.flag("FEATURE_FRIENDS")){
    const cnt = el("button", "prof-count"); cnt.type = "button"; cnt.hidden = true;
    t.append(cnt);
    b.myFriends().then(f => {
      const list = (f && f.friends) || [];
      cnt.replaceChildren(el("b", "", String(list.length)), el("span", "", list.length === 1 ? " friend" : " friends"));
      cnt.setAttribute("aria-label", pluralize(list.length, "friend", "friends") + ". Show the list");
      cnt.hidden = false; cnt.onclick = () => friendsList(list);
    }).catch(() => {});
  }
  if (b.mode !== "live") { sec.append(el("p", "", "This copy of Verd isn't connected to its database, so your answers stay on this browser.")); return; }
  if (!real && !under13()){
    const w = el("div", "warn");
    w.append(el("b", "", "Save your streak so you keep it on every device. "), "As a guest, clearing this browser or switching phones loses your " +
      (answeredDays() ? pluralize(answeredDays(), "answer", "answers") + " and your streak." : "streak."));
    const go = el("button", "btn btn-google btn-wide"); go.type = "button"; go.innerHTML = icon("user") + "<span>Continue with Google</span>"; go.onclick = () => ctx.signIn("me");
    sec.append(w, go, el("p", "note", "Your name and email are never shown on Verd."));
    return;
  }
  if (real && !acct.username){
    const go = el("button", "btn btn-primary btn-wide", "Get my @name"); go.type = "button";
    go.onclick = () => import("../signin.js").then(m => m.nameSheet(ctx, acct));
    sec.append(el("p", "", "Pick an @name so friends can find and add you."), go);
    return;
  }
  if (real){
    // Photo first (only you and your friends see it); the avatar builder is the backup for anyone who'd rather not.
    const row = el("div", "row-actions prof-acts");
    const file = el("input"); file.type = "file"; file.accept = "image/*"; file.hidden = true; file.id = "mePhoto";
    const ph = el("label", "btn btn-primary"); ph.htmlFor = file.id; ph.tabIndex = 0; ph.setAttribute("role", "button");
    ph.textContent = face.classList.contains("has-photo") ? "Change photo" : "Add a photo";
    ph.onkeydown = e => { if (e.key === "Enter" || e.key === " "){ e.preventDefault(); file.click(); } };
    file.onchange = async () => {
      const f0 = file.files[0]; file.value = ""; if (!f0) return;
      try{
        const url = await setMyPhoto(b, acct.code, f0);
        const img = el("img"); img.alt = ""; img.src = url; face.classList.add("has-photo"); face.replaceChildren(img); ph.textContent = "Change photo";
        toast("Photo saved. Only your friends see it.");
      }catch(e){ const m = (e && e.message) || ""; toast(/13 and older/.test(m) ? "Profile photos are for 13 and older." : /age needed/.test(m) ? "Add your birthday in Settings first." : "That photo didn't work. Try another."); }
    };
    const prof = el("button", "btn btn-ghost", acct.bio || acct.link ? "Edit bio and link" : "Add a bio and link");
    const more = el("button", "btn btn-ghost", "More");
    prof.type = more.type = "button";
    prof.onclick = () => editProfile();
    more.onclick = () => ctx.menu("Profile", [
      { label: "Name and emoji", sub: "Your @name and the emoji friends see", icon: "user", run: () => import("../signin.js").then(m => m.nameSheet(ctx, acct)) },
      ctx.flag("FEATURE_FRIENDS") && { label: "Avatar", sub: "Make one instead of a photo", icon: "style", run: avatarSheet },
      acct.username && { label: "My link", sub: "verd/@" + acct.username + ", for your bio", icon: "link", run: () => ctx.navigate("/@" + acct.username) }
    ]);
    row.append(ph, file, prof, more); sec.append(row);
  }
}
function avatarSheet(){
  import("../settings-look.js").then(m => m.styled.then(() => ctx.openSheet({ title: "Avatar", sub: "Shown next to your name when you have no photo.", build(body){
    const box = el("div"); body.append(box); m.renderAvatar(box, ctx);
  } }))).catch(() => toast("Couldn't open that. Check your connection."));
}
function editProfile(){
  ctx.openSheet({ title: "Bio and link", sub: "Only your friends see them, with your @name.", build(body, close){
    const bf = el("label", "field"), bio = el("textarea", "input"); bio.maxLength = 120; bio.rows = 2; bio.value = acct.bio || ""; bio.placeholder = "A line about you (up to 120 characters)";
    bf.append(el("span", "field-l", "Bio"), bio);
    const lf = el("label", "field"), link = el("input", "input"); link.type = "url"; link.maxLength = 100; link.value = acct.link || ""; link.placeholder = "yourlink.com"; link.autocapitalize = "off";
    lf.append(el("span", "field-l", "One link"), link);
    const err = el("p", "err"), go = el("button", "btn btn-primary btn-wide", "Save"); err.hidden = true; go.type = "button";
    go.onclick = async () => {
      go.disabled = true; err.hidden = true;
      try{
        await ctx.backend.setProfile(bio.value.trim(), null);
        if ((link.value.trim() || "") !== (acct.link || "")) await ctx.backend.rpc("set_profile_link", { link: link.value.trim() }, true);
        await ctx.account(true); close(); toast("Saved."); draw();
      }catch(e){
        go.disabled = false; err.hidden = false; const m = (e && e.message) || "";
        err.textContent = /look like a link/.test(m) ? "That doesn't look like a link. Try something like yourname.com." : /blocked|friendly/.test(m) ? "Keep it friendly: no slurs, contact details, links or threats." : "Couldn't save. Check your connection.";
      }
    };
    body.append(bf, lf, err, go);
  } });
}

// ---------- Your posts: a grid, newest first ----------
async function postsGrid(sec){
  if (!(acct && acct.real) || ctx.backend.mode !== "live") return false;
  let list = null;
  try{ list = await ctx.backend.rpc("my_posts", {}, true); }catch{ return false; }
  if (!list || !list.length) return false;
  const h = el("h2", "", "Your posts"); sec.append(h);
  const grid = el("div", "me-grid");
  // From an alert ("Sam and 2 others flamed your post"): /me?post=<id> opens that post.
  const want = new URLSearchParams(location.search).get("post");
  const { postAnswers, postCounts, shares: pcts } = await import("../core.js");
  for (const p of list){
    const tile = el("button", "me-tile" + (p.photos ? " has-photo" : "") + (p.kind === "advice" ? " is-advice" : "")); tile.type = "button";
    const k = postCounts(p), total = k.reduce((s, x) => s + x, 0);
    tile.append(el("span", "me-tile-q", p.body));
    const meta = el("span", "me-tile-m");
    if (p.photos) meta.insertAdjacentHTML("beforeend", icon("photo"));
    meta.append(el("span", "", p.kind === "advice" ? pluralize(p.comments, "reply", "replies") : pluralize(total, "answer", "answers")));
    tile.append(meta);
    tile.setAttribute("aria-label", p.body + ". " + meta.textContent);
    tile.onclick = () => ctx.openSheet({ title: p.kind === "advice" ? "Your advice post" : "Your post", build(body, close){
      body.append(el("p", "me-post-q", p.body));
      const labels = postAnswers(p), pc = pcts(k);
      if (labels.length && total){ const ul = el("ul", "me-post-r"); labels.forEach((l, i) => { const li = el("li"); li.append(el("span", "", l), el("b", "", pc[i] + "%")); ul.append(li); }); body.append(ul); }
      const where = { friends: "Friends", close: "Close friends", world: "World", country: "Your country", state: "Near me", city: "Near me" }[p.scope] || "";
      body.append(el("p", "note", [where, pluralize(total, "answer", "answers"), pluralize(p.likes || 0, "flame", "flames"), pluralize(p.comments || 0, "comment", "comments")].filter(Boolean).join(" · ")));
      const del = el("button", "btn btn-ghost btn-danger-text", "Delete post"); del.type = "button";
      del.onclick = async () => {
        const { confirmSheet } = await import("../sheet.js");
        if (!(await confirmSheet({ title: "Delete this post?", body: "It's gone for everyone, with its answers and comments.", yes: "Delete", danger: true }))) return;
        try{ await ctx.backend.rpc("delete_mine", { what: "post", iid: p.id }, true); close(); tile.remove(); toast("Deleted."); }catch{ toast("Couldn't delete it. Try again."); }
      };
      body.append(del);
    } });
    grid.append(tile);
    if (String(p.id) === want) setTimeout(() => tile.click(), 0);
  }
  sec.append(grid);
  if (want) history.replaceState(history.state, "", "/me");
}

// ---------- Your opinion type: unlocks after 3 answers with a known split ----------
function ring(n, of){
  const r = 36, c = 2 * Math.PI * r, k = Math.min(1, n / of);
  return '<svg viewBox="0 0 84 84" aria-hidden="true"><circle class="ring-bg" cx="42" cy="42" r="' + r + '"/><circle class="ring-fg" cx="42" cy="42" r="' + r +
    '" stroke-dasharray="' + c.toFixed(1) + '" stroke-dashoffset="' + (c * (1 - k)).toFixed(1) + '"/></svg>';
}
function opinionType(sec){
  const p = profileStats();
  sec.append(el("h2", "", "Your opinion type"));
  const box = el("div", "ring"); box.innerHTML = ring(p.typed, UNLOCK);
  const t = el("div", "ring-t");
  if (p.type){ t.append(el("b", "", p.type), el("span", "", TYPE_LINE[p.type])); }
  else {
    t.append(el("b", "", Math.min(p.typed, UNLOCK) + " of " + UNLOCK));
    t.append(el("span", "", "Answer " + UNLOCK + " days to unlock your opinion type. A day counts once 25 people have answered it."));
  }
  box.setAttribute("role", "img"); box.setAttribute("aria-label", p.type ? "Opinion type: " + p.type : Math.min(p.typed, UNLOCK) + " of " + UNLOCK + " days toward your opinion type");
  box.append(t); sec.append(box);
}

// ---------- Numbers: only the ones that exist ----------
function numbers(sec){
  const p = profileStats(), tiles = [], calm = document.documentElement.classList.contains("calm");
  const n = answeredDays(); if (n) tiles.push([String(n), n === 1 ? "day answered" : "days answered"]);
  const s = streakShown();
  if (!calm && s) tiles.push([String(s), "day streak"]);
  if (p.typed) tiles.push([Math.round(100 * p.maj / p.typed) + "%", "with the majority"]);
  if (!tiles.length){ sec.append(el("h2", "", "Your numbers"), el("p", "", "Answer today's question and your numbers start here.")); return; }
  sec.append(el("h2", "", "Your numbers"));
  const grid = el("div", "stats");
  for (const [v, l] of tiles){ const t = el("div", "stat"); t.append(el("b", "", v), el("span", "", l)); grid.append(t); }
  sec.append(grid);
}
function week(sec){
  const r = recapData(); if (!r || r.answered < 2) return false;
  sec.append(el("h2", "", "Your week"));
  const box = el("div", "recap"), row = (k, v) => { const d = el("div"); d.append(el("b", "", k), el("span", "", v)); box.append(d); };
  row("Answered", r.answered + " of 7 days");
  if (r.known) row("With the majority", r.maj + " of " + r.known);
  if (r.rarest != null){ const v = S.myVotes[dayKey(r.rarest)], q = qFor(r.rarest); row("Your rarest pick", q.answers[v.choice] + " (" + v.share + "%)"); }
  sec.append(box);
  const go = el("button", "btn btn-ghost btn-wide"); go.type = "button"; go.innerHTML = icon("share") + "<span>Share my week</span>";
  go.onclick = () => import("../share.js").then(m => m.shareWeek(ctx));
  sec.append(go);
}

// ---------- Friends ----------
// With FEATURE_FRIENDS on, Thread 3's Friends page has all of this; Me links there.
async function friendsSection(sec){
  const b = ctx.backend;
  sec.append(el("h2", "", "Friends"));
  if (ctx.flag("FEATURE_FRIENDS")){
    const a = el("a", "tlink-card"); a.href = "/friends?tab=people"; a.dataset.route = "";
    a.innerHTML = icon("friends") + "<span><b>Your friends</b><small>Requests, your list, adding people, blocks</small></span>" + icon("right");
    sec.append(a); return;
  }
  if (b.mode !== "live"){ sec.append(el("p", "", "Friends need Verd's database, which this copy isn't connected to.")); return; }
  sec.append(el("p", "", "See how often you and your friends agree. Friends see your answers only if you let them (Settings)."));
  const row = el("div", "row-actions"), inv = el("button", "btn btn-primary"), qr = el("button", "btn btn-ghost");
  inv.type = qr.type = "button"; inv.innerHTML = icon("share") + "<span>Invite a friend</span>"; qr.innerHTML = icon("qr") + "<span>QR code</span>";
  inv.onclick = () => withName(() => import("../share.js").then(m => m.shareInvite(ctx)));
  qr.onclick = () => withName(() => import("../share.js").then(m => m.showQR(ctx)));
  row.append(inv, qr); sec.append(row);
  // Add by @name
  const form = el("form", "field"), lab = el("label", "field-l", "Add a friend by @name"), wrap = el("div", "search"), input = el("input", "input"), out = el("div");
  input.id = lab.htmlFor = "findName"; Object.assign(input, { type: "search", placeholder: "@theirname", autocomplete: "off", spellcheck: false, enterKeyHint: "search" });
  input.setAttribute("autocapitalize", "none");
  wrap.innerHTML = icon("search"); wrap.append(input); form.append(lab, wrap, out);
  form.onsubmit = async e => {
    e.preventDefault(); const n = input.value.trim().replace(/^@/, "").toLowerCase(); out.replaceChildren();
    if (n.length < 3){ out.append(el("p", "err", "Type at least 3 letters of their @name.")); return; }
    try{
      await b.ensureSession();
      const r = await b.findUser(n);
      if (!r){ out.append(el("p", "note", "Nobody is called @" + n + ".")); return; }
      out.append(personRow(r, r.friends ? "Friends" : r.you_asked ? "Request sent" : r.they_asked ? "Wants to be friends" : (r.mutual_friends ? pluralize(r.mutual_friends, "friend", "friends") + " in common" : "On Verd"),
        r.friends || r.you_asked ? null : [r.they_asked ? "Accept" : "Add", () => add(r)]));
    }catch(err){ out.append(el("p", "err", /too many|slow down|lookups/.test((err && err.message) || "") ? "That's a lot of searches. Try again in a while." : "Couldn't search. Check your connection.")); }
  };
  sec.append(form);
  if (!b.signedIn()) return;
  try{ friends = await b.myFriends(); }catch{ friends = null; }
  if (!friends) return;
  if (friends.requests && friends.requests.length){
    sec.append(el("h3", "sec-h", "Requests"));
    const list = el("ul", "list");
    for (const r of friends.requests) list.append(personRow(r, r.invited ? "Joined with your invite" : r.mutual_friends ? pluralize(r.mutual_friends, "friend", "friends") + " in common" : "Wants to be friends",
      ["Accept", () => add(r)], ["Decline", () => decline(r)]));
    sec.append(list);
  }
  if (friends.friends && friends.friends.length){
    sec.append(el("h3", "sec-h", pluralize(friends.friends.length, "friend", "friends")));
    const list = el("ul", "list");
    for (const f of friends.friends) list.append(personRow(f, f.agree != null ? "You agree " + f.agree + "% of the time" : f.private ? "Keeps answers private" : f.shared ? "Agreement shows after 3 shared days" : "No days in common yet",
      ["More", () => friendMenu(f)]));
    sec.append(list);
  } else if (!(friends.requests || []).length) sec.append(el("p", "note", "No friends yet. Send your invite link: whoever joins with it is your friend straight away."));
  if (friends.sent && friends.sent.length) sec.append(el("p", "note", pluralize(friends.sent.length, "request", "requests") + " waiting for an answer."));
}
const who = p => p.username ? "@" + p.username : p.name || "A friend";
// Everyone you're friends with, in a sheet (the number on your profile opens it).
function friendsList(list){
  ctx.openSheet({ title: pluralize(list.length, "friend", "friends"), build(body, close){
    if (!list.length){ body.append(el("p", "sheet-p", "No friends yet. Send your invite link: whoever joins with it is your friend straight away.")); }
    const ul = el("ul", "list");
    for (const f of list) ul.append(personRow(f, f.agree != null ? "You agree " + f.agree + "% of the time" : f.private ? "Keeps answers private" : "Friends"));
    body.append(ul);
    const all = el("a", "btn btn-ghost btn-wide", "Add or manage friends"); all.href = "/friends?tab=people"; all.dataset.route = ""; all.onclick = () => close(true);
    body.append(all);
  } });
}
function personRow(p, sub, ...acts){
  const li = el("li", "item"), f = el("span", "face"); if (p.avatar) f.textContent = p.avatar; else f.innerHTML = icon("user"); f.setAttribute("aria-hidden", "true");
  facePhoto(f, p.code, ctx.backend);
  const t = el("span", "item-t"); t.append(el("b", "", who(p)), el("small", "", sub));
  li.append(f, t);
  for (const a of acts.filter(Boolean)){ const x = el("button", "btn " + (a[0] === "Accept" || a[0] === "Add" ? "btn-primary" : "btn-ghost"), a[0]); x.type = "button"; x.onclick = () => { x.disabled = true; a[1](); }; li.append(x); }
  return li;
}
async function add(p){
  try{ const r = await ctx.backend.addFriend(p.code); toast(r && r.status === "friends" ? "You and " + who(p) + " are friends now." : "Request sent to " + who(p) + "."); }
  catch(e){ toast(/blocked/.test((e && e.message) || "") ? "You can't add " + who(p) + "." : "Couldn't add them. Check your connection."); }
  draw();
}
async function decline(p){ try{ await ctx.backend.declineFriend(p.code); }catch{ toast("Couldn't do that. Try again."); } draw(); }
function friendMenu(f){
  ctx.menu(who(f), [
    { label: "Remove friend", icon: "close", run: async () => { if (!(await import("../sheet.js").then(m => m.confirmSheet({ title: "Remove " + who(f) + "?", body: "You stop seeing how often you agree. They aren't told.", yes: "Remove", danger: true })))) return;
      try{ await ctx.backend.removeFriend(f.code); toast("Removed."); }catch{ toast("Couldn't remove them. Try again."); } draw(); } },
    { label: "Block", icon: "flag", danger: true, run: async () => { if (!(await import("../sheet.js").then(m => m.confirmSheet({ title: "Block " + who(f) + "?", body: "They can't find you, add you or see anything of yours. They aren't told.", yes: "Block", danger: true })))) return;
      try{ await ctx.backend.block(f.code); toast("Blocked."); }catch{ toast("Couldn't block them. Try again."); } draw(); } },
    { label: "Report", icon: "flag", danger: true, run: () => reportPerson(f) }
  ]);
}
function reportPerson(f){
  ctx.openSheet({ title: "Report " + who(f), build(body, close){
    const t = el("textarea", "input"); t.rows = 3; t.maxLength = 400; t.placeholder = "What happened? (optional)"; t.setAttribute("aria-label", "What happened");
    const go = el("button", "btn btn-danger btn-wide", "Send report"); go.type = "button";
    go.onclick = async () => { go.disabled = true; try{ await ctx.backend.reportUser(f.code, t.value.trim()); close(); toast("Reported. A moderator will look at it."); }catch{ go.disabled = false; toast("Couldn't send it. Try again."); } };
    body.append(t, go);
  } });
}
// The name your friends see on an invite: asked here, the first time you invite, and never before.
function withName(then){
  if (cleanName(store.get("myName", "")) || (acct && acct.username)) return then();
  ctx.openSheet({ title: "What should your friend see?", sub: "Your first name, shown only to people you invite.", build(body, close){
    const i = el("input", "input"); i.type = "text"; i.maxLength = 24; i.autocomplete = "given-name"; i.placeholder = "First name"; i.setAttribute("aria-label", "Your first name");
    const row = el("div", "sheet-actions"), skip = el("button", "btn btn-ghost", "Skip"), go = el("button", "btn btn-primary", "Continue"); skip.type = go.type = "button";
    skip.onclick = () => { close(true); then(); };
    go.onclick = async () => {
      const n = cleanName(i.value); if (!n){ i.focus(); return; }
      store.set("myName", n); try{ await ctx.backend.ensureSession(); await ctx.backend.setName(n); }catch{}
      close(true); then();
    };
    row.append(skip, go); body.append(i, row);
  } });
}
