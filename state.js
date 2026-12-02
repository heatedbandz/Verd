// What every screen shares: the day, its question, your answers, your streak and your place. No screen code here.
import { store } from "./util.js";
import { dayAt, dayDate, dayIndex, questionFor, nextOpen, NO_STREAK, FREEZES, streakOn, answerOn } from "./core.js";

// The questions live in the page (#verd-data), so today's can be painted before any code arrives. On the live site
// the database has the questions: the same list to begin with, then what the queue and editors decide. Each day's
// question from the database is kept on this phone (q:<day>) and wins over the list.
export const DATA = JSON.parse(document.getElementById("verd-data").textContent);
export const START = DATA.start;
const QUESTIONS = DATA.questions;

// Days start at midnight in Los Angeles. On the live site the database's clock wins (serverDay), so every phone is
// on the same question whatever its own clock says.
export const dayNum = () => dayAt(Date.now(), START, store.get("serverDay", null));
export const dayKey = n => dayDate(n, START);
export const dayOf = key => dayIndex(key, START);
export const nextAt = n => nextOpen(n, START, store.get("serverDay", null));

// The days that have their own question: the page's list, then what the database added or changed since.
let ROWS = null;
const rows = () => ROWS ||= (() => {
  const r = {}; QUESTIONS.forEach((q, i) => { r[i] = q; });
  for (const [k, q] of Object.entries(store.get("rows", {}))){ if (q) r[dayOf(k)] = q; else delete r[dayOf(k)]; }
  return r;
})();
const builtIn = n => QUESTIONS[((n % QUESTIONS.length) + QUESTIONS.length) % QUESTIONS.length];

// A day's question: { text, answers, topic, asked_by, from_queue, known } where known means the database said so.
export function qFor(n){
  const q = store.get("q:" + dayKey(n), null);
  if (q && q.text) return { text: q.text, answers: q.answers, topic: q.topic || "takes", asked_by: q.asked_by || null, from_queue: !!q.from_queue, known: true };
  const [text, answers, topic] = questionFor(n, rows()) || builtIn(n);
  return { text, answers, topic: topic || "takes", asked_by: null, from_queue: false, known: false };
}
// Keeps a question the database sent. True when it isn't what this phone had for that day.
export function learnQ(q){
  if (!q || !q.day || !q.text) return false;
  const n = dayOf(q.day), was = qFor(n), v = [q.text, q.answers, q.topic || "takes"];
  store.set("q:" + q.day, { text: q.text, answers: q.answers, topic: q.topic || "takes", rerun_of: q.rerun_of || null, asked_by: q.asked_by || null, from_queue: !!q.from_queue });
  const own = !q.rerun_of, r = rows(), extra = store.get("rows", {});
  if (own && JSON.stringify(r[n]) !== JSON.stringify(v)){ r[n] = v; extra[q.day] = v; store.set("rows", extra); }
  else if (!own && r[n]){ delete r[n]; extra[q.day] = 0; store.set("rows", extra); }
  return was.text !== q.text || JSON.stringify(was.answers) !== JSON.stringify(q.answers);
}
// Only the last 40 days' questions are kept one by one; the rows stay.
export function pruneQ(today){
  try{ const old = "es_q:" + dayKey(today - 40);
    for (const k of Object.keys(localStorage)) if (k.startsWith("es_q:") && k < old) localStorage.removeItem(k); }catch{}
}

// ---------- Your answers ----------
// myVotes: { "2026-12-02": { choice, t, q, share?, majority? } }, kept on this phone. On the live site the database
// has them too (my_votes), and a phone that signs in gets them back.
export const S = { today: dayNum(), myVotes: store.get("myVotes", {}) };
S.todayKey = dayKey(S.today);
export function refreshDay(){ const n = dayNum(); if (n === S.today) return false; S.today = n; S.todayKey = dayKey(n); return true; }
export const mine = (key = S.todayKey) => S.myVotes[key] || null;
export function saveVote(key, v){ S.myVotes[key] = v; store.set("myVotes", S.myVotes); }
export function dropVote(key){ delete S.myVotes[key]; store.set("myVotes", S.myVotes); }
export const answeredDays = () => Object.keys(S.myVotes).length;

// ---------- Streak ----------
// The rules live in core.js. A missed day is covered by a streak freeze (you start with one and earn another every
// 5 answers, up to 3), so one busy day never breaks it: that's the safety net.
export function streakState(){
  const s = store.get("streakState", null);
  if (!s) return { ...NO_STREAK };
  return s.v === 2 ? s : { ...s, freezes: Math.max(s.freezes || 0, FREEZES.start) };
}
export const streakNow = () => streakOn(streakState(), S.today);
export function bumpStreak(){
  const { state, used, earned } = answerOn(streakState(), S.today, answeredDays());
  store.set("streakState", { ...state, v: 2 });
  return { used, earned, streak: state.streak };
}
// The streak the database counted (my_profile), for today, else this phone's own count.
export const streakShown = () => { const d = store.get("dbStreak", null);
  return d && d.day === S.todayKey && typeof d.n === "number" ? Math.max(d.n, streakNow().current) : streakNow().current; };

// ---------- Your opinion type and your week ----------
// Once 3 of your answers have a known split: how often you side with most people.
export function profileStats(){
  const days = Object.keys(S.myVotes).filter(d => typeof S.myVotes[d].share === "number");
  const avg = days.length ? days.reduce((a, d) => a + S.myVotes[d].share, 0) / days.length : null;
  return { type: days.length < 3 ? null : avg < 40 ? "Rare thinker" : avg <= 60 ? "Free thinker" : "Mainstream",
    typed: days.length, answered: answeredDays(), maj: days.filter(d => S.myVotes[d].majority).length };
}
export function recapData(){
  const days = []; for (let n = S.today; n > S.today - 7; n--) if (S.myVotes[dayKey(n)]) days.push(n);
  if (!days.length) return null;
  const withShare = days.filter(n => typeof S.myVotes[dayKey(n)].share === "number");
  const maj = withShare.filter(n => S.myVotes[dayKey(n)].majority).length;
  const rarest = [...withShare].sort((a, b) => S.myVotes[dayKey(a)].share - S.myVotes[dayKey(b)].share)[0];
  return { answered: days.length, known: withShare.length, maj, rarest, streak: streakNow().current };
}

// ---------- Your place ----------
export const COUNTRIES = {US:"United States",IN:"India",BR:"Brazil",ID:"Indonesia",NG:"Nigeria",PK:"Pakistan",MX:"Mexico",PH:"Philippines",GB:"United Kingdom",DE:"Germany",FR:"France",ES:"Spain",IT:"Italy",CA:"Canada",AU:"Australia",JP:"Japan",KR:"South Korea",CN:"China",RU:"Russia",TR:"Turkey",EG:"Egypt",ZA:"South Africa",KE:"Kenya",GH:"Ghana",AR:"Argentina",CO:"Colombia",PE:"Peru",CL:"Chile",VN:"Vietnam",TH:"Thailand",MY:"Malaysia",BD:"Bangladesh",SA:"Saudi Arabia",AE:"UAE",PL:"Poland",NL:"Netherlands",SE:"Sweden",UA:"Ukraine",NZ:"New Zealand",IE:"Ireland",JM:"Jamaica",XX:"Somewhere else"};
export function guessCountry(){
  const saved = store.get("country"); if (saved) return saved;
  for (const l of navigator.languages || [navigator.language || ""]){ const m = /-([A-Z]{2})$/i.exec(l); if (m && COUNTRIES[m[1].toUpperCase()]) return m[1].toUpperCase(); }
  return "XX";
}
// A child's city counts as personal information, so state and city are only kept for people 13 and older.
export const bornAt = () => { const m = /^(\d{4})-(\d{2})$/.exec(store.get("born", "")); return m ? +m[1] * 12 + (+m[2] - 1) : null; };
export function ageOk(){ const b = bornAt(), now = new Date(); return b != null && now.getFullYear() * 12 + now.getMonth() - b > 13 * 12; }
export const under13 = () => bornAt() != null && !ageOk();
export const myPlace = () => { const ok = ageOk(); return { city: ok ? store.get("city", "") : "", state: ok ? store.get("state", "") : "", country: guessCountry() }; };
export const placeSet = () => { const p = myPlace(); return !!(p.city || p.state || store.get("country")); };

// ---------- Topics ----------
export const TOPICS = [["school", "School"], ["food", "Food"], ["style", "Style"], ["dating", "Dating"], ["sports", "Sports"], ["music", "Music"],
  ["money", "Money"], ["tech", "Tech"], ["rather", "Would you rather"], ["takes", "Hot takes"], ["future", "Future"], ["life", "Life"]];
export const topicName = id => (TOPICS.find(t => t[0] === id) || TOPICS.find(t => t[0] === "takes"))[1];

// Your name for your friends (first name, on this phone and with your friends), cleaned the same way everywhere.
export const cleanName = s => String(s || "").normalize("NFC").replace(/[^\p{L}\p{M} '’-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 24);
