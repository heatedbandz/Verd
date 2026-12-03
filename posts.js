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

// A new post, on a page of its own (the whole screen): who sees it, the question, up to 2 photos, and its two answers.
// A real account, 13 or older (the database checks; signing in is offered when it says so). Photo posts go to friends
// only (the database's rule: only mutual friends who are signed in and 13+ ever see them), so adding a photo moves
// the post to Friends and says so. Photos are made small on the phone, and the database strips what's left of their
// metadata (where and when they were taken, the camera) before keeping them.
const WHO = { friends: ["Friends", "only your friends"], world: ["World", "everyone on Verd"], country: ["Country", "people in your country"],
  state: ["State", "people in your state"], city: ["City", "people in your city"] };
const MAX_PICS = 2;
export function compose(ctx, after, scope = "world"){
  if (!WHO[scope]) scope = "world";
  let pics = [], busy = false;
  ctx.openSheet({ title: "New post", cls: "sheet-page compose", build(body, close, api){
    const go = el("button", "btn btn-primary cp-go", "Post"); go.type = "button";
    api.el.querySelector(".sheet-head").append(go);

    // Who sees it: the same five as the feed's tabs.
    const who = el("div", "cp-who"); who.setAttribute("role", "group"); who.setAttribute("aria-label", "Who sees it");
    const whoNote = el("p", "cp-note");
    const paintWho = () => {
      who.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.scope === scope)));
      whoNote.textContent = pics.length && scope === "friends" ? "Photo posts go to your friends only." : "Seen by " + WHO[scope][1] + ".";
    };
    for (const k of Object.keys(WHO)){
      const b = el("button", "cp-chip", WHO[k][0]); b.type = "button"; b.dataset.scope = k;
      b.onclick = () => { if (pics.length && k !== "friends"){ toast("Photo posts go to friends only. Remove the photos to post to " + WHO[k][1] + "."); return; } scope = k; paintWho(); };
      who.append(b);
    }

    const t = el("textarea", "cp-text"); t.maxLength = 200; t.rows = 3; t.placeholder = "What do you want to ask?"; t.setAttribute("aria-label", "Your question");
    const count = el("span", "cp-count", "0/200");
    t.oninput = () => { count.textContent = t.value.length + "/200"; t.style.height = "auto"; t.style.height = t.scrollHeight + "px"; };

    const grid = el("div", "cp-pics");
    const two = el("div", "cp-answers"), a = el("input", "input"), bb = el("input", "input");
    a.maxLength = bb.maxLength = 30; a.placeholder = "Yes"; bb.placeholder = "No";
    a.setAttribute("aria-label", "First answer"); bb.setAttribute("aria-label", "Second answer");
    two.append(el("span", "cp-label", "Answers"), a, bb);
    const picNote = el("p", "cp-note");

    const file = el("input"); file.type = "file"; file.accept = "image/*"; file.multiple = true; file.hidden = true; file.id = "cp-file-" + Math.random().toString(36).slice(2, 7);
    const add = el("label", "btn btn-ghost cp-add"); add.htmlFor = file.id; add.innerHTML = icon("photo") + "<span>Photo</span>";
    add.tabIndex = 0; add.setAttribute("role", "button");
    add.onkeydown = e => { if (e.key === "Enter" || e.key === " "){ e.preventDefault(); file.click(); } };

    const paintPics = () => {
      grid.replaceChildren(); grid.hidden = !pics.length;
      pics.forEach((p, i) => {
        const f = el("figure", "cp-pic"), im = el("img"); im.src = "data:image/jpeg;base64," + p.b64; im.alt = "Photo " + (i + 1);
        const x = el("button", "icon-btn cp-pic-x"); x.type = "button"; x.innerHTML = icon("close"); x.setAttribute("aria-label", "Remove photo " + (i + 1));
        x.onclick = () => { pics.splice(i, 1); paintPics(); };
        f.append(im, x); grid.append(f);
      });
      grid.classList.toggle("two", pics.length === 2);
      two.hidden = !!pics.length;
      picNote.hidden = !pics.length;
      picNote.textContent = pics.length === 2 ? "Friends pick This one or That one." : "Friends answer Yes or No.";
      add.hidden = pics.length >= MAX_PICS;
      paintWho();
    };
    file.onchange = async () => {
      const files = [...file.files].slice(0, MAX_PICS - pics.length); file.value = "";
      if (!files.length) return;
      add.classList.add("is-busy");
      try{
        const { compressPhoto } = await import("./friends-data.js");
        for (const f of files){ try{ pics.push(await compressPhoto(f, 1080)); }catch{ toast("That photo didn't open. Try another."); } }
      }finally{ add.classList.remove("is-busy"); }
      if (pics.length) scope = "friends";
      paintPics();
    };

    const tools = el("div", "cp-tools"); tools.append(add, file, count);
    const err = el("p", "err"); err.hidden = true; err.setAttribute("role", "alert");
    const rules = el("p", "cp-rules", "Keep it friendly: no slurs, contact details, links or threats.");

    go.onclick = async () => {
      if (busy) return;
      const text = t.value.trim(); err.hidden = true;
      if (text.length < 4){ err.hidden = false; err.textContent = "Write your question first."; t.focus(); return; }
      busy = true; go.disabled = true; go.textContent = "Posting…";
      try{
        const p = myPlace(), photo = pics.length > 0;
        await ctx.backend.rpc("create_post", { body: text, color: 3, scope: photo ? "friends" : scope, cc: p.country || "XX", st: p.state || null, ci: p.city || null,
          opt_a: photo ? null : a.value.trim() || null, opt_b: photo ? null : bb.value.trim() || null, pics: photo ? pics.map(x => x.b64) : null }, true);
        close(); toast("Posted."); if (after) after();
      }catch(e){
        busy = false; go.disabled = false; go.textContent = "Post"; const m = (e && e.message) || "";
        if (/set your place/.test(m)){ close(true); ctx.navigate ? ctx.navigate("/settings#place") : (location.href = "/settings#place"); toast("Set your place first."); return; }
        if (/sign in|age needed|13 and older/.test(m)){ close(true); if (/13 and older/.test(m)) toast("Posting is for 13 and older."); else ctx.signIn("post"); return; }
        err.hidden = false;
        err.textContent = /blocked words/.test(m) ? "Keep it friendly: no slurs, contact details, links or threats." : /enough posts/.test(m) ? "That's the limit for today."
          : /enough photo posts/.test(m) ? "That's 3 photo posts today. Try again tomorrow." : /photos are off/.test(m) ? "Photo posts are paused right now. Remove the photos to post."
          : /bad photo|at most 2 photos/.test(m) ? "One of those photos didn't work. Try another." : /next public post in (\d+)/.test(m) ? "You can post to " + WHO[scope][1] + " again in " + /next public post in (\d+)/.exec(m)[1] + " minutes."
          : /two different/.test(m) ? "Make the two answers different." : /1 to 30/.test(m) ? "Keep each answer to 30 characters." : /closed/.test(m) ? "Posting is paused right now." : /wait a moment/.test(m) ? "Wait a moment before the next one." : "Couldn't post it. Check your connection and try again.";
      }
    };

    body.append(who, whoNote, t, grid, picNote, two, tools, err, rules);
    paintPics();
    setTimeout(() => t.focus({ preventScroll: true }), 0);
  } });
}
