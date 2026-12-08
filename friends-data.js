// Friends, from the database (Thread 3). Every call goes through ctx.backend.rpc, so the page never cares where the
// data comes from. Nothing here is a share link, a search index, a ranking or an analytics export: asks only ever
// reach the people they were asked of (the database checks that on every call; see the Friends migration).
//
//   const F = friendsData(ctx.backend, createOutbox);   // createOutbox from outbox.js, for answers made offline
//   await F.feed();  await F.ask({ kind: "approve", body, circles: [id] });  await F.answer(token, 0, "words");
//
// Replies made with no signal wait in their own outbox (this browser's storage) and go when the connection is back,
// once each, keyed by the ask: answering again before it went replaces the waiting answer.
import { store } from "./util.js";

export const KINDS = {
  approve: { label: "Approve me?",   sub: "A yes or no on something you're about to do.", choices: ["Yes", "No"], icon: "check" },
  pick:    { label: "Pick for me",   sub: "2 to 4 options, with words or photos.",       choices: null, icon: "rather" },
  advice:  { label: "Advice",        sub: "Ask for a few words. Mark the most helpful.", choices: null, icon: "ask" },
  guess:   { label: "Guess my pick", sub: "Friends guess your answer to today's question.", choices: null, icon: "today" },
  rate:    { label: "Rate my take",  sub: "Agree, disagree or needs work, plus a line.", choices: ["Agree", "Disagree", "Needs work"], icon: "takes" }
};
export const REACTIONS = ["👍", "❤️", "😂", "🤝", "💡"];
export const CIRCLE_COLORS = 8;   // --color-circle-0 .. 7 (friends.css)

// The outbox's own store: localStorage key es_friendsOutbox. Kept apart from the vote outbox, which sends only votes.
function lsStore(key){
  const read = () => store.get(key, []) || [];
  return {
    async all(){ return read(); },
    async put(x){ store.set(key, [...read().filter(y => y.key !== x.key), x]); },
    async del(k){ store.set(key, read().filter(y => y.key !== k)); }
  };
}

// The page passes createOutbox (outbox.js) in. outbox.js is part of the app's own file (the vote outbox); imported
// here, in a file several pages share, the build would give it a file of its own that every page then waits for.
// Without it (Today's "friends waiting" count only reads), nothing can be answered offline.
export function friendsData(backend, createOutbox){
  const rpc = (name, args = {}) => backend.rpc(name, args, true);
  const listeners = new Set();
  const outbox = createOutbox ? createOutbox({
    store: lsStore("friendsOutbox"),
    send: item => rpc(item.kind === "link" ? "link_answer" : "answer_ask", item.body),
    onSent: (item, r) => listeners.forEach(f => f({ type: "sent", item, ask: r })),
    onDrop: (item, e) => listeners.forEach(f => f({ type: "dropped", item, error: e }))
  }) : null;
  const flush = () => outbox ? outbox.flush().catch(() => false) : Promise.resolve(true);
  if (outbox && typeof addEventListener === "function") addEventListener("online", flush);
  return {
    on(f){ listeners.add(f); return () => listeners.delete(f); },
    outbox, flush,
    feed: () => rpc("friends_feed"),
    get: t => rpc("get_ask", { t }),
    photos: t => backend.rpc("ask_photos", { t }, false),
    ask: o => rpc("create_ask", {
      kind: o.kind, body: o.body || null, context: o.context || null, opts: o.opts || [], circle_ids: o.circles || [],
      all_friends: !!o.all, anonymous: !!o.anonymous, hours: o.hours || 24, ask_of: o.askOf || null, imgs: o.imgs || [], link: !!o.link
    }),
    // Saved first, then sent: true when it went now, false when it's waiting for a connection.
    async answer(t, c, words){
      await outbox.add({ key: "ans:" + t, kind: "ask", body: { t, c: c ?? null, words: words || null } });
      return flush();
    },
    async waiting(t){ return outbox.has("ans:" + t); },
    react: (t, rid, e) => rpc("react_ask", { t, rid: rid ?? null, e }),
    helpful: (t, rid) => rpc("mark_helpful", { t, rid }),
    extend: (t, hours) => rpc("extend_ask", { t, hours }),
    remove: t => rpc("delete_ask", { t }),
    link: (t, yes) => rpc("ask_link", { t, yes }),
    report: (rid, why) => rpc("report_reply", { rid, why: why || null }),
    nudge: c => rpc("nudge_friend", { c }),
    mute: (c, yes) => rpc("mute_friend", { c, yes }),
    card: c => rpc("friend_card", { c }),
    recap: () => rpc("friends_recap"),
    circles: () => rpc("my_circles"),
    saveCircle: (cid, n, col, emo) => rpc("save_circle", { cid: cid ?? null, n, col, emo: emo || null }),
    deleteCircle: cid => rpc("delete_circle", { cid }),
    invite: (cid, codes) => rpc("circle_invite", { cid, codes }),
    replyCircle: (cid, yes) => rpc("circle_reply", { cid, yes }),
    leaveCircle: (cid, c) => rpc("leave_circle", { cid, c: c || null }),
    circleNotify: (cid, yes) => rpc("circle_notify", { cid, yes }),
    friends: () => rpc("my_friends"),
    closeFriends: () => rpc("my_close_friends"),
    setClose: (c, on) => rpc("set_close_friend", { c, on_: !!on }),
    findUser: n => rpc("find_user", { n }),
    addFriend: c => rpc("add_friend", { c }),
    removeFriend: c => rpc("remove_friend", { c }),
    declineFriend: c => rpc("decline_friend", { c }),
    block: c => rpc("block_user", { c }),
    unblock: c => rpc("unblock_user", { c }),
    blocks: () => rpc("my_blocks"),
    reportUser: (c, why) => rpc("report_user", { c, why: why || null }),
    myInvite: () => rpc("my_invite"),
    setContacts: hs => rpc("set_contact_hashes", { hs }),
    matchContacts: hs => rpc("match_contacts", { hs }),
    // The link page (/f/<token>): readable with no session at all; answering makes the quiet guest session.
    linkAsk: t => backend.rpc("link_ask", { t }, false),
    async linkAnswer(t, c, words, nm){
      await outbox.add({ key: "link:" + t, kind: "link", body: { t, c: c ?? null, words: words || null, nm: nm || null } });
      return flush();
    }
  };
}

// ---------- Photos: small on the phone before they're sent ----------
// A photo becomes a JPEG at most 1080 px on its long side (well under the database's 400 KB), plus a tiny blurred
// preview (24 px, a data: URL under 2 KB) that shows at once while the real one loads (blur-up).
export async function compressPhoto(file, max = 1080){
  const bmp = await loadImage(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
  let q = .82, b64 = "";
  for (let i = 0; i < 4; i++){
    b64 = drawJpeg(bmp, w, h, q).split(",")[1];
    if (b64.length * .75 < 360000) break;
    q -= .14;
  }
  const t = Math.max(1, Math.round(24 * Math.min(1, w / h))), u = Math.max(1, Math.round(24 * Math.min(1, h / w)));
  const thumb = drawJpeg(bmp, t, u, .5);
  if (bmp.close) bmp.close();
  return { b64, thumb: thumb.length <= 2700 + 23 ? thumb : null, w, h };
}
function drawJpeg(img, w, h, q){
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
  return c.toDataURL("image/jpeg", q);
}
async function loadImage(file){
  if (typeof createImageBitmap === "function"){
    try{ return await createImageBitmap(file, { imageOrientation: "from-image" }); }catch{}
  }
  return new Promise((res, rej) => {
    const i = new Image(), url = URL.createObjectURL(file);
    i.onload = () => { URL.revokeObjectURL(url); res(i); };
    i.onerror = () => { URL.revokeObjectURL(url); rej(new Error("that photo didn't open")); };
    i.src = url;
  });
}

// ---------- Contacts: hashed on the phone ----------
// "verd-contacts-v1:" + a phone number (digits only, last 10) or an email (lower case), SHA-256, hex.
export function normalizeContact(v){
  const s = String(v || "").trim();
  if (s.includes("@")) return s.toLowerCase();
  const d = s.replace(/\D/g, "");
  return d.length >= 7 ? d.slice(-10) : "";
}
export async function hashContact(v){
  const n = normalizeContact(v); if (!n) return null;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("verd-contacts-v1:" + n));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// ---------- Words ----------
export function timeLeft(ms, now = Date.now()){
  const m = Math.round((ms - now) / 60000);
  if (m <= 0) return "Closed";
  if (m < 60) return m + " min left";
  const h = Math.round(m / 60);
  return h < 48 ? h + "h left" : Math.round(h / 24) + " days left";
}
export function ago(ms, now = Date.now()){
  const m = Math.round((now - ms) / 60000);
  if (m < 1) return "now";
  if (m < 60) return m + "m";
  const h = Math.round(m / 60);
  return h < 24 ? h + "h" : Math.round(h / 24) + "d";
}
// The labels an ask's answers go by (approve, rate: fixed; pick, guess: its options).
export const choiceLabels = a => KINDS[a.kind].choices || (a.options || []).map((o, i) => o.text || "Photo " + (i + 1));
// A verdict line for an ask: "3 of 4 said yes", "Most picked Tacos", "Agree wins". Plain words, no names.
export function verdictLine(a){
  const t = a.tally, labels = choiceLabels(a);
  if (a.kind === "advice") return a.n ? a.n + (a.n === 1 ? " reply" : " replies") : "No replies yet";
  if (!t) return a.n ? a.n + (a.n === 1 ? " answer" : " answers") : "No answers yet";
  const n = t.reduce((x, y) => x + y, 0); if (!n) return "No answers yet";
  const top = Math.max(...t), win = t.indexOf(top), tie = t.filter(x => x === top).length > 1;
  if (a.kind === "approve") return t[0] + " of " + n + " said yes";
  if (tie) return "A tie, " + n + (n === 1 ? " answer" : " answers");
  return (a.kind === "rate" ? labels[win] + " wins" : "Most picked " + labels[win]) + ", " + top + " of " + n;
}
