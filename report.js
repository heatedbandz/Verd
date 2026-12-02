// Reports with a reason, and Contact. Downloaded when first used.
//
//   openReport(ctx, "queue" | "day_comment" | "day", id, label)  -> Promise, resolves once sent (or closed)
//   openContact(ctx, { topic, link, body })
//
// A queue question or a comment is hidden for you at once, and for everyone once enough people report it (the
// database's hide_at_reports) until a moderator looks. A daily question goes to the moderators' inbox (Contact).
import { el, toast } from "./util.js";
import { openSheet } from "./sheet.js";

const REASONS = [["offensive", "Offensive or hateful"], ["spam", "Spam or an ad"], ["personal", "Personal information"], ["duplicate", "Already asked"], ["other", "Something else"]];

export function openReport(ctx, what, id, label){
  return new Promise(res => {
    const b = ctx.backend;
    if (b.mode !== "live"){ toast("This copy of Verd isn't connected to its database."); res(false); return; }
    const reasons = what === "day_comment" ? REASONS.filter(r => r[0] !== "duplicate") : REASONS;
    let sent = false;
    openSheet({ title: what === "day" ? "Report a problem" : "Report", sub: label ? "“" + String(label).slice(0, 140) + "”" : "", onClose: () => res(sent), build(body, close){
      const list = el("div", "radio-list"), note = el("textarea", "input"), go = el("button", "btn btn-danger btn-wide", "Send report"), err = el("p", "err");
      let pick = null;
      for (const [k, t] of reasons){
        const l = el("label", "radio"), r = el("input"); r.type = "radio"; r.name = "reason"; r.value = k;
        r.onchange = () => { pick = k; go.disabled = false; note.hidden = !(k === "other" || what === "day"); };
        l.append(r, el("span", "", t)); list.append(l);
      }
      note.placeholder = "Tell us more (optional)"; note.maxLength = 400; note.rows = 2; note.hidden = what !== "day"; note.setAttribute("aria-label", "More about this report");
      go.type = "button"; go.disabled = true; err.hidden = true;
      go.onclick = async () => {
        go.disabled = true; err.hidden = true;
        try{
          await b.ensureSession();
          if (what === "day") await b.rpc("send_contact", { body: "Report (" + pick + ") on " + id + ": " + (label || "") + (note.value.trim() ? " — " + note.value.trim() : ""), link: "/archive?d=" + id, topic: "report" }, true);
          else await b.flag(what, id, pick);
          sent = true; close(); toast(what === "day" ? "Thanks. A moderator will look at it." : "Reported. It's hidden for you.");
        }catch(e){
          go.disabled = false; err.hidden = false;
          err.textContent = /enough reports|enough messages/.test((e && e.message) || "") ? "That's the limit for today." : "Couldn't send it. Check your connection and try again.";
        }
      };
      body.append(list, note, err, go);
    } });
  });
}

const TOPICS = [["appeal", "Appeal a decision"], ["report", "Report something"], ["bug", "Something isn't working"], ["idea", "An idea"], ["privacy", "Privacy or my data"], ["other", "Something else"]];
export function openContact(ctx, opts = {}){
  const b = ctx.backend;
  if (b.mode !== "live"){ toast("This copy of Verd isn't connected to its database, so messages can't be sent from it."); return; }
  openSheet({ title: "Contact", sub: "A message to the people who run Verd. Appeals: paste the link to the post or debate.", build(body, close){
    const tf = el("label", "field"), topic = el("select", "input");
    for (const [k, t] of TOPICS) topic.add(new Option(t, k));
    topic.value = opts.topic || "other"; tf.append(el("span", "field-l", "About"), topic);
    const mf = el("label", "field"), msg = el("textarea", "input"); msg.maxLength = 1000; msg.rows = 5; msg.value = opts.body || ""; msg.placeholder = "What happened, and what you'd like us to do.";
    mf.append(el("span", "field-l", "Message"), msg);
    const lf = el("label", "field"), link = el("input", "input"); link.type = "url"; link.inputMode = "url"; link.placeholder = "https://… (optional)"; link.value = opts.link || "";
    lf.append(el("span", "field-l", "Link"), link);
    const err = el("p", "err"), go = el("button", "btn btn-primary btn-wide", "Send"); err.hidden = true; go.type = "button";
    go.onclick = async () => {
      const text = msg.value.trim(); err.hidden = true;
      if (text.length < 5){ err.hidden = false; err.textContent = "Write a little more: at least 5 characters."; msg.focus(); return; }
      go.disabled = true;
      try{
        await b.ensureSession();
        await b.rpc("send_contact", { body: text, link: link.value.trim() || null, topic: topic.value }, true);
        close(); toast("Sent. Thanks for telling us.");
      }catch(e){
        go.disabled = false; err.hidden = false; const m = (e && e.message) || "";
        err.textContent = /enough messages/.test(m) ? "That's three messages today. Try again tomorrow." : /link/.test(m) ? "That link doesn't look right. Paste the whole address." : "Couldn't send it. Check your connection and try again.";
      }
    };
    body.append(tf, mf, lf, err, go);
  } });
}
