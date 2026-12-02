# Changelog: Thread 2 (Debates, ranks, Top 10)

Branch `thread-2-debates-ranks`, built on Thread 1's foundation (`thread-1-foundation-today`).

## Flag state

**`FEATURE_DEBATES` is ON by default** (`flags.js`), turned on after every check below passed. The database has its
own switch too: `verd_private.config` row `debates_on` (1 = open, 0 = the arena is closed server-side, whatever the
app's flag says).

**Before this merges to main:** paste the new `setup.sql` into Supabase > SQL Editor on the live project, then run
the seeds (`node scripts/seed-debates.mjs --sql`, paste the output). Until the database has Debates, the page says
"Debates are being set up. Check back soon." instead of breaking, but the Debates tab would be empty.

## Section 1.3: the Debates page

- One feed with filter chips: Hot, New, Top Today, Rising, Fix-it, Versus (`/debates?f=...`). The feed ends ("That's
  every open debate for now.") instead of scrolling forever.
- Three formats: **Debate** (For / Against, 280-character arguments), **Fix-it** (a problem, 140-character fixes,
  votes, author merges, Best fix crown, Implementation notes), **Versus** (A or B, with a short debate underneath).
- Debate page: two argument columns sorted by votes, a "Best of both sides" tab (upvotes from the other side count
  double, minds changed triple), upvote either side, "Changed my mind" with undo, minds changed per argument and in
  total, the split only after you pick a side.
- 24 hours open, then the **Verdict** page (`/debates/<id>/verdict`): final split, minds changed, top 3 arguments
  (both sides), MVP, rank, and a share card.
- Live pulse: "Heating up" when a debate gains votes fast (8+ in 10 minutes and 3 times its usual pace). Live numbers
  repaint at most once every 1.5 seconds and always land on the latest value; nothing animates with Reduce Motion on.
- **Debate of the Day** is crowned at day close from the Top 10, needing at least 5 people. Day close is at
  **midnight Pacific (America/Los_Angeles)**, the same day boundary as the daily question.
- Search in the Debates header (`/debates/search`): topics, debates, and @names of people who turned on
  "Let people find me in Debates search" (off by default).
- Community Rules page (`/debates/rules`), linked from the composer, with how enforcement and appeals work.

## Workstream 13: Debates built out

- **Arguments:** 280 characters, one per person per debate, editable for 5 minutes, upvotes on either side,
  "Changed my mind" with undo, "Best of both sides" sort.
- **Fix-it:** solution cards with counts, the author merges duplicates (votes move across once, nobody counts
  twice), Best fix at close, collapsed Implementation notes the winner's author can fill in.
- **Lifecycle jobs** (all idempotent, logged in `verd_private.job_log`, each period recorded once in
  `verd_private.job_runs`; tests run every job twice and check nothing changes):
  - refresh rankings every 5 minutes (`job_refresh_ranks`), also rebuilding the Top Debaters cache;
  - close debates at 24 hours and compute the verdict (`job_close_debates`);
  - day close: snapshot the day's Top 10 into `leaderboard_snapshots`, crown Debate of the Day (`job_day_close`);
  - weekly Top Debaters snapshot (`job_weekly`);
  - anti-gaming: hold bursts, release held votes once they pass (`job_antigaming`).
  These run from `verd_private.tick()`, which the app's own calls trigger at most once a minute
  (`maybe_tick`), so nothing depends on pg_cron (it can call `tick()` too if it's ever turned on). XP, badges and
  recaps are Thread 3's: the jobs emit the events they need (below).
- **Moderation pipeline:**
  - Screening of every topic, argument and fix, in the composer (`screen` in `debates-core.js`) and again in the
    database (`verd_private.screen_text`), which always decides: slurs and blocked terms (shared list with posts),
    threats, doxxing (addresses, phone numbers, emails), sexual content, self-harm language (refused with a pointer to
    help), spam (shouting, links, repeats). Borderline items wait for a moderator instead of going live.
  - Topics about a specific private person are refused ("my teacher Mr Lopez"), or held when it could be a public
    figure ("Is Emma ugly?").
  - Reports: 3 reports hide an argument, fix or debate for everyone until a moderator keeps or removes it.
  - Rate limits: 10 arguments an hour, 3 for accounts under a day old, 60 an hour per network (a hash of the
    address, never the address itself); 3 new debates a day, 1 for new accounts.
  - Pile-on guard: when 5+ accounts under a day old post on one side of a debate within 10 minutes, everyone waits
    2 minutes between arguments there and new accounts' arguments are held, until the burst passes.
  - Block (Thread 1's blocks) and mute (`public.mutes`, created here, shared with Thread 3).
  - Admin queue: `debate_mod_queue` and `debate_mod_decide` (moderators only), plus `release_held_votes`.
- **Civility signals:** Respect (upvotes you gave to the other side, counted at most 5 a day), Mind-changer (minds
  your arguments changed), and tiers built on them (below). Badges themselves are Thread 3's.

## Workstream 14: ranks, Top 10, going viral

### Final ranking formula

```
score = log10(1 + weighted_votes) × (0.6 + 0.4 × split_score) × quality_factor × decay × share_bonus
```

| Part | Final value |
|---|---|
| `weighted_votes` | Unique accounts only, the author's own vote never counts. Weight 0.3 under 24 hours old, 1.0 normal, rising evenly from day 7 to 1.2 at 60 days of clean history. An upheld report against someone restarts their climb. Held votes count 0 until released. |
| `split_score` | `1 − 2 × |share_A − 0.5|`; 0 with no votes. For Fix-it, the two leading fixes are the two sides. |
| `quality_factor` | `1 + 0.15 × min(3, minds changed per 100 votes) + 0.1 × min(1, arguments per voter) − min(0.5, 2 × reports per vote)` |
| `decay` | `0.5 ^ (hours since it opened / 8)`: a half-life of 8 hours within the daily window. Queue questions decay from the later of when they were added and the start of the day. |
| `share_bonus` | `1 + min(0.10, 0.01 × unique shares)`: each unique sharer adds 1%, at most 10%. Someone who arrives through a share link votes at their own account weight like anyone else; tracking who invited whom is Thread 3's invite system. |
| Ties | The older item first, then the lower id. |
| Boards | Show ranks only once 10 items qualify; before that, "Today's debates" without numbers. |

Tuning against the formula as written in the brief: the only added numbers are the veteran ramp (day 7 to 60), the
report penalty (2 × reports per vote, capped at 0.5) and the share bonus (1% each, capped at 10%). The same numbers
live in `RANK` (`debates-core.js`) and `verd_private.debate_score`; a test checks the two match number for number.

### Boards

All computed in the database, refreshed every 5 minutes (cached in `verd_private.board_cache`), snapshotted at day
close and weekly into `leaderboard_snapshots`:

1. **Top 10 Debates Today**: open debates by the formula.
2. **Top 10 Questions Today**: Thread 1's queue items by the same formula.
3. **Top Debaters This Week**: by `3 × minds changed + Respect` this week, never raw votes.
4. **Top Oracles This Week**: people with at least 5 scored predictions this week, by accuracy = 100 minus their
   average miss (the same number Thread 3's Me shows). It reads Thread 3's `public.predictions` ("Predict the
   split"); on a database without that table it honestly says there's nothing yet instead of showing made-up people.
5. **Friends leaderboard**: private to a circle, so it's Thread 3's (Friends). Nothing from Friends is read here.

### Anti-gaming

One vote per account per item; account-age weights; rate limits per account and network; velocity check (20+ votes
from accounts under a day old in any 5 minutes, over half of that window's votes, are held: kept, not counted, until
they're a day old and nothing else is wrong); authors can't vote on their own items for ranking; flagged items are
hidden pending review, never silently deleted; the appeal path is on the Community Rules page. A brand-new account
can't move a board in an afternoon: its votes count 0.3 and a burst of them is held.

### The climbing experience

- Live rank on the debate's own page ("#4 today") with up/down movement and a sparkline of its last 12 snapshots.
- "Your debate just entered the Top 10" and "Your question just entered the Top 10": a `top10_entered` event, once
  per item. Delivering it as a notification (and capping those) is Thread 3's notification system.
- Author credit: "Started by @name" on debates and on Debate of the Day; Thread 1's Today shows "Asked by @name".
- Hall of Fame (`/debates/hall`): every Debate of the Day, every Question of the Day author, and each week's top 3
  debaters (the last 12 weeks; a season here is the run of weeks shown, since Verd has no named seasons yet).
- **Debater tiers** on your debater card: Rookie (0), Challenger (10), Contender (40), Orator (120), Legend (300)
  points, each with a title and the next rung shown. A tier-up plays a short animation once (not with Reduce Motion
  or calm mode).
- Weekly public challenge on the debater card: "Change 3 minds this week", with progress.
- Share cards (drawn on the device from the tokens, then the share sheet with the image and a link): the verdict,
  "I'm #3 today", "I changed 12 minds this week", "My question is tomorrow's question".
- Deep links: `/d/<id>` (an open debate: preview tags and picture for chat apps, not indexed, then straight into the
  app) and `/d/<id>/verdict` (a closed debate: an indexable public page with the split, minds changed, top
  arguments, MVP, Best fix). Daily question verdicts: `/q/<day>/verdict` (past days only, with enough answers).
  Preview pictures are 1200 × 630 PNGs from `/api/d?img=<id>`. None of these pages has anything from Friends.
- Referral rewards and Duels: inviting and duelling are between friends, and the reward (a cosmetic) is
  customization, so both are Thread 3's per the scope rules (what you do NOT build: Friends, rewards,
  customization).

## Integration contract

1. **Flag:** everything is behind `FEATURE_DEBATES` (on, above). The nav item, the + menu entries "Start a debate"
   and "Post an issue to fix", and the first-run tour card are registered through Thread 1's `routes/index.js` and
   `tour.js`.
2. **Reward events** (`verd_private.emit_event`, written inside the database function that did the action, so they
   can't be faked; Thread 3 consumes them). Types added to `public.events`: `debate_closed_mvp`, `debate_closed`,
   `top10_entered`, `question_of_day` (`argument_posted`, `argument_upvoted` and `mind_changed` were already on
   Thread 1's list). Payloads:

   | Type | user_id | Payload |
   |---|---|---|
   | `argument_posted` | the author | `{debate_id, argument_id, side, kind, held}`; for a fix: `{debate_id, solution_id, kind: 'fixit', held}` |
   | `argument_upvoted` | the voter | `{debate_id, argument_id, author_id, opposing}` (`opposing`: true when the upvote went to the other side) |
   | `mind_changed` | the person who changed | `{debate_id, argument_id, author_id, from_side, to_side}` |
   | `debate_closed_mvp` | the MVP | `{debate_id, user_id, minds, votes, crowned}` (`crowned`: true for Debate of the Day's MVP at day close) |
   | `debate_closed` | the debate's author | `{debate_id, total, minds}` |
   | `top10_entered` | the author | `{kind: 'debate' or 'question', item_id, author_id, rank, key}`, once per item |
   | `question_of_day` | the asker | `{day, author_id, item_id, key}`, when the queue promotes their question |

   Page metrics for Thread 3 (`verd:metric-request`): `view_debates`, `debate_argument_posted`, `mind_changed`,
   `top10_entered`.
3. **Tokens only:** every color, size, space, radius and timing in `debates/style.js` is a Thread 1 token;
   `tests/debates-guardrails.mjs` fails on any written-out value. The share pictures read the tokens from the page.
4. **Performance:** Debates is its own code-split chunk (not loaded on Today); votes, upvotes, arguments and
   "Changed my mind" are optimistic and roll back if the database says no; long lists skip painting off-screen rows
   (`content-visibility`) and the feed loads 30 at a time; live counts repaint at most every 1.5 seconds. Lighthouse runs in CI
   (`.github/workflows/debates-checks.yml`, `tools/lighthouse-debates.mjs --assert`).
5. **Old feed posts:** public posts that weren't turned down became debates with every vote kept: two-answer posts
   are Versus, yes/no ones are Debates. "USA is the best Country" became the neutral Debate "Is the USA the best
   country to live in?" (For / Against). Posts older than a day come in closed, with their verdict. Friends posts
   and photo posts never move. The posts themselves are untouched.
6. **Seeds:** 15 debates (6 Debate, 4 Versus, 5 Fix-it) across school, tech, food, sports, money and the other
   existing topics, opening in three waves of 5 at midnight Pacific. `scripts/seed-debates.mjs`, safe to run twice;
   a test screens every line with the app's own screening.
7. **Deep links and share images:** above. The tags and pictures were checked with the crawler user agents of
   iMessage, Instagram, WhatsApp, X and Google in `tests/debate-links.mjs`; seeing the preview inside the real apps
   needs a phone and a live address, so that check is left for Heaton after merge.
8. **Top 10 Questions** uses the same formula on the queue; both boards wait for 10 qualifying items.
9. **Search** is in the Debates header.

### Data model

New tables, all with row-level security on and no direct access for the browser roles (everything goes through
security-definer functions): `debates` (kind debate|fixit|versus, title, side_a, side_b, author_id, status,
opens_at, closes_at, scope, score, rank_now, rank_prev, rank_snapshot, verdict, crowned_on...), `debate_votes`,
`arguments`, `argument_votes`, `mind_changes`, `solutions`, `solution_votes`, `debate_reports` (posts keep
`public.reports`), `mutes` (shared with Thread 3), `debate_shares`, `leaderboard_snapshots`; private:
`verd_private.job_runs`, `job_log`, `debater_standings`, `board_cache`. Blocks are Thread 1's `public.blocks`.
`profiles.searchable` (off by default) was added. Indexes on created_at, status, scope and score.

## Verification

| Check | Result | Where |
|---|---|---|
| Rules (formula, weights, decay, tiers, screening, pile-on, bursts, verdict, throttling) | 20 of 20 pass | `tests/debates-core.test.mjs` |
| Database (permissions, formula parity, lifecycle, jobs twice, anti-gaming, moderation, migration, events) | 22 of 22 pass | `tests/db-debates.test.mjs` |
| End to end in a browser (posting, sides, Respect, Changed my mind + undo, Fix-it merge, verdict, 3 reports, pile-on, 3 widths) | 8 of 8 pass | `tests/e2e-debates.mjs` |
| Links and share pictures | 5 of 5 pass | `tests/debate-links.mjs` |
| Seeds | 2 of 2 pass | `tests/seed-debates.test.mjs` |
| Tokens only | 2 of 2 pass | `tests/debates-guardrails.mjs` |
| Load: feed, debate, vote, argument, upvote, boards, my card at 50× expected traffic | p95 ≤ 25 ms (budget 200), no failures | `docs/perf/debates-load.json` |
| Lighthouse mobile (feed, debate, Fix-it, verdict, Top 10) | Performance 100 and Accessibility 100 on all five; CLS 0 | `docs/perf/debates-lighthouse.json` |
| Thread 1's page speed gate with Debates on (Today, Me, Past verdicts, Privacy, 3 runs each) | 100 on every score, CLS 0 on Today with the Debates nav item | `tools/lighthouse.mjs` |
| The whole suite on this branch (Thread 1's tests included) | Every test passes | `tests/` |
| Moderation dry run, 20 items | 6 published, 5 held, 9 refused; composer and database agreed 20 of 20 | `docs/moderation-dry-run.md` |
| Screens at 375, 768, 1440 (dark), 375 light, share cards; Reduce Motion leaves nothing animating | 62 pictures | `docs/review-after/thread-2/` |

### Click-off checklist (Debates scope)

No splash or spinner before content (1); reading needs no account, writing asks only when you post (2); no popup in
the first 10 seconds (3); small numbers are framed honestly and empty states have a next step (4, 5); contrast passes
in both themes and nothing sits under the nav (6, 7); tap targets are at least 44 px (8); the header says what the
arena is (9); naming is consistent (Debate, Fix-it, Versus, Verdict) (10); 1440 uses the width with two columns (11);
Rules is in the Debates header, Privacy and Terms are in the app's nav and on every share page (12); seeds are plain two-sided wording
(13); every tap has a press state (14); errors and offline say what happened and what to do (15). **16:** CLS 0 on
every Debates page, live numbers batched to 1.5 s, no layout shift when boards load. **18:** Debates sends no
notifications itself; it only emits events, and Thread 3's capped system decides. **20:** new accounts count 0.3 and
bursts are held, so a board can't be gamed in an afternoon. **19:** nothing from Friends is public; share pages and
verdict pages read only public debates and the world split.

## After launch: the desktop layout (2026-12-02)

Heaton saw the side panel (rank card and Today's debates) sitting on top of the feed on a laptop. The review pictures
came from a stand-in page without the app's own columns. In the real app, Debates lives in a 560 px middle column,
but it split into feed plus side panel by the window's width, which left the feed 112 to 192 px wide. Fixed:

- Debates lays itself out by its own width (CSS container queries), never the window's. It has no right rail of its
  own, so on wide screens it also takes the rail's column: feed 608 px beside a 320 px panel at 1440.
- The app's wide layout (left nav, middle column, right rail) starts at 1080 px instead of 900 px. Its three
  columns need 1072 px, so screens 900 to 1072 px wide used to scroll sideways on every page. They now get the
  tablet layout. The change is in app.css and app.js together.
- A debate's two sides of arguments now really show side by side on tablets and up. Before, app.css's
  `[hidden]{display:none !important}` beat the Debates rule, so only one side showed and the side switch was gone.
- New check `tests/e2e-debates-layout.mjs` builds the app as Vercel does and checks 375 to 1920 px: no sideways
  scroll, the panel never sits on the feed, chips stay in their column, and both sides show once there's room. It
  fails on the old code and runs in the Debates checks workflow.

## Files

New: `debates-core.js`, `debates/style.js`, `debates/share.js`, `debates/rules.js`, `api/d.js`,
`supabase/migrations/20261202100000_debates.sql`, `scripts/seed-debates.mjs`, `scripts/moderation-dry-run.mjs`,
`tools/lighthouse-debates.mjs`, `.github/workflows/debates-checks.yml`, `tests/debates-core.test.mjs`,
`tests/db-debates.test.mjs`, `tests/e2e-debates.mjs`, `tests/debate-links.mjs`, `tests/seed-debates.test.mjs`,
`tests/debates-guardrails.mjs`, `tests/debates-harness.mjs`, `tests/load-debates.mjs`, `tests/screens-debates.mjs`,
`docs/moderation-dry-run.md`, `docs/perf/debates-load.json`, `docs/perf/debates-lighthouse.json`,
`docs/review-after/thread-2/`, this file.

Changed: `routes/debates.js` (Thread 1's placeholder, now the Debates page), `flags.js` (flag on), `setup.sql`
(rebuilt from the migrations), `vercel.json` (the `/d/` and `/q/<day>/verdict` rewrites and the share function),
`tests/db-v2.test.mjs` (the new functions on the permission list), `tests/supabase-stub.sql`, `tests/e2e-thread1.mjs`
(its flag test now expects Debates in the nav, on by default, and still checks Friends' off state).
