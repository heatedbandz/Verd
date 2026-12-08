// Sharing: your verdict, an ask to a friend, the card picture, today's link, your week, your invite and its QR code.
// Downloaded the first time one of them is used.
//
// One link, one picture: where the site has share pages (/q/<day> on Vercel, drawn by api/og.js) the share sheet gets
// the words and the link, and chat apps show the link's own picture. The card picture is for places a link can't go
// (a story), through Save card. Nothing shared ever names who you are beyond your invite, and nothing from Friends.
import { el, store, toast } from "./util.js";
import { openSheet } from "./sheet.js";
import { S, DATA, mine, qFor, recapData, profileStats } from "./state.js";
import { todayRead, todayQuestion } from "./today.js";
import { CONFIG, siteUrl } from "./api.js";
import { num } from "./core.js";

const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const no = () => S.today + 1;
const dayLink = day => CONFIG.sharePages ? siteUrl() + "q/" + day : siteUrl();

// Your invite: the site plus #i=token&f=CODE&n=Name. Nothing after the # reaches a server. Whoever opens it and joins
// is your friend (both ways with a token, a request without).
let tokAt = null;
async function inviteToken(ctx){
  if (tokAt && Date.now() - tokAt.at < 36e5) return tokAt.t;
  try{ const t = await ctx.backend.myInvite(); if (/^[0-9a-f]{32}$/.test(t || "")){ tokAt = { t, at: Date.now() }; return t; } }catch{}
  return null;
}
export function inviteUrl(tok, base){
  const a = store.get("acct", null), c = a && a.code, n = String(store.get("myName", "") || "").trim();
  if (!/^[A-Z2-9]{6}$/.test(c || "")) return base || siteUrl();
  return (base || siteUrl()) + "#" + (tok ? "i=" + tok + "&" : "") + "f=" + c + (n ? "&n=" + encodeURIComponent(n) : "");
}

// What your verdict says: the size of your side, never which side won, so friends still have to answer.
function verdictLine(){
  const r = todayRead(), m = mine();
  if (r && m && (r.kind === "verdict" || r.kind === "early-pct")) return "I'm with " + r.share + "% of " + num(r.n) + " people.";
  if (r && m && r.kind === "early") return "I'm one of the first " + num(r.n) + " to answer.";
  return "I answered.";
}

async function shareText(text, url, done){
  try{ if (navigator.share){ await navigator.share({ title: "Verd", text, url }); return true; } }catch(e){ if (e && e.name === "AbortError") return false; }
  return copyOrShow(text + "\n" + url, done || "Copied. Paste it in your group chat.");
}
// The clipboard, or (where there isn't one) the text in a sheet, selected, ready to copy by hand.
export async function copyOrShow(text, ok){
  try{ await navigator.clipboard.writeText(text); toast(ok); return true; }catch{}
  openSheet({ title: "Copy this", build(body){
    const t = el("textarea", "input"); t.value = text; t.readOnly = true; t.rows = 4; body.append(t); setTimeout(() => t.select(), 50);
  } });
  return true;
}

export async function shareVerdict(ctx){
  const q = todayQuestion(); if (!q || !mine()) return;
  const text = "Verd No. " + no() + ": " + q.text + "\n" + verdictLine() + " Which side are you on? (No peeking before you answer.)";
  if (await shareText(text, inviteUrl(null, dayLink(S.todayKey)))) ctx.emitEvent("share", { what: "verdict", day: S.todayKey }).catch(() => {});
}
export async function askFriend(ctx){
  const q = todayQuestion(); if (!q) return;
  const tok = ctx.backend.mode === "live" && ctx.backend.signedIn() ? await inviteToken(ctx) : null;
  const text = "Settle this for me: " + q.text + " Answer on Verd, then we'll see if we agree.";
  if (await shareText(text, inviteUrl(tok, dayLink(S.todayKey)), "Copied. Send it to a friend.")){
    ctx.emitEvent("share", { what: "ask_friend", day: S.todayKey }).catch(() => {});
    if (tok) ctx.emitEvent("invite_created", { kind: "ask_friend" }).catch(() => {});
  }
}
export function copyDayLink(ctx){
  copyOrShow(dayLink(S.todayKey), "Link copied.").then(() => ctx.emitEvent("share", { what: "link", day: S.todayKey }).catch(() => {}));
}
// A question someone asked the world (a post that's up): its own page and picture (/p/<id>). Your own goes with your
// invite, anyone else's with just its link (Heaton, 2026-12-01). Friends' posts are never shared: they aren't here.
export async function sharePost(ctx, p){
  if (!p || p.scope === "friends" || (p.status && p.status !== "approved")) return;
  const id = String(p.id).replace(/^p/, ""), link = CONFIG.sharePages ? siteUrl() + "p/" + id : siteUrl();
  const url = p.mine ? inviteUrl(await inviteToken(ctx), link) : link;
  if (await shareText(p.body + (p.mine ? " Answer it on Verd." : ""), url, "Link copied.")) ctx.emitEvent("share", { what: "post", id: +id }).catch(() => {});
}

export async function shareInvite(ctx){
  const tok = await inviteToken(ctx);
  const text = tok ? "Join me on Verd. One question a day, and we see how often we agree." : "Answer today's question on Verd, then we can see how often we agree.";
  if (await shareText(text, inviteUrl(tok), "Invite link copied. Send it to a friend.")) ctx.emitEvent("invite_created", { kind: "link" }).catch(() => {});
}
// Your invite as a QR code, for adding someone in person. The QR maker downloads only now.
export async function showQR(ctx){
  let qr = null, tok = null;
  try{ [qr, tok] = await Promise.all([import("./qr-lite.js").then(m => m.qrcode), inviteToken(ctx)]); }catch{}
  if (!qr){ toast("Couldn't load the QR code. Check your connection."); return; }
  const url = inviteUrl(tok);
  ctx.emitEvent("invite_created", { kind: "qr" }).catch(() => {});
  openSheet({ title: "Your QR code", sub: "A friend points their camera here to open your invite.", build(body){
    const box = el("div", "qr"); box.innerHTML = qrSvg(qr, url); body.append(box, el("p", "note", tok ? "Whoever joins with it is your friend straight away. It works for 7 days." : "They'll send you a friend request."));
  } });
}
function qrSvg(qrcode, text){
  const q = qrcode(0, "M"); q.addData(text); q.make();
  const n = q.getModuleCount(), pad = 4, size = n + pad * 2; let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += "M" + (c + pad) + " " + (r + pad) + "h1v1h-1z";
  return '<svg viewBox="0 0 ' + size + " " + size + '" role="img" aria-label="QR code for your invite link" shape-rendering="crispEdges"><rect width="' + size + '" height="' + size + '" fill="white"/><path d="' + d + '" fill="black"/></svg>';
}

// Your week: answered days, how often you sided with most people, your opinion type and streak. Words only.
export async function shareWeek(ctx){
  const r = recapData(), p = profileStats(); if (!r) return;
  const lines = ["My week on Verd", r.answered + " of 7 days answered" + (r.known ? ", with the majority " + r.maj + " of " + r.known + " times" : ""),
    (p.type ? "I'm a " + p.type + ". " : "") + (r.streak ? r.streak + "-day streak" : ""), "What are you?"].filter(Boolean);
  if (await shareText(lines.join("\n"), inviteUrl(null), "Copied. Post it anywhere.")) ctx.emitEvent("share", { what: "week" }).catch(() => {});
}

// ---------- The card picture ----------
function wrap(g, text, width){
  const lines = []; let line = "";
  for (const w of text.split(" ")){ const t = line ? line + " " + w : w; if (line && g.measureText(t).width > width){ lines.push(line); line = w; } else line = t; }
  return line ? [...lines, line] : lines;
}
// Story-sized (1080 x 1920, 2026-12-07) with the top and bottom 250 px kept clear for the story app's own buttons.
export function drawCard(){
  const q = todayQuestion() || qFor(S.today), W = 1080, H = 1920, P = 88, T = 100, cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d"), [c0, c1] = (DATA.house && DATA.house.question) || ["#1d3461", "#0b1630"];
  let gr = g.createLinearGradient(W * .37, 0, W * .63, H); gr.addColorStop(0, c0); gr.addColorStop(1, c1); g.fillStyle = gr; g.fillRect(0, 0, W, H);
  gr = g.createRadialGradient(0, 0, 0, 0, 0, W * 1.2); gr.addColorStop(0, "rgba(255,255,255,.1)"); gr.addColorStop(.6, "rgba(255,255,255,0)"); g.fillStyle = gr; g.fillRect(0, 0, W, H);
  g.fillStyle = "white"; g.textBaseline = "alphabetic";
  g.font = "850 60px " + FONT; g.fillText("Verd", P, 160 + T);
  g.font = "600 36px " + FONT; g.textAlign = "right"; g.fillText("No. " + no(), W - P, 158 + T); g.textAlign = "left";
  let size = 124, lines;
  do { size -= 6; g.font = "850 " + size + "px " + FONT; lines = wrap(g, q.text, W - 2 * P); } while ((lines.length > 6 || lines.length * size * 1.04 > 760) && size > 56);
  const l1 = verdictLine(), l2 = "Which side are you on?"; g.font = "700 50px " + FONT; const l1s = wrap(g, l1, W - 2 * P);
  const n = q.answers.length, gap = 24, pw = (W - 2 * P - gap * (n - 1)) / n, ph = 120, py = H - 330 - 2 * T;
  const block = lines.length * size * 1.04 + 40 + l1s.length * 62 + 42;
  let y = 200 + T + Math.max(40, (py - 200 - T - block) / 2) + size * .8;
  g.font = "850 " + size + "px " + FONT; for (const l of lines){ g.fillText(l, P, y); y += size * 1.04; }
  y += 40; g.font = "700 50px " + FONT; for (const l of l1s){ g.fillText(l, P, y); y += 62; }
  g.font = "500 42px " + FONT; g.fillText(l2, P, y);
  q.answers.forEach((o, i) => {
    const x = P + i * (pw + gap); g.beginPath(); if (g.roundRect) g.roundRect(x, py, pw, ph, 28); else g.rect(x, py, pw, ph);
    g.fillStyle = "rgba(255,255,255,.16)"; g.fill(); g.strokeStyle = "rgba(255,255,255,.28)"; g.lineWidth = 2; g.stroke();
    let fs = 44; do { g.font = "700 " + fs + "px " + FONT; fs -= 2; } while (g.measureText(o).width > pw - 40 && fs > 22);
    g.fillStyle = "white"; g.textAlign = "center"; g.fillText(o, x + pw / 2, py + ph / 2 + fs * .36); g.textAlign = "left";
  });
  g.font = "600 34px " + FONT; g.fillText("Answer at " + siteUrl().replace(/^https?:\/\//, "").replace(/\/$/, ""), P, H - 100 - 2 * T);
  return cv;
}
const toFile = cv => new Promise(res => { try{ cv.toBlob(b => res(b ? new File([b], "verd-" + no() + ".png", { type: "image/png" }) : null), "image/png"); }catch{ res(null); } });
function download(file){
  try{ const a = el("a"); a.href = URL.createObjectURL(file); a.download = file.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }catch{}
}
// Story picture: just the picture, story-sized. A phone's share sheet gets the picture alone; a computer downloads it.
export async function saveCard(ctx){
  if (!mine()) return;
  const file = await toFile(drawCard());
  if (!file){ toast("Couldn't make the picture. Try again."); return; }
  ctx.emitEvent("share", { what: "card", day: S.todayKey }).catch(() => {});
  try{ if (navigator.canShare && navigator.canShare({ files: [file] })){ await navigator.share({ files: [file] }); return; } }catch(e){ if (e && e.name === "AbortError") return; }
  download(file); toast("Card saved.");
}
