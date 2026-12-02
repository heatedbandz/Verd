# Thread 1: foundation and Today

Branch `thread-1-foundation-today`, from `main` at `241b378`. Plain JavaScript modules built by Vite, as before: no
framework was added, because the current stack meets every budget below with room to spare.

## Before this merges

1. **Run the five new migrations on the live database, in order** (byte for byte, from GitHub):
   `supabase/migrations/20261202000100_events.sql`, `…000200_queue.sql`, `…000300_seed_questions.sql`,
   `…000400_profile.sql`, `…000500_contact.sql`. Each is safe to run twice. The new page calls functions they add
   (`queue_list`, `submit_question`, `upvote_question`, `day_comments`, `record_rum`, `send_contact`, `set_profile`...).
   Without them those parts show their "couldn't load" states. `node tests/live-smoke.mjs` lists any that are missing.
2. Optional: the hourly pg_cron job `verd-close-day` (the queue's promotion also runs from `get_question` and
   `cast_vote`, so it works without it).
3. Merge. Nothing here changes DNS, costs money or deletes anyone's data.

## Page speed: before and after

Measured with `tools/perf.mjs` on the production build: Chromium as a mid-range Android phone (412×823 at 2.625×),
Slow 4G (150 ms round trip, 1.6 Mbps) and the CPU slowed 4×. Throttled traces: `docs/perf/before-trace.json.gz`
and `docs/perf/after-trace.json.gz` (open in Chrome DevTools > Performance).

| | Budget | Before | After |
|---|---|---|---|
| Largest paint, first visit | < 1.8 s, the question | 1,024 ms (an `h2` in the splash) | **296 ms (the question's `h1`)** |
| Largest paint, return visit | | 264 ms | **148 ms** |
| JavaScript on a first visit | < 150 KB gz | 53.5 KB | **26.8 KB** |
| HTML | | 24.8 KB gz | 18.1 KB gz |
| Long tasks in the first 5 s | none over 50 ms | 3 (309, 54, 227 ms); 5 on a return visit | **none** |
| Layout shift | ≤ 0.02 | 0.0027 | **0** |
| Tap to next frame on a vote | < 100 ms | 25 ms | **11 ms** |
| Worst frame during the reveal | 60 fps | 67 ms | **17 ms** |

Lighthouse 12.8.2, mobile, the middle of 3 runs a page (`docs/perf/lighthouse-after.json`):

| Page | Performance | Accessibility | Best practices | SEO | LCP (simulated) | TBT |
|---|---|---|---|---|---|---|
| `/` | 100 | 100 | 100 | 100 | 0.85 s | 1 ms |
| `/me` | 100 | 100 | 100 | 100 | 1.58 s | 0 ms |
| `/archive` | 100 | 100 | 100 | 100 | 1.58 s | 0 ms |
| `/settings` | 100 | 100 | 100 | 100 | 1.56 s | 0 ms |
| `/privacy` | 100 | 100 | 100 | 100 | 0.77 s | 0 ms |

Load test (`tests/load.mjs`, `docs/perf/load-thread-1.json`): 4,000 calls, 16 at a time, against a day with 20,000
answers and 300 queued questions. p95: `get_results` 52 ms, `cast_vote` 80 ms, `get_question` 20 ms, `queue_list`
68 ms, `upvote_question` 36 ms; all calls 66 ms (budget 200 ms). 485 calls a second, no errors.

**No real low-end phone was available** in this environment, so every number above is from Chromium with the
phone's CPU and network emulated. Real phones now report their own numbers (LCP, INP, CLS, FCP and the marks
`time_to_question_visible`, `time_to_first_vote`, `vote_to_verdict_ms`) through `record_rum`; a moderator sees the
p75 of each in Settings > Moderation once the migrations are live.

**Exceptions to Workstream 0, and why**

- *Edge caching of `get_question`*: not built. The question is written into the HTML by the build and repainted by
  the page's first script from the schedule (or the copy this phone kept), so no request comes before the question
  (296 ms). When the database has a different question for the day (one the queue promoted), it is swapped in place.
- *AVIF/WebP*: Verd shows no photos on Today; icons are inline SVG. Link-preview pictures stay PNG (`api/og.js`),
  the format link previews read everywhere.
- *LCP on Me, Past verdicts and Settings*: the 1.8 s budget is Today's (the question as the largest paint), and the
  gate holds Today and Privacy to it. Those three pages show once their own code has arrived and run (1.5–1.6 s
  here, up to 1.8 s on GitHub's slower machines), so the gate holds them to the brief's hard limit, 2.5 s.
- *Virtualized lists*: Past verdicts and the queue load 20 at a time by cursor and fetch the next page when the reader
  is 70% of a screen from the end, rather than recycling rows; neither list holds more than a few hundred rows.

## Workstreams

### WS 0: Performance
- First paint: `index.html` holds the day's question as a real `h1` and its answers as buttons (`vite.config.js`
  `firstPaint`), with `tokens.css` and `app.css` inlined. The first script works out today in Los Angeles by
  arithmetic (no `Intl` time-zone load, which was a 57 ms task) and repaints from the schedule or the kept copy.
- Code split by route: Me, Settings, Past verdicts, Ask the world, Debates and Friends are their own files, loaded when
  opened, prefetched when idle and on `touchstart` of their nav item. A page opened at its own address preloads its
  file from the first script (`routeChunks`) and Today stays hidden until it shows.
- Start split into short tasks (`scheduler.yield`); live counts (`live-lite.js`), error reports, analytics and the
  captcha load only when needed. Realtime count updates are batched to at most one every 1.5 s.
- Optimistic vote with rollback; the answer shows as yours in the next frame.
- Service worker (`sw.js`): the page and every route's code cached for offline use; Privacy and Terms network-first
  with the last copy as a fallback; nothing from the database is cached.
- IndexedDB outbox (`outbox.js`): votes and upvotes made with no signal wait, keyed by day or question, and are sent
  once when the connection is back. A vote waiting shows "Your answer is saved. It counts as soon as you're back online."
- Compositor-only motion (transform and opacity, 180–320 ms), View Transitions between routes, `touch-action`,
  overscroll containment, haptics (10 ms on a vote, 20 ms on success), system fonts.
- Database: indexes for each new query, rate limits (3 questions, 60 upvotes and 20 comments a day, 15 s between
  comments), page-speed reports kept 30 days.
- RUM (`app.js`, `record_rum`) and the gate `.github/workflows/lighthouse.yml` (`tools/lighthouse.mjs`): Lighthouse
  scores and budgets on every pull request and branch push, plus the first-visit JS budget. Each page is measured 3
  times and the middle run counts.
- Files: `index.html`, `vite.config.js`, `app.js`, `router.js`, `sw.js`, `outbox.js`, `api.js`, `util.js`, `core.js`,
  `tools/perf.mjs`, `tools/lighthouse.mjs`, `.github/workflows/lighthouse.yml`, `docs/perf/`.

### WS 1: The first 10 seconds
- The splash is gone. The question paints first, with no script, and stays put when the app starts.
- One `h1` per view; the HTML works for search engines and slow phones; a `<noscript>` line says what Verd needs.
- The database out of reach: the kept question and your answer stay, and a "Can't reach Verd · Retry" chip shows
  ("You're offline" with no signal). Screenshot `*-06-offline-error`.
- A dismissible explainer under the question for people who haven't answered: "A verd is the world's verdict. One
  question a day. Answer, then see everyone else's." It goes away after the first answer.
- Files: `index.html`, `today.js`, `app.js`, `app.css`.

### WS 2: Desktop
- At 900 px and wider: a centred 560 px column, the nav as a left rail, and a right rail with yesterday's verdict and
  the time to the next question. The gradient fills the whole window.
- Keyboard: 1–4 answer, arrows then Enter, J/K between cards, G then T/M (D/F when those flags are on), ? for the
  list. Visible focus rings everywhere.
- Files: `app.js`, `app.css`, `router.js` (`registerRail`).

### WS 3: The vote moment
- Two answer cards, 92 px tall, cool (`--color-answer-a`) and warm (`--color-answer-b`) tints, press scale 0.98, haptics.
- The answer locks at once; each card fills to its share (a two-segment bar), the numbers count up in 560 ms, and the
  line reads "You're with the 61%." or "You're in the 12%." with the total. Reduce Motion shows the end state at once.
- An empty slot between the cards and the verdict for Thread 3's Predict (`#predictSlot`, `registerBeforeReveal`).
- Under the verdict: Share and Ask a friend, and More (Comments, Save card, Copy link, Report).
- Sign-in only after the first verdict: "Save your streak so you keep it on every device." with "Not now".
- Files: `today.js`, `app.css`, `share.js`, `signin.js`, `comments.js`, `report.js`.

### WS 4: Honest low counts
- Under 25 votes: an early read with raw counts ("3 of 4 picked Yes"). 25 to 49: percentages marked "Early read".
  From 50: the verdict. Before 50 a thin bar shows "Verdict unlocks at 50 votes. Send it to a friend."
- The database now returns world counts from 3 votes (`min_world` 10 → 3); places keep their 30.
- Country, state and city appear in the scope sheet only with a place set and at least 3 answers there; otherwise the
  sheet explains how to add your place.
- Files: `today.js`, `core.js`, `supabase/migrations/20261202000200_queue.sql`.

### WS 5: No dead ends
- Today ends with a card. Not answered: "Today's question is waiting" and a button back to it. Answered: "You're in.
  Come back tomorrow.", the countdown, tomorrow's topic when known, Remind me (a calendar event: Verd sends no
  notifications), Ask a friend, and Past verdicts.
- `/q/<day>` share pages with their own picture (`api/share.js`, `api/og.js`), and Save card for stories. Old links
  (`/?d=`, `/?p=`) open the same day or post.
- 60 new daily questions, one a day from 2027-03-01 (`scripts/seed-questions.mjs`, safe to run twice).
- The device checks in iMessage, Instagram DM, WhatsApp and X can't be done from here: they need a phone.
- Files: `today.js`, `share.js`, `app.js`, `scripts/seed-questions.mjs`, `…000300_seed_questions.sql`, `index.html`.

### WS 6: Layout
- The nav: `--color-nav` (0.84) with `blur(16px) saturate(140%)` and a solid fallback; every page ends
  `--clear-nav` (nav + safe area + 16 px) above the bottom.
- Pages are hidden outright when you leave them (no ghosting); sheets have an opaque scrim.
- One line-icon set (`util.js`); tabs and chips 44 px tall, 8 px apart, fading edges, a sliding underline.
- Footer counts on one line, actions on their own row; one navy base with a per-question glow.
- WCAG AA in both themes (`tests/contrast.mjs` reads `tokens.css`); labels at least 12 px, controls 14 px.
- Files: `app.css`, `tokens.css`, `util.js`.

### WS 7: One name, About, tour
- "Verd" everywhere: title, `og:site_name`, manifest, link previews. "What's the Verd?" only as a tagline.
- About Verd in Settings > Help.
- A first-run tour after the first verdict, built from a list of cards (`tour.js`): Today and Me now; Threads 2 and 3
  add theirs behind their flags.
- Files: `tour.js`, `routes/settings.js`, `api/_tags.js`, `index.html`.

### WS 8: Me
- The streak ring first: "0 of 3. Answer 3 days to unlock your opinion type." Number tiles only once there's data
  (never zeros or dashes).
- Invite a friend, QR code and Add a friend by @name; the first-name question moved into the invite flow.
- As a guest: "Save your streak..." with what you'd lose, and Continue with Google.
- @name, bio (1–120 characters), a title, and who sees your picks (Settings > Privacy).
- The streak's existing safety net (freezes) is kept as it was; Thread 3 owns freezes.
- Files: `routes/me.js`, `routes/settings.js`, `signin.js`, `…000400_profile.sql`.

### WS 9: Trust
- Privacy and Terms pages (`/privacy`, `/terms`), linked from Settings, the sign-in sheet and the desktop rail.
- Delete account in two steps, listing exactly what goes.
- Reports with a reason (offensive, spam, personal information, already asked, something else): hidden for the
  reporter at once, for everyone at 3 reports; moderators see them most reported first, with each reason's count.
- Contact (Settings > Help) for questions and appeals, into a moderators' inbox.
- Files: `privacy.html`, `terms.html`, `legal.css`, `report.js`, `routes/settings.js`, `…000500_contact.sql`.

### WS 15: Accessibility
- Landmarks (nav, main, rail), one `h1` per view, skip to content, `scroll-padding` for the nav.
- Results announced (`aria-live`); each answer button is named with its answer and the question.
- Reduce Motion (system or Settings) turns motion off; colour is never the only signal (a check and "Your pick").
- Lighthouse accessibility 100 on every page.
- Today is no longer a snapping feed, so the timed "next" cue isn't needed: the next card always shows above the nav
  at 375 px.
- Files: `index.html`, `app.css`, `today.js`, `sheet.js`.

### Section 1.1: Navigation
- Bottom nav on phones, left rail from 900 px: Today · Debates · + · Friends · Me (Debates and Friends behind their
  flags). The + is per space: on Today it opens Ask the world (`registerCreate`).
- A "World ▾" scope chip on Today; search in Past verdicts. Unread numbers stop at 9+.
- Swipe between spaces, each keeping its scroll.
- Files: `router.js`, `routes/index.js`, `app.js`.

### Section 1.2: Today
- Top: streak chip and scope chip. Centre: the question and its answers. Below: yesterday's verdict, tomorrow's
  question being picked (the queue's top 3, with upvotes), Past verdicts and Ask the world, then the end card.
- After answering: the verdict, "You vs. the world", the Predict slot, the streak, Share and Ask a friend.
- Thread 3 adds cards with `registerTodaySection`.
- Files: `today.js`, `index.html`, `app.css`.

### Section 1.5: The question queue
- Anyone with a session (a guest's counts) asks the world. A rules check runs first: length, a question mark, no
  shouting, slurs, contact details or links, no duplicates, 3 a day. Then it's in the public queue.
- People who have answered 3 daily questions upvote. At midnight in Los Angeles the top question with at least 3
  upvotes cast before then becomes that day's question, credited "Asked by @name · #1 in the queue". It replaces a
  built-in question only; the built-in one moves to the first free day. Each day is decided once (`queue_days`).
- Your own questions show "In queue · #4 · 38 upvotes", with Take back.
- Files: `routes/queue.js`, `today.js`, `api.js`, `…000200_queue.sql`.

## Feature flags (`flags.js`)

| Flag | Default | Turned on by |
|---|---|---|
| `FEATURE_DEBATES` | off | `VITE_FEATURE_DEBATES=1` for a build; outside production also `?flags=debates` |
| `FEATURE_FRIENDS` | off | `VITE_FEATURE_FRIENDS=1` for a build; outside production also `?flags=friends` |

While a flag is off its nav item, + entries, rail, tour card and Me/Settings cards don't show, its route shows the
not-found screen, and its code is never downloaded (`tests/e2e-thread1.mjs` checks all of that).

## Design tokens (`tokens.css`)

Components use only these. Values are in `tokens.css` and `docs/CONTRACT-thread-1.md`.

- Colour: `--color-bg`, `--color-bg-2`, `--color-surface`, `--color-surface-2`, `--color-card`, `--color-card-edge`,
  `--color-ink`, `--color-ink-muted`, `--color-ink-faint`, `--color-line`, `--color-accent` (#2bd98a; #0a7f4f in the
  light theme), `--color-accent-ink`, `--color-accent-tint`, `--color-on-accent`, `--color-answer-a/b/c/d` with
  `-tint` and `-edge`, `--color-danger`, `--color-nav`, `--color-nav-solid`, `--color-scrim`, `--color-focus`,
  `--color-glow`, `--gradient-page`.
- Space: `--space-1` 4 px, `-2` 8, `-3` 12, `-4` 16, `-5` 20, `-6` 24, `-8` 32, `-10` 40, `-12` 48, `-16` 64 (all ×
  `--density`); `--gutter`.
- Radius: `--radius-sm` 8 px, `--radius-md` 12, `--radius-lg` 16, `--radius-card` 20, `--radius-pill`.
- Type: `--font-sans`, `--font-size-xs` 12 px, `-sm` 13, `-md` 14, `-base` 16, `-lg` 18, `-xl` 20, `-2xl` 24, `-3xl` 28,
  `-4xl`, `--font-size-display`, `-display-m`, `-display-s` (all × `--text-scale`); `--font-weight-medium`, `-bold`,
  `-heavy`; `--tracking-tight`, `--tracking-display`.
- Depth: `--shadow-1`, `--shadow-2`, `--shadow-3`, `--highlight`, `--blur-glass`.
- Motion: `--motion-fast` 180 ms, `--motion-duration` 240 ms, `--motion-slow` 320 ms, `--motion-count` 560 ms,
  `--ease-out`, `--ease-spring`, `--press-scale` 0.98 (all motion 0 with Reduce Motion).
- Layout and knobs: `--density`, `--text-scale`, `--tap` 44 px, `--nav-h` 64 px, `--nav-gap`, `--content-w` 560 px,
  `--rail-w` 280 px, `--safe-t`, `--safe-b`, `--clear-nav`.

## The `emitEvent` contract (`events.js`)

`emitEvent(userId, type, payload)` resolves to `{ ok, sent }` and never throws. Every call fires
`window` `"verd:event"` with `{ userId, type, payload, at }`. Events that earn something are written by the database
inside the function that does the action (`verd_private.emit_event(uid, type, payload)`), so nobody can fake them;
the page itself may only record `share` and `invite_created` (RPC `record_event`, 60 an hour, payload ≤ 2 KB).
Table `public.events (id, user_id, type, payload, created_at)`; payloads are JSON objects up to 4 KB.

| Type | Written by | Payload |
|---|---|---|
| `vote` | `cast_vote` | `{ kind: "daily", day: "YYYY-MM-DD", choice: 0-3 }` |
| `first_vote_of_day` | `cast_vote` (once per person per day) | `{ day, kind: "daily" }` |
| `share` | the page | `{ what: "verdict" \| "ask_friend" \| "link" \| "card", day }`, `{ what: "post", id }`, `{ what: "week" }`, plus `key` (a uuid, so a retry counts once) |
| `queue_submit` | `submit_question` | `{ item: <queue id>, key: "q<id>" }` |
| `queue_upvote` | `upvote_question` | `{ item: <queue id>, key: "u<id>" }` |
| `invite_created` | the page | `{ kind: "link" \| "qr" \| "ask_friend" \| "joined" }`, plus `key` |
| `argument_posted`, `argument_upvoted`, `mind_changed` | Thread 2's SQL | Thread 2 defines them |
| `friend_ask_created`, `friend_answer`, `helpful_marked` | Thread 3's SQL | Thread 3 defines them |

## Database (`supabase/migrations/`, `setup.sql` rebuilt from them)

- `20261202000100_events.sql`: `public.events`, `verd_private.emit_event`, `public.record_event`; `cast_vote` emits.
- `20261202000200_queue.sql`: `queue_items`, `queue_votes`, `queue_days`, `day_comments`, `flags` (reports), `rum`;
  `submit_question`, `queue_list`, `upvote_question`, `my_queue`, `withdraw_question`, `day_comments`,
  `add_day_comment`, `delete_day_comment`, `flag_item`, `flagged_items`, `moderate_item`, `record_rum`, `rum_summary`;
  `verd_private.open_day` (promotion); `get_question` and `cast_vote` decide the day; early reads from 3 votes.
- `20261202000300_seed_questions.sql`: 60 questions from 2027-03-01.
- `20261202000400_profile.sql`: `set_profile(bio, title)`, `my_profile` returns them, `verd_private.title_ok`.
- `20261202000500_contact.sql`: `contact_messages`, `send_contact`, `contact_inbox`, `close_contact`.

## Tests

| Run | What it covers | Result |
|---|---|---|
| `cd tests && node --test e2e-thread1.mjs` | a guest votes and sees the verdict (question in the HTML, no account); signing in after the verdict keeps the same vote on the same account; a vote with no signal waits in the outbox and is counted once; flags hide Debates and Friends (code never downloaded) and `?flags=` shows them; queue submit, upvote, day-close promotion and the page swapping in the promoted question; no database, no counts | 6 pass |
| `cd tests && node --test e2e-offline.mjs` | the real build: Today, Me, Past verdicts and Settings open offline; an offline vote counts once; a page opened at its own address never shows Today first and its code is preloaded | 2 pass |
| `node --test tests/outbox.test.mjs` | the outbox: keys, one per day, sending, what's dropped and kept | 6 pass |
| `node --test tests/db-queue.test.mjs` | submit rules, upvote rules, paging, promotion (idempotent, cutoff, minimum, editors' picks), contact inbox | 7 pass |
| `node --test tests/first-paint.test.mjs` | the question and answers in the HTML for every day of the schedule, inline styles, route preloads | 4 pass |
| `node --test tests/core.test.mjs` | day logic, counts, the Los Angeles clock against `Intl` hourly 2026–2032 | 21 pass |
| `node tests/load.mjs` | p95 of every call under 200 ms | 66 ms overall |
| `node tools/lighthouse.mjs --build` | Lighthouse scores and budgets | 100 × 4 on 5 pages |
| also | `db.test.mjs` (38), `db-v2.test.mjs` (29), `migrations.test.mjs` (3), `contrast.mjs` (8), `guardrails.mjs` (4), `unfurl.mjs` (7), `e2e-move.mjs` (5), `e2e-errors.mjs` (1) | all pass |

Retired, because the screens they drove are gone (what they promised is covered above): `e2e-v2`, `e2e-live`,
`e2e-friends`, `e2e-intro`, `e2e-share`, `e2e-device`, `look`, `motion`, `reveal`, `walkthrough`, `pwa`.

Screenshots: `docs/review-after/thread-1/` (49, by `node tools/screens.mjs`): Today cold, both end states, after the
vote, cached and offline; Me as a guest, empty and signed in; Settings; Past verdicts; the queue, its form and your
question's place; Privacy; at 375, 768 and 1440, and Today in the light system theme.

## The click-off checklist

| # | Check | Now |
|---|---|---|
| 1 | Anything delaying the content | None: no splash; the question is in the HTML (296 ms). |
| 2 | Sign-in, name or permission before the first vote | None: the name moved into the invite flow; sign-in comes after the verdict. |
| 3 | Popup, cookie wall or notification prompt in the first 10 s | None. The tour and save card come after the first verdict. |
| 4 | Empty or abandoned look | Early reads say they're early; tiles hide until there's data. |
| 5 | Dead ends | Today ends with a card; not-found and error screens lead back. |
| 6 | Hard-to-read text | AA contrast checked in both themes; pages hidden outright; 12 px minimum. |
| 7 | Overlaps, buttons under the nav | Pages end above the nav (`--clear-nav`); the action row fits 375 px. |
| 8 | Tap targets under 44 px | 44 px minimum (`--tap`). |
| 9 | Not knowing what Verd is in 5 s | The question is the first thing, with the explainer under it. |
| 10 | Inconsistent naming or tone | One name, Verd. |
| 11 | Desktop like a phone in a void | Column, left rail, right rail, full gradient. |
| 12 | No Privacy, Terms or contact | All three, from Settings, sign-in and the desktop rail. |
| 13 | Flame bait or slang questions | 60 new questions in plain words; the queue's rules check. |
| 14 | No feedback on a tap | Press state, haptics, the next frame in 11 ms. |
| 15 | A broken offline or error state | "Can't reach Verd · Retry" with the kept question; offline answers wait and count once. |
| 16 | Jank | No long tasks, CLS 0, worst frame 17 ms in the reveal. |
| 17 | A feed that never ends | Today is finite and ends with a card. |
| 18 | Nagging notifications | Verd sends none (guardrail test). |
| 19 | Anything from Friends in public | Friends' posts never leave Friends; share links, search and the archive skip them. |
| 20 | A leaderboard gamed in an afternoon | No leaderboard here; upvotes need 3 answered days and are capped at 60 a day. |

## Changes you'll notice

- The posts feed is gone from the home page. People's world questions are in Past verdicts > People's questions;
  friends' posts stay hidden while `FEATURE_FRIENDS` is off (they come back in Thread 3's Friends page).
- "USA is the best Country" is a person's post, so it's kept as written, in Past verdicts; a neutral daily question,
  "Is your country the best place to grow up?", is on 2027-03-01.
- Badges left Me (Thread 3 brings rewards back).
- The light theme's mint is darker (#0a7f4f) so white labels pass AA; the dark theme keeps #2bd98a. Verd stays navy
  when the phone is set to light; the light theme is opt-in for Thread 3.
- The old browser tests were retired (above). `app.html` and `build.sh` (the claude.ai preview copy) were not updated.
