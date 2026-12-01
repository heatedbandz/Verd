# Verd

**What's the Verd?** One question a day for the whole planet. Answer in ten seconds, then see how the world answered.

- `index.html` is the page: markup, all the CSS (built on design tokens at the top of the stylesheet), and the questions and colours in one JSON block (`#verd-data`): the questions (the same list as the database's `questions` table), Verd's two house colours (`house`: navy for questions, graphite for people) and the palette people pick for their own posts (`colors`, whose order never changes). A tiny inline script uses that block to paint today's question before the code arrives. Another, in the head, picks the opening ("what's the VERDict", with VERD stamped down like a ruling): the whole thing, about 1.5 seconds, the first time Verd opens each day (Los Angeles time), a short one after that, and none with Reduce Motion on.
- `app.js` is the app, loaded as an ES module. Beside it:
  - `core.js` holds the rules for what the numbers allow Verd to say (minimum sample sizes, roll-up, every verdict line) and the day clock (Pacific days, which question is on which day). It has no screen code, so `tests/core.test.mjs` runs it in Node.
  - `analytics.js` is anonymous stats (Google Analytics 4, events only, no personal data). In the EU, the UK and Switzerland it asks first, and it never runs for anyone under 13.
  - `errors.js` and `sentry-lite.js` send errors (only errors, scrubbed) to Sentry.
  - `captcha.js` is the Cloudflare Turnstile bot check on a phone's first answer. Most people never see it.
  - `live-lite.js` is Supabase Realtime: once you've answered, today's count moves as people answer.
- `sw.js` is the service worker. After one visit Verd opens with no connection, and it updates itself in the background.
- `manifest.webmanifest`, `icons/` and `splash/` make Verd installable, with launch screens for every current iPhone. If the logo changes, `node tools/make-icons.mjs` redraws them all.
- `api/` holds the two server pieces, which run on Vercel: `share.js` makes each day's share page (`/q/<day>`, for link previews in Messages, WhatsApp and the like) and `og.js` draws its 1200 x 630 picture (the question and its answers, never the results).
- `setup.sql` creates the Supabase database. Its top lists the setup steps, including the ones that switch on posting. `supabase/migrations/` has the same changes step by step.
- Posting (people's own yes or no questions) is built but stays off on the public site until a parent switches on Google sign-in and becomes the moderator. Every post and comment waits for review, unless the database owner switches on `auto_approve`. Photo posts go to friends only and are on for everyone who can post; `photos_paused` in `app_config` is the emergency stop. See **Posting**, **Photo posts for friends** and **Next single step** in `PLAN.md`.
- The Me tab is you, your streak, friends, badges and your own posts. Its gear opens Settings: sign-in, your name, who sees your answers, your place, stats, deleting your account, and the moderator's Review and Question queue.

## Building and hosting

The `main` branch is the live site: Vercel builds it with Vite and serves it at https://verd-nine.vercel.app/. Since 2026-11-30 the old address, https://heatedbandz.github.io/Verd/, forwards there and brings each phone's sign-in, answers, streak and friends along (`forward/`, `moved.html`; `.github/workflows/pages.yml` says how to switch it back):

- `npm ci` then `npm run build` makes `dist/`: hashed files, and a page security policy (CSP) that names each inline script by its hash. `npm run dev` runs it locally.
- `vercel.json` has the build, the `/q/<day>` share links, and the security headers.
- The settings are environment variables, set in Vercel (or a local `.env`, never committed):
  - `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY`: the Supabase project's URL and publishable key. Both are public by design: the database's row-level security is what keeps votes private, and `tests/live-rls.mjs` proves it.
  - Optional, each off when empty: `VITE_SENTRY_DSN` (error reports), `VITE_GA_ID` (anonymous stats), `VITE_TURNSTILE_SITE_KEY` (the bot check; also switch on CAPTCHA protection in Supabase with the matching secret key).
  - Error reports go to the Sentry project `verd-web` (https://verd.sentry.io), set for Production only. Each report says which build sent it (`production` or `preview`) and which commit (`release`), and nothing about the person: Sentry is told not to keep the internet address a report came from (`tests/e2e-errors.mjs` checks a real report from the production build).
  - The page gets only the names in `ENV_NAMES` (`vite.config.js`): these, and `VITE_SITE_URL` (where share links point; empty means the page's own address). A new setting has to be added there. Vercel's own `VITE_VERCEL_` values, like the branch, the commit message and the GitHub account that pushed it, never reach the page.
  - A build that isn't production refuses to name the live database (`live-project.json`), so a preview can only ever use the test project.
  - The service role (secret) key is never needed and never goes anywhere in this repo. A build refuses one in `VITE_SUPABASE_KEY`.
- `build.sh` only makes `app.html`, a single-file copy for the claude.ai preview. The website doesn't need it.

### The old address

Verd started at https://heatedbandz.github.io/Verd/, and that address stays up for everyone who has it saved, on a home screen or in a shared link. `.github/workflows/pages.yml` decides what it serves, so merging into `main` never changes it by accident:

- Until the switch, the old Verd exactly as it was (commit `e96c73b`, the last version before v2).
- After it, `forward/`: every page there sends people on to the new address, keeping the link they opened (a day's results, an invite). A phone that used Verd there saved its sign-in, answers, streak and friends on that address, so it brings them along: the new site's `moved.html` asks the old address for them (`forward/carry.html`) when it has nothing saved yet, and takes in only a copy it asked for itself, in that same tab. The old offline copy on phones (`forward/sw.js`) deletes itself. Nothing at the old address uses the sign-in or the database again.
- The switch: set the repository variables `PAGES_MODE` to `forward` and `VERD_ADDRESS` to the new address, then run the workflow. Switching back is the same. GitHub Pages has to deploy from GitHub Actions (Settings > Pages > Source).
- The database: the old Verd counts days in UTC (a new question at 4 PM Pacific) and v2 in Pacific time. While the old Verd still runs, `supabase/go-live/1-before-setup.sql`, run just before `setup.sql`, keeps the database on UTC days (v2 follows the database's day), so the old Verd's evening answers are never refused. `supabase/go-live/2-after-switch.sql`, run once the old address forwards, moves days to Pacific time at the next moment both clocks agree.
- One limit: an iPhone keeps a home-screen web app's saved data apart from Safari's. Someone with the old Verd on their home screen keeps their streak by opening that same icon, which now opens the new site. A new icon for the new address starts fresh, unless they've signed in with Google.

## Tests

`tests/` has the database attack tests, the browser tests and the live checks. See `PLAN.md` for what each proves. `cd tests && npm install`, then `node --test <file>`. The database tests need Postgres 14 or newer (`DATABASE_URL`, default `postgres://postgres:postgres@localhost:5432/postgres`).

- The local tests never reach the real database: they run the real `setup.sql` in a throwaway local Postgres behind a stand-in for Supabase (`tests/fake-supabase.mjs`), and `tests/serve.mjs` blanks the site's own settings.
- `tests/e2e-v2.mjs` covers what v2 adds: keeping your streak with an @name (nothing is lost when the anonymous account becomes a Google one), the Day 1 card, short phones, share pages and their pictures, live counts, anonymous stats and the bot check.
- `tests/e2e-friends.mjs` covers the friends screens: the list from the database, finding people by their exact @name (with its hourly limit), friends' answers next to everyone's (a private friend's pick never reaches the phone, and strangers never show), remove, block, unblock, report, take back and Not now, the QR code (read back with a QR reader), the nudge, the analytics events, and the moderator's list of reported people (with why, never who reported them) and its 7-day block.
- `tests/e2e-intro.mjs` covers the opening: which one plays when, that VERD is the big bold word, that it's gone in about a second and a half, that a tap skips it without ever answering the question under it (even a finger held down until it's gone), and that the real build's security rules let it run.
- `tests/e2e-move.mjs` covers the move from the old address, with two local sites standing in for the old and new addresses: a phone that used the real old Verd comes over with the same account, its answers, 4-day streak, name and friends, and its old offline copy removes itself; links opened at the old address still work; new visitors go straight through; nothing already on the new site is replaced; and a made-up link carrying someone else's sign-in, or a copy meant for another tab, is ignored.
- `node tests/walkthrough.mjs <folder>` builds the real site, opens it at iPhone size and walks from opening Verd to having an @name: it counts the taps, takes a screenshot at each step and lists everything the console said. `node tests/walkthrough.mjs <folder> friends` does the same for a brand-new phone that opens a friend's invite link, joins, and sees what that friend picked.
- `node tests/live-rls.mjs` attacks the real database with the public key, and every attack must be denied. `node tests/live-smoke.mjs` opens the app against it without answering. Neither casts a vote. Both take the live project's publishable key as `SUPABASE_KEY` (the address comes from `live-project.json`); on GitHub it's the repository variable `LIVE_SUPABASE_KEY`, and the check stops with a note until that's set. Before anything reaches main, the test-project check runs `live-rls` on the test project too. To test what a signed-in person can't do, `live-rls` signs in once per run, which leaves one empty anonymous user marked `verd_check` in Supabase's Users list. Verd's numbers only count votes, so these never show up.
- `tests/test-project.mjs` runs the same kind of checks against the test project (see `.env.example`).
- `.github/workflows/` runs the live checks and the test-project checks on GitHub after every change to the app, the database or the checks. The app check also runs every morning at 6:17 AM Pacific, so a database that's down or paused gets noticed (GitHub emails a failed run).
