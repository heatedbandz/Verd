-- Your settings (the look, your avatar, pinned badges and profile accent, home layout, feel, notifications) and the
-- notification outbox (Thread 3). Your bio and title live on the profile (Thread 1's set_profile); this adds the
-- titles you earn to the ones anyone can pick. Settings follow the account; a guest keeps them on the phone (theme.js) until there is one.
--
-- Notifications obey the same rules as notify.js, here in the database so no bug on a phone can nag anyone:
-- nothing is pushed until you turn pushes on; one push a day unless you choose up to 5; only the categories you
-- leave on; nothing in your quiet hours; several things become one push; a muted friend never reaches you; calm
-- mode keeps only what friends ask you; after 3 days of pushes you didn't open, nothing more until you come back.

create table if not exists public.user_settings (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  look       jsonb not null default '{}'::jsonb check (jsonb_typeof(look) = 'object' and pg_column_size(look) <= 4096),
  avatar     jsonb not null default '{}'::jsonb check (jsonb_typeof(avatar) = 'object' and pg_column_size(avatar) <= 1024),
  notify     jsonb not null default '{}'::jsonb check (jsonb_typeof(notify) = 'object' and pg_column_size(notify) <= 8192),
  pinned     text[] not null default '{}' check (cardinality(pinned) <= 3),
  accent     text check (accent is null or accent ~ '^[a-z]{2,12}$'),     -- the profile's own accent, seen by friends
  tz         text check (tz is null or char_length(tz) between 1 and 60),  -- for quiet hours and the daily hour
  calm       boolean not null default false,
  weekend    boolean not null default false,
  landing    text not null default 'today' check (landing in ('today', 'debates', 'friends')),
  opened_at  timestamptz,                                                  -- the last time Verd was opened
  updated_at timestamptz not null default now()
);
create index if not exists user_settings_by_time on public.user_settings (updated_at);

create table if not exists public.notifications_outbox (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  cat        text not null check (cat in ('daily', 'friends', 'debates', 'ranks', 'recap')),
  kind       text not null check (kind ~ '^[a-z_]{2,30}$'),
  from_user  uuid references auth.users (id) on delete cascade,
  text       text not null check (char_length(text) between 1 and 140),
  link       text check (link is null or link ~ '^/[A-Za-z0-9/_?=&-]{0,80}$'),
  key        text check (key is null or char_length(key) <= 80),
  status     text not null default 'pending' check (status in ('pending', 'sent', 'dropped')),
  created_at timestamptz not null default now(),
  pushed_at  timestamptz,
  read_at    timestamptz
);
create unique index if not exists outbox_key_once on public.notifications_outbox (user_id, key) where key is not null;
create index if not exists outbox_by_user on public.notifications_outbox (user_id, created_at desc);
create index if not exists outbox_by_status on public.notifications_outbox (status, created_at);

-- Where pushes go: one row per browser that said yes. Only the push sender (api/push.js, with the service key)
-- ever reads these.
create table if not exists public.push_subscriptions (
  user_id    uuid not null references auth.users (id) on delete cascade,
  endpoint   text not null check (endpoint ~ '^https://' and char_length(endpoint) <= 600),
  p256dh     text not null check (char_length(p256dh) between 20 and 200),
  auth       text not null check (char_length(auth) between 10 and 100),
  created_at timestamptz not null default now(),
  primary key (user_id, endpoint)
);
create index if not exists push_subscriptions_by_time on public.push_subscriptions (created_at);

-- Muting a friend: no nudges, no notifications from them, and their asks wait at the bottom. Shared with Thread 2
-- (which creates the same table for debates); whichever runs first makes it.
create table if not exists public.mutes (
  muter      uuid not null references auth.users (id) on delete cascade,
  muted      uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (muter, muted),
  check (muter <> muted)
);
create index if not exists mutes_by_muted on public.mutes (muted);

alter table public.user_settings        enable row level security;
alter table public.notifications_outbox enable row level security;
alter table public.push_subscriptions   enable row level security;
alter table public.mutes                enable row level security;
revoke all on public.user_settings, public.notifications_outbox, public.push_subscriptions, public.mutes from public, anon, authenticated;

-- ---------- Notification rules (notify.js) ----------
create or replace function verd_private.notify_prefs(uid uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('push', false, 'cap', 1, 'hour', 9, 'nudges', true,
           'categories', jsonb_build_object('daily', true, 'friends', true, 'debates', true, 'ranks', false, 'recap', true),
           'quiet', jsonb_build_object('from', 22, 'to', 8))
         || coalesce((select s.notify - 'categories' - 'quiet' from public.user_settings s where s.user_id = uid), '{}'::jsonb)
         || jsonb_build_object(
              'categories', jsonb_build_object('daily', true, 'friends', true, 'debates', true, 'ranks', false, 'recap', true)
                            || coalesce((select s.notify -> 'categories' from public.user_settings s where s.user_id = uid and jsonb_typeof(s.notify -> 'categories') = 'object'), '{}'::jsonb),
              'quiet', jsonb_build_object('from', 22, 'to', 8)
                       || coalesce((select s.notify -> 'quiet' from public.user_settings s where s.user_id = uid and jsonb_typeof(s.notify -> 'quiet') = 'object'), '{}'::jsonb))
$$;

-- Queues one thing to tell someone. It always lands in their in-app list unless it's from someone they muted, a
-- kind they switched off, or calm mode keeps it back; pushes are planned separately (push_due), within the cap.
-- key: the same thing told twice is kept once.
create or replace function verd_private.notify(uid uuid, c text, k text, from_uid uuid, msg text, lnk text default null, ky text default null)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  p    jsonb := verd_private.notify_prefs(uid);
  calm boolean := coalesce((select s.calm from public.user_settings s where s.user_id = uid), false);
  ok   boolean;
begin
  if uid is null or uid = from_uid then return; end if;
  ok := coalesce((p -> 'categories' ->> c)::boolean, false)
        and not (from_uid is not null and exists (select 1 from public.mutes m where m.muter = uid and m.muted = from_uid))
        and not (from_uid is not null and verd_private.blocked_either(uid, from_uid))
        and not (k = 'nudge' and (not coalesce((p ->> 'nudges')::boolean, true) or calm))
        and not (calm and c <> 'friends');
  insert into public.notifications_outbox (user_id, cat, kind, from_user, text, link, key, status)
  values (uid, c, k, from_uid, left(msg, 140), lnk, ky, case when ok then 'pending' else 'dropped' end)
  on conflict do nothing;
end $$;

-- The local hour for someone, by the time zone their phone gave (Los Angeles until then, like the question).
create or replace function verd_private.local_hour(uid uuid, at timestamptz default now()) returns int
language plpgsql stable security definer set search_path = public as $$
declare
  z text := coalesce((select s.tz from public.user_settings s where s.user_id = uid), 'America/Los_Angeles');
begin
  return extract(hour from at at time zone z)::int;
exception when others then
  return extract(hour from at at time zone 'America/Los_Angeles')::int;
end $$;

-- What to push to one person right now, if anything: one grouped message, and its items marked sent. The same
-- plan as notify.js plan(). Days are the person's own (their time zone).
create or replace function verd_private.push_due(uid uuid, at timestamptz default now())
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  p       jsonb := verd_private.notify_prefs(uid);
  hr      int := verd_private.local_hour(uid, at);
  z       text := coalesce((select s.tz from public.user_settings s where s.user_id = uid), 'America/Los_Angeles');
  opened  timestamptz := (select s.opened_at from public.user_settings s where s.user_id = uid);
  qf      int := coalesce((p -> 'quiet' ->> 'from')::int, 22);
  qt      int := coalesce((p -> 'quiet' ->> 'to')::int, 8);
  cap     int := least(5, greatest(0, coalesce((p ->> 'cap')::int, 1)));
  sent    int;
  ignored int;
  ids     bigint[];
  texts   text[];
  n       int;
  body    text;
begin
  if not coalesce((p ->> 'push')::boolean, false) then return null; end if;
  -- Three days with pushes since the last time Verd was opened: stop, don't escalate.
  select count(distinct (o.pushed_at at time zone z)::date) into ignored
    from public.notifications_outbox o where o.user_id = uid and o.status = 'sent' and o.pushed_at > coalesce(opened, '-infinity');
  if ignored >= 3 then return null; end if;
  if qf <> qt and ((qf < qt and hr >= qf and hr < qt) or (qf > qt and (hr >= qf or hr < qt))) then return null; end if;
  select count(distinct o.pushed_at) into sent from public.notifications_outbox o
   where o.user_id = uid and o.status = 'sent' and (o.pushed_at at time zone z)::date = (at at time zone z)::date;
  if sent >= cap then return null; end if;
  select array_agg(o.id order by o.created_at), array_agg(o.text order by o.created_at) into ids, texts
    from public.notifications_outbox o
   where o.user_id = uid and o.status = 'pending' and o.created_at > at - interval '2 days'
     and (o.cat <> 'daily' or hr >= coalesce((p ->> 'hour')::int, 9));
  n := coalesce(cardinality(ids), 0);
  if n = 0 then return null; end if;
  update public.notifications_outbox o set status = 'sent', pushed_at = at where o.id = any (ids);
  body := case when n = 1 then texts[1] else texts[1] || ' · ' || texts[2] || case when n > 2 then ' · +' || (n - 2) || ' more' else '' end end;
  return jsonb_build_object('title', case when n = 1 then 'Verd' else n || ' things on Verd' end, 'body', left(body, 180), 'n', n);
end $$;

-- ---------- From the page ----------
-- Titles you earn (slugs; the page has their names): your level's tier, your opinion type and some badges.
create or replace function verd_private.earned_titles(uid uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(t order by t), '{}') from (
    select unnest(array[case when s.level >= 4 then 'regular' end, case when s.level >= 10 then 'veteran' end,
                        case when s.level >= 15 then 'sage' end, case when s.level >= 25 then 'legend' end, case when s.level >= 30 then 'icon' end,
                        case s.opinion_type when 'crowd' then 'crowd_pleaser' else s.opinion_type end]) as t
      from public.user_stats s where s.user_id = uid
    union
    select case b.family when 'oracle' then 'oracle' when 'peacemaker' then 'peacemaker' when 'advisor' then 'advisor'
                         when 'rare' then 'rare_take' when 'first50' then 'first_50' when 'top10' then 'top10_author'
                         when 'qotd' then 'question_writer' end
      from public.user_badges u join public.badges b on b.id = u.badge_id where u.user_id = uid
  ) x where t is not null
$$;

-- Whether a title can go on this person's profile: one of the titles anyone can pick (Thread 1) or one they've
-- earned. Thread 1's set_profile asks this, so earning a title is all it takes for it to show up as a choice.
create or replace function verd_private.title_ok(uid uuid, t text) returns boolean
language sql stable security definer set search_path = public as $$
  select t = any (array['night_owl', 'early_bird', 'hot_takes', 'fence_sitter', 'devils_advocate', 'optimist', 'realist',
                        'question_asker'])
      or t = any (verd_private.earned_titles(uid))
$$;

create or replace function public.my_settings()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  s   public.user_settings;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  select * into s from public.user_settings u where u.user_id = uid;
  return jsonb_build_object('look', coalesce(s.look, '{}'::jsonb), 'avatar', coalesce(s.avatar, '{}'::jsonb),
    'notify', verd_private.notify_prefs(uid), 'pinned', coalesce(to_jsonb(s.pinned), '[]'::jsonb),
    'accent', s.accent, 'calm', coalesce(s.calm, false), 'weekend', coalesce(s.weekend, false), 'landing', coalesce(s.landing, 'today'),
    'titles', to_jsonb(verd_private.earned_titles(uid)),
    'muted', coalesce((select jsonb_agg(p.code order by p.code) from public.mutes m join public.profiles p on p.id = m.muted where m.muter = uid), '[]'::jsonb));
end $$;

-- Saves the keys given (anything left out stays). Pinned badges have to be ones you have.
create or replace function public.save_settings(s jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if s is null or jsonb_typeof(s) <> 'object' then raise exception 'bad settings' using errcode = '22023'; end if;
  if s ? 'pinned' and (jsonb_typeof(s -> 'pinned') <> 'array' or jsonb_array_length(s -> 'pinned') > 3
      or exists (select 1 from jsonb_array_elements_text(s -> 'pinned') x
                  where not exists (select 1 from public.user_badges u where u.user_id = uid and u.badge_id = x))) then
    raise exception 'you can pin up to 3 badges you have' using errcode = '22023';
  end if;
  insert into public.user_settings (user_id) values (uid) on conflict do nothing;
  update public.user_settings u set
    look    = case when s ? 'look' and jsonb_typeof(s -> 'look') = 'object' then s -> 'look' else u.look end,
    avatar  = case when s ? 'avatar' and jsonb_typeof(s -> 'avatar') = 'object' then s -> 'avatar' else u.avatar end,
    notify  = case when s ? 'notify' and jsonb_typeof(s -> 'notify') = 'object' then
                (s -> 'notify') || jsonb_build_object('cap', least(5, greatest(0, coalesce((s -> 'notify' ->> 'cap')::int, 1)))) else u.notify end,
    pinned  = case when s ? 'pinned' then array(select jsonb_array_elements_text(s -> 'pinned')) else u.pinned end,
    accent  = case when s ? 'accent' and (s ->> 'accent') ~ '^[a-z]{2,12}$' then s ->> 'accent' when s ? 'accent' then null else u.accent end,
    tz      = case when s ? 'tz' then left(s ->> 'tz', 60) else u.tz end,
    calm    = case when s ? 'calm' then coalesce((s ->> 'calm')::boolean, false) else u.calm end,
    weekend = case when s ? 'weekend' then coalesce((s ->> 'weekend')::boolean, false) else u.weekend end,
    landing = case when s ->> 'landing' in ('today', 'debates', 'friends') then s ->> 'landing' else u.landing end,
    updated_at = now()
  where u.user_id = uid;
  if s ? 'weekend' then perform verd_private.refresh_stats(uid); end if;
  return public.my_settings();
end $$;

-- What's waiting for you in Verd (the in-app list, newest first), and how many are unread. Opening the app counts
-- as coming back, which lets pushes start again after a quiet spell.
create or replace function public.my_notifications()
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  insert into public.user_settings (user_id, opened_at) values (uid, now())
  on conflict (user_id) do update set opened_at = now();
  -- Notes that are about you alone are made when you look (the scheduled job makes them for everyone else).
  if exists (select 1 from public.votes v where v.user_id = uid and v.day = verd_private.today() - 1) then
    perform verd_private.notify(uid, 'daily', 'verdict', null, 'Yesterday''s verdict dropped. See how the world answered.', '/archive',
                                'verdict:' || (verd_private.today() - 1));
  end if;
  return jsonb_build_object(
    'unread', (select count(*)::int from public.notifications_outbox o where o.user_id = uid and o.status <> 'dropped' and o.read_at is null),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'cat', o.cat, 'kind', o.kind, 'text', o.text, 'link', o.link,
                                         't', verd_private.ms(o.created_at), 'read', o.read_at is not null) order by o.created_at desc)
                         from (select * from public.notifications_outbox o where o.user_id = uid and o.status <> 'dropped'
                                order by o.created_at desc limit 40) o), '[]'::jsonb));
end $$;

create or replace function public.notifications_read()
returns void
language sql volatile security definer set search_path = public as $$
  update public.notifications_outbox o set read_at = now() where o.user_id = auth.uid() and o.read_at is null
$$;

create or replace function public.push_subscribe(endpoint text, p256dh text, auth_key text)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if (select count(*) from public.push_subscriptions s where s.user_id = uid) >= 5 then
    delete from public.push_subscriptions s where s.user_id = uid
       and s.created_at = (select min(x.created_at) from public.push_subscriptions x where x.user_id = uid);
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (uid, endpoint, p256dh, auth_key)
  on conflict (user_id, endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth;
end $$;

create or replace function public.push_unsubscribe(endpoint text)
returns void
language sql volatile security definer set search_path = public as $$
  delete from public.push_subscriptions s where s.user_id = auth.uid() and s.endpoint = push_unsubscribe.endpoint
$$;

-- Mute or unmute a friend by code: no nudges or notifications from them. Nobody is told.
create or replace function public.mute_friend(c text, yes boolean default true)
returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if them is null or them = uid then raise exception 'no such person' using errcode = '22023'; end if;
  if yes then insert into public.mutes (muter, muted) values (uid, them) on conflict do nothing;
  else delete from public.mutes m where m.muter = uid and m.muted = them; end if;
  return yes;
end $$;

revoke all on function public.my_settings() from public, anon;
grant execute on function public.my_settings() to authenticated;
revoke all on function public.save_settings(jsonb) from public, anon;
grant execute on function public.save_settings(jsonb) to authenticated;
revoke all on function public.my_notifications() from public, anon;
grant execute on function public.my_notifications() to authenticated;
revoke all on function public.notifications_read() from public, anon;
grant execute on function public.notifications_read() to authenticated;
revoke all on function public.push_subscribe(text, text, text) from public, anon;
grant execute on function public.push_subscribe(text, text, text) to authenticated;
revoke all on function public.push_unsubscribe(text) from public, anon;
grant execute on function public.push_unsubscribe(text) to authenticated;
revoke all on function public.mute_friend(text, boolean) from public, anon;
grant execute on function public.mute_friend(text, boolean) to authenticated;
revoke all on all functions in schema verd_private from public, anon, authenticated;

-- Identity columns come with sequences, which the browser roles never need.
revoke all on all sequences in schema public from public, anon, authenticated;
