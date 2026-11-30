# Verd v2, Checkpoint 2: database, privacy rules and anonymous sign-in

The plan the owner approved on 2026-11-28 (the "Verd v2: Checkpoint 1" doc). This file is the build list for
the database part. Nothing here touches the live project: everything runs on a local Postgres and, once it
exists, on the separate test project.

## Rules for this checkpoint

- Branch `upgrade/v2` only. The live check runs on main only; branch pushes go to the test project.
- Every change is a file in `supabase/migrations/`, safe to run twice. `node tools/build-setup.mjs` joins
  them into `setup.sql`, so updating a database stays one paste. A test fails if `setup.sql` is out of date.
- The app on main must keep working against the new database: existing functions keep their names and
  arguments, and only gain checks or extra fields.
- Every table: row level security on, no policies, no privileges for the browser roles. Every function the
  browser can call is on one list in the tests, and the tests fail if anything else is callable.
- No fake data. The only rows the migrations add are the real questions.

## Steps, each with its own tests

1. **Migrations folder.** Split today's `setup.sql` into a header, the baseline migration and a footer, with
   a build script. The rebuilt `setup.sql` must be byte for byte the old one.
2. **Midnight Pacific.** `verd_private.clock` remembers the first moment the database used Pacific time,
   picked so the day never goes back: right away if UTC and Pacific agree, otherwise at the next Pacific
   midnight. `day_of(t)`, `today()` and `next_day_at(t)` follow it, and the streak counts with it. Tests walk
   every minute across a switch-over: no day goes back, none is skipped, and that one question lasts 32 hours.
3. **Questions.** `questions` (active_date, text, answers, topic) with the 40 built-in questions on their
   real dates and the 14 approved starters after them. `get_question`, `get_archive`, `my_votes`. Editors
   (`editors` table, or a moderator) queue future days only, through `queue_question` / `unqueue_question` /
   `question_queue`. An empty day reruns an older question and says so.
4. **People.** `profiles` gains username, avatar (from a fixed emoji list), vote_visibility (friends or me)
   and suggestable. `username_check` (free or not, with suggestions), `set_username` (signed in with Google),
   `set_avatar`, `set_privacy`, `find_user` (exact username, rate-limited). `my_profile` adds them, plus the
   account's streak and whether you're an editor.
5. **Safety.** `blocks`, `block_user` / `unblock_user` / `my_blocks`. A block ends the friendship both ways and
   hides both people from each other in requests, friend lists, matches, username lookups, invites, posts,
   comments and photos. `friend_declines`, `decline_friend`, `remove_friend`, and `add_friend` (one code: a
   request or a yes). New friend requests are limited per hour; `set_friends`, which the current app uses,
   saves the extra ones on a later save instead of failing. `user_reports`, `report_user`, and for moderators
   `reported_people`, `ban_person` and `clear_username`.
6. **Friends' votes.** `friends_votes(day)`: only after you vote (or for past days), only mutual friends, never
   across a block, and the answer only when that friend allows it.
7. **Live counts.** A trigger on votes sends the world totals to the private channel `results:<day>` at most
   once every 3 seconds, and a vote never fails because of it. A policy on `realtime.messages` lets only
   people who voted that day receive it. Totals only, the same minimums as `get_results`.
8. **Delete account.** `delete_account(sure)` removes the account and everything tied to it, including other
   people's adds of its friend code.
9. **Test project.** `test-project.yml` installs `setup.sql` on the test project and runs
   `tests/test-project.mjs` there: real anonymous sign-in, the privacy attacks, double voting, blocks,
   friends' votes, live-count access and account deletion. It refuses to run against the live project and
   skips with a note until the test project's settings exist: in GitHub, Settings > Secrets and variables >
   Actions, the variables `TEST_SUPABASE_URL` and `TEST_SUPABASE_KEY` (its publishable key) and the secret
   `TEST_DB_URL` (its Session pooler connection string).

## Done when

All local suites pass (the 110 tests from before and 25 new ones, 135 in all), the 8 test-project checks pass
once it's set up, and the checkpoint report lists every test with its result.
