# Verd plan

There are 10 changes, ranked by impact on the first 30 seconds and on day-2 return. The real backend is ranked first because every other number in the app depends on it.

Before change 1 there is one preparation commit with no behaviour change. It splits the single 81 KB file into `index.html` (markup and CSS) and `app.js` (code), so every later change has a readable diff. Changes are built in this order, one commit each. Before and after numbers are added under each change as it lands.

Sizes: **S** is under 2 hours, **M** is half a day, **L** is a day or more.

---

## 1. Real backend: Supabase with airtight RLS · L

- **Problem:** votes live only in `localStorage`, so the reveal is fiction (audit findings 1–3). The old `setup.sql` would allow unlimited votes and leak individual answers.
- **Change:** a new `setup.sql` for Supabase.
  - **Sign-in:** anonymous auth, so there's no signup wall.
  - **Votes:** a `votes` table with `primary key (day, user_id)`, so the database itself allows one vote per person per question. `user_id` always comes from `auth.uid()`, never from the browser.
  - **Locked tables:** RLS is on for every table with no client policies, and `anon` and `authenticated` have every table privilege revoked. All reads and writes go through `security definer` functions.
  - **Reads:** `get_results` returns totals only. City, state and country splits need **n ≥ 30**, the world needs **n ≥ 10**, and both thresholds live in the `app_config` table so they can be changed. Today's counts come back only if the caller has already voted, so peeking is blocked in the database, not just the UI.
  - **Location:** only country, state and city are stored.
  - **Migration:** `import_votes` copies existing local votes once.
  - **Sync:** the client is a ~3 KB `fetch` wrapper, not the 40 KB SDK. It has an outbox, so a vote made offline syncs later.
- **Implementation:** write `setup.sql`, a `supabase` backend in `app.js` (anonymous sign-in, token refresh, `rpc()`, outbox), and `tests/db.test.mjs`. The test loads `setup.sql` into a real local Postgres 16 behind a stub of Supabase's `auth` schema and roles, then attacks it as a client the way PostgREST would. `tests/live-rls.mjs` repeats the attack over HTTPS against the real project once keys exist.
- **Verify:** as `anon` and `authenticated`, the tests check that:
  - `select * from votes` is denied;
  - direct insert, update and delete are denied;
  - a second vote doesn't change the count;
  - another user's vote is never visible;
  - splits under the threshold come back as `null`;
  - today's counts stay hidden until you vote;
  - a friend match needs 3 shared answers.

## 2. Honest numbers and cold start · M

- **Problem:** "100% · You're the first voice on Earth today" from one device vote (audit finding 1). Splits are shown at any n.
- **Change:**
  - **No connection:** with no database, the app says so plainly: your answer is saved on this phone and live results start soon.
  - **Small samples:** below a threshold the reveal shows the count and when the verdict unlocks ("You're voter #7. The verdict unlocks at 10 votes."). It never shows a percentage.
  - **Local splits:** these roll up from city to state, then country, then world, until one meets its threshold. A level that doesn't is described honestly ("Your city doesn't have enough votes yet, you're early").
  - **Early voters:** they see "Be one of the first 50 to vote".
  - **Questions:** curated seed questions only. No seeded votes or invented counts.
- **Implementation:** one `results` model (world, country, state and city counts, with thresholds) shared by all three backends, plus `pickTeaser()`, which only phrases numbers that pass the threshold.
- **Verify:** a Playwright test in device-only mode checks that no `%` appears in the reveal. A unit check feeds `pickTeaser()` counts below and above each threshold.

## 3. Feel system: tokens, contrast, iPhone fit · M

- **Problem:** one-off values everywhere, contrast failures, safe-area and tap-target gaps, haptics on every tap, non-composited animations (audit findings 8, 14–18).
- **Change:**
  - **Tokens:** CSS custom properties for colour, 4 pt spacing, radius, shadow, blur, type scale and motion, used everywhere.
  - **Type:** the system font stack (SF Pro on iPhone) with tabular numerals.
  - **Colour:** a palette darkened until white text passes AA 4.5:1, including the gradient highlight.
  - **Safe areas:** applied on all four edges.
  - **Touch:** 44 pt minimum tap targets, `touch-action: manipulation`, and no text selection or callouts on controls.
  - **Motion:** one shared spring (`--spring`, a CSS `linear()` curve generated from a damped spring) with a 0.96 squish on press.
  - **Haptics:** one helper for vote, reveal, streak and badge only, with no global click haptics.
- **Implementation:** rewrite the `<style>` block on top of tokens. `tests/contrast.mjs` computes WCAG ratios for every colour pair.
- **Verify:** the contrast script passes. Lighthouse Accessibility is ≥ 95 with no contrast failures. A grep finds no `transition`/`animation` on anything except `transform` and `opacity`.

## 4. The reveal: the best 3 seconds · L

- **Problem:** instant, flat, no guess, text-only share (audit finding 5).
- **Change:**
  - **Vote:** squish and tick in under 16 ms.
  - **Guess:** one tap, "How much of Earth is with you? Most · About half · Few".
  - **Reveal:** bars spring in on `transform`, and the percentages count up and land exactly on the real number.
  - **Payoff:** the guess against reality ("You said Few. 64% are with you."), then one true teaser line.
  - **Share:** one tap makes a 1080 × 1350 image card with "What's the Verd?" branding through the Web Share API. The card never says which side won, so friends still have to vote to find out.
  - **Transitions:** View Transitions where supported.
- **Implementation:** render only the daily slide on a vote, not the whole feed. A `reveal()` sequence on one timeline. `shareCard()` draws on canvas, then uses `navigator.share({files})`, falling back to download plus copied text.
- **Verify:** INP < 100 ms at 4× CPU, zero frames over 20 ms during the reveal, and the count-up's final text equals the server number. Screenshot every state.

## 5. A calm first 30 seconds, with designed states · M

- **Problem:** dead scope tabs, an end of feed with no hook, no loading or error states, a dead-end search (audit findings 6, 11, 19, 20).
- **Change:**
  - **Scope tabs:** they appear only when there are posts to filter.
  - **End of feed:** "You're caught up. Tomorrow's question drops in 6h 12m", with a sneak peek of tomorrow's topic.
  - **Loading:** skeletons for the first paint, results and friends.
  - **Errors:** an offline pill and a retry state.
  - **Search:** on the public site it finds aired daily questions instead of dead "Be the first" tiles.
- **Verify:** screenshots of every screen's empty, loading and error states at 390 px in light and dark.

## 6. Instant first paint · S

- **Problem:** the web font blocks render, and LCP waits for all the JS (audit findings 7, 21).
- **Change:**
  - **Fonts:** no third-party fonts.
  - **Inline paint:** a 3 KB inline script paints today's question into the skeleton from the HTML itself, so LCP comes with the HTML.
  - **Caching:** `app.js` is a separate module, cached by the service worker.
- **Verify:** Lighthouse FCP < 1.0 s and LCP < 1.5 s (iPhone-class), and report the harsh default profile too.

## 7. Installable PWA that works offline · M

- **Problem:** not installable and blank offline (audit finding 10).
- **Change:**
  - **Install:** `manifest.webmanifest` (standalone), icons at 180, 192 and 512 plus a maskable one, and Apple splash screens for current iPhones in light and dark.
  - **Launch colour:** `theme-color` for both schemes and dark-first `color-scheme`, so there's no white flash.
  - **Offline:** `sw.js` precaches the shell and serves stale-while-revalidate. Votes queue in the outbox.
- **Verify:** Chrome's `Page.getInstallabilityErrors` returns none. Playwright loads the site, goes offline, reloads, and the question still renders. A vote made offline syncs when the network returns.

## 8. Return loop within the guardrails · S

- **Change:**
  - **Badges:** only earned ones show, with a friendly empty state.
  - **Streaks:** freezes are easy, with 1 to start and 1 every 5 answered days (max 3). A lost streak gets "Fresh start. Your best is 9 days." and never guilt.
  - **Tomorrow:** a sneak peek and an honest "verdict unlocks tonight" hook when today is under the threshold.
  - **Recap:** the weekly recap stays.
  - **Never:** no notifications of any kind.
- **Verify:** streak unit checks (missed days, freezes, best). Grep shows no Notification or Push API anywhere.

## 9. The first 1,000 users: friends and rivalries · M

- **Change:**
  - **Invites:** a one-tap invite link `?f=CODE&n=Name` adds you as their friend instantly, with an optional first name that's stored only on the phone.
  - **Friend match:** "You and Jay agree 78%" is computed in the database, needs 3+ shared answers, and never sends a raw vote.
  - **Rivalries:** country and city rivalries appear only above n = 30. Below that: "No city has 30 votes yet. Share to put yours on the board."
  - **Share card:** it carries the invite code.
- **Verify:** DB tests for friend match thresholds. A Playwright test opens an invite link and sees the friend added.

## 10. Teen safety and moderation gate · L (most of it next sessions)

- **Already true:** posting is off on the public site.
- **This session:**
  - Suggestions go through `suggest_question`: signed-in users only, 3 a day, a server-side blocklist, and a `pending` status in a moderation queue.
  - A client test proves the post button is hidden when the database is connected.
- **Before posting can open (needs accounts):**
  - a 13+ age gate (under-13s get no posting and no city-level location);
  - reports stored server-side;
  - a server-side blocklist;
  - per-user rate limits;
  - every first post held for review;
  - friends-only by default for minors;
  - no DMs and no public profiles.
- **Verify:** DB tests for the suggestion rate limit and blocklist. A Playwright check finds no post button on the public build.

---

## Results

How these were measured: Lighthouse 13.6, median of 3 runs, in two profiles. "Default" is Lighthouse's harsh mobile profile (slow 4G, 4× CPU slowdown). "iPhone" is an iPhone-class profile (60 ms round trip, 9 Mbps, no CPU slowdown, 390 × 844 at 3×). INP and frame numbers come from a Playwright run at 390 px with a 4× CPU slowdown that votes, reveals and switches tabs. Sizes are gzip -9.

| After | Perf default / iPhone | FCP default / iPhone | A11y | INP (4× CPU) | Worst reveal frame | JS + HTML/CSS gz | Offline | Install |
|---|---|---|---|---|---|---|---|---|
| Baseline | 99 / 100 | 1.57 s / 0.64 s | 96 | 80–120 ms | 33 ms | 18.8 + 5.0 KB (+30 KB font) | blank | no |
| 1. Real backend | 100 / 100 | 1.40 s / 0.59 s | 96 | 56–72 ms | 17–33 ms | 21.0 + 7.2 KB (+30 KB font) | blank | no |
| 2. Honest numbers | 100 / 100 | 1.40 s / 0.59 s | 96 | 56 ms | 33–50 ms | 23.3 + 7.2 KB (+30 KB font) | blank | no |
| 3. Feel system | 100 / 100 | **0.62 s / 0.24 s** (LCP 1.12 / 0.43) | **100** | 64 ms | 33 ms | 23.6 + 8.1 KB, no font | blank | no |
| 4. The reveal | 100 / 100 | 0.61 s / 0.25 s (LCP 1.09 / 0.43) | 100 | **40–56 ms** (live reveal: 16 ms vote, 32–40 ms guess) | **0–1 frames over 20 ms**, only the tap's own frame | 27.1 + 8.4 KB | blank | no |
| 5. Calm first 30 seconds | 100 / 100 | 0.61 s / 0.25 s (LCP 1.10 / 0.43) | 100, and 0 axe issues on all 6 screens | 32 ms | 1–2 frames over 20 ms, only the tap's own frame | 30.8 + 9.0 KB | blank | no |
| 6. Instant first paint | 100 / 100 | 0.63 s / 0.25 s (**LCP 0.63 / 0.25**, the same as first paint) | 100 | 32–40 ms | 0–1 frames over 20 ms | 30.1 + 11.2 KB | blank | no |
| 7. Installable, works offline | 100 / 100 | 0.62 s / 0.25 s (LCP 0.62 / 0.25) | 100, and 0 axe issues on all 6 screens | 32 ms | 1–2 frames over 20 ms, only the tap's own frame | 30.6 + 11.6 KB (+1.2 KB `sw.js`, after load) | **works** | **yes** |
| 8. Return loop | 100 / 100 | 0.62 s / 0.25 s (LCP 0.62 / 0.25) | 100 | 32–40 ms | 0–1 frames over 20 ms | 31.4 + 11.7 KB | works | yes |
| 9. Friends and rivalries | 100 / 100 | 0.67 s / 0.25 s (LCP 0.67 / 0.25) | 100, and 0 axe issues on the board and Me | 40–48 ms | 0–2 frames over 20 ms | 33.5 + 11.9 KB | works | yes |
| 10. Teen safety and the posting gate | 100 / 100 | 0.63 s / 0.25 s (LCP 0.63 / 0.25) | 100, and 0 axe issues on all 3 states of the age question, in both themes | 40–48 ms | 1–2 frames over 20 ms | 34.5 + 12.0 KB | works | yes |
| **Final, with the launch fixes** | **100 / 100** | **0.62 s / 0.25 s** (LCP 0.62 / 0.25) | **100**, and 0 axe issues and no tap target under 44 pt on all 6 screens, in both themes | **32–40 ms** | **0 frames over 20 ms** (worst 17 ms) | 35.2 + 12.1 KB (+1.2 KB `sw.js`), against a 120 KB budget | **works** | **yes** |

### 1. Real backend

- **Database attack tests** (`tests/db.test.mjs`, real Postgres 16 with `setup.sql` loaded twice): **14 of 14 pass.** As `anon` and as a signed-in user, every table read and write is denied; RLS returns 0 rows even if a grant slips in; private helpers can't be called; a second vote is rejected by the primary key; today's counts stay hidden until you vote; splits under the minimum come back empty and roll up; results contain no user ids; friend match, import, rivalry board and suggestion rules hold.
- **App tests** (`tests/e2e-live.mjs`, the real `index.html` + `app.js` in Chromium against a stand-in for Supabase's HTTP API): **5 of 5 pass.** Looking creates no account; the first vote signs in anonymously and stores exactly one row; the app's own token is refused on every raw table; an offline vote waits in the outbox and syncs when the signal returns; old answers on the phone are copied once; percentages appear only after 10 votes; the friend code comes from the server.
- **The public-key attack** (`tests/live-rls.mjs`, the test you asked for): it signs in with only the public anon key and tries to read, insert, change and delete raw votes, read every other table, call private helpers, call personal functions without a session, and peek at today's results. Against the stand-in API it makes **35 of 35 checks pass**. It is ready to run against the real project the moment keys exist.
- **Updated at the end of the session, for Supabase's new keys.** New projects get a publishable key (`sb_publishable_…`) instead of the anon key, and Supabase is retiring the old keys by the end of 2026.
  - A publishable key isn't a token. So the app now sends it only as `apikey`, and sends `Authorization` only with a signed-in session. Old anon keys work the same way.
  - The stand-in API now refuses a publishable key sent as a token, like the real one, so the live tests catch it. The old client fails them.
  - `tests/live-rls.mjs` takes `SUPABASE_KEY`. Its signed-out checks now run as the real anon role, and all 39 pass.
- **Lighthouse and size:** unchanged in practice. `app.js` grew 2.2 KB gz for the database client, outbox and import. The default profile's FCP improved because the code now loads as a deferred module.

### 2. Honest numbers and cold start

- **The rules now live in `core.js`**, a small module with no screen code, so they can be tested on their own. Today's question is always in one of seven states: open, loading, device (no database), offline (saved, not sent), counting, locked (under the minimum) and revealed. Each state has its own true copy.
- **No database (the public site today):** "Your answer is saved. Live results aren't switched on yet, so there's no verdict to show." No percentage, count or verdict appears anywhere on the page. Your answer also locks in: before, the buttons stayed tappable when there were no numbers, so you could change your answer.
- **Under the minimum:** "You're one of the first 7 voters. 3 more votes until the verdict unlocks." Before you answer: "7 people so far. Be one of the first 50 to vote."
- **Local splits roll up** from city to state to country. "Plot twist" needs both sides over their minimum. When nothing local is big enough yet: "Austin doesn't have enough votes yet. You're early."
- **Small fixes found on the way:** percentages always add up to exactly 100; "with the majority" in Your week only counts days whose real count is known (it used to count unknown days as misses); the share text says "I'm with 64% of the 212 people who answered" instead of "of Earth"; posts made with no database say "Only you can see your posts until Verd goes live."
- **Tests:** `tests/core.test.mjs`, **11 of 11 pass**, including a check that feeds 3,000 random results and confirms every percentage in a teaser comes from a level over its minimum. `tests/e2e-device.mjs`, **2 of 2 pass**: with no database, no `%` appears anywhere after voting, and the answer can't be changed. The live app tests (now 5 of 5 with checks for the locked and offline copy) still pass.
- **Numbers:** unchanged within noise. `core.js` adds 2.0 KB gz and is preloaded, so it doesn't add a round trip.

### 3. Feel system: tokens, contrast, iPhone fit

- **Tokens first.** The stylesheet was rewritten on one set of custom properties: colour (light and dark), a 4 pt spacing scale, radius, shadow, blur, a 9-step type scale and motion. Every remaining raw number is a component size (an icon, a tile) or a hairline.
- **Type:** the system font stack, so iPhones get SF Pro, with tabular numerals on every number. The 30 KB Google font and its render-blocking request are gone.
- **Contrast:** the slide palette is deeper (crimson, green, rust, teal and pink all failed with white text before) and the white sheen went from 20% to 10%. Text on slides no longer uses opacity for hierarchy. `tests/contrast.mjs` reads the real palette and tokens and checks 5 groups: white text on both ends of every gradient under the sheen, labels and percentages on the glass and result bars, page text in light and dark, the floating bar over a white photo, and the bar on pages. **5 of 5 pass.** Lighthouse Accessibility went from 96 to **100** in both profiles, with no contrast failures (the top bar used to fail).
- **iPhone fit:** safe areas are applied per element (top bar, slides, pages, compose, sheet, toast and the capsule), so colour runs edge to edge while text clears the notch and home indicator. Every tap target is at least 44 × 44 pt (checked with a script on every screen). No 300 ms delay, no text selection or callouts on controls, no rubber-band on the page, and `:active` works on Safari.
- **Motion:** one shared spring (stiffness 380, damping 26, 6% overshoot, settles in about 500 ms) written as a CSS `linear()` curve. Buttons squish to 0.96 on press and spring back on release. Result bars now animate `transform` instead of `height`/`width`, and nothing animates colour, shadow or size any more.
- **Haptics:** one helper with four named moments: vote, reveal, streak milestone and new badge. The haptic on every button tap is gone.
- **Numbers:** FCP fell from 1.40 s to **0.62 s** on the harsh profile and from 0.59 s to **0.24 s** on the iPhone profile, almost all from dropping the font. Page weight fell from 60 KB to 32 KB.

### 4. The reveal

- **The moment, in order:** you tap an answer and it squishes, rings white and ticks in the same frame (16 ms at 4× CPU), before anything is saved. Then one quick guess: "How many people picked Cats? Most · About half · Few". Then the reveal on one timeline: bars grow on `transform` and the percentages count up with an ease-out for 0.8 s and land exactly on the database's numbers; the headline arrives at 420 ms ("You called it. 69% are with you." or "You guessed only a few. It's 69%."), then one true teaser at 700 ms.
- **When there's nothing to check the guess against** (no database), there's no guess step. Under the minimum the guess is kept: "You're one of the first 7 voters. 3 more votes until the verdict unlocks. Your guess is saved." The first time you see an unlocked verdict, even on a later visit, it plays the full reveal.
- **Share:** one tap opens the share sheet with a 1080 × 1350 image card: "What's the Verd?", the question, "I'm with 69% of 13 people. Which side are you on?", the answers without numbers, the link and your friend code. It never says which side won, so friends still have to answer. The card is drawn ahead of time while you read, so the share sheet opens straight away on iPhone. Where there's no share sheet (most computers) the card is saved and the text copied.
- **Speed:** a vote or a new count redraws only today's slide, and keeps the slide itself so its full-screen gradient isn't repainted. Nothing redraws when nothing visible changed, so a button is never swapped out under your finger (this was a real race: a count arriving mid-guess replaced the guess buttons). Slides use CSS containment.
- **View Transitions** cross-fade the tabs and each step of the reveal on Safari 18+ and Chrome. Older browsers get the existing slide-up animation. Reduced motion turns both off and shows final numbers straight away.
- **Tests:** `tests/reveal.mjs` runs the whole moment against the real `setup.sql` in light and dark: answer, guess, reveal, share. It checks the count-up's final text equals the database's split, the guess line, the answer count, that the card is a 1080 × 1350 PNG with the branding, and that no text drawn on the card names the winning side. **3 of 3 pass.** It also measures taps (16 ms answer, 32–40 ms guess) and frames: over 1.8 s of reveal at 4× CPU, 0 or 1 frames run over 20 ms, and the only one is the tap's own response frame (33–50 ms at 4×, about a quarter of that on a phone at full speed).

### 5. A calm first 30 seconds, with designed states

- **No dead controls.** The five tabs over the feed only filter people's posts, so they now appear only when there are posts to filter. On the public site the first screen is just today's question. The post button also starts hidden and only appears where posting exists, so it can never flash on the public site. *Removed:* the feed used to reopen on the last tab you picked. It now always opens on today's question, because a remembered "City" tab hid today's question behind "Where are you?" (audit finding 6).
- **A real end.** The feed ends with "You're caught up. Tomorrow's question drops in 6h 12m." and a sneak peek, "Tomorrow's topic: Food", which comes from a topic now tagged on every daily question. If you haven't answered, one button takes you back to today; once you have, there's nothing to do but come back. The countdowns tick every 30 seconds, and an app left open over the day change reloads for the new question (before, it showed yesterday's question with a negative countdown).
- **Loading.** The page arrives with a skeleton of the first slide, so there's never a blank screen while the code loads. While the count loads, the line under the question is a placeholder bar instead of a line that changes a moment later. After you answer, your pick stays ringed and the answers breathe while the count comes in. Friend matches on Me show placeholder rows.
- **Errors.** A small pill in the top bar says "Offline" or "Can't connect · Retry". When the count can't be loaded the slide says so ("Your answer is in. Couldn't load the count right now.") with a Try again button. Before, it said "Counting the votes…" forever. A count saved earlier still shows while the network is down. A footer line that changes now updates in place, so a button is never replaced under your finger while the count arrives.
- **Search works on the public site.** It finds daily questions that are already out. Tap today's to answer it, or an older one for its final verdict from the database: "Most people said Fly. 64% / 36%, 14 answers", or "Not enough answers for a verdict. 7 people answered. A verdict needs 10." Topic tiles count real questions and debates ("2 questions") or say when the next one drops ("Next one tomorrow"). They're no longer ranked as "Trending" unless there's real activity. A search that matches a question that hasn't dropped yet says "Something on “pizza” is coming up. The next one drops in 5 days." without showing it. With no match, the button on the public site is "Suggest it as a daily question", which fills in the suggestion form, instead of "Start a debate", which led to "Posting opens soon". Also fixed: today's answer count never showed in search, because a variable named `res` hid the real results.
- **Me.** "Answer today's question to start your streak." on day one. Copy no longer copies "······" before your code exists: it says the code shows up after your first answer. Opening Me no longer creates an account just to look up friend matches.
- **Tests:** 2 new device-mode tests (no tabs, the end state and its button, search finds today's question, a past question shows no verdict and no `%`) and 2 new live tests (a cached count shows offline, the error state, Try again recovers; a past question shows the database's own numbers). `tests/e2e-device.mjs` **4 of 4**, `tests/e2e-live.mjs` **7 of 7**, `tests/core.test.mjs` **14 of 14** (new: the error state and the countdown wording), and `reveal.mjs`, `db.test.mjs` and `contrast.mjs` all still pass. axe-core finds **0 WCAG A/AA issues** on the first screen, the end of the feed, search, an empty search, a past question and Me, in light and dark, and every tap target there is at least 44 × 44.
- **Numbers:** unchanged within noise. CLS is 0.003 in this no-database copy, because the post button appears once the code runs; with the database switched on it stays hidden and CLS is 0. `app.js` grew 3.2 KB gz.

### 6. Instant first paint

- **The question is the first paint.** The 40 questions, their topics and the 8 colours moved from `app.js` into one small JSON block in `index.html` (`#verd-data`). A 2 KB inline script reads it and paints today's slide, in today's colour, as the HTML arrives. `app.js` reads the same block, so the questions still live in one place.
- **No redraw.** When `app.js` arrives it fills in the slide around the question instead of rebuilding it, so the words you're reading never leave the screen. This matters for the numbers too: Chrome only keeps a paint as the largest one if its element stays on the page. Before this, the app redrew the question about 10 ms after the first paint, so the measured LCP waited for the code.
- **An early tap counts.** If you tap an answer before the code has arrived (slow 4G), the button rings at once and the app counts that answer as soon as it loads. That one gets no haptic, because a late tick would feel wrong.
- **Returning voters** see their ringed answer and "Your answer is in. Counting the votes…" straight from the HTML, which is what the app shows first anyway, so nothing jumps.
- **Numbers:** LCP now equals first paint: **0.63 s** on the harsh profile and **0.25 s** on the iPhone profile, down from 1.09 s and 0.43 s. Lighthouse normally simulates throttling; with real ("applied") throttling instead, first paint and largest paint are both 0.69 s and the code finishes loading at 1.44 s, so the question is on screen about 0.75 s before the app is ready. If the inline script ever fails, the skeleton from change 5 shows and the app draws as before.
- **Tests:** every suite passes unchanged (`core` 14, `contrast` 5, now reading the palette from `index.html`, device 4, live 7, reveal 3). Also checked by script: posting, tabs and voting with no database; the claude.ai preview build; and an answer tapped while `app.js` was held back is saved once it arrives.
- `app.js` stays a separate file, so the service worker in change 7 can cache it.

### 7. Installable, and works offline

- **Installs like an app.** `manifest.webmanifest` says standalone and portrait, and starts at `./`, so it works under GitHub Pages' `/Verd/` path. Icons: 192 and 512, a maskable one for Android, and a 180 px Apple touch icon with no see-through pixels (iOS would show black behind them). `tools/make-icons.mjs` draws them all from the favicon's V-and-dot mark, so the logo has one source.
- **iPhone launch screens** for all 11 current iPhone screen sizes, from the SE to the 17 Pro Max and the Air: the mark, small and centred on the feed's black.
  - One dark set serves both themes, not a light and a dark set as planned. The first screen you see, the feed, is dark in both themes, so a white launch screen in light mode would flash white right before a black feed.
  - iOS only shows launch screens when the page has the `apple-mobile-web-app-capable` tag, even with a manifest, so it's there. The standard `mobile-web-app-capable` tag sits next to it, because Chrome warns without it.
- **No white flash:** the launch screen, the manifest's background, the page background and the theme colour are all the feed's #0b0b0b. Then the question paints straight from the HTML (change 6).
- **The status bar follows the screen.** Installed on an iPhone, the status bar takes the page's theme colour.
  - It's black over the feed, a past question and a new post.
  - Over Me and Search it's the page's own background: white or black with the phone's theme. It switches live if the phone's theme changes.
- **Works offline.** `sw.js` keeps the page, the code, the manifest and the icons in one cache.
  - Every launch is served from that cache at once, online or not.
  - Then it checks the page and code in the background. If any of them changed, it downloads the whole set and swaps it in together. So a new page never runs with old code, and nothing needs a version number bumped by hand.
  - A new release shows from the second launch after it's deployed, or at the reload when a new question drops.
- **Leaves the rest alone.** It only answers for the app's own address.
  - Requests to the database are never touched. Answers made offline wait in the outbox from change 1 and are sent when the signal is back.
  - The site's other pages, like this plan and the audit, load normally.
  - The claude.ai preview has no manifest, so it never registers the worker.
- **Tests:** `tests/pwa.mjs` adds 6, and needs only Playwright:
  - Chrome reports no installability errors, and the manifest parses clean.
  - Every icon and launch screen the page names exists at its exact pixel size.
  - After one visit, with the network off: the app opens, the question shows, an answer is saved, and it survives another offline launch.
  - Offline, `PLAN.md` fails like any web page instead of turning into the app.
  - A changed `app.js` is fetched in the background on one launch and runs on the next.
  - The status bar colour over the feed and Me, in both themes, and when the phone switches theme.
  - `tests/e2e-live.mjs` gained one (8 now): installed, opened with no signal, in live mode, the answer waits and reaches the database when the signal returns. All 54 tests pass.
- **Numbers:** Lighthouse is 100 / 100 / 100 on both profiles, and first and largest paint are unchanged at 0.62 s and 0.25 s. The worker registers after the page has loaded, so it costs the first visit nothing. Code is 30.6 KB and the page 11.6 KB gzipped, plus 1.2 KB for `sw.js`.
- **To check on your phone:** that the status bar turns white on Me in light mode. Apple has used the theme colour for the status bar since iOS 15, but I can't run iOS here.

### 8. Return loop within the guardrails

- **Streak freezes are easy to get.** Everyone starts with one, and every 5 days you answer earns another, in a row or not, up to 3. Before, they came only every 7 days in a row, up to 2. A freeze covers a missed day by itself, so there's nothing to remember.
- **A lost streak is a fresh start.**
  - It says "Fresh start. Your best is 9 days." Your best is kept, and so are your freezes.
  - No streak line says lost, broke or don't. A unit test checks every one of them for guilt words.
- **The line under your streak says what helps next,** like "Answer today to make it 4 days. If you can't, a freeze covers it." or "Answer 2 more days to earn a streak freeze."
- **The streak rules moved to `core.js`,** so they're unit-tested: missed days, freezes used and earned, the cap, answering twice in a day, and your best. Streaks saved under the old rules get the starting freeze too.
- **Badges: only the ones you have.** No greyed-out list to collect, and none for posting or comments, which are off on the public site. Before your first answer, it says "Answer today's question to earn your first badge."
- **The payoff for coming back.** If you answered yesterday, yesterday's final verdict now says how your answer did: "You said Be invisible. 36% are on your side." A past question in search uses the same line.
- **Why there's no "verdict unlocks tonight" line:** early on, with few people, a day might never reach the minimum, so "tonight" could be untrue. Instead:
  - The locked slide says exactly how many more votes the verdict needs, and keeps your guess.
  - The reveal plays the first time you see that day's verdict.
  - The next day, yesterday's slide tells you how your answer did.
- **Kept as they were:** the end of the feed shows when tomorrow's question drops and its topic (change 5), and the weekly recap is unchanged.
- **No notifications, ever.** `tests/guardrails.mjs` reads every shipped file and fails if it finds a notification, push or app-icon badge API.
- **Tests:** 4 new, and all 59 pass.
  - `core`: 16 (+2, the streak rules and their wording).
  - `device`: 5 (+1, Me with no locked badges and a streak line that helps).
  - `live`: 9 (+1, yesterday's slide says how your answer did).
  - `guardrails`: 1 (new).
- **Numbers:** unchanged. Lighthouse 100 / 100 / 100, and the largest paint is 0.62 s / 0.25 s.

### 9. The first 1,000 users: friends and rivalries

- **Invite links.** Me → Friends has an Invite button. It opens the share sheet with your link: the site plus `#f=YOURCODE&n=Name`.
  - Nothing after the `#` ever reaches a server, GitHub's included. The first name is optional, letters only, and kept only on the phones that open the link.
  - Opening a friend's link adds them on your phone and clears it from the address bar. It doesn't make an account: that still waits for your first answer, and then your friend list is copied to the database.
  - Opening your own link is caught. The share card and every share link carry your invite too.
- **A friend match now needs both people to add each other.** Before, anyone who knew your code could compare themselves with you, and with only 3 shared answers a 100% or 0% match gave away exactly how you answered those days. Now:
  - A new `friend_adds` table holds each person's list, locked like votes (RLS on, no browser access). `set_friends` replaces your list, up to 50 codes, so removing someone ends the match for both of you.
  - `friend_match` only returns friends who added you too. It still uses past days only, and shows agreement only after 3 shared answers.
  - Each friend's line says where things stand: "Matches start after your first answer.", "Shows once they add you too.", "2 shared answers so far", or "67% match".
- **Today's board.** After you answer (live only), a slide under today's asks "Who said Cats?". It lists countries, and cities in your state, with the share in each that picked your answer, and marks yours "You".
  - A place shows only at 30 answers, the database's minimum. Until then it says so: "No country has 30 answers yet. Share today's question to put yours on the board."
  - It loads once your answer is counted and draws after the reveal, so the reveal stays smooth.
- **Codes are kept apart by mode.** The stand-in code a phone makes before the database exists never goes into an invite once Verd is live, because it wouldn't work there.
- **Tests:** 7 new, and all 63 pass.
  - `db`: 15. Matches need both people; removing someone ends it for both; lists are capped at 50 and can't be read or written directly.
  - `device`: 6. An invite link adds the friend by name and clears itself, your own link is refused, and your invite carries your code and name.
  - `live`: 11. Opening an invite makes no account. The match goes from "after your first answer" to "once they add you too" to "67% match". The board shows its empty state, then France and the US once they reach 30 answers, with yours marked.
  - `live-rls.mjs`, the check you run on the real project, now covers `friend_adds` too.
- **Numbers:** Lighthouse 100 / 100 / 100. The code grew 2.1 KB gzipped.
- **Fixed at the end of the session.**
  - **Removing a friend.** Each friend now has a remove button (44 pt). It takes them off your list in the database too, so the match ends for both of you. The toast shows their code, so it's easy to undo.
  - **Friends added before Verd goes live.** Their codes are stand-ins that won't exist in the database, so a match with them could never start.
    - Before launch, their line used to promise "Matches start when live results do." It now says "When Verd goes live, swap new invite links to compare.", and the invite toast no longer promises a comparison.
    - After launch, their line says "Added before Verd went live. Send them your new invite link." The stand-in codes are never sent to the database.
  - **Tests:** the `device` invite test now removes a friend, and a new `live` test covers both fixes. All 67 pass.
  - **Share and invite links.** The public site is at `heatedbandz.github.io/Verd/`, with a capital V (GitHub confirms that address for the live deployment). GitHub Pages paths are case-sensitive, and every share and invite link pointed at `/verd/`, so they could have opened a 404 page.
    - On the site, links now use the address the page was opened at, so they always match.
    - The claude.ai preview points at `/Verd/`.
    - A new `device` test opens the real address and checks the invite link. All 68 pass.

### 10. Teen safety and the posting gate

- **Posting stays off on the public site, and a test proves it.** With the database connected there's no post button, no feed tabs, no "Post something" at the end of the feed, no "Start a debate" in search, and nothing opens the composer.
  - Until the database is switched on, the site keeps its old post-on-your-phone feature. Those posts never leave the phone, and the composer says so: "Only you can see your posts until Verd goes live."
- **One neutral age question before state and city.** Under COPPA, the US children's privacy law, a child's city counts as personal information. So Me → Your place now asks for the month and year you were born before it shows State and City.
  - Nothing is picked for you, the years go back to 1920, and the question doesn't say where the line is.
  - The answer stays on the phone. Once given it isn't asked again, so it can't be changed to get past it.
  - **Under 13:**
    - State and City are hidden, and anything already saved there is deleted.
    - Votes and results send only the country.
    - The State and City tabs and audiences go away.
    - The box for suggesting a question goes too. It's the one place where words someone writes reach Verd's server.
  - **13 and older:** State and City show as before.
  - **Saved before this change:** a state or city isn't sent until the question is answered. Nobody loses anything today: the public site isn't live yet, so no one has seen state or city results.
- **Suggestions were already moderated:** signed in only, 3 a day, a blocklist on the server, and every one held for review (`suggest_question`, tested in `db`).
- **Still needed before posting can open** (all built since: see **Posting** below). All of these need accounts, which need a parent-owned sign-in setup, or someone to review posts:
  - reports, a blocklist and rate limits on the server;
  - every first post held for review;
  - friends-only by default for minors;
  - no DMs and no public profiles;
  - an age kept with the account, not only on the phone.
- **Hardening for later.** Neither of these exposes raw votes today.
  - **Exact counts at city size.** Someone who refreshes just before and just after a friend answers could see which way the count moved. That tells nothing at world scale, but a city with 30 to 100 answers is small enough to matter. The fix: move city and state counts only in steps of 10 answers. Every number stays true, just a little less fresh.
  - **The age answer lives on the phone,** so clearing the app's data asks again. That's as far as a neutral age question can go. Real protection for posting needs the age kept on the server with the account.
- **Tests:** 3 new, and all 66 pass.
  - `device`: 7.
    - The age question starts empty and doesn't hint at the line.
    - Under 13 deletes a saved state and city and drops the State and City audiences.
    - 13 and older keeps them.
    - The question isn't asked again.
  - `live`: 13.
    - Posting stays off with the database connected.
    - A vote from someone under 13 stores no state or city, and they get no suggestion box. Someone older stores both.
- **Numbers:** Lighthouse 100 / 100 / 100. The code grew 1.1 KB gzipped.

## Live since 2026-11-18

**Verd went live on 2026-11-18 at 1:51 PM Pacific.** [heatedbandz.github.io/Verd](https://heatedbandz.github.io/Verd/) now uses Verd's Supabase project, so everyone sees the same real results.

- **Setup:** the steps from the last plan are done. `setup.sql` is installed, anonymous sign-ins are on, and the Project URL and publishable key are in `CONFIG` at the top of `app.js`.
- **The proof that the public key is safe:** `.github/workflows/live-check.yml` runs on GitHub after every change to `app.js`, `setup.sql` or the checks. You can also start it from **Actions → Live database check → Run workflow**.
  - `tests/live-rls.mjs` attacks the real project with the public key, signed out and signed in, and all 42 checks must be refused. On launch day it passed before publishing, and again on the published version.
  - `tests/live-smoke.mjs` then opens the app in Chromium against the real database without answering. It must run live, get today's count, make no account just by looking, and log no errors. All 6 checks passed.
  - Before launch, the first runs found that `setup.sql` hadn't run and anonymous sign-ins were off. Nothing was published until both were fixed and every check passed.
- **What the checks leave behind:** neither one casts a vote. To test what a signed-in person can't do, `live-rls` signs in once per run. That leaves one empty anonymous user marked `verd_check` in **Authentication → Users**, with no votes and no profile. Verd's numbers only count votes, so these never show up.
  - The two launch-day runs before this change signed in twice each, without the mark. So the Users list also has 4 unmarked empty users from 2026-11-18.
- **Local tests never touch the real database:**
  - `tests/serve.mjs` blanks its settings for every local test.
  - `build.sh` blanks them for the claude.ai preview.
  - `tests/e2e-live.mjs` refuses to run unless `app.js` points at the stand-in.
- **What changed for people on the site:**
  - Votes and results are shared. The first vote signs in anonymously, and just looking makes no account.
  - Answers a phone saved on earlier days, from 2026-11-17 on, are copied to the database once, at that first vote. They are real answers to those days' questions.
  - Posting from the phone is off on the public site, as section 10 says, until accounts, reports and moderation exist. They're built now and wait for the setup in **Next single step**.
  - Friends added before launch are asked for a new invite link, because their old codes only existed on the phone.
  - **Returning visitors:** the first visit after the update still shows the old version while the new one downloads, so reload once.

## Posting: built, waiting for setup

**Everything section 10 said posting needs is built.** It stays off on the public site until a parent sets up Google sign-in and becomes the moderator (the steps are in **Next single step**). Until then the site works exactly as it does today: it doesn't even fetch posts.

- **Accounts:** posting and commenting need a Google account. Answering, judging posts and reporting never do.
  - Someone who already answered on that phone keeps the same account: Google is linked to it, so answers, streak and friend code stay.
  - Sign-in uses PKCE: Google sends back a one-time code, never a token in the address, and the app removes the code straight away.
- **Age, kept with the account:** the month and year you were born is asked before signing in, so nobody under 13 is sent to Google or hands over an email.
  - It's kept with the account once and the app can't change it. The question doesn't hint at the cut-off.
  - Under 13: no posting and no comments. Answering, judging and reporting still work.
- **Every post and comment is checked first.** Until a moderator approves it, only the writer sees it, marked "Waiting for review".
  - The moderator reviews in **Me → Review**: Approve, or Reject with a reason the writer sees (Personal info, Mean or unsafe, Not a yes or no question, Spam).
  - **Block writer for 7 days** takes two taps. It turns down everything of theirs still waiting and hides what's up.
  - The moderator sees how many of the writer's posts were approved or turned down before, never who they are.
- **Reports:** anyone can report a post or comment. It's hidden for them at once, and for everyone at 3 reports until the moderator keeps or removes it. 30 reports a day per person.
- **Word filter, in the database and in the app:** phone numbers, @handles, links, threats, asking for contact info ("add me on snap", "my insta"), asking for pictures, asking someone's age or where they live, and sexual words. The app catches them before sending, and the database refuses them anyway.
- **Rate limits:** 3 posts a day, 2 minutes apart (changed 2026-11-20: see **Post waits by streak**). 20 comments a day, 20 seconds apart.
- **No names anywhere.** Posts and comments show "Someone". Only mutual friends see each other's friend code. No DMs, no profiles, no follower counts.
- **Left off on purpose:**
  - **Photos on the live site.** Words can be checked before anyone sees them, but photos can't, and reviewing strangers' photos would put the moderator in front of whatever gets uploaded. Photo posts stay in the preview and in phone-only mode.
  - **Friends-only by default for minors.** Every post is already reviewed before anyone sees it and no names are shown, so a friends-only default would mostly mean an empty feed. Friends is one tap in the composer.
  - **Sign out.** It would either count today's answer twice or leave today's result stuck on "Counting the votes" until tomorrow. Clearing Verd's website data in Safari does the same job.
- **Two phones, one Google account:** if that Google account already has Verd on another phone, this phone signs in to it instead. Answers sent from this phone stay counted once, with the account that sent them. If this phone answered today and that account didn't, today's result on this phone says "Counting the votes" until tomorrow.
- **Off switches:** posting closes the moment `posting_paused` is set to 1, or if there's no moderator.
- **Tests:** 21 new, and all 89 pass.
  - `db`: 28. New: the tables are locked and anonymous accounts can't write; posting is closed until there's a moderator; a real account, 13 or older, with the age kept on the account; review; blocked words; rate limits; judging; audiences; comments; reports; blocks; no ids leak; deleting your own.
  - `live`: 22. New: the stand-in Supabase now has Google sign-in with PKCE. The tests cover closed until there's a moderator; under 13 is never sent to sign in; age first, then Google, then a post that waits for review; the moderator approves from Me; others judge, see the split and report; comments wait too; a Google account that already has Verd; manual linking off; Google off means no posts are even fetched.
  - `live-rls`: 30 new checks on the real database. They're skipped until the new `setup.sql` is installed, and none of them writes anything.

## Fixed: the app on a computer (2026-11-19)

**On a computer, Verd showed as a short card with the question running into the logo.** It now fills the window's height again.

- **Why:** on a big screen the app sits in a phone-sized frame, and `<body>` centred it as a grid. Browser extensions (password managers, writing helpers) add their own elements to `<body>`, and each one became another grid row with its own share of the height. With one before the app and one after, the frame shrank to a third of the window.
- **Fix:** the frame is centred against the window itself, so nothing else on the page can change its size. Phones keep the full-screen layout, because the frame only shows in windows at least 560 wide and 700 tall.
- **Returning visitors:** reload twice. The first reload downloads the new version in the background.

### The setup, done in another order

**The live check for that fix found Google sign-in switched on in Supabase while the posting part of `setup.sql` (step 1) wasn't installed.** The site then asked the database for posts every minute and got "no such function" each time. It also showed **Sign in with Google**, though the database couldn't keep an account's age or posts yet.

- **Now:** the site asks for posts once per visit. If they aren't there, sign-in stays hidden and nothing asks again. Everything else is the usual daily question. Sign-in shows up by itself once step 1 is done, so the steps work in any order.
- **The live check:** `live-smoke` now names the address behind any "failed to load" error. In this half-done state it prints a note that step 1 is still to do, instead of failing. It still fails if posts are asked for more than once, or if sign-in shows.

**Tests:** 2 new, and all 91 pass.
- `e2e-device` opens Verd at four computer sizes and a narrow window, with and without extension elements. It checks the frame's size and place, and that today's question clears the logo and the bottom bar. On the old layout it fails at 1512 × 950 (a 14-inch MacBook) with the same squashed card as the screenshot.
- `e2e-live` takes `get_posts` away with Google on. There's no sign-in, posts are asked for once, and coming back to the tab doesn't ask again. On the old `app.js` it fails because sign-in shows.
- An older check in `e2e-live` clicked the last past question in search. Once there were two past days, that wasn't yesterday any more, so it now finds yesterday by its number.

## Posts can go live at once (2026-11-20)

**The owner chose to approve every post and comment automatically instead of waiting for the moderator.** A parent should agree to that first, so it's a switch in the database that only the account owner can turn on. Until it's on, everything still waits for review.

- **The switch:** in the SQL Editor, `update public.app_config set value = 1 where key = 'auto_approve';` turns it on, and 0 turns it off again. New posts and comments then go live the moment they're sent. Anything already waiting still waits for the moderator.
- **Still checked:** the word filter, the age rule, rate limits and blocks, all in the database. 3 reports still hide a post or comment for everyone until the moderator looks.
- **The moderator sees only reports.** A first version also listed everything that went live in **Me → Review**, with Looks fine and Remove. To the parent that looked like approving every comment, so it's gone: Review shows only what people report.
- **What people see:** the composer says "Posts go live straight away" instead of promising a check first, and sending says "Posted. Others can see it now."
- **Fixed on the way:** the moderator's line about a writer ("N approved before") counted the reported post itself. It no longer does.
- **Tests:** 2 new, and all 93 pass.
  - `db`: switched off, nothing changes. Switched on, posts and comments are approved at once and others see them. The moderator's queue has nothing to approve, a report puts one there, and 3 hide it. The word filter, the gap between posts, the age rule and blocks still hold. Switched off again, new ones wait.
  - `e2e-live`: the writer is told it's posted, and someone else sees it at once.

## Me tab and friends, made easier (2026-11-20)

Heaton's friend typed his name into the friend code box (6 characters, capitals only) because the two boxes looked the same, one above the other.

| Change | How it's checked |
|---|---|
| Me splits Friends into two cards: **Your code** (Copy, your name, Share my invite link) and **Add a friend** (their code or whole invite link, their name). Each box has its own label. | screenshots, light and dark |
| Adding a friend says what's wrong under the box: a name in the code box, the wrong length, 0/1/I/O (codes never use them), your own code. Lower case, spaces and dashes are fine, a pasted invite link brings the name, and adding a friend again with a name renames them. Names can be 24 letters (was 20). | e2e-device "adding a friend" |
| Friends show name first, code underneath, and sit above the cards. | e2e-device, e2e-live |
| Sign-in moved to the top of Me as an optional card. Verd never forces it: answering, friends and the under-13 rules are unchanged. | e2e-live |
| Signed in with Google, with a friend's post to see: Verd opens on the **Friends** tab, which is now the first tab, and today's question is one tab over (World). Signed out, or nothing from friends: today's question first, as before. Picking a tab, opening a post or scrolling first stops the switch. | e2e-live "signed in with Google, Verd opens on friends' posts" |
| Fixed: every tab after the first post showed posts from all places (Country could show World posts). | same test |

## Slurs blocked, nothing to approve, and posts with their own answers (2026-11-20)

| Change | How it's checked |
|---|---|
| Slurs are refused by the database (blocked_terms) and by the app before sending, including look-alike spellings; whole words only, so "raccoon" and "spicy" are fine. | db "slurs are refused" |
| With auto_approve on, Me > Review lists only what people reported, and hides when there's nothing. Rerunning setup.sql lets anything still waiting go live (or turns it down if it holds a blocked word) and takes down anything up that the new list catches. | e2e-live auto_approve test |
| A post can have its own two answers, like Lamborghini and Ferrari (1 to 30 letters each, different, no blocked words). Left empty, it's Yes and No. Needs setup.sql rerun; until then only Yes/No posts work and the app says so. | db, e2e-device |

### The slur filter, harder to dodge (2026-11-20)

**The first slur list let common dodges through and blocked some everyday phrases.** n1gg3r, ni99a, n*gga, "n i g g a", niiigggaaa, plain "spic", "paki" and "r3tard" all got past it, while "I came home with a wet back" and "a towel head wrap" were refused.

- **Swaps are undone before checking:** 0, 1, 3, 4, @, $, 5, 6, 7 and 9 are read as the letters they stand for, in the app and in the database (`verd_private.unleet`). Doubled letters count too.
- **Spelled out:** the n-word and "faggot" are also caught with spaces, dots or dashes between the letters.
- **Two-word phrases** that can be innocent ("wet back", "towel head", "rag head", "zipper head") are only refused written as one word or with a dash.
- **Added:** lesbo, mongoloid, redskin, squaw, and the singular "paki". Everything the first list had is still there.
- **Known trade-offs:** "a chink in the armor", "Van Dyke", "Coon Rapids", "spick and span", "kaffir lime" and "fag" meaning a cigarette are refused too. On a site for teens that seemed right.
- **One list, two places:** the app's copy moved to `core.js` and the database's is `blocked_terms`. A test fails if they ever differ by a single pattern.
- **Fixed on the way:**
  - The database's pattern for web addresses (example.com) used `\b`, which in Postgres means a backspace, so it never matched. Bare web addresses are refused now, as intended.
  - `review_queue` stopped building the went-live list nobody shows any more.
- **Tests:** 1 new, and all 99 pass. `db` checks 55 slurs and dodges are refused by both the database and the app, and 40 near-misses are allowed by both: Niger, Nigeria, snigger, niggle, raccoon, Pakistan, flame retardant, spicy, running gag, "she male or female", "a wet back", kafir, and more. A post, a comment and a suggested question with a slur are each refused.

## Friend requests (2026-11-20)

Heaton: swapping invite links both ways didn't work easily. Now one person adds (link or code) and the other gets a friend request.

| Change | How it's checked |
|---|---|
| `friend_requests()` lists people who added your code and you haven't added back (code and time only, last 60 days, at most 20). `set_friends` keeps when each code was first added. Needs setup.sql rerun. | db "friend requests" |
| Me shows a Friend requests card (Accept with an optional name, or Not now, kept on the phone) and a green dot on the Me button. No notifications. Requests go out once the sender has an account (their first answer), and the toast says so. | e2e-live "friend requests" |

## Invite links that make you friends (2026-11-20)

Heaton: an invite link should go straight to Google sign-in and make you friends, with no request to wait on.

| Change | How it's checked |
|---|---|
| Share my invite link carries a one-time invite (`my_invite`, reused for 7 days, works for 14). | e2e-live "invite links" |
| Opening it: "Jay invited you", month and year if not given, then Continue with Google. Under 13, or with Google off: one Join tap, never Google. Opening the link alone still makes no account. | same |
| `accept_invite` adds the inviter for the joiner and records the join; `friend_requests` marks it `invited`, and the inviter's app adds them back by itself. Needs setup.sql rerun. | same, and db "friend requests" |

## Photo posts for friends (2026-11-20)

**The owner asked for photos in posts.** Photos were left off the live site on purpose: nothing can check a photo the way words are checked, and posts now go live without review. So photo posts stay small and between friends. They were off until a parent switched them on; since 2026-12-01 they're simply on (see **Sharper questions, calmer colours, Settings, photos for everyone**).

- **The emergency stop:** `update public.app_config set value = 1 where key = 'photos_paused';` stops new ones and hides every photo post from everyone but its writer, at once. 0 brings them back. (Until 2026-12-01 this was the `photos` switch, 1 for on.)
- **Friends only:** a photo post goes to Friends and nowhere else. Only mutual friends who are signed in with Google and 13 or older see it: not an anonymous account, not a friend under 13, not someone who only knows your code, and nobody signed out. The database checks this for the post and for each photo.
- **Up to 2 photos,** like on the phone: one is answered Yes or No, two are This one or That one. The words are still filtered, and photo posts keep a limit of 3 a day (see **Post waits by streak**).
- **No location or camera details:** the app redraws each photo at 960 pixels at most, which leaves out where and when it was taken. The database also cuts out every bit of metadata (EXIF, XMP, comments) before it keeps a photo, so not even another app can post a location.
- **Reports:** one report hides a photo post for everyone until the moderator looks (a text post takes 3). In **Settings → Review** the photos are blurred until the moderator taps them.
- **Kept 30 days:** photos are deleted 30 days after they're posted. The feed only goes back 14. Deleting a post deletes its photos.
- **Where they're kept:** in the database, about 220 KB each at most, behind the same locked functions as everything else. The feed comes first and each post's photos follow, so the feed never waits for them.
- **What it can't do:** nothing looks at what's in a photo. A friend could still post something they shouldn't, and a report is what takes it down.
- **Tests:** 2 new, and all 104 pass.
  - `db`: off until switched on. Then friends only, signed in and 13 or older: refused for an anonymous friend, a friend under 13, someone who only added the writer, a stranger and anyone signed out. Three photos, another audience, custom answers, something that isn't a JPEG and a photo cut short are refused. A location and a comment are cut out and the picture is kept byte for byte. One report hides it, and Keep brings it back. Switching off hides it. Photos go after 30 days, and with their post.
  - `e2e-live`: two photos from the composer go to Friends only and nothing about where they were taken is kept. A friend who's signed in sees both and picks one, someone signed out never even asks for them, and Review blurs a reported one until it's tapped.
  - `live-rls`: 4 new checks. Nobody can read the photos table, and someone signed out or anonymous gets no photos. All 76 pass against the stand-in.

## Friends see names, not codes (2026-11-20)

| Change | How it's checked |
|---|---|
| `profiles.name` and `set_my_name` (letters only, 1 to 24, no blocked words). `friend_match` gives a name only between mutual friends; `friend_requests` gives the name of whoever added you; `accept_invite` gives the inviter's. | db "names" |
| Your name is required before you share an invite, add a friend, accept a request or join from an invite (the invite sheet asks for it). Friends list and requests show names; codes only appear where you type one. | e2e-device, e2e-live |

## Post waits by streak (2026-11-20)

**The owner asked for:** no daily limit on posts to friends, and public posts once every 30 minutes, 5 minutes less for each day of your answer streak, never under 5.

| Change | How it's checked |
|---|---|
| Posts to **Friends** have no daily limit. The 2 minutes between any two posts stays, so nobody can flood the database. | db "public posts wait", e2e-live |
| **Public posts** (World, Country, State, City): one every 30 minutes, 5 minutes less for each day of your answer streak, never under 5. A 5-day streak gets there. Settings: `public_wait_start` (30), `public_wait_step` (5) and `public_wait_min` (5) in `app_config`. | db, e2e-live |
| The database counts the streak itself from your answers (`verd_private.streak`), with the app's freeze rules, so nobody can claim a longer one. Only answers given while their question was open count, so answers copied in from a phone later don't make a streak. | db "answer streak": 80 random answer patterns give the same streak as the app's rules in core.js |
| A deleted public post still counts for the wait, so deleting and posting again doesn't skip it. Two posts sent at the same moment are handled one after the other, so both can't slip through. | db |
| **Photo posts** keep a limit of 3 a day (`photo_posts_per_day`): photos take room in the database. Posts without photos can still go. | db photo test |
| The composer says how long until your next public post, or how often you can post publicly and how your streak shortens it. A refused post says the same. Before `setup.sql` is run again, the old limits stay and the composer says nothing new. | core, e2e-live |
| `posts_per_day` is gone from `app_config`. Running `setup.sql` again keeps every answer and post (now checked with data in the database). | db |

- **Tests:** 5 new, and all 110 pass. `live-rls` passes against the stand-in.
- **The streak shown on Me** is kept on each phone. The wait uses the account's answers from every phone, so the two can differ for someone who answers on more than one phone.

## Next single step

**A parent sets up sign-in and becomes the moderator.** It takes about 20 minutes on a computer. Posting opens the moment it's done, and nothing changes on the site before that.

1. **Run the new `setup.sql`.** It keeps every vote.
   - Open [a new query in Verd's Supabase project](https://supabase.com/dashboard/project/zfphqlavepncdoihiugu/sql/new). It must be empty.
   - Open [setup.sql on GitHub](https://github.com/heatedbandz/Verd/blob/main/setup.sql) and press its copy button (two squares, top right of the file).
   - Paste into the empty query and press **Run**.
   - It worked if the result says **Verd is set up, with posting (setup.sql of 2026-11-20, with the stronger slur filter, custom answers, friend requests, invite links, photos for friends, friend names and streak post limits)**. If it says "Success. No rows returned", an older copy ran (for example one still open in the SQL Editor from launch day).
2. **Make a Google sign-in client.** Open the [Google Cloud console](https://console.cloud.google.com/auth/overview), signed in as the parent.
   - Create a project called Verd if asked.
   - **Branding:** app name Verd and a support email.
   - **Audience:** External, then **Publish app**.
   - **Clients → Create client → Web application.** Under **Authorized redirect URIs** add `https://zfphqlavepncdoihiugu.supabase.co/auth/v1/callback`. Create it, then copy the Client ID and the Client secret.
3. **Turn on Google in Supabase.** Go to **Authentication → Sign In / Providers → Google**. Turn it on, paste the ID and secret, and Save. On the same page, turn on **Allow manual linking** and Save.
4. **Tell Supabase where Verd lives.** Go to **Authentication → URL Configuration**.
   - Set the Site URL to `https://heatedbandz.github.io/Verd/`.
   - Under Redirect URLs, add `https://heatedbandz.github.io/Verd/**`.
   - Save.
5. **The parent signs in on their own phone or computer:** open Verd, then **Me → Settings (the gear) → Account → Sign in with Google**. Google's screen names the supabase.co address: that's Verd's database.
6. **Make them the moderator.** In the SQL Editor, run this with the email they signed in with:
   `insert into public.moderators (user_id) select id from auth.users where email = 'their@email.com';`
7. **Reload Verd.** The + button appears, and **Settings → Review** shows what's waiting. Check it once or twice a day: nothing anyone posts shows to others until it's approved there.

To pause posting at any time, run `update public.app_config set value = 1 where key = 'posting_paused';`. Use 0 to open it again.

To let new posts and comments go live without waiting for review, run `update public.app_config set value = 1 where key = 'auto_approve';`. Use 0 to make them wait again. Only do this if the parent agrees: see **Posts can go live at once**.

Photo posts for friends are on for everyone who can post (since 2026-12-01). To stop them in an emergency, run `update public.app_config set value = 1 where key = 'photos_paused';`: new ones stop and every photo post is hidden at once. Use 0 to bring them back. See **Photo posts for friends**.

## Sturdier when the database is slow or down (2026-11-27, in v2 2026-11-30)

| Change | Why |
|---|---|
| Every call to Supabase gives up after 12 seconds (45 for a call carrying photos), counting the time to read the answer. | Before, a database that was slow, overloaded or paused left Verd waiting for as long as the browser did, which can be minutes. Now today's count says **Couldn't load the count right now** with **Try again**. A vote that runs out of time is treated like no signal: it stays in the outbox and is sent on the next try. |
| The live check also runs every morning at 6:17 AM Pacific, app check only. | It catches the database going down or being paused (Supabase pauses free projects after a week of inactivity) before people notice. GitHub emails a failed scheduled run. It makes no account, so daily runs leave nothing in **Authentication → Users**. The attack test still runs on every change. |

- **Tests:** two browser tests against a database that takes each call and never answers: a vote waits in the outbox and goes once it answers again, and today's count stops waiting and offers Try again. Both fail without the time limit. First made for the old app in pull request #2, then brought into v2.

## Sharper questions, calmer colours, Settings, photos for everyone (2026-12-01)

Heaton's asks: questions that make people want to open Verd, fewer colours (no pink, and a daily question that looks professional), sign-in and customising moved off Me, and photos in posts without a parent switch.

- **The questions.** How a day's question is picked: one question per Pacific day, from the `questions` table (`question_for`). An editor or moderator can queue any future day in **Settings → Question queue**. A day nobody queued reruns an older question, the same one for everyone. The bank now runs to February 28: 26 weak days from December 1 to January 9 were rewritten (dilemmas, money and the future instead of plain favourites) and 50 new days were added. `supabase/migrations/20261201000100_sharper_questions.sql` changes a day only if it still has its old text, nobody has answered it and no editor queued it. `#verd-data` in `index.html` has the same list, so the page paints the right question before the database answers.
- **The colours.** Verd's own slides use two house colours (`house` in `#verd-data`): navy for questions (today's, yesterday's, past days, topics and the share picture) and graphite for people (the board, friends). Green stays the accent. The 8-colour palette (`colors`) is now only for people's own posts, picked in the composer, where a new post starts on ink (not a random colour) until its writer picks another. Its order never changes, because a post keeps the place of its colour in that list. Every picture sits on one calm colour, so the emoji is the colour.
- **Settings.** The gear on Me opens it: your account and @name, your first name, who sees your answers, suggestions and Blocked, your place, the moderator's Review and Question queue, Suggest tomorrow's question, stats and Delete my account. Me keeps you (picture, @name, who sees your answers), your streak, friends, badges and your own posts. Adding friends is one card: the invite link, the QR code and your code, with **Add by @name or code** folded under it. A first name, which friends need, is asked right there on Me until you've given one. The Question queue shows the next 14 days, with **Show all** for the rest (the bank now fills about 90), and a day just queued always shows.
- **Photos.** On for everyone who can post (`supabase/migrations/20261201000200_photos_for_everyone.sql`). The rest stays: friends only, seen only by mutual friends signed in with Google and 13 or older, metadata cut out, 2 a post and 3 photo posts a day, one report hides a post until the moderator looks, blurred in Review, deleted after 30 days. The emergency stop is `photos_paused` (above). What it still can't do: nothing looks at what's in a photo.
- **Tests:** `db` 38 and `db-v2` 28 (the bank to February 28, and that the rewrite never touches an answered or queued day), `contrast` 7 (now with the house colours and the picture colour), and every browser test, moved to Settings where they use it. One known gap: the first `e2e-move` test fails between 4 PM and midnight Pacific, on `main` too, because the old Verd counts UTC days while its test database is already on Pacific days. It passes the rest of the day.
- **Going live:** run the two new migrations (or the whole new `setup.sql`) in the SQL Editor first, then merge. If it happens after December 1, days people already answered keep their old question in the database, so the page's list has to start its new questions on the first day nobody has answered yet: `python3 tools/sharper-questions.py 2026-12-03` (for example) rewrites only `index.html`.

## Share any post to a group chat (2026-12-01)

Heaton's ask: send any post, photo or not, to a group chat. Your own post goes with your invite link; anyone else's (a friend's photos, someone's debate on Country) goes with just a link to that post, with no invite and no friend code. Mockups first: the Design canvas "Verd sharing mockups".

- **The button.** Every post that's up has **Share** after Comments. A post waiting for review has none.
- **The picture.** Drawn on the phone at 1080 × 1350 in the post's own colour, like today's card: "What's the Verd?", where it was posted (Friends, a place or World), the question and its answers. Two photos sit side by side with This one and That one on them, one photo fills the picture, and a post with no photo has its two answers under it. The photos come from the post on screen, so the share sheet still opens in the same tap on iPhone. The picture never shows the votes or who wrote it. Your own posts add "Add me on Verd: CODE" at the bottom.
- **The words and the link.** Yours: the question, "Vote on Verd and add me while you're there" and your invite link (made ahead of time, so nothing waits). Anyone else's: the question, "Vote on Verd" and the post's link. Two photos add "This one or that one?".
- **The link.** On Vercel it's `/p/<id>` (`api/post.js`). Apps that show a preview get a plain "Vote on Verd" with the icon, never the post: post numbers are easy to guess and a friends-only post is only for that writer's friends, so the page never asks the database anything. It sends people on to Verd with `?p=<id>`, which comes off the address at once. The post opens on its own tab when the person may see it, after any joining from the link. Otherwise Verd says so once: "You can't see that post. It's for friends or another place, or it's gone." Someone who just joined from your link sees "You'll see the post as soon as Jay opens Verd": joining adds them on their side, and your app adds them back the next time you open Verd.
- **Found on the way:** someone who joined from an invite link and signed in with Google never had their month and year sent to the database, so friends' photo posts (13 or older only) never showed for them. Their month and year now go with the account, as they already did on the way to an @name.
- **Without a share sheet** (most computers): the picture is saved and the words are copied.
- **Today's question** shares exactly as before.
- **Tests:** `tests/e2e-share.mjs`, 6 tests (see README).

## Every link shows one large picture (2026-12-01)

Heaton's ask: every Verd link (today's question `/q/<day>`, a post `/p/<id>`, an invite, the bare address) shows as ONE large, designed 1200 × 630 picture in iMessage, WhatsApp, Instagram DMs, Messenger, X, Discord, Slack and Facebook. Branch `links-unfurl`, a pull request, nothing on main without Heaton's OK.

- **One link, one picture.** On Vercel (where `/q/` and `/p/` exist, `CONFIG.sharePages`), Share on today's question and on posts sends the words and the link, and no picture: the attached picture plus the link's own picture made two. Copied instead (no share sheet), the link goes alone on the last line. A copy without share pages still sends the picture the phone draws, since there it's the only preview.
- **Save card.** A new button (a download arrow) beside Share on posts and on today's question: the picture alone, for an Instagram or TikTok story, through the share sheet on a phone (Save Image is in it) or saved on a computer. Tracked as `share_clicked` with `what: "save_card"`. The pictures themselves are drawn exactly as before.
- **A post's picture** (`/api/og?p=<id>`, `api/og.js`). Like the day's: the post's own colour, "What's the Verd?" and World, the question (smaller as it gets longer, cut with "…" past about 140 characters), its two answers (Yes and No when it has none) and "Vote first, then see how everyone split." Emoji are left out (the bundled Inter has none); words in an alphabet Inter can't draw get the plain card instead of boxes.
- **Privacy stays the rule.** The post page (`api/post.js`) still never asks the database and still says only "Vote on Verd". The picture asks one new database function, `get_post_preview` (migration `20261201000300_post_preview.sql`), signed out: only a World post that's up (approved, not hidden by reports, its writer not blocked from posting, no photos, from the last 14 days like the feed) gives its question, two answers and colour, never who wrote it, its votes, photos or place. Every other post, and an id that isn't there, gives the same null and the same plain "Someone wants your verdict" card. The words never come from the address, so nobody can make a Verd picture that says what they like. If the database is down, slow (5 seconds) or doesn't have the function yet, it's the plain card, kept 5 minutes.
- **Caches.** A post's page and picture are kept an hour (they were a week), so a post that's taken down stops showing its words within the hour. Days keep their week.
- **The tags.** `api/share.js`, `api/post.js` and `index.html` all carry the whole set: og:type, og:site_name, og:url, og:title, og:description, og:image (whole https address, no redirect), its type, width, height and alt, and the twitter: card (summary_large_image), title, description and image (`api/_tags.js`).
- **The bare address and invites** (`index.html`): `og/verd.png`, "Come answer today's question with me" beside Verd's icon, drawn by `tools/make-og.mjs` with the same code. An invite's `#f=CODE&n=Name` never reaches a server, so it can't have a picture of its own. The tags name https://verd-nine.vercel.app/; the production build puts in Vercel's own name for the live site, and previews keep the live one (their own address names the GitHub account).
- **Live database:** until the new `setup.sql` runs there, posts get the plain card (nothing breaks). That run is Heaton's, after the merge.
- **Tests:** `tests/unfurl.mjs` (new, 7), `tests/e2e-share.mjs` (3 new), `tests/db-v2.test.mjs` (1 new), `tests/live-rls.mjs` (link preview checks; skipped until the function is installed).
