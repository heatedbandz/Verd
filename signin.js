// Signing in, only ever offered after a verdict: "Save your streak so you keep it on every device." Downloaded the first
// time it's needed.
//
// Three steps: the month and year you were born (asked before Google, so nobody under 13 hands over an email), then
// Google, then your @name and picture. A guest who signs in keeps everything: Google is linked to the guest account,
// so today's vote, the streak and the friend code stay exactly as they are. A Google account that already has Verd
// (from another phone) is signed in to instead, and this browser's answers are added to it once.
import { el, store, toast, haptics, icon } from "./util.js";
import { openSheet } from "./sheet.js";
import { S, mine, saveVote, answeredDays, streakShown, ageOk, under13, guessCountry } from "./state.js";

// The 40 pictures, the same as the database's list (verd_private.avatars; tests/db-v2.test.mjs checks they match).
export const AVATARS = [["😀","Grinning face"],["😎","Sunglasses"],["🤠","Cowboy"],["🥳","Party face"],["😺","Cat face"],["🐶","Dog"],["🦊","Fox"],["🐼","Panda"],["🐸","Frog"],["🐵","Monkey"],
  ["🦁","Lion"],["🐯","Tiger"],["🐨","Koala"],["🐙","Octopus"],["🦄","Unicorn"],["🐝","Bee"],["🦋","Butterfly"],["🐢","Turtle"],["🐬","Dolphin"],["🌵","Cactus"],
  ["🌻","Sunflower"],["🌈","Rainbow"],["⭐","Star"],["🔥","Fire"],["⚡","Lightning"],["🌙","Moon"],["🌞","Sun"],["🍕","Pizza"],["🍩","Doughnut"],["🍉","Watermelon"],
  ["🥑","Avocado"],["🎧","Headphones"],["🎮","Game controller"],["🏀","Basketball"],["⚽","Soccer ball"],["🛹","Skateboard"],["🎸","Guitar"],["🚀","Rocket"],["💎","Gem"],["🎨","Paint palette"]];

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function ageSelects(){
  const m = el("select", "input"), y = el("select", "input");
  m.add(new Option("Month", "", true, true)); y.add(new Option("Year", "", true, true)); m.options[0].disabled = y.options[0].disabled = true;
  MONTHS.forEach((x, i) => m.add(new Option(x, String(i + 1).padStart(2, "0"))));
  for (let v = new Date().getFullYear(); v >= 1920; v--) y.add(new Option(String(v), String(v)));
  const b = /^(\d{4})-(\d{2})$/.exec(store.get("born", "")); if (b){ y.value = b[1]; m.value = b[2]; }
  return { m, y };
}
// The age answer on this browser. Under 13: state and city are cleared and no longer used.
export function saveBorn(v){ store.set("born", v); if (!ageOk()){ store.set("state", ""); store.set("city", ""); if (store.get("scope", "world") !== "world" && store.get("scope") !== "country") store.set("scope", "world"); } }

// why: "streak" (the save card), "me" (Me's guest banner), "post", "comment", "name".
// Measurement (Thread 3's metrics.js listens for these): no import, so this file never depends on it.
const metric = (name, props) => { try{ dispatchEvent(new CustomEvent("verd:metric", { detail: { name, props: props || {} } })); }catch{} };

export async function openSignIn(ctx, why = "me"){
  const b = ctx.backend;
  metric("signin_prompt_shown", { what: why });
  if (b.mode !== "live"){ toast("This copy of Verd isn't connected to its database, so there's nothing to sign in to."); return; }
  if (under13()) return youngSheet();
  const a = await ctx.account(true);
  if (a && a.real) return a.username ? toast("You're signed in as @" + a.username + ".") : nameSheet(ctx, a);
  const s = await b.authSettings();
  if (!(s && s.external && s.external.google)){ toast("Signing in isn't switched on yet. Your streak is safe on this browser."); return; }
  const born = /^(\d{4})-(\d{2})$/.test(store.get("born", ""));
  openSheet({ title: born ? "Save your streak" : "One question first", build(body, close, api){
    const step = born ? googleStep : ageStep;
    step(body, close, api);
  } });

  function ageStep(body, close, api){
    body.append(el("p", "sheet-p", "Pick the month and year you were born. It's never shown to anyone."));
    const { m, y } = ageSelects(), two = el("div", "opts");
    const lm = el("label", "field"), ly = el("label", "field"); lm.append(el("span", "field-l", "Month"), m); ly.append(el("span", "field-l", "Year"), y); two.append(lm, ly);
    const go = el("button", "btn btn-primary btn-wide", "Continue"); go.type = "button"; go.disabled = !(m.value && y.value);
    m.onchange = y.onchange = () => { go.disabled = !(m.value && y.value); };
    go.onclick = () => {
      saveBorn(y.value + "-" + m.value);
      if (!ageOk()){ close(true); youngSheet(); return; }
      api.el.querySelector(".sheet-title").textContent = "Save your streak";
      body.replaceChildren(); googleStep(body, close, api);
    };
    body.append(two, go); m.focus();
  }
  function googleStep(body){
    body.append(el("p", "sheet-p", "Sign in and these come with you to any phone or computer. Your name and email are never shown on Verd."));
    const keep = el("ul", "list"), row = (ic, text) => { const li = el("li", "item"); const f = el("span", "face"); f.innerHTML = icon(ic); li.append(f, el("span", "item-t", text)); keep.append(li); };
    const n = answeredDays(), st = streakShown();
    if (mine()) row("check", n > 1 ? "Your " + n + " answers, today's included" : "Today's answer");
    else if (n) row("check", "Your " + n + (n === 1 ? " answer" : " answers"));
    row("flame", st ? "Your " + st + "-day streak" : "Your streak, from your first answer");
    row("user", "Friends can find you by your @name");
    const go = el("button", "btn btn-google btn-wide"); go.type = "button"; go.innerHTML = icon("user") + "<span>Continue with Google</span>";
    go.onclick = async () => {
      go.disabled = true; go.querySelector("span").textContent = "Opening Google…";
      const u = b.user(); store.set("preSignIn", u ? u.id : null); store.set("afterSignIn", why);
      const r = await b.signIn();
      if (r === "away") return;
      go.disabled = false; go.querySelector("span").textContent = "Continue with Google";
      toast(r === "linking off" ? "Signing in isn't fully switched on yet. Try again later." : "Couldn't start signing in. Check your connection.");
    };
    const legal = el("p", "note", "Next, you pick your @name. You can change it later in Me. By continuing you agree to the ");
    const terms = el("a", "", "Terms"), priv = el("a", "", "Privacy policy"); terms.href = "/terms"; priv.href = "/privacy";
    legal.append(terms, ". How Verd uses what it keeps: ", priv, ".");
    body.append(keep, go, legal);
  }
}
// Back on the page with the Back button from Google: the button works again.
addEventListener("pageshow", e => { if (e.persisted) document.querySelectorAll(".btn-google").forEach(x => { x.disabled = false; }); });

function youngSheet(){
  openSheet({ title: "Accounts are for 13 and up", build(body, close){
    body.append(el("p", "sheet-p", "You can still answer every day and see every verdict. Your streak stays on this browser."));
    const ok = el("button", "btn btn-primary btn-wide", "Got it"); ok.type = "button"; ok.onclick = () => close(); body.append(ok);
  } });
}

// Back from Google ("ok" or "failed"). The age from the first step goes with the account. An account from another
// phone gets this browser's answers once (import_votes), and its own answers come here. Then the @name, if it has none.
export async function afterSignIn(ctx, back){
  const b = ctx.backend, why = store.get("afterSignIn", "me"), pre = store.get("preSignIn", null);
  store.set("afterSignIn", null); store.set("preSignIn", null);
  if (back !== "ok"){ toast("Signing in didn't finish. Try again."); return; }
  let a = await ctx.account(true);
  if (!a || !a.real){ toast("Signing in didn't finish. Try again."); return; }
  const born = /^(\d{4})-(\d{2})$/.exec(store.get("born", ""));
  if (!a.age_given && born) try{ await b.setBirth(+born[1], +born[2]); a = await ctx.account(true); }catch{}
  const u = b.user();
  if (u && pre && u.id !== pre){
    const items = Object.entries(S.myVotes).map(([d, v]) => ({ d, c: v.choice, cc: guessCountry() })).slice(-60);
    try{ await b.importVotes(items); }catch{}
  }
  await pullVotes(b);
  metric("signin_completed");
  dispatchEvent(new CustomEvent("verd:signedin", { detail: a }));
  if (a.age_given && !a.age_ok){ youngSheet(); return; }
  if (!a.username) return nameSheet(ctx, a, true);
  toast("You're @" + a.username + ". Your streak is saved.");
  if (why === "me") ctx.navigate("/me");
}
// The account's answers, for a browser that doesn't have them yet.
export async function pullVotes(b){
  try{
    let added = 0;
    for (const v of await b.myVotes() || []) if (v && v.d && !S.myVotes[v.d] && typeof v.c === "number"){ saveVote(v.d, { choice: v.c, t: Date.now() }); added++; if (v.d === S.todayKey) store.set("sent", S.todayKey); }
    if (added) document.dispatchEvent(new CustomEvent("verd:votes", { detail: added }));
  }catch{}
}

// Your @name and picture. Checked as you type (taken names get suggestions), saved in one go.
export function nameSheet(ctx, a, first){
  const b = ctx.backend, had = (a && a.username) || "";
  let name = had, status = had ? "free" : "idle", avatar = (a && a.avatar) || null, timer = 0, call = 0, busy = false, suggestions = [];
  openSheet({ title: had ? "Your @name" : "Pick your @name", sub: "How friends find and add you. Your real name and email are never shown.", build(body, close){
    const f = el("div", "field"), lab = el("label", "field-l", "Username"), input = el("input", "input"), st = el("p", "note"), chips = el("div", "row-actions");
    input.id = lab.htmlFor = "nameInput"; Object.assign(input, { type: "text", value: name, maxLength: 20, placeholder: "yourname", autocomplete: "off", spellcheck: false, enterKeyHint: "done" });
    input.setAttribute("autocapitalize", "none"); input.setAttribute("aria-describedby", "nameStatus"); st.id = "nameStatus"; st.setAttribute("aria-live", "polite");
    f.append(lab, input, st, chips);
    const pics = el("div", "field"), row = el("div", "emojis"); pics.append(el("span", "field-l", "Picture"), row);
    for (const [ch, label] of AVATARS){ const x = el("button", "chip", ch); x.type = "button"; x.setAttribute("aria-label", label); x.setAttribute("aria-pressed", String(avatar === ch));
      x.onclick = () => { avatar = avatar === ch ? null : ch; for (const y of row.children) y.setAttribute("aria-pressed", String(y.textContent === avatar)); }; row.append(x); }
    const done = el("button", "btn btn-primary btn-wide", "Done"); done.type = "button";
    const show = () => {
      st.className = "note" + (/bad|taken|blocked|error/.test(status) ? " err" : "");
      st.textContent = status === "idle" ? "3 to 20 letters, numbers or _." : status === "checking" ? "Checking…" : status === "free" ? "@" + name + (name === had ? " is yours." : " is free.")
        : status === "bad" ? "Use 3 to 20 letters, numbers or _, with at least one letter." : status === "blocked" ? "That one isn't allowed. Try another."
        : status === "taken" ? "@" + name + " isn't available." + (suggestions.length ? " Try one of these:" : "") : "Couldn't check that. Check your connection.";
      input.setAttribute("aria-invalid", /bad|taken|blocked/.test(status) ? "true" : "false");
      chips.replaceChildren(...(status === "taken" ? suggestions : []).map(n => { const c = el("button", "chip", "@" + n); c.type = "button"; c.onclick = () => { name = input.value = n; status = "free"; show(); }; return c; }));
      done.disabled = status !== "free" || busy;
    };
    input.oninput = () => {
      const n = input.value.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 20); if (input.value !== n) input.value = n;
      name = n; suggestions = []; clearTimeout(timer); const me = ++call;
      if (!n){ status = "idle"; return show(); }
      if (n.length < 3 || !/[a-z]/.test(n)){ status = "bad"; return show(); }
      if (n === had){ status = "free"; return show(); }
      status = "checking"; show();
      timer = setTimeout(async () => {
        let r = null; try{ r = await b.usernameCheck(n); }catch{}
        if (me !== call) return;
        status = !r ? "error" : r.ok ? "free" : r.why === "bad username" ? "bad" : r.why === "blocked words" ? "blocked" : "taken";
        suggestions = r && r.suggestions ? r.suggestions : []; show();
      }, 350);
    };
    input.onkeydown = e => { if (e.key === "Enter" && !done.disabled){ e.preventDefault(); done.click(); } };
    done.onclick = async () => {
      if (busy || status !== "free") return;
      busy = true; show();
      try{ if (name !== had) await b.setUsername(name); await b.setAvatar(avatar); }
      catch(e){
        busy = false; const m = (e && e.message) || "";
        status = /taken|not allowed/.test(m) ? "taken" : /blocked words/.test(m) ? "blocked" : "error"; show();
        if (status === "error") toast("Couldn't save that. Check your connection and try again.");
        return;
      }
      close(true); haptics.success();
      toast(!had ? "You're @" + name + ". Your streak is saved." : "Saved.");
      await ctx.account(true);
      dispatchEvent(new CustomEvent("verd:profile"));
      if (first) ctx.navigate("/me");
    };
    body.append(f, pics, done); show();
  } });
}
