// Verd's come-back rules: XP, levels, streaks with freezes, badges, Predict the split and the opinion type.
// No screen and no storage, so tests/rewards.test.mjs runs it in Node, and the database's reward engine
// (supabase/migrations/20261202300300_reward_engine.sql) follows the same tables: tests check the two agree.
//
// The rules that keep this rewarding and not manipulative:
//   * every reward is for something the person chose to do, and lands the moment they do it;
//   * low-effort XP has a daily cap, so grinding is pointless;
//   * a streak always has a safety net (freezes, weekend mode), a missed day never reads as a loss,
//     and calm mode hides streaks altogether;
//   * nothing here ever invents a number: every stat is counted from what really happened.

import { shares, FREEZES } from "./core.js";

// ---------- XP ----------
// Each kind of event gives XP to one person (who: "actor" is whoever did it, "author" the person it was about),
// within a daily cap per group. Events from features that aren't live yet simply never arrive.
export const XP = {
  vote:              { xp: 10,  group: "votes",   who: "actor",  label: "Answered today's question" },
  first_of_day:      { xp: 5,   group: "votes",   who: "actor",  label: "First answer of the day" },
  ask_answered:      { xp: 10,  group: "votes",   who: "actor",  label: "Answered a friend" },
  debate_vote:       { xp: 10,  group: "votes",   who: "actor",  label: "Picked a side" },
  predict_close:     { xp: 10,  group: "predict", who: "actor",  label: "Close prediction" },
  predict_mind:      { xp: 25,  group: "predict", who: "actor",  label: "Mind reader" },
  guess_right:       { xp: 5,   group: "guess",   who: "actor",  label: "Guessed a friend's pick" },
  respect_received:  { xp: 4,   group: "upvotes", who: "author", label: "Upvoted by the other side" },
  upvote_received:   { xp: 1,   group: "upvotes", who: "author", label: "Upvoted by your side" },
  mind_changed:      { xp: 10,  group: "minds",   who: "author", label: "Your argument changed a mind" },
  helpful_marked:    { xp: 8,   group: "helpful", who: "author", label: "Most helpful reply" },
  top10_entered:     { xp: 30,  group: "top",     who: "author", label: "You made a Top 10" },
  question_of_day:   { xp: 100, group: "top",     who: "author", label: "Question of the Day" }
};
// The most XP a group can give one person in one day. "votes" is the low-effort group: today's question (15)
// plus a few friend asks or debate sides, and nothing more after that, however many you tap.
export const DAILY_CAP = { votes: 60, predict: 25, guess: 20, upvotes: 40, minds: 100, helpful: 40, top: 130 };

// What one event is worth to the person it goes to, given what that group already gave them today.
export function award(kind, givenToday = 0){
  const r = XP[kind]; if (!r) return 0;
  return Math.max(0, Math.min(r.xp, DAILY_CAP[r.group] - givenToday));
}

// ---------- Levels ----------
// Fast early, slower later: level L starts at 40·(L-1)^1.7 XP, rounded to fives. Level 2 comes on the first day,
// level 5 in about ten days of answering, level 10 in about six weeks, level 30 (the top) in about a year.
export const MAX_LEVEL = 30;
export const levelStart = L => L <= 1 ? 0 : Math.round(40 * Math.pow(L - 1, 1.7) / 5) * 5;
export function levelFor(xp){
  let L = 1; while (L < MAX_LEVEL && xp >= levelStart(L + 1)) L++;
  const from = levelStart(L), to = L < MAX_LEVEL ? levelStart(L + 1) : from;
  return { level: L, xp, from, to, into: xp - from, need: Math.max(0, to - xp), progress: to > from ? (xp - from) / (to - from) : 1 };
}
// The name for a level's stretch (the database's tier_for says the same).
export const tierFor = L => L >= 30 ? "Icon" : L >= 25 ? "Legend" : L >= 15 ? "Sage" : L >= 10 ? "Veteran" : L >= 4 ? "Regular" : "Newcomer";
// Every level from 2 to 30 gives one thing to use: a theme, an accent, a title, an avatar piece or a share-card
// style. All earned by playing, never sold. Each id is the item's own (theme.js, avatar.js), opening at this level;
// tests/rewards.test.mjs checks every level has one and every item really opens there.
export const LEVEL_REWARDS = {
  2:  { kind: "avatar", part: "extra", id: "shades",   label: "Shades for your avatar" },
  3:  { kind: "theme",  id: "aurora",  label: "The Aurora theme" },
  4:  { kind: "title",  id: "regular", label: "The title Regular" },
  5:  { kind: "theme",  id: "sunset",  label: "The Sunset theme" },
  6:  { kind: "avatar", part: "extra", id: "cap",      label: "A cap for your avatar" },
  7:  { kind: "theme",  id: "forest",  label: "The Forest theme" },
  8:  { kind: "accent", id: "gold",    label: "The Gold accent" },
  9:  { kind: "theme",  id: "mono",    label: "The Mono theme" },
  10: { kind: "title",  id: "veteran", label: "The title Veteran" },
  11: { kind: "accent", id: "rose",    label: "The Rose accent" },
  12: { kind: "avatar", part: "extra", id: "crown",    label: "A crown for your avatar" },
  13: { kind: "avatar", part: "shape", id: "hex",      label: "The hexagon avatar shape" },
  14: { kind: "share",  id: "minimal", label: "The Minimal share card" },
  15: { kind: "title",  id: "sage",    label: "The title Sage" },
  16: { kind: "avatar", part: "eyes",  id: "stars",    label: "Starry eyes for your avatar" },
  17: { kind: "accent", id: "ice",     label: "The Ice accent" },
  18: { kind: "avatar", part: "color", id: "8",        label: "The Silver avatar colour" },
  19: { kind: "accent", id: "lime",    label: "The Lime accent" },
  20: { kind: "avatar", part: "extra", id: "halo",     label: "A halo for your avatar" },
  21: { kind: "avatar", part: "mouth", id: "tongue",   label: "A cheeky grin for your avatar" },
  22: { kind: "avatar", part: "extra", id: "bow",      label: "A bow for your avatar" },
  23: { kind: "accent", id: "dusk",    label: "The Dusk accent" },
  24: { kind: "avatar", part: "shape", id: "blob",     label: "The blob avatar shape" },
  25: { kind: "title",  id: "legend",  label: "The title Legend" },
  26: { kind: "avatar", part: "color", id: "9",        label: "The Charcoal avatar colour" },
  27: { kind: "share",  id: "bold",    label: "The Bold share card" },
  28: { kind: "avatar", part: "extra", id: "antenna",  label: "An antenna for your avatar" },
  29: { kind: "avatar", part: "eyes",  id: "hearts",   label: "Heart eyes for your avatar" },
  30: { kind: "title",  id: "icon",    label: "The title Icon" }
};
// The reward for each level from..to (a jump of several levels gets all of them).
export const rewardsBetween = (from, to) => Object.entries(LEVEL_REWARDS).filter(([L]) => +L > from && +L <= to).map(([L, r]) => ({ level: +L, ...r }));
export const unlockedBy = level => Object.entries(LEVEL_REWARDS).filter(([L]) => +L <= level).map(([, r]) => r);

// ---------- Streaks ----------
// Days in a row you answered today's question. Everyone starts with one freeze and earns another every 7 days
// answered, holding up to 2. A freeze covers a missed day by itself. Weekend mode (optional): Saturdays and Sundays
// never break a streak. Missing more days than your freezes cover starts a new streak; your longest is kept.
export const FREEZE = FREEZES;   // core.js: { start: 1, every: 7, max: 2 }, the one copy the app and the database follow
export const NEW_STREAK = { last: -99, streak: 0, freezes: FREEZE.start, longest: 0, answered: 0 };
export const dow = n => ((2 + n) % 7 + 7) % 7;   // day 0 (2026-11-17) was a Tuesday: 0 is Sunday, 6 Saturday
export const isWeekend = n => dow(n) === 0 || dow(n) === 6;
// Days that count as missed between two answers (exclusive), skipping weekends in weekend mode.
export function missedBetween(a, b, weekend){
  let k = 0; for (let d = a + 1; d < b; d++) if (!(weekend && isWeekend(d))) k++; return k;
}
// Where a streak stands on `day`: alive or resting, and the freezes a missed stretch would use.
export function streakAt(s, day, { weekend = false } = {}){
  if (s.last === day) return { ...s, alive: true, current: s.streak, missed: 0, resting: false };
  const missed = s.last < 0 ? Infinity : missedBetween(s.last, day, weekend);
  const alive = s.streak > 0 && missed <= s.freezes;
  // "Resting": yesterday (or the weekend) went unanswered but a freeze has it covered. Never a guilt message.
  return { ...s, alive, current: alive ? s.streak : 0, missed, resting: alive && missed > 0 };
}
// Answering on `day`: the new state, how many freezes covered missed days, and whether a freeze was earned.
export function answer(s, day, { weekend = false } = {}){
  if (s.last === day) return { state: s, used: 0, earned: false, fresh: false };
  const now = streakAt(s, day, { weekend });
  const used = now.alive ? now.missed : 0, streak = now.alive ? s.streak + 1 : 1, answered = (s.answered || 0) + 1;
  let freezes = s.freezes - used;
  const earned = answered % FREEZE.every === 0 && freezes < FREEZE.max;
  if (earned) freezes++;
  return { state: { last: day, streak, freezes, longest: Math.max(s.longest || 0, streak), answered }, used, earned, fresh: !now.alive && s.streak > 0 };
}
// Replays every answered day (a sorted or unsorted list of day numbers) from scratch. The database does the same.
export function streakFrom(daysAnswered, { weekend = false } = {}){
  let s = { ...NEW_STREAK }; const log = [];
  for (const d of [...new Set(daysAnswered)].sort((a, b) => a - b)){ const r = answer(s, d, { weekend }); s = r.state; if (r.used) log.push({ day: d, used: r.used }); }
  return { ...s, froze: log };
}
// The line under a streak. Friendly in every case: what helps next, never what was lost.
const days = n => n + (n === 1 ? " day" : " days");
export function streakLine(s, day, opts = {}){
  const st = streakAt(s, day, opts);
  if (!s.answered) return "Answer today's question to start a streak.";
  if (s.last === day && st.streak === 1 && (s.longest || 0) > 1) return "New streak started. Your longest is " + days(s.longest) + ".";
  if (!st.alive) return (s.longest || 0) > 1 ? "Start a new streak today. Your longest is " + days(s.longest) + "." : "Start a new streak today.";
  if (st.resting) return "Your streak is resting. A freeze has it covered: answer today to keep it going.";
  if (s.last !== day) return "Answer today to make it " + days(st.streak + 1) + ".";
  if (st.freezes) return (st.freezes === 1 ? "1 freeze" : st.freezes + " freezes") + " saved. A freeze covers a missed day by itself.";
  const k = FREEZE.every - (s.answered % FREEZE.every);
  return "Answer " + days(k).replace(" day", " more day") + " to earn a freeze.";
}
// The note when a freeze did its job.
export const freezeNote = used => used === 1 ? "Your freeze kept your streak." : "Your freezes kept your streak (" + used + " days covered).";

// ---------- Predict the split ----------
// Before the reveal you guess what share of the world picked your answer. Within 3 points is a Mind reader
// (+25 XP), within 10 is close (+10 XP). Skipping is one tap and costs nothing.
export function predictScore(guess, actual){
  if (typeof guess !== "number" || typeof actual !== "number") return null;
  const off = Math.abs(Math.round(guess) - Math.round(actual));
  if (off <= 3) return { off, kind: "predict_mind", xp: XP.predict_mind.xp, label: "Mind reader", line: off === 0 ? "Exactly right. Mind reader." : "Off by " + off + ". Mind reader." };
  if (off <= 10) return { off, kind: "predict_close", xp: XP.predict_close.xp, label: "Close", line: "Off by " + off + ". Close call." };
  return { off, kind: null, xp: 0, label: "Missed", line: "Off by " + off + ". The world surprised you." };
}
// Prediction accuracy: 100 minus the average miss, over every prediction made. null before the first.
export function accuracy(offs){
  if (!offs.length) return null;
  return Math.max(0, Math.round(100 - offs.reduce((a, b) => a + b, 0) / offs.length));
}
// Best oracle among friends this month: the lowest average miss, with at least 5 predictions so one lucky
// guess can't top it, ties to whoever made more.
export function bestOracle(people, min = 5){
  return people.filter(p => p.offs.length >= min)
    .map(p => ({ ...p, avg: p.offs.reduce((a, b) => a + b, 0) / p.offs.length, acc: accuracy(p.offs) }))
    .sort((a, b) => a.avg - b.avg || b.offs.length - a.offs.length);
}

// ---------- The verdict moment ----------
// Your answer's share: in the majority (a soft glow), a rare take (under 15%: its own flair), or in between.
export function verdictFlair(counts, mine){
  const s = shares(counts)[mine];
  if (s < 15) return { kind: "rare", share: s, line: "Rare take. Only " + s + "% picked this." };
  if (s > 50) return { kind: "majority", share: s, line: "You're with the majority." };
  return { kind: "split", share: s, line: "" };
}

// ---------- Opinion type ----------
// Entertainment only, and labelled so. After 5 answers with a known split, a label from how your picks line up
// with everyone's. It's worked out again every 14 days, so it moves as you do.
export const TYPE_AFTER = 5, TYPE_EVERY = 14;
export const TYPES = {
  contrarian:   { name: "The Contrarian",    line: "You often land on the less popular side, and you're fine with that." },
  crowd:        { name: "The Crowd Pleaser", line: "Your picks usually match most people's. You read the room well." },
  wildcard:     { name: "The Wildcard",      line: "Sometimes with the crowd, sometimes way off on your own. Hard to predict." },
  moderate:     { name: "The Moderate",      line: "You tend to land near the middle, where the splits are close." }
};
// shares: your answer's share (0-100) on each day with a known split, oldest first.
export function opinionType(shareList){
  if (shareList.length < TYPE_AFTER) return null;
  const n = shareList.length, avg = shareList.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(shareList.reduce((a, b) => a + (b - avg) ** 2, 0) / n);
  const rare = shareList.filter(s => s < 35).length / n, big = shareList.filter(s => s >= 65).length / n;
  let id;
  if (rare >= .25 && big >= .25 && sd >= 20) id = "wildcard";
  else if (avg < 45) id = "contrarian";
  else if (avg >= 60) id = "crowd";
  else id = "moderate";
  return { id, ...TYPES[id], basedOn: n };
}
// The type to show on `day`: the saved one until 14 days have passed, then a fresh one.
export function typeFor(saved, shareList, day){
  if (saved && day - saved.day < TYPE_EVERY && saved.basedOn >= TYPE_AFTER) return saved;
  const t = opinionType(shareList);
  return t ? { ...t, day } : null;
}

// ---------- Badges ----------
// Families with steps. Locked ones show as silhouettes with what earns them, so there's something to aim for.
// stats: { longest, minority, oracle3, mindsChanged, respectGiven, helpful, first50, top10, qotd, answered, friends }
export const BADGES = [
  { id: "streak",     name: "Streak",           stat: "longest",      steps: [3, 7, 30, 100], unit: n => n + "-day streak" },
  { id: "rare",       name: "Rare Take",        stat: "minority",     steps: [5],             unit: n => "Side with the minority " + n + " times" },
  { id: "oracle",     name: "Oracle",           stat: "oracle3",      steps: [5],             unit: n => "Predict within 3% " + n + " times" },
  { id: "peacemaker", name: "Peacemaker",       stat: s => Math.max(s.mindsChanged >= 3 ? 1 : 0, s.respectGiven >= 25 ? 1 : 0), steps: [1], unit: () => "Change 3 minds, or give 25 Respect upvotes" },
  { id: "advisor",    name: "Advisor",          stat: "helpful",      steps: [5],             unit: n => n + " most-helpful replies" },
  { id: "first50",    name: "First 50",         stat: "first50",      steps: [1],             unit: () => "Vote within the first 50 on a question" },
  { id: "top10",      name: "Top 10",           stat: "top10",        steps: [1],             unit: () => "Write a question or start a debate that makes a Top 10" },
  { id: "qotd",       name: "Question of the Day", stat: "qotd",      steps: [1],             unit: () => "Write the Question of the Day" }
];
const statOf = (b, s) => typeof b.stat === "function" ? b.stat(s) : (s[b.stat] || 0);
// Every badge with its level (0 = locked), progress to the next step and the line that says how to get it.
export function badgeBook(stats){
  return BADGES.map(b => {
    const v = statOf(b, stats), lv = b.steps.filter(t => v >= t).length, next = b.steps[lv];
    return { id: b.id, name: b.name, level: lv, max: b.steps.length, value: v, locked: lv === 0,
      next: next ?? null, how: next != null ? b.unit(next) : b.unit(b.steps[b.steps.length - 1]),
      progress: next != null ? Math.min(1, v / next) : 1 };
  });
}
// Badges earned between two sets of stats (for the moment one unlocks).
export function newBadges(before, after){
  const a = badgeBook(before), b = badgeBook(after);
  return b.filter((x, i) => x.level > a[i].level);
}

// ---------- Weekly recap ----------
// Sunday's card: answers, rarest take, best prediction and top friend match, from real data only.
// week: [{ day, share, off, question, answer }] for the last 7 days; matches: [{ name, agree, of }].
export function weeklyRecap(week, matches = []){
  const answered = week.length;
  if (!answered) return null;
  const known = week.filter(w => typeof w.share === "number");
  const rarest = known.length ? [...known].sort((a, b) => a.share - b.share)[0] : null;
  const preds = week.filter(w => typeof w.off === "number");
  const best = preds.length ? [...preds].sort((a, b) => a.off - b.off)[0] : null;
  const top = matches.filter(m => m.of >= 3).sort((a, b) => b.agree / b.of - a.agree / a.of || b.of - a.of)[0] || null;
  return { answered, rarest, best, top };
}
