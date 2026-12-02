-- Reward events (Thread 1 foundation). One row per thing someone did that a reward could count: Thread 3's reward
-- engine reads this table; nothing here awards anything yet. The page never reads it.
--
-- Authoritative events are written by the database inside the function that does the action
-- (verd_private.emit_event), so a vote can't be faked by calling an API. The page may record only what only the page
-- sees (share, invite_created) through record_event, rate limited and kept once per key.
-- The contract (types, payload shapes) is in CHANGELOG-thread-1.md and docs/CONTRACT-thread-1.md.


create table if not exists public.events (
  id         uuid        primary key default gen_random_uuid(),   -- the reward engine's idempotency key
  user_id    uuid        not null references auth.users (id) on delete cascade,
  type       text        not null check (type in ('vote', 'first_vote_of_day', 'share', 'queue_submit', 'queue_upvote',
               'invite_created', 'argument_posted', 'argument_upvoted', 'mind_changed', 'friend_ask_created',
               'friend_answer', 'helpful_marked')),
  payload    jsonb       not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 4096),
  created_at timestamptz not null default now()
);
create index if not exists events_user_time on public.events (user_id, created_at desc);
create index if not exists events_type_time on public.events (type, created_at desc);
-- One first_vote_of_day per person per day, and an event the page sends twice (a retry) is kept once.
create unique index if not exists events_first_vote_once on public.events (user_id, (payload->>'day')) where type = 'first_vote_of_day';
create unique index if not exists events_key_once on public.events (user_id, type, (payload->>'key')) where payload ? 'key';

alter table public.events enable row level security;
revoke all on public.events from public, anon, authenticated;

-- Records an event for someone. Returns its id, or null when it was already recorded (the unique indexes above).
create or replace function verd_private.emit_event(uid uuid, t text, p jsonb default '{}'::jsonb)
returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare
  new_id uuid;
begin
  if uid is null then return null; end if;
  insert into public.events (user_id, type, payload) values (uid, t, coalesce(p, '{}'::jsonb))
  on conflict do nothing
  returning id into new_id;
  return new_id;
end $$;
revoke all on function verd_private.emit_event(uuid, text, jsonb) from public, anon, authenticated;

-- From the page: only what only the page sees. 60 an hour each.
create or replace function public.record_event(t text, p jsonb default '{}'::jsonb)
returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  n    int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if t is null or t not in ('share', 'invite_created') then
    raise exception 'not an event the page records' using errcode = '22023';
  end if;
  if p is null or jsonb_typeof(p) <> 'object' or pg_column_size(p) > 2048 then
    raise exception 'bad payload' using errcode = '22023';
  end if;
  select count(*) into n from public.events e where e.user_id = uid and e.type = t and e.created_at > now() - interval '1 hour';
  if n >= 60 then
    raise exception 'too many events, wait a moment' using errcode = '22023';
  end if;
  return verd_private.emit_event(uid, t, p);
end $$;
revoke all on function public.record_event(text, jsonb) from public, anon;
grant execute on function public.record_event(text, jsonb) to authenticated;

-- Voting records the vote, and the day's first vote, once each. Otherwise exactly as before.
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
