// Welcome: what Verd is, for someone who arrived from a shared link and has never used it (2026-12-07, "helps a shared
// link turn into a sign-up"). Plain words, one button to answer today's question with no account, one to sign in.
import { el, store } from "../util.js";

let root = null, ctx = null;
export default {
  mount(r, c){ root = r; ctx = c; draw(); },
  update(r, c){ root = r; ctx = c; draw(); },
  unmount(){ root = null; }
};

function draw(){
  const page = el("div", "page welcome");
  page.append(el("p", "wl-brand", "Verd"), el("h1", "wl-h", "One question a day. See where everyone lands."));
  const ul = el("ul", "wl-list");
  for (const [b, t] of [
    ["Answer in one tap.", "No account needed for today's question."],
    ["See the split.", "The world, your country and people near you."],
    ["Bring your friends.", "See how often you agree, post your own questions and ask them for advice."]
  ]){ const li = el("li"); li.append(el("b", "", b), " ", t); ul.append(li); }
  const go = el("a", "btn btn-primary btn-wide", "Answer today's question"); go.href = "/"; go.dataset.route = "";
  page.append(ul, go);
  const b = ctx.backend;
  const acct = store.get("acct", null);
  if (b && b.mode === "live" && !(b.signedIn() && acct && acct.real)){
    const s = el("button", "btn btn-ghost btn-wide", "Continue with Google"); s.type = "button";
    s.onclick = () => ctx.signIn("welcome");
    page.append(s, el("p", "note", "Your name and email are never shown on Verd."));
  }
  root.replaceChildren(page);
}
