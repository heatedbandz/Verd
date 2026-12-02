// Unit checks for debates-core.js: the ranking formula, account weights, decay, tiers, screening, the pile-on
// guard, burst holds, verdicts and the 1.5 s live-number batcher.
//   cd tests && node --test debates-core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RANK, accountWeight, splitScore, qualityFactor, decay, shareBonus, rankScore, rankList, boardReady, moved, tierFor, TIERS,
  screen, argLimit, pileOn, burstHolds, canEdit, sortArgs, bothScore, verdictOf, crowdLine, closesIn, heating, batcher } from '../debates-core.js';

test('split score: 1 at 50/50, 0 when one-sided, 0 with no votes', () => {
  assert.equal(splitScore(50, 50), 1);
  assert.equal(splitScore(100, 0), 0);
  assert.equal(splitScore(0, 0), 0);
  assert.equal(splitScore(75, 25), 0.5);
  assert.equal(splitScore(25, 75), 0.5);
  assert.equal(splitScore(60, 40), 0.8);
  for (let i = 0; i < 500; i++){ const a = Math.random() * 100, b = Math.random() * 100; const s = splitScore(a, b); assert.ok(s >= 0 && s <= 1); assert.equal(s, splitScore(b, a)); }
});

test('account weight: 0.3 under 24 hours, 1.0 normal, up to 1.2 with a long clean history', () => {
  assert.equal(accountWeight(0), 0.3);
  assert.equal(accountWeight(23.9), 0.3);
  assert.equal(accountWeight(24), 1);
  assert.equal(accountWeight(24 * 30, 3), 1);
  assert.equal(accountWeight(24 * 400, 60), 1.2);
  assert.equal(accountWeight(24 * 400, 999), 1.2);
  const mid = accountWeight(24 * 100, 33.5);
  assert.ok(mid > 1 && mid < 1.2, String(mid));
  assert.equal(accountWeight(NaN), 0.3, 'an unknown age counts as new');
});

test('decay halves every 8 hours', () => {
  assert.equal(decay(0), 1);
  assert.equal(decay(8), 0.5);
  assert.equal(decay(16), 0.25);
  assert.equal(decay(-5), 1, 'a clock a little ahead never boosts');
});

test('quality factor: minds changed and arguments help, capped; reports hurt, capped', () => {
  assert.equal(qualityFactor({ votes: 100, minds: 0, args: 0 }), 1);
  assert.equal(qualityFactor({ votes: 100, minds: 3, args: 0 }), 1.45);
  assert.equal(qualityFactor({ votes: 100, minds: 50, args: 0 }), 1.45, 'minds per 100 votes caps at 3');
  assert.equal(qualityFactor({ votes: 100, voters: 100, args: 100 }), 1.1);
  assert.equal(qualityFactor({ votes: 100, voters: 100, args: 900 }), 1.1, 'arguments per voter caps at 1');
  assert.equal(qualityFactor({ votes: 100, reports: 5 }), 0.9);
  assert.equal(qualityFactor({ votes: 100, reports: 90 }), 0.5, 'report penalty caps at 0.5');
  assert.equal(qualityFactor({ votes: 0, reports: 1 }), 0.5);
});

test('share bonus is small and capped', () => {
  assert.equal(shareBonus(0), 1);
  assert.equal(shareBonus(5), 1.05);
  assert.equal(shareBonus(1000), 1.1);
});

test('ranking: contested beats lopsided, more votes beat fewer, fresh beats stale', () => {
  const base = { weighted: 100, a: 50, b: 50, ageHours: 1 };
  assert.ok(rankScore(base) > rankScore({ ...base, a: 95, b: 5 }), 'a 50/50 debate outranks a 95/5 one');
  assert.ok(rankScore(base) > rankScore({ ...base, weighted: 20, a: 10, b: 10 }));
  assert.ok(rankScore(base) > rankScore({ ...base, ageHours: 9 }));
  assert.equal(rankScore({ ...base, ageHours: 8 }), Math.round(rankScore({ ...base, ageHours: 0 }) / 2 * 1e4) / 1e4);
  assert.equal(rankScore({ weighted: 0 }), 0);
  // The exact formula on one example: log10(101) × (0.6 + 0.4 × 1) × 1 × 1 × 1
  assert.equal(rankScore({ weighted: 100, a: 50, b: 50, ageHours: 0 }), Math.round(Math.log10(101) * 1e4) / 1e4);
});

test('ranking: a lopsided debate still gets 60% of its weight', () => {
  const s = rankScore({ weighted: 99, a: 99, b: 0 });
  assert.equal(s, Math.round(2 * 0.6 * 1e4) / 1e4);
});

test('ranking: 200 votes from day-old accounts are worth less than 80 normal ones', () => {
  const fresh = rankScore({ weighted: 200 * accountWeight(2), a: 30, b: 30 });
  const normal = rankScore({ weighted: 80 * accountWeight(48), a: 30, b: 30 });
  assert.ok(normal > fresh, `${normal} > ${fresh}`);
});

test('rankList: highest first, ties to the older item', () => {
  const r = rankList([{ id: 'b', score: 1, opens_at: 2 }, { id: 'a', score: 1, opens_at: 1 }, { id: 'c', score: 3, opens_at: 3 }]);
  assert.deepEqual(r.map(x => x.id + x.rank), ['c1', 'a2', 'b3']);
});

test('boards only rank at 10 items; movement is up, down or new', () => {
  assert.equal(boardReady(9), false);
  assert.equal(boardReady(10), true);
  assert.equal(RANK.minBoard, 10);
  assert.equal(moved(3, 5), 2);
  assert.equal(moved(5, 3), -2);
  assert.equal(moved(1, null), 'new');
});

test('tiers: Rookie to Legend by minds changed and respect, with the next rung', () => {
  assert.equal(tierFor(0, 0).name, 'Rookie');
  assert.equal(tierFor(0, 0).next, 'Challenger');
  assert.equal(tierFor(0, 0).toNext, 10);
  assert.equal(tierFor(3, 1).name, 'Challenger');
  assert.equal(tierFor(10, 10).name, 'Contender');
  assert.equal(tierFor(40, 0).name, 'Orator');
  assert.equal(tierFor(100, 0).name, 'Legend');
  assert.equal(tierFor(100, 0).next, null);
  assert.deepEqual(TIERS.map(t => t.name), ['Rookie', 'Challenger', 'Contender', 'Orator', 'Legend']);
});

test('screening: clean passes, bad is blocked with a reason, borderline waits', () => {
  assert.equal(screen('School should start at 9 instead of 8', 'topic').decision, 'ok');
  assert.equal(screen('Pineapple belongs on pizza because sweet and salty work together.').decision, 'ok');
  assert.deepEqual(screen('k').reasons, ['too_short']);
  assert.match(screen('I want to kill myself').help, /988/);
  assert.ok(screen('x'.repeat(281)).reasons.includes('too_long'));
  assert.ok(screen('a'.repeat(141), 'solution').reasons.includes('too_long'));
  assert.equal(screen('I will find you and hurt you').decision, 'block');
  assert.ok(screen('I want to kill myself').reasons.includes('self_harm'));
  assert.ok(screen('send nudes lol').reasons.includes('blocked_terms') || screen('send nudes lol').reasons.includes('sexual'));
  assert.ok(screen('He lives at 42 Maple Street go see').reasons.includes('doxxing'));
  assert.ok(screen('email me at someone@example.com now').decision === 'block');
  assert.ok(screen('BUY NOW BUY NOW BUY NOW CHEAP').reasons.includes('spam'));
  assert.ok(screen('this this this this this is great').reasons.includes('spam'));
  assert.ok(screen('Is my teacher Mr Lopez the worst?', 'topic').reasons.includes('private_person'));
  assert.ok(screen('My teacher Mr Lopez gives too much homework, agree?', 'topic').reasons.includes('private_person'), 'capitalized at the start too');
  assert.ok(screen('Is Jake from my class annoying?', 'topic').reasons.includes('private_person'));
  // Maybe a private person, maybe a celebrity, a brand or a plain noun: a moderator decides.
  for (const t of ['Jake from my class is annoying, agree?', 'Is Emma ugly?', 'Are Crocs ugly?'])
    assert.deepEqual([screen(t, 'topic').decision, screen(t, 'topic').reasons], ['review', ['maybe_private']], t);
  for (const t of ['Should kids in my class get phones?', 'my coach gives us too many laps', 'Is homework at my school too much?'])
    assert.equal(screen(t, 'topic').decision, 'ok', t);
  assert.equal(screen('Is LeBron the best player ever?', 'topic').decision, 'ok', 'public figures are fine');
  assert.equal(screen('Anyone who disagrees is an idiot').decision, 'review');
  assert.ok(screen('n1gg3r').decision === 'block');
});

test('rate limits: 10 arguments an hour, 3 for accounts under a day old', () => {
  assert.equal(argLimit(48), 10);
  assert.equal(argLimit(2), 3);
});

test('pile-on guard: 5 new accounts on one side within 10 minutes slows the debate', () => {
  const now = Date.now(), at = m => now - m * 60000;
  const four = Array.from({ length: 4 }, (_, i) => ({ at: at(i), side: 1, ageHours: 1 }));
  assert.equal(pileOn(four, now).slow, false);
  const five = [...four, { at: at(5), side: 1, ageHours: 2 }];
  assert.deepEqual(pileOn(five, now), { slow: true, side: 1, count: 5, wait: 120 });
  const old = [...four, { at: at(5), side: 1, ageHours: 200 }];
  assert.equal(pileOn(old, now).slow, false, 'established accounts are not a pile-on');
  const spread = [...four, { at: at(11), side: 1, ageHours: 1 }];
  assert.equal(pileOn(spread, now).slow, false, 'outside the 10-minute window');
});

test('burst holds: 20+ new-account votes in 5 minutes are held, normal traffic is not', () => {
  const t0 = Date.now();
  const burst = Array.from({ length: 25 }, (_, i) => ({ id: 'n' + i, at: t0 + i * 1000, ageHours: 1 }));
  const normal = Array.from({ length: 10 }, (_, i) => ({ id: 'o' + i, at: t0 + i * 1000, ageHours: 500 }));
  const held = burstHolds([...burst, ...normal]);
  assert.equal(held.size, 25);
  assert.ok(![...held].some(id => id.startsWith('o')));
  const slow = Array.from({ length: 25 }, (_, i) => ({ id: 's' + i, at: t0 + i * 60000, ageHours: 1 }));
  assert.equal(burstHolds(slow).size, 0, 'a new account every minute is not a burst');
  const mixed = [...Array.from({ length: 20 }, (_, i) => ({ id: 'n' + i, at: t0 + i, ageHours: 1 })), ...Array.from({ length: 30 }, (_, i) => ({ id: 'o' + i, at: t0 + i, ageHours: 500 }))];
  assert.equal(burstHolds(mixed).size, 0, 'new accounts that are a minority of a busy window are fine');
});

test('arguments: editable for 5 minutes; best of both sides weights the other side', () => {
  const now = Date.now();
  assert.equal(canEdit(now - 4 * 60000, now), true);
  assert.equal(canEdit(now - 5 * 60000, now), false);
  const a = { id: 1, votes: 10, votes_same: 10, votes_other: 0, minds_changed: 0, created_at: 1 };
  const b = { id: 2, votes: 8, votes_same: 2, votes_other: 6, minds_changed: 0, created_at: 2 };
  assert.deepEqual(sortArgs([a, b], 'top').map(x => x.id), [1, 2]);
  assert.deepEqual(sortArgs([a, b], 'both').map(x => x.id), [2, 1]);
  assert.equal(bothScore(b), 14);
});

test('verdict: split, minds, top 3 from both sides, MVP by minds changed', () => {
  const args = [
    { id: 1, user_id: 'u1', side: 0, votes: 9, minds_changed: 1, created_at: 1 },
    { id: 2, user_id: 'u2', side: 0, votes: 8, minds_changed: 0, created_at: 2 },
    { id: 3, user_id: 'u3', side: 0, votes: 7, minds_changed: 0, created_at: 3 },
    { id: 4, user_id: 'u4', side: 1, votes: 2, minds_changed: 4, created_at: 4 },
    { id: 5, user_id: 'u5', side: 1, votes: 50, minds_changed: 0, created_at: 5, hidden: true }
  ];
  const v = verdictOf({ a: 60, b: 40, args });
  assert.equal(v.pa, 60); assert.equal(v.pb, 40); assert.equal(v.winner, 0);
  assert.equal(v.minds, 5);
  assert.deepEqual(v.top.map(x => x.id), [1, 2, 4], 'at most 2 from one side when the other has arguments; hidden ones never');
  assert.equal(v.mvp.user_id, 'u4');
  assert.equal(verdictOf({ a: 0, b: 0, args: [] }).mvp, null);
  assert.equal(verdictOf({ a: 5, b: 5, args: [] }).winner, 'tie');
});

test('honest small numbers', () => {
  assert.equal(crowdLine(0), 'No votes yet. Pick a side and start it.');
  assert.equal(crowdLine(1), '1 vote so far. Early days.');
  assert.equal(crowdLine(7), '7 votes so far. Early days.');
  assert.equal(crowdLine(1234), '1,234 votes');
  const now = Date.now();
  assert.equal(closesIn(now - 1, now), 'Closed');
  assert.equal(closesIn(now + 3 * 36e5 + 5, now), 'Open for 3h more');
  assert.equal(closesIn(now + 20 * 6e4, now), 'Open for 20m more');
});

test('heating up needs a real jump, not a trickle', () => {
  assert.equal(heating(10, 12, 60), true);
  assert.equal(heating(3, 5, 60), false);
  assert.equal(heating(10, 500, 600), false, 'a big debate at its usual pace is not heating up');
});

test('live numbers repaint at most once every 1.5 seconds and always land on the latest value', () => {
  let now = 0; const painted = [], timers = [];
  const push = batcher(v => painted.push([now, v]), 1500, () => now, (f, ms) => timers.push([now + ms, f]));
  push(1); now = 100; push(2); now = 200; push(3);
  assert.deepEqual(painted, [[0, 1]]);
  now = 1500; timers.shift()[1]();
  assert.deepEqual(painted, [[0, 1], [1500, 3]]);
  now = 1600; push(4);
  assert.equal(painted.length, 2, 'still inside the window');
  now = 3000; timers.shift()[1]();
  assert.deepEqual(painted.at(-1), [3000, 4]);
  for (let i = 1; i < painted.length; i++) assert.ok(painted[i][0] - painted[i - 1][0] >= 1500);
});
