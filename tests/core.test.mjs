// Unit checks for core.js: Verd only phrases numbers that met their minimum sample size.
//   cd tests && node --test core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shares, leader, localLevel, dayState, promptLine, verdictMain, lockedLines, pickTeaser, guessLine, bucket, flavor, countdown, inDays, NO_STREAK, streakOn, answerOn, streakNote, publicWaitNote, postAnswers, pickIndex, postCounts, canEdit, EDIT_MS,
  pacificDate, pacificMidnight, dayIndex, dayDate, dayAt, nextOpen, questionFor } from '../core.js';

const MIN = { world: 10, country: 30, state: 30, city: 30 };
// Builds a results object the way the database sends it: counts are null below the minimum.
function results(levels, { visible = true, mine = 0 } = {}){
  const r = { mode: 'live', mine, visible, min: MIN, world: null, country: null, state: null, city: null };
  for (const [k, counts] of Object.entries(levels)){
    const n = counts.reduce((a, b) => a + b, 0);
    r[k] = { n, counts: visible && n >= MIN[k] ? counts : null };
  }
  return r;
}
const names = { city: 'Austin', state: 'Texas', country: 'United States' };

test('percentages always add up to exactly 100', () => {
  assert.deepEqual(shares([1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(shares([2, 1]), [67, 33]);
  assert.deepEqual(shares([0, 0]), [0, 0]);
  for (let i = 0; i < 2000; i++){
    const c = Array.from({ length: 2 + (i % 3) }, () => Math.floor(Math.random() * 500));
    if (c.some(Boolean)) assert.equal(shares(c).reduce((a, b) => a + b, 0), 100, String(c));
  }
});

test('a tie at the top has no leader', () => {
  assert.equal(leader([5, 5]), -1);
  assert.equal(leader([5, 7, 7]), -1);
  assert.equal(leader([9, 7]), 0);
});

test('below the world minimum there is no verdict, only the count', () => {
  const r = results({ world: [4, 3] });
  assert.equal(r.world.counts, null);
  assert.equal(dayState({ mine: 0, mode: 'live', res: r }), 'locked');
  assert.equal(pickTeaser(r, 0, names), '');
  const [main, sub] = lockedLines(r);
  assert.equal(main, "You're one of the first 7 voters.");
  assert.equal(sub, '3 more votes until the verdict unlocks.');
  assert.doesNotMatch(main + sub, /%/);
  assert.deepEqual(lockedLines(results({ world: [1, 0] })), ["You're the first voter today.", '9 more votes until the verdict unlocks.']);
  assert.equal(lockedLines(results({ world: [5, 4] }))[1], '1 more vote until the verdict unlocks.');
});

test('at the world minimum the verdict appears', () => {
  const r = results({ world: [7, 3] });
  assert.equal(dayState({ mine: 0, mode: 'live', res: r }), 'revealed');
  assert.equal(verdictMain(r.world.counts, 0), '70% are on your side.');
  assert.equal(verdictMain(r.world.counts, 1), 'Only 30% are with you. Rare club.');
  assert.equal(verdictMain([52, 48], 0), "It's neck and neck.");
  assert.equal(verdictMain([80, 20], 0), '80% agree with you.');
});

test('a city under its minimum rolls up to the state, then the country', () => {
  // city 12 votes (< 30), state 40 votes: the state line shows, never the city's numbers
  let r = results({ world: [60, 40], country: [40, 20], state: [30, 10], city: [9, 3] });
  assert.equal(localLevel(r), 'state');
  assert.equal(pickTeaser(r, 0, names), 'Texas is 75% with you.');
  // state too small as well: roll up to the country
  r = results({ world: [60, 40], country: [40, 20], state: [20, 5], city: [9, 3] });
  assert.equal(localLevel(r), 'country');
  assert.equal(pickTeaser(r, 0, names), 'United States is 67% with you.');
});

test("when nothing local is big enough it says you're early, with no numbers", () => {
  const r = results({ world: [60, 40], country: [20, 5], state: [9, 5], city: [2, 1] });
  assert.equal(localLevel(r), null);
  assert.equal(pickTeaser(r, 0, names), "Austin doesn't have enough votes yet. You're early.");
  assert.equal(pickTeaser(r, 0, { country: 'United States' }), "Your city doesn't have enough votes yet. You're early.");
  const onlyCountry = results({ world: [60, 40], country: [20, 5] });
  assert.equal(pickTeaser(onlyCountry, 0, names), "United States doesn't have enough votes yet. You're early.");
});

test('a plot twist needs both sides to have met their minimum', () => {
  const r = results({ world: [60, 40], country: [10, 25] });
  assert.equal(pickTeaser(r, 0, names), 'Plot twist: United States went the other way.');
  const small = results({ world: [60, 40], country: [3, 25] });  // 28 < 30
  assert.doesNotMatch(pickTeaser(small, 0, names), /Plot twist/);
});

test("you can't see today's split before you answer", () => {
  const r = results({ world: [60, 40], country: [40, 20] }, { visible: false, mine: null });
  assert.equal(r.world.counts, null);
  assert.equal(dayState({ mine: null, mode: 'live', res: r }), 'open');
  assert.equal(promptLine(r, 'live'), '100 people answered. Tap to see the verdict.');
});

test('the prompt before you answer is honest about small numbers', () => {
  assert.equal(promptLine(null, 'device'), 'Tap your answer.');
  assert.equal(promptLine(results({ world: [0, 0] }, { visible: false, mine: null }), 'live'), 'Be the first to answer today.');
  assert.equal(promptLine(results({ world: [1, 0] }, { visible: false, mine: null }), 'live'), '1 person so far. Be one of the first 50 to vote.');
  assert.equal(promptLine(results({ world: [20, 9] }, { visible: false, mine: null }), 'live'), '29 people so far. Be one of the first 50 to vote.');
});

test('with no database there is nothing to count, and the state says so', () => {
  assert.equal(dayState({ mine: 1, mode: 'device', res: null }), 'device');
  assert.equal(dayState({ mine: 1, mode: 'live', res: null, waiting: true }), 'offline');
  assert.equal(dayState({ mine: 1, mode: 'live', res: results({ world: [5, 5] }, { visible: false }) }), 'counting');
});

test('every number in a teaser comes from a level that met its minimum', () => {
  const rnd = k => Math.floor(Math.random() * k);
  for (let i = 0; i < 3000; i++){
    const lv = { world: [rnd(80), rnd(80)] };
    if (rnd(2)) lv.country = [rnd(40), rnd(40)];
    if (lv.country && rnd(2)) lv.state = [rnd(30), rnd(30)];
    if (lv.state && rnd(2)) lv.city = [rnd(25), rnd(25)];
    const r = results(lv), mine = rnd(2), line = pickTeaser(r, mine, names);
    const m = line.match(/(\d+)%/);
    if (!m) continue;
    const k = localLevel(r);
    assert.ok(k, 'a percentage appeared with no local level over its minimum: ' + line);
    assert.equal(Number(m[1]), shares(r[k].counts)[mine]);
  }
});

test('the guess is judged against the real share', () => {
  assert.equal(bucket(64), 'most'); assert.equal(bucket(59), 'half'); assert.equal(bucket(40), 'half'); assert.equal(bucket(39), 'few');
  assert.equal(guessLine('most', 64), 'You called it. 64% are with you.');
  assert.equal(guessLine('few', 64), "You guessed only a few. It's 64%.");
  assert.equal(guessLine('half', 51), 'You called it. 51% are with you.');
  assert.equal(flavor([52, 48], 0), "It's neck and neck.");
  assert.equal(flavor([20, 80], 0), 'Rare club.');
  assert.equal(flavor([65, 35], 0), '');
});

test('a count that could not be loaded is an error, not endless counting', () => {
  assert.equal(dayState({ mine: 0, mode: 'live', res: null }), 'loading');
  assert.equal(dayState({ mine: 0, mode: 'live', res: null, failed: true }), 'error');
  // a cached count still shows while the network is down
  assert.equal(dayState({ mine: 0, mode: 'live', res: results({ world: [7, 3] }), failed: true }), 'revealed');
  // an answer that hasn't been sent yet is "offline", whatever the count is doing
  assert.equal(dayState({ mine: 0, mode: 'live', res: null, waiting: true, failed: true }), 'offline');
  assert.equal(dayState({ mine: null, mode: 'live', res: null, failed: true }), 'open');
});

test('the countdown reads like a person would say it', () => {
  const H = 3600000, M = 60000;
  assert.equal(countdown(6 * H + 12 * M), '6h 12m');
  assert.equal(countdown(6 * H + 11 * M + 5000), '6h 12m');   // rounds up: never says 0m while time is left
  assert.equal(countdown(12 * M), '12m');
  assert.equal(countdown(1000), '1m');
  assert.equal(countdown(0), '1m');
  assert.equal(countdown(24 * H), '24h 0m');
  assert.equal(inDays(1), 'tomorrow');
  assert.equal(inDays(5), 'in 5 days');
});

test('streaks: freezes are easy to get, and cover a missed day by themselves', () => {
  let s = { ...NO_STREAK }, r;
  const answer = (day, n) => { r = answerOn(s, day, n); s = r.state; return r; };
  assert.equal(s.freezes, 1, 'everyone starts with a freeze');
  assert.equal(streakOn(s, 10).current, 0);
  answer(10, 1); answer(11, 2);
  assert.equal(streakOn(s, 11).current, 2);
  assert.equal(streakOn(s, 12).current, 2, 'still alive the next day, before answering');
  answer(13, 3);   // day 12 missed: the starting freeze covered it, with nothing to do
  assert.equal(r.used, 1); assert.equal(s.streak, 3); assert.equal(s.freezes, 0);
  answer(14, 4); answer(15, 5); answer(16, 6); answer(17, 7);
  assert.ok(r.earned, 'a freeze for every 7 days answered'); assert.equal(s.freezes, 1); assert.equal(s.best, 7);
  const again = answerOn(s, 17, 7);
  assert.deepEqual(again.state, s, 'answering twice in a day changes nothing'); assert.equal(again.used, 0); assert.equal(again.earned, false);
  // days answered count, not days in a row: the 14th answer earns one even after a fresh start
  assert.equal(answerOn({ last: 2, streak: 1, freezes: 0, best: 6 }, 9, 14).state.freezes, 1);
  // two is the most you hold
  const full = answerOn({ last: 0, streak: 1, freezes: 2, best: 1 }, 1, 14);
  assert.equal(full.earned, false); assert.equal(full.state.freezes, 2);
});

test('streaks: missing more days than your freezes is a fresh start that keeps your best, never a guilt trip', () => {
  const s = { last: 20, streak: 9, freezes: 1, best: 9 };
  assert.equal(streakOn(s, 22).alive, true, 'one missed day: covered');
  assert.equal(streakOn(s, 23).alive, false, 'two missed days and one freeze: a fresh start');
  const r = answerOn(s, 23, 14);
  assert.equal(r.state.streak, 1); assert.equal(r.state.best, 9); assert.equal(r.used, 0, 'freezes are kept for the new streak');
  assert.equal(r.state.freezes, 2, 'and the 14th day answered earned another');
  const notes = [
    streakNote(NO_STREAK, 5, 0),
    streakNote({ last: 4, streak: 3, freezes: 1, best: 3 }, 5, 3),
    streakNote({ last: 3, streak: 3, freezes: 1, best: 3 }, 5, 3),   // the freeze is already covering yesterday
    streakNote({ last: 5, streak: 3, freezes: 0, best: 3 }, 5, 3),
    streakNote({ last: 5, streak: 4, freezes: 0, best: 4 }, 5, 13),
    streakNote({ last: 5, streak: 3, freezes: 2, best: 3 }, 5, 3),
    streakNote(s, 23, 9),
    streakNote(r.state, 23, 10),
    streakNote({ last: 1, streak: 1, freezes: 0, best: 1 }, 5, 1)
  ];
  assert.deepEqual(notes, [
    "Answer today's question to start your streak.",
    "Answer today to make it 4 days. If you can't, a freeze covers it.",
    'Answer today to make it 4 days.',
    'Answer 4 more days to earn a streak freeze.',
    'Answer 1 more day to earn a streak freeze.',
    '2 streak freezes saved. A freeze covers a missed day by itself.',
    'Fresh start. Your best is 9 days.',
    'Fresh start. Your best is 9 days.',
    "Answer today's question to start a new streak."
  ]);
  for (const n of notes) assert.doesNotMatch(n, /lost|lose|broke|ruin|gone|miss out|don't|!|shame|sad/i, n);
});

test('the public post wait reads plainly: how long is left, or how often, and what changes after the first week', () => {
  const w = every => ({ every, next: 0, step: 5, min: 10 });
  assert.equal(publicWaitNote(w(30), 0), 'You can post publicly every 30 minutes in your first week, then every 10 minutes.');
  assert.equal(publicWaitNote(w(10), -3), 'You can post publicly every 10 minutes.');
  assert.equal(publicWaitNote(w(30), 12), 'Your next public post can go in 12 minutes.');
  assert.equal(publicWaitNote(null, 1), 'Your next public post can go in 1 minute.');
});

// ---------- Days: Verd's day is the Pacific day, and the database's clock wins ----------
const START = '2026-11-17';
test("a day is Los Angeles's date, through both clock changes", () => {
  assert.equal(pacificDate(Date.parse('2026-11-30T01:55:00Z')), '2026-11-29', '5:55 PM in LA is still the 29th');
  assert.equal(pacificDate(Date.parse('2026-11-30T08:00:00Z')), '2026-11-30', 'midnight in LA');
  assert.equal(pacificDate(Date.parse('2026-11-30T07:59:59Z')), '2026-11-29');
  // Midnight is 8:00 UTC in winter and 7:00 UTC in summer, and the switch days have 23 and 25 hours.
  for (const [d, utc] of [['2026-12-01', '08'], ['2027-07-01', '07'], ['2027-03-14', '08'], ['2027-03-15', '07'], ['2027-11-07', '07'], ['2027-11-08', '08']])
    assert.equal(new Date(pacificMidnight(d)).toISOString(), d + 'T' + utc + ':00:00.000Z', d);
  assert.equal(dayIndex('2026-11-17', START), 0);
  assert.equal(dayIndex('2027-03-15', START), 118, 'whole days, even across the spring change');
  assert.equal(dayDate(118, START), '2027-03-15');
  for (let n = 0; n < 800; n += 37) assert.equal(dayIndex(dayDate(n, START), START), n);
});

test("the database's day wins until it says the next one has started, and never goes back", () => {
  const t = Date.parse('2026-11-30T01:55:00Z');   // 5:55 PM on the 29th in LA: day 12
  assert.equal(dayAt(t, START, null), 12, 'no word from the database: the Pacific day');
  const until = Date.parse('2026-11-30T08:00:00Z');
  assert.equal(dayAt(t, START, { n: 13, until }), 13, 'a database still on UTC days is a day ahead until 4 PM: it wins');
  assert.equal(dayAt(until - 1, START, { n: 12, until }), 12);
  assert.equal(dayAt(until, START, { n: 12, until }), 13, 'its day is over: the next one, even before asking again');
  assert.equal(dayAt(until + 3 * 864e5, START, { n: 12, until }), 16, 'days later: the Pacific day');
  assert.equal(nextOpen(12, START, { n: 12, until }), until, 'the next question opens when the database said');
  assert.equal(nextOpen(12, START, null), Date.parse('2026-11-30T08:00:00Z'), 'or at Pacific midnight');
});

test('days without their own question rerun the earlier ones in order, as the database does', () => {
  const rows = { 0: ['A'], 1: ['B'], 2: ['C'] };
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(n => questionFor(n, rows)[0]), ['A', 'B', 'C', 'A', 'B', 'C', 'A']);
  // An editor's question on day 5 joins the rotation for the days after it.
  const more = { ...rows, 5: ['F'] };
  assert.deepEqual([3, 4, 5, 6, 7, 8, 9, 10].map(n => questionFor(n, more)[0]), ['A', 'B', 'F', 'C', 'F', 'A', 'B', 'C']);
  assert.equal(questionFor(0, {}), null);
});

test('Los Angeles time by arithmetic matches the browser\'s time-zone data, every hour of 2026 to 2032', async () => {
  const { laOffset, pacificDate, pacificMidnight } = await import('../core.js');
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const parts = t => Object.fromEntries(f.formatToParts(t).map(x => [x.type, x.value]));
  for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2033, 0, 1); t += 36e5){
    const p = parts(t), d = new Date(t + laOffset(t));
    assert.equal(pacificDate(t), p.year + '-' + p.month + '-' + p.day, new Date(t).toISOString());
    assert.equal(String(d.getUTCHours()).padStart(2, '0'), p.hour, new Date(t).toISOString());
  }
  for (const [date, utc] of [['2027-03-14', '2027-03-14T08:00:00Z'], ['2027-03-15', '2027-03-15T07:00:00Z'], ['2026-11-01', '2026-11-01T07:00:00Z'], ['2026-11-02', '2026-11-02T08:00:00Z']])
    assert.equal(new Date(pacificMidnight(date)).toISOString(), utc.replace('Z', '.000Z'), date);
});

test('a post has its own answers (2 to 4), Yes and No, This one and That one, or none for advice', () => {
  assert.deepEqual(postAnswers({}), ['Yes', 'No']);
  assert.deepEqual(postAnswers({ a: 'Tea', b: 'Coffee' }), ['Tea', 'Coffee']);
  assert.deepEqual(postAnswers({ a: 'A', b: 'B', c: 'C', d: 'D' }), ['A', 'B', 'C', 'D']);
  assert.deepEqual(postAnswers({ photos: 2 }), ['This one', 'That one']);
  assert.deepEqual(postAnswers({ kind: 'advice' }), []);
  assert.deepEqual([true, 1, false, -1, 2, 3, null, undefined].map(pickIndex), [0, 0, 1, 1, 2, 3, null, null]);
  assert.deepEqual(postCounts({ yes: 3, no: 1 }), [3, 1]);
  assert.deepEqual(postCounts({ a: 'A', b: 'B', c: 'C', counts: [1, 0, 4, 0] }), [1, 0, 4]);
  assert.deepEqual(postCounts({ kind: 'advice' }), [0, 0]);
  const now = 1_000_000_000;
  assert.equal(canEdit({ mine: true, t: now - EDIT_MS + 1000 }, now), true);
  assert.equal(canEdit({ mine: true, t: now - EDIT_MS - 1 }, now), false);
  assert.equal(canEdit({ mine: false, t: now }, now), false);
  assert.equal(canEdit({ mine: true, t: now, status: 'rejected' }, now), false);
});
