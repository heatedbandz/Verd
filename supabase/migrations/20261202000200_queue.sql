-- The question queue (Thread 1, Section 1.5), early reads, comments on the daily question, reports with reasons,
-- and page speed numbers from real phones.
--
-- Queue: anyone with a session (a guest's anonymous one counts) asks the world a question. An automated rules check
-- runs first (length, a question mark, no shouting, no slurs, contact details or links, no duplicates, 3 a day), then
-- it is in the public queue straight away. People who have answered at least 3 daily questions upvote. At the cutoff
-- that starts a day (midnight Pacific), the queue's top question with enough upvotes cast before the cutoff becomes
-- that day's question, credited to its asker by @name when they have one. It takes the place of a built-in question
-- only (one an editor queued wins); the built-in one moves to the first free day after the last. Each day is decided
-- once (queue_days), whether a question won or not, so running it again changes nothing.
--
-- It runs from get_question (the first call of a day decides it) and cast_vote, and every hour from pg_cron where
-- pg_cron is switched on (job verd-close-day). Either alone is enough.

-- ---------- Early reads: world counts from 3 votes ----------
-- The app shows raw counts ("3 of 4") under 25 votes and calls them an early read, and the verdict at 50. Places
-- (country, state, city) keep their minimum of 30: a small place's split says more about each person in it.
update public.app_config set value = 3 where key = 'min_world' and value = 10;

insert into public.app_config (key, value) values
  ('queue_per_day', 3),          -- questions one person can ask in a day
  ('queue_min_upvotes', 3),      -- upvotes a question needs before it can become a daily question
  ('queue_voter_days', 3),       -- daily questions answered before someone can upvote
  ('upvotes_per_day', 60),
  ('day_comments_per_day', 20),
  ('day_comment_gap_seconds', 15)
on conflict (key) do nothing;

-- ---------- Tables ----------
create table if not exists public.queue_items (
  id           bigint      generated always as identity primary key,
  user_id      uuid        not null references auth.users (id) on delete cascade,
  text         text        not null check (char_length(text) between 10 and 140),
  answers      text[]      not null check (verd_private.answers_ok(answers)),
  topic        text        not null default 'takes' check (topic ~ '^[a-z]{2,12}$'),
  norm         text        not null,                      -- letters and numbers only, lower case: finds repeats
  status       text        not null default 'queued' check (status in ('queued', 'promoted', 'removed')),
  upvotes      int         not null default 0 check (upvotes >= 0),
  created_at   timestamptz not null default now(),
  promoted_for date        unique,                        -- the day it ran
  kept_at      timestamptz,                               -- a moderator looked at its reports and kept it
  removed_why  text
);
create index if not exists queue_items_rank on public.queue_items (upvotes desc, id) where status = 'queued';
create index if not exists queue_items_by_user on public.queue_items (user_id, created_at desc);
create unique index if not exists queue_items_norm_open on public.queue_items (norm) where status <> 'removed';

create table if not exists public.queue_votes (
  item_id    bigint      not null references public.queue_items (id) on delete cascade,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (item_id, user_id)
);
create index if not exists queue_votes_by_user on public.queue_votes (user_id, created_at desc);

-- Each day decided once: the question that won it, or none.
create table if not exists public.queue_days (
  day        date        primary key,
  item_id    bigint      references public.queue_items (id) on delete set null,
  decided_at timestamptz not null default now()
);

-- A promoted question remembers where it came from, for "Asked by @maya".
alter table public.questions add column if not exists source_item bigint references public.queue_items (id) on delete set null;

-- Comments on a daily question: from people who answered it, signed in with Google, under the same rules as posts.
create table if not exists public.day_comments (
  id         bigint      generated always as identity primary key,
  day        date        not null,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  side       smallint    not null check (side between 0 and 3),
  body       text        not null check (char_length(body) between 1 and 280),
  status     text        not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  kept_at    timestamptz
);
create index if not exists day_comments_by_day on public.day_comments (day, id desc);
create index if not exists day_comments_by_user on public.day_comments (user_id, created_at desc);

-- Reports with a reason, for questions in the queue and comments on daily questions. The reporter stops seeing it
-- at once; at hide_at_reports (3) it is hidden for everyone until a moderator keeps or removes it.
create table if not exists public.flags (
  kind       text        not null check (kind in ('queue', 'day_comment')),
  item_id    bigint      not null,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  reason     text        not null check (reason in ('offensive', 'spam', 'personal', 'duplicate', 'other')),
  created_at timestamptz not null default now(),
  primary key (kind, item_id, user_id)
);
create index if not exists flags_by_item on public.flags (kind, item_id);
create index if not exists flags_by_user on public.flags (user_id, created_at desc);

-- Page speed from real phones (largest paint, input delay, layout shift, and Verd's own marks). No address, no
-- device id; user_id only to limit how often one phone sends, and every row is gone after 30 days.
create table if not exists public.rum (
  id         bigint      generated always as identity primary key,
  user_id    uuid        references auth.users (id) on delete cascade,
  metric     text        not null check (metric ~ '^[a-z_]{2,40}$'),
  value      real        not null check (value >= 0 and value < 600000),
  route      text        check (route is null or route ~ '^[a-z]{2,20}$'),
  created_at timestamptz not null default now()
);
create index if not exists rum_by_time on public.rum (created_at desc);
create index if not exists rum_by_user on public.rum (user_id, created_at desc);

alter table public.queue_items  enable row level security;
alter table public.queue_votes  enable row level security;
alter table public.queue_days   enable row level security;
alter table public.day_comments enable row level security;
alter table public.flags        enable row level security;
alter table public.rum          enable row level security;
revoke all on public.queue_items, public.queue_votes, public.queue_days, public.day_comments, public.flags, public.rum
  from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;

-- ---------- Helpers ----------
create or replace function verd_private.norm_q(t text) returns text
language sql immutable as $$ select regexp_replace(lower(coalesce(t, '')), '[^a-z0-9]+', '', 'g') $$;

-- When a question day starts (midnight Pacific).
create or replace function verd_private.day_start(d date) returns timestamptz
language sql stable as $$ select d::timestamp at time zone 'America/Los_Angeles' $$;

-- Daily questions this person has answered.
create or replace function verd_private.answered_days(uid uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from public.votes v where v.user_id = uid
$$;

-- Hidden for everyone: enough reports since a moderator last kept it.
create or replace function verd_private.flagged(k text, item bigint, kept timestamptz) returns boolean
language sql stable security definer set search_path = public as $$
  select (select count(*) from public.flags f where f.kind = k and f.item_id = item and (kept is null or f.created_at > kept))
         >= verd_private.cfg('hide_at_reports')
$$;

-- The @name an item is credited to, or null.
create or replace function verd_private.handle(uid uuid) returns text
language sql stable security definer set search_path = public as $$
  select p.username from public.profiles p where p.id = uid and verd_private.real(uid)
$$;

-- Upvote counts follow the votes, including when an account (and its votes) is deleted.
create or replace function verd_private.count_upvote() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    update public.queue_items set upvotes = upvotes + 1 where id = new.item_id;
  else
    update public.queue_items set upvotes = greatest(upvotes - 1, 0) where id = old.item_id;
  end if;
  return null;
end $$;
drop trigger if exists queue_votes_count on public.queue_votes;
create trigger queue_votes_count after insert or delete on public.queue_votes for each row execute function verd_private.count_upvote();

-- Decides day d: the queue's top question (upvotes cast before d started, at least queue_min_upvotes, not hidden)
-- becomes d's question, in place of a built-in one. Idempotent: a day already decided is left as it is.
create or replace function verd_private.open_day(d date) returns bigint
language plpgsql volatile security definer set search_path = public as $$
declare
  cut    timestamptz := verd_private.day_start(d);
  win    record;
  cur    record;
  spare  date;
begin
  if d is null or exists (select 1 from public.queue_days q where q.day = d) then
    return null;
  end if;
  if now() < cut then
    return null;   -- not started yet: its queue is still open
  end if;
  -- One decider at a time per day; anyone else goes on with the day as it is.
  if not pg_try_advisory_xact_lock(7317, hashtext(d::text)) then
    return null;
  end if;
  if exists (select 1 from public.queue_days q where q.day = d) then
    return null;
  end if;

  select i.id, i.user_id, i.text, i.answers, i.topic, c.n into win
    from public.queue_items i
    cross join lateral (select count(*)::int as n from public.queue_votes v where v.item_id = i.id and v.created_at < cut) c
   where i.status = 'queued' and i.created_at < cut
     and not verd_private.flagged('queue', i.id, i.kept_at)
     and c.n >= verd_private.cfg('queue_min_upvotes')
   order by c.n desc, i.id
   limit 1;

  select q.active_date, q.text, q.answers, q.topic, q.created_by, q.source_item into cur
    from public.questions q where q.active_date = d;

  if win.id is not null and (cur.active_date is null or (cur.created_by is null and cur.source_item is null)) then
    if cur.active_date is not null then
      -- The built-in question it replaces runs on the first free day after the last one.
      select max(q.active_date) + 1 into spare from public.questions q;
      insert into public.questions (active_date, text, answers, topic) values (spare, cur.text, cur.answers, cur.topic);
      update public.questions set text = win.text, answers = win.answers, topic = win.topic,
             created_by = win.user_id, source_item = win.id, created_at = now()
       where active_date = d;
    else
      insert into public.questions (active_date, text, answers, topic, created_by, source_item)
      values (d, win.text, win.answers, win.topic, win.user_id, win.id);
    end if;
    update public.queue_items set status = 'promoted', promoted_for = d where id = win.id;
    insert into public.queue_days (day, item_id) values (d, win.id);
    return win.id;
  end if;
  insert into public.queue_days (day, item_id) values (d, null);
  -- Housekeeping once a day: page speed numbers older than 30 days.
  delete from public.rum r where r.created_at < now() - interval '30 days';
  return null;
end $$;

revoke all on all functions in schema verd_private from public, anon, authenticated;

-- ---------- Today's question, now deciding the day first ----------
-- Volatile, because the first call of a day decides it. Adds asked_by (the asker's @name) and from_queue for a
-- question the queue picked, and next_topic only when tomorrow isn't being picked by the queue (it can't be known).
create or replace function public.get_question(d date default null)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  t     date := verd_private.today();
  k     date := coalesce(d, t);
  q     record;
  nxt   record;
  src_item bigint;
  src_by   text;
  base  jsonb;
  racing boolean;
begin
  if k > t then
    raise exception 'that question is not out yet' using errcode = '22023';
  end if;
  perform verd_private.open_day(t);
  base := jsonb_build_object('day', k, 'today', t, 'next_at', verd_private.ms(verd_private.next_day_at(now())));
  if k = t then
    racing := exists (select 1 from public.queue_items i
                       where i.status = 'queued' and i.upvotes >= verd_private.cfg('queue_min_upvotes')
                         and not verd_private.flagged('queue', i.id, i.kept_at));
    select * into nxt from verd_private.question_for(t + 1);
    base := base || jsonb_build_object('next_topic', case when racing then null else nxt.topic end, 'next_from_queue', racing);
  end if;
  select * into q from verd_private.question_for(k);
  if not found then
    return base || jsonb_build_object('text', null);
  end if;
  if q.rerun_of is null then
    select x.source_item, verd_private.handle(i.user_id) into src_item, src_by
      from public.questions x left join public.queue_items i on i.id = x.source_item
     where x.active_date = k;
  end if;
  return base || jsonb_build_object('text', q.text, 'answers', to_jsonb(q.answers), 'topic', q.topic, 'rerun_of', q.rerun_of,
    'from_queue', src_item is not null, 'asked_by', src_by);
end $$;
revoke all on function public.get_question(date) from public;
grant execute on function public.get_question(date) to anon, authenticated;

-- Voting makes sure today is decided first, so no vote is ever counted against a question that is then replaced.
create or replace function public.cast_vote(d date, c smallint, n smallint, cc text default 'XX', st text default null, ci text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  k_st text := verd_private.place(st);
  k    int;
  got  int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if d is null or d < verd_private.today() - 1 or d > verd_private.today() then
    raise exception 'that question is closed' using errcode = '22023';
  end if;
  if n is null or n < 2 or n > 4 or c is null or c < 0 or c >= n then
    raise exception 'bad answer' using errcode = '22023';
  end if;
  perform verd_private.open_day(verd_private.today());
  select array_length(q.answers, 1) into k from verd_private.question_for(d) q;
  if k is not null and c >= k then
    raise exception 'bad answer' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  insert into public.votes (day, user_id, choice, country, state, city)
  values (d, uid, c, verd_private.country(cc), k_st,
          case when k_st is null then null else verd_private.place(ci) end)
  on conflict (day, user_id) do nothing;
  get diagnostics got = row_count;
  if got > 0 then
    perform verd_private.emit_event(uid, 'vote', jsonb_build_object('kind', 'daily', 'day', d, 'choice', c));
    perform verd_private.emit_event(uid, 'first_vote_of_day', jsonb_build_object('day', verd_private.today(), 'kind', 'daily'));
  end if;
  return public.get_results(d, n, cc, st, ci);
end $$;

-- ---------- The queue ----------
-- Ask the world. The rules check runs here, then it's in the queue. Returns { id, rank, upvotes }.
create or replace function public.submit_question(q text, answers text[] default null, topic text default 'takes')
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  clean  text[];
  letters text;
  n      int;
  new_id bigint;
  born   int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if verd_private.banned(uid) then
    raise exception 'asking is blocked for you' using errcode = '42501';
  end if;
  select p.born into born from public.profiles p where p.id = uid;
  if born is not null and not verd_private.age_ok(uid) then
    raise exception 'asking is for 13 and older' using errcode = '42501';
  end if;
  q := btrim(regexp_replace(coalesce(q, ''), '\s+', ' ', 'g'));
  if q <> '' and q !~ '[?.!]$' then
    q := q || '?';
  end if;
  q := upper(left(q, 1)) || substr(q, 2);
  if char_length(q) not between 10 and 140 then
    raise exception 'questions are 10 to 140 characters' using errcode = '22023';
  end if;
  letters := regexp_replace(q, '[^A-Za-z]', '', 'g');
  if char_length(letters) >= 8 and char_length(regexp_replace(letters, '[^A-Z]', '', 'g')) * 10 > char_length(letters) * 6 then
    raise exception 'write it without all caps' using errcode = '22023';
  end if;
  clean := array(select btrim(regexp_replace(a, '\s+', ' ', 'g')) from unnest(coalesce(answers, '{}'::text[])) a
                  where btrim(coalesce(a, '')) <> '' limit 4);
  if coalesce(array_length(clean, 1), 0) = 0 then
    clean := array['Yes', 'No'];
  end if;
  if not verd_private.answers_ok(clean) then
    raise exception 'give 2 to 4 different answers, up to 30 characters each' using errcode = '22023';
  end if;
  if topic is null or topic !~ '^[a-z]{2,12}$' then
    topic := 'takes';
  end if;
  if verd_private.blocked(q || ' ' || array_to_string(clean, ' ')) then
    raise exception 'keep it friendly: no slurs, contact details, links or threats' using errcode = '22023';
  end if;
  if exists (select 1 from public.questions x where verd_private.norm_q(x.text) = verd_private.norm_q(q))
     or exists (select 1 from public.queue_items i where i.norm = verd_private.norm_q(q) and i.status <> 'removed') then
    raise exception 'that question has been asked already' using errcode = '23505';
  end if;
  select count(*) into n from public.queue_items i where i.user_id = uid and i.created_at > now() - interval '1 day';
  if n >= verd_private.cfg('queue_per_day') then
    raise exception 'that is 3 questions today, ask more tomorrow' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  insert into public.queue_items (user_id, text, answers, topic, norm)
  values (uid, q, clean, topic, verd_private.norm_q(q))
  returning id into new_id;
  perform verd_private.emit_event(uid, 'queue_submit', jsonb_build_object('item', new_id, 'key', 'q' || new_id));
  return jsonb_build_object('id', new_id, 'text', q, 'answers', to_jsonb(clean), 'upvotes', 0,
    'rank', (select count(*) + 1 from public.queue_items i where i.status = 'queued' and i.id <> new_id and i.upvotes > 0
               and not verd_private.flagged('queue', i.id, i.kept_at)));
end $$;

-- The queue, most upvoted first, a page at a time: pass the last item's upvotes and id to get the next page.
-- Hidden items and the ones you reported are left out. rank is the place in the whole queue.
create or replace function public.queue_list(lim int default 20, after_upvotes int default null, after_id bigint default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  want int  := greatest(1, least(coalesce(lim, 20), 50));
  t    date := verd_private.today();
  days int  := case when uid is null then 0 else verd_private.answered_days(uid) end;
  items jsonb;
begin
  with visible as (
    select i.*, row_number() over (order by i.upvotes desc, i.id) as rank
      from public.queue_items i
     where i.status = 'queued' and not verd_private.flagged('queue', i.id, i.kept_at)
       and not exists (select 1 from public.flags f where f.kind = 'queue' and f.item_id = i.id and f.user_id = uid)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', v.id, 'text', v.text, 'answers', to_jsonb(v.answers), 'topic', v.topic, 'upvotes', v.upvotes, 'rank', v.rank,
           'asked_by', verd_private.handle(v.user_id), 'mine', v.user_id = uid,
           'upvoted', exists (select 1 from public.queue_votes qv where qv.item_id = v.id and qv.user_id = uid),
           't', verd_private.ms(v.created_at)) order by v.upvotes desc, v.id), '[]'::jsonb)
    into items
    from (select * from visible
           where after_upvotes is null or (upvotes, -id) < (after_upvotes, -after_id)
           order by upvotes desc, id limit want) v;
  return jsonb_build_object(
    'items', items,
    'closes_at', verd_private.ms(verd_private.next_day_at(now())),
    'runs_on', t + 1,
    'min_upvotes', verd_private.cfg('queue_min_upvotes'),
    'voter_days', verd_private.cfg('queue_voter_days'),
    'my_days', days,
    'can_upvote', uid is not null and days >= verd_private.cfg('queue_voter_days'),
    'total', (select count(*) from public.queue_items i where i.status = 'queued' and not verd_private.flagged('queue', i.id, i.kept_at)));
end $$;

-- Upvote (up true) or take it back (up false). Only people who have answered queue_voter_days daily questions, never
-- your own question. Returns the item's upvotes and rank.
create or replace function public.upvote_question(qid bigint, up boolean default true)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  it   record;
  n    int;
  got  int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select * into it from public.queue_items i where i.id = qid;
  if not found or it.status <> 'queued' then
    raise exception 'that question is not in the queue' using errcode = '22023';
  end if;
  if it.user_id = uid then
    raise exception 'you can''t upvote your own question' using errcode = '22023';
  end if;
  if verd_private.answered_days(uid) < verd_private.cfg('queue_voter_days') then
    raise exception 'answer 3 daily questions to upvote' using errcode = '42501';
  end if;
  if coalesce(up, true) then
    select count(*) into n from public.queue_votes v where v.user_id = uid and v.created_at > now() - interval '1 day';
    if n >= verd_private.cfg('upvotes_per_day') then
      raise exception 'that is enough upvotes for today' using errcode = '22023';
    end if;
    insert into public.queue_votes (item_id, user_id) values (qid, uid) on conflict do nothing;
    get diagnostics got = row_count;
    if got > 0 then
      perform verd_private.emit_event(uid, 'queue_upvote', jsonb_build_object('item', qid, 'key', 'u' || qid));
    end if;
  else
    delete from public.queue_votes v where v.item_id = qid and v.user_id = uid;
  end if;
  select i.upvotes into n from public.queue_items i where i.id = qid;
  return jsonb_build_object('id', qid, 'upvotes', n, 'upvoted', coalesce(up, true),
    'rank', (select count(*) + 1 from public.queue_items i where i.status = 'queued' and (i.upvotes, -i.id) > (n, -qid)
               and not verd_private.flagged('queue', i.id, i.kept_at)));
end $$;

-- Your questions: where each stands ("In queue · #4 · 38 upvotes"), or the day it ran.
create or replace function public.my_queue()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', i.id, 'text', i.text, 'answers', to_jsonb(i.answers), 'topic', i.topic, 'status',
             case when i.status = 'queued' and verd_private.flagged('queue', i.id, i.kept_at) then 'held' else i.status end,
             'upvotes', i.upvotes, 'promoted_for', i.promoted_for, 'why', i.removed_why, 't', verd_private.ms(i.created_at),
             'rank', case when i.status = 'queued' then
               (select count(*) + 1 from public.queue_items x where x.status = 'queued' and (x.upvotes, -x.id) > (i.upvotes, -i.id)
                  and not verd_private.flagged('queue', x.id, x.kept_at)) end)
           order by i.created_at desc)
      from (select * from public.queue_items y where y.user_id = uid order by y.created_at desc limit 50) i), '[]'::jsonb);
end $$;

-- Take back your own question while it's in the queue.
create or replace function public.withdraw_question(qid bigint)
returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  update public.queue_items set status = 'removed', removed_why = 'withdrawn'
   where id = qid and user_id = auth.uid() and status = 'queued';
  if not found then
    raise exception 'that question is not yours to take back' using errcode = '22023';
  end if;
end $$;

-- ---------- Comments on a daily question ----------
-- A day's comments, newest first, a page at a time (before_id = the last id you have). Today's only once you've answered
-- it; earlier days' for everyone. Yours show while they wait for a moderator.
create or replace function public.day_comments(d date, before_id bigint default null, lim int default 30)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  t    date := verd_private.today();
  want int  := greatest(1, least(coalesce(lim, 30), 50));
  voted boolean;
begin
  if d is null or d > t then
    raise exception 'that question is not out yet' using errcode = '22023';
  end if;
  voted := uid is not null and exists (select 1 from public.votes v where v.day = d and v.user_id = uid);
  if d = t and not voted then
    return jsonb_build_object('open', false, 'items', '[]'::jsonb);
  end if;
  return jsonb_build_object(
    'open', true,
    'can_write', voted and verd_private.cannot_write(uid) is null,
    'why_not', case when not voted then 'answer first' else verd_private.cannot_write(uid) end,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'body', c.body, 'side', c.side, 'mine', c.user_id = uid,
               'by', verd_private.handle(c.user_id), 'status', c.status, 't', verd_private.ms(c.created_at)) order by c.id desc)
        from (select * from public.day_comments x
               where x.day = d and (before_id is null or x.id < before_id)
                 and (x.user_id = uid or (x.status = 'approved' and not verd_private.flagged('day_comment', x.id, x.kept_at)
                      and not verd_private.blocked_either(uid, x.user_id)))
                 and not exists (select 1 from public.flags f where f.kind = 'day_comment' and f.item_id = x.id and f.user_id = uid)
               order by x.id desc limit want) c), '[]'::jsonb));
end $$;

create or replace function public.add_day_comment(d date, body text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  why  text := verd_private.cannot_write(uid);
  mine smallint;
  n    int;
  last timestamptz;
  st   text;
  new_id bigint;
begin
  if why is not null then
    raise exception '%', why using errcode = '42501';
  end if;
  select v.choice into mine from public.votes v where v.day = d and v.user_id = uid;
  if mine is null then
    raise exception 'answer first' using errcode = '42501';
  end if;
  body := btrim(regexp_replace(coalesce(body, ''), '\s+', ' ', 'g'));
  if char_length(body) not between 1 and 280 then
    raise exception 'comments are up to 280 characters' using errcode = '22023';
  end if;
  if verd_private.blocked(body) then
    raise exception 'keep it friendly: no slurs, contact details, links or threats' using errcode = '22023';
  end if;
  select count(*), max(c.created_at) into n, last from public.day_comments c where c.user_id = uid and c.created_at > now() - interval '1 day';
  if n >= verd_private.cfg('day_comments_per_day') then
    raise exception 'that is enough comments for today' using errcode = '22023';
  end if;
  if last > now() - make_interval(secs => verd_private.cfg('day_comment_gap_seconds')) then
    raise exception 'wait a few seconds' using errcode = '22023';
  end if;
  st := case when verd_private.review_first() then 'pending' else 'approved' end;
  insert into public.day_comments (day, user_id, side, body, status) values (d, uid, mine, body, st) returning id into new_id;
  return jsonb_build_object('id', new_id, 'status', st);
end $$;

create or replace function public.delete_day_comment(cid bigint)
returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  delete from public.day_comments c where c.id = cid and c.user_id = auth.uid();
end $$;

-- ---------- Reports with a reason ----------
-- kind: 'queue' or 'day_comment'. Hidden for you at once; for everyone at hide_at_reports.
create or replace function public.flag_item(kind text, iid bigint, reason text)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  n   int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if kind not in ('queue', 'day_comment') or reason not in ('offensive', 'spam', 'personal', 'duplicate', 'other') then
    raise exception 'bad report' using errcode = '22023';
  end if;
  if (kind = 'queue' and not exists (select 1 from public.queue_items i where i.id = iid))
     or (kind = 'day_comment' and not exists (select 1 from public.day_comments c where c.id = iid)) then
    raise exception 'nothing to report' using errcode = '22023';
  end if;
  select count(*) into n from public.flags f where f.user_id = uid and f.created_at > now() - interval '1 day';
  if n >= verd_private.cfg('reports_per_day') then
    raise exception 'that is enough reports for today' using errcode = '22023';
  end if;
  insert into public.flags (kind, item_id, user_id, reason) values (kind, iid, uid, reason) on conflict do nothing;
end $$;

-- Each reason and how many gave it, for one reported item.
create or replace function verd_private.reasons(k text, iid bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(x.reason, x.n), '{}'::jsonb)
    from (select f.reason, count(*) as n from public.flags f where f.kind = k and f.item_id = iid group by f.reason) x
$$;
revoke all on function verd_private.reasons(text, bigint) from public, anon, authenticated;

-- Moderators: everything reported, most reported first, with each reason's count; and comments waiting.
create or replace function public.flagged_items()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not verd_private.is_mod(auth.uid()) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'reported', coalesce((
      select jsonb_agg(r order by (r->>'reports')::int desc, (r->>'id')::bigint)
        from (select jsonb_build_object('kind', f.kind, 'id', f.item_id, 'reports', count(*),
                       'reasons', verd_private.reasons(f.kind, f.item_id),
                       'text', case f.kind when 'queue' then (select i.text from public.queue_items i where i.id = f.item_id)
                                           else (select c.body from public.day_comments c where c.id = f.item_id) end,
                       'hidden', case f.kind when 'queue' then verd_private.flagged('queue', f.item_id, (select i.kept_at from public.queue_items i where i.id = f.item_id))
                                             else verd_private.flagged('day_comment', f.item_id, (select c.kept_at from public.day_comments c where c.id = f.item_id)) end) as r
                from public.flags f
               where (f.kind = 'queue' and exists (select 1 from public.queue_items i where i.id = f.item_id and i.status = 'queued'
                                                    and (i.kept_at is null or f.created_at > i.kept_at)))
                  or (f.kind = 'day_comment' and exists (select 1 from public.day_comments c where c.id = f.item_id and c.status <> 'rejected'
                                                    and (c.kept_at is null or f.created_at > c.kept_at)))
               group by f.kind, f.item_id) x), '[]'::jsonb),
    'waiting', coalesce((
      select jsonb_agg(jsonb_build_object('kind', 'day_comment', 'id', c.id, 'text', c.body, 'day', c.day) order by c.id)
        from (select * from public.day_comments x where x.status = 'pending' order by x.id limit 100) c), '[]'::jsonb));
end $$;

-- keep: it stays up (reports so far no longer count). remove: a queue question leaves the queue, a comment is rejected.
-- approve: a waiting comment goes up.
create or replace function public.moderate_item(kind text, iid bigint, decision text, why text default null)
returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if not verd_private.is_mod(auth.uid()) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  if decision not in ('keep', 'remove', 'approve') or kind not in ('queue', 'day_comment') then
    raise exception 'bad decision' using errcode = '22023';
  end if;
  if kind = 'queue' then
    update public.queue_items set kept_at = case when decision = 'remove' then kept_at else now() end,
           status = case when decision = 'remove' and status = 'queued' then 'removed' else status end,
           removed_why = case when decision = 'remove' then coalesce(left(why, 200), 'removed by a moderator') else removed_why end
     where id = iid;
  else
    update public.day_comments set kept_at = case when decision = 'remove' then kept_at else now() end,
           status = case decision when 'remove' then 'rejected' when 'approve' then 'approved' else status end
     where id = iid;
  end if;
end $$;

-- ---------- Page speed from real phones ----------
-- Up to 12 numbers a call, 60 an hour per person. Names: lcp, inp, cls (x1000), ttfb, fcp, and Verd's marks.
create or replace function public.record_rum(m jsonb)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  n   int;
  k   text;
  v   jsonb;
  rt  text := nullif(m->>'route', '');
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if m is null or jsonb_typeof(m) <> 'object' or jsonb_typeof(m->'v') <> 'object' or pg_column_size(m) > 2048 then
    raise exception 'bad payload' using errcode = '22023';
  end if;
  if rt is not null and rt !~ '^[a-z]{2,20}$' then rt := null; end if;
  select count(*) into n from public.rum r where r.user_id = uid and r.created_at > now() - interval '1 hour';
  if n >= 60 then
    return;
  end if;
  for k, v in select * from jsonb_each(m->'v') limit 12 loop
    if k ~ '^[a-z_]{2,40}$' and jsonb_typeof(v) = 'number' and (v::text)::real >= 0 and (v::text)::real < 600000 then
      insert into public.rum (user_id, metric, value, route) values (uid, k, (v::text)::real, rt);
    end if;
  end loop;
end $$;

-- Editors: the 75th percentile of each number over the last 7 days, and how many samples.
create or replace function public.rum_summary()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not verd_private.is_editor(auth.uid()) then
    raise exception 'editors only' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_object_agg(x.metric, jsonb_build_object('p75', x.p75, 'n', x.n))
      from (select r.metric, round(percentile_cont(0.75) within group (order by r.value)::numeric, 1) as p75, count(*) as n
              from public.rum r where r.created_at > now() - interval '7 days' group by r.metric) x), '{}'::jsonb);
end $$;

-- ---------- Who can call what ----------
revoke all on all functions in schema verd_private from public, anon, authenticated;
revoke all on function public.submit_question(text, text[], text) from public, anon;
revoke all on function public.queue_list(int, int, bigint) from public;
revoke all on function public.upvote_question(bigint, boolean) from public, anon;
revoke all on function public.my_queue() from public, anon;
revoke all on function public.withdraw_question(bigint) from public, anon;
revoke all on function public.day_comments(date, bigint, int) from public;
revoke all on function public.add_day_comment(date, text) from public, anon;
revoke all on function public.delete_day_comment(bigint) from public, anon;
revoke all on function public.flag_item(text, bigint, text) from public, anon;
revoke all on function public.flagged_items() from public, anon;
revoke all on function public.moderate_item(text, bigint, text, text) from public, anon;
revoke all on function public.record_rum(jsonb) from public, anon;
revoke all on function public.rum_summary() from public, anon;
revoke all on function public.cast_vote(date, smallint, smallint, text, text, text) from public, anon;
grant execute on function public.queue_list(int, int, bigint) to anon, authenticated;
grant execute on function public.day_comments(date, bigint, int) to anon, authenticated;
grant execute on function public.submit_question(text, text[], text) to authenticated;
grant execute on function public.upvote_question(bigint, boolean) to authenticated;
grant execute on function public.my_queue() to authenticated;
grant execute on function public.withdraw_question(bigint) to authenticated;
grant execute on function public.add_day_comment(date, text) to authenticated;
grant execute on function public.delete_day_comment(bigint) to authenticated;
grant execute on function public.flag_item(text, bigint, text) to authenticated;
grant execute on function public.flagged_items() to authenticated;
grant execute on function public.moderate_item(text, bigint, text, text) to authenticated;
grant execute on function public.record_rum(jsonb) to authenticated;
grant execute on function public.rum_summary() to authenticated;
grant execute on function public.cast_vote(date, smallint, smallint, text, text, text) to authenticated;

-- ---------- Every hour, where pg_cron is switched on ----------
-- Supabase: Database > Extensions > pg_cron. Without it the first visit of each day decides it (get_question).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('verd-close-day', '2 * * * *', 'select verd_private.open_day(verd_private.today())');
  end if;
exception when others then
  raise notice 'pg_cron job not scheduled: %', sqlerrm;
end $$;
