-- Debates: the public arena. Three kinds share one feed: a Debate (a claim with For and Against), a Fix-it (a
-- problem people propose solutions to) and a Versus (a fast A-or-B matchup with a short debate underneath).
-- Every debate is open 24 hours, then closes into its verdict. Rankings refresh every 5 minutes; the day closes at
-- midnight Pacific (the same clock as the daily question, verd_private.today()).
--
-- Like every other table here: row-level security on with no policies and no privileges for the browser roles,
-- so the only way in is the functions at the bottom. Nothing from Friends is read or shown by anything in this file.
-- Safe to run twice.

insert into public.app_config (key, value) values
  ('debates_on', 1),                -- 0 hides the arena server-side (the app also has FEATURE_DEBATES)
  ('debate_hours', 24),             -- how long a debate stays open
  ('debate_hide_at', 3),            -- reports that hide a debate, argument or solution until a moderator looks
  ('args_per_hour', 10),            -- arguments and solutions per person per hour
  ('args_per_hour_new', 3),         -- the same for accounts under a day old
  ('args_per_hour_network', 60),    -- and per network (a hash of the address, never the address itself)
  ('debates_per_day', 3),           -- new debates a person can start in a day
  ('debates_per_day_new', 1),
  ('pile_new_accounts', 5),         -- the pile-on guard: this many new accounts on one side...
  ('pile_minutes', 10),             -- ...within this many minutes...
  ('pile_slow_seconds', 120),       -- ...makes everyone wait this long between arguments in that debate
  ('burst_new_votes', 20),          -- new-account votes in 5 minutes that get held for the anti-gaming check
  ('crown_min_voters', 5),          -- Debate of the Day needs at least this many people
  ('respect_per_day', 5)            -- upvotes to the other side that count toward Respect each day
on conflict (key) do nothing;

-- ---------- Tables ----------

create table if not exists public.debates (
  id           bigint generated always as identity primary key,
  kind         text not null check (kind in ('debate', 'fixit', 'versus')),
  title        text not null check (char_length(title) between 8 and 120),
  side_a       text check (side_a is null or char_length(side_a) between 1 and 40),   -- null for Fix-it
  side_b       text check (side_b is null or char_length(side_b) between 1 and 40),
  topic        text not null default 'takes' check (topic ~ '^[a-z]{2,12}$'),
  author_id    uuid references auth.users (id) on delete set null,                   -- null: written by Verd
  status       text not null default 'open' check (status in ('scheduled', 'review', 'open', 'closed', 'rejected', 'removed')),
  why          text,                                                                   -- what screening or a moderator said
  scope        text not null default 'world' check (scope = 'world'),                  -- the arena is public; never friends
  opens_at     timestamptz not null default now(),
  closes_at    timestamptz not null default now() + interval '24 hours',
  score        real not null default 0,
  rank_now     int,
  rank_prev    int,
  rank_snapshot jsonb,                 -- the last few ranks and scores, for the sparkline
  heat         boolean not null default false,
  reports      int not null default 0,
  kept_at      timestamptz,
  verdict      jsonb,                  -- filled once, when it closes
  best_solution bigint,                -- Fix-it: the crowned solution
  crowned_on   date unique,            -- Debate of the Day
  from_post    bigint unique,          -- moved over from an old feed post
  seed_key     text unique,            -- written by scripts/seed-debates.mjs
  created_at   timestamptz not null default now(),
  check ((kind = 'fixit') = (side_a is null and side_b is null))
);
create index if not exists debates_by_status  on public.debates (status, closes_at);
create index if not exists debates_by_created on public.debates (created_at);
create index if not exists debates_by_score   on public.debates (status, score desc);
create index if not exists debates_by_scope   on public.debates (scope, status);
create index if not exists debates_by_author  on public.debates (author_id, created_at);

-- One side per person per debate. weight is the account's weight when it voted; held votes are kept but not
-- counted until the anti-gaming check clears them.
create table if not exists public.debate_votes (
  debate_id  bigint   not null references public.debates (id) on delete cascade,
  user_id    uuid     not null references auth.users (id) on delete cascade,
  side       smallint not null check (side in (0, 1)),
  first_side smallint not null check (first_side in (0, 1)),
  weight     real     not null default 1,
  held       boolean  not null default false,
  net        text,
  created_at timestamptz not null default now(),
  primary key (debate_id, user_id)
);
create index if not exists debate_votes_by_time on public.debate_votes (debate_id, created_at);
create index if not exists debate_votes_by_user on public.debate_votes (user_id, created_at);
create index if not exists debate_votes_held    on public.debate_votes (held) where held;

create table if not exists public.arguments (
  id            bigint generated always as identity primary key,
  debate_id     bigint   not null references public.debates (id) on delete cascade,
  user_id       uuid     not null references auth.users (id) on delete cascade,
  side          smallint not null check (side in (0, 1)),
  body          text     not null check (char_length(body) between 2 and 280),
  votes         int      not null default 0,
  votes_other   int      not null default 0,   -- upvotes from people on the other side
  minds_changed int      not null default 0,
  status        text     not null default 'live' check (status in ('live', 'review', 'removed')),
  reports       int      not null default 0,
  kept_at       timestamptz,
  net           text,
  created_at    timestamptz not null default now(),
  edited_at     timestamptz,
  unique (debate_id, user_id)                  -- one argument per person per debate
);
create index if not exists arguments_by_debate on public.arguments (debate_id, status, votes desc);
create index if not exists arguments_by_user   on public.arguments (user_id, created_at);
create index if not exists arguments_by_time   on public.arguments (created_at);

create table if not exists public.argument_votes (
  argument_id bigint  not null references public.arguments (id) on delete cascade,
  user_id     uuid    not null references auth.users (id) on delete cascade,
  other       boolean not null,                -- the voter was on the other side: counts toward their Respect
  created_at  timestamptz not null default now(),
  primary key (argument_id, user_id)
);
create index if not exists argument_votes_by_user on public.argument_votes (user_id, created_at);

-- "Changed my mind": one per person per debate. Undo deletes it and puts the side back.
create table if not exists public.mind_changes (
  debate_id   bigint   not null references public.debates (id) on delete cascade,
  user_id     uuid     not null references auth.users (id) on delete cascade,
  argument_id bigint   not null references public.arguments (id) on delete cascade,
  from_side   smallint not null check (from_side in (0, 1)),
  created_at  timestamptz not null default now(),
  primary key (debate_id, user_id)
);
create index if not exists mind_changes_by_argument on public.mind_changes (argument_id);
create index if not exists mind_changes_by_time     on public.mind_changes (created_at);

create table if not exists public.solutions (
  id          bigint generated always as identity primary key,
  debate_id   bigint not null references public.debates (id) on delete cascade,
  user_id     uuid   not null references auth.users (id) on delete cascade,
  body        text   not null check (char_length(body) between 4 and 140),
  votes       int    not null default 0,
  merged_into bigint references public.solutions (id) on delete set null,
  notes       text   check (notes is null or char_length(notes) <= 500),   -- implementation notes, for the winner
  status      text   not null default 'live' check (status in ('live', 'review', 'removed')),
  reports     int    not null default 0,
  kept_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists solutions_by_debate on public.solutions (debate_id, status, votes desc);
create index if not exists solutions_by_user   on public.solutions (user_id, created_at);

create table if not exists public.solution_votes (
  solution_id bigint not null references public.solutions (id) on delete cascade,
  user_id     uuid   not null references auth.users (id) on delete cascade,
  weight      real   not null default 1,
  created_at  timestamptz not null default now(),
  primary key (solution_id, user_id)
);

-- Reports on debates, arguments and solutions (posts and comments keep public.reports).
create table if not exists public.debate_reports (
  kind       text   not null check (kind in ('debate', 'argument', 'solution')),
  item_id    bigint not null,
  user_id    uuid   not null references auth.users (id) on delete cascade,
  reason     text   check (reason is null or char_length(reason) <= 60),
  created_at timestamptz not null default now(),
  primary key (kind, item_id, user_id)
);
create index if not exists debate_reports_by_user on public.debate_reports (user_id, created_at);

-- Blocks already exist (public.blocks, both ways). Mutes are one way: you stop seeing someone, they don't know.
create table if not exists public.mutes (
  muter      uuid not null references auth.users (id) on delete cascade,
  muted      uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (muter, muted),
  check (muter <> muted)
);

-- One share counted per person per debate: a small, capped bonus in the ranking.
create table if not exists public.debate_shares (
  debate_id  bigint not null references public.debates (id) on delete cascade,
  user_id    uuid   not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (debate_id, user_id)
);

-- Boards at day close (and weekly): board, period, rank, the item or the person, score.
create table if not exists public.leaderboard_snapshots (
  board       text   not null check (board in ('debates', 'questions', 'debaters', 'oracles')),
  period      text   not null,          -- a day (2026-12-02) or a week (2026-W49)
  rank        int    not null check (rank between 1 and 100),
  item_id     bigint,
  user_id     uuid   references auth.users (id) on delete set null,
  score       real   not null,
  detail      jsonb,
  captured_at timestamptz not null default now(),
  primary key (board, period, rank)
);
create index if not exists leaderboard_snapshots_by_time on public.leaderboard_snapshots (captured_at);
create index if not exists leaderboard_snapshots_by_user on public.leaderboard_snapshots (user_id);

-- Whether your @name can come up in Debates search. Off until you turn it on.
alter table public.profiles add column if not exists searchable boolean not null default false;

-- Reward events go in the foundation's public.events (20261202000100_events.sql) through its
-- verd_private.emit_event. Debates add four types to its list: debate_closed_mvp, debate_closed, top10_entered and
-- question_of_day. Any check on type that lists names gets replaced by one with these added; a pattern check
-- (a later migration may use one) is left alone.
do $$
declare c record; def text;
begin
  for c in select conname, pg_get_constraintdef(oid) as d from pg_constraint
            where conrelid = 'public.events'::regclass and contype = 'c' and pg_get_constraintdef(oid) ~ 'type' and pg_get_constraintdef(oid) ~ 'ARRAY' loop
    if c.d !~ 'debate_closed_mvp' then
      def := regexp_replace(c.d, '\]\)\)+\s*$', '');
      def := regexp_replace(def, '^CHECK\s*\(+', '');
      execute format('alter table public.events drop constraint %I', c.conname);
      execute format('alter table public.events add constraint %I check (%s, %L::text, %L::text, %L::text, %L::text]))',
        c.conname, def, 'debate_closed_mvp', 'debate_closed', 'top10_entered', 'question_of_day');
    end if;
  end loop;
end $$;

-- question_of_day: the queue (20261202000200_queue.sql) promoting someone's question to a day tells its asker,
-- once per day (the events key), without changing the queue's own function. Payload {day, author_id, item_id, key}.
create or replace function verd_private.queue_promoted_event() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'promoted' and old.status is distinct from 'promoted' and new.promoted_for is not null then
    perform verd_private.emit_event(new.user_id, 'question_of_day', jsonb_build_object('day', new.promoted_for,
      'author_id', new.user_id, 'item_id', new.id, 'key', 'qotd:' || new.promoted_for));
  end if;
  return null;
end $$;
do $$
begin
  if to_regclass('public.queue_items') is not null then
    drop trigger if exists queue_promoted_event on public.queue_items;
    create trigger queue_promoted_event after update of status on public.queue_items
      for each row execute function verd_private.queue_promoted_event();
  end if;
end $$;

-- Scheduled jobs: one row per job per period, so running one twice changes nothing.
create table if not exists verd_private.job_runs (
  job     text not null,
  period  text not null,
  ran_at  timestamptz not null default now(),
  result  jsonb,
  primary key (job, period)
);
create table if not exists verd_private.job_log (
  id     bigint generated always as identity primary key,
  job    text not null,
  ran_at timestamptz not null default now(),
  ms     int,
  result jsonb
);
create index if not exists job_log_by_time on verd_private.job_log (ran_at);
-- Boards that are costly to work out (Top Debaters this week), kept for five minutes: the ranking job refreshes
-- them, and a board older than that is refreshed by the next person who opens it.
-- Everyone's place on this week's Top Debaters, from the same refresh, so "you're #N" costs one lookup.
create table if not exists verd_private.debater_standings (
  user_id uuid primary key,
  place   int not null,
  pts     int not null,
  minds   int not null,
  respect int not null
);
create table if not exists verd_private.board_cache (
  board       text primary key,
  period      text not null,
  qualifying  int not null,
  items       jsonb not null,
  computed_at timestamptz not null default now()
);

alter table public.debates               enable row level security;
alter table public.debate_votes          enable row level security;
alter table public.arguments             enable row level security;
alter table public.argument_votes        enable row level security;
alter table public.mind_changes          enable row level security;
alter table public.solutions             enable row level security;
alter table public.solution_votes        enable row level security;
alter table public.debate_reports        enable row level security;
alter table public.mutes                 enable row level security;
alter table public.debate_shares         enable row level security;
alter table public.leaderboard_snapshots enable row level security;
revoke all on public.debates, public.debate_votes, public.arguments, public.argument_votes, public.mind_changes,
  public.solutions, public.solution_votes, public.debate_reports, public.mutes, public.debate_shares,
  public.leaderboard_snapshots from public, anon, authenticated;
revoke all on verd_private.job_runs, verd_private.job_log, verd_private.board_cache, verd_private.debater_standings from public, anon, authenticated;
revoke all on sequence public.debates_id_seq, public.arguments_id_seq, public.solutions_id_seq, verd_private.job_log_id_seq
  from public, anon, authenticated;

-- ---------- Private helpers ----------

-- The ranking formula. debates-core.js rankScore is the same, number for number (tests/db-debates.test.mjs).
create or replace function verd_private.debate_score(weighted real, a real, b real, votes int, voters int, minds int,
                                                     args int, reports int, age_hours real, shares int)
returns real language sql immutable as $$
  with p as (
    select case when a + b > 0 then round((1 - 2 * abs(a / (a + b) - 0.5))::numeric, 4) else 0 end as split,
           round((1 + 0.15 * case when votes > 0 then least(3, minds * 100.0 / votes) else 0 end
                    + 0.1 * case when voters > 0 then least(1, args::numeric / voters) else 0 end
                    - case when votes > 0 then least(0.5, 2.0 * reports / votes) when reports > 0 then 0.5 else 0 end)::numeric, 4) as quality,
           round(power(0.5, greatest(0, age_hours) / 8.0)::numeric, 4) as decay,
           round((1 + least(0.1, 0.01 * greatest(0, shares)))::numeric, 4) as bonus
  )
  select round((log(1 + greatest(0, weighted)::numeric) * (0.6 + 0.4 * split) * quality * decay * bonus)::numeric, 4)::real from p
$$;

-- How much one account's vote counts: 0.3 under a day old, 1.0 normally, up to 1.2 after 60 clean days. The clean
-- days restart at a ban or at anything of theirs a moderator removed.
create or replace function verd_private.vote_weight(uid uuid) returns real
language sql stable security definer set search_path = public as $$
  with u as (
    select extract(epoch from now() - au.created_at) / 3600 as age_h,
           extract(epoch from now() - greatest(au.created_at,
             coalesce((select max(b.created_at) from public.bans b where b.user_id = uid), '-infinity'),
             coalesce((select max(p.reviewed_at) from public.posts p where p.user_id = uid and p.status = 'removed'), '-infinity'),
             coalesce((select max(x.created_at) from public.arguments x where x.user_id = uid and x.status = 'removed'), '-infinity'))) / 86400 as clean_d
      from auth.users au where au.id = uid
  )
  select coalesce((select case when age_h < 24 then 0.3
                               else round((1 + 0.2 * greatest(0, least(1, (clean_d - 7) / 53.0)))::numeric, 4) end from u), 0.3)::real
$$;

create or replace function verd_private.age_hours(uid uuid) returns real
language sql stable security definer set search_path = public as $$
  select coalesce((select extract(epoch from now() - u.created_at) / 3600 from auth.users u where u.id = uid), 0)::real
$$;

-- A hash of the network a request came from, for per-network limits. The address itself is never kept.
create or replace function verd_private.net_key() returns text
language sql stable as $$
  -- '' when the request names no address, so callers without one never share a network's limit.
  select case when ip = '' then '' else left(md5('verd-net:' || ip), 16) end
    from (select btrim(coalesce(split_part(
      coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb ->> 'x-forwarded-for', ',', 1), '')) as ip) x
$$;

-- Screening for topics, arguments and solutions. 'ok', 'review' (a moderator looks first) or 'block:<reason>'.
-- Slurs, contact info, links and the rest of blocked_terms come from verd_private.blocked; the extra lists are
-- the same as debates-core.js screen().
create or replace function verd_private.screen_text(t text, kind text) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  u text := verd_private.unleet(t);
  letters text := regexp_replace(coalesce(t, ''), '[^A-Za-z]', '', 'g');
  w text; n int;
begin
  if verd_private.blocked(t) then return 'block:blocked_terms'; end if;
  if t ~* '\m(kill|hurt|cut|harm)\s*(my|your)\s*sel(f|ves)\M' or t ~* '\msuicid' or t ~* '\mend (it|my life) all\M'
     or t ~* '\mwant(s|ed)? to die\M' or t ~* '\mself[\s-]?harm' then return 'block:self_harm'; end if;
  if t ~* '\m(i(''| a)?m|i will|ima|gonna)\s+(going to\s+)?(kill|shoot|stab|beat|hurt|find)\s+(you|u|him|her|them)\M'
     or t ~* '\myou(''re| are)? (dead|going to die)\M' or t ~* '\mbomb\M' or u ~* '\mbomb\M' then return 'block:threat'; end if;
  if t ~* '\m(sex|sexy|naked|nude|boobs?|dick|pussy|cock|cum|blowjob|horny|porn)\M'
     or u ~* '\m(sex|sexy|naked|nude|boobs?|dick|pussy|cock|cum|blowjob|horny|porn)\M' then return 'block:sexual'; end if;
  if t ~* '\m\d{1,5}\s+\w+\s+(st|street|ave|avenue|rd|road|blvd|lane|ln|dr|drive|ct|court)\M'
     or t ~ '\m\d{3}[-.\s]?\d{2}[-.\s]?\d{4}\M' or t ~* '[a-z0-9.+-]+@[a-z0-9-]+\.[a-z]{2,}' then return 'block:doxxing'; end if;
  if (char_length(letters) >= 12 and letters = upper(letters)) or t ~ '(.)\1{7,}' then return 'block:spam'; end if;
  for w, n in select x, count(*) from regexp_split_to_table(lower(coalesce(t, '')), '[^a-z'']+') x where char_length(x) > 2 group by x loop
    if n >= 5 then return 'block:spam'; end if;
  end loop;
  -- A private person (debates-core.js privatePerson): the clear cases are refused, the maybes wait for a moderator.
  if kind = 'topic' then
    if exists (select 1 from regexp_matches(t, '\m(?:my|our|his|her|their)\s+(?:teacher|coach|boss|ex|neighbou?r|classmate|cousin|sister|brother|mom|mum|dad|step\w*|friend|bf|gf|boyfriend|girlfriend|crush|roommate|principal|manager)\s+(?:mrs?\.?\s+|ms\.?\s+|miss\s+)?([a-z]+)', 'gi') m
                where m[1] ~ '^[A-Z][a-z]+$')
       or exists (select 1 from regexp_matches(t, '(^|.)\m([a-z]+)\s+(?:from|in|at)\s+(?:my|our)\s+(?:class|school|grade|team|work|office|street|building|church)\M', 'gi') m
                   where m[2] ~ '^[A-Z][a-z]+$' and m[1] <> '') then return 'block:private_person'; end if;
    if exists (select 1 from regexp_matches(t, '(^|.)\m([a-z]+)\s+(?:from|in|at)\s+(?:my|our)\s+(?:class|school|grade|team|work|office|street|building|church)\M', 'gi') m
                where m[2] ~ '^[A-Z][a-z]+$')
       or exists (select 1 from regexp_matches(t, '\m(?:is|are)\s+([a-z]+)\s+(?:ugly|fat|dumb|stupid|a loser|a slut|annoying|weird)\M', 'gi') m
                   where m[1] ~ '^[A-Z][a-z]+$') then return 'review'; end if;
  end if;
  if t ~* '\m(hate|stupid|idiots?|dumb|trash|garbage|losers?)\M' or t ~* '\m(all|every)\s+(men|women|boys|girls)\s+(are|is)\M' then return 'review'; end if;
  return 'ok';
end $$;

create or replace function verd_private.handle(uid uuid) returns text
language sql stable security definer set search_path = public as $$
  select p.username from public.profiles p where p.id = uid and verd_private.real(uid)
$$;

-- You don't see people you blocked or who blocked you, or people you muted.
create or replace function verd_private.unseen(viewer uuid, author uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select viewer is not null and author is not null and viewer <> author and (
    verd_private.blocked_either(viewer, author)
    or exists (select 1 from public.mutes m where m.muter = viewer and m.muted = author))
$$;

create or replace function verd_private.debates_open() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(verd_private.cfg('debates_on'), 0) = 1
$$;

create or replace function verd_private.debate_hidden(d public.debates) returns boolean
language sql stable as $$
  select d.reports >= coalesce(verd_private.cfg('debate_hide_at'), 3) and d.kept_at is null
$$;

-- How many arguments and solutions someone wrote in the last hour, and from their network.
create or replace function verd_private.writes_last_hour(uid uuid, nk text) returns table (mine int, network int)
language sql stable security definer set search_path = public as $$
  select ((select count(*) from public.arguments a where a.user_id = uid and a.created_at > now() - interval '1 hour')
        + (select count(*) from public.solutions s where s.user_id = uid and s.created_at > now() - interval '1 hour'))::int,
         ((select count(*) from public.arguments a where a.net = nk and nk <> '' and a.created_at > now() - interval '1 hour'))::int
$$;

-- The pile-on guard: at least pile_new_accounts accounts under a day old wrote arguments on one side of this
-- debate in the last pile_minutes.
create or replace function verd_private.piling(did bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select max(n) from (
    select count(*) as n from public.arguments a join auth.users u on u.id = a.user_id
     where a.debate_id = did and a.created_at > now() - make_interval(mins => verd_private.cfg('pile_minutes'))
       and u.created_at > now() - interval '24 hours'
     group by a.side) s), 0) >= verd_private.cfg('pile_new_accounts')
$$;

-- One argument in JSON, for whoever is looking.
create or replace function verd_private.arg_json(a public.arguments, viewer uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', a.id, 'side', a.side, 'body', a.body, 'votes', a.votes, 'votes_other', a.votes_other,
    'votes_same', a.votes - a.votes_other, 'minds_changed', a.minds_changed, 'by', verd_private.handle(a.user_id),
    'mine', a.user_id = viewer, 'status', a.status, 'created_at', verd_private.ms(a.created_at),
    'edited', a.edited_at is not null,
    'upvoted', viewer is not null and exists (select 1 from public.argument_votes v where v.argument_id = a.id and v.user_id = viewer),
    'changed_me', viewer is not null and exists (select 1 from public.mind_changes m where m.argument_id = a.id and m.user_id = viewer))
$$;

-- A debate's live numbers: unique accounts on each side (held votes left out), arguments, minds changed.
create or replace function verd_private.debate_counts(did bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'a', v.a, 'b', v.b,
    'args', (select count(*) from public.arguments x where x.debate_id = did and x.status = 'live'
               and (x.reports < verd_private.cfg('debate_hide_at') or x.kept_at is not null)),
    'solutions', (select count(*) from public.solutions s where s.debate_id = did and s.status = 'live' and s.merged_into is null),
    'minds', (select count(*) from public.mind_changes m where m.debate_id = did),
    'recent', v.recent)
  from (select count(*) filter (where x.side = 0) as a, count(*) filter (where x.side = 1) as b,
               count(*) filter (where x.created_at > now() - interval '10 minutes') as recent
          from public.debate_votes x where x.debate_id = did and not x.held) v
$$;

create or replace function verd_private.debate_card(d public.debates, viewer uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', d.id, 'kind', d.kind, 'title', d.title, 'side_a', d.side_a, 'side_b', d.side_b,
    'topic', d.topic, 'status', d.status, 'by', case when d.author_id is not null then verd_private.handle(d.author_id) end, 'verd', d.author_id is null,
    'mine', d.author_id = viewer, 'opens_at', verd_private.ms(d.opens_at), 'closes_at', verd_private.ms(d.closes_at),
    'rank', d.rank_now, 'rank_prev', d.rank_prev, 'spark', coalesce(d.rank_snapshot, '[]'::jsonb), 'heat', d.heat,
    'crowned_on', d.crowned_on, 'counts', verd_private.debate_counts(d.id),
    'my_side', (select v.side from public.debate_votes v where v.debate_id = d.id and v.user_id = viewer),
    'verdict', d.verdict)
$$;

-- Debates anyone may see: open or closed, not hidden by reports, not from someone you can't see. Your own
-- debate waiting for review shows to you.
create or replace function verd_private.debate_visible(d public.debates, viewer uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select (d.status in ('open', 'closed') and not verd_private.debate_hidden(d) and not verd_private.unseen(viewer, d.author_id))
      or (d.status = 'review' and d.author_id = viewer)
$$;

-- ---------- Scheduled jobs ----------
-- Each is safe to run any number of times. verd_private.tick runs whichever are due; pg_cron calls it every
-- minute where pg_cron is installed, and the feed calls it too (at most once a minute), so the jobs keep running
-- even on a database without pg_cron.

-- Rankings: every open debate's score from the formula, then ranks, movement and the sparkline.
-- Top Debaters this week (Monday to Sunday, Pacific): 3 points per mind changed plus Respect, as debater_points.
create or replace function verd_private.refresh_debaters_board() returns void
language plpgsql security definer set search_path = public as $$
declare wk_start timestamptz := (date_trunc('week', (now() at time zone 'America/Los_Angeles'))) at time zone 'America/Los_Angeles';
begin
  if not pg_try_advisory_xact_lock(hashtext('verd debaters board')) then return; end if;
  -- Places count only people with an @name (the ones the board can show).
  delete from verd_private.debater_standings;
  insert into verd_private.debater_standings (user_id, place, pts, minds, respect)
  select x.uid, row_number() over (order by x.pts desc, x.minds desc, x.uid), x.pts, x.minds, x.respect
    from verd_private.debater_points(wk_start, now()) x where x.pts > 0 and verd_private.handle(x.uid) is not null;
  insert into verd_private.board_cache (board, period, qualifying, items, computed_at)
  select 'debaters', to_char(verd_private.today(), 'IYYY-"W"IW'), (select count(*) from verd_private.debater_standings),
    coalesce((select jsonb_agg(jsonb_build_object('rank', st.place, 'uid', st.user_id, 'minds', st.minds, 'respect', st.respect, 'points', st.pts) order by st.place)
                from verd_private.debater_standings st where st.place <= 10), '[]'::jsonb), now()
  on conflict (board) do update set period = excluded.period, qualifying = excluded.qualifying, items = excluded.items, computed_at = excluded.computed_at;
end $$;

create or replace function verd_private.job_refresh_ranks() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t0 timestamptz := clock_timestamp();
  day_start timestamptz := verd_private.next_day_at(now()) - interval '24 hours';
  n int := 0; qb jsonb;
begin
  with agg as (
    select d.id,
      coalesce((select sum(v.weight) from public.debate_votes v where v.debate_id = d.id and not v.held and v.user_id is distinct from d.author_id), 0)::real as weighted,
      coalesce((select sum(v.weight) from public.debate_votes v where v.debate_id = d.id and not v.held and v.side = 0 and v.user_id is distinct from d.author_id), 0)::real as a,
      coalesce((select sum(v.weight) from public.debate_votes v where v.debate_id = d.id and not v.held and v.side = 1 and v.user_id is distinct from d.author_id), 0)::real as b,
      (select count(*) from public.debate_votes v where v.debate_id = d.id and not v.held and v.user_id is distinct from d.author_id)::int as votes,
      (select count(*) from public.mind_changes m where m.debate_id = d.id)::int as minds,
      ((select count(*) from public.arguments x where x.debate_id = d.id and x.status = 'live')
       + (select count(*) from public.solutions s where s.debate_id = d.id and s.status = 'live'))::int as args,
      (select count(*) from public.debate_reports r where r.item_id = d.id and r.kind = 'debate')::int as reports,
      (extract(epoch from now() - greatest(d.opens_at, day_start)) / 3600)::real as age_h,
      (select count(*) from public.debate_shares s where s.debate_id = d.id)::int as shares
    from public.debates d where d.status = 'open' and d.kind <> 'fixit' and not verd_private.debate_hidden(d)
  ), fix as (
    -- Fix-it threads: people vote on solutions, so the "sides" are the two leading solutions.
    select d.id,
      coalesce((select sum(w) from (select max(sv.weight) w from public.solution_votes sv join public.solutions s on s.id = sv.solution_id
                 where s.debate_id = d.id and s.status = 'live' and sv.user_id is distinct from d.author_id group by sv.user_id) x), 0)::real as weighted,
      coalesce((select s.votes from public.solutions s where s.debate_id = d.id and s.status = 'live' and s.merged_into is null order by s.votes desc, s.id limit 1), 0)::real as a,
      coalesce((select s.votes from public.solutions s where s.debate_id = d.id and s.status = 'live' and s.merged_into is null order by s.votes desc, s.id offset 1 limit 1), 0)::real as b,
      (select count(distinct sv.user_id) from public.solution_votes sv join public.solutions s on s.id = sv.solution_id where s.debate_id = d.id)::int as votes,
      0 as minds,
      (select count(*) from public.solutions s where s.debate_id = d.id and s.status = 'live')::int as args,
      (select count(*) from public.debate_reports r where r.item_id = d.id and r.kind = 'debate')::int as reports,
      (extract(epoch from now() - greatest(d.opens_at, day_start)) / 3600)::real as age_h,
      (select count(*) from public.debate_shares s where s.debate_id = d.id)::int as shares
    from public.debates d where d.status = 'open' and d.kind = 'fixit' and not verd_private.debate_hidden(d)
  ), scored as (
    select x.id, x.votes, verd_private.debate_score(x.weighted, x.a, x.b, x.votes, x.votes, x.minds, x.args, x.reports, x.age_h, x.shares) as s
      from (select * from agg union all select * from fix) x
  ), ranked as (
    select s.id, s.s, case when s.votes > 0 then row_number() over (order by (s.votes > 0) desc, s.s desc, d.opens_at, d.id) end as r
      from scored s join public.debates d on d.id = s.id
  )
  update public.debates d set score = r.s, rank_prev = d.rank_now, rank_now = r.r,
    rank_snapshot = (select coalesce(jsonb_agg(e), '[]'::jsonb) from (
        select e from jsonb_array_elements(coalesce(d.rank_snapshot, '[]'::jsonb)) e
        union all select jsonb_build_object('r', r.r, 's', r.s, 't', verd_private.ms(now()))
        offset greatest(0, jsonb_array_length(coalesce(d.rank_snapshot, '[]'::jsonb)) + 1 - 12)) z),
    heat = (select (c ->> 'recent')::int >= 8
              and (c ->> 'recent')::int >= 3 * greatest(1, ((c ->> 'a')::int + (c ->> 'b')::int - (c ->> 'recent')::int)
                    / greatest(1, extract(epoch from now() - d.opens_at) / 600 - 1))
             from verd_private.debate_counts(d.id) c)
    from ranked r where r.id = d.id;
  get diagnostics n = row_count;
  -- Entering the Top 10 (once the board is real: 10 ranked debates) tells the author, once per debate.
  if (select count(*) from public.debates where status = 'open' and rank_now is not null) >= 10 then
    perform verd_private.emit_event(d.author_id, 'top10_entered', jsonb_build_object('kind', 'debate', 'item_id', d.id, 'author_id', d.author_id, 'rank', d.rank_now, 'key', 'top10:debate:' || d.id))
       from public.debates d where d.status = 'open' and d.rank_now <= 10 and (d.rank_prev is null or d.rank_prev > 10) and d.author_id is not null;
  end if;
  -- Debates that left the open list keep their last rank in their verdict; clear the live numbers.
  update public.debates set rank_now = null, heat = false where status <> 'open' and rank_now is not null;
  -- The same for the Top 10 Questions (the queue): "Your question just entered the Top 10", once per question.
  qb := verd_private.questions_board(null);
  if (qb ->> 'ready')::boolean then
    perform verd_private.emit_event(q.user_id, 'top10_entered', jsonb_build_object('kind', 'question', 'item_id', q.id, 'author_id', q.user_id,
        'rank', (x ->> 'rank')::int, 'key', 'top10:question:' || q.id))
       from jsonb_array_elements(qb -> 'items') x join public.queue_items q on q.id = (x ->> 'id')::bigint;
  end if;
  perform verd_private.refresh_debaters_board();
  insert into verd_private.job_log (job, ms, result) values ('refresh_ranks', extract(epoch from clock_timestamp() - t0) * 1000, jsonb_build_object('ranked', n));
  return jsonb_build_object('ranked', n);
end $$;

-- The verdict of one debate, computed once when it closes: split, minds changed, top 3 arguments, MVP. The same
-- rules as debates-core.js verdictOf.
create or replace function verd_private.compute_verdict(did bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  d public.debates;
  a int; b int; total int; minds int;
  top jsonb := '[]'::jsonb; picked bigint[] := '{}'; per int[] := array[0, 0];
  x record; mvp record; best jsonb;
begin
  select * into d from public.debates where id = did;
  select count(*) filter (where side = 0 and not held), count(*) filter (where side = 1 and not held) into a, b from public.debate_votes where debate_id = did;
  total := a + b;
  select count(*) into minds from public.mind_changes where debate_id = did;
  for x in select * from public.arguments where debate_id = did and status = 'live' and (reports < verd_private.cfg('debate_hide_at') or kept_at is not null)
             order by votes desc, minds_changed desc, created_at loop
    exit when cardinality(picked) = 3;
    if per[x.side + 1] = 2 and exists (select 1 from public.arguments y where y.debate_id = did and y.status = 'live' and y.side <> x.side and not (y.id = any (picked))) then continue; end if;
    picked := picked || x.id; per[x.side + 1] := per[x.side + 1] + 1;
  end loop;
  for x in select * from public.arguments where debate_id = did and status = 'live' and not (id = any (picked)) order by votes desc, minds_changed desc, created_at loop
    exit when cardinality(picked) = 3; picked := picked || x.id;
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'side', g.side, 'body', g.body, 'votes', g.votes, 'minds_changed', g.minds_changed, 'by', verd_private.handle(g.user_id))
         order by array_position(picked, g.id)), '[]'::jsonb) into top from public.arguments g where g.id = any (picked);
  select user_id, sum(minds_changed) as m, sum(votes) as v, min(created_at) as f into mvp from public.arguments
   where debate_id = did and status = 'live' group by user_id order by 2 desc, 3 desc, 4 limit 1;
  if d.kind = 'fixit' then
    select jsonb_build_object('id', s.id, 'body', s.body, 'votes', s.votes, 'by', verd_private.handle(s.user_id), 'notes', s.notes) into best
      from public.solutions s where s.debate_id = did and s.status = 'live' and s.merged_into is null and s.votes > 0 order by s.votes desc, s.created_at limit 1;
  end if;
  return jsonb_build_object('a', a, 'b', b, 'total', total,
    'pa', case when total > 0 then round(a * 100.0 / total) else 0 end, 'pb', case when total > 0 then 100 - round(a * 100.0 / total) else 0 end,
    'winner', case when total = 0 then null when a = b then 'tie' when a > b then '0' else '1' end,
    'minds', minds, 'top', top, 'rank', d.rank_now,
    'mvp', case when mvp.user_id is not null and (mvp.m > 0 or mvp.v > 0) then jsonb_build_object('by', verd_private.handle(mvp.user_id), 'minds', mvp.m, 'votes', mvp.v) end,
    'mvp_user', mvp.user_id,
    'best', best);
end $$;

-- Closes every debate whose 24 hours are up: verdict, Best fix crown, the MVP's event, one recap event.
create or replace function verd_private.job_close_debates() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t0 timestamptz := clock_timestamp(); d record; v jsonb; n int := 0;
begin
  for d in select id from public.debates where status = 'open' and closes_at <= now() order by closes_at for update skip locked loop
    v := verd_private.compute_verdict(d.id);
    update public.debates set status = 'closed', verdict = v - 'mvp_user',
      best_solution = nullif(v -> 'best' ->> 'id', '')::bigint where id = d.id and status = 'open';
    if v ->> 'mvp_user' is not null then
      perform verd_private.emit_event((v ->> 'mvp_user')::uuid, 'debate_closed_mvp',
        jsonb_build_object('debate_id', d.id, 'user_id', v ->> 'mvp_user', 'minds', (v -> 'mvp' ->> 'minds')::int, 'votes', (v -> 'mvp' ->> 'votes')::int, 'crowned', false));
    end if;
    -- The recap: one event for the debate's author (the rewards side sends recaps to whoever took part).
    perform verd_private.emit_event((select x.author_id from public.debates x where x.id = d.id), 'debate_closed',
      jsonb_build_object('debate_id', d.id, 'total', (v ->> 'total')::int, 'minds', (v ->> 'minds')::int));
    n := n + 1;
  end loop;
  insert into verd_private.job_log (job, ms, result) values ('close_debates', extract(epoch from clock_timestamp() - t0) * 1000, jsonb_build_object('closed', n));
  return jsonb_build_object('closed', n);
end $$;

-- Day close for day dd: crown the Debate of the Day (the #1 of the day's last ranking, with enough people),
-- snapshot the Top 10 boards. Once per day: a second run returns what the first did.
create or replace function verd_private.job_day_close(dd date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t0 timestamptz := clock_timestamp(); done jsonb; crown bigint; mvp jsonb; r jsonb; n int := 0;
  day_end timestamptz := verd_private.next_day_at((dd::timestamp + interval '12 hours') at time zone 'America/Los_Angeles');
begin
  select result into done from verd_private.job_runs where job = 'day_close' and period = dd::text;
  if found then return done; end if;
  perform pg_advisory_xact_lock(hashtext('verd day close'), hashtext(dd::text));
  select result into done from verd_private.job_runs where job = 'day_close' and period = dd::text;
  if found then return done; end if;
  -- The day's last ranking: debates open at some point that day, by the best score they had.
  insert into public.leaderboard_snapshots (board, period, rank, item_id, user_id, score, detail)
  select 'debates', dd::text, row_number() over (order by d.score desc, d.opens_at, d.id), d.id, d.author_id, d.score,
         jsonb_build_object('title', d.title, 'kind', d.kind)
    from public.debates d
   where d.opens_at < day_end and d.closes_at > day_end - interval '24 hours' and d.status in ('open', 'closed')
     and not verd_private.debate_hidden(d) and d.score > 0
   order by d.score desc, d.opens_at, d.id limit 10
  on conflict do nothing;
  get diagnostics n = row_count;
  select s.item_id into crown from public.leaderboard_snapshots s join public.debates d on d.id = s.item_id
   where s.board = 'debates' and s.period = dd::text and s.rank = 1 and d.crowned_on is null
     and (select count(*) from public.debate_votes v where v.debate_id = d.id and not v.held)
       + (select count(distinct sv.user_id) from public.solution_votes sv join public.solutions so on so.id = sv.solution_id where so.debate_id = d.id)
       >= verd_private.cfg('crown_min_voters');
  if crown is not null then
    update public.debates set crowned_on = dd where id = crown and crowned_on is null;
    mvp := verd_private.compute_verdict(crown);
    if mvp ->> 'mvp_user' is not null then
      perform verd_private.emit_event((mvp ->> 'mvp_user')::uuid, 'debate_closed_mvp',
        jsonb_build_object('debate_id', crown, 'user_id', mvp ->> 'mvp_user', 'minds', (mvp -> 'mvp' ->> 'minds')::int, 'votes', (mvp -> 'mvp' ->> 'votes')::int, 'crowned', true, 'day', dd));
    end if;
  end if;
  r := jsonb_build_object('day', dd, 'snapshot', n, 'crowned', crown);
  insert into verd_private.job_runs (job, period, result) values ('day_close', dd::text, r);
  insert into verd_private.job_log (job, ms, result) values ('day_close', extract(epoch from clock_timestamp() - t0) * 1000, r);
  return r;
end $$;

-- Top Debaters of week wk (an ISO week, '2026-W49'), by minds changed and Respect, never raw votes. Once per week.
create or replace function verd_private.job_weekly(wk text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  t0 timestamptz := clock_timestamp(); done jsonb; r jsonb; n int;
  w_start timestamptz := (to_date(wk, 'IYYY-"W"IW')::timestamp) at time zone 'America/Los_Angeles';
  w_end timestamptz := w_start + interval '7 days';
begin
  select result into done from verd_private.job_runs where job = 'weekly' and period = wk;
  if found then return done; end if;
  perform pg_advisory_xact_lock(hashtext('verd weekly'), hashtext(wk));
  select result into done from verd_private.job_runs where job = 'weekly' and period = wk;
  if found then return done; end if;
  insert into public.leaderboard_snapshots (board, period, rank, user_id, score, detail)
  select 'debaters', wk, row_number() over (order by p.pts desc, p.minds desc, p.uid), p.uid, p.pts,
         jsonb_build_object('minds', p.minds, 'respect', p.respect)
    from verd_private.debater_points(w_start, w_end) p where p.pts > 0
   order by p.pts desc, p.minds desc, p.uid limit 10
  on conflict do nothing;
  get diagnostics n = row_count;
  r := jsonb_build_object('week', wk, 'snapshot', n);
  insert into verd_private.job_runs (job, period, result) values ('weekly', wk, r);
  insert into verd_private.job_log (job, ms, result) values ('weekly', extract(epoch from clock_timestamp() - t0) * 1000, r);
  return r;
end $$;

-- Minds changed (by your arguments) and Respect (upvotes you gave the other side, at most respect_per_day a day)
-- in a window. points = 3 × minds + respect, the same as debates-core.js tierPoints.
create or replace function verd_private.debater_points(t_from timestamptz, t_to timestamptz)
returns table (uid uuid, minds int, respect int, pts int)
language sql stable security definer set search_path = public as $$
  with m as (
    select a.user_id as uid, count(*)::int as minds from public.mind_changes mc join public.arguments a on a.id = mc.argument_id
     where mc.created_at >= t_from and mc.created_at < t_to and a.status = 'live' group by a.user_id
  ), r as (
    select user_id as uid, sum(least(n, verd_private.cfg('respect_per_day')))::int as respect from (
      select v.user_id, verd_private.day_of(v.created_at) d, count(*) n from public.argument_votes v
       where v.other and v.created_at >= t_from and v.created_at < t_to group by 1, 2) x group by user_id
  )
  select coalesce(m.uid, r.uid), coalesce(m.minds, 0), coalesce(r.respect, 0), 3 * coalesce(m.minds, 0) + coalesce(r.respect, 0)
    from m full join r on r.uid = m.uid
   where not verd_private.banned(coalesce(m.uid, r.uid))
$$;

-- The same for one person, using their own rows only (the "my debater" card).
create or replace function verd_private.debater_points_of(who uuid, t_from timestamptz, t_to timestamptz)
returns table (minds int, respect int, pts int)
language sql stable security definer set search_path = public as $$
  with m as (select count(*)::int as n from public.arguments a join public.mind_changes mc on mc.argument_id = a.id
              where a.user_id = who and a.status = 'live' and mc.created_at >= t_from and mc.created_at < t_to),
       r as (select coalesce(sum(least(x.n, verd_private.cfg('respect_per_day'))), 0)::int as n from (
              select verd_private.day_of(v.created_at), count(*) as n from public.argument_votes v
               where v.user_id = who and v.other and v.created_at >= t_from and v.created_at < t_to group by 1) x)
  select m.n, r.n, 3 * m.n + r.n from m, r where not verd_private.banned(who)
$$;

-- Anti-gaming: votes held in a burst are counted once their accounts are a day old and not banned. Arguments by
-- banned accounts leave the rankings. Nothing is deleted: suspicious items are flagged for a moderator.
create or replace function verd_private.job_antigaming() returns jsonb
language plpgsql security definer set search_path = public as $$
declare t0 timestamptz := clock_timestamp(); released int; r jsonb;
begin
  update public.debate_votes v set held = false, weight = verd_private.vote_weight(v.user_id)
   where v.held and exists (select 1 from auth.users u where u.id = v.user_id and u.created_at < now() - interval '24 hours')
     and not verd_private.banned(v.user_id);
  get diagnostics released = row_count;
  r := jsonb_build_object('released', released, 'still_held', (select count(*) from public.debate_votes where held));
  insert into verd_private.job_log (job, ms, result) values ('antigaming', extract(epoch from clock_timestamp() - t0) * 1000, r);
  return r;
end $$;

-- Runs whatever is due. Rankings every 5 minutes, closing and anti-gaming every minute, day close once the
-- Pacific day has turned, the weekly board once the week has. Any number of callers at once: one does the work.
create or replace function verd_private.tick() returns jsonb
language plpgsql security definer set search_path = public as $$
declare out jsonb := '{}'::jsonb; last timestamptz; yday date := verd_private.today() - 1; wk text;
begin
  if not pg_try_advisory_xact_lock(hashtext('verd tick')) then return '{"busy":true}'; end if;
  out := out || jsonb_build_object('close', verd_private.job_close_debates(), 'antigaming', verd_private.job_antigaming());
  -- Scheduled debates (the seeds) open when their time comes.
  update public.debates set status = 'open' where status = 'scheduled' and opens_at <= now();
  select max(ran_at) into last from verd_private.job_log where job = 'refresh_ranks';
  if last is null or last < now() - interval '5 minutes' then out := out || jsonb_build_object('ranks', verd_private.job_refresh_ranks()); end if;
  out := out || jsonb_build_object('day_close', verd_private.job_day_close(yday));
  wk := to_char(verd_private.today() - 7, 'IYYY-"W"IW');   -- last week, once it's over
  out := out || jsonb_build_object('weekly', verd_private.job_weekly(wk));
  delete from verd_private.job_log where ran_at < now() - interval '14 days';
  return out;
end $$;

-- The app's calls run the jobs when they're due, at most once a minute, so nothing waits on pg_cron.
create or replace function verd_private.maybe_tick() returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from verd_private.job_log where job = 'close_debates' and ran_at > now() - interval '1 minute') then
    perform verd_private.tick();
  end if;
end $$;

-- pg_cron, where the database has it (Supabase: Database > Extensions > pg_cron). Without it the app's own calls
-- keep the jobs going.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron;
      perform cron.unschedule(jobid) from cron.job where jobname = 'verd-debates-tick';
      perform cron.schedule('verd-debates-tick', '* * * * *', 'select verd_private.tick()');
    exception when others then
      raise notice 'pg_cron not scheduled (%): the app''s own calls will run the debate jobs', sqlerrm;
    end;
  end if;
end $$;

-- ---------- Moving old feed posts over ----------
-- Public posts that weren't turned down become debates, with every vote kept: a post with its own two answers
-- (a would-you-rather) becomes a Versus, a yes/no one becomes a Debate (Yes is For). Friends posts never move:
-- they're private. The posts themselves stay where they are. "USA is the best Country" becomes a neutral question.
-- They come in closed if they're older than a day, with their verdict.
insert into public.debates (kind, title, side_a, side_b, topic, author_id, status, opens_at, closes_at, from_post, created_at)
select case when p.opt_a is not null then 'versus' else 'debate' end,
       case when p.body ~* '^\s*(the\s+)?(usa|us|united states|america)\s+is\s+the\s+best\s+country' then 'Is the USA the best country to live in?'
            else left(case when char_length(btrim(p.body)) < 8 then btrim(p.body) || ' — yes or no?' else btrim(p.body) end, 120) end,
       coalesce(left(p.opt_a, 40), 'For'), coalesce(left(p.opt_b, 40), 'Against'), 'takes', p.user_id,
       case when p.created_at < now() - interval '24 hours' then 'closed' else 'open' end,
       p.created_at, p.created_at + interval '24 hours', p.id, p.created_at
  from public.posts p
 where p.scope <> 'friends' and p.status = 'approved' and p.photos = 0
   and not verd_private.hidden('post', p.id, p.kept_at)
on conflict (from_post) do nothing;

insert into public.debate_votes (debate_id, user_id, side, first_side, weight, created_at)
select d.id, v.user_id, case when v.v = 1 then 0 else 1 end, case when v.v = 1 then 0 else 1 end, 1, v.created_at
  from public.post_votes v join public.debates d on d.from_post = v.post_id
on conflict (debate_id, user_id) do nothing;

update public.debates d set verdict = verd_private.compute_verdict(d.id) - 'mvp_user'
 where d.from_post is not null and d.status = 'closed' and d.verdict is null;

-- ---------- What the app may call ----------

-- The feed. f: hot (by score), new, top (ranked today), rising (climbed most since the last refresh), fixit,
-- versus, closed. Returns up to lim cards.
create or replace function public.debates_feed(f text default 'hot', lim int default 30)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare viewer uuid := auth.uid(); out jsonb; hide int := coalesce(verd_private.cfg('debate_hide_at'), 3);
begin
  if not verd_private.debates_open() then return jsonb_build_object('off', true, 'items', '[]'::jsonb); end if;
  perform verd_private.maybe_tick();
  lim := least(greatest(coalesce(lim, 30), 1), 60);
  -- The page is picked first (ordered, limited), then only those cards are built.
  select coalesce(jsonb_agg(verd_private.debate_card(p.d, viewer) order by p.n), '[]'::jsonb) into out from (
  select d, row_number() over (order by o.k1 desc, o.k2 desc, o.k3 desc) as n
    from public.debates d
    cross join lateral (select
      case f when 'new' then extract(epoch from d.opens_at)
             when 'top' then -coalesce(d.rank_now, 100000)
             when 'rising' then coalesce(d.rank_prev, 100) - coalesce(d.rank_now, 100)
             when 'closed' then extract(epoch from d.closes_at)
             else d.score end as k1,
      -- Ties break the way the ranks do (older first, then lower id), so the feed and the #s agree.
      case f when 'rising' then d.score when 'new' then extract(epoch from d.opens_at) when 'closed' then extract(epoch from d.opens_at)
             else -extract(epoch from d.opens_at) end as k2,
      case when f in ('new', 'closed') then d.id else -d.id end as k3) o
   -- debate_visible, written out so it's cheap on every row.
   where ((d.status in ('open', 'closed') and (d.reports < hide or d.kept_at is not null)
           and (viewer is null or d.author_id is null or not verd_private.unseen(viewer, d.author_id)))
          or (d.status = 'review' and d.author_id = viewer))
     and case f when 'closed' then d.status = 'closed'
                when 'fixit' then d.kind = 'fixit' and d.status in ('open', 'review')
                when 'versus' then d.kind = 'versus' and d.status in ('open', 'review')
                when 'top' then d.status = 'open' and d.rank_now is not null
                when 'rising' then d.status = 'open' and d.rank_now is not null and d.rank_prev is not null and d.rank_prev > d.rank_now
                else d.status in ('open', 'review') end
   order by o.k1 desc, o.k2 desc, o.k3 desc
   limit lim) p;
  return jsonb_build_object('items', out, 'open', (select count(*) from public.debates d where d.status = 'open' and not verd_private.debate_hidden(d)),
    'ranked', (select count(*) from public.debates d where d.status = 'open' and d.rank_now is not null),
    'board_ready', (select count(*) from public.debates d where d.status = 'open' and d.rank_now is not null) >= 10);
end $$;

-- One debate with its arguments (both sides), solutions, your side and what you did.
create or replace function public.get_debate(did bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare viewer uuid := auth.uid(); d public.debates; out jsonb; hide int := verd_private.cfg('debate_hide_at');
begin
  perform verd_private.maybe_tick();
  select * into d from public.debates where id = did;
  if not found or not verd_private.debate_visible(d, viewer) then return null; end if;
  out := verd_private.debate_card(d, viewer);
  out := out || jsonb_build_object(
    'arguments', (select coalesce(jsonb_agg(verd_private.arg_json(a, viewer) order by a.votes desc, a.minds_changed desc, a.created_at), '[]'::jsonb)
                    from public.arguments a where a.debate_id = did
                     and ((a.status = 'live' and (a.reports < hide or a.kept_at is not null)) or a.user_id = viewer)
                     and not verd_private.unseen(viewer, a.user_id)),
    'solutions', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'body', s.body, 'votes', s.votes, 'by', verd_private.handle(s.user_id),
                     'mine', s.user_id = viewer, 'status', s.status, 'notes', s.notes, 'best', s.id = d.best_solution,
                     'voted', viewer is not null and exists (select 1 from public.solution_votes v where v.solution_id = s.id and v.user_id = viewer),
                     'merged', (select count(*) from public.solutions m where m.merged_into = s.id))
                     order by (s.id = d.best_solution) desc, s.votes desc, s.created_at), '[]'::jsonb)
                    from public.solutions s where s.debate_id = did and s.merged_into is null
                     and ((s.status = 'live' and (s.reports < hide or s.kept_at is not null)) or s.user_id = viewer)
                     and not verd_private.unseen(viewer, s.user_id)),
    'my_change', (select jsonb_build_object('argument_id', m.argument_id, 'from_side', m.from_side) from public.mind_changes m where m.debate_id = did and m.user_id = viewer),
    'slow', d.status = 'open' and verd_private.piling(did),
    'can_merge', viewer is not null and (d.author_id = viewer or verd_private.is_mod(viewer)),
    'is_mod', viewer is not null and verd_private.is_mod(viewer));
  return out;
end $$;

-- The same for a page anyone can open without an account (share pages, the verdict page): no "mine", nothing
-- waiting for review, nothing private.
create or replace function public.get_debate_public(did bigint)
returns jsonb
language sql security definer set search_path = public as $$
  select case when d.status in ('open', 'closed') and not verd_private.debate_hidden(d) then
    jsonb_build_object('id', d.id, 'kind', d.kind, 'title', d.title, 'side_a', d.side_a, 'side_b', d.side_b, 'status', d.status,
      'by', verd_private.handle(d.author_id), 'closes_at', verd_private.ms(d.closes_at), 'rank', d.rank_now, 'crowned_on', d.crowned_on,
      'counts', verd_private.debate_counts(d.id), 'verdict', d.verdict,
      'top', (select coalesce(jsonb_agg(jsonb_build_object('side', a.side, 'body', a.body, 'votes', a.votes, 'minds_changed', a.minds_changed) order by a.votes desc, a.created_at), '[]'::jsonb)
                from (select * from public.arguments a where a.debate_id = d.id and a.status = 'live' and (a.reports < verd_private.cfg('debate_hide_at') or a.kept_at is not null)
                       order by a.votes desc, a.created_at limit 3) a))
  end from public.debates d where d.id = did
$$;

-- Start a debate, a Fix-it or a Versus. Screened first: blocked text is refused with the reason, borderline text
-- waits for a moderator, and topics about a private person are refused.
create or replace function public.start_debate(kind text, title text, side_a text default null, side_b text default null, topic text default 'takes')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid(); why text := verd_private.cannot_write(auth.uid());
  t text := btrim(regexp_replace(coalesce(title, ''), '\s+', ' ', 'g'));
  a text := nullif(btrim(regexp_replace(coalesce(side_a, ''), '\s+', ' ', 'g')), '');
  b text := nullif(btrim(regexp_replace(coalesce(side_b, ''), '\s+', ' ', 'g')), '');
  s text; st text := 'open'; today_n int; new_id bigint;
begin
  if not verd_private.debates_open() then raise exception 'debates are closed' using errcode = '42501'; end if;
  if why is not null then raise exception '%', why using errcode = '42501'; end if;
  if kind not in ('debate', 'fixit', 'versus') then raise exception 'bad kind' using errcode = '22023'; end if;
  if char_length(t) < 8 or char_length(t) > 120 then raise exception 'titles are 8 to 120 characters' using errcode = '22023'; end if;
  if kind = 'debate' then a := coalesce(a, 'For'); b := coalesce(b, 'Against'); end if;
  if kind = 'fixit' then a := null; b := null;
  elsif a is null or b is null or lower(a) = lower(b) or char_length(a) > 40 or char_length(b) > 40 then
    raise exception 'give two different sides, up to 40 characters each' using errcode = '22023';
  end if;
  if topic is null or topic !~ '^[a-z]{2,12}$' then topic := 'takes'; end if;
  perform pg_advisory_xact_lock(hashtext('verd debates'), hashtext(uid::text));
  select count(*) into today_n from public.debates x where x.author_id = uid and x.created_at > now() - interval '24 hours';
  if today_n >= (case when verd_private.age_hours(uid) < 24 then verd_private.cfg('debates_per_day_new') else verd_private.cfg('debates_per_day') end) then
    raise exception 'that''s your limit of new debates for today' using errcode = '22023';
  end if;
  s := verd_private.screen_text(t || ' ' || coalesce(a, '') || ' ' || coalesce(b, ''), 'topic');
  if s like 'block:%' then
    insert into public.debates (kind, title, side_a, side_b, topic, author_id, status, why) values (kind, t, a, b, topic, uid, 'rejected', substr(s, 7));
    return jsonb_build_object('status', 'rejected', 'why', substr(s, 7));
  end if;
  if s = 'review' then st := 'review'; end if;
  insert into public.debates (kind, title, side_a, side_b, topic, author_id, status, why, opens_at, closes_at)
  values (kind, t, a, b, topic, uid, st, case when st = 'review' then 'borderline' end, now(), now() + make_interval(hours => verd_private.cfg('debate_hours')))
  returning id into new_id;
  return jsonb_build_object('id', new_id, 'status', st);
end $$;

-- Pick a side (or switch it before you've written an argument). The account's weight is kept with the vote;
-- in a burst of new accounts it's held for the anti-gaming check.
create or replace function public.pick_side(did bigint, side smallint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); d public.debates; w real; burst boolean; nk text := verd_private.net_key();
begin
  if uid is null then raise exception 'sign in first' using errcode = '42501'; end if;
  if side not in (0, 1) then raise exception 'bad side' using errcode = '22023'; end if;
  select * into d from public.debates where id = did;
  if not found or d.status <> 'open' or d.kind = 'fixit' or verd_private.debate_hidden(d) then raise exception 'this debate isn''t open' using errcode = '22023'; end if;
  if exists (select 1 from public.arguments a where a.debate_id = did and a.user_id = uid and a.side <> pick_side.side) then
    raise exception 'you argued the other side' using errcode = '22023';
  end if;
  w := case when d.author_id = uid then 0 else verd_private.vote_weight(uid) end;   -- no self-boosting
  burst := verd_private.age_hours(uid) < 24 and (select count(*) from public.debate_votes v join auth.users u on u.id = v.user_id
                         where v.debate_id = did and v.created_at > now() - interval '5 minutes' and u.created_at > now() - interval '24 hours')
                       >= verd_private.cfg('burst_new_votes') - 1
         and (select count(*) filter (where u.created_at > now() - interval '24 hours') * 2 > count(*) from public.debate_votes v join auth.users u on u.id = v.user_id
               where v.debate_id = did and v.created_at > now() - interval '5 minutes');
  insert into public.debate_votes (debate_id, user_id, side, first_side, weight, held, net)
  values (did, uid, side, side, w, coalesce(burst, false), nk)
  on conflict (debate_id, user_id) do update set side = excluded.side
    where not exists (select 1 from public.mind_changes m where m.debate_id = did and m.user_id = uid);
  if burst then
    -- The whole burst is held together, so the votes that started it don't count either.
    update public.debate_votes v set held = true from auth.users u
     where v.debate_id = did and u.id = v.user_id and u.created_at > now() - interval '24 hours' and v.created_at > now() - interval '5 minutes';
  end if;
  return verd_private.debate_counts(did) || jsonb_build_object('my_side', (select v.side from public.debate_votes v where v.debate_id = did and v.user_id = uid));
end $$;

-- One argument per person per debate, on the side you picked, 280 characters, screened, rate limited.
create or replace function public.post_argument(did bigint, body text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid(); why text := verd_private.cannot_write(auth.uid());
  t text := btrim(regexp_replace(coalesce(body, ''), '\s+', ' ', 'g'));
  d public.debates; my_side smallint; s text; st text := 'live'; lim int; w record; nk text := verd_private.net_key();
  last timestamptz; new_id bigint; new_acct boolean := verd_private.age_hours(auth.uid()) < 24;
begin
  if why is not null then raise exception '%', why using errcode = '42501'; end if;
  select * into d from public.debates where id = did;
  if not found or d.status <> 'open' or d.kind = 'fixit' or verd_private.debate_hidden(d) then raise exception 'this debate isn''t open' using errcode = '22023'; end if;
  if char_length(t) < 2 or char_length(t) > 280 then raise exception 'arguments are up to 280 characters' using errcode = '22023'; end if;
  select v.side into my_side from public.debate_votes v where v.debate_id = did and v.user_id = uid;
  if my_side is null then raise exception 'pick a side first' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('verd args'), hashtext(uid::text));
  if exists (select 1 from public.arguments a where a.debate_id = did and a.user_id = uid) then
    raise exception 'one argument per debate: edit yours instead' using errcode = '22023';
  end if;
  select * into w from verd_private.writes_last_hour(uid, nk);
  lim := case when new_acct then verd_private.cfg('args_per_hour_new') else verd_private.cfg('args_per_hour') end;
  if w.mine >= lim or w.network >= verd_private.cfg('args_per_hour_network') then
    raise exception 'slow down: % arguments an hour', lim using errcode = '22023';
  end if;
  if verd_private.piling(did) then
    select max(a.created_at) into last from public.arguments a where a.debate_id = did;
    if last > now() - make_interval(secs => verd_private.cfg('pile_slow_seconds')) then
      raise exception 'slow:%', ceil(extract(epoch from last + make_interval(secs => verd_private.cfg('pile_slow_seconds')) - now()))::int using errcode = '22023';
    end if;
    if new_acct then st := 'review'; end if;
  end if;
  s := verd_private.screen_text(t, 'argument');
  if s like 'block:%' then raise exception 'blocked:%', substr(s, 7) using errcode = '22023'; end if;
  if s = 'review' then st := 'review'; end if;
  insert into public.arguments (debate_id, user_id, side, body, status, net) values (did, uid, my_side, t, st, nk) returning id into new_id;
  perform verd_private.emit_event(uid, 'argument_posted', jsonb_build_object('debate_id', did, 'argument_id', new_id, 'side', my_side, 'kind', d.kind, 'held', st = 'review'));
  return jsonb_build_object('id', new_id, 'status', st);
end $$;

-- Edit your argument within 5 minutes of writing it.
create or replace function public.edit_argument(aid bigint, body text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); t text := btrim(regexp_replace(coalesce(body, ''), '\s+', ' ', 'g')); a public.arguments; s text;
begin
  select * into a from public.arguments where id = aid and user_id = uid;
  if not found then raise exception 'not yours' using errcode = '42501'; end if;
  if a.created_at < now() - interval '5 minutes' then raise exception 'arguments can be edited for 5 minutes' using errcode = '22023'; end if;
  if char_length(t) < 2 or char_length(t) > 280 then raise exception 'arguments are up to 280 characters' using errcode = '22023'; end if;
  s := verd_private.screen_text(t, 'argument');
  if s like 'block:%' then raise exception 'blocked:%', substr(s, 7) using errcode = '22023'; end if;
  update public.arguments set body = t, edited_at = now(), status = case when s = 'review' then 'review' else status end where id = aid;
  return jsonb_build_object('id', aid, 'status', case when s = 'review' then 'review' else a.status end);
end $$;

-- Upvote (on = true) or take back an upvote on any argument, either side. Not your own.
create or replace function public.upvote_argument(aid bigint, on_ boolean default true)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); a public.arguments; my_side smallint; other boolean; n int;
begin
  if uid is null then raise exception 'sign in first' using errcode = '42501'; end if;
  select * into a from public.arguments where id = aid and status = 'live';
  if not found then raise exception 'not found' using errcode = '22023'; end if;
  if a.user_id = uid then raise exception 'not your own' using errcode = '22023'; end if;
  if (select status from public.debates where id = a.debate_id) <> 'open' then raise exception 'this debate is closed' using errcode = '22023'; end if;
  select v.side into my_side from public.debate_votes v where v.debate_id = a.debate_id and v.user_id = uid;
  other := my_side is not null and my_side <> a.side;
  if on_ then
    insert into public.argument_votes (argument_id, user_id, other) values (aid, uid, other) on conflict do nothing;
    get diagnostics n = row_count;
    if n = 1 then
      update public.arguments set votes = votes + 1, votes_other = votes_other + other::int where id = aid;
      perform verd_private.emit_event(uid, 'argument_upvoted', jsonb_build_object('debate_id', a.debate_id, 'argument_id', aid, 'author_id', a.user_id, 'opposing', other));
    end if;
  else
    delete from public.argument_votes v where v.argument_id = aid and v.user_id = uid returning v.other into other;
    if found then update public.arguments set votes = votes - 1, votes_other = votes_other - other::int where id = aid; end if;
  end if;
  return (select jsonb_build_object('votes', votes, 'votes_other', votes_other) from public.arguments where id = aid);
end $$;

-- "Changed my mind": an argument on the other side moved you. Your side switches to it, the argument and its
-- writer get the credit. One per debate; undo_mind puts it back.
create or replace function public.change_mind(aid bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); a public.arguments; my_side smallint;
begin
  if uid is null then raise exception 'sign in first' using errcode = '42501'; end if;
  select * into a from public.arguments where id = aid and status = 'live';
  if not found then raise exception 'not found' using errcode = '22023'; end if;
  if a.user_id = uid then raise exception 'not your own' using errcode = '22023'; end if;
  if (select status from public.debates where id = a.debate_id) <> 'open' then raise exception 'this debate is closed' using errcode = '22023'; end if;
  select v.side into my_side from public.debate_votes v where v.debate_id = a.debate_id and v.user_id = uid for update;
  if my_side is null then raise exception 'pick a side first' using errcode = '22023'; end if;
  if my_side = a.side then raise exception 'you''re already on that side' using errcode = '22023'; end if;
  if exists (select 1 from public.arguments x where x.debate_id = a.debate_id and x.user_id = uid) then
    raise exception 'you argued the other side' using errcode = '22023';
  end if;
  insert into public.mind_changes (debate_id, user_id, argument_id, from_side) values (a.debate_id, uid, aid, my_side);
  update public.debate_votes set side = a.side where debate_id = a.debate_id and user_id = uid;
  update public.arguments set minds_changed = minds_changed + 1 where id = aid;
  perform verd_private.emit_event(uid, 'mind_changed', jsonb_build_object('debate_id', a.debate_id, 'argument_id', aid, 'author_id', a.user_id, 'from_side', my_side, 'to_side', a.side));
  return verd_private.debate_counts(a.debate_id) || jsonb_build_object('my_side', a.side, 'minds_changed', a.minds_changed + 1);
end $$;

create or replace function public.undo_mind(did bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); m public.mind_changes;
begin
  delete from public.mind_changes where debate_id = did and user_id = uid returning * into m;
  if not found then raise exception 'nothing to undo' using errcode = '22023'; end if;
  if (select status from public.debates where id = did) <> 'open' then raise exception 'this debate is closed' using errcode = '22023'; end if;
  update public.debate_votes set side = m.from_side where debate_id = did and user_id = uid;
  update public.arguments set minds_changed = greatest(0, minds_changed - 1) where id = m.argument_id;
  return verd_private.debate_counts(did) || jsonb_build_object('my_side', m.from_side);
end $$;

-- Fix-it: propose a solution (140 characters), vote on solutions, merge duplicates, notes on the winner.
create or replace function public.post_solution(did bigint, body text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid(); why text := verd_private.cannot_write(auth.uid());
  t text := btrim(regexp_replace(coalesce(body, ''), '\s+', ' ', 'g')); d public.debates; s text; w record; lim int; new_id bigint;
begin
  if why is not null then raise exception '%', why using errcode = '42501'; end if;
  select * into d from public.debates where id = did;
  if not found or d.status <> 'open' or d.kind <> 'fixit' or verd_private.debate_hidden(d) then raise exception 'this isn''t an open Fix-it' using errcode = '22023'; end if;
  if char_length(t) < 4 or char_length(t) > 140 then raise exception 'solutions are 4 to 140 characters' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('verd args'), hashtext(uid::text));
  if (select count(*) from public.solutions x where x.debate_id = did and x.user_id = uid) >= 3 then
    raise exception 'three solutions each per Fix-it' using errcode = '22023';
  end if;
  select * into w from verd_private.writes_last_hour(uid, verd_private.net_key());
  lim := case when verd_private.age_hours(uid) < 24 then verd_private.cfg('args_per_hour_new') else verd_private.cfg('args_per_hour') end;
  if w.mine >= lim then raise exception 'slow down: % an hour', lim using errcode = '22023'; end if;
  s := verd_private.screen_text(t, 'solution');
  if s like 'block:%' then raise exception 'blocked:%', substr(s, 7) using errcode = '22023'; end if;
  insert into public.solutions (debate_id, user_id, body, status) values (did, uid, t, case when s = 'review' then 'review' else 'live' end) returning id into new_id;
  perform verd_private.emit_event(uid, 'argument_posted', jsonb_build_object('debate_id', did, 'solution_id', new_id, 'kind', 'fixit', 'held', s = 'review'));
  return jsonb_build_object('id', new_id, 'status', case when s = 'review' then 'review' else 'live' end);
end $$;

create or replace function public.vote_solution(sid bigint, on_ boolean default true)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); s public.solutions; n int;
begin
  if uid is null then raise exception 'sign in first' using errcode = '42501'; end if;
  select * into s from public.solutions where id = sid and status = 'live' and merged_into is null;
  if not found then raise exception 'not found' using errcode = '22023'; end if;
  if s.user_id = uid then raise exception 'not your own' using errcode = '22023'; end if;
  if (select status from public.debates where id = s.debate_id) <> 'open' then raise exception 'this Fix-it is closed' using errcode = '22023'; end if;
  if on_ then
    insert into public.solution_votes (solution_id, user_id, weight) values (sid, uid, verd_private.vote_weight(uid)) on conflict do nothing;
    get diagnostics n = row_count;
    if n = 1 then update public.solutions set votes = votes + 1 where id = sid; end if;
  else
    delete from public.solution_votes where solution_id = sid and user_id = uid;
    get diagnostics n = row_count;
    if n = 1 then update public.solutions set votes = votes - 1 where id = sid; end if;
  end if;
  return jsonb_build_object('votes', (select votes from public.solutions where id = sid));
end $$;

-- The Fix-it's author or a moderator folds a duplicate into another solution. Its voters move over (once each).
create or replace function public.merge_solution(from_id bigint, into_id bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); f public.solutions; i public.solutions; d public.debates;
begin
  select * into f from public.solutions where id = from_id and merged_into is null;
  select * into i from public.solutions where id = into_id and merged_into is null;
  if f.id is null or i.id is null or f.debate_id <> i.debate_id or f.id = i.id then raise exception 'pick two solutions in the same Fix-it' using errcode = '22023'; end if;
  select * into d from public.debates where id = f.debate_id;
  if not (d.author_id = uid or verd_private.is_mod(uid)) then raise exception 'only the Fix-it''s author or a moderator can merge' using errcode = '42501'; end if;
  insert into public.solution_votes (solution_id, user_id, weight, created_at)
  select into_id, v.user_id, v.weight, v.created_at from public.solution_votes v where v.solution_id = from_id and v.user_id <> i.user_id
  on conflict do nothing;
  update public.solutions set merged_into = into_id where id = from_id;
  update public.solutions set merged_into = into_id where merged_into = from_id;
  update public.solutions set votes = (select count(*) from public.solution_votes v where v.solution_id = into_id) where id = into_id;
  return jsonb_build_object('into', into_id, 'votes', (select votes from public.solutions where id = into_id));
end $$;

-- Implementation notes on the Best fix: its writer or the Fix-it's author, once it's crowned.
create or replace function public.set_fix_notes(sid bigint, notes text)
returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); s public.solutions; d public.debates; t text := nullif(btrim(coalesce(notes, '')), ''); c text;
begin
  select * into s from public.solutions where id = sid;
  select * into d from public.debates where id = s.debate_id;
  if d.best_solution is distinct from sid then raise exception 'notes go on the Best fix' using errcode = '22023'; end if;
  if not (s.user_id = uid or d.author_id = uid) then raise exception 'not yours' using errcode = '42501'; end if;
  if char_length(t) > 500 then raise exception 'notes are up to 500 characters' using errcode = '22023'; end if;
  c := verd_private.screen_text(t, 'argument');
  if t is not null and c like 'block:%' then raise exception 'blocked:%', substr(c, 7) using errcode = '22023'; end if;
  update public.solutions set notes = t where id = sid;
  update public.debates set verdict = jsonb_set(verdict, '{best,notes}', to_jsonb(t)) where id = d.id and verdict ? 'best' and verdict -> 'best' <> 'null'::jsonb;
end $$;

-- Report a debate, an argument or a solution. At debate_hide_at reports it hides for everyone until a moderator
-- looks. It hides for the reporter at once (the app does that).
create or replace function public.report_debate_item(kind text, iid bigint, reason text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); n int;
begin
  if uid is null then raise exception 'sign in first' using errcode = '42501'; end if;
  if kind not in ('debate', 'argument', 'solution') then raise exception 'bad kind' using errcode = '22023'; end if;
  if (select count(*) from public.debate_reports r where r.user_id = uid and r.created_at > now() - interval '24 hours') >= 30 then
    raise exception 'that''s a lot of reports today' using errcode = '22023';
  end if;
  insert into public.debate_reports (kind, item_id, user_id, reason) values (kind, iid, uid, left(nullif(btrim(reason), ''), 60)) on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then return; end if;
  if kind = 'debate' then update public.debates set reports = reports + 1 where id = iid;
  elsif kind = 'argument' then update public.arguments set reports = reports + 1 where id = iid;
  else update public.solutions set reports = reports + 1 where id = iid; end if;
end $$;

create or replace function public.mute_user(c text, on_ boolean default true)
returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); other uuid := verd_private.by_code(c);
begin
  if uid is null or other is null or other = uid then raise exception 'not found' using errcode = '22023'; end if;
  if on_ then insert into public.mutes (muter, muted) values (uid, other) on conflict do nothing;
  else delete from public.mutes where muter = uid and muted = other; end if;
end $$;

-- Mute or block by @name from inside a debate (the app has handles there, not friend codes).
create or replace function public.mute_handle(h text, on_ boolean default true)
returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); other uuid := (select p.id from public.profiles p where p.username = lower(ltrim(h, '@')));
begin
  if uid is null or other is null or other = uid then raise exception 'not found' using errcode = '22023'; end if;
  if on_ then insert into public.mutes (muter, muted) values (uid, other) on conflict do nothing;
  else delete from public.mutes where muter = uid and muted = other; end if;
end $$;

create or replace function public.share_debate(did bigint)
returns void
language sql security definer set search_path = public as $$
  insert into public.debate_shares (debate_id, user_id) select did, auth.uid() where auth.uid() is not null
     and exists (select 1 from public.debates d where d.id = did and d.status in ('open', 'closed'))
  on conflict do nothing
$$;

create or replace function public.set_searchable(on_ boolean)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not verd_private.real(auth.uid()) then raise exception 'sign in first' using errcode = '42501'; end if;
  perform verd_private.ensure_profile(auth.uid());
  update public.profiles set searchable = coalesce(on_, false) where id = auth.uid();
  return coalesce(on_, false);
end $$;

-- Boards: 'debates' (Top 10 Debates Today), 'questions' (Top 10 Questions Today, from the queue), 'debaters'
-- (Top Debaters This Week), 'oracles' (Top Oracles This Week). Each says whether it's ready (10 qualifying items;
-- before that the app shows the list without numbers).
create or replace function public.debates_board(board text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare viewer uuid := auth.uid(); items jsonb; n int; c verd_private.board_cache;
begin
  perform verd_private.maybe_tick();
  if board = 'debates' then
    select count(*) into n from public.debates d where d.status = 'open' and d.rank_now is not null and not verd_private.unseen(viewer, d.author_id);
    select coalesce(jsonb_agg(verd_private.debate_card(d, viewer) order by d.rank_now), '[]'::jsonb) into items
      from (select * from public.debates d where d.status = 'open' and not verd_private.debate_hidden(d) and not verd_private.unseen(viewer, d.author_id)
             order by d.rank_now nulls last, d.opens_at desc limit 10) d;
    return jsonb_build_object('board', board, 'ready', n >= 10, 'qualifying', n, 'items', items);
  elsif board = 'questions' then
    return verd_private.questions_board(viewer);
  elsif board = 'debaters' then
    select * into c from verd_private.board_cache where board_cache.board = 'debaters';
    if not found or c.computed_at < now() - interval '5 minutes' or c.period <> to_char(verd_private.today(), 'IYYY-"W"IW') then
      perform verd_private.refresh_debaters_board();
      select * into c from verd_private.board_cache where board_cache.board = 'debaters';
    end if;
    select coalesce(jsonb_agg((x - 'uid') || jsonb_build_object('by', verd_private.handle((x ->> 'uid')::uuid), 'me', (x ->> 'uid')::uuid = viewer)
             order by (x ->> 'rank')::int), '[]'::jsonb) into items
      from jsonb_array_elements(coalesce(c.items, '[]'::jsonb)) x;
    return jsonb_build_object('board', board, 'ready', coalesce(c.qualifying, 0) >= 10, 'qualifying', coalesce(c.qualifying, 0), 'items', items);
  elsif board = 'oracles' then
    return verd_private.oracles_board(viewer);
  end if;
  raise exception 'bad board' using errcode = '22023';
end $$;

-- Top 10 Questions Today ranks the question queue (the foundation's public.queue_items and queue_votes) with the
-- same formula. Queue items have upvotes but no sides, so their split counts as even (the 0.6 + 0.4 part is 1 for
-- every item and drops out); account weights, no self-votes and the 8-hour decay all apply. Read through
-- to_regclass so this works before the queue migration is installed (the board is then honestly empty).
create or replace function verd_private.questions_board(viewer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare items jsonb := '[]'::jsonb; n int := 0;
begin
  if to_regclass('public.queue_items') is not null and to_regclass('public.queue_votes') is not null then
    execute $q$
      with s as (
        select q.id, q.text, q.user_id, q.created_at, count(v.user_id) filter (where v.user_id <> q.user_id) as votes,
          coalesce(sum(verd_private.vote_weight(v.user_id)) filter (where v.user_id <> q.user_id), 0)::real as w
          from public.queue_items q left join public.queue_votes v on v.item_id = q.id
         where q.status = 'queued' and not verd_private.unseen($1, q.user_id) and not verd_private.flagged('queue', q.id, q.kept_at)
         group by q.id),
      r as (
        select s.*, verd_private.debate_score(s.w, 1, 1, s.votes::int, s.votes::int, 0, 0, 0,
                 (extract(epoch from now() - greatest(s.created_at, verd_private.next_day_at(now()) - interval '24 hours')) / 3600)::real, 0) as score
          from s where s.votes > 0)
      select count(*)::int,
             coalesce((select jsonb_agg(jsonb_build_object('id', id, 'text', text, 'by', verd_private.handle(user_id), 'votes', votes, 'score', score, 'rank', rk) order by rk)
                         from (select r.*, row_number() over (order by r.score desc, r.created_at, r.id) rk from r) z where rk <= 10), '[]'::jsonb)
        from r $q$ into n, items using viewer;
  end if;
  return jsonb_build_object('board', 'questions', 'ready', n >= 10, 'qualifying', n, 'items', items, 'source', to_regclass('public.queue_items') is not null);
end $$;

-- Top Oracles: prediction accuracy this week, at least 5 scored predictions. Predictions are Thread 3's
-- (public.predictions, "Predict the split"; off = points away from the real split). Accuracy is 100 minus the average
-- miss, the same number Me shows. Until that table exists the board is honestly empty.
create or replace function verd_private.oracles_board(viewer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare items jsonb := '[]'::jsonb; n int := 0;
begin
  if to_regclass('public.predictions') is not null then
    execute $q$
      select count(*), coalesce(jsonb_agg(jsonb_build_object('rank', r, 'by', verd_private.handle(user_id), 'accuracy', acc, 'made', made, 'me', user_id = $1) order by r) filter (where r <= 10), '[]')
        from (select user_id, made, acc, row_number() over (order by acc desc, made desc, user_id) r from (
                select p.user_id, count(*) made, greatest(0, round(100 - avg(p.off)))::int acc
                  from public.predictions p where p.created_at > date_trunc('week', now()) and p.off is not null
                 group by p.user_id having count(*) >= 5) a where verd_private.handle(user_id) is not null) b $q$
      into n, items using viewer;
  end if;
  return jsonb_build_object('board', 'oracles', 'ready', n >= 10, 'qualifying', n, 'items', items, 'source', to_regclass('public.predictions') is not null);
end $$;

-- Hall of Fame: every Debate of the Day, the Question of the Day authors, and the top debaters of each week.
create or replace function public.hall_of_fame()
returns jsonb
language sql security definer set search_path = public as $$
  select jsonb_build_object(
    'debates', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'day', d.crowned_on, 'title', d.title, 'by', verd_private.handle(d.author_id), 'verdict', d.verdict) order by d.crowned_on desc), '[]'::jsonb)
                  from (select * from public.debates d where d.crowned_on is not null and not verd_private.debate_hidden(d) order by d.crowned_on desc limit 60) d),
    'questions', (select coalesce(jsonb_agg(jsonb_build_object('day', q.active_date, 'text', q.text, 'by', verd_private.handle(q.created_by)) order by q.active_date desc), '[]'::jsonb)
                  from (select * from public.questions q where q.active_date <= verd_private.today() and verd_private.handle(q.created_by) is not null
                         and not verd_private.is_mod(q.created_by) and not verd_private.is_editor(q.created_by) order by q.active_date desc limit 60) q),
    'debaters', (select coalesce(jsonb_agg(jsonb_build_object('week', s.period, 'rank', s.rank, 'by', verd_private.handle(s.user_id), 'detail', s.detail) order by s.period desc, s.rank), '[]'::jsonb)
                  from (select * from public.leaderboard_snapshots s where s.board = 'debaters' and s.rank <= 3 and verd_private.handle(s.user_id) is not null
                         order by s.period desc, s.rank limit 36) s))
$$;

-- Search in the Debates header: topics, debates, and @names of people who chose to be searchable.
create or replace function public.debates_search(q text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare viewer uuid := auth.uid(); t text := lower(btrim(coalesce(q, ''))); pat text;
begin
  if char_length(t) < 2 then return jsonb_build_object('debates', '[]'::jsonb, 'people', '[]'::jsonb, 'topics', '[]'::jsonb); end if;
  pat := '%' || replace(replace(replace(left(t, 60), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  return jsonb_build_object(
    'debates', (select coalesce(jsonb_agg(verd_private.debate_card(d, viewer) order by (d.status = 'open') desc, d.score desc, d.id desc), '[]'::jsonb)
                  from (select * from public.debates d where (lower(d.title) like pat or lower(coalesce(d.side_a, '')) like pat or lower(coalesce(d.side_b, '')) like pat)
                         and verd_private.debate_visible(d, viewer) order by (d.status = 'open') desc, d.score desc limit 20) d),
    'topics', (select coalesce(jsonb_agg(jsonb_build_object('topic', topic, 'open', n) order by n desc), '[]'::jsonb)
                 from (select d.topic, count(*) n from public.debates d where d.status = 'open' and d.topic like pat group by d.topic) x),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('by', p.username)), '[]'::jsonb)
                 from (select p.username from public.profiles p where p.searchable and p.username is not null and p.username like ltrim(pat, '@')
                        and verd_private.real(p.id) and not verd_private.unseen(viewer, p.id) order by p.username limit 10) p));
end $$;

-- Your debater card: minds changed, Respect, tier, this week's challenge and your place on the week's board.
create or replace function public.my_debater()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); all_t record; wk record; wk_start timestamptz; place int;
begin
  if uid is null then return null; end if;
  wk_start := (date_trunc('week', (now() at time zone 'America/Los_Angeles'))) at time zone 'America/Los_Angeles';
  select * into all_t from verd_private.debater_points_of(uid, '-infinity', 'infinity');
  select * into wk from verd_private.debater_points_of(uid, wk_start, now());
  -- Your place as of the last refresh (every five minutes, with the board).
  if not exists (select 1 from verd_private.board_cache c where c.board = 'debaters' and c.computed_at > now() - interval '10 minutes') then
    perform verd_private.refresh_debaters_board();
  end if;
  select st.place into place from verd_private.debater_standings st where st.user_id = uid;
  return jsonb_build_object('minds', coalesce(all_t.minds, 0), 'respect', coalesce(all_t.respect, 0),
    'week', jsonb_build_object('minds', coalesce(wk.minds, 0), 'respect', coalesce(wk.respect, 0), 'place', place),
    'challenge', jsonb_build_object('name', 'Change 3 minds this week', 'goal', 3, 'done', least(3, coalesce(wk.minds, 0))),
    'searchable', coalesce((select searchable from public.profiles where id = uid), false),
    'handle', verd_private.handle(uid), 'can_write', verd_private.cannot_write(uid) is null);
end $$;

-- Moderators: everything waiting (screened as borderline, auto-hidden by reports, held by the pile-on guard) and
-- held vote bursts, with a decision for each.
create or replace function public.debate_mod_queue()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare hide int := verd_private.cfg('debate_hide_at');
begin
  if not verd_private.is_mod(auth.uid()) then raise exception 'moderators only' using errcode = '42501'; end if;
  return jsonb_build_object(
    'debates', (select coalesce(jsonb_agg(jsonb_build_object('kind', 'debate', 'id', d.id, 'text', d.title, 'why', coalesce(d.why, 'reported'), 'reports', d.reports, 'by', verd_private.handle(d.author_id))), '[]'::jsonb)
                  from public.debates d where d.status = 'review' or (d.status in ('open', 'closed') and d.reports >= hide and d.kept_at is null)),
    'arguments', (select coalesce(jsonb_agg(jsonb_build_object('kind', 'argument', 'id', a.id, 'debate_id', a.debate_id, 'text', a.body, 'why', case when a.status = 'review' then 'held' else 'reported' end, 'reports', a.reports, 'by', verd_private.handle(a.user_id))), '[]'::jsonb)
                  from public.arguments a where a.status = 'review' or (a.status = 'live' and a.reports >= hide and a.kept_at is null)),
    'solutions', (select coalesce(jsonb_agg(jsonb_build_object('kind', 'solution', 'id', s.id, 'debate_id', s.debate_id, 'text', s.body, 'why', case when s.status = 'review' then 'held' else 'reported' end, 'reports', s.reports, 'by', verd_private.handle(s.user_id))), '[]'::jsonb)
                  from public.solutions s where s.status = 'review' or (s.status = 'live' and s.reports >= hide and s.kept_at is null)),
    'held_votes', (select count(*) from public.debate_votes where held));
end $$;

-- keep: it goes (back) live and reports so far are set aside. remove: it's gone for everyone, and the writer's
-- clean history restarts.
create or replace function public.debate_mod_decide(kind text, iid bigint, decision text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not verd_private.is_mod(auth.uid()) then raise exception 'moderators only' using errcode = '42501'; end if;
  if decision not in ('keep', 'remove') then raise exception 'keep or remove' using errcode = '22023'; end if;
  if kind = 'debate' then
    update public.debates set status = case when decision = 'remove' then 'removed' when status = 'review' then 'open' else status end,
      kept_at = case when decision = 'keep' then now() else kept_at end,
      opens_at = case when decision = 'keep' and status = 'review' then now() else opens_at end,
      closes_at = case when decision = 'keep' and status = 'review' then now() + make_interval(hours => verd_private.cfg('debate_hours')) else closes_at end
     where id = iid;
  elsif kind = 'argument' then
    update public.arguments set status = case when decision = 'remove' then 'removed' else 'live' end, kept_at = case when decision = 'keep' then now() else kept_at end where id = iid;
  elsif kind = 'solution' then
    update public.solutions set status = case when decision = 'remove' then 'removed' else 'live' end, kept_at = case when decision = 'keep' then now() else kept_at end where id = iid;
  else raise exception 'bad kind' using errcode = '22023';
  end if;
end $$;

-- A moderator can count a held burst after checking it (or leave it held).
create or replace function public.release_held_votes(did bigint)
returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not verd_private.is_mod(auth.uid()) then raise exception 'moderators only' using errcode = '42501'; end if;
  update public.debate_votes set held = false where debate_id = did and held;
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------- Who may call what ----------
revoke all on function public.debates_feed(text, int), public.get_debate(bigint), public.get_debate_public(bigint),
  public.start_debate(text, text, text, text, text), public.pick_side(bigint, smallint), public.post_argument(bigint, text),
  public.edit_argument(bigint, text), public.upvote_argument(bigint, boolean), public.change_mind(bigint), public.undo_mind(bigint),
  public.post_solution(bigint, text), public.vote_solution(bigint, boolean), public.merge_solution(bigint, bigint),
  public.set_fix_notes(bigint, text), public.report_debate_item(text, bigint, text), public.mute_user(text, boolean),
  public.mute_handle(text, boolean), public.share_debate(bigint), public.set_searchable(boolean), public.debates_board(text),
  public.hall_of_fame(), public.debates_search(text), public.my_debater(), public.debate_mod_queue(),
  public.debate_mod_decide(text, bigint, text), public.release_held_votes(bigint)
  from public, anon, authenticated;
-- Reading the arena needs no account.
grant execute on function public.debates_feed(text, int), public.get_debate(bigint), public.get_debate_public(bigint),
  public.debates_board(text), public.hall_of_fame(), public.debates_search(text) to anon, authenticated;
grant execute on function public.start_debate(text, text, text, text, text), public.pick_side(bigint, smallint),
  public.post_argument(bigint, text), public.edit_argument(bigint, text), public.upvote_argument(bigint, boolean),
  public.change_mind(bigint), public.undo_mind(bigint), public.post_solution(bigint, text), public.vote_solution(bigint, boolean),
  public.merge_solution(bigint, bigint), public.set_fix_notes(bigint, text), public.report_debate_item(text, bigint, text),
  public.mute_user(text, boolean), public.mute_handle(text, boolean), public.share_debate(bigint), public.set_searchable(boolean),
  public.my_debater(), public.debate_mod_queue(), public.debate_mod_decide(text, bigint, text), public.release_held_votes(bigint)
  to authenticated;
-- Every private helper stays out of reach.
revoke all on all functions in schema verd_private from public, anon, authenticated;
