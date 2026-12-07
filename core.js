// Verd's rules for what the numbers allow it to say. No screen, no storage, so tests can run it in Node.
// The rule everywhere: a split is only shown when the database says it has met its minimum sample size.
// Levels below their minimum arrive with counts: null, and every line here rolls up past them.

export const sum = a => a.reduce((x, y) => x + y, 0);
export const pct = (n, t) => t ? Math.round(n * 100 / t) : 0;
export const countsOf = level => level && level.counts ? level.counts : null;
export const num = n => n.toLocaleString("en-US");

// Whole percentages that always add up to exactly 100 (largest remainder), so two bars never read 49 and 50.
export function shares(counts){
  const total = sum(counts); if (!total) return counts.map(() => 0);
  const raw = counts.map(c => c * 100 / total), out = raw.map(Math.floor);
  let left = 100 - sum(out);
  for (const [, i] of raw.map((r, i) => [r - out[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1])){ if (left-- <= 0) break; out[i]++; }
  return out;
}

// The answer with the most votes, or -1 when the top is tied.
export function leader(counts){
  const max = Math.max(...counts);
  return counts.filter(c => c === max).length > 1 ? -1 : counts.indexOf(max);
}

export const LOCAL = ["city", "state", "country"];   // most local first; world is the last roll-up

// The most local level whose split can be shown, or null. A level under its minimum is skipped.
export function localLevel(res){
  for (const k of LOCAL) if (countsOf(res && res[k])) return k;
  return null;
}

// Where today's question stands, from the screen's point of view.
//   open: you haven't answered · loading: no results yet · device: no database, nothing to count
//   offline: your answer is waiting to be sent · counting: sent, the count is on its way
//   locked: counted, but fewer votes than the minimum · revealed: the verdict can be shown
//   error: sent, but the count couldn't be loaded (failed: the last try to load it failed)
export function dayState({ mine, mode, res, waiting, failed }){
  if (mine == null) return "open";
  if (mode === "device") return "device";
  if (waiting) return "offline";
  if (!res) return failed ? "error" : "loading";
  if (!res.visible) return "counting";
  return countsOf(res.world) ? "revealed" : "locked";
}

// The line under today's question before you answer.
export function promptLine(res, mode){
  if (mode === "device" || !res || !res.world) return "Tap your answer.";
  const n = res.world.n;
  if (!n) return "Be the first to answer today.";
  const people = num(n) + (n === 1 ? " person" : " people");
  if (n < 50) return people + " so far. Be one of the first 50 to vote.";
  return people + " answered. Tap to see the verdict.";
}

// The headline once the verdict is in. Only called with counts that met the minimum.
export function verdictMain(counts, mine){
  const s = shares(counts), share = s[mine], top = [...s].sort((a, b) => b - a);
  if (top[0] - top[1] <= 8) return "It's neck and neck.";
  if (share === 0) return "Almost nobody picked that. Rare club.";
  if (share < 35) return "Only " + share + "% are with you. Rare club.";
  if (share >= 75) return share + "% agree with you.";
  return share + "% are on your side.";
}

// A short second line about the split, for when the headline is about your guess.
export function flavor(counts, mine){
  const s = shares(counts), share = s[mine], top = [...s].sort((a, b) => b - a);
  if (top[0] - top[1] <= 8) return "It's neck and neck.";
  if (share < 35) return "Rare club.";
  if (share >= 75) return "Most people are with you.";
  return "";
}

// The guess before the reveal: how many people picked the same answer as you?
export const GUESSES = [["most", "Most"], ["half", "About half"], ["few", "Few"]];
export const bucket = share => share >= 60 ? "most" : share >= 40 ? "half" : "few";
export function guessLine(guess, share){
  if (bucket(share) === guess) return "You called it. " + share + "% are with you.";
  return "You guessed " + { most: "most people", half: "about half", few: "only a few" }[guess] + ". It's " + share + "%.";
}

// Before the minimum: how far along the count is, in plain numbers.
export function lockedLines(res){
  const n = res && res.world ? res.world.n : 0, min = (res && res.min && res.min.world) || 10, left = Math.max(1, min - n);
  return [
    n <= 1 ? "You're the first voter today." : "You're one of the first " + num(n) + " voters.",
    left + (left === 1 ? " more vote" : " more votes") + " until the verdict unlocks."
  ];
}

// One true line under the verdict. names: { city, state, country } as the person wrote them.
// It uses the most local level that met its minimum; if the level you set is still too small,
// it rolls up, and only says "you're early" when nothing below the world level is big enough yet.
export function pickTeaser(res, mine, names){
  const world = countsOf(res && res.world); if (!world || mine == null) return "";
  const k = localLevel(res), name = k && names[k];
  if (k && name){
    const c = countsOf(res[k]), share = shares(c)[mine], lead = leader(c), wlead = leader(world);
    if (lead >= 0 && wlead >= 0 && lead !== wlead) return "Plot twist: " + name + " went the other way.";
    return share ? name + " is " + share + "% with you." : "Nobody in " + name + " picked that. Yet.";
  }
  const early = LOCAL.find(x => res[x] && !countsOf(res[x]));
  if (!early) return "";
  const who = names[early] || (early === "city" ? "Your city" : early === "state" ? "Your state" : "Your country");
  return who + " doesn't have enough votes yet. You're early.";
}

// ---------- Days ----------
// A question day starts at midnight in Los Angeles. Days are numbered from the first question: day 0 is No. 1.
// The database is the clock: it says which day it is and when the next one opens. Until it has been asked (or with
// no connection) the phone works it out the same way. The database is never behind Los Angeles: before it moved to
// Pacific days it followed UTC, which is ahead.
export const DAY_MS = 864e5;
// Los Angeles time by the US rule (since 2007): daylight time from 2 AM on the second Sunday of March to 2 AM on the
// first Sunday of November. Worked out with arithmetic, not Intl: a time-zone formatter loads the browser's zone
// data, which costs a long task on a slow phone before the question shows. tests/core.test.mjs checks it against
// Intl for every hour of several years. index.html's first-paint script has the same few lines.
export function laOffset(t){
  const y = new Date(t).getUTCFullYear(), sun = (m, nth) => { const d = new Date(Date.UTC(y, m, 1)).getUTCDay(); return 1 + (7 - d) % 7 + 7 * (nth - 1); };
  return t >= Date.UTC(y, 2, sun(2, 2), 10) && t < Date.UTC(y, 10, sun(10, 1), 9) ? -7 * 36e5 : -8 * 36e5;
}
const two = n => String(n).padStart(2, "0");
const laParts = t => { const d = new Date(t + laOffset(t)); return { year: String(d.getUTCFullYear()), month: two(d.getUTCMonth() + 1), day: two(d.getUTCDate()), hour: two(d.getUTCHours()) }; };
// The date in Los Angeles at moment t, as "2026-11-30".
export function pacificDate(t){ const p = laParts(t); return p.year + "-" + p.month + "-" + p.day; }
export const dayIndex = (date, start) => Math.round((Date.parse(date + "T00:00:00Z") - Date.parse(start + "T00:00:00Z")) / DAY_MS);
export const dayDate = (n, start) => new Date(Date.parse(start + "T00:00:00Z") + n * DAY_MS).toISOString().slice(0, 10);
// The moment a date begins in Los Angeles: 08:00 UTC in winter, 07:00 UTC in summer.
export function pacificMidnight(date){
  for (const h of ["07", "08"]){ const t = Date.parse(date + "T" + h + ":00:00Z"); const p = laParts(t); if (p.year + "-" + p.month + "-" + p.day === date && p.hour === "00") return t; }
  return Date.parse(date + "T08:00:00Z");
}
// The question day at moment t. server: what the database said last ({ n: its day, until: when the next opens, ms}).
export function dayAt(t, start, server){
  const local = dayIndex(pacificDate(t), start);
  if (!server || typeof server.n !== "number") return local;
  return t < server.until ? server.n : Math.max(local, server.n + 1);
}
// When the question after day n opens.
export function nextOpen(n, start, server){
  return server && server.n === n && server.until ? server.until : pacificMidnight(dayDate(n + 1, start));
}

// The question for day n the way the database picks it (verd_private.question_for): the day's own question, or for a
// day nobody queued, a rerun of an older one, the same one for everyone. rows: { day number: [text, answers, topic] }
// for the days that have their own question.
export function questionFor(n, rows){
  if (rows[n]) return rows[n];
  const before = Object.keys(rows).map(Number).filter(d => d < n).sort((a, b) => a - b);
  return before.length ? rows[before[(n - before[0]) % before.length]] : null;
}

// Time left until the next question, as people say it: "6h 12m", "12m", "1m".
export function countdown(ms){
  const mins = Math.max(1, Math.ceil(ms / 60000)), h = Math.floor(mins / 60), m = mins % 60;
  return h ? h + "h " + m + "m" : m + "m";
}
export const inDays = k => k === 1 ? "tomorrow" : "in " + k + " days";

// The line about public posts. w: the account's public_wait from the database (every: now, min: after the first
// week, in minutes); left: minutes until the next public post can go.
const minutes = n => n + (n === 1 ? " minute" : " minutes");
export function publicWaitNote(w, left){
  if (left > 0) return "Your next public post can go in " + minutes(left) + ".";
  if (w.every <= w.min) return "You can post publicly every " + minutes(w.every) + ".";
  return "You can post publicly every " + minutes(w.every) + " in your first week, then every " + minutes(w.min) + ".";
}

// ---------- Streaks ----------
// Days in a row you answered. Freezes cover missed days by themselves, and they're easy to get: everyone starts
// with one and earns another for every 7 days answered (in a row or not), holding up to 2. Missing more days than
// your freezes cover starts a fresh streak. Your best is kept, and nothing ever says you lost something.
export const FREEZES = { start: 1, every: 7, max: 2 };   // Thread 3 (Workstream 10): a freeze every 7 days, 2 held
export const NO_STREAK = { last: -99, streak: 0, freezes: FREEZES.start, best: 0 };
const days = n => n + (n === 1 ? " day" : " days");

// Where a streak stands on day `today`. s.last is the day number of your last answer.
export function streakOn(s, today){
  const gap = today - s.last - 1;   // days missed since your last answer, not counting today
  const alive = s.last === today || (s.streak > 0 && gap <= s.freezes);
  return { ...s, gap, alive, current: alive ? s.streak : 0 };
}
// Answering on `today`, your `answered`th day overall: the new state, the freezes that covered missed days, and
// whether this answer earned a freeze.
export function answerOn(s, today, answered){
  if (s.last === today) return { state: s, used: 0, earned: false };
  const now = streakOn(s, today), used = now.alive ? Math.max(0, now.gap) : 0, streak = now.alive ? s.streak + 1 : 1;
  let freezes = s.freezes - used;
  const earned = answered > 0 && answered % FREEZES.every === 0 && freezes < FREEZES.max;
  if (earned) freezes += 1;
  return { state: { last: today, streak, freezes, best: Math.max(s.best, streak) }, used, earned };
}
// The line under your streak: what helps next. A missed day never reads as a loss.
export function streakNote(s, today, answered){
  const st = streakOn(s, today);
  if (!answered) return "Answer today's question to start your streak.";
  if (st.best > 1 && (!st.alive || (st.last === today && st.streak === 1))) return "Fresh start. Your best is " + days(st.best) + ".";
  if (!st.alive) return "Answer today's question to start a new streak.";
  if (st.last !== today){
    const spare = st.freezes - Math.max(0, st.gap);
    return "Answer today to make it " + days(st.streak + 1) + "." + (spare > 0 ? " If you can't, a freeze covers it." : "");
  }
  if (st.freezes) return (st.freezes === 1 ? "1 streak freeze" : st.freezes + " streak freezes") + " saved. A freeze covers a missed day by itself.";
  const k = FREEZES.every - answered % FREEZES.every;
  return "Answer " + k + (k === 1 ? " more day" : " more days") + " to earn a streak freeze.";
}

// ---------- Words that are never allowed ----------
// The same kinds of things the database refuses (blocked_terms in setup.sql), caught before sending.
// Each pattern is checked on the text as written and with the swaps people use to dodge a filter undone.
// Slurs: setup.sql has each of these too (with \m and \M for \b), and tests/db.test.mjs keeps the lists equal.
export const SLURS = [/\bn+[i1!l|*]+g{2,}(a+|e+r+|u+h*|a+h+|r+e+s+)?[sz]?\b/i, /\bn+[i1!l|*]+g+(l+e+t+|r+a+)s?\b/i,
  /\bf+[a4@*]+g+(o+t+|i+t+|e+t+|y|i+e+r?)?s?\b/i, /\bd+y+k+e+s?\b/i, /\bt+r+a+n+(y+|i+e+)s?\b/i,
  /\bs+h+e+-?m+a+l+e+s?\b/i, /\bl+e+s+b+o+s?\b/i,
  /\b(r+e+)?t+a+r+d+(s|e+d+|o+s?)?\b/i, /\bm+o+n+g+o+l+o+i+d+s?\b/i,
  /\bk+[i1!y]+k+e+s?\b/i, /\bc+h+[i1!]+n+k+(s|y)?\b/i, /\bg+o{2,}k+s?\b/i, /\bs+p+[i1!]+(c+k*|k+)s?\b/i,
  /\bw+e+t+-?b+a+c+k+s?\b/i, /\bb+e+a+n+e+r+s?\b/i, /\bc+o{2,}n+s?\b/i, /\bj+[i1!]+g+a+b+o+s?\b/i,
  /\bp+o+r+c+h+[\s-]*m+o+n+k+e+y+s?\b/i, /\bj+u+n+g+l+e+[\s-]*b+u+n+(y+|i+e+)s?\b/i,
  /\b(t+o+w+e+l+|r+a+g+|z+i+p+e+r+)-?h+e+a+d+s?\b/i, /\bp+a+k+i+s?\b/i, /\br+e+d+s+k+i+n+s?\b/i,
  /\bs+q+u+a+w+s?\b/i, /\bg+y+p+o+s?\b/i, /\bk+a+f{2,}[i1!]+r+s?\b/i];
export const BLOCK = [/\d[\d\s().-]{6,}\d/, /@\w/, /https?:|www\./i, /\.(com|net|org|io|gg|me|ly)\b/i, /\b(kill|kys|die)\b/i, /\b(dm|snap|add|text|hmu)\s+me\b/i, /\bhmu\b/i,
  /\bmy\s+(snap|snapchat|insta|ig|discord|number|addy|address)\b/i, /\b(send|show)\s+(me\s+)?(a\s+)?(pics?|nudes?|photos?)\b/i,
  /\bhow old (are|r) (you|u)\b/i, /\bwhere do (you|u) live\b/i, /\b(nudes?|sext(ing)?|porn|onlyfans|horny)\b/i, ...SLURS];
// The worst two spelled out with spaces or dots (n i g g a): checked with everything but letters taken out.
export const SQUEEZED = [/(^|[^s])nigg+(er|a(?!rd)|uh|ah)/, /fagg+(o|i|e)t/];
// n1gg3r is nigger, ni99a is nigga and f@g is fag. The database undoes the same swaps (verd_private.unleet).
const LEET = { 0: "o", 1: "i", 3: "e", 4: "a", "@": "a", $: "s", 5: "s", 7: "t", 9: "g", 6: "g" };
export const unleet = t => String(t ?? "").toLowerCase().replace(/[0134@$5796]/g, c => LEET[c]);
export function blockedText(t){
  const u = unleet(t), letters = u.replace(/[^a-z]/g, "");
  return BLOCK.some(r => r.test(t) || r.test(u)) || SQUEEZED.some(r => r.test(letters));
}
export const BLOCK_MSG = "Leave out slurs, contact info, links, threats, and asking for pictures or someone's age.";

// ---------- A post's answers (posts with 2 to 4 answers: polls) ----------
// The answers of a post in its own order. Two photos: This one or That one. None of its own: Yes or No.
// Advice posts have none (friends answer in the comments).
export function postAnswers(p){
  if (!p || p.kind === "advice") return [];
  if (+p.photos === 2) return ["This one", "That one"];
  return [p.a || "Yes", p.b || "No", p.c, p.d].filter(Boolean);
}
// Which answer a vote is, 0 to 3. The database keeps the first two as 1 and -1 (judge_post's Yes and No), the
// third and fourth as 2 and 3. The app also keeps true and false for the first two.
export function pickIndex(v){
  if (v === true || v === 1) return 0;
  if (v === false || v === -1) return 1;
  if (v === 2 || v === 3) return v;
  return null;
}
// How many picked each answer, as many numbers as the post has answers.
export function postCounts(p){
  const k = postAnswers(p).length || 2;
  const all = Array.isArray(p.counts) ? p.counts : [p.yes, p.no, 0, 0];
  return Array.from({ length: k }, (_, i) => Math.max(0, +all[i] || 0));
}
// A post can be edited for 5 minutes after it went up, by its owner.
export const EDIT_MS = 5 * 60 * 1000;
export const canEdit = (p, now = Date.now()) => !!(p && p.mine && p.t && now - p.t < EDIT_MS && p.status !== "rejected" && p.status !== "removed");
