// Comments on a daily question, in a sheet. Today's open once you've answered; past days' for everyone. Each comment
// shows which answer its writer picked (the side), never who they are beyond an @name. Writing needs a signed-in,
// 13+ account (the database's cannot_write rules); reports go to the moderators with a reason.
import { el, toast } from "./util.js";
import { openSheet } from "./sheet.js";
import { S, qFor, dayOf } from "./state.js";

const ago = t => { const m = Math.max(1, Math.round((Date.now() - t) / 60000)); return m < 60 ? m + "m" : m < 1440 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d"; };
const WHY = {
  "answer first": "Answer the question to join the conversation.",
  "sign in first": "Sign in to comment. Reading is open to everyone.",
  "sign in to post": "Sign in to comment. Reading is open to everyone.",
  "age needed": "Comments come from accounts 13 and older. Add your birth month and year in Settings.",
  "posting is for 13 and older": "Comments are for 13 and older.",
  "posting is blocked for you": "Commenting is blocked for this account right now.",
  "posting is closed": "Comments are paused right now."
};
const SIDE = ["side side-a", "side side-b", "side side-c", "side side-d"];

export function openComments(ctx, day){
  const b = ctx.backend, q = qFor(dayOf(day));
  if (b.mode !== "live"){ toast("This copy of Verd isn't connected to its database, so there are no comments."); return; }
  let items = [], last = null, more = true, loading = false, meta = null;
  openSheet({ title: "Comments", sub: q.text, cls: "sheet-comments", build(body){
    const list = el("div", "comments"), foot = el("div"), form = el("form", "field"), status = el("p", "note");
    status.setAttribute("aria-live", "polite");
    body.append(form, status, list, foot);

    const draw = () => {
      list.replaceChildren(...items.map(c => {
        const row = el("article", "comment"), m = el("div", "comment-m");
        const side = el("span", "", q.answers[c.side] != null ? "Picked " + q.answers[c.side] : ""); side.className = SIDE[c.side] || "";
        m.append(el("b", "", c.by ? "@" + c.by : "Someone on Verd"), side, el("span", "", ago(c.t)));
        if (c.status === "pending") m.append(el("span", "", "Waiting for review"));
        const p = el("p", "", c.body), acts = el("div", "comment-acts");
        if (c.mine){ const d = el("button", "", "Delete"); d.type = "button"; d.onclick = () => remove(c, d); acts.append(d); }
        else { const r = el("button", "", "Report"); r.type = "button"; r.onclick = () => ctx.report("day_comment", c.id, c.body).then(() => { items = items.filter(x => x !== c); draw(); }); acts.append(r); }
        row.append(m, p, acts); return row;
      }));
      if (!items.length && meta && meta.open) list.append(el("p", "end", "No comments yet. Say what you think."));
      foot.replaceChildren();
      if (more && items.length){ const m = el("button", "btn btn-ghost btn-wide", "Load more"); m.type = "button"; m.onclick = load; foot.append(m); }
    };
    const drawForm = () => {
      form.replaceChildren();
      if (!meta) return;
      if (!meta.open){ form.append(el("p", "sheet-p", WHY["answer first"])); return; }
      if (!meta.can_write){
        form.append(el("p", "sheet-p", WHY[meta.why_not] || "You can read the comments. Writing isn't open for this account."));
        if (/sign in/.test(meta.why_not || "")){ const s = el("button", "btn btn-primary btn-wide", "Sign in to comment"); s.type = "button"; s.onclick = () => ctx.signIn("comment"); form.append(s); }
        return;
      }
      const lab = el("label", "field-l", "Your comment"), t = el("textarea", "input"), row = el("div", "row-actions"), count = el("span", "count-hint", "0 / 280"), send = el("button", "btn btn-primary", "Post");
      t.id = lab.htmlFor = "commentText"; t.maxLength = 280; t.rows = 3; t.placeholder = "Why did you pick what you picked?"; send.type = "submit";
      t.oninput = () => { count.textContent = t.value.length + " / 280"; send.disabled = !t.value.trim(); }; send.disabled = true;
      row.append(send); form.append(lab, t, count, row);
      form.onsubmit = async e => {
        e.preventDefault(); const text = t.value.trim(); if (!text) return;
        send.disabled = true;
        try{
          const r = await b.comments.add(day, text);
          items.unshift({ id: r.id, body: text, side: (S.myVotes[day] || {}).choice, mine: true, by: (ctx.isReal() && (await ctx.account()) || {}).username || null, status: r.status, t: Date.now() });
          t.value = ""; count.textContent = "0 / 280"; draw();
          dispatchEvent(new CustomEvent("verd:comments"));
          status.textContent = r.status === "pending" ? "Posted. It shows to others once a moderator has looked at it." : "Posted.";
        }catch(err){
          send.disabled = false; const m = (err && err.message) || "";
          status.textContent = /keep it friendly/.test(m) ? "Keep it friendly: no slurs, contact details, links or threats." : /enough comments/.test(m) ? "That's the limit for today."
            : /wait a few/.test(m) ? "Wait a few seconds before the next one." : WHY[m] || "Couldn't post it. Check your connection and try again.";
        }
      };
    };
    async function remove(c, btn){
      btn.disabled = true;
      try{ await b.comments.remove(c.id); items = items.filter(x => x !== c); draw(); status.textContent = "Deleted."; dispatchEvent(new CustomEvent("verd:comments")); }
      catch{ btn.disabled = false; toast("Couldn't delete it. Try again."); }
    }
    async function load(){
      if (loading || !more) return; loading = true;
      if (!items.length) list.replaceChildren(el("p", "note", "Loading comments…"));
      try{
        const r = await b.comments.list(day, last);
        meta = r; const got = r.items || []; items.push(...got); last = got.length ? got[got.length - 1].id : last; more = got.length >= 30;
        drawForm(); draw();
      }catch{ list.replaceChildren(el("p", "note", "Couldn't load comments. Check your connection.")); }
      loading = false;
    }
    load();
  } });
}
