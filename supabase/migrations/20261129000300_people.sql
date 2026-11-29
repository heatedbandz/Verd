-- People: @usernames, emoji pictures, who sees your answers, adding a friend, saying no to a request, removing a
-- friend, blocking, reporting a person, and limits on friend requests and @username searches.
--
-- A block works both ways: the friendship and any request between the two end, and neither can find, see or add
-- the other, in friend requests, friend lists, matches, @username searches, invite links, posts, comments and
-- photos. Everything here that takes a person takes their friend code, which the app has for everyone it shows.
-- Only find_user and username_check take an @username, and both are limited per hour, so nobody can test names
-- in bulk.

insert into public.app_config (key, value) values
  ('friend_requests_per_hour', 20),     -- new friend requests (to people who haven't added you) per person per hour
  ('lookups_per_hour', 60),             -- @username searches per hour, signed in with Google
  ('lookups_per_hour_anonymous', 10),   -- and without signing in
  ('username_checks_per_hour', 120),    -- "is this @username free?" checks while someone picks one
  ('people_reports_per_day', 10)        -- reports about people, per person per day
on conflict (key) do nothing;

-- ---------- Profiles ----------

-- The emoji someone can pick as their picture. The app shows the same list.
create or replace function verd_private.avatars() returns text[]
language sql immutable as $$
  select array['😀', '😎', '🤠', '🥳', '😺', '🐶', '🦊', '🐼', '🐸', '🐵', '🦁', '🐯', '🐨', '🐙', '🦄', '🐝', '🦋', '🐢', '🐬', '🌵',
               '🌻', '🌈', '⭐', '🔥', '⚡', '🌙', '🌞', '🍕', '🍩', '🍉', '🥑', '🎧', '🎮', '🏀', '⚽', '🛹', '🎸', '🚀', '💎', '🎨']
$$;

-- username: unique, 3 to 20 lowercase letters, numbers or _, with at least one letter. Only accounts signed in with
-- Google get one, so an @username always belongs to a real account.
alter table public.profiles add column if not exists username text
  check (username is null or (username ~ '^[a-z0-9_]{3,20}$' and username ~ '[a-z]'));
create unique index if not exists profiles_by_username on public.profiles (username) where username is not null;
alter table public.profiles add column if not exists avatar text check (avatar is null or avatar = any (verd_private.avatars()));
-- Who may see your answer to each question: your friends (the default) or only you. Strangers never can.
alter table public.profiles add column if not exists vote_visibility text not null default 'friends'
  check (vote_visibility in ('friends', 'me'));
-- Whether you can come up in other people's friend suggestions.
alter table public.profiles add column if not exists suggestable boolean not null default true;

-- ---------- Blocks, declines, reports ----------

create table if not exists public.blocks (
  blocker    uuid not null references auth.users (id) on delete cascade,
  blocked    uuid not null references auth.users (id) on delete cascade,
  shown      jsonb,   -- the username, picture and name the blocker could already see, for their list of blocks
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
create index if not exists blocks_by_blocked on public.blocks (blocked);

-- Someone said no to a friend request, or removed a friend. That person's requests stop showing for them, until
-- they add the person themselves.
create table if not exists public.friend_declines (
  user_id    uuid not null references auth.users (id) on delete cascade,   -- who said no
  from_user  uuid not null references auth.users (id) on delete cascade,   -- to whom
  created_at timestamptz not null default now(),
  primary key (user_id, from_user)
);

-- Reports about a person (posts and comments are reported with report_item). Moderators read them with
-- reported_people. One per reporter and person: a new one replaces the old.
create table if not exists public.user_reports (
  reporter   uuid not null references auth.users (id) on delete cascade,
  reported   uuid not null references auth.users (id) on delete cascade,
  reason     text check (reason is null or char_length(reason) between 1 and 200),
  created_at timestamptz not null default now(),
  primary key (reporter, reported),
  check (reporter <> reported)
);
create index if not exists user_reports_by_reported on public.user_reports (reported, created_at);

-- @username searches and checks in the last hour, so they can be limited.
create table if not exists verd_private.lookups (
  user_id uuid not null,
  kind    text not null,
  at      timestamptz not null default now()
);
create index if not exists lookups_by_user on verd_private.lookups (user_id, kind, at);
create index if not exists lookups_by_time on verd_private.lookups (at);

alter table public.blocks          enable row level security;
alter table public.friend_declines enable row level security;
alter table public.user_reports    enable row level security;
revoke all on public.blocks, public.friend_declines, public.user_reports from public, anon, authenticated;
revoke all on all tables in schema verd_private from public, anon, authenticated;

-- ---------- Helpers ----------

-- A username as typed: no @ in front, no spaces around it, lower case.
create or replace function verd_private.username_clean(n text) returns text
language sql immutable as $$ select lower(btrim(regexp_replace(coalesce(n, ''), '^\s*@', ''))) $$;

-- Why this (cleaned) username can't be had, or null when it can. Whether it's taken is checked separately.
create or replace function verd_private.username_problem(n text) returns text
language sql stable security definer set search_path = public as $$
  select case
    when n !~ '^[a-z0-9_]{3,20}$' or n !~ '[a-z]' then 'bad username'
    when n = any (array['verd', 'verdapp', 'verd_app', 'verd_official', 'verdofficial', 'verd_team', 'verdteam', 'team_verd',
                        'teamverd', 'verd_support', 'verdsupport', 'admin', 'administrator', 'mod', 'mods', 'moderator',
                        'moderators', 'support', 'help', 'official', 'team', 'staff', 'root', 'system', 'null', 'undefined',
                        'anonymous', 'someone', 'everyone', 'friends', 'settings', 'account', 'login', 'signin', 'signup',
                        'about', 'privacy', 'terms', 'api', 'www', 'app'])
      then 'username not allowed'
    when verd_private.blocked(n) or verd_private.blocked(replace(n, '_', ' ')) then 'blocked words'
  end
$$;

create or replace function verd_private.blocked_either(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.blocks k
                  where (k.blocker = a and k.blocked = b) or (k.blocker = b and k.blocked = a))
$$;

-- Mutual friends: each added the other's code, and neither blocked the other.
create or replace function verd_private.mutual(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select a is not null and b is not null and exists (
    select 1 from public.profiles pa, public.profiles pb
     where pa.id = a and pb.id = b
       and exists (select 1 from public.friend_adds f where f.user_id = a and f.code = pb.code)
       and exists (select 1 from public.friend_adds f where f.user_id = b and f.code = pa.code))
     and not verd_private.blocked_either(a, b)
$$;

-- Everyone who is mutual friends with uid.
create or replace function verd_private.friends_of(uid uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select x.id
    from public.profiles me
    join public.friend_adds mine on mine.user_id = me.id
    join public.profiles x on x.code = mine.code
   where me.id = uid and x.id <> uid
     and exists (select 1 from public.friend_adds back where back.user_id = x.id and back.code = me.code)
     and not verd_private.blocked_either(uid, x.id)
$$;

-- How many friends two people have in common.
create or replace function verd_private.mutual_count(a uuid, b uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int
    from (select f from verd_private.friends_of(a) f intersect select f from verd_private.friends_of(b) f) s
   where s.f <> a and s.f <> b
$$;

-- The person with this friend code, or null.
create or replace function verd_private.by_code(c text) returns uuid
language sql stable security definer set search_path = public as $$
  select p.id from public.profiles p where p.code = upper(btrim(coalesce(c, '')))
$$;

-- Count one search or check of this kind for uid, or refuse when the last hour already had per_hour of them.
create or replace function verd_private.spend_lookup(uid uuid, k text, per_hour int) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  delete from verd_private.lookups l where l.at < now() - interval '1 hour';
  if (select count(*) from verd_private.lookups l where l.user_id = uid and l.kind = k) >= per_hour then
    raise exception 'that is enough searches for now' using errcode = '22023';
  end if;
  insert into verd_private.lookups (user_id, kind) values (uid, k);
end $$;

-- May this viewer see this post in their feed? Approved, for their place or a mutual friend, not hidden,
-- not reported by them, its writer isn't blocked from posting, and neither of them blocked the other. A photo post also needs photos switched on and a viewer
-- who is signed in (not anonymous) and 13 or older, and one report hides it until the moderator looks.
create or replace function verd_private.sees(p public.posts, uid uuid, k_cc text, k_st text, k_ci text) returns boolean
language sql stable security definer set search_path = public as $$
  select p.status = 'approved'
     and not verd_private.hidden('post', p.id, p.kept_at)
     and not verd_private.banned(p.user_id)
     and not verd_private.blocked_either(p.user_id, uid)
     and not exists (select 1 from public.reports r where r.kind = 'post' and r.item_id = p.id and r.user_id = uid)
     and (p.photos = 0
          or (verd_private.photos_on() and verd_private.real(uid) and verd_private.age_ok(uid)
              and not exists (select 1 from public.reports r
                               where r.kind = 'post' and r.item_id = p.id and (p.kept_at is null or r.created_at > p.kept_at))))
     and case p.scope
           when 'world'   then true
           when 'country' then p.country = k_cc
           when 'state'   then p.country = k_cc and p.state = k_st
           when 'city'    then p.country = k_cc and p.state = k_st and p.city = k_ci
           when 'friends' then verd_private.mutual(p.user_id, uid)
           else false
         end
$$;

revoke all on all functions in schema verd_private from public, anon, authenticated;

-- ---------- Usernames, pictures, privacy ----------

-- Whether a username is free, for the check while someone picks one. If not: why, and up to 3 free ones like it.
create or replace function public.username_check(n text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  uname text := verd_private.username_clean(n);
  why   text;
  base  text;
  c     text;
  free  text[] := '{}';
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if not verd_private.real(uid) then
    raise exception 'sign in with Google first' using errcode = '42501';
  end if;
  perform verd_private.spend_lookup(uid, 'check', coalesce(verd_private.cfg('username_checks_per_hour'), 120));
  why := verd_private.username_problem(uname);
  if why is null and exists (select 1 from public.profiles p where p.username = uname and p.id <> uid) then
    why := 'username taken';
  end if;
  if why is null then
    return jsonb_build_object('name', uname, 'ok', true, 'why', null, 'suggestions', '[]'::jsonb);
  end if;
  base := left(regexp_replace(uname, '[^a-z0-9_]', '', 'g'), 16);
  if why in ('username taken', 'username not allowed') and base ~ '[a-z]' and char_length(base) >= 2 then
    foreach c in array array[base || (10 + floor(random() * 90))::int, base || '_' || (100 + floor(random() * 900))::int,
                             base || '_' || (10 + floor(random() * 90))::int, base || (100 + floor(random() * 900))::int,
                             'the_' || base, base || '_hq'] loop
      exit when coalesce(array_length(free, 1), 0) = 3;
      if verd_private.username_problem(c) is null and not exists (select 1 from public.profiles p where p.username = c) then
        free := free || c;
      end if;
    end loop;
  end if;
  return jsonb_build_object('name', uname, 'ok', false, 'why', why, 'suggestions', to_jsonb(free));
end $$;

-- Claim or change your @username. Needs an account signed in with Google. Errors, in plain words for the app:
-- bad username, username not allowed, blocked words, username taken.
create or replace function public.set_username(n text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  uname text := verd_private.username_clean(n);
  why   text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if not verd_private.real(uid) then
    raise exception 'sign in with Google first' using errcode = '42501';
  end if;
  why := verd_private.username_problem(uname);
  if why is not null then
    raise exception '%', why using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  begin
    update public.profiles set username = uname where id = uid;
  exception when unique_violation then
    raise exception 'username taken' using errcode = '22023';
  end;
  return uname;
end $$;

-- Your picture: one of the emoji in the list, or null for none.
create or replace function public.set_avatar(a text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if a is not null and not (a = any (verd_private.avatars())) then
    raise exception 'bad avatar' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  update public.profiles set avatar = a where id = uid;
  return a;
end $$;

-- Who sees your answers ('friends' or 'me') and whether you can come up in friend suggestions. Leaving one out
-- keeps it as it is.
create or replace function public.set_privacy(who_sees text default null, in_suggestions boolean default null)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  p   public.profiles;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if who_sees is not null and who_sees not in ('friends', 'me') then
    raise exception 'bad setting' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  update public.profiles x
     set vote_visibility = coalesce(who_sees, x.vote_visibility), suggestable = coalesce(in_suggestions, x.suggestable)
   where x.id = uid
  returning * into p;
  return jsonb_build_object('who_sees', p.vote_visibility, 'in_suggestions', p.suggestable);
end $$;

-- Moderators only: take away an @username that isn't OK, by code. Its owner can pick a new one.
create or replace function public.clear_username(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
begin
  if not verd_private.is_mod(auth.uid()) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  update public.profiles p set username = null where p.code = upper(btrim(coalesce(c, '')));
  if not found then
    raise exception 'no such person' using errcode = '22023';
  end if;
  return 'cleared';
end $$;

-- ---------- Finding and adding friends ----------

-- Find someone by their exact @username: no partial matches and no browsing, a few searches an hour. Never
-- yourself, and nobody with a block between you (they look like nobody has the name). Comes back with their code,
-- username and picture, how many friends you share, whether you're friends already or a request is waiting either
-- way, and their name only if you're friends or they added you (the same rule as everywhere else).
create or replace function public.find_user(n text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  uname text := verd_private.username_clean(n);
  mine  text;
  p     public.profiles;
  they  boolean;
  fr    boolean;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  perform verd_private.spend_lookup(uid, 'find',
    case when verd_private.real(uid) then coalesce(verd_private.cfg('lookups_per_hour'), 60)
         else coalesce(verd_private.cfg('lookups_per_hour_anonymous'), 10) end);
  mine := verd_private.ensure_profile(uid);
  select * into p from public.profiles x where x.username = uname and x.id <> uid;
  if not found or verd_private.blocked_either(uid, p.id) then
    return null;
  end if;
  they := exists (select 1 from public.friend_adds f where f.user_id = p.id and f.code = mine);
  fr := verd_private.mutual(uid, p.id);
  return jsonb_build_object(
    'code', p.code, 'username', p.username, 'avatar', p.avatar,
    'name', case when fr or they then p.name end,
    'mutual_friends', verd_private.mutual_count(uid, p.id),
    'friends', fr,
    'you_asked', exists (select 1 from public.friend_adds f where f.user_id = uid and f.code = p.code),
    'they_asked', they);
end $$;

-- Add one friend by code: a friend request, or a yes to theirs. Comes back with status 'friends' (you'd both added
-- each other) or 'requested'. New requests are limited per hour and paused while an account is blocked from
-- posting; saying yes to a request never is. Adding someone takes back an earlier no to them.
create or replace function public.add_friend(c text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  them   uuid := verd_private.by_code(c);
  mine   text;
  yes    boolean;
  recent int;
  p      public.profiles;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  mine := verd_private.ensure_profile(uid);
  if them is null or them = uid or verd_private.blocked_either(uid, them) then
    raise exception 'no such person' using errcode = '22023';
  end if;
  select * into p from public.profiles x where x.id = them;
  yes := exists (select 1 from public.friend_adds f where f.user_id = them and f.code = mine);
  if not exists (select 1 from public.friend_adds f where f.user_id = uid and f.code = p.code) then
    if (select count(*) from public.friend_adds f where f.user_id = uid) >= 50 then
      raise exception 'your friend list is full' using errcode = '22023';
    end if;
    if not yes then
      if verd_private.banned(uid) then
        raise exception 'friend requests are paused for this account' using errcode = '42501';
      end if;
      select count(*) into recent from public.friend_adds f
       where f.user_id = uid and f.added_at > now() - interval '1 hour'
         and not exists (select 1 from public.profiles x join public.friend_adds back on back.user_id = x.id and back.code = mine
                          where x.code = f.code);
      if recent >= coalesce(verd_private.cfg('friend_requests_per_hour'), 20) then
        raise exception 'that is enough friend requests for now' using errcode = '22023';
      end if;
    end if;
    insert into public.friend_adds (user_id, code) values (uid, p.code) on conflict do nothing;
  end if;
  delete from public.friend_declines d where d.user_id = uid and d.from_user = them;
  return jsonb_build_object('code', p.code, 'username', p.username, 'avatar', p.avatar,
                            'name', case when yes then p.name end,
                            'status', case when yes then 'friends' else 'requested' end);
end $$;

-- Your friend list, as the app has it. It replaces what was saved, so removing someone here ends the match for
-- both of you. Up to 50 codes; your own code, malformed ones and anyone with a block between you are skipped. New
-- requests beyond the hourly limit (or any, while the account is blocked from posting) are left out this time and
-- go in on a later save; yeses to requests always go in. Returns how many codes are saved.
create or replace function public.set_friends(codes text[])
returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  mine   text;
  wanted text[];
  fresh  text[];
  room   int;
  k      int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  mine := verd_private.ensure_profile(uid);
  select coalesce(array_agg(distinct upper(c)), '{}') into wanted
    from unnest((coalesce(codes, '{}'::text[]))[1:50]) as c
   where upper(c) ~ '^[A-Z2-9]{6}$' and upper(c) <> mine
     and not exists (select 1 from public.profiles p where p.code = upper(c) and verd_private.blocked_either(uid, p.id));
  -- Codes still on the list keep the time they were first added, so a friend request stays in its place.
  delete from public.friend_adds f where f.user_id = uid and f.code <> all (wanted);
  select coalesce(array_agg(c order by c), '{}') into fresh
    from unnest(wanted) as c
   where not exists (select 1 from public.friend_adds f where f.user_id = uid and f.code = c)
     and not exists (select 1 from public.profiles p join public.friend_adds back on back.user_id = p.id and back.code = mine
                      where p.code = c);
  if cardinality(fresh) > 0 then
    if verd_private.banned(uid) then
      room := 0;
    else
      select greatest(0, coalesce(verd_private.cfg('friend_requests_per_hour'), 20) - count(*)) into room
        from public.friend_adds f
       where f.user_id = uid and f.added_at > now() - interval '1 hour'
         and not exists (select 1 from public.profiles p join public.friend_adds back on back.user_id = p.id and back.code = mine
                          where p.code = f.code);
    end if;
    if cardinality(fresh) > room then
      wanted := array(select c from unnest(wanted) as c where c <> all (fresh[room + 1:]));
    end if;
  end if;
  insert into public.friend_adds (user_id, code) select uid, c from unnest(wanted) as c
  on conflict (user_id, code) do nothing;
  delete from public.friend_declines d
   where d.user_id = uid and d.from_user in (select p.id from public.profiles p where p.code = any (wanted));
  select count(*) into k from public.friend_adds f where f.user_id = uid;
  return k;
end $$;

-- Friend requests: people who added your code that you haven't added back, newest first (the last 60 days, at most
-- 20). Never anyone with a block between you, and never someone you said no to or removed (until you add them
-- yourself). Accepting is add_friend (or adding their code to your list with set_friends); saying no is
-- decline_friend. invited: they joined from your invite link, so the app adds them back without asking.
drop function if exists public.friend_requests();
create or replace function public.friend_requests()
returns table (code text, t bigint, invited boolean, name text, username text, avatar text)
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  mine text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select pr.code into mine from public.profiles pr where pr.id = uid;
  if mine is null then
    return;
  end if;
  return query
    select p.code, verd_private.ms(f.added_at),
           exists (select 1 from public.invite_joins j where j.inviter = uid and j.joiner = p.id),
           p.name, p.username, p.avatar
      from public.friend_adds f
      join public.profiles p on p.id = f.user_id
     where f.code = mine and p.id <> uid and f.added_at > now() - interval '60 days'
       and not exists (select 1 from public.friend_adds back where back.user_id = uid and back.code = p.code)
       and not verd_private.blocked_either(uid, p.id)
       and not exists (select 1 from public.friend_declines d where d.user_id = uid and d.from_user = p.id)
     order by f.added_at desc
     limit 20;
end $$;

-- How often you agree with friends, by their codes. Only friends who added you too get a row (shared = 0 when you
-- have no past answers in common yet), never across a block. Past days only (today stays private), agreement only
-- once you share enough answers. Never anyone's actual answers: friends_votes shows those, when they allow it.
-- name, username, avatar: the friend's, now that you've both added each other.
drop function if exists public.friend_match(text[]);
create or replace function public.friend_match(codes text[])
returns table (code text, shared int, agree int, name text, username text, avatar text)
language plpgsql stable security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  minimum int := verd_private.cfg('min_friend_overlap');
  mine    text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select pr.code into mine from public.profiles pr where pr.id = uid;
  return query
    select p.code,
           count(m.day)::int,
           case when count(m.day) >= minimum then (count(*) filter (where f.choice = m.choice))::int end,
           p.name, p.username, p.avatar
      from public.profiles p
      join public.friend_adds i_added    on i_added.user_id = uid and i_added.code = p.code
      join public.friend_adds they_added on they_added.user_id = p.id and they_added.code = mine
      left join public.votes f on f.user_id = p.id and f.day < verd_private.today()
      left join public.votes m on m.user_id = uid and m.day = f.day
     where p.code = any (codes[1:50])
       and p.id <> uid
       and not verd_private.blocked_either(uid, p.id)
     group by p.code, p.name, p.username, p.avatar;
end $$;

-- Join from an invite link: you add the inviter, and the inviter's app adds you back by itself (friend_requests
-- says invited). Returns the inviter's code, name, username and picture, or own: true for your own link. A link
-- from someone with a block between you works like an expired one.
create or replace function public.accept_invite(tok text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  inviter uuid;
  theirs  text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select i.user_id into inviter from public.invites i
   where i.token = lower(coalesce(tok, '')) and i.created_at > now() - interval '14 days';
  if inviter is null or verd_private.blocked_either(uid, inviter) then
    raise exception 'invite expired' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  theirs := verd_private.ensure_profile(inviter);
  if inviter = uid then
    return jsonb_build_object('own', true, 'code', theirs);
  end if;
  if (select count(*) from public.friend_adds f where f.user_id = uid) < 50 then
    insert into public.friend_adds (user_id, code) values (uid, theirs) on conflict do nothing;
  end if;
  delete from public.friend_declines d where d.user_id = uid and d.from_user = inviter;
  insert into public.invite_joins (inviter, joiner) values (inviter, uid) on conflict do nothing;
  return (select jsonb_build_object('code', theirs, 'name', pr.name, 'username', pr.username, 'avatar', pr.avatar)
            from public.profiles pr where pr.id = inviter);
end $$;

-- Say no to a friend request, by code. Their requests stop showing for you, until you add them yourself.
create or replace function public.decline_friend(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if them is null or them = uid then
    raise exception 'no such person' using errcode = '22023';
  end if;
  insert into public.friend_declines (user_id, from_user) values (uid, them) on conflict do nothing;
  delete from public.invite_joins j where j.inviter = uid and j.joiner = them;
  return 'declined';
end $$;

-- Remove a friend, by code: the friendship ends for both of you, and their requests stop showing for you until you
-- add them again yourself.
create or replace function public.remove_friend(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
  mine text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if them is null or them = uid then
    raise exception 'no such person' using errcode = '22023';
  end if;
  mine := verd_private.ensure_profile(uid);
  delete from public.friend_adds f
   where (f.user_id = uid and f.code = upper(btrim(c))) or (f.user_id = them and f.code = mine);
  delete from public.invite_joins j where (j.inviter = uid and j.joiner = them) or (j.inviter = them and j.joiner = uid);
  insert into public.friend_declines (user_id, from_user) values (uid, them) on conflict do nothing;
  return 'removed';
end $$;

-- ---------- Blocking and reporting ----------

-- Block someone, by code. Ends any friendship and request between you, and from then on neither of you can find,
-- see or add the other. The list of blocks keeps only what you could already see of them.
create or replace function public.block_user(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
  mine text;
  seen jsonb;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if them is null or them = uid then
    raise exception 'no such person' using errcode = '22023';
  end if;
  mine := verd_private.ensure_profile(uid);
  if verd_private.mutual(uid, them) or exists (select 1 from public.friend_adds f where f.user_id = them and f.code = mine) then
    select jsonb_build_object('username', p.username, 'avatar', p.avatar, 'name', p.name) into seen
      from public.profiles p where p.id = them;
  end if;
  insert into public.blocks (blocker, blocked, shown) values (uid, them, seen)
  on conflict (blocker, blocked) do update set shown = coalesce(public.blocks.shown, excluded.shown);
  delete from public.friend_adds f
   where (f.user_id = uid and f.code = upper(btrim(c))) or (f.user_id = them and f.code = mine);
  delete from public.invite_joins j where (j.inviter = uid and j.joiner = them) or (j.inviter = them and j.joiner = uid);
  return 'blocked';
end $$;

-- Unblock, by code (from my_blocks). It doesn't make you friends again.
create or replace function public.unblock_user(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  delete from public.blocks k where k.blocker = uid and k.blocked = verd_private.by_code(c);
  return 'unblocked';
end $$;

-- The people you blocked, newest first, so you can unblock them: their code, when, and the username, picture and
-- name you could see when you blocked them (null when you couldn't).
create or replace function public.my_blocks()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('code', p.code, 't', verd_private.ms(k.created_at),
                                                       'username', k.shown ->> 'username', 'avatar', k.shown ->> 'avatar',
                                                       'name', k.shown ->> 'name') order by k.created_at desc)
                     from public.blocks k join public.profiles p on p.id = k.blocked
                    where k.blocker = uid), '[]'::jsonb);
end $$;

-- Report a person, by code, with an optional reason. A new report about the same person replaces your old one.
-- A few a day. Moderators see them in reported_people.
create or replace function public.report_user(c text, why text default null)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
  r    text := nullif(left(btrim(coalesce(why, '')), 200), '');
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if them is null or them = uid then
    raise exception 'no such person' using errcode = '22023';
  end if;
  if verd_private.blocked(r) then
    r := null;   -- the report still counts; the words aren't kept
  end if;
  if (select count(*) from public.user_reports u where u.reporter = uid and u.created_at > now() - interval '1 day')
     >= coalesce(verd_private.cfg('people_reports_per_day'), 10) then
    raise exception 'that is enough reports for today' using errcode = '22023';
  end if;
  insert into public.user_reports (reporter, reported, reason) values (uid, them, r)
  on conflict (reporter, reported) do update set reason = excluded.reason, created_at = now();
  return 'reported';
end $$;

-- Moderators only: people reported in the last 30 days, most reported first. Their code, username and picture, how
-- many people reported them, the latest reasons, how much of theirs was approved and turned down, and whether
-- they're blocked from posting. Never a name, an email or who reported them.
create or replace function public.reported_people()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not verd_private.is_mod(auth.uid()) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(x.j order by x.k desc, x.latest desc)
      from (select count(*) as k, max(u.created_at) as latest,
                   jsonb_build_object('code', p.code, 'username', p.username, 'avatar', p.avatar, 'reports', count(*),
                                      'reasons', (select coalesce(jsonb_agg(z.reason), '[]'::jsonb)
                                                    from (select u2.reason from public.user_reports u2
                                                           where u2.reported = p.id and u2.reason is not null
                                                             and u2.created_at > now() - interval '30 days'
                                                           order by u2.created_at desc limit 5) z),
                                      'track', verd_private.track(p.id),
                                      'blocked', verd_private.banned(p.id),
                                      't', verd_private.ms(max(u.created_at))) as j
              from public.user_reports u join public.profiles p on p.id = u.reported
             where u.created_at > now() - interval '30 days'
             group by p.id, p.code, p.username, p.avatar) x), '[]'::jsonb);
end $$;

-- Moderators only: stop a reported person posting, commenting and sending friend requests, by code, for some days
-- or until a moderator deletes their row in bans. Everything of theirs still waiting for review is turned down.
create or replace function public.ban_person(c text, for_days int default null, why text default null)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
  r    text := nullif(left(btrim(coalesce(why, '')), 80), '');
begin
  if not verd_private.is_mod(uid) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  if them is null then
    raise exception 'no such person' using errcode = '22023';
  end if;
  if verd_private.is_mod(them) then
    raise exception 'moderators cannot be blocked here' using errcode = '22023';
  end if;
  insert into public.bans (user_id, until, reason, by_user)
  values (them, case when for_days > 0 then now() + make_interval(days => for_days) end, r, uid)
  on conflict (user_id) do update set until = excluded.until, reason = excluded.reason, by_user = excluded.by_user, created_at = now();
  update public.posts x set status = 'rejected', reason = coalesce(r, 'Blocked by a moderator'), reviewed_at = now(), reviewed_by = uid
   where x.user_id = them and x.status = 'pending';
  update public.comments x set status = 'rejected', reason = coalesce(r, 'Blocked by a moderator'), reviewed_at = now(), reviewed_by = uid
   where x.user_id = them and x.status = 'pending';
  return 'blocked';
end $$;

-- ---------- Your profile ----------

-- Your friend code (made on first use), and what your account may do: real = signed in with a real account, not
-- anonymous; age_given / age_ok = month and year given, 13 or older; open = posting is open; editor = may queue
-- questions. public_wait: minutes between your public posts (every, from your answer streak), seconds until the
-- next one can go (next), and the rule behind it (step off per streak day, down to min). Then your @username,
-- picture, who sees your answers, whether you can come up in suggestions, and your answer streak, counted here
-- from this account's answers, so every phone shows the same.
create or replace function public.my_profile()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  wait int;
  p    public.profiles;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  wait := verd_private.public_wait(uid);
  perform verd_private.ensure_profile(uid);
  select * into p from public.profiles x where x.id = uid;
  return jsonb_build_object(
    'code', p.code,
    'real', verd_private.real(uid),
    'age_given', p.born is not null,
    'age_ok', verd_private.age_ok(uid),
    'moderator', verd_private.is_mod(uid),
    'editor', verd_private.is_editor(uid),
    'blocked', verd_private.banned(uid),
    'open', verd_private.posting_open(),
    'public_wait', jsonb_build_object('every', wait, 'next', verd_private.public_next(uid, wait),
                                      'step', coalesce(verd_private.cfg('public_wait_step'), 5),
                                      'min', coalesce(verd_private.cfg('public_wait_min'), 5)),
    'username', p.username,
    'avatar', p.avatar,
    'who_sees', p.vote_visibility,
    'in_suggestions', p.suggestable,
    'streak', verd_private.streak(uid));
end $$;

-- The feed's posts for this viewer and place: approved ones they may see, plus their own, from the last
-- 14 days, newest first. The split comes back only for your own posts and ones you've judged; before that,
-- only how many judged and whether it's close. Comments: approved ones, plus your own. Nothing from anyone
-- with a block between them and the viewer.
create or replace function public.get_posts(cc text default null, st text default null, ci text default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  k_cc text := verd_private.country(cc);
  k_st text := verd_private.place(st);
  k_ci text := verd_private.place(ci);
  list jsonb;
begin
  with shown as (
    select p.* from public.posts p
     where p.created_at > now() - interval '14 days'
       and (p.user_id = uid or verd_private.sees(p, uid, k_cc, k_st, k_ci))
     order by p.created_at desc
     limit 60
  ), tally as (
    select s.id,
           count(pv.v) filter (where pv.v = 1)::int  as yes,
           count(pv.v) filter (where pv.v = -1)::int as no,
           (select x.v from public.post_votes x where x.post_id = s.id and x.user_id = uid) as mine
      from shown s left join public.post_votes pv on pv.post_id = s.id
     group by s.id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'body', s.body, 'color', s.color, 'scope', s.scope, 'country', s.country, 'a', s.opt_a, 'b', s.opt_b,
           'photos', s.photos,
           't', verd_private.ms(s.created_at),
           'mine', s.user_id is not distinct from uid,
           'status', case when s.user_id = uid then s.status end,
           'reason', case when s.user_id = uid then s.reason end,
           'code', case when s.scope = 'friends' and s.user_id is distinct from uid
                        then (select pr.code from public.profiles pr where pr.id = s.user_id) end,
           'my_vote', t.mine,
           'total', t.yes + t.no,
           'yes', case when s.user_id = uid or t.mine is not null then t.yes end,
           'no',  case when s.user_id = uid or t.mine is not null then t.no end,
           'close', t.yes + t.no >= 4 and abs(t.yes * 100.0 / nullif(t.yes + t.no, 0) - 50) <= 10,
           'comments', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'id', c.id, 'body', c.body, 'side', c.side, 't', verd_private.ms(c.created_at),
                      'mine', c.user_id is not distinct from uid,
                      'status', case when c.user_id = uid then c.status end,
                      'code', case when c.user_id is distinct from uid and verd_private.mutual(c.user_id, uid)
                                   then (select pr.code from public.profiles pr where pr.id = c.user_id) end)
                    order by c.created_at), '[]'::jsonb)
               from public.comments c
              where c.post_id = s.id
                and (c.user_id = uid
                     or (c.status = 'approved'
                         and not verd_private.hidden('comment', c.id, c.kept_at)
                         and not verd_private.banned(c.user_id)
                         and not verd_private.blocked_either(c.user_id, uid)
                         and not exists (select 1 from public.reports r
                                          where r.kind = 'comment' and r.item_id = c.id and r.user_id = uid))))
         ) order by s.created_at desc), '[]'::jsonb)
    into list
    from shown s join tally t on t.id = s.id;
  return jsonb_build_object('open', verd_private.posting_open(), 'review_first', verd_private.review_first(),
                            'photos_on', verd_private.photos_on(), 'posts', list);
end $$;

revoke all on function public.username_check(text) from public, anon;
revoke all on function public.set_username(text) from public, anon;
revoke all on function public.set_avatar(text) from public, anon;
revoke all on function public.set_privacy(text, boolean) from public, anon;
revoke all on function public.clear_username(text) from public, anon;
revoke all on function public.find_user(text) from public, anon;
revoke all on function public.add_friend(text) from public, anon;
revoke all on function public.set_friends(text[]) from public, anon;
revoke all on function public.friend_requests() from public, anon;
revoke all on function public.friend_match(text[]) from public, anon;
revoke all on function public.accept_invite(text) from public, anon;
revoke all on function public.decline_friend(text) from public, anon;
revoke all on function public.remove_friend(text) from public, anon;
revoke all on function public.block_user(text) from public, anon;
revoke all on function public.unblock_user(text) from public, anon;
revoke all on function public.my_blocks() from public, anon;
revoke all on function public.report_user(text, text) from public, anon;
revoke all on function public.reported_people() from public, anon;
revoke all on function public.ban_person(text, int, text) from public, anon;
revoke all on function public.my_profile() from public, anon;
revoke all on function public.get_posts(text, text, text) from public;
grant execute on function public.username_check(text) to authenticated;
grant execute on function public.set_username(text) to authenticated;
grant execute on function public.set_avatar(text) to authenticated;
grant execute on function public.set_privacy(text, boolean) to authenticated;
grant execute on function public.clear_username(text) to authenticated;
grant execute on function public.find_user(text) to authenticated;
grant execute on function public.add_friend(text) to authenticated;
grant execute on function public.set_friends(text[]) to authenticated;
grant execute on function public.friend_requests() to authenticated;
grant execute on function public.friend_match(text[]) to authenticated;
grant execute on function public.accept_invite(text) to authenticated;
grant execute on function public.decline_friend(text) to authenticated;
grant execute on function public.remove_friend(text) to authenticated;
grant execute on function public.block_user(text) to authenticated;
grant execute on function public.unblock_user(text) to authenticated;
grant execute on function public.my_blocks() to authenticated;
grant execute on function public.report_user(text, text) to authenticated;
grant execute on function public.reported_people() to authenticated;
grant execute on function public.ban_person(text, int, text) to authenticated;
grant execute on function public.my_profile() to authenticated;
grant execute on function public.get_posts(text, text, text) to anon, authenticated;
