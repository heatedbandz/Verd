// Reward events. Thread 3's reward engine reads public.events; this module is how the page adds to it.
//
//   import { emitEvent } from "./events.js";
//   emitEvent(userId, "share", { what: "verdict", day: "2026-12-02" });
//
// The events that earn something are written by the database itself, inside the function that does the action
// (verd_private.emit_event in cast_vote, submit_question, upvote_question...), so nobody can fake a vote by calling
// this. The page may only record what only the page sees: CLIENT_EVENTS below. For any other type emitEvent checks the
// type and the payload, sends nothing, and still tells the page (the "verd:event" window event) so screens can react
// at once. The contract (types and payload shapes) is in CHANGELOG-thread-1.md.

export const EVENT_TYPES = Object.freeze([
  "vote", "first_vote_of_day", "share", "queue_submit", "queue_upvote", "invite_created",
  "argument_posted", "argument_upvoted", "mind_changed", "friend_ask_created", "friend_answer", "helpful_marked"
]);
// Recorded from the page (RPC record_event). Everything else comes from the database's own functions.
export const CLIENT_EVENTS = Object.freeze(["share", "invite_created"]);

let send = null;   // (type, payload) => Promise, set by the app once there's a database to send to
export function setEventSink(fn){ send = fn; }

const MAX_PAYLOAD = 2048;
// A payload is a small flat-ish object: strings, numbers, booleans and null, at most 2 KB as JSON.
export function checkEvent(type, payload){
  if (!EVENT_TYPES.includes(type)) return "unknown event type: " + type;
  if (payload == null) return null;
  if (typeof payload !== "object" || Array.isArray(payload)) return "payload must be an object";
  let json; try{ json = JSON.stringify(payload); }catch{ return "payload must be JSON"; }
  if (json.length > MAX_PAYLOAD) return "payload is over 2 KB";
  return null;
}

// Resolves to { ok, sent }: ok false (with why) for a bad type or payload; sent true once the database has it.
// Never throws, and never holds up what the person is doing: call it and carry on.
export async function emitEvent(userId, type, payload = {}){
  const why = checkEvent(type, payload);
  if (why){ console.warn("emitEvent:", why); return { ok: false, why }; }
  const detail = { userId: userId || null, type, payload: payload || {}, at: Date.now() };
  try{ dispatchEvent(new CustomEvent("verd:event", { detail })); }catch{}
  if (!CLIENT_EVENTS.includes(type) || !send) return { ok: true, sent: false };
  // The same event sent twice (a retry, two taps) is kept once: the key is the database's idempotency check.
  const key = payload.key || (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());
  try{ await send(type, { ...payload, key }); return { ok: true, sent: true }; }
  catch{ return { ok: true, sent: false }; }
}
