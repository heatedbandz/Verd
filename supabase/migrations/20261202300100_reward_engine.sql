-- The reward engine (Thread 3): reads public.events (Thread 1) and turns what people did into XP, levels, streaks,
-- freezes, stats and badges. The rules are the ones in rewards.js; tests/db-rewards.test.mjs checks the two agree.
--
-- Idempotent by construction: every award is a row in verd_private.xp_ledger keyed by (person, event, kind), so an
-- event processed twice awards nothing twice, and every stat is counted again from its sources (votes, predictions,
-- events, the ledger) rather than added to. It runs on write (a trigger on public.events) and in a catch-up pass
-- (verd_private.reward_catch_up, from the scheduled jobs and lazily from my_stats). Events from features that aren't
-- live yet simply never arrive, and nothing tells anyone about them.

-- Thread 2 needs debate_closed_mvp, and Predict needs predict_scored and guess_right: event types are a name, and
-- the engine ignores types it has no rule for. Only the database's own functions can write events (emit_event).
alter table public.events drop constraint if exists events_type_check;
alter table public.events drop constraint if exists events_type_name;
alter table public.events add constraint events_type_name check (type ~ '^[a-z0-9_]{2,40}$');

-- ---------- The rules (the same as rewards.js XP and DAILY_CAP) ----------
create table if not exists verd_private.reward_rules (
  kind  text primary key,
  xp    int  not null check (xp >= 0),
  grp   text not null,
  who   text not null check (who in ('actor', 'author'))
);
create table if not exists verd_private.reward_caps (
  grp text primary key,
  cap int not null check (cap >= 0)
);
insert into verd_private.reward_rules (kind, xp, grp, who) values
  ('vote', 10, 'votes', 'actor'), ('first_of_day', 5, 'votes', 'actor'), ('ask_answered', 10, 'votes', 'actor'),
  ('debate_vote', 10, 'votes', 'actor'), ('predict_close', 10, 'predict', 'actor'), ('predict_mind', 25, 'predict', 'actor'),
  ('guess_right', 5, 'guess', 'actor'),
  ('respect_received', 4, 'upvotes', 'author'), ('upvote_received', 1, 'upvotes', 'author'), ('mind_changed', 10, 'minds', 'author'),
  ('helpful_marked', 8, 'helpful', 'author'), ('top10_entered', 30, 'top', 'author'), ('question_of_day', 100, 'top', 'author')
on conflict (kind) do update set xp = excluded.xp, grp = excluded.grp, who = excluded.who;
insert into verd_private.reward_caps (grp, cap) values
  ('votes', 60), ('predict', 25), ('guess', 20), ('upvotes', 40), ('minds', 100), ('helpful', 40), ('top', 130)
on conflict (grp) do update set cap = excluded.cap;

-- ---------- What the engine keeps ----------
create table if not exists verd_private.xp_ledger (
  user_id    uuid not null references auth.users (id) on delete cascade,
  event_id   uuid not null,
  kind       text not null,
  xp         int  not null check (xp >= 0),
  day        date not null,
  created_at timestamptz not null default now(),
  primary key (user_id, event_id, kind)
);
create index if not exists xp_ledger_by_day on verd_private.xp_ledger (user_id, day);
create index if not exists xp_ledger_by_time on verd_private.xp_ledger (created_at);

create table if not exists verd_private.events_done (
  event_id     uuid primary key,
  processed_at timestamptz not null default now()
);

-- Predict the split: one guess a day, before the reveal. It's scored against the day's final split once the day
-- closes (so nobody can read the live count and game it), and the score becomes a predict_scored event.
create table if not exists public.predictions (
  user_id    uuid not null references auth.users (id) on delete cascade,
  day        date not null,
  guess      smallint not null check (guess between 0 and 100),
  choice     smallint check (choice between 0 and 3),
  off        smallint check (off between 0 and 100),
  created_at timestamptz not null default now(),
  scored_at  timestamptz,
  primary key (user_id, day)
);
-- A hit is within 10 points, the line that earns XP. Debates' Top Oracles board reads it.
alter table public.predictions add column if not exists correct boolean generated always as (off <= 10) stored;
create index if not exists predictions_unscored on public.predictions (day) where scored_at is null;
create index if not exists predictions_by_time on public.predictions (created_at);

create table if not exists public.user_stats (
  user_id         uuid primary key references auth.users (id) on delete cascade,
  xp              int  not null default 0,
  level           int  not null default 1,
  streak          int  not null default 0,
  longest_streak  int  not null default 0,
  freezes         int  not null default 1,
  last_day        date,
  respect         int  not null default 0,     -- upvotes you gave to the other side of a debate
  minds_changed   int  not null default 0,     -- minds your arguments changed
  oracle_accuracy int,                         -- 100 minus your average miss in Predict, null before the first
  oracle_n        int  not null default 0,
  oracle3         int  not null default 0,     -- predictions within 3 points
  advisor_score   int  not null default 0,     -- your replies marked most helpful
  minority        int  not null default 0,     -- days you sided with under half the world
  first50         int  not null default 0,     -- days you were among the first 50 votes
  top10           int  not null default 0,
  qotd            int  not null default 0,
  mvp             int  not null default 0,
  answered        int  not null default 0,
  tier            text not null default 'Newcomer',
  opinion_type    text,
  opinion_at      date,
  updated_at      timestamptz not null default now()
);
create index if not exists user_stats_by_xp on public.user_stats (xp desc);
create index if not exists user_stats_by_time on public.user_stats (updated_at);

create table if not exists public.badges (
  id     text primary key,
  family text not null,
  name   text not null,
  step   int  not null,
  how    text not null
);
insert into public.badges (id, family, name, step, how) values
  ('streak_3', 'streak', 'Streak', 3, '3-day streak'), ('streak_7', 'streak', 'Streak', 7, '7-day streak'),
  ('streak_30', 'streak', 'Streak', 30, '30-day streak'), ('streak_100', 'streak', 'Streak', 100, '100-day streak'),
  ('rare_5', 'rare', 'Rare Take', 5, 'Side with the minority 5 times'),
  ('oracle_5', 'oracle', 'Oracle', 5, 'Predict within 3% 5 times'),
  ('peacemaker_1', 'peacemaker', 'Peacemaker', 1, 'Change 3 minds, or give 25 Respect upvotes'),
  ('advisor_5', 'advisor', 'Advisor', 5, '5 most-helpful replies'),
  ('first50_1', 'first50', 'First 50', 1, 'Vote within the first 50 on a question'),
  ('top10_1', 'top10', 'Top 10', 1, 'Write a question or start a debate that makes a Top 10'),
  ('qotd_1', 'qotd', 'Question of the Day', 1, 'Write the Question of the Day')
on conflict (id) do update set family = excluded.family, name = excluded.name, step = excluded.step, how = excluded.how;

create table if not exists public.user_badges (
  user_id   uuid not null references auth.users (id) on delete cascade,
  badge_id  text not null references public.badges (id) on delete cascade,
  earned_at timestamptz not null default now(),
  seen      boolean not null default false,
  primary key (user_id, badge_id)
);
create index if not exists user_badges_by_time on public.user_badges (earned_at);

alter table public.predictions enable row level security;
alter table public.user_stats  enable row level security;
alter table public.badges      enable row level security;
alter table public.user_badges enable row level security;
revoke all on public.predictions, public.user_stats, public.badges, public.user_badges from public, anon, authenticated;
revoke all on all tables in schema verd_private from public, anon, authenticated;

-- ---------- Levels (rewards.js levelStart) ----------
create or replace function verd_private.level_start(l int) returns int
language sql immutable as $$
  select case when l <= 1 then 0 else (round(40 * power(l - 1, 1.7) / 5) * 5)::int end
$$;
create or replace function verd_private.level_for(xp int) returns int
language sql immutable as $$
  select coalesce(max(l), 1) from generate_series(1, 30) l where verd_private.level_start(l) <= greatest(xp, 0)
$$;
create or replace function verd_private.tier_for(l int) returns text
language sql immutable as $$
  select case when l >= 30 then 'Icon' when l >= 25 then 'Legend' when l >= 15 then 'Sage' when l >= 10 then 'Veteran' when l >= 4 then 'Regular' else 'Newcomer' end
$$;

-- ---------- Streaks (rewards.js streakFrom) ----------
-- Replayed from the person's daily answers: everyone starts with one freeze and earns another every 7 days
-- answered, holding up to 2. A freeze covers a missed day by itself. With weekend mode, Saturdays and Sundays never
-- count as missed. Only answers cast while their question was open count, so nothing imported can make one.
create or replace function verd_private.streak_state(uid uuid, weekend boolean default null)
returns table (streak int, longest int, freezes int, last_day date, answered int, current int)
language plpgsql stable security definer set search_path = public as $$
declare
  t    date := verd_private.today();
  wk   boolean := coalesce(weekend, (select s.weekend from public.user_settings s where s.user_id = uid), false);
  d    date;
  lst  date;
  s    int := 0;
  best int := 0;
  fz   int := 1;
  n    int := 0;
  miss int;
begin
  for d in select v.day from public.votes v
            where v.user_id = uid and v.day <= t and verd_private.day_of(v.created_at) <= v.day + 1
            order by v.day loop
    n := n + 1;
    if lst is not null then
      select count(*)::int into miss from generate_series(lst + 1, d - 1, interval '1 day') g(x)
       where not (wk and extract(isodow from g.x) in (6, 7));
    end if;
    if lst is not null and s > 0 and miss <= fz then
      fz := fz - miss; s := s + 1;
    else
      s := 1;
    end if;
    if n % 7 = 0 and fz < 2 then fz := fz + 1; end if;
    best := greatest(best, s);
    lst := d;
  end loop;
  if lst is null then
    return query select 0, 0, 1, null::date, 0, 0; return;
  end if;
  select count(*)::int into miss from generate_series(lst + 1, t - 1, interval '1 day') g(x)
   where not (wk and extract(isodow from g.x) in (6, 7));
  return query select s, best, fz, lst, n, case when lst = t or miss <= fz then s else 0 end;
end $$;

-- The post-wait streak (verd_private.streak, used for public post limits) follows the same freeze rules.
create or replace function verd_private.streak(uid uuid) returns int
language sql stable security definer set search_path = public as $$
  select s.current from verd_private.streak_state(uid) s
$$;

-- ---------- Turning one event into awards ----------
-- Who an award goes to: whoever acted, or the author the payload names. Awards another person gives (upvotes,
-- changed minds, Most helpful) never count when they land on yourself; awards the app gives (Top 10, Question of
-- the Day) count whichever of user_id or author_id the event carries.
create or replace function verd_private.award(e public.events, rule_kind text) returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  r     verd_private.reward_rules;
  target uuid;
  d     date := verd_private.day_of(e.created_at);
  given int;
  cap   int;
  amt   int;
begin
  select * into r from verd_private.reward_rules where kind = rule_kind;
  if not found then return; end if;
  if r.who = 'actor' then target := e.user_id;
  else
    begin target := (e.payload ->> 'author_id')::uuid; exception when others then target := null; end;
    if r.kind in ('top10_entered', 'question_of_day') then target := coalesce(target, e.user_id);
    elsif target is null or target = e.user_id then return; end if;
  end if;
  if not exists (select 1 from auth.users u where u.id = target) then return; end if;
  -- Two events for one person at once can't both slip under a cap.
  perform pg_advisory_xact_lock(hashtextextended('verd-xp:' || target::text, 0));
  if exists (select 1 from verd_private.xp_ledger l where l.user_id = target and l.event_id = e.id and l.kind = r.kind) then return; end if;
  select coalesce(sum(l.xp), 0)::int into given
    from verd_private.xp_ledger l join verd_private.reward_rules rr on rr.kind = l.kind
   where l.user_id = target and l.day = d and rr.grp = r.grp;
  select c.cap into cap from verd_private.reward_caps c where c.grp = r.grp;
  amt := greatest(0, least(r.xp, coalesce(cap, r.xp) - given));
  insert into verd_private.xp_ledger (user_id, event_id, kind, xp, day) values (target, e.id, r.kind, amt, d)
  on conflict do nothing;
end $$;

-- The people an event's stats belong to.
create or replace function verd_private.event_people(e public.events) returns uuid[]
language plpgsql immutable as $$
declare
  a uuid;
begin
  begin a := (e.payload ->> 'author_id')::uuid; exception when others then a := null; end;
  return array_remove(array[e.user_id, a], null);
end $$;

create or replace function verd_private.apply_event(e public.events) returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  off int;
  p   uuid;
begin
  if exists (select 1 from verd_private.events_done d where d.event_id = e.id) then return; end if;
  case e.type
    when 'vote' then
      perform verd_private.award(e, case coalesce(e.payload ->> 'kind', 'daily') when 'daily' then 'vote' when 'debate' then 'debate_vote' else '' end);
    when 'first_vote_of_day' then perform verd_private.award(e, 'first_of_day');
    when 'friend_answer' then perform verd_private.award(e, 'ask_answered');
    when 'predict_scored' then
      off := (e.payload ->> 'off')::int;
      if off <= 3 then perform verd_private.award(e, 'predict_mind'); elsif off <= 10 then perform verd_private.award(e, 'predict_close'); end if;
    when 'guess_right' then perform verd_private.award(e, 'guess_right');
    when 'argument_upvoted' then
      perform verd_private.award(e, case when (e.payload ->> 'opposing')::boolean then 'respect_received' else 'upvote_received' end);
    when 'mind_changed' then perform verd_private.award(e, 'mind_changed');
    when 'helpful_marked' then perform verd_private.award(e, 'helpful_marked');
    when 'top10_entered' then perform verd_private.award(e, 'top10_entered');
    when 'question_of_day' then perform verd_private.award(e, 'question_of_day');
    else null;   -- share, invite_created, queue_*, argument_posted, debate_closed_mvp, friend_ask_created: counted, no XP
  end case;
  insert into verd_private.events_done (event_id) values (e.id) on conflict do nothing;
  foreach p in array verd_private.event_people(e) loop
    perform verd_private.refresh_stats(p);
  end loop;
end $$;

-- Every stat counted again from its sources, then the badges it opens. Running it twice changes nothing.
-- Opinion type (entertainment only, and labelled so): from your answer's share of everyone on each closed day with
-- a verdict, once there are 5. Same rule as opinionType() in rewards.js.
create or replace function verd_private.opinion_of(uid uuid) returns text
language sql stable security definer set search_path = public as $$
  with sh as (
    select 100.0 * c.mine / c.tot as s
      from public.votes v
      cross join lateral (select count(*) as tot, count(*) filter (where w.choice = v.choice) as mine
                            from public.votes w where w.day = v.day) c
     where v.user_id = uid and v.day < verd_private.today() and c.tot >= coalesce(verd_private.cfg('min_world'), 10)
  ), agg as (
    select count(*) as n, avg(s) as a, coalesce(stddev_pop(s), 0) as sd,
           count(*) filter (where s < 35)::numeric / greatest(count(*), 1) as rare,
           count(*) filter (where s >= 65)::numeric / greatest(count(*), 1) as big
      from sh)
  select case when n < 5 then null
              when rare >= .25 and big >= .25 and sd >= 20 then 'wildcard'
              when a < 45 then 'contrarian'
              when a >= 60 then 'crowd'
              else 'moderate' end
    from agg
$$;

create or replace function verd_private.refresh_stats(uid uuid) returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  t     date := verd_private.today();
  st    record;
  x     int;
  minw  int := coalesce(verd_private.cfg('min_world'), 10);
  s     public.user_stats;
  ot    text;
  oat   date;
begin
  if uid is null or not exists (select 1 from auth.users u where u.id = uid) then return; end if;
  select * into st from verd_private.streak_state(uid);
  -- The opinion type holds for 14 days, then it's worked out again, so it moves as you do.
  select u.opinion_type, u.opinion_at into ot, oat from public.user_stats u where u.user_id = uid;
  if ot is null or oat is null or t - oat >= 14 then
    ot := verd_private.opinion_of(uid);
    oat := case when ot is not null then t end;
  end if;
  select coalesce(sum(l.xp), 0)::int into x from verd_private.xp_ledger l where l.user_id = uid;
  insert into public.user_stats (user_id) values (uid) on conflict do nothing;
  update public.user_stats u set
    xp = x, level = verd_private.level_for(x), tier = verd_private.tier_for(verd_private.level_for(x)),
    streak = st.current, longest_streak = st.longest, freezes = st.freezes, last_day = st.last_day, answered = st.answered,
    respect = (select count(*)::int from public.events e where e.type = 'argument_upvoted' and e.user_id = uid and (e.payload ->> 'opposing')::boolean),
    minds_changed = (select count(*)::int from public.events e where e.type = 'mind_changed' and e.payload ->> 'author_id' = uid::text),
    advisor_score = (select count(*)::int from public.events e where e.type = 'helpful_marked' and e.payload ->> 'author_id' = uid::text),
    top10 = (select count(*)::int from public.events e where e.type = 'top10_entered' and (e.payload ->> 'author_id' = uid::text or (e.user_id = uid and not e.payload ? 'author_id'))),
    qotd = (select count(*)::int from public.events e where e.type = 'question_of_day' and (e.payload ->> 'author_id' = uid::text or (e.user_id = uid and not e.payload ? 'author_id'))),
    mvp = (select count(*)::int from public.events e where e.type = 'debate_closed_mvp' and e.user_id = uid),
    oracle_n = (select count(*)::int from public.predictions p where p.user_id = uid and p.off is not null),
    oracle3 = (select count(*)::int from public.predictions p where p.user_id = uid and p.off <= 3),
    oracle_accuracy = (select greatest(0, round(100 - avg(p.off)))::int from public.predictions p where p.user_id = uid and p.off is not null),
    -- A closed day you sided with under half of everyone, once enough people answered for a verdict.
    minority = (select count(*)::int from public.votes v
                  cross join lateral (select count(*) as tot, count(*) filter (where w.choice = v.choice) as mine
                                        from public.votes w where w.day = v.day) c
                 where v.user_id = uid and v.day < t and c.tot >= minw and c.mine * 2 < c.tot),
    opinion_type = ot, opinion_at = oat,
    first50 = (select count(*)::int from public.votes v
                where v.user_id = uid and (select count(*) from public.votes w where w.day = v.day and w.created_at < v.created_at) < 50),
    updated_at = now()
  where u.user_id = uid
  returning * into s;
  insert into public.user_badges (user_id, badge_id)
  select uid, b.id from public.badges b
   where case b.family
           when 'streak' then s.longest_streak >= b.step
           when 'rare' then s.minority >= b.step
           when 'oracle' then s.oracle3 >= b.step
           when 'peacemaker' then s.minds_changed >= 3 or s.respect >= 25
           when 'advisor' then s.advisor_score >= b.step
           when 'first50' then s.first50 >= b.step
           when 'top10' then s.top10 >= b.step
           when 'qotd' then s.qotd >= b.step
           else false end
  on conflict do nothing;
end $$;

-- On write: every new event is applied as it lands.
create or replace function verd_private.on_event() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform verd_private.apply_event(new);
  return new;
end $$;
drop trigger if exists events_apply on public.events;
create trigger events_apply after insert on public.events for each row execute function verd_private.on_event();

-- Predictions on closed days get their score, against the day's final split, as a predict_scored event (kept once
-- per person and day by its key).
create or replace function verd_private.score_predictions(lim int default 500) returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  p   record;
  n   int := 0;
  tot int;
  mine int;
  share int;
begin
  for p in select * from public.predictions q where q.scored_at is null and q.day < verd_private.today() order by q.day, q.created_at limit lim loop
    select count(*)::int, count(*) filter (where v.choice = coalesce(p.choice, (select m.choice from public.votes m where m.user_id = p.user_id and m.day = p.day)))::int
      into tot, mine from public.votes v where v.day = p.day;
    if tot = 0 or not exists (select 1 from public.votes m where m.user_id = p.user_id and m.day = p.day) then
      update public.predictions q set scored_at = now() where q.user_id = p.user_id and q.day = p.day;   -- nothing to score against
      continue;
    end if;
    share := round(mine * 100.0 / tot);
    update public.predictions q set off = abs(q.guess - share), scored_at = now() where q.user_id = p.user_id and q.day = p.day;
    perform verd_private.emit_event(p.user_id, 'predict_scored',
      jsonb_build_object('day', p.day, 'guess', p.guess, 'share', share, 'off', abs(p.guess - share), 'key', 'predict:' || p.day));
    n := n + 1;
  end loop;
  return n;
end $$;

-- The catch-up pass: events the trigger missed (none, unless one failed), then predictions on closed days.
create or replace function verd_private.reward_catch_up(lim int default 1000) returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  e public.events;
  n int := 0;
begin
  perform verd_private.score_predictions(lim);
  for e in select * from public.events x where not exists (select 1 from verd_private.events_done d where d.event_id = x.id)
            order by x.created_at limit lim loop
    perform verd_private.apply_event(e);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------- From the page ----------
-- One guess a day, made at the reveal: before your answer is in, or within two minutes of it. It can't be changed.
create or replace function public.set_prediction(d date, g smallint, c smallint default null)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  v    public.votes;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if d is null or d <> verd_private.today() then raise exception 'that question is closed' using errcode = '22023'; end if;
  if g is null or g < 0 or g > 100 then raise exception 'bad guess' using errcode = '22023'; end if;
  select * into v from public.votes x where x.user_id = uid and x.day = d;
  if found and v.created_at < now() - interval '2 minutes' then
    raise exception 'too late to predict today' using errcode = '22023';
  end if;
  insert into public.predictions (user_id, day, guess, choice) values (uid, d, g, coalesce(v.choice, c))
  on conflict (user_id, day) do nothing;
  return jsonb_build_object('day', d, 'guess', (select p.guess from public.predictions p where p.user_id = uid and p.day = d));
end $$;

-- Your level, XP, streak, stats and badges (every badge, earned or not, so the locked ones can show what earns them),
-- your prediction yesterday once it's scored, and the friends board for Best oracle this month. Applies anything
-- still waiting for you first.
create or replace function public.my_stats()
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  e    public.events;
  s    public.user_stats;
  y    public.predictions;
  m0   date := date_trunc('month', verd_private.today())::date;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  perform verd_private.score_predictions(50);
  for e in select * from public.events x where x.user_id = uid
             and not exists (select 1 from verd_private.events_done d where d.event_id = x.id) order by x.created_at limit 200 loop
    perform verd_private.apply_event(e);
  end loop;
  perform verd_private.refresh_stats(uid);
  select * into s from public.user_stats u where u.user_id = uid;
  select * into y from public.predictions p where p.user_id = uid and p.off is not null order by p.day desc limit 1;
  return jsonb_build_object(
    'xp', s.xp, 'level', s.level, 'tier', s.tier, 'level_start', verd_private.level_start(s.level),
    'next_level', case when s.level < 30 then verd_private.level_start(s.level + 1) end,
    'streak', s.streak, 'longest', s.longest_streak, 'freezes', s.freezes, 'last_day', s.last_day, 'answered', s.answered,
    'respect', s.respect, 'minds_changed', s.minds_changed, 'advisor', s.advisor_score, 'minority', s.minority,
    'first50', s.first50, 'top10', s.top10, 'qotd', s.qotd, 'oracle_accuracy', s.oracle_accuracy, 'oracle_n', s.oracle_n, 'oracle3', s.oracle3,
    'mvp', s.mvp, 'opinion_type', s.opinion_type, 'opinion_at', s.opinion_at,
    'today_xp', (select coalesce(sum(l.xp), 0)::int from verd_private.xp_ledger l where l.user_id = uid and l.day = verd_private.today()),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('kind', l.kind, 'xp', l.xp, 't', verd_private.ms(l.created_at)) order by l.created_at desc)
                          from (select * from verd_private.xp_ledger l where l.user_id = uid and l.xp > 0 order by l.created_at desc limit 10) l), '[]'::jsonb),
    'badges', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'family', b.family, 'name', b.name, 'step', b.step, 'how', b.how,
                                         'earned', ub.earned_at is not null, 't', verd_private.ms(ub.earned_at), 'fresh', ub.earned_at is not null and not ub.seen)
                                         order by b.family, b.step)
                          from public.badges b left join public.user_badges ub on ub.badge_id = b.id and ub.user_id = uid), '[]'::jsonb),
    'prediction', case when y.day is not null then jsonb_build_object('day', y.day, 'guess', y.guess, 'off', y.off) end,
    'today_prediction', (select jsonb_build_object('guess', p.guess) from public.predictions p where p.user_id = uid and p.day = verd_private.today()),
    'oracles', coalesce((select jsonb_agg(jsonb_build_object('code', x.code, 'name', x.name, 'username', x.username, 'avatar', x.avatar,
                                          'me', x.id = uid, 'n', x.n, 'accuracy', x.acc) order by x.avg_off, x.n desc)
                           from (select p.id, p.code, p.name, p.username, p.avatar, count(*)::int as n, avg(q.off) as avg_off,
                                        greatest(0, round(100 - avg(q.off)))::int as acc
                                   from public.profiles p join public.predictions q on q.user_id = p.id
                                  where (p.id = uid or p.id in (select verd_private.friends_of(uid)))
                                    and q.off is not null and q.day >= m0
                                  group by p.id, p.code, p.name, p.username, p.avatar
                                 having count(*) >= 5) x), '[]'::jsonb));
end $$;

-- Badges you've now seen on Me (so a new one pops only once).
create or replace function public.badges_seen()
returns void
language sql volatile security definer set search_path = public as $$
  update public.user_badges b set seen = true where b.user_id = auth.uid() and not b.seen
$$;

revoke all on function public.set_prediction(date, smallint, smallint) from public, anon;
grant execute on function public.set_prediction(date, smallint, smallint) to authenticated;
revoke all on function public.my_stats() from public, anon;
grant execute on function public.my_stats() to authenticated;
revoke all on function public.badges_seen() from public, anon;
grant execute on function public.badges_seen() to authenticated;
revoke all on all functions in schema verd_private from public, anon, authenticated;

-- Identity columns come with sequences, which the browser roles never need.
revoke all on all sequences in schema public from public, anon, authenticated;
