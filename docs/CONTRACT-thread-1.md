# Thread 1 contract: what Threads 2 and 3 plug into

Branch `thread-1-foundation-today`. Plain JavaScript modules at the repository root, built by Vite (no framework).
These names are stable. If one has to change, Thread 1 says so in this file and in `CHANGELOG-thread-1.md`.

## Feature flags: `flags.js`

```js
import { flag } from "./flags.js";
if (flag("FEATURE_DEBATES")) { ... }   // boolean
```

- `FEATURE_DEBATES` and `FEATURE_FRIENDS`, both **off** by default.
- Turned on per build by the host's environment: `VITE_FEATURE_DEBATES=1`, `VITE_FEATURE_FRIENDS=1`
  (Vercel > Settings > Environment Variables, per environment).
- Builds that are not production also read `?flags=debates,friends` (kept in `localStorage.es_flags`, `?flags=` with
  nothing clears it), so a preview can be tried with a flag on. Production ignores that.
- While a flag is off: its nav item, its `+` menu entries, its desktop rail and its tour card are not shown, and its
  route (`/debates`, `/friends`) shows the not-found screen. Its code is never downloaded.

## Design tokens: `tokens.css`

Every colour, space, radius, type size, shadow, blur and duration. Components use only these. Override them on
`:root` or `html[data-theme="…"]` (Thread 3 theming). Light and dark values are both defined; Verd's feed surfaces
are dark in both.

| Group | Names |
|---|---|
| Colour | `--color-bg`, `--color-bg-2`, `--color-surface`, `--color-surface-2`, `--color-card`, `--color-card-edge`, `--color-ink`, `--color-ink-muted`, `--color-ink-faint`, `--color-line`, `--color-accent` (#2bd98a), `--color-accent-ink`, `--color-accent-tint`, `--color-on-accent`, `--color-answer-a` (cool), `--color-answer-a-tint`, `--color-answer-b` (warm), `--color-answer-b-tint`, `--color-danger`, `--color-nav`, `--color-scrim`, `--color-focus` |
| Space | `--space-1` 4px, `--space-2` 8px, `--space-3` 12px, `--space-4` 16px, `--space-5` 20px, `--space-6` 24px, `--space-8` 32px, `--space-10` 40px, `--space-12` 48px, `--space-16` 64px (all × `--density`) |
| Radius | `--radius-sm` 8px, `--radius-md` 12px, `--radius-lg` 16px, `--radius-card` 20px, `--radius-pill` 999px |
| Type | `--font-sans`, `--font-size-xs` 12px, `--font-size-sm` 13px, `--font-size-md` 14px, `--font-size-base` 16px, `--font-size-lg` 18px, `--font-size-xl` 20px, `--font-size-2xl` 24px, `--font-size-3xl` 28px, `--font-size-display` (fluid) (all × `--text-scale`) |
| Depth | `--shadow-1`, `--shadow-2`, `--shadow-3`, `--blur-glass` |
| Motion | `--motion-fast` 180ms, `--motion-duration` 240ms, `--motion-slow` 320ms, `--ease-spring`, `--ease-out` (all 0ms with Reduce Motion or calm motion) |
| Knobs | `--density` (1), `--text-scale` (1), `--tap` (44px), `--nav-h` |

## Events: `events.js`

```js
import { emitEvent, EVENT_TYPES } from "./events.js";
await emitEvent(userId, "share", { what: "verdict", day: "2026-12-02" });   // -> { ok, id? }
```

Types: `vote`, `first_vote_of_day`, `share`, `queue_submit`, `queue_upvote`, `invite_created`, `argument_posted`,
`argument_upvoted`, `mind_changed`, `friend_ask_created`, `friend_answer`, `helpful_marked`.

- Table `public.events` (`id uuid primary key default gen_random_uuid()`, `user_id uuid`, `type text`, `payload jsonb`,
  `created_at timestamptz`), migration `supabase/migrations/20261202000100_events.sql`. RLS on, nobody reads it from
  the page. `id` is the idempotency key for the reward engine.
- **Authoritative events are written in SQL**, inside the function that does the action:
  `verd_private.emit_event(uid uuid, type text, payload jsonb default '{}') returns uuid`. Thread 1 emits `vote` and
  `first_vote_of_day` from `cast_vote`, `queue_submit` from `submit_question`, `queue_upvote` from `upvote_question`.
  Thread 2: emit `argument_posted`, `argument_upvoted`, `mind_changed` the same way. Thread 3: `friend_ask_created`,
  `friend_answer`, `helpful_marked`.
- The page may only record `share` and `invite_created` itself (RPC `record_event(t text, p jsonb)`, rate limited).
  `emitEvent` with any other type validates it, does not send it (SQL already recorded it), and still fires the
  window event below.
- Every call fires `window` `CustomEvent("verd:event", { detail: { userId, type, payload } })` for instant UI.
- Payload shapes are listed in `CHANGELOG-thread-1.md`.

## Routes: `router.js`

```js
import { registerRoute, navigate } from "./router.js";
registerRoute({ name: "debates", path: "/debates", flag: "FEATURE_DEBATES", title: "Debates", nav: { label: "Debates", icon: "debates", order: 2 },
  load: () => import("./routes/debates.js") });
```

- A route module's default export: `{ mount(root, ctx), update?(root, ctx), unmount() }`. `root` is the route's own
  view element; `update` runs when only the address's `?query` changes. `ctx` (built in `app.js`) has:
  `backend` (api.js: `rpc`, `user()`, `signedIn()`, `ensureSession()`, `account(force)`, `queue.*`, `outbox`),
  `flag(name)`, `toast(text)`, `navigate(path)`, `openSheet({ title, sub, build(body, close, api) })`,
  `menu(title, items)`, `account(force)` (cached 60 s: `{ real, username, avatar, moderator, editor, code, ... }`),
  `isReal()`, `emitEvent(type, payload)`, `signIn(why)`, `share()` (the share.js module), `askFriend()`,
  `shareVerdict()`, `openComments(day)`, `report(what, id, label)` (resolves to whether it was sent),
  `contact({ topic, link, body })`, `openMore()`, `openScope()`, `refreshRail()`, `refreshNav()`.
- `startRouter`'s `ctx` option is a function that returns ctx (so routes always get the current one).
- The registrations live in `routes/index.js`. `routes/debates.js` and `routes/friends.js` are stubs that Thread 2
  and Thread 3 replace.
- Also there: `registerCreate({ space, label, flag, run })` (entries in the contextual `+` sheet),
  `registerRail({ space, flag, render(el) })` (desktop right rail, 1080 px and wider),
  `registerMeSection({ order, flag, render(sec, ctx) })` and `registerSettingsSection({ ... })` (cards on Me and
  Settings, by order: Thread 1's own are 10 to 40 on Me), `registerStart(fn(ctx), { flag })` (runs once after the
  router starts, for listeners and badges), and in `tour.js` `registerTourCard({ id, flag, order, title, body })`.
  From `today.js`: `registerTodaySection({ id, order, flag, render(el, ctx) })` (cards below Today's question).
- With `FEATURE_FRIENDS` on, Me leaves its opinion type, numbers and friends cards to Thread 3 (the friends card
  becomes a link to `/friends`).
- Deep links: `/q/<day>` and `/p/<id>` (share pages), `/debates`, `/friends` (and below), `/me`, `/settings`,
  `/archive` (`?d=<day>` a day's page, `?tab=posts&p=<id>` a post), `/queue` (`?ask=1` opens the form), `/privacy`,
  `/terms`. Links from before the rebuild, `/?d=<day>` and `/?p=<id>`, are sent to those.
- Every app address is served `index.html` (vercel.json) and opens offline after one visit (sw.js).
- Opened straight at its own address, a route's code (`routes/<name>.js`, where `<name>` is the address's first
  part, and the chunks it imports beyond the app's own file) is preloaded by the page's first script (vite.config.js
  `routeChunks`), and Today stays hidden (`<html data-route="opening">`) until the router shows the route. Keep a
  route's module at `routes/<its first path part>.js` to get this.

## Today's Predict slot (Thread 3)

`<div id="predictSlot" class="predict-slot">` sits between Today's answer cards and the verdict. It's empty and takes
no space until used. From `today.js`:

```js
import { registerBeforeReveal } from "./today.js";
registerBeforeReveal(async (slotEl, { day, choice, options }) => { /* show the slider, resolve on set or skip */ });
```

The reveal waits for the promise. Without a registration, the reveal follows the tap at once.

## Question queue (Section 1.5)

Migration `supabase/migrations/20261202000200_queue.sql`.

- Tables `public.queue_items` (`id bigint`, `user_id uuid`, `text`, `answers text[]`, `topic`, `status`
  `queued|promoted|removed`, `upvotes int`, `created_at`, `promoted_for date`) and `public.queue_votes`
  (`item_id`, `user_id`, `created_at`).
- RPCs: `submit_question(q text, answers text[], topic text)`, `queue_list(lim int, after_upvotes int, after_id bigint)`
  (cursor pagination: `{ items: [{ id, text, answers, topic, upvotes, rank, asked_by, mine, upvoted, t }], closes_at,
  runs_on, min_upvotes, voter_days, my_days, can_upvote, total }`), `upvote_question(qid bigint, up boolean)`,
  `withdraw_question(qid bigint)`, `my_queue()`.
- Deciding a day: `verd_private.open_day(d date)`, idempotent (`public.queue_days` records each day once). Once day d
  has started, the top queued item with at least `queue_min_upvotes` (3) upvotes cast before d's cutoff becomes d's
  own question, credited to its asker, in place of a built-in question only (an editor's pick stays); the built-in
  one moves to the first free day after the last. It sets the item's `status = 'promoted'` and `promoted_for = d` in
  one update (Thread 2's trigger emits `question_of_day` from that). Runs from `get_question` and `cast_vote` (the
  first call of a day decides it) and hourly from pg_cron where it's on. Upvoting needs 3 answered daily questions.
- Thread 2's Top 10 Questions board reads `queue_list` and the promoted items.

## Early reads and minimums

`app_config.min_world` is 3: the world split shows from 3 answers. The page shows raw counts ("3 of 4 picked …") under
25 answers ("Early read"), percentages from 25 to 49 ("Early read"), and the verdict from 50. Country, state and city
keep their minimum of 30.

## Contact inbox

Migration `supabase/migrations/20261202000500_contact.sql`. `send_contact(body text, link text, topic text)` (topics
`appeal`, `report`, `bug`, `idea`, `privacy`, `other`; 5 to 1000 characters; a link must start `https://` or `/`; 3 a
day; guests' sessions count). Moderators read `contact_inbox()` and close with `close_contact(mid bigint)`. In the
app: `ctx.contact({ topic, link, body })`, and Me > Settings > Contact. Appeals (Thread 2) use topic `appeal`.

## Window and document events

- `window` `verd:event` `{ userId, type, payload }` (every emitEvent), `verd:account` (account refreshed),
  `verd:signedin` (after Google sign-in), `verd:profile` (name, picture, bio or title changed),
  `verd:metric` `{ name, props }` (Thread 3's metrics listen: `signin_prompt_shown` `{ what }`, `signin_completed`).
- `document` `verd:voted` `{ day, choice }`, `verd:verdict` `{ day, first, read }` (the split is on screen),
  `verd:offline` (true or false), `verd:dropped` (a vote the database refused for good), `verd:votes` (answers
  pulled from the account).

## Profile fields

`set_profile(bio text, title text)` returns `{ bio, title }`: a bio of 1 to 120 characters (the same word filter as
everything people write) and a title id (shown with the @name to friends). `my_profile()` includes `bio` and `title`.
Which titles someone may pick is `verd_private.title_ok(uid, t)`: Thread 1 allows the self-description ones; Thread 3
redefines it to add earned titles.

## Look settings honoured by Thread 1 (Thread 3 writes them)

- `localStorage.es_look`: `haptics` (false turns vibration off), `extras` (order of Today's cards by id: `yesterday`,
  `queue`, `archive`), `hidden` (ids to leave out), `landing` (`debates` or `friends`: where a fresh open of `/` goes,
  when that flag is on).
- `localStorage.es_lookVars` `{ vars, attrs, classes }`, applied in the head before the first paint: `vars` names
  matching `^--[a-z0-9-]+$`, `attrs` only `data-theme`, `data-look`, `data-card`, `data-density`, `data-motion`,
  `classes` only `calm` and `reduce-motion`.
- Calm mode (`es_calm`, `html.calm`) and Reduce motion (`es_motion`, `html.reduce-motion`) are Thread 1's, in Settings >
  Display. `#xpSlot` (a chip slot in Today's top bar) is Thread 3's.
