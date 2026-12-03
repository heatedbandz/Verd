// The link page, /f/<token> (Thread 3; this file is named after its path so a build can preload it): a friend's ask
// opened from a link they sent, by anyone, with no account.
// Behind FEATURE_FRIENDS, code-split like every route.
//
// It shows the ask, takes one answer (and an optional first name, which only the asker sees), then the verdict so far,
// then one invitation to join, once. Reading needs nothing; answering makes the same quiet guest session Today's vote
// does, so nobody fills in a form to help a friend. The ask is only readable while its author keeps the link on and
// it's open; it's never indexed (index.html's robots rule for /f/, and the page sets noindex too).
import { loadCss } from "../load-css.js";
import { el, icon, store, toast, haptics } from "../util.js";
import { friendsData, KINDS, choiceLabels, verdictLine, timeLeft } from "../friends-data.js";
import { createOutbox } from "../outbox.js";
import { metric } from "../metrics.js";
import { flag } from "../flags.js";

const styled = loadCss(new URL("../friends.css", import.meta.url).href);
let root = null, ctx = null, F = null, view = null, tok = "", off = null, busy = false, early = null;

export default {
  // The ask is asked for while friends.css downloads, not after.
  async mount(r, c){ root = r; ctx = c; tok = ((c.params && c.params[0]) || "").toLowerCase(); noindex(true); early = askEarly(); await styled; await start(); },
  async update(r, c){ const t = ((c.params && c.params[0]) || "").toLowerCase(); ctx = c; if (t !== tok){ tok = t; await start(); } },
  unmount(){ if (off) off(); off = null; noindex(false); root = null; }
};
function noindex(on){
  let m = document.querySelector('meta[name="robots"][data-f]');
  if (on && !m){ m = document.createElement("meta"); m.name = "robots"; m.content = "noindex"; m.dataset.f = "1"; document.head.append(m); }
  if (!on && m) m.remove();
}
const say = e => { const m = (e && e.message) || "Something went wrong. Try again."; return m[0].toUpperCase() + m.slice(1).replace(/\.?$/, "."); };
const page = (...kids) => { const w = el("div", "fx fx-link"); w.append(...kids); root.replaceChildren(w); };
const card = (...kids) => { const c = el("section", "fx-card"); c.append(...kids.filter(Boolean)); return c; };
const btn = (label, cls, run) => { const b = el("button", "btn " + (cls || "btn-ghost"), label); b.type = "button"; if (run) b.onclick = run; return b; };
const home = () => { const a = el("a", "btn btn-primary", "See today's question"); a.href = "/"; a.dataset.route = ""; return a; };

const usable = () => /^[a-z0-9]{6,40}$/.test(tok) && ctx.backend && ctx.backend.mode === "live";
function askEarly(){
  if (!usable() || !flag("FEATURE_ASKS")) return null;
  F = friendsData(ctx.backend, createOutbox);
  const p = F.linkAsk(tok); p.catch(() => {});   // load() reports a failure
  return p;
}
async function start(){
  if (!root) return;
  if (!flag("FEATURE_ASKS")) return closed("Asks aren't on Verd anymore", "Verd is about what you think. Answer today's question and see where everyone lands.");
  page(card(el("div", "fx-skel"), el("div", "fx-skel")));
  if (!/^[a-z0-9]{6,40}$/.test(tok)) return closed("This link isn't complete", "Ask your friend to send it again.");
  if (!ctx.backend || ctx.backend.mode !== "live") return closed("This needs the live Verd", "Open the link on verd-nine.vercel.app.");
  if (!early) F = friendsData(ctx.backend, createOutbox);
  if (off) off();
  off = F.on(ev => {
    if (!ev.item || ev.item.key !== "link:" + tok) return;
    if (ev.type === "sent" && ev.ask){ view = ev.ask; draw(); }
    if (ev.type === "dropped"){ toast(say(ev.error)); busy = false; load(); }
  });
  await load();
}
async function load(){
  const asked = early; early = null;
  try{ view = await (asked || F.linkAsk(tok)); }
  catch{ return closed("Couldn't open this ask", "Check your connection, then try again.", btn("Try again", "btn-primary", start)); }
  if (!view) return closed("This ask is closed", "It ran out of time, or your friend turned its link off.");
  const waiting = (await F.outbox.list()).some(x => x.key === "link:" + tok);
  draw(waiting);
}
function closed(h, p, action){ page(card(el("h1", "fx-h2", h), el("p", "fx-p", p), action || home())); }

function draw(waiting){
  if (!root || !view) return;
  const k = KINDS[view.kind], head = el("div", "fx-who"), t = el("div");
  const f = el("span", "fx-face"); f.setAttribute("aria-hidden", "true"); f.textContent = (view.asker || "?").slice(0, 1).toUpperCase();
  t.append(el("b", "", view.asker + " asked you"), el("small", "", (view.open ? timeLeft(view.expires) : "Closed") + " · " + k.label));
  head.append(f, t);
  const kind = el("span", "fx-kind"); kind.innerHTML = icon(k.icon); kind.append(k.label);
  const body = card(head, kind, el("h1", "fx-q", view.body), view.context ? el("p", "fx-p", view.context) : null);
  if (view.answered || view.my_answer) body.append(verdict());
  else if (waiting) body.append(el("p", "fx-verdict", "Your answer is saved. It sends when you're back online."));
  else if (!view.open) body.append(el("p", "fx-verdict", "This ask has closed."));
  else body.append(answerBox());
  const parts = [body];
  if ((view.answered || view.my_answer) && !store.get("linkJoinShown", false)) parts.push(join());
  page(...parts, el("p", "fx-faint", "Only " + view.asker + " sees answers with names. Verd never shows this ask anywhere else."));
}

// One answer: the kind's choices, Rate my take's line, Advice's words, and an optional first name.
function answerBox(){
  const box = el("div", "fx-answer"), labels = view.kind === "advice" ? [] : choiceLabels(view);
  const name = el("input", "fx-input"); name.maxLength = 24; name.autocomplete = "given-name"; name.placeholder = "Your first name (optional)";
  name.setAttribute("aria-label", "Your first name, optional. Only " + view.asker + " sees it.");
  name.value = store.get("linkName", "") || "";
  const words = view.kind === "advice" ? el("textarea", "fx-text") : el("input", "fx-input");
  words.maxLength = 140; words.placeholder = view.kind === "advice" ? "Your advice, in a line or two" : "Add one line (optional)";
  words.setAttribute("aria-label", view.kind === "advice" ? "Your advice" : "Add one line");
  let choice = null;
  const go = btn("Send my answer", "btn-primary", () => send(choice, words.value.trim(), name.value.trim()));
  if (view.kind === "advice") go.disabled = true;
  words.oninput = () => { if (view.kind === "advice") go.disabled = !words.value.trim(); };
  if (labels.length){
    const opts = el("div", "fx-opts" + (labels.length === 3 ? " fx-3" : ""));
    labels.forEach((label, i) => {
      const o = view.options && view.options[i], b = el("button", "fx-opt" + (o && o.img ? " fx-photo-opt" : "")); b.type = "button";
      if (o && o.img){ photo(b, i); b.append(el("span", "", label)); b.setAttribute("aria-label", label); } else b.textContent = label;
      b.setAttribute("aria-pressed", "false");
      b.onclick = () => {
        haptics.light(); choice = i;
        opts.querySelectorAll(".fx-opt").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
        go.hidden = false; words.hidden = view.kind !== "rate";
      };
      opts.append(b);
    });
    box.append(opts);
    go.hidden = true; words.hidden = true;
  }
  box.append(words, name, go, el("p", "fx-faint", "Keep it kind. Your name is optional and only " + view.asker + " sees it."));
  return box;
}
let photos = null;
function photo(b, i){
  const img = el("img"); img.alt = ""; img.decoding = "async"; b.append(img);
  photos ||= ctx.backend.rpc("ask_photos", { t: tok }, false).catch(() => null);
  photos.then(ph => { const src = ph && ph[String(i)]; if (src){ img.onload = () => img.classList.add("in"); img.src = src; } });
}
async function send(c, words, nm){
  if (busy) return;
  if (view.kind !== "advice" && c == null) return;
  if (view.kind === "advice" && !words) return;
  busy = true;
  if (nm) store.set("linkName", nm);
  root.querySelectorAll("button,input,textarea").forEach(x => { x.disabled = true; });
  try{ await ctx.backend.ensureSession(); }catch{}
  view.my_answer = { choice: c, body: words || null };
  let went = false;
  try{ went = await F.linkAnswer(tok, c, words, nm); }catch(e){ toast(say(e)); }
  metric("friend_answer_guest", { kind: view.kind });
  busy = false;
  if (!went){ toast("Saved. It sends when you're back online."); draw(true); }
  // When it lands, the outbox hands back the verdict so far (F.on above).
}

// The verdict so far, as the asker's friends see it.
function verdict(){
  const box = el("div", "fx-verdict-box");
  if (view.kind === "advice" || !view.tally){ box.append(el("p", "fx-verdict", "Sent. " + verdictLine(view) + " so far.")); return box; }
  const labels = choiceLabels(view), n = view.tally.reduce((x, y) => x + y, 0) || 1, top = Math.max(...view.tally);
  const mine = view.my_answer && view.my_answer.choice, bars = el("div", "fx-bars");
  view.tally.forEach((k, i) => {
    const r = el("div", "fx-bar" + (mine === i ? " mine" : "") + (k === top && k ? " lead" : "")), fill = el("i");
    r.append(fill, el("span", "", labels[i] + (mine === i ? " · you" : "")), el("b", "", Math.round(100 * k / n) + "%"));
    requestAnimationFrame(() => requestAnimationFrame(() => fill.style.setProperty("--k", String(k / n))));
    bars.append(r);
  });
  box.append(el("p", "fx-label", "The verdict so far"), bars, el("p", "fx-verdict", verdictLine(view)));
  return box;
}

// Once, after the verdict: what Verd is, and a way in.
function join(){
  store.set("linkJoinShown", true);
  const c = card(el("h2", "fx-h2", "Get your own verdicts"),
    el("p", "fx-p", "Verd asks the whole world one question a day, and lets you ask your friends anything. Free, and it takes ten seconds."));
  const row = el("div", "fx-row fx-gap");
  row.append(btn("Join Verd", "btn-primary", () => { if (ctx.signIn) ctx.signIn("friend-link"); else ctx.navigate("/"); }), home());
  row.lastChild.className = "btn btn-ghost";
  c.append(row);
  return c;
}
