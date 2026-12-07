// Someone's own link: /@name (2026-12-07, "an easy way for people to find you", for bios). Their @name, their emoji,
// how many friends you share, and Add friend. Nothing else of theirs: their answers, posts, bio and photo stay with
// their friends. Someone new to Verd also gets a line on what it is.
import { el, toast, pluralize } from "../util.js";
import { siteUrl } from "../api.js";
import { mine } from "../state.js";

let root = null, ctx = null, drawing = 0;
export default {
  mount(r, c){ root = r; ctx = c; draw(); },
  update(r, c){ root = r; ctx = c; draw(); },
  unmount(){ root = null; }
};

const clean = s => String(s || "").replace(/^@/, "").toLowerCase();
async function draw(){
  const me = ++drawing, name = clean(ctx.params && ctx.params[0]), b = ctx.backend;
  const page = el("div", "page person"), card = el("section", "sec pn-card");
  page.append(card);
  const face = el("span", "face face-lg pn-face", "?"); face.setAttribute("aria-hidden", "true");
  card.append(face, el("h1", "pn-name", "@" + name));
  const sub = el("p", "pn-sub", "Loading…"); card.append(sub);
  root.replaceChildren(page);
  if (!/^[a-z0-9_]{3,20}$/.test(name)){ sub.textContent = "That isn't an @name."; return; }
  if (!b || b.mode !== "live"){ sub.textContent = "This copy of Verd isn't connected to its database."; return; }
  let acct = null, p = null;
  try{
    await b.ensureSession();
    acct = await ctx.account().catch(() => null);
    if (acct && clean(acct.username) === name){ mineCard(card, sub, face, acct); return; }
    p = await b.rpc("find_user", { n: name }, true);
  }catch(e){ if (me === drawing) sub.textContent = /too many|slow down|lookups/i.test((e && e.message) || "") ? "Too many lookups for now. Try again in a while." : "Couldn't reach Verd. Check your connection."; return; }
  if (me !== drawing || !root) return;
  if (!p){ sub.textContent = "Nobody on Verd goes by @" + name + "."; whatIs(page); return; }
  if (p.avatar) face.textContent = p.avatar;
  if (p.name && p.friends) card.insertBefore(el("p", "pn-real", p.name), sub);
  sub.textContent = p.friends ? "You're friends." : p.mutual_friends ? pluralize(p.mutual_friends, "friend", "friends") + " in common" : "On Verd";
  const real = !!(acct && acct.real);
  if (!p.friends){
    const add = el("button", "btn btn-primary btn-wide", p.you_asked ? "Request sent" : p.they_asked ? "Add back" : "Add friend"); add.type = "button";
    add.disabled = !!p.you_asked;
    add.onclick = async () => {
      if (!real){ ctx.signIn("person"); return; }
      add.disabled = true;
      try{ await b.rpc("add_friend", { c: p.code }, true); add.textContent = p.they_asked ? "Friends" : "Request sent"; toast(p.they_asked ? "You're friends now." : "Request sent. You're friends once they add you back."); }
      catch(e){ add.disabled = false; toast(/sign in/.test((e && e.message) || "") ? "Sign in to add friends." : "Couldn't add them. Try again."); }
    };
    card.append(add);
    if (!real) card.append(el("p", "note", "Adding friends needs an account. It's free, and your name and email are never shown."));
  }
  if (!mine() && !real) whatIs(page);
}
function mineCard(card, sub, face, acct){
  if (acct.avatar) face.textContent = acct.avatar;
  sub.textContent = "This is your link. Put it in your bio so friends can find you.";
  const url = siteUrl() + "@" + acct.username;
  const copy = el("button", "btn btn-primary btn-wide", "Copy my link"); copy.type = "button";
  copy.onclick = () => import("../share.js").then(m => m.copyOrShow(url, "Link copied."));
  card.append(el("p", "pn-url", url.replace(/^https?:\/\//, "")), copy);
}
// For someone who's never used Verd: what it is, and today's question.
function whatIs(page){
  const s = el("section", "sec pn-what");
  s.append(el("h2", "", "What's Verd?"), el("p", "", "One question a day for everyone. Answer in one tap, then see where the world, your country and your friends land."));
  const go = el("a", "btn btn-ghost btn-wide", "Answer today's question"); go.href = "/"; go.dataset.route = "";
  const more = el("a", "btn btn-text", "More about Verd"); more.href = "/welcome"; more.dataset.route = "";
  s.append(go, more); page.append(s);
}
