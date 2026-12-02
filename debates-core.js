// Verd Debates: the pure rules (no page, no database), shared by debates.js, the scheduled jobs' tests and the
// load test. The database has its own copy of the ranking formula (verd_private.debate_score) and of the screening
// lists (public.blocked_terms plus verd_private.screen_text); tests/debates-core.test.mjs and tests/db-debates.test.mjs
// keep the two in step.
import { blockedText, unleet } from "./core.js";

// ---------- Ranking ----------
// score = log10(1 + weighted_votes) × (0.6 + 0.4 × split_score) × quality_factor × decay  (+ a small capped share bonus)
// The final tuning is documented in CHANGELOG-thread-2.md. Every number here is also in verd_private.debate_score.
export const RANK = {
  newAccountHours: 24,      // accounts younger than this count 0.3 of a vote
  newWeight: 0.3,
  normalWeight: 1.0,
  veteranWeight: 1.2,       // the most a long, clean history can earn
  veteranDays: 60,          // days of clean history to reach the full 1.2
  halfLifeHours: 8,         // decay within the daily window
  mindsCap: 3,              // minds changed per 100 votes, capped
  argsCap: 1,               // arguments per voter, capped
  reportPenalty: 2,         // quality loses 2 × (reports per vote), at most 0.5
  reportPenaltyMax: 0.5,
  shareBonusPer: 0.01,      // each unique share adds 1%...
  shareBonusMax: 0.1,       // ...up to 10%
  minBoard: 10              // a board shows ranks only once this many items qualify
};

// How much one account's vote counts. Accounts under 24 hours: 0.3. Normal: 1.0. Long clean histories climb to
// 1.2 (a report upheld against them resets the climb, which the database tracks as clean_since).
export function accountWeight(ageHours, cleanDays = 0){
  if (!(ageHours >= RANK.newAccountHours)) return RANK.newWeight;
  const extra = Math.max(0, Math.min(1, (cleanDays - 7) / (RANK.veteranDays - 7)));
  return round4(RANK.normalWeight + (RANK.veteranWeight - RANK.normalWeight) * extra);
}

// 1 for a 50/50 split, 0 when everyone is on one side, and 0 when nobody has voted.
export function splitScore(a, b){
  const t = a + b;
  if (!t) return 0;
  return round4(1 - 2 * Math.abs(a / t - 0.5));
}

export function qualityFactor({ votes = 0, voters = votes, minds = 0, args = 0, reports = 0 }){
  const per100 = votes ? Math.min(RANK.mindsCap, minds * 100 / votes) : 0;
  const perVoter = voters ? Math.min(RANK.argsCap, args / voters) : 0;
  const penalty = votes ? Math.min(RANK.reportPenaltyMax, RANK.reportPenalty * reports / votes) : (reports ? RANK.reportPenaltyMax : 0);
  return round4(1 + 0.15 * per100 + 0.1 * perVoter - penalty);
}

export const decay = ageHours => round4(Math.pow(0.5, Math.max(0, ageHours) / RANK.halfLifeHours));
export const shareBonus = shares => round4(1 + Math.min(RANK.shareBonusMax, RANK.shareBonusPer * Math.max(0, shares)));

// weighted: the sum of account weights of everyone counted (unique accounts only; held votes are left out by the
// caller). a/b: weighted votes on each side (Fix-it threads pass their two leading solutions).
export function rankScore({ weighted = 0, a = 0, b = 0, votes, voters, minds = 0, args = 0, reports = 0, ageHours = 0, shares = 0 }){
  const n = votes ?? Math.round(a + b);
  const s = Math.log10(1 + Math.max(0, weighted)) * (0.6 + 0.4 * splitScore(a, b))
    * qualityFactor({ votes: n, voters: voters ?? n, minds, args, reports }) * decay(ageHours) * shareBonus(shares);
  return round4(s);
}

// Ranks a list by score, highest first; ties go to the older item (it got there first), then the lower id.
export function rankList(items){
  return [...items].sort((x, y) => y.score - x.score || (x.opens_at < y.opens_at ? -1 : x.opens_at > y.opens_at ? 1 : 0) || (x.id < y.id ? -1 : 1))
    .map((x, i) => ({ ...x, rank: i + 1 }));
}
// Boards appear only once enough items qualify; before that the page lists "Today's debates" without numbers.
export const boardReady = n => n >= RANK.minBoard;

// Movement since the last snapshot: positive means it climbed.
export const moved = (now, before) => before == null ? "new" : before - now;

const round4 = x => Math.round(x * 1e4) / 1e4;

// ---------- Debater tiers ----------
// Driven by persuasion and fairness, never volume: points = 3 × minds changed + respect (upvotes given to the other
// side's arguments, capped at 5 a day by the database so nobody can farm it).
export const TIERS = [
  { name: "Rookie", at: 0, title: "Finding their voice" },
  { name: "Challenger", at: 10, title: "Makes people think" },
  { name: "Contender", at: 40, title: "Hard to argue with" },
  { name: "Orator", at: 120, title: "Changes minds" },
  { name: "Legend", at: 300, title: "Moves the room" }
];
export const tierPoints = (minds, respect) => 3 * Math.max(0, minds) + Math.max(0, respect);
export function tierFor(minds, respect){
  const p = tierPoints(minds, respect);
  let i = 0; while (i + 1 < TIERS.length && p >= TIERS[i + 1].at) i++;
  const next = TIERS[i + 1] || null;
  return { ...TIERS[i], index: i, points: p, next: next ? next.name : null, toNext: next ? next.at - p : 0 };
}

// ---------- Screening ----------
// Every topic, argument and solution goes through this before it's sent, and the database runs its own copy
// (verd_private.screen_text) before saving: "block" never goes live, "review" waits for a moderator, "ok" is live.
const SELF_HARM = [/\b(kill|hurt|cut|harm)\s*(my|your)\s*sel(f|ves)\b/i, /\bsuicid/i, /\bend (it|my life) all\b/i, /\bwant(s|ed)? to die\b/i, /\bself[\s-]?harm/i];
const THREATS = [/\b(i('| a)?m|i will|ima|gonna)\s+(going to\s+)?(kill|shoot|stab|beat|hurt|find)\s+(you|u|him|her|them)\b/i, /\byou('re| are)? (dead|going to die)\b/i, /\bbomb\b/i];
const SEXUAL = [/\b(sex|sexy|naked|nude|boobs?|dick|pussy|cock|cum|blowjob|horny|porn)\b/i];
const DOXX = [/\b\d{1,5}\s+\w+\s+(st|street|ave|avenue|rd|road|blvd|lane|ln|dr|drive|ct|court)\b/i, /\b\d{3}[-.\s]?\d{2}[-.\s]?\d{4}\b/, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i];
// Topics about one private person: "my teacher Mr Lopez", "Is Jake from my class...", "is Emma ugly". Public
// figures are fine ("Is LeBron the best ever?"), so this looks for the private framing around a capitalized name.
// The clear cases are refused; the ones that could be a celebrity or a brand ("Is Emma ugly?", "Are Crocs ugly?")
// or a plain noun at the start ("Kids from my class...") wait for a moderator. setup.sql's screen_text matches.
const RELATIONS = "teacher|coach|boss|ex|neighbou?r|classmate|cousin|sister|brother|mom|mum|dad|step\\w*|friend|bf|gf|boyfriend|girlfriend|crush|roommate|principal|manager";
const P_RELATION = new RegExp(`\\b(?:my|our|his|her|their)\\s+(?:${RELATIONS})\\s+(?:mrs?\\.?\\s+|ms\\.?\\s+|miss\\s+)?([a-z]+)`, "gi");
const P_PLACE = /\b([a-z]+)\s+(?:from|in|at)\s+(?:my|our)\s+(?:class|school|grade|team|work|office|street|building|church)\b/gi;
const P_INSULT = /\b(?:is|are)\s+([a-z]+)\s+(?:ugly|fat|dumb|stupid|a loser|a slut|annoying|weird)\b/gi;
const NAME = /^[A-Z][a-z]+$/;
// "block", "review" or null.
export function privatePerson(t){
  if ([...t.matchAll(P_RELATION)].some(m => NAME.test(m[1]))) return "block";
  const place = [...t.matchAll(P_PLACE)].filter(m => NAME.test(m[1]));
  if (place.some(m => m.index > 0)) return "block";
  if (place.length || [...t.matchAll(P_INSULT)].some(m => NAME.test(m[1]))) return "review";
  return null;
}
const BORDERLINE = [/\b(hate|stupid|idiots?|dumb|trash|garbage|losers?)\b/i, /\b(all|every)\s+(men|women|boys|girls)\s+(are|is)\b/i];

export const LIMITS = { topic: [8, 120], side: [1, 40], argument: [2, 280], solution: [4, 140], notes: [0, 500] };

export function screen(text, kind = "argument"){
  const t = String(text ?? "").trim(), reasons = [];
  const [lo, hi] = LIMITS[kind] || LIMITS.argument;
  if (t.length < lo) reasons.push("too_short");
  if (t.length > hi) reasons.push("too_long");
  if (blockedText(t)) reasons.push("blocked_terms");
  const u = unleet(t);
  if (SELF_HARM.some(r => r.test(t))) reasons.push("self_harm");
  if (THREATS.some(r => r.test(t) || r.test(u))) reasons.push("threat");
  if (SEXUAL.some(r => r.test(t) || r.test(u))) reasons.push("sexual");
  if (DOXX.some(r => r.test(t))) reasons.push("doxxing");
  if (spammy(t)) reasons.push("spam");
  const who = kind === "topic" ? privatePerson(t) : null;
  if (who === "block") reasons.push("private_person");
  const hard = reasons.filter(r => r !== "borderline");
  // Self-harm gets its own answer first: someone who wrote it should see where help is, not a filter message.
  if (hard.length) return { decision: "block", reasons: hard, help: HELP[hard.includes("self_harm") ? "self_harm" : hard[0]] || HELP.blocked_terms };
  if (who === "review") return { decision: "review", reasons: ["maybe_private"], help: "A moderator will look at this first: debates about someone who isn't a public figure aren't allowed." };
  if (BORDERLINE.some(r => r.test(t))) return { decision: "review", reasons: ["borderline"], help: "A moderator will look at this before it shows." };
  return { decision: "ok", reasons: [] };
}
// Shouting, one character over and over, or the same word five times.
function spammy(t){
  const letters = t.replace(/[^A-Za-z]/g, "");
  if (letters.length >= 12 && letters === letters.toUpperCase()) return true;
  if (/(.)\1{7,}/.test(t)) return true;
  const words = t.toLowerCase().match(/[a-z']+/g) || [];
  const seen = {}; for (const w of words) if (w.length > 2 && (seen[w] = (seen[w] || 0) + 1) >= 5) return true;
  return false;
}
export const HELP = {
  too_short: "Say a little more.",
  too_long: "That's over the limit. Trim it down.",
  blocked_terms: "Leave out slurs, contact info, links and threats.",
  self_harm: "This isn't the place for that, but people want to help: in the US call or text 988, elsewhere findahelpline.com.",
  threat: "No threats, even as a joke.",
  sexual: "Keep it clean. Verd is for everyone 13 and up.",
  doxxing: "Leave out addresses, phone numbers and emails.",
  spam: "That looks like spam. Write it the way you'd say it.",
  private_person: "Debates can't be about a private person. Make it about the idea, not someone you know."
};

// ---------- Rate limits and the pile-on guard ----------
// Arguments: 10 an hour; accounts under a day old: 3 an hour. Solutions share the same budget.
export const RATE = { perHour: 10, newPerHour: 3, newAccountHours: 24, topicsPerDay: 3, newTopicsPerDay: 1 };
export const argLimit = ageHours => ageHours < RATE.newAccountHours ? RATE.newPerHour : RATE.perHour;

// Pile-on: when 5 or more accounts under a day old post on the same side of one debate within 10 minutes, posting
// on that debate slows: everyone waits 2 minutes between arguments there and new accounts' arguments are held for
// review, until the burst passes.
export const PILE = { windowMin: 10, newAccounts: 5, slowSeconds: 120 };
export function pileOn(recent, now = Date.now()){
  const since = now - PILE.windowMin * 60000, bySide = [0, 0];
  for (const r of recent) if (r.at >= since && r.ageHours < RATE.newAccountHours) bySide[r.side]++;
  const side = bySide[0] >= bySide[1] ? 0 : 1;
  return bySide[side] >= PILE.newAccounts ? { slow: true, side, count: bySide[side], wait: PILE.slowSeconds } : { slow: false };
}

// Velocity anomaly: a burst of votes from new accounts on one item. Votes from accounts under a day old that land
// in any 5-minute window holding 20 or more of them (and making up over half that window's votes) are held: kept,
// not counted, until the anti-gaming check clears them.
export const BURST = { windowMin: 5, minNew: 20, share: 0.5 };
export function burstHolds(votes){
  // Each window starts at a vote and holds every vote in the 5 minutes after it.
  const sorted = [...votes].sort((x, y) => x.at - y.at), held = new Set();
  for (let i = 0, j = 0; i < sorted.length; i++){
    if (j < i) j = i;
    while (j + 1 < sorted.length && sorted[j + 1].at - sorted[i].at <= BURST.windowMin * 60000) j++;
    const win = sorted.slice(i, j + 1), fresh = win.filter(v => v.ageHours < RATE.newAccountHours);
    if (fresh.length >= BURST.minNew && fresh.length / win.length > BURST.share) for (const v of fresh) held.add(v.id);
  }
  return held;
}

// ---------- Arguments ----------
export const EDIT_MINUTES = 5;
export const canEdit = (createdAt, now = Date.now()) => now - createdAt < EDIT_MINUTES * 60000;
// "Best of both sides": upvotes from the other side count double, so the arguments that persuade rise.
export const bothScore = a => (a.votes_same || 0) + 2 * (a.votes_other || 0) + 3 * (a.minds_changed || 0);
export function sortArgs(list, mode = "top"){
  const key = mode === "both" ? bothScore : a => a.votes;
  return [...list].sort((x, y) => key(y) - key(x) || y.minds_changed - x.minds_changed || x.created_at - y.created_at);
}

// ---------- Verdict ----------
// A closed debate's verdict: the final split, total minds changed, the top 3 arguments (by votes, at most 2 from
// one side when the other has any) and the MVP: whoever changed the most minds, then most upvotes, then earliest.
export function verdictOf({ a = 0, b = 0, args = [] }){
  const total = a + b, minds = args.reduce((s, x) => s + (x.minds_changed || 0), 0);
  const ranked = sortArgs(args.filter(x => !x.hidden), "top");
  const top = [];
  for (const x of ranked){ if (top.length === 3) break; if (top.filter(y => y.side === x.side).length === 2 && ranked.some(y => y.side !== x.side && !top.includes(y))) continue; top.push(x); }
  for (const x of ranked){ if (top.length === 3) break; if (!top.includes(x)) top.push(x); }
  const people = {};
  for (const x of args) if (!x.hidden){ const p = people[x.user_id] ||= { user_id: x.user_id, minds: 0, votes: 0, first: x.created_at }; p.minds += x.minds_changed || 0; p.votes += x.votes || 0; if (x.created_at < p.first) p.first = x.created_at; }
  const mvp = Object.values(people).sort((x, y) => y.minds - x.minds || y.votes - x.votes || x.first - y.first)[0] || null;
  const winner = total === 0 ? null : a === b ? "tie" : a > b ? 0 : 1;
  return { total, a, b, pa: total ? Math.round(a * 100 / total) : 0, pb: total ? 100 - Math.round(a * 100 / total) : 0, minds, top, mvp: mvp && (mvp.minds || mvp.votes) ? mvp : null, winner };
}

// ---------- Honest small numbers ----------
// No invented counts: low numbers are shown as they are, framed for what they are.
export function crowdLine(n){
  if (!n) return "No votes yet. Pick a side and start it.";
  if (n < 10) return n === 1 ? "1 vote so far. Early days." : n + " votes so far. Early days.";
  return n.toLocaleString("en-US") + " votes";
}
export function closesIn(closesAt, now = Date.now()){
  const ms = closesAt - now;
  if (ms <= 0) return "Closed";
  const h = Math.floor(ms / 36e5), m = Math.ceil((ms % 36e5) / 6e4);
  return h >= 1 ? "Open for " + h + "h more" : "Open for " + m + "m more";
}

// ---------- Live pulse ----------
// "Heating up" when a debate gained at least 8 votes in the last 10 minutes and that's at least 3 times its usual
// pace. Live numbers repaint at most once every 1.5 s (batch), so they never jitter.
export function heating(recentVotes, totalVotes, openMinutes){
  const pace = openMinutes > 10 ? (totalVotes - recentVotes) / ((openMinutes - 10) / 10) : 0;
  return recentVotes >= 8 && recentVotes >= 3 * Math.max(1, pace);
}
export const PULSE_MS = 1500;
export function batcher(paint, every = PULSE_MS, clock = () => Date.now(), later = (f, ms) => setTimeout(f, ms)){
  let last = -Infinity, pending = null, timer = null;
  return value => {
    pending = value;
    if (timer) return;
    const wait = Math.max(0, last + every - clock());
    const run = () => { timer = null; last = clock(); const v = pending; pending = null; paint(v); };
    if (wait === 0) run(); else timer = later(run, wait);
  };
}

// ---------- Search ----------
export const norm = s => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9@ ]+/g, " ").replace(/\s+/g, " ").trim();
