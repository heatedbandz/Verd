// Ask the world: anyone suggests a question, people who've answered 3 daily questions upvote, and at midnight in Los
// Angeles the most upvoted one (with enough upvotes) becomes the next day's question, credited to its asker.
// /queue?ask=1 opens straight on the form. The list pages in by cursor, and the next page is fetched when you're 70%
// of the way down.
import { el, toast, icon, pluralize } from "../util.js";
import { S, nextAt, TOPICS, answeredDays, topicName } from "../state.js";
import { countdown } from "../core.js";
import { queueRow, refreshQueue } from "../today.js";

let root = null, ctx = null, meta = null, items = [], cursor = null, more = true, loading = false, io = null, mineList = [];

export default {
  mount(r, c){ root = r; ctx = c; draw(); },
  update(r, c){ root = r; ctx = c; if (new URLSearchParams(location.search).get("ask") === "1") ask(); },
  unmount(){ if (io) io.disconnect(); root = null; }
};

function draw(){
  const b = ctx.backend, page = el("div", "page"), head = el("header", "page-head");
  head.append(el("h1", "", "Ask the world")); page.append(head);
  const intro = el("section", "sec");
  intro.append(el("p", "", "Suggest a question for everyone. The most upvoted one with enough upvotes becomes tomorrow's daily question, with your @name on it."));
  const go = el("button", "btn btn-primary btn-wide"); go.type = "button"; go.innerHTML = icon("plus") + "<span>Suggest a question</span>"; go.onclick = ask;
  intro.append(go); page.append(intro);
  const mineBox = el("section", "sec"); mineBox.hidden = true; page.append(mineBox);
  const listSec = el("section", "sec"), h = el("h2", "", "Up for tomorrow"), sub = el("p"), ol = el("ol", "qlist"), sentinel = el("div"), end = el("p", "end");
  listSec.append(h, sub, ol, sentinel, end); page.append(listSec);
  root.replaceChildren(page);
  if (b.mode !== "live"){ sub.textContent = "This copy of Verd isn't connected to its database, so there's no queue to show."; go.disabled = true; return; }
  items = []; cursor = null; more = true;
  const paintMeta = () => {
    if (!meta) return;
    sub.textContent = "Picked in " + countdown(nextAt(S.today) - Date.now()) + ". Needs at least " + pluralize(meta.min_upvotes, "upvote", "upvotes") + ". " +
      (meta.can_upvote ? "Upvote the ones you want to answer." : "Answer " + meta.voter_days + " daily questions to upvote (you've answered " + Math.max(meta.my_days || 0, answeredDays()) + ").");
  };
  const load = async () => {
    if (loading || !more) return; loading = true;
    if (!items.length) end.textContent = "Loading…";
    try{
      const r = await b.queue.list(20, cursor); meta = r; paintMeta();
      const got = r.items || []; items.push(...got);
      for (const it of got) ol.append(withReport(queueRow(it, meta, refreshQueue), it));
      const last = got[got.length - 1]; cursor = last ? { upvotes: last.upvotes, id: last.id } : cursor; more = got.length >= 20;
      end.textContent = !items.length ? "Nobody has asked yet. Be the first." : more ? "" : items.length > 3 ? "That's the whole queue." : "";
    }catch{ end.textContent = "Couldn't load the queue. Check your connection."; }
    loading = false;
  };
  if (io) io.disconnect();
  io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) load(); }, { rootMargin: "0px 0px 70% 0px" });
  io.observe(sentinel);
  load();
  drawMine(mineBox);
  if (new URLSearchParams(location.search).get("ask") === "1") ask();
}
function withReport(li, it){
  if (it.mine) return li;
  const r = el("button", "icon-btn"); r.type = "button"; r.setAttribute("aria-label", "Report: " + it.text); r.innerHTML = icon("flag");
  r.onclick = () => ctx.report("queue", it.id, it.text).then(sent => { if (sent) li.remove(); });
  li.append(r); return li;
}
// Your own questions: where each stands, and Take back for one still waiting.
async function drawMine(box){
  const b = ctx.backend; if (!b.signedIn()) return;
  try{ mineList = await b.queue.mine() || []; }catch{ return; }
  if (!mineList.length) return;
  box.hidden = false; box.replaceChildren(el("h2", "", "Your questions"));
  const ul = el("ul", "list");
  for (const q of mineList){
    const li = el("li", "item"), t = el("span", "item-t");
    const st = q.status === "queued" ? "In queue · #" + q.rank + " · " + pluralize(q.upvotes, "upvote", "upvotes")
      : q.status === "promoted" ? "Picked for " + new Date(q.promoted_for + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
      : q.status === "held" ? "Held for a moderator to look at" : q.why === "withdrawn" ? "Taken back" : "Removed" + (q.why ? ": " + q.why : "");
    t.append(el("b", "", q.text), el("small", "", st + " · " + topicName(q.topic)));
    li.append(t);
    if (q.status === "queued"){
      const x = el("button", "btn btn-ghost", "Take back"); x.type = "button";
      x.onclick = async () => { x.disabled = true; try{ await b.queue.withdraw(q.id); toast("Taken back."); draw(); }catch{ x.disabled = false; toast("Couldn't do that. Try again."); } };
      li.append(x);
    }
    ul.append(li);
  }
  box.append(ul);
}

// The form: 10 to 140 characters, 2 to 4 answers (Yes and No if you leave them), a topic.
function ask(){
  const b = ctx.backend;
  if (b.mode !== "live"){ toast("This copy of Verd isn't connected to its database."); return; }
  history.replaceState(history.state, "", "/queue");
  ctx.openSheet({ title: "Suggest a question", sub: "Short, for everyone, and answerable in a tap. 3 a day.", build(body, close){
    const qf = el("label", "field"), q = el("textarea", "input"); q.maxLength = 140; q.rows = 2; q.placeholder = "Would you rather…?"; q.id = "askText";
    const count = el("span", "count-hint", "0 / 140"); q.oninput = () => { count.textContent = q.value.length + " / 140"; };
    qf.append(el("span", "field-l", "Your question"), q, count);
    const af = el("div", "field"); af.append(el("span", "field-l", "Answers (Yes and No if you leave them empty)"));
    const grid = el("div", "opts"), inputs = [0, 1, 2, 3].map(i => { const x = el("input", "input"); x.maxLength = 30; x.placeholder = ["Yes", "No", "Third (optional)", "Fourth (optional)"][i]; x.setAttribute("aria-label", "Answer " + (i + 1)); grid.append(x); return x; });
    af.append(grid);
    const tf = el("label", "field"), topic = el("select", "input"); for (const [k, v] of TOPICS) topic.add(new Option(v, k)); topic.value = "takes"; tf.append(el("span", "field-l", "Topic"), topic);
    const err = el("p", "err"), go = el("button", "btn btn-primary btn-wide", "Add to the queue"); err.hidden = true; go.type = "button";
    go.onclick = async () => {
      const text = q.value.trim().replace(/\s+/g, " "), answers = inputs.map(x => x.value.trim()).filter(Boolean), say = m => { err.textContent = m; err.hidden = !m; };
      if (text.length < 10) return say("Questions are 10 to 140 characters.");
      if (answers.length === 1) return say("Give at least two answers, or none for Yes and No.");
      say(""); go.disabled = true;
      try{
        await b.ensureSession();
        const r = await b.queue.submit(text, answers.length ? answers : null, topic.value);
        close(); toast("Added. It's #" + r.rank + " in the queue."); refreshQueue(); draw();
      }catch(e){
        go.disabled = false; const m = (e && e.message) || "";
        say(/asked already/.test(m) ? "That question is already in the queue or was asked before." : /3 questions today/.test(m) ? "That's 3 questions today. Ask more tomorrow."
          : /friendly/.test(m) ? "Keep it friendly: no slurs, contact details, links or threats." : /all caps/.test(m) ? "Write it without all caps." : /2 to 4 different/.test(m) ? "Give 2 to 4 different answers, up to 30 characters each."
          : /13 and older/.test(m) ? "Asking is for 13 and older." : /blocked/.test(m) ? "Asking is blocked for this account right now." : /10 to 140/.test(m) ? "Questions are 10 to 140 characters." : "Couldn't add it. Check your connection and try again.");
      }
    };
    body.append(qf, af, tf, err, go);
    setTimeout(() => q.focus(), 50);
  } });
}
