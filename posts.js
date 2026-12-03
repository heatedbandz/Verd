// People's questions to the world (posts): a yes-or-no question anyone 13+ with an account can ask, answered by anyone.
// Shown in the archive's second tab. Friends' posts never show here: they belong to Friends (Thread 3), and a
// stranger never sees them. The split shows once you've answered, like the daily question.
import { el, toast, icon, pluralize } from "./util.js";
import { myPlace } from "./state.js";

const placeArgs = p => ({ cc: p.country || "XX", st: p.state || null, ci: p.city || null });
const ago = t => { const m = Math.max(1, Math.round((Date.now() - t) / 60000)); return m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago"; };

// focus: a post's id from a shared link (/p/<id> sends people to /archive?tab=posts&p=<id>): that post is shown first.
export async function drawPosts(box, ctx, focus = null){
  const b = ctx.backend;
  box.replaceChildren();
  if (b.mode !== "live"){ box.append(el("p", "end", "This copy of Verd isn't connected to its database, so there are no posts.")); return; }
  const top = el("div", "row-actions"), ask = el("button", "btn btn-primary"); ask.type = "button"; ask.innerHTML = icon("plus") + "<span>Ask the world a yes-or-no question</span>";
  ask.onclick = () => compose(ctx, () => drawPosts(box, ctx)); top.append(ask); box.append(top);
  const ul = el("ol", "arc"); box.append(ul);
  ul.append(el("p", "note", "Loading…"));
  let posts = [];
  try{ posts = (await b.rpc("get_posts", placeArgs(myPlace()))) || []; }catch{ ul.replaceChildren(el("p", "end", "Couldn't load posts. Check your connection.")); return; }
  posts = posts.filter(p => p.scope !== "friends");   // never friends' posts here
  ul.replaceChildren();
  const want = focus && posts.find(p => String(p.id).replace(/^p/, "") === String(focus));
  if (focus && !want) box.insertBefore(el("p", "note", "That question isn't up anymore."), ul);
  if (want) posts = [want, ...posts.filter(p => p !== want)];
  if (!posts.length){ ul.append(el("p", "end", "No questions from people yet. Ask the first one.")); return; }
  for (const p of posts){ const li = card(p, ctx); if (p === want) li.classList.add("is-focus"); ul.append(li); }
}
function card(p, ctx){
  const li = el("li"), a = el("article", "arc-item");
  const yes = p.a || "Yes", no = p.b || "No";
  a.append(el("p", "arc-d", (p.scope === "world" ? "World" : "Near you") + " · " + ago(p.t) + (p.mine ? " · Yours" + (p.status && p.status !== "approved" ? " (" + (p.status === "pending" ? "waiting for review" : p.status) + ")" : "") : "")), el("p", "arc-q", p.body));
  const bars = el("div", "bars"); a.append(bars);
  const paint = () => {
    bars.replaceChildren();
    if (p.my_vote == null && !p.mine){
      const row = el("div", "opts");
      for (const [label, v] of [[yes, true], [no, false]]){
        const x = el("button", "btn btn-ghost", label); x.type = "button";
        x.onclick = async () => {
          row.querySelectorAll("button").forEach(z => { z.disabled = true; });
          try{ await ctx.backend.ensureSession(); const r = await ctx.backend.rpc("judge_post", { pid: +String(p.id).replace(/^p/, ""), yes: v, ...placeArgs(myPlace()) }, true);
            p.my_vote = v; p.yes = r.yes; p.no = r.no; p.total = r.yes + r.no; paint(); }
          catch(e){ row.querySelectorAll("button").forEach(z => { z.disabled = false; }); toast(/no such post/.test((e && e.message) || "") ? "That post isn't up anymore." : "Couldn't count that. Try again."); }
        };
        row.append(x);
      }
      bars.append(row, el("p", "arc-me", p.total ? pluralize(p.total, "answer", "answers") + " so far. Answer to see the split." : "Be the first to answer."));
      return;
    }
    const total = (p.yes || 0) + (p.no || 0);
    if (!total){ bars.append(el("p", "arc-v", "No answers yet.")); return; }
    for (const [label, k, cls] of [[yes, p.yes || 0, "ans-a"], [no, p.no || 0, "ans-b"]]){
      const bar = el("div", "bar " + cls), f = el("i"); f.style.transform = "scaleX(" + (k / Math.max(1, Math.max(p.yes || 0, p.no || 0))) + ")";
      bar.append(f, el("span", "", label + ((p.my_vote === true && cls === "ans-a") || (p.my_vote === false && cls === "ans-b") ? " · your pick" : "")), el("b", "", Math.round(100 * k / total) + "%"));
      bars.append(bar);
    }
    bars.append(el("p", "arc-v", pluralize(total, "answer", "answers") + (p.close ? " · This one is splitting people." : "")));
  };
  paint();
  if (p.scope === "world" && (!p.status || p.status === "approved")){
    const s = el("button", "btn btn-text", "Share"); s.type = "button";
    s.onclick = () => import("./share.js").then(m => m.sharePost(ctx, p));
    a.append(s);
  }
  if (!p.mine){
    const r = el("button", "btn btn-text", "Report"); r.type = "button";
    r.onclick = async () => { try{ await ctx.backend.ensureSession(); await ctx.backend.rpc("report_item", { what: "post", iid: +String(p.id).replace(/^p/, ""), ...placeArgs(myPlace()) }, true); li.remove(); toast("Reported. It's hidden for you."); }catch{ toast("Couldn't report it. Try again."); } };
    a.append(r);
  }
  li.append(a); return li;
}

// Ask the world: a real account, 13 or older (the database checks; signing in is offered when it says so).
const WHO = { world: ["Ask the world", "everyone on Verd"], friends: ["Ask your friends", "only your friends"], country: ["Ask your country", "people in your country"],
  state: ["Ask your state", "people in your state"], city: ["Ask your city", "people in your city"] };
export function compose(ctx, after, scope = "world"){
  if (!WHO[scope]) scope = "world";
  ctx.openSheet({ title: WHO[scope][0], sub: "A question for " + WHO[scope][1] + ". Keep it friendly: no slurs, contact details, links or threats.", build(body, close){
    const qf = el("label", "field"), t = el("textarea", "input"); t.maxLength = 200; t.rows = 3; t.placeholder = "Would you…?"; qf.append(el("span", "field-l", "Your question"), t);
    const two = el("div", "opts"), af = el("label", "field"), bf = el("label", "field"), a = el("input", "input"), bb = el("input", "input");
    a.maxLength = bb.maxLength = 30; a.placeholder = "Yes"; bb.placeholder = "No";
    af.append(el("span", "field-l", "First answer"), a); bf.append(el("span", "field-l", "Second answer"), bb); two.append(af, bf);
    const err = el("p", "err"), go = el("button", "btn btn-primary btn-wide", "Post"); err.hidden = true; go.type = "button";
    go.onclick = async () => {
      const text = t.value.trim(); err.hidden = true;
      if (text.length < 4){ err.hidden = false; err.textContent = "Write your question first."; return; }
      go.disabled = true;
      try{
        const p = myPlace();
        await ctx.backend.rpc("create_post", { body: text, color: Math.floor(Math.random() * 8), scope, cc: p.country || "XX", st: p.state || null, ci: p.city || null,
          opt_a: a.value.trim() || null, opt_b: bb.value.trim() || null, pics: null }, true);
        close(); toast("Posted."); if (after) after();
      }catch(e){
        go.disabled = false; const m = (e && e.message) || "";
        if (/set your place/.test(m)){ close(true); ctx.navigate ? ctx.navigate("/settings#place") : (location.href = "/settings#place"); toast("Set your place first."); return; }
        if (/sign in|age needed|13 and older/.test(m)){ close(true); if (/13 and older/.test(m)) toast("Posting is for 13 and older."); else ctx.signIn("post"); return; }
        err.hidden = false;
        err.textContent = /blocked words/.test(m) ? "Keep it friendly: no slurs, contact details, links or threats." : /enough posts/.test(m) ? "That's the limit for today." : /next public post in (\d+)/.test(m) ? "You can post to the world again in " + /next public post in (\d+)/.exec(m)[1] + " minutes."
          : /two different/.test(m) ? "Make the two answers different." : /1 to 30/.test(m) ? "Keep each answer to 30 characters." : /closed/.test(m) ? "Posting is paused right now." : /wait a moment/.test(m) ? "Wait a moment before the next one." : "Couldn't post it. Check your connection and try again.";
      }
    };
    body.append(qf, two, err, go);
  } });
}
