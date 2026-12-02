// What Verd may tell you, and when. No screen and no storage: tests/rewards.test.mjs runs it in Node, and the
// database's outbox (supabase/migrations/20261202300200_settings_and_notifications.sql) applies the same rules before anything
// is sent, so a phone can't be nagged by a bug on either side.
//
// The rules: one push a day unless you choose more; only the kinds you leave on; nothing in your quiet hours;
// several things become one push; a muted friend never reaches you; calm mode keeps only what friends ask you;
// and after 3 days of pushes you didn't open, Verd stops sending until you come back. It never escalates.

export const CATEGORIES = [
  ["daily",   "Daily question",  "Yesterday's verdict and today's question, at the hour you pick"],
  ["friends", "Friends asks",    "When a friend asks you something, or answers your ask"],
  ["debates", "Debate activity", "Replies and minds changed on your arguments"],
  ["ranks",   "Rank changes",    "When you move up on a board"],
  ["recap",   "Weekly recap",    "Sunday's look back at your week"]
];
export const DEFAULT_NOTIFY = {
  push: false,                     // nothing is sent until you turn pushes on yourself
  cap: 1,                          // pushes a day, 0 to 5
  categories: { daily: true, friends: true, debates: true, ranks: false, recap: true },
  quiet: { from: 22, to: 8 },      // local hours; from > to wraps past midnight
  hour: 9,                         // when the daily question may arrive
  nudges: true,                    // friends may nudge you (1 per friend per day)
  muted: []                        // friend codes you muted
};
export const CAP_MAX = 5, IGNORED_STOP = 3, NUDGES_PER_FRIEND_PER_DAY = 1;

export function inQuiet(hour, q){
  if (!q || q.from === q.to) return false;
  return q.from < q.to ? hour >= q.from && hour < q.to : hour >= q.from || hour < q.to;
}
// Fills in anything missing and clamps the rest, so a bad stored value can't lift the cap.
export function normalize(s = {}){
  const n = { ...DEFAULT_NOTIFY, ...s, categories: { ...DEFAULT_NOTIFY.categories, ...(s.categories || {}) }, quiet: { ...DEFAULT_NOTIFY.quiet, ...(s.quiet || {}) } };
  n.cap = Math.max(0, Math.min(CAP_MAX, Math.round(+n.cap || 0)));
  n.hour = Math.max(0, Math.min(23, Math.round(+n.hour || 0)));
  n.quiet.from = Math.max(0, Math.min(23, Math.round(+n.quiet.from || 0)));
  n.quiet.to = Math.max(0, Math.min(23, Math.round(+n.quiet.to || 0)));
  n.muted = Array.isArray(n.muted) ? n.muted.slice(0, 500) : [];
  return n;
}
// Whether one waiting item may go at all (not whether now is the time).
export function allowed(item, s, calm = false){
  if (!s.categories[item.cat]) return false;
  if (item.from && s.muted.includes(item.from)) return false;
  if (item.kind === "nudge" && (!s.nudges || calm)) return false;
  if (calm && item.cat !== "friends") return false;
  return true;
}
// One plan for right now. pending: [{ cat, kind, from, text, at }]; ctx: { hour (local), sentToday, ignoredDays, calm }.
// Returns { send: { title, body, items } | null, hold: [...items to try later], drop: [...items never to send] }.
export function plan(pending, settings, ctx){
  const s = normalize(settings), calm = !!ctx.calm, drop = [], ok = [];
  for (const it of pending) (allowed(it, s, calm) ? ok : drop).push(it);
  if (!s.push || (ctx.ignoredDays || 0) >= IGNORED_STOP) return { send: null, hold: [], drop: [...drop, ...ok] };
  if (inQuiet(ctx.hour, s.quiet) || (ctx.sentToday || 0) >= s.cap) return { send: null, hold: ok, drop };
  // The daily question waits for its hour; everything else can go along with it or on its own.
  const now = ok.filter(it => it.cat !== "daily" || ctx.hour >= s.hour), later = ok.filter(it => !now.includes(it));
  if (!now.length) return { send: null, hold: later, drop };
  return { send: group(now), hold: later, drop };
}
// Several things become one push, the oldest first.
export function group(items){
  const list = [...items].sort((a, b) => (a.at || 0) - (b.at || 0));
  if (list.length === 1) return { title: "Verd", body: list[0].text, items: list };
  const more = list.length - 2;
  return { title: list.length + " things on Verd", body: list.slice(0, 2).map(i => i.text).join(" · ") + (more > 0 ? " · +" + more + " more" : ""), items: list };
}
// A nudge, as its friend sees it: gentle, named, and never more than once a day from the same person.
export const nudgeText = name => (name || "A friend") + " wants your take";
export function mayNudge(sentToFriendToday){ return sentToFriendToday < NUDGES_PER_FRIEND_PER_DAY; }
