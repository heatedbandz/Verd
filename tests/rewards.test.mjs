// Unit checks for the come-back rules (rewards.js), notifications (notify.js), the look (theme.js) and the avatar.
//   cd tests && node --test rewards.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { XP, DAILY_CAP, award, levelFor, levelStart, LEVEL_REWARDS, MAX_LEVEL, tierFor, rewardsBetween, FREEZE, NEW_STREAK, answer, streakAt, streakFrom,
  streakLine, freezeNote, isWeekend, missedBetween, predictScore, accuracy, bestOracle, verdictFlair, opinionType, typeFor, TYPE_EVERY,
  badgeBook, newBadges, BADGES, weeklyRecap } from '../rewards.js';
import { plan, group, normalize, inQuiet, allowed, DEFAULT_NOTIFY, IGNORED_STOP, mayNudge, nudgeText } from '../notify.js';
import { THEMES, ACCENTS, accentCheck, contrast, tokensFor, normalizeLook, DEFAULT_LOOK, AA, paletteOf, SHARE_STYLES, shareStyleFor } from '../theme.js';
import { avatarSvg, normalizeAvatar, pieceOpen, partOpen, EXTRAS, LOCKS, EYES, MOUTHS, SHAPES } from '../avatar.js';

// ---------- XP and daily caps ----------
test('the XP table is the one in the brief', () => {
  const want = { vote: 10, first_of_day: 5, predict_close: 10, predict_mind: 25, respect_received: 4, upvote_received: 1,
    mind_changed: 10, helpful_marked: 8, top10_entered: 30, question_of_day: 100 };
  for (const [k, v] of Object.entries(want)) assert.equal(XP[k].xp, v, k);
  for (const r of Object.values(XP)) assert.ok(r.group in DAILY_CAP, r.label + ' has a daily cap');
});

test('low-effort XP stops at the daily cap, so tapping more is pointless', () => {
  let given = 0, total = 0;
  for (const k of ['vote', 'first_of_day', ...Array(20).fill('ask_answered')]){ const x = award(k, given); given += x; total += x; }
  assert.equal(total, DAILY_CAP.votes);
  assert.equal(award('ask_answered', DAILY_CAP.votes), 0);
  assert.equal(award('ask_answered', DAILY_CAP.votes - 3), 3, 'the last bit up to the cap still counts');
  assert.equal(award('question_of_day', 0), 100, 'rare wins are never cut by the low-effort cap');
  assert.equal(award('not_a_kind', 0), 0, 'events Verd does not know give nothing');
});

// ---------- Levels ----------
test('levels come fast early and slower later, and every threshold lands where it says', () => {
  assert.equal(levelFor(0).level, 1);
  assert.equal(levelFor(39).level, 1);
  assert.equal(levelFor(40).level, 2);
  assert.equal(levelStart(3), 130);
  assert.equal(levelStart(5), 420);
  assert.equal(levelStart(10), 1675);
  for (let L = 2; L < 30; L++) assert.ok(levelStart(L + 1) - levelStart(L) > levelStart(L) - levelStart(L - 1), 'each level takes longer than the one before (' + L + ')');
  const l = levelFor(200); assert.equal(l.level, 3); assert.equal(l.into, 70); assert.equal(l.need, 60); assert.ok(l.progress > .5 && l.progress < .6);
  assert.equal(levelFor(1e9).level, MAX_LEVEL); assert.equal(MAX_LEVEL, 30);
  assert.deepEqual(rewardsBetween(1, 3).map(r => r.id), ['shades', 'aurora']);
  for (const r of Object.values(LEVEL_REWARDS)) assert.ok(['theme', 'title', 'avatar', 'accent', 'share'].includes(r.kind));
});

test('every level from 2 to the top gives one thing, and each one really opens at that level', () => {
  for (let L = 2; L <= MAX_LEVEL; L++) assert.ok(LEVEL_REWARDS[L], 'level ' + L + ' has a reward');
  assert.equal(Object.keys(LEVEL_REWARDS).length, MAX_LEVEL - 1);
  const titles = { regular: 4, veteran: 10, sage: 15, legend: 25, icon: 30 };
  for (const [Ls, r] of Object.entries(LEVEL_REWARDS)){
    const L = +Ls, at = r.kind === 'theme' ? THEMES[r.id] && THEMES[r.id].level
      : r.kind === 'accent' ? ACCENTS[r.id] && ACCENTS[r.id].level
      : r.kind === 'share' ? SHARE_STYLES[r.id] && SHARE_STYLES[r.id].level
      : r.kind === 'title' ? titles[r.id]
      : r.part === 'extra' ? EXTRAS[r.id] && EXTRAS[r.id].level : LOCKS[r.part] && LOCKS[r.part][r.id];
    assert.equal(at, L, r.label + ' opens at level ' + L);
    if (r.kind === 'avatar' && r.part !== 'extra') { assert.ok(!partOpen(r.part, r.id, L - 1)); assert.ok(partOpen(r.part, r.id, L)); }
  }
  // Nothing locked is left without a level that opens it.
  for (const [id, t] of Object.entries(THEMES)) if (t.level) assert.equal(LEVEL_REWARDS[t.level].id, id);
  for (const [id, a] of Object.entries(ACCENTS)) if (a.level) assert.equal(LEVEL_REWARDS[a.level].id, id);
  for (const [id, x] of Object.entries(SHARE_STYLES)) if (x.level) assert.equal(LEVEL_REWARDS[x.level].id, id);
  for (const [id, x] of Object.entries(EXTRAS)) if (x.level) assert.equal(LEVEL_REWARDS[x.level].id, id);
  for (const [part, ids] of Object.entries(LOCKS)) for (const [id, L] of Object.entries(ids)) assert.equal(LEVEL_REWARDS[L].id, id, part + ' ' + id);
  assert.equal(tierFor(1), 'Newcomer'); assert.equal(tierFor(4), 'Regular'); assert.equal(tierFor(30), 'Icon');
  assert.equal(shareStyleFor('bold', 26), 'theme'); assert.equal(shareStyleFor('bold', 27), 'bold'); assert.equal(shareStyleFor('nope', 30), 'theme');
});

// ---------- Streaks and freezes ----------
test('a streak grows a day at a time, and a freeze is earned every 7 days answered, holding 2 at most', () => {
  let s = { ...NEW_STREAK };
  const earned = [];
  for (let d = 0; d < 21; d++){ const r = answer(s, d); s = r.state; if (r.earned) earned.push(d); }
  assert.equal(s.streak, 21); assert.equal(s.longest, 21);
  assert.deepEqual(earned, [6], 'starts with 1, earns 1 on the 7th day; at 2 it stops earning');
  assert.equal(s.freezes, FREEZE.max);
  assert.equal(answer(s, 20).state, s, 'answering twice on one day changes nothing');
});

test('a missed day with a freeze keeps the streak and says so kindly; without one, a new streak starts and the longest is kept', () => {
  let s = streakFrom([0, 1, 2, 3]);
  assert.equal(s.freezes, 1);
  const st = streakAt(s, 5);
  assert.equal(st.alive, true); assert.equal(st.resting, true);
  assert.match(streakLine(s, 5), /resting/);
  const r = answer(s, 5);
  assert.equal(r.used, 1); assert.equal(r.state.streak, 5); assert.equal(r.state.freezes, 0);
  assert.equal(freezeNote(r.used), 'Your freeze kept your streak.');
  // No freeze left: the next missed day starts fresh.
  s = r.state;
  assert.equal(streakAt(s, 7).alive, false);
  const r2 = answer(s, 7);
  assert.equal(r2.state.streak, 1); assert.equal(r2.state.longest, 5); assert.equal(r2.fresh, true);
  assert.match(streakLine(r2.state, 7), /New streak started. Your longest is 5 days/);
  assert.match(streakLine(s, 8), /^Start a new streak today/);
  for (const line of [streakLine(s, 8), streakLine(r2.state, 7), streakLine(r.state, 5)])
    assert.doesNotMatch(line, /lose|lost|broke|gone|miss/i, 'never a guilt line: ' + line);
});

test('weekend mode: Saturdays and Sundays never break a streak, and use no freeze', () => {
  // Day 4 is 2026-11-21, a Saturday; day 5 a Sunday; day 6 a Monday.
  assert.ok(isWeekend(4) && isWeekend(5) && !isWeekend(6) && !isWeekend(3));
  assert.equal(missedBetween(3, 6, true), 0);
  assert.equal(missedBetween(3, 6, false), 2);
  const plain = streakFrom([0, 1, 2, 3, 6]), wk = streakFrom([0, 1, 2, 3, 6], { weekend: true });
  assert.equal(plain.streak, 1, 'two missed days and one freeze: a new streak without weekend mode');
  assert.equal(wk.streak, 5); assert.equal(wk.freezes, 1, 'no freeze used over the weekend');
  assert.equal(streakAt(streakFrom([0, 1, 2, 3], { weekend: true }), 6, { weekend: true }).resting, false);
});

// ---------- Predict the split ----------
test('Predict the split scores by closeness: within 3 is a Mind reader, within 10 is close', () => {
  assert.equal(predictScore(50, 50).xp, 25);
  assert.equal(predictScore(47, 50).label, 'Mind reader');
  assert.equal(predictScore(46, 50).xp, 10);
  assert.equal(predictScore(60, 50).xp, 10);
  assert.equal(predictScore(61, 50).xp, 0);
  assert.equal(predictScore(null, 50), null, 'skipping scores nothing');
  assert.equal(accuracy([]), null);
  assert.equal(accuracy([0, 10, 20]), 90);
  const board = bestOracle([{ name: 'A', offs: [1, 1, 1, 1] }, { name: 'B', offs: [2, 2, 2, 2, 2] }, { name: 'C', offs: [5, 5, 5, 5, 5, 5] }]);
  assert.deepEqual(board.map(p => p.name), ['B', 'C'], 'four lucky guesses do not top the board');
});

test('the verdict has its own flair for the majority and for a rare take under 15%', () => {
  assert.equal(verdictFlair([80, 20], 0).kind, 'majority');
  assert.equal(verdictFlair([90, 10], 1).kind, 'rare');
  assert.equal(verdictFlair([55, 45], 1).kind, 'split');
});

// ---------- Opinion type ----------
test('the opinion type comes after 5 answers, from real shares only, and is worked out again every 14 days', () => {
  assert.equal(opinionType([20, 30, 40, 25]), null);
  assert.equal(opinionType([20, 30, 40, 25, 30]).id, 'contrarian');
  assert.equal(opinionType([70, 80, 65, 90, 75]).id, 'crowd');
  assert.equal(opinionType([50, 48, 55, 52, 47]).id, 'moderate');
  assert.equal(opinionType([10, 90, 15, 85, 12, 88]).id, 'wildcard');
  const t = typeFor(null, [70, 80, 65, 90, 75], 10);
  assert.equal(typeFor(t, [10, 10, 10, 10, 10, 10], 10 + TYPE_EVERY - 1).id, 'crowd', 'kept until 14 days pass');
  assert.equal(typeFor(t, [10, 10, 10, 10, 10, 10], 10 + TYPE_EVERY).id, 'contrarian');
});

// ---------- Badges ----------
test('badges: every family from the brief, locked ones say how to earn them, and unlocks are noticed', () => {
  assert.deepEqual(BADGES.map(b => b.id), ['streak', 'rare', 'oracle', 'peacemaker', 'advisor', 'first50', 'top10', 'qotd']);
  const none = badgeBook({});
  assert.ok(none.every(b => b.locked && b.how));
  assert.equal(none.find(b => b.id === 'streak').how, '3-day streak');
  const s = { longest: 30, minority: 5, oracle3: 4, mindsChanged: 0, respectGiven: 25, helpful: 5, first50: 1, top10: 0, qotd: 0 };
  const book = Object.fromEntries(badgeBook(s).map(b => [b.id, b]));
  assert.equal(book.streak.level, 3); assert.equal(book.streak.next, 100);
  assert.equal(book.rare.locked, false); assert.equal(book.oracle.locked, true);
  assert.equal(book.peacemaker.locked, false, '25 Respect upvotes is enough');
  assert.equal(book.advisor.locked, false); assert.equal(book.top10.locked, true);
  assert.deepEqual(newBadges({ ...s, oracle3: 4 }, { ...s, oracle3: 5 }).map(b => b.id), ['oracle']);
});

test('the weekly recap only uses what happened', () => {
  assert.equal(weeklyRecap([]), null);
  const r = weeklyRecap([{ day: 1, share: 70, off: 5 }, { day: 2, share: 12, off: 2 }, { day: 3 }],
    [{ name: 'Jordan', agree: 8, of: 10 }, { name: 'Maya', agree: 2, of: 2 }]);
  assert.equal(r.answered, 3); assert.equal(r.rarest.share, 12); assert.equal(r.best.off, 2);
  assert.equal(r.top.name, 'Jordan', 'two answers in common is too few to call someone a top match');
});

// ---------- Notifications ----------
const item = (cat, text, extra = {}) => ({ cat, text, at: Date.now(), ...extra });
const on = { ...DEFAULT_NOTIFY, push: true };
test('notifications: nothing until pushes are turned on, then one a day by default, grouped into a single push', () => {
  assert.equal(plan([item('friends', 'Maya wants your take')], DEFAULT_NOTIFY, { hour: 12 }).send, null, 'off by default');
  const p = plan([item('friends', 'Maya asked you'), item('daily', "Yesterday's verdict dropped"), item('recap', 'Your week')], on, { hour: 12, sentToday: 0 });
  assert.equal(p.send.items.length, 3); assert.equal(p.send.title, '3 things on Verd'); assert.match(p.send.body, /\+1 more$/);
  assert.equal(plan([item('friends', 'x')], on, { hour: 12, sentToday: 1 }).send, null, 'the cap is 1 a day');
  assert.equal(plan([item('friends', 'x')], on, { hour: 12, sentToday: 1 }).hold.length, 1, 'held, not lost');
  assert.equal(normalize({ cap: 99 }).cap, 5, 'the cap can never be lifted past 5');
});

test('notifications: categories, quiet hours, the daily hour, muted friends and calm mode', () => {
  assert.ok(inQuiet(23, { from: 22, to: 8 }) && inQuiet(3, { from: 22, to: 8 }) && !inQuiet(12, { from: 22, to: 8 }));
  assert.equal(plan([item('friends', 'x')], on, { hour: 23 }).send, null);
  assert.equal(plan([item('ranks', 'x')], on, { hour: 12 }).drop.length, 1, 'rank changes are off by default');
  assert.equal(plan([item('daily', 'x')], { ...on, hour: 18 }, { hour: 12 }).hold.length, 1, 'the daily question waits for its hour');
  assert.equal(plan([item('friends', 'x', { from: 'K7MPX2' })], { ...on, muted: ['K7MPX2'] }, { hour: 12 }).drop.length, 1);
  const calm = plan([item('daily', 'a'), item('friends', 'b'), item('friends', 'c', { kind: 'nudge' })], on, { hour: 12, calm: true });
  assert.deepEqual(calm.send.items.map(i => i.text), ['b'], 'calm mode: only what friends ask, no nudges');
  assert.equal(allowed(item('friends', 'x', { kind: 'nudge' }), normalize({ ...on, nudges: false })), false, 'nudges can be muted');
});

test('notifications stop after 3 ignored days instead of escalating, and nudges are 1 per friend per day', () => {
  const p = plan([item('friends', 'x'), item('daily', 'y')], on, { hour: 12, ignoredDays: IGNORED_STOP });
  assert.equal(p.send, null); assert.equal(p.hold.length, 0); assert.equal(p.drop.length, 2);
  assert.ok(mayNudge(0)); assert.ok(!mayNudge(1));
  assert.equal(nudgeText('Maya'), 'Maya wants your take');
  assert.equal(group([item('friends', 'only one')]).body, 'only one');
});

// ---------- The look ----------
test('every theme passes contrast: ink, muted and faint text on the page, cards and raised surfaces', () => {
  for (const id of Object.keys(THEMES)){
    const k = paletteOf(id);
    for (const bg of [k.bg, k.surface, k['surface-2']]){
      assert.ok(contrast(k.ink, bg) >= 7, id + ' ink on ' + bg);
      assert.ok(contrast(k['ink-muted'], bg) >= AA, id + ' muted on ' + bg + ': ' + contrast(k['ink-muted'], bg).toFixed(2));
      if (bg !== k['surface-2']) assert.ok(contrast(k['ink-faint'], bg) >= AA, id + ' faint on ' + bg + ': ' + contrast(k['ink-faint'], bg).toFixed(2));
    }
  }
});

test('the accent picker refuses a colour that fails 4.5:1 on the chosen theme, and falls back to mint', () => {
  assert.equal(accentCheck('mint', 'midnight').ok, true);
  assert.equal(accentCheck('ocean', 'midnight').ok, false);
  assert.match(accentCheck('ocean', 'midnight').why, /Too hard to read on Midnight/);
  assert.equal(accentCheck('ocean', 'light').ok, true);
  assert.equal(accentCheck('sun', 'light').ok, false);
  for (const t of Object.keys(THEMES)) assert.ok(accentCheck('mint', t).ok, 'mint works everywhere: ' + t);
  const tok = tokensFor({ theme: 'aurora', accent: 'ocean' });
  assert.equal(tok.vars['--color-accent'], ACCENTS.mint.dark, 'a refused accent is never applied');
  for (const a of Object.keys(ACCENTS)) for (const t of Object.keys(THEMES)){
    const c = accentCheck(a, t); if (c.ok) assert.ok(contrast(c.shade, c.onAccent) >= AA, 'button text on ' + a);
  }
});

test('the look keeps only known values, sets tokens for card style, density and text size, and leaves calm and motion to Display', () => {
  const l = normalizeLook({ theme: 'nope', card: 'outline', text: 'xl', density: 'compact', motion: 'reduced', extras: ['queue', 'bogus'], counts: 'x' });
  assert.equal(l.theme, 'midnight'); assert.equal(l.counts, undefined); assert.equal(l.motion, undefined);
  assert.deepEqual(l.extras, ['queue', 'yesterday', 'archive']);
  const t = tokensFor(l);
  assert.equal(t.attrs['data-card'], 'outline'); assert.equal(t.vars['--color-card'], 'transparent');
  assert.equal(t.vars['--density'], '0.84'); assert.equal(t.vars['--text-scale'], '1.25');
  assert.deepEqual(t.classes, {}, 'a look never turns calm mode or reduce motion on or off');
  const def = tokensFor(DEFAULT_LOOK);
  assert.equal(def.vars['--color-bg'], undefined, 'Midnight is tokens.css as it is');
  assert.equal(def.vars['--color-accent'], undefined);
  assert.equal(def.attrs['data-theme'], null);
  assert.equal(tokensFor({ theme: 'black' }).vars['--color-bg'], '#000000');
  assert.equal(tokensFor({ theme: 'light' }).attrs['data-theme'], 'light');
  assert.equal(normalizeLook({ calm: true }).calm, undefined, 'calm mode is Display\'s, not the look\'s');
  for (const id of Object.keys(THEMES)) for (const [k, v] of Object.entries(tokensFor({ theme: id }).vars))
    assert.ok(/^--(color-[a-z0-9-]+|gradient-page|density|text-scale|blur-glass)$/.test(k), 'only tokens.css names: ' + k + '=' + v);
});

test('the avatar: pieces open with levels and badges, and anything locked or unknown falls back', () => {
  assert.ok(pieceOpen('none', 1)); assert.ok(!pieceOpen('crown', 11)); assert.ok(pieceOpen('crown', 12));
  assert.ok(!pieceOpen('star', 50)); assert.ok(pieceOpen('star', 1, ['oracle']));
  assert.equal(normalizeAvatar({ extra: 'halo' }, 3).extra, 'none');
  assert.equal(normalizeAvatar({ shape: 'x', color: 99 }).shape, 'circle');
  const svg = avatarSvg({ extra: 'shades' }, 'Your avatar');
  assert.match(svg, /^<svg[^>]+role="img" aria-label="Your avatar"/);
  for (const id of Object.keys(EXTRAS)) assert.ok(avatarSvg({ extra: id }).includes('</svg>'));
  for (const id of Object.keys(EYES)) assert.ok(avatarSvg({ eyes: id }).includes('</svg>'));
  for (const id of Object.keys(MOUTHS)) assert.ok(avatarSvg({ mouth: id }).includes('</svg>'));
  assert.equal(normalizeAvatar({ shape: 'hex', eyes: 'hearts', mouth: 'tongue', color: 9 }, 12).shape, 'circle', 'a locked shape falls back');
  const top = normalizeAvatar({ shape: 'hex', eyes: 'hearts', mouth: 'tongue', color: 9 }, 30);
  assert.deepEqual([top.shape, top.eyes, top.mouth, top.color], ['hex', 'hearts', 'tongue', 9]);
  assert.equal(normalizeAvatar({ color: 8 }, 17).color, 0); assert.equal(normalizeAvatar({ color: 8 }, 18).color, 8);
  assert.ok(Object.keys(SHAPES).length >= 4);
});
