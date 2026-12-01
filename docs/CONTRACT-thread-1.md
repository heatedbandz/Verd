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

- A route module's default export: `{ mount(root, ctx), unmount() }`. `root` is the route's own `<main>` content
  element; `ctx` has `{ navigate, backend, flag, emitEvent, toast, params }`.
- The registrations live in `routes/index.js`. `routes/debates.js` and `routes/friends.js` are stubs that Thread 2
  and Thread 3 replace.
- Also there: `registerCreate({ space, label, flag, run })` (entries in the contextual `+` sheet),
  `registerRail({ space, flag, render(el) })` (desktop right rail), and in `tour.js`
  `registerTourCard({ id, flag, order, title, body })`.
- Deep links: `/q/<day>` (exists), `/debates`, `/friends`, `/me`, `/settings`, `/archive`, `/privacy`, `/terms`.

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
  (cursor pagination), `upvote_question(qid bigint)`, `my_queue()`.
- Day close: `verd_private.close_day(d date)`, idempotent. At the cutoff that starts day D, the top item with enough
  qualified upvotes becomes the question for D+1, credited to its asker. Runs lazily from `get_question` and from
  the pg_cron job `verd-close-day` where pg_cron is on.
- Thread 2's Top 10 Questions board reads `queue_list` and the promoted items.
