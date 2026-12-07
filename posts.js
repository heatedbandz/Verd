// People's questions to the world (posts): a yes-or-no question anyone 13+ with an account can ask, answered by anyone.
// Shown in the archive's second tab. Friends' posts never show here: they belong to Friends (Thread 3), and a
// stranger never sees them. The split shows once you've answered, like the daily question.
import { el, toast, icon, pluralize, store } from "./util.js";
import { myPlace } from "./state.js";
import { postAnswers, postCounts, pickIndex, shares } from "./core.js";

const placeArgs = p => ({ cc: p.country || "XX", st: p.state || null, ci: p.city || null });
const ago = t => { const m = Math.max(1, Math.round((Date.now() - t) / 60000)); return m < 60 ? m + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago"; };

// focus: a post's id from a shared link (/p/<id> sends people to /archive?tab=posts&p=<id>): that post is shown first.
export async function drawPosts(box, ctx, focus = null){
  const b = ctx.backend;
  box.replaceChildren();
  if (b.mode !== "live"){ box.append(el("p", "end", "This copy of Verd isn't connected to its database, so there are no posts.")); return; }
  const top = el("div", "row-actions"), ask = el("button", "btn btn-primary"); ask.type = "button"; ask.innerHTML = icon("plus") + "<span>Ask the world a question</span>";
  ask.onclick = () => compose(ctx, () => drawPosts(box, ctx)); top.append(ask); box.append(top);
  const ul = el("ol", "arc"); box.append(ul);
  ul.append(el("p", "note", "Loading…"));
  let posts = [];
  try{ posts = (await b.rpc("get_posts", placeArgs(myPlace()))) || []; }catch{ ul.replaceChildren(el("p", "end", "Couldn't load posts. Check your connection.")); return; }
  posts = posts.filter(p => p.scope !== "friends");   // never friends' posts here
  ul.replaceChildren();
  const want = focus && posts.find(p => String(p.id).replace(/^p/, "") === String(focus));
  if (focus && !want) box.insertBefore(el("p", "note", "That question isn't up anymore."), ul);
  // Someone who came by a shared link and has never used Verd: one line on what it is.
  if (focus && !Object.keys(store.get("myVotes", {}) || {}).length){
    const w = el("a", "tlink-card"); w.href = "/welcome"; w.dataset.route = "";
    w.innerHTML = icon("info") + "<span><b>New to Verd?</b><small>One question a day, and where everyone lands. See how it works.</small></span>" + icon("right");
    box.insertBefore(w, top);
  }
  if (want) posts = [want, ...posts.filter(p => p !== want)];
  if (!posts.length){ ul.append(el("p", "end", "No questions from people yet. Ask the first one.")); return; }
  for (const p of posts){ const li = card(p, ctx); if (p === want) li.classList.add("is-focus"); ul.append(li); }
}
function card(p, ctx){
  const li = el("li"), a = el("article", "arc-item");
  const labels = postAnswers(p);
  a.append(el("p", "arc-d", (p.scope === "world" ? "World" : "Near you") + " · " + ago(p.t) + (p.edited ? " · edited" : "") + (p.mine ? " · Yours" + (p.status && p.status !== "approved" ? " (" + (p.status === "pending" ? "waiting for review" : p.status) + ")" : "") : "")), el("p", "arc-q", p.body));
  const bars = el("div", "bars"); a.append(bars);
  const paint = () => {
    bars.replaceChildren();
    if (p.my_vote == null && !p.mine){
      const row = el("div", "opts");
      labels.forEach((label, i) => {
        const x = el("button", "btn btn-ghost", label); x.type = "button";
        x.onclick = async () => {
          row.querySelectorAll("button").forEach(z => { z.disabled = true; });
          try{
            await ctx.backend.ensureSession();
            const id = +String(p.id).replace(/^p/, "");
            if (labels.length === 2){ const r = await ctx.backend.rpc("judge_post", { pid: id, yes: i === 0, ...placeArgs(myPlace()) }, true); p.my_vote = i === 0; p.yes = r.yes; p.no = r.no; p.counts = null; }
            else { const r = await ctx.backend.rpc("vote_post", { pid: id, choice: i, ...placeArgs(myPlace()) }, true); p.my_vote = r.my_vote; p.counts = r.counts; }
            paint();
          }catch(e){ row.querySelectorAll("button").forEach(z => { z.disabled = false; }); toast(/no such post/.test((e && e.message) || "") ? "That post isn't up anymore." : "Couldn't count that. Try again."); }
        };
        row.append(x);
      });
      bars.append(row, el("p", "arc-me", p.total ? pluralize(p.total, "answer", "answers") + " so far. Answer to see the split." : "Be the first to answer."));
      return;
    }
    const k = postCounts(p), total = k.reduce((s, x) => s + x, 0), top = Math.max(1, ...k), pc = shares(k), mine = pickIndex(p.my_vote);
    if (!total){ bars.append(el("p", "arc-v", "No answers yet.")); return; }
    labels.forEach((label, i) => {
      const bar = el("div", "bar " + (i % 2 ? "ans-b" : "ans-a")), f = el("i"); f.style.transform = "scaleX(" + (k[i] / top) + ")";
      bar.append(f, el("span", "", label + (mine === i ? " · your pick" : "")), el("b", "", pc[i] + "%"));
      bars.append(bar);
    });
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

// A new post, on a page of its own (the whole screen): who sees it (Friends or Everyone, and for Everyone how far),
// the question, up to 2 photos, and its answers: none for Yes or No, or 2 to 4 of your own (a poll). "Ask my friends
// for advice" makes it a friends-only post that friends answer in the comments. What you type is kept as a draft on
// this phone until it's posted, so closing the page never loses it.
// A real account, 13 or older (the database checks; signing in is offered when it says so). Photo posts go to friends
// only (the database's rule: only mutual friends who are signed in and 13+ ever see them), so adding a photo moves
// the post to Friends and says so. Photos are made small on the phone, and the database strips what's left of their
// metadata (where and when they were taken, the camera) before keeping them.
const WHO = { friends: ["Friends", "only your friends"], close: ["Close friends", "only your close friends"], world: ["World", "everyone on Verd"],
  country: ["Country", "people in your country"], state: ["Near me", "people near you"] };
const toFriends = k => k === "friends" || k === "close";
const MAX_PICS = 2, MAX_OPTS = 4;
export const DRAFT_KEY = "postDraft";
export function compose(ctx, after, scope = "world"){
  if (scope === "city") scope = "state";
  if (!WHO[scope]) scope = "world";
  const draft = store.get(DRAFT_KEY, null);
  let pics = [], busy = false, advice = false, far = toFriends(scope) ? "world" : scope, closeCount = null;
  let opts = ["", ""];
  if (draft && draft.text){
    scope = WHO[draft.scope] ? draft.scope : scope; advice = !!draft.advice;
    if (!toFriends(scope)) far = scope;
    if (Array.isArray(draft.opts) && draft.opts.length >= 2) opts = draft.opts.slice(0, MAX_OPTS).map(x => String(x || "").slice(0, 30));
  }
  ctx.openSheet({ title: "New post", cls: "sheet-page compose", build(body, close, api){
    const go = el("button", "btn btn-primary cp-go", "Post"); go.type = "button";
    api.el.querySelector(".sheet-head").append(go);

    // Who sees it: Friends or Everyone first, then for Everyone, how far (the feed's other tabs).
    const who = el("div", "cp-who"); who.setAttribute("role", "group"); who.setAttribute("aria-label", "Who sees it");
    const farRow = el("div", "cp-who cp-far"); farRow.setAttribute("role", "group"); farRow.setAttribute("aria-label", "How far");
    const whoNote = el("p", "cp-note");
    const adv = el("button", "cp-chip cp-adv", "Ask my friends for advice"); adv.type = "button";
    const save = () => store.set(DRAFT_KEY, t.value.trim() ? { text: t.value, opts, scope, advice } : null);
    const paintWho = () => {
      const fr = toFriends(scope);
      who.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.who === (scope === "close" ? "close" : fr ? "friends" : "everyone"))));
      farRow.hidden = fr;
      farRow.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.scope === scope)));
      adv.setAttribute("aria-pressed", String(advice));
      whoNote.textContent = scope === "close" && closeCount === 0 ? "Nobody's on your close friends yet. Pick them in Friends, then post."
        : advice ? "Only " + (scope === "close" ? "your close friends" : "your friends") + " see it. They answer in the comments."
        : pics.length && fr ? "Photo posts go to " + WHO[scope][1] + "." : "Seen by " + WHO[scope][1] + ".";
      t.placeholder = advice ? "What do you want advice on?" : "What do you want to ask?";
      paintOpts();
    };
    for (const [k, label] of [["friends", "Friends"], ["close", "Close friends"], ["everyone", "Everyone"]]){
      const b = el("button", "cp-chip", label); b.type = "button"; b.dataset.who = k;
      b.onclick = () => {
        if (k === "everyone" && pics.length){ toast("Photo posts go to friends only. Remove the photos to post to everyone."); return; }
        if (k === "everyone" && advice) advice = false;
        scope = k === "everyone" ? far : k; paintWho(); save();
        if (k === "close" && closeCount == null) ctx.backend.rpc("my_close_friends", {}, true).then(l => { closeCount = (l || []).length; paintWho(); }).catch(() => {});
      };
      who.append(b);
    }
    for (const k of ["world", "country", "state"]){
      const b = el("button", "cp-chip", WHO[k][0]); b.type = "button"; b.dataset.scope = k;
      b.onclick = () => { far = scope = k; paintWho(); save(); };
      farRow.append(b);
    }
    adv.onclick = () => { advice = !advice; if (advice && !toFriends(scope)) scope = "friends"; paintWho(); save(); };

    const t = el("textarea", "cp-text"); t.maxLength = 200; t.rows = 3; t.setAttribute("aria-label", "Your question");
    const count = el("span", "cp-count", "0/200");
    const grow = () => { count.textContent = t.value.length + "/200"; t.style.height = "auto"; t.style.height = t.scrollHeight + "px"; };
    t.oninput = () => { grow(); save(); };
    if (draft && draft.text) t.value = String(draft.text).slice(0, 200);

    const grid = el("div", "cp-pics");
    // Answers: two boxes (left empty, the post is Yes or No), and up to two more for a poll.
    const answers = el("div", "cp-answers");
    const more = el("button", "btn btn-text cp-more", "+ Add an answer"); more.type = "button";
    more.onclick = () => { if (opts.length < MAX_OPTS){ opts.push(""); paintOpts(); answers.querySelectorAll("input")[opts.length - 1].focus(); save(); } };
    function paintOpts(){
      answers.replaceChildren(el("span", "cp-label", "Answers"));
      opts.forEach((v, i) => {
        const wrap = el("div", "cp-opt"), inp = el("input", "input");
        inp.maxLength = 30; inp.value = v; inp.placeholder = i === 0 ? "Yes" : i === 1 ? "No" : "Answer " + (i + 1);
        inp.setAttribute("aria-label", ["First", "Second", "Third", "Fourth"][i] + " answer");
        inp.oninput = () => { opts[i] = inp.value; save(); };
        wrap.append(inp);
        if (i >= 2){
          const x = el("button", "icon-btn cp-opt-x"); x.type = "button"; x.innerHTML = icon("close"); x.setAttribute("aria-label", "Remove answer " + (i + 1));
          x.onclick = () => { opts.splice(i, 1); paintOpts(); save(); };
          wrap.append(x);
        }
        answers.append(wrap);
      });
      more.hidden = opts.length >= MAX_OPTS;
      answers.append(more);
      answers.hidden = advice || !!pics.length;
    }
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
      picNote.hidden = !pics.length || advice;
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
      if (pics.length && !toFriends(scope)) scope = "friends";
      paintPics();
    };

    const tools = el("div", "cp-tools"); tools.append(add, file, count);
    const err = el("p", "err"); err.hidden = true; err.setAttribute("role", "alert");
    const rules = el("p", "cp-rules", "Keep it friendly: no slurs, contact details, links or threats.");
    const back = el("p", "cp-note cp-draft"); back.hidden = !(draft && draft.text);
    if (!back.hidden){
      back.append(el("span", "", "Your draft is back. "));
      const clear = el("button", "btn btn-text", "Start over"); clear.type = "button";
      clear.onclick = () => { store.set(DRAFT_KEY, null); t.value = ""; opts = ["", ""]; advice = false; back.hidden = true; grow(); paintWho(); t.focus(); };
      back.append(clear);
    }

    go.onclick = async () => {
      if (busy) return;
      const text = t.value.trim(); err.hidden = true;
      if (text.length < 4){ err.hidden = false; err.textContent = advice ? "Write what you want advice on first." : "Write your question first."; t.focus(); return; }
      const photo = pics.length > 0, filled = photo || advice ? [] : opts.map(x => x.trim()).filter(Boolean);
      if (filled.length === 1){ err.hidden = false; err.textContent = "Fill in at least two answers, or leave them empty for Yes or No."; return; }
      if (new Set(filled.map(x => x.toLowerCase())).size !== filled.length){ err.hidden = false; err.textContent = "Make the answers different."; return; }
      busy = true; go.disabled = true; go.textContent = "Posting…";
      try{
        const p = myPlace();
        await ctx.backend.rpc("create_post_v2", { body: text, scope: (photo || advice) && !toFriends(scope) ? "friends" : scope, cc: p.country || "XX", st: p.state || null, ci: p.city || null,
          opts: filled.length ? filled : null, kind: advice ? "advice" : "post", pics: photo ? pics.map(x => x.b64) : null }, true);
        store.set(DRAFT_KEY, null);
        close(); toast(advice ? "Asked. Your friends answer in the comments." : "Posted."); if (after) after();
      }catch(e){
        busy = false; go.disabled = false; go.textContent = "Post"; const m = (e && e.message) || "";
        if (/set your place/.test(m)){ close(true); ctx.navigate ? ctx.navigate("/settings#place") : (location.href = "/settings#place"); toast("Set your place first. Your draft is saved."); return; }
        if (/sign in|age needed|13 and older/.test(m)){ close(true); if (/13 and older/.test(m)) toast("Posting is for 13 and older."); else ctx.signIn("post"); return; }
        err.hidden = false;
        err.textContent = /blocked words/.test(m) ? "Keep it friendly: no slurs, contact details, links or threats." : /enough posts/.test(m) ? "That's the limit for today."
          : /enough photo posts/.test(m) ? "That's 3 photo posts today. Try again tomorrow." : /photos are off/.test(m) ? "Photo posts are paused right now. Remove the photos to post."
          : /bad photo|at most 2 photos/.test(m) ? "One of those photos didn't work. Try another." : /next public post in (\d+)/.test(m) ? "You can post to " + WHO[scope][1] + " again in " + /next public post in (\d+)/.exec(m)[1] + " minutes. Your draft is saved."
          : /different/.test(m) ? "Make the answers different." : /2 to 4 answers/.test(m) ? "Give 2 to 4 answers, or none for Yes or No." : /1 to 30/.test(m) ? "Keep each answer to 30 characters."
          : /closed/.test(m) ? "Posting is paused right now." : /wait a moment/.test(m) ? "Wait a moment before the next one." : "Couldn't post it. Check your connection and try again.";
      }
    };

    body.append(back, who, farRow, adv, whoNote, t, grid, picNote, answers, tools, err, rules);
    grow(); paintPics();
    setTimeout(() => t.focus({ preventScroll: true }), 0);
  } });
}
