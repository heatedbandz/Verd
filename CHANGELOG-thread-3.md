# Thread 3: Friends, rewards and customization

Branch `thread-3-friends-rewards`. It has Thread 1 (`thread-1-foundation-today`) and Thread 2
(`thread-2-debates-ranks`) merged in, so the three run and are tested together. Same stack as before: plain
JavaScript modules built by Vite, Supabase (Postgres functions with row level security). No new framework.

## Flag state

**`FEATURE_FRIENDS` is on by default** (`flags.js`), switched on once every check below passed. `FEATURE_DEBATES`
(Thread 2) is on too.

- To turn Friends off for a whole build, production included: set `VITE_FEATURE_FRIENDS=0` in Vercel's environment
  variables and redeploy. While off, its nav item, + entry, tour card, Me and Settings sections, Predict and `/f/` links
  disappear and its code is never downloaded.
- To try a preview with it off: add `?flags=-friends` to the address (outside production only). `?flags=` clears it.

## Workstreams

### 1. Friends page (`/friends`)
Three tabs: **Asks**, **Circles**, **People**. Code-split (`routes/friends.js`, `friends.css`), loads only when opened.

- **Five ask types**: Approve me? (Yes / No), Pick for me (2 to 4 options, each words and/or a photo), Advice (free
  text; the asker marks one reply **Most helpful**, which counts toward that friend's **Advisor** stat), Guess my pick
  (friends guess your answer to today's question before you answer), Rate my take (Agree / Disagree / Needs work plus
  one optional line).
- **Expiry**: 24 hours, extendable to 3 days. Expired asks close, leave the waiting list, and their links stop opening.
- **3 asks a day** per person (the database counts; the page says how many are left).
- **"Friends are waiting on you"**: the inbox at the top of Asks, oldest first; Today shows the count too.
- **Names or anonymous**: names show by default. Anonymous is allowed only for asks to a circle of 20 or fewer, and
  the composer runs a tone check on the words first.
- **Kind-only reactions**: 👍 ❤️ 😂 🤝 💡. No downvotes, no counts on people.
- **Verdict on me**: a share picture of an ask's result. Names are off unless you turn them on (never on anonymous
  asks). Three picture styles (Matches my theme; Minimal at level 14; Bold at level 27).
- **Guest answers by link** (`/f/<token>`, `routes/f.js`): the asker can turn on a link for one ask. Anyone answers
  with no account (an optional first name only the asker sees), then sees the verdict so far, then one invitation to
  join, once. Never indexed (`X-Robots-Tag` and a `noindex` meta).
- **Circles**: named, with a colour and an emoji; "Close friends" exists from the start. Joining needs a yes.
- **Adding friends**: exact @name, invite link (whoever joins with it is a friend both ways: the inviter's app adds
  them back the next time it opens, as the link promises), QR code, opt-in contact matching (hashed on the phone,
  only hashes leave it), friends-of-friends suggestions.
- **Friend card**: agreement %, Twin / Opposite, shared streak, level, Advisor count, Nudge, Mute, Block, Report.
- **Pair and circle streaks**, with "Your streak is resting" instead of a broken-streak message.
- **Nudges**: one per friend per day, and each person can mute nudges.
- **Weekly Friends Recap**: your Twin and Opposite, how alike each friend was, asks and helpful replies, shareable.
- **Safety and privacy**: friends-only by default, block and mute are one tap, Report on every reply; a reply with 3
  reports collapses for everyone.
- Me's old friend controls moved here (Me links to Friends).

### 10. Verdict texture and rewards
- **Verdict texture**: the count runs up, the majority glows, a rare take (under 15%) gets its own line, a haptic
  tick when the verdict lands. Sound is off by default.
- **Predict the split**: before the reveal, guess what share picked your answer. Within 3 points: +25 XP; within 10:
  +10 XP. Scored at midnight. Accuracy shows on Me. Best oracle among friends each month. It starts from your
  second day of answering, so a first visit goes straight to its verdict. One tap skips it; Settings turns it off.
- **XP, levels and a reward at every level**: tables below. The reward engine (`20261202300100_reward_engine.sql`)
  reads `public.events`, is idempotent (an event never pays twice), and caps each group per day.
- **Streak freezes**: one to start, one more every 7 answers, at most 2 held, used automatically. Weekend mode
  (Saturdays and Sundays don't count). Your longest streak is kept. Calm mode (Settings > Display, Thread 1's)
  hides streaks, XP and badges and keeps only friends' notes.
- **Opinion type** after 5 answers, updated every 14 days, labelled entertainment only: The Contrarian, The Crowd
  Pleaser, The Wildcard, The Moderate.
- **Badges** with locked silhouettes and how to earn each (list below).
- **A reason for tomorrow** on Today after you answer: your guess is scored at midnight, the streak tomorrow makes,
  the next level's reward when it's close.
- **Notifications**: off until you turn pushes on; at most 1 a day by default (0 to 5); categories (daily question,
  friends, debates, ranks, recap); quiet hours (10 PM to 8 AM by default); per-friend mute; several at once arrive as
  one; after 3 days of pushes nobody opened, Verd stops sending until you open it. Every note also shows on Me under
  **For you**, with Mark all read.
- **Install prompt** after day 3 of answering, at most twice, 3 days apart.
- **Seasons**: weekly (from Monday) and monthly (from the 1st) boards; your best finish is kept on Me.

### 11. Customization (Settings)
- **Themes**: Midnight, Aurora (level 3), Sunset (5), Forest (7), Mono (9), Pure Black, Light.
- **Accents**: Mint, Sky, Violet, Coral, Lime (19), Rose (11), Gold (8), Ice (17), Dusk (23), Ocean, Sun. An accent
  that can't reach 4.5:1 contrast on the chosen theme is refused, and the page says why ("Sun is too hard to read
  on Light").
- **Card style** (Glass, Solid, Outline), **density** (Comfy, Compact), **text size** (Small to Extra large).
- **Avatar builder**: shape, eyes, mouth, colour, extras; some unlock by level, some by badge.
- **Profile identity**: earned titles, up to 3 pinned badges, profile accent, bio.
- **Home layout**: reorder or hide the extras under Today's verdict; which page Verd opens on; default scope.
- **Feel**: haptics, sound, Predict on or off, weekend mode. (Calm mode and Reduce motion stay in Thread 1's
  Display section, and Friends follows them.)
- **Notification settings**: as above.
- **App icons**: Mint, White, Black. The tab icon changes at once; the home-screen icon is the one in place when Verd
  is added to the home screen.
- **Share card styles**: as above.
- Everything is **earned, never bought**. Choices save to the account (`save_settings`) with this phone as the
  fallback; a new phone starts with them. Changing the look never reloads the page.

### 12. Privacy (RLS)
Every new table has row level security on and no direct access for browser roles; everything goes through
`security definer` functions that check who is asking. `tests/db-friends.test.mjs` (20 tests) and
`tests/db-v2.test.mjs` (the list of what each role may call) prove it: strangers never see an ask, an answer, a
circle or a name; anonymous asks never reveal who answered; blocked people vanish both ways; link guests read one
ask and nothing else.

### 16. Measurement and `/admin`
- Moments logged by Verd itself (no third-party tracker; a random id per browser, never anything anyone wrote):
  view_question, vote, view_verdict, predict_set, share_tap, invite_created, signin_prompt_shown,
  signin_completed, friend_ask_created, friend_answer_guest, debate_argument_posted, mind_changed, queue_submit,
  queue_upvote, top10_entered, return_next_day, push_opt_in (plus view_friends, friend_answer, view_debates).
- KPIs: time to first vote, vote rate, share rate, next-day return, friend asks answered, guest to account, guest
  answers via links, visits. Each against last week and against the first measured week.
- `/admin`: moderators only (the database checks on every call). KPIs, each day's counts, and the last scheduled
  jobs. Not in the nav, never indexed.
- Scheduled jobs (`run_jobs`): expire asks, score predictions and catch up rewards, the daily and weekly notes,
  seasons. Safe to run any number of times; logged in `verd_private.job_log` next to Debates' jobs.

## XP table (final)

| What | XP | Goes to | Daily cap (group) |
|---|---|---|---|
| Answered today's question | 10 | you | 60 (votes) |
| First answer of the day | 5 | you | 60 (votes) |
| Answered a friend's ask | 10 | you | 60 (votes) |
| Picked a side in a debate | 10 | you | 60 (votes) |
| Close prediction (within 10) | 10 | you | 25 (predict) |
| Mind reader (within 3) | 25 | you | 25 (predict) |
| Guessed a friend's pick | 5 | you | 20 (guess) |
| Upvoted by the other side (Respect) | 4 | the author | 40 (upvotes) |
| Upvoted by your side | 1 | the author | 40 (upvotes) |
| Your argument changed a mind | 10 | the author | 100 (minds) |
| Most helpful reply | 8 | the author | 40 (helpful) |
| You made a Top 10 (question or debate) | 30 | the author | 130 (top) |
| Question of the Day | 100 | the author | 130 (top) |

Levels: level L starts at 40 × (L − 1)^1.7 XP, rounded to fives. Level 2 comes on the first day, level 5 in about
ten days, level 10 in about six weeks, level 30 (the top) in about a year.

## Level rewards (one at every level)

| Level | Reward | Level | Reward |
|---|---|---|---|
| 2 | Shades for your avatar | 17 | The Ice accent |
| 3 | The Aurora theme | 18 | The Silver avatar colour |
| 4 | The title Regular | 19 | The Lime accent |
| 5 | The Sunset theme | 20 | A halo for your avatar |
| 6 | A cap for your avatar | 21 | A cheeky grin for your avatar |
| 7 | The Forest theme | 22 | A bow for your avatar |
| 8 | The Gold accent | 23 | The Dusk accent |
| 9 | The Mono theme | 24 | The blob avatar shape |
| 10 | The title Veteran | 25 | The title Legend |
| 11 | The Rose accent | 26 | The Charcoal avatar colour |
| 12 | A crown for your avatar | 27 | The Bold share card |
| 13 | The hexagon avatar shape | 28 | An antenna for your avatar |
| 14 | The Minimal share card | 29 | Heart eyes for your avatar |
| 15 | The title Sage | 30 | The title Icon |
| 16 | Starry eyes for your avatar | | |

## Badges

| Badge | How | Steps |
|---|---|---|
| Streak | Longest streak | 3, 7, 30, 100 days |
| Rare Take | Side with the minority | 5 times |
| Oracle | Predict within 3% | 5 times |
| Peacemaker | Change 3 minds, or give 25 Respect upvotes | once |
| Advisor | Most-helpful replies | 5 |
| First 50 | Vote within the first 50 on a question | once |
| Top 10 | Write a question or start a debate that makes a Top 10 | once |
| Question of the Day | Write the Question of the Day | once |

## Hard-coded colours left (theming doesn't change them)

The app's own CSS (`app.css`, `friends.css`, `rewards.css`) has none: every colour is a `tokens.css` name, which the
themes override. What's left, on purpose or for later:

- `index.html`: `<meta name="theme-color" content="#07101f">` for the first paint. The theme code updates it at once.
- `index.html` `verd-data`: the share-picture backgrounds per topic (`colors`) and Verd's own (`house`). Share
  pictures are Verd-branded and look the same whatever theme the sharer uses.
- `share.js`, `share-card.js`, `theme.js`, `settings-look.js`: fallback colours used only if a token can't be read.
- `avatar.js` (the avatar palette) and `look-sync.js` (the three app icons): fixed colours by design.
- Server-drawn link pictures (`api/og.js`, `api/d.js`) use Verd's dark look, not the viewer's theme.

## Checks

- Database: 107 tests across the three threads pass together (`db-v2`, `db-friends`, `db-debates`, `db`), and
  `setup.sql` matches the migrations (`node tools/build-setup.mjs --check`).
- Unit: core, rewards, first paint, outbox, debates core.
- Phones (`tests/e2e-thread3.mjs`, 8 tests): circle plus invite link, the five ask types, a guest answering by link
  then seeing the verdict, Most helpful to Advisor (and the For you note), an ask expiring, a theme change with no
  reload (and a refused accent), the offline outbox for Friends replies, Predict before the vote (never on a first
  answer). Thread 1's and Thread 2's phone suites also pass on this branch with Friends on.
- Screenshots at 375, 768 and 1440: `docs/review-after/thread-3/` (`node tools/thread3-review.mjs --shots`).
- Lighthouse, mobile (Slow 4G, 4x CPU) on a build: `docs/perf/thread3-lighthouse.json`
  (`node tools/thread3-review.mjs --lighthouse`). Performance 100 on Today, Friends, Me and Settings (the last three
  signed in) and 99 on the link page; Accessibility 100 on all five; no layout shift on any signed-in page. The link
  page's largest paint (2.1 s) is the friend's ask itself, now that a page opened at its own address no longer shows
  Today first (Thread 1); it's asked for while the page's styles download.
- Thread 1's page speed gate (`tools/lighthouse.mjs`, guests) passes on this branch with Friends on, at Thread 1's
  own numbers: Me 1.58 s and Settings 1.41 s largest paint, no layout shift. Getting there: Friends' outbox and
  Settings' Home section no longer make the build split `outbox.js` and `flags.js` into files of their own; Me shows
  a guest one Level card at once instead of four placeholders; the account's look syncs once the page has settled;
  opened directly, Settings' Thread 3 sections load after Settings' own.
- CI: `.github/workflows/friends-checks.yml` runs the Thread 3 tests and that Lighthouse (with `--assert`) on a
  throwaway Postgres for pull requests that touch Thread 3.

## Click-off checklist (20)

Each one is something to try on a phone on the preview. The bracket says which test or picture already shows it.

- [ ] 1. Friends is in the nav, and the + menu has "Ask my friends". [e2e five kinds]
- [ ] 2. Ask an Approve me? to all friends; a friend answers Yes from their Friends page. [e2e five kinds]
- [ ] 3. Ask a Pick for me with a photo on one option; the photo arrives small and sharp. [375-friends-compose]
- [ ] 4. Ask for Advice, then mark one reply Most helpful; that friend's Advisor count goes up on their Me. [e2e Advisor]
- [ ] 5. Ask Guess my pick before answering today; friends guess, then you answer. [e2e five kinds]
- [ ] 6. Ask Rate my take; a friend picks Disagree and adds one line. [e2e five kinds]
- [ ] 7. A fourth ask in one day is refused politely ("0 asks left today"). [375-friends-asks]
- [ ] 8. Extend an ask to 3 days; after it runs out it leaves the waiting list. [e2e expiry]
- [ ] 9. Turn on a link for an ask, open it in a private window, answer with no account, see the verdict and one
  join card. [e2e guest link, 375-link-guest]
- [ ] 10. Share Verdict on me: names are off until you switch them on. [375-verdict-on-me]
- [ ] 11. Make a circle; a friend has to say yes before they're in it. [e2e circle]
- [ ] 12. Share your invite link; whoever joins with it is your friend both ways. [e2e circle]
- [ ] 13. Open a friend's card: agreement %, Twin or Opposite, shared streak, Nudge, Mute, Block. [375-friend-card]
- [ ] 14. Block someone with one tap; they vanish from your lists and you from theirs. [db-friends]
- [ ] 15. From your second day: Predict the split before the reveal; it's scored at midnight. [e2e Predict]
- [ ] 16. The XP chip and level ring move after you answer; Me shows badges, locked ones as silhouettes. [375-me]
- [ ] 17. Change the theme and the accent in Settings; the page changes with no reload, and a hard-to-read accent
  says why. [e2e theme]
- [ ] 18. Build an avatar; locked parts say which level opens them. [375-settings]
- [ ] 19. Answer a friend with no signal; it goes when the signal is back. [e2e offline]
- [ ] 20. Sign in on a second phone: your theme, accent and avatar are already there. [e2e theme]

## What waits on Heaton

- **The database changes on the live project.** The four migrations (`supabase/migrations/202612023001xx_*.sql`)
  are applied to the local test database only. Live `/admin` numbers start once they're applied to production,
  which waits for your OK.
- **Phone pushes.** Subscriptions, the daily plan (`push_due`: cap, quiet hours, grouping, the 3-ignored-days stop)
  and the switch in Settings are built. Sending needs VAPID keys: the public one as `VITE_VAPID_PUBLIC_KEY` and the
  private one as a server secret, which you add yourself (Claude never types keys), plus a small scheduled sender.
  Until then every note shows on Me under For you, and Settings says so.
- **pg_cron** for the scheduled jobs on the live project (free on Supabase). Without it the jobs run lazily when
  people open Verd.

## Files

New: `friends-data.js`, `friends.css`, `rewards.js`, `rewards.css`, `predict.js`, `me-rewards.js`,
`settings-look.js`, `look-sync.js`, `load-css.js`, `avatar.js`, `notify.js`, `metrics.js`, `share-card.js`,
`thread3.js`, `routes/friends.js`, `routes/f.js`, `routes/admin.js`, `manifest-white.webmanifest`,
`manifest-black.webmanifest`, `icons/*-white.png`, `icons/*-black.png`,
`supabase/migrations/20261202300100_reward_engine.sql`, `20261202300200_settings_and_notifications.sql`,
`20261202300300_friends_space.sql`, `20261202300400_measurement_and_jobs.sql`, `tests/db-friends.test.mjs`,
`tests/rewards.test.mjs`, `tests/e2e-thread3.mjs`, `tools/thread3-review.mjs`.

Changed (small, separate changes to shared files): `theme.js` (themes, accents, contrast check), `flags.js` (Friends
on; the off switch), `router.js` (a quiet catch on prefetches with no signal), `app.js` (invite names keep @, digits,
dots and underscores), `routes/index.js` (imports `thread3.js`), `sw.js` and `vercel.json` (`/f/` and `/admin`
served by the app, never indexed), `vite.config.js` (copies the icon manifests), `tools/make-icons.mjs`
(`--variants`), `setup.sql` (rebuilt from all migrations), `tests/db-v2.test.mjs`, `tests/e2e-thread1.mjs` (its
flags test turns both features off with `?flags=-debates,-friends`), `tests/serve.mjs`, `tests/core.test.mjs`.
