-- Measurement and scheduled jobs (Thread 3).
--
-- Measurement: a few named moments, logged by Verd itself (no third-party tracker), with a random id per browser
-- and never anything anyone wrote. Friends content never reaches it: an ask is logged as "an ask was made, of this
-- kind", nothing more. Only moderators can read it, and only as totals (admin_metrics).
--
-- Jobs: expire asks, settle predictions and the reward catch-up, the daily "yesterday's verdict" and Sunday's weekly
-- recap notes, and the weekly and monthly seasons. Each is safe to run any number of times and is logged in
-- verd_private.job_log, next to Debates' jobs (same table, same shape: whichever migration runs first makes it). They
-- run every 15 minutes from pg_cron where it's switched on, and lazily otherwise.

create table if not exists public.metric_events (
  id         bigint generated always as identity primary key,
  sid        text not null check (sid ~ '^[A-Za-z0-9_-]{8,40}$'),
  user_id    uuid references auth.users (id) on delete set null,
  name       text not null check (name in ('view_question', 'vote', 'view_verdict', 'predict_set', 'share_tap', 'invite_created',
                 'signin_prompt_shown', 'signin_completed', 'friend_ask_created', 'friend_answer_guest', 'debate_argument_posted',
                 'mind_changed', 'queue_submit', 'queue_upvote', 'top10_entered', 'return_next_day', 'push_opt_in',
                 'view_friends', 'friend_answer', 'view_debates')),
  props      jsonb not null default '{}'::jsonb check (jsonb_typeof(props) = 'object' and pg_column_size(props) <= 400),
  day        date not null,
  created_at timestamptz not null default now()
);
create index if not exists metric_events_by_time on public.metric_events (created_at);
create index if not exists metric_events_by_name on public.metric_events (name, day);
create index if not exists metric_events_by_sid on public.metric_events (sid, day);
alter table public.metric_events enable row level security;
revoke all on public.metric_events from public, anon, authenticated;

create table if not exists verd_private.job_log (
  id     bigint generated always as identity primary key,
  job    text not null,
  ran_at timestamptz not null default now(),
  ms     int,
  result jsonb
);
create index if not exists job_log_by_time on verd_private.job_log (ran_at);

create table if not exists verd_private.season_closes (
  season    text primary key,     -- 2026-W49 or 2026-12
  closed_at timestamptz not null default now()
);
-- Your best finish on the friends XP board, per kind of season, kept after the boards reset.
create table if not exists public.season_best (
  user_id   uuid not null references auth.users (id) on delete cascade,
  kind      text not null check (kind in ('week', 'month')),
  best_rank int  not null check (best_rank >= 1),
  of_people int  not null,
  season    text not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind)
);
alter table public.season_best enable row level security;
revoke all on public.season_best from public, anon, authenticated;
revoke all on all tables in schema verd_private from public, anon, authenticated;

-- ---------- Logging, from the page ----------
-- A batch of up to 20 moments: [{ n: name, p: { ms, space, kind, how, what, step, first } }]. Only those keys,
-- short values only. 300 an hour per browser.
create or replace function public.log_metrics(sid text, batch jsonb)
returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  x    jsonb;
  pr   jsonb;
  n    int := 0;
  k    text;
  v    jsonb;
begin
  if sid is null or sid !~ '^[A-Za-z0-9_-]{8,40}$' then raise exception 'bad id' using errcode = '22023'; end if;
  if batch is null or jsonb_typeof(batch) <> 'array' or jsonb_array_length(batch) > 20 then raise exception 'bad batch' using errcode = '22023'; end if;
  if (select count(*) from public.metric_events m where m.sid = log_metrics.sid and m.created_at > now() - interval '1 hour') >= 300 then return 0; end if;
  for x in select * from jsonb_array_elements(batch) loop
    continue when jsonb_typeof(x) <> 'object' or jsonb_typeof(x -> 'n') <> 'string';
    pr := '{}'::jsonb;
    if jsonb_typeof(x -> 'p') = 'object' then
      for k, v in select * from jsonb_each(x -> 'p') loop
        if k in ('ms', 'space', 'kind', 'how', 'what', 'step', 'first')
           and (jsonb_typeof(v) = 'number' or jsonb_typeof(v) = 'boolean' or (jsonb_typeof(v) = 'string' and char_length(v #>> '{}') <= 24)) then
          pr := pr || jsonb_build_object(k, v);
        end if;
      end loop;
    end if;
    begin
      insert into public.metric_events (sid, user_id, name, props, day) values (log_metrics.sid, auth.uid(), x ->> 'n', pr, verd_private.today());
      n := n + 1;
    exception when check_violation then null;   -- a name Verd doesn't log
    end;
  end loop;
  return n;
end $$;

-- ---------- The numbers (moderators only, totals only) ----------
create or replace function verd_private.kpis(a timestamptz, b timestamptz) returns jsonb
language sql stable security definer set search_path = public as $$
  with m as (select * from public.metric_events e where e.created_at >= a and e.created_at < b),
       per as (select sid, day, bool_or(name = 'view_question') as viewed, bool_or(name = 'vote') as voted,
                      bool_or(name = 'view_verdict') as verdict, bool_or(name = 'share_tap') as shared,
                      bool_or(name = 'signin_prompt_shown') as prompted, bool_or(name = 'signin_completed') as signed
                 from m group by sid, day),
       act as (select distinct sid, day from public.metric_events e where e.created_at >= a - interval '1 day' and e.created_at < b)
  select jsonb_build_object(
    'sessions', (select count(*) from per),
    'time_to_first_vote_ms', (select percentile_cont(.5) within group (order by (props ->> 'ms')::numeric)
                                from m where name = 'vote' and (props ->> 'first')::boolean and (props ->> 'ms') ~ '^[0-9.]+$'),
    'vote_rate', (select round(100.0 * count(*) filter (where voted) / nullif(count(*) filter (where viewed), 0), 1) from per),
    'share_rate', (select round(100.0 * count(*) filter (where shared) / nullif(count(*) filter (where verdict), 0), 1) from per),
    'next_day_return_rate', (select round(100.0 * count(*) filter (where exists (select 1 from act y where y.sid = x.sid and y.day = x.day + 1))
                                          / nullif(count(*), 0), 1)
                               from act x where x.day < (b at time zone 'America/Los_Angeles')::date - 1 and x.day >= (a at time zone 'America/Los_Angeles')::date),
    'friend_ask_answer_rate', (select round(100.0 * count(*) filter (where exists (select 1 from public.friend_responses r where r.post_id = p.id)) / nullif(count(*), 0), 1)
                                 from public.friend_posts p where p.created_at >= a and p.created_at < b),
    'guest_to_account_rate', (select round(100.0 * count(*) filter (where signed) / nullif(count(*) filter (where prompted), 0), 1) from per),
    'friend_guest_answers', (select count(*) from m where name = 'friend_answer_guest'))
$$;

create or replace function public.admin_metrics(days int default 14)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  first_at timestamptz := (select min(e.created_at) from public.metric_events e);
  span     int := least(greatest(coalesce(days, 14), 1), 90);
begin
  if not verd_private.is_mod(auth.uid()) then raise exception 'moderators only' using errcode = '42501'; end if;
  return jsonb_build_object(
    'since', verd_private.ms(first_at),
    'now', verd_private.kpis(now() - interval '7 days', now()),
    'before', verd_private.kpis(now() - interval '14 days', now() - interval '7 days'),
    'baseline', case when first_at is not null then verd_private.kpis(first_at, first_at + interval '7 days') end,
    'daily', coalesce((select jsonb_agg(jsonb_build_object('day', d.day, 'counts', d.counts) order by d.day desc)
                         from (select e.day, jsonb_object_agg(e.name, e.n) as counts
                                 from (select day, name, count(*)::int as n from public.metric_events
                                        where day > verd_private.today() - span group by day, name) e
                                group by e.day) d), '[]'::jsonb),
    'jobs', coalesce((select jsonb_agg(jsonb_build_object('job', j.job, 't', verd_private.ms(j.ran_at), 'result', case when j.failed then null else j.result end,
                                                        'error', case when j.failed then j.result ->> 'error' end) order by j.ran_at desc)
                        from (select l.*, jsonb_typeof(l.result) = 'object' and l.result ? 'error' as failed
                                from verd_private.job_log l order by l.ran_at desc limit 10) j), '[]'::jsonb));
end $$;

-- ---------- Jobs ----------
create or replace function verd_private.job(name text, sql text) returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  t0  timestamptz := clock_timestamp();
  res text;
begin
  begin
    execute sql into res;
    insert into verd_private.job_log (job, ms, result) values (name, extract(epoch from clock_timestamp() - t0) * 1000, to_jsonb(left(res, 200)));
  exception when others then
    insert into verd_private.job_log (job, ms, result) values (name, extract(epoch from clock_timestamp() - t0) * 1000, jsonb_build_object('error', left(sqlerrm, 300)));
  end;
  return res;
end $$;

-- Daily: "Yesterday's verdict dropped" for everyone who answered yesterday (their daily-question setting and hour
-- apply when it's pushed). Sunday: the weekly recap note.
create or replace function verd_private.daily_notes() returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  y date := verd_private.today() - 1;
  n int := 0;
  u uuid;
begin
  for u in select v.user_id from public.votes v where v.day = y loop
    perform verd_private.notify(u, 'daily', 'verdict', null, 'Yesterday''s verdict dropped. See how the world answered.', '/archive', 'verdict:' || y);
    n := n + 1;
  end loop;
  if extract(isodow from verd_private.today()) = 7 then
    for u in select distinct v.user_id from public.votes v where v.day > verd_private.today() - 7 loop
      perform verd_private.notify(u, 'recap', 'recap', null, 'Your week on Verd is ready: answers, your rarest take and your best friend match.', '/me',
                                  'recap:' || to_char(verd_private.today(), 'IYYY-IW'));
    end loop;
  end if;
  return n;
end $$;

-- Seasons: the friends XP board resets every week (and every month); when one closes, everyone's finish among
-- themselves and their friends is kept if it's their best.
create or replace function verd_private.close_seasons() returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  t   date := verd_private.today();
  pw  date := (date_trunc('week', t) - interval '7 days')::date;     -- last week's Monday
  pm  date := (date_trunc('month', t) - interval '1 month')::date;   -- last month's first day
  s   record;
  n   int := 0;
begin
  for s in select 'week' as kind, to_char(pw, 'IYYY-"W"IW') as season, pw as a, pw + 7 as b
           union all select 'month', to_char(pm, 'YYYY-MM'), pm, (pm + interval '1 month')::date loop
    continue when exists (select 1 from verd_private.season_closes c where c.season = s.season);
    insert into public.season_best (user_id, kind, best_rank, of_people, season)
    select r.uid, s.kind, r.rnk, r.ofp, s.season
      from (select me.uid,
                   1 + (select count(*) from (select f from verd_private.friends_of(me.uid) f) ff
                         where (select coalesce(sum(l.xp), 0) from verd_private.xp_ledger l where l.user_id = ff.f and l.day >= s.a and l.day < s.b) > me.xp) as rnk,
                   1 + (select count(*) from verd_private.friends_of(me.uid)) as ofp
              from (select l.user_id as uid, sum(l.xp) as xp from verd_private.xp_ledger l where l.day >= s.a and l.day < s.b group by l.user_id having sum(l.xp) > 0) me) r
     where r.ofp >= 2
    on conflict (user_id, kind) do update set best_rank = excluded.best_rank, of_people = excluded.of_people, season = excluded.season, updated_at = now()
      where excluded.best_rank < public.season_best.best_rank;
    insert into verd_private.season_closes (season) values (s.season) on conflict do nothing;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Everything, in order. Each job is logged; one failing doesn't stop the others.
create or replace function verd_private.run_jobs() returns jsonb
language plpgsql volatile security definer set search_path = public as $$
begin
  return jsonb_build_object(
    'expire_asks', verd_private.job('expire_asks', 'select verd_private.expire_asks()::text'),
    'rewards', verd_private.job('reward_catch_up', 'select verd_private.reward_catch_up(2000)::text'),
    'notes', verd_private.job('daily_notes', 'select verd_private.daily_notes()::text'),
    'seasons', verd_private.job('close_seasons', 'select verd_private.close_seasons()::text'),
    'metrics', verd_private.job('prune_metrics', 'with d as (delete from public.metric_events where created_at < now() - interval ''400 days'' returning 1) select count(*)::text from d'));
end $$;

-- Your friends XP board this week and this month, and your best finishes.
create or replace function public.my_seasons()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  t   date := verd_private.today();
  wk  date := date_trunc('week', t)::date;
  mo  date := date_trunc('month', t)::date;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  return jsonb_build_object(
    'week', (select coalesce(jsonb_agg(x order by (x ->> 'xp')::int desc, x ->> 'name'), '[]'::jsonb) from (
              select verd_private.person(p) || jsonb_build_object('me', p = uid,
                       'xp', (select coalesce(sum(l.xp), 0)::int from verd_private.xp_ledger l where l.user_id = p and l.day >= wk)) as x
                from (select uid as p union select f from verd_private.friends_of(uid) f) ppl) z),
    'month', (select coalesce(jsonb_agg(x order by (x ->> 'xp')::int desc, x ->> 'name'), '[]'::jsonb) from (
              select verd_private.person(p) || jsonb_build_object('me', p = uid,
                       'xp', (select coalesce(sum(l.xp), 0)::int from verd_private.xp_ledger l where l.user_id = p and l.day >= mo)) as x
                from (select uid as p union select f from verd_private.friends_of(uid) f) ppl) z),
    'best', coalesce((select jsonb_object_agg(b.kind, jsonb_build_object('rank', b.best_rank, 'of', b.of_people, 'season', b.season))
                        from public.season_best b where b.user_id = uid), '{}'::jsonb));
end $$;

-- pg_cron, where the project has it switched on (Database > Extensions > pg_cron): every 15 minutes.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'verd-thread3-jobs';
    perform cron.schedule('verd-thread3-jobs', '*/15 * * * *', 'select verd_private.run_jobs()');
  end if;
end $$;

revoke all on all functions in schema verd_private from public, anon, authenticated;
revoke all on function public.log_metrics(text, jsonb) from public;
grant execute on function public.log_metrics(text, jsonb) to anon, authenticated;
revoke all on function public.admin_metrics(int) from public, anon;
grant execute on function public.admin_metrics(int) to authenticated;
revoke all on function public.my_seasons() from public, anon;
grant execute on function public.my_seasons() to authenticated;

-- Identity columns come with sequences, which the browser roles never need.
revoke all on all sequences in schema public from public, anon, authenticated;
