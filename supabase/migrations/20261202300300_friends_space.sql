-- Friends (Thread 3): the private side, where people ask their friends for approval, opinions and advice.
--
-- Privacy is the product here. An ask is seen by its author and by the people it was sent to: mutual friends in the
-- circles it went to (members who accepted), or every mutual friend when it went to all of them, never across a
-- block, and only until it expires. Nothing else can read it: not search, not rankings, not share pages, not the
-- metrics. Two locks enforce that:
--   * row level security on every table, with policies that admit only the author and the audience
--     (verd_rls.can_see_ask). The page may read a few content columns of friend_posts and friend_responses
--     directly, never who wrote them, and the policies decide which rows;
--   * every function below runs the same check before it returns anything.
-- A link to one ask (/f/<token>) is something the author chooses to make, for friends not on Verd: whoever opens it
-- sees that one ask and its tally, answers without an account, and nothing else. tests/db-friends.test.mjs tries to
-- break all of this and must fail to.

insert into public.app_config (key, value) values
  ('asks_per_day', 3),              -- asks a person can make per day
  ('ask_hours', 24),                -- an ask stays open this long by default
  ('ask_max_hours', 72),            -- and can be extended to this
  ('anon_circle_max', 20),          -- anonymous answers only in circles this small
  ('reply_reports_hide', 3),        -- reports that collapse a reply
  ('link_answers_per_hour', 30),    -- answers from links, per person per hour
  ('circles_per_person', 20),
  ('circle_size_max', 50),
  ('nudges_per_friend_per_day', 1)
on conflict (key) do nothing;

-- ---------- Circles ----------
create table if not exists public.circles (
  id         bigint generated always as identity primary key,
  owner      uuid not null references auth.users (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 30),
  color      smallint not null default 0 check (color between 0 and 7),
  emoji      text check (emoji is null or char_length(emoji) between 1 and 8),
  is_default boolean not null default false,
  notify     boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists circles_by_owner on public.circles (owner, created_at);
create unique index if not exists circles_one_default on public.circles (owner) where is_default;

-- Nobody is in a circle until they accept: an invite waits as 'invited'.
create table if not exists public.circle_members (
  circle_id  bigint not null references public.circles (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  status     text not null default 'invited' check (status in ('invited', 'member')),
  notify     boolean not null default true,
  created_at timestamptz not null default now(),
  joined_at  timestamptz,
  primary key (circle_id, user_id)
);
create index if not exists circle_members_by_user on public.circle_members (user_id, status);
create index if not exists circle_members_by_time on public.circle_members (created_at);

-- ---------- Asks ----------
create table if not exists public.friend_posts (
  id         bigint generated always as identity primary key,
  token      text not null unique check (token ~ '^[a-z2-9]{12}$'),   -- the ask's public name, in links: /f/<token>
  author     uuid not null references auth.users (id) on delete cascade,
  kind       text not null check (kind in ('approve', 'pick', 'advice', 'guess', 'rate')),
  body       text not null check (char_length(body) between 1 and 200),
  context    text check (context is null or char_length(context) between 1 and 300),
  options    jsonb not null default '[]'::jsonb check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) <= 4 and pg_column_size(options) <= 6000),
  all_friends boolean not null default false,
  anonymous  boolean not null default false,   -- answers anonymous to each other (the author still sees names)
  link_on    boolean not null default false,   -- the author made a link for friends not on Verd
  ask_of     uuid references auth.users (id) on delete set null,   -- advice: asked of one friend specifically
  day        date,                              -- guess: the question day being guessed
  status     text not null default 'open' check (status in ('open', 'removed')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (expires_at > created_at and expires_at <= created_at + interval '72 hours 1 minute')
);
create index if not exists friend_posts_by_author on public.friend_posts (author, created_at desc);
create index if not exists friend_posts_by_expiry on public.friend_posts (expires_at) where status = 'open';
create index if not exists friend_posts_by_status on public.friend_posts (status, created_at);

create table if not exists public.friend_post_circles (
  post_id   bigint not null references public.friend_posts (id) on delete cascade,
  circle_id bigint not null references public.circles (id) on delete cascade,
  primary key (post_id, circle_id)
);
create index if not exists friend_post_circles_by_circle on public.friend_post_circles (circle_id);

-- Pick for me: up to 4 photos, made small on the phone and stripped of everything but the picture here.
create table if not exists public.friend_post_images (
  post_id bigint not null references public.friend_posts (id) on delete cascade,
  idx     smallint not null check (idx between 0 and 3),
  jpeg    bytea not null,
  primary key (post_id, idx)
);

create table if not exists public.friend_responses (
  id         bigint generated always as identity primary key,
  post_id    bigint not null references public.friend_posts (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  by_link    boolean not null default false,   -- answered from the ask's link, not as one of its audience
  link_name  text check (link_name is null or char_length(link_name) between 1 and 24),
  choice     smallint check (choice between 0 and 3),
  body       text check (body is null or char_length(body) between 1 and 140),
  hidden     boolean not null default false,   -- collapsed after enough reports
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (post_id, user_id)
);
create index if not exists friend_responses_by_user on public.friend_responses (user_id, created_at desc);
create index if not exists friend_responses_by_post on public.friend_responses (post_id, created_at);
create index if not exists friend_responses_by_time on public.friend_responses (created_at);

-- Kind-only reactions, on an ask or on one reply. No downvotes, nothing mocking.
create table if not exists public.friend_reactions (
  post_id     bigint not null references public.friend_posts (id) on delete cascade,
  response_id bigint references public.friend_responses (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  emoji       text not null check (emoji in ('👍', '❤️', '😂', '🤝', '💡')),
  created_at  timestamptz not null default now()
);
create unique index if not exists friend_reactions_once on public.friend_reactions (post_id, coalesce(response_id, 0), user_id, emoji);
create index if not exists friend_reactions_by_time on public.friend_reactions (created_at);

-- Advice: the author marks one reply Most helpful. Once, for good.
create table if not exists public.friend_helpful_marks (
  post_id     bigint primary key references public.friend_posts (id) on delete cascade,
  response_id bigint not null references public.friend_responses (id) on delete cascade,
  created_at  timestamptz not null default now()
);

-- What you've opened, for the inbox's "seen" state.
create table if not exists public.friend_seen (
  user_id uuid not null references auth.users (id) on delete cascade,
  post_id bigint not null references public.friend_posts (id) on delete cascade,
  seen_at timestamptz not null default now(),
  primary key (user_id, post_id)
);

create table if not exists public.nudges (
  from_user  uuid not null references auth.users (id) on delete cascade,
  to_user    uuid not null references auth.users (id) on delete cascade,
  day        date not null,
  created_at timestamptz not null default now(),
  primary key (from_user, to_user, day),
  check (from_user <> to_user)
);
create index if not exists nudges_by_to on public.nudges (to_user, created_at);

-- Reports about a reply. Enough of them collapse it for everyone.
create table if not exists public.friend_reports (
  reporter    uuid not null references auth.users (id) on delete cascade,
  response_id bigint not null references public.friend_responses (id) on delete cascade,
  reason      text check (reason is null or char_length(reason) between 1 and 200),
  created_at  timestamptz not null default now(),
  primary key (reporter, response_id)
);
create index if not exists friend_reports_by_response on public.friend_reports (response_id);

-- ---------- Who can see an ask ----------
-- The author always (until it's removed); the audience while it's open: mutual friends of the author, never across
-- a block, who are members of a circle it went to, or all of them when it went to all friends, or the one friend an
-- advice ask was put to.
create or replace function verd_private.in_audience(p public.friend_posts, uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  -- Always a plain yes or no: a null here must never read as "not refused".
  select coalesce(uid is not null and uid <> p.author and p.status = 'open' and p.expires_at > now()
     and verd_private.mutual(p.author, uid)
     and (p.all_friends
          or coalesce(p.ask_of = uid, false)
          or exists (select 1 from public.friend_post_circles pc
                       join public.circle_members m on m.circle_id = pc.circle_id
                      where pc.post_id = p.id and m.user_id = uid and m.status = 'member')), false)
$$;
create or replace function verd_private.sees_ask(p public.friend_posts, uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(uid is not null and ((p.author = uid and p.status = 'open') or verd_private.in_audience(p, uid)), false)
$$;

-- For row level security: a schema the signed-in role can use, holding only these two yes/no checks about itself.
create schema if not exists verd_rls;
revoke all on schema verd_rls from public;
grant usage on schema verd_rls to authenticated;
create or replace function verd_rls.can_see_ask(pid bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select verd_private.sees_ask(p, auth.uid()) from public.friend_posts p where p.id = pid), false)
$$;
create or replace function verd_rls.can_see_reply(rid bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select not r.hidden and verd_rls.can_see_ask(r.post_id)
                          and (r.user_id = auth.uid()
                               or (select p.author from public.friend_posts p where p.id = r.post_id) = auth.uid()
                               or exists (select 1 from public.friend_responses mine where mine.post_id = r.post_id and mine.user_id = auth.uid()))
                     from public.friend_responses r where r.id = rid), false)
$$;
create or replace function verd_rls.can_see_circle(cid bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.circles c where c.id = cid and c.owner = auth.uid())
      or exists (select 1 from public.circle_members m where m.circle_id = cid and m.user_id = auth.uid())
$$;
revoke all on all functions in schema verd_rls from public, anon;
grant execute on all functions in schema verd_rls to authenticated;

alter table public.circles              enable row level security;
alter table public.circle_members       enable row level security;
alter table public.friend_posts         enable row level security;
alter table public.friend_post_circles  enable row level security;
alter table public.friend_post_images   enable row level security;
alter table public.friend_responses     enable row level security;
alter table public.friend_reactions     enable row level security;
alter table public.friend_helpful_marks enable row level security;
alter table public.friend_seen          enable row level security;
alter table public.nudges               enable row level security;
alter table public.friend_reports       enable row level security;
revoke all on public.circles, public.circle_members, public.friend_posts, public.friend_post_circles, public.friend_post_images,
              public.friend_responses, public.friend_reactions, public.friend_helpful_marks, public.friend_seen, public.nudges,
              public.friend_reports from public, anon, authenticated;

drop policy if exists friend_posts_audience on public.friend_posts;
create policy friend_posts_audience on public.friend_posts for select to authenticated using (verd_rls.can_see_ask(id));
drop policy if exists friend_responses_audience on public.friend_responses;
create policy friend_responses_audience on public.friend_responses for select to authenticated using (verd_rls.can_see_reply(id));
drop policy if exists circles_people on public.circles;
create policy circles_people on public.circles for select to authenticated using (verd_rls.can_see_circle(id));
drop policy if exists friend_post_circles_audience on public.friend_post_circles;
create policy friend_post_circles_audience on public.friend_post_circles for select to authenticated using (verd_rls.can_see_ask(post_id));
drop policy if exists friend_post_images_audience on public.friend_post_images;
create policy friend_post_images_audience on public.friend_post_images for select to authenticated using (verd_rls.can_see_ask(post_id));
drop policy if exists friend_reactions_audience on public.friend_reactions;
create policy friend_reactions_audience on public.friend_reactions for select to authenticated using (verd_rls.can_see_ask(post_id));
drop policy if exists friend_helpful_audience on public.friend_helpful_marks;
create policy friend_helpful_audience on public.friend_helpful_marks for select to authenticated using (verd_rls.can_see_ask(post_id));
drop policy if exists circle_members_own on public.circle_members;
create policy circle_members_own on public.circle_members for select to authenticated
  using (user_id = auth.uid() or exists (select 1 from public.circles c where c.id = circle_id and c.owner = auth.uid()));
drop policy if exists friend_seen_own on public.friend_seen;
create policy friend_seen_own on public.friend_seen for select to authenticated using (user_id = auth.uid());
drop policy if exists nudges_own on public.nudges;
create policy nudges_own on public.nudges for select to authenticated using (from_user = auth.uid() or to_user = auth.uid());
drop policy if exists friend_reports_own on public.friend_reports;
create policy friend_reports_own on public.friend_reports for select to authenticated using (reporter = auth.uid());
-- The only direct reads: what an ask and a reply say, never who wrote them. The policies above pick the rows.
grant select (token, kind, body, context, options, anonymous, created_at, expires_at) on public.friend_posts to authenticated;
grant select (choice, body, created_at) on public.friend_responses to authenticated;
grant select (name, color, emoji) on public.circles to authenticated;

-- ---------- Helpers ----------
create or replace function verd_private.ask_token() returns text
language plpgsql volatile as $$
declare
  abc constant text := 'abcdefghjkmnpqrstuvwxyz23456789';
  b   bytea := decode(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 'hex');
  t   text := '';
begin
  for i in 0..11 loop t := t || substr(abc, (get_byte(b, i) % 31) + 1, 1); end loop;
  return replace(replace(t, 'l', 'k'), 'o', 'p');
end $$;

-- A person as their friends see them (never their account id).
create or replace function verd_private.person(uid uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('code', p.code, 'name', p.name, 'username', p.username, 'avatar', p.avatar,
           -- Title and bio come from the profile (Thread 1); read by name so this works before that lands.
           'title', to_jsonb(p) ->> 'title',
           'look', (select jsonb_build_object('avatar', s.avatar, 'accent', s.accent)
                      from public.user_settings s where s.user_id = p.id))
    from public.profiles p where p.id = uid
$$;

-- Words that keep anonymous replies kind. Anonymous makes people braver; these stay out of them.
create or replace function verd_private.unkind(t text) returns boolean
language sql immutable as $$
  select coalesce(lower(t), '') ~ '\m(ugly|fat|stupid|dumb|idiot|loser|pathetic|worthless|disgusting|gross|cringe|shut up|nobody likes|hate you|kill yourself|kys|die|trash|lame|weirdo|freak|creep|clown)\M'
$$;

-- Who may ask: anyone 13 or older who isn't blocked from writing. Asks go to friends, so no Google account is needed.
create or replace function verd_private.cannot_ask(uid uuid) returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if uid is null then return 'sign in first'; end if;
  if (select p.born from public.profiles p where p.id = uid) is null then return 'age needed'; end if;
  if not verd_private.age_ok(uid) then return 'asks are for 13 and older'; end if;
  if verd_private.banned(uid) then return 'asking is blocked for you'; end if;
  return null;
end $$;

-- An ask as one person sees it. Names: the author sees every name; everyone else sees a reply's name only when that
-- person is their own friend (or themselves). In an anonymous ask nobody is named, the author included: that's
-- what makes it anonymous, and why its replies have to pass the kindness check. Tallies and replies show once you
-- have answered, so nobody just follows the crowd.
create or replace function verd_private.ask_view(p public.friend_posts, uid uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with mine as (select r.* from public.friend_responses r where r.post_id = p.id and r.user_id = uid),
       open_to_me as (select (p.author = uid) or exists (select 1 from mine) as yes)
  select jsonb_build_object(
    'token', p.token, 'kind', p.kind, 'body', p.body, 'context', p.context,
    'options', (select coalesce(jsonb_agg(o - 'img' || jsonb_build_object('img', exists (select 1 from public.friend_post_images i where i.post_id = p.id and i.idx = (n - 1)::smallint)) order by n), '[]'::jsonb)
                  from jsonb_array_elements(p.options) with ordinality x(o, n)),
    'mine', p.author = uid, 'author', case when p.author = uid then null else verd_private.person(p.author) end,
    'anonymous', p.anonymous, 'all_friends', case when p.author = uid then p.all_friends end,
    'circles', case when p.author = uid then (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'color', c.color, 'emoji', c.emoji) order by c.name), '[]'::jsonb)
                                                  from public.friend_post_circles pc join public.circles c on c.id = pc.circle_id where pc.post_id = p.id) end,
    'link', case when p.author = uid and p.link_on then p.token end,
    't', verd_private.ms(p.created_at), 'expires', verd_private.ms(p.expires_at), 'open', p.expires_at > now(),
    'max_expires', verd_private.ms(p.created_at + make_interval(hours => verd_private.cfg('ask_max_hours'))),
    'day', p.day,
    'asked_you', p.ask_of = uid,
    'seen', p.author = uid or exists (select 1 from public.friend_seen s where s.user_id = uid and s.post_id = p.id),
    'my_answer', (select jsonb_build_object('choice', m.choice, 'body', m.body) from mine m),
    'n', (select count(*)::int from public.friend_responses r where r.post_id = p.id),
    'tally', case when (select yes from open_to_me) then
               (select jsonb_agg((select count(*) from public.friend_responses r where r.post_id = p.id and r.choice = k)::int order by k)
                  from generate_series(0, greatest(case p.kind when 'approve' then 1 when 'rate' then 2 else jsonb_array_length(p.options) - 1 end, 0)) k) end,
    'asker_pick', case when p.kind = 'guess' and ((select yes from open_to_me)) then
                    (select v.choice from public.votes v where v.user_id = p.author and v.day = p.day) end,
    'helpful', (select h.response_id from public.friend_helpful_marks h where h.post_id = p.id),
    'reactions', (select coalesce(jsonb_object_agg(x.emoji, x.n), '{}'::jsonb) from
                    (select f.emoji, count(*)::int as n from public.friend_reactions f where f.post_id = p.id and f.response_id is null group by f.emoji) x),
    'my_reactions', (select coalesce(jsonb_agg(f.emoji), '[]'::jsonb) from public.friend_reactions f where f.post_id = p.id and f.response_id is null and f.user_id = uid),
    'replies', case when (select yes from open_to_me) then (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', r.id, 'choice', r.choice, 'body', case when r.hidden and p.author <> uid and r.user_id <> uid then null else r.body end,
               'hidden', r.hidden, 'mine', r.user_id = uid, 'by_link', r.by_link, 't', verd_private.ms(r.created_at),
               'who', case
                        when r.user_id = uid then verd_private.person(uid)
                        when p.anonymous then null
                        when p.author = uid and r.by_link then jsonb_build_object('name', coalesce(r.link_name, 'Someone'), 'by_link', true)
                        when p.author = uid then verd_private.person(r.user_id)
                        when p.anonymous or r.by_link then null
                        when verd_private.mutual(uid, r.user_id) then verd_private.person(r.user_id)
                        else null end,
               'reactions', (select coalesce(jsonb_object_agg(x.emoji, x.n), '{}'::jsonb) from
                               (select f.emoji, count(*)::int as n from public.friend_reactions f where f.response_id = r.id group by f.emoji) x),
               'my_reactions', (select coalesce(jsonb_agg(f.emoji), '[]'::jsonb) from public.friend_reactions f where f.response_id = r.id and f.user_id = uid),
               'reported', exists (select 1 from public.friend_reports fr where fr.response_id = r.id and fr.reporter = uid))
             order by (select h.response_id from public.friend_helpful_marks h where h.post_id = p.id) = r.id desc nulls last, r.created_at), '[]'::jsonb)
        from public.friend_responses r where r.post_id = p.id) end)
$$;

-- Guess my pick: once the author answers the day's question, everyone who guessed it gets their points (once).
create or replace function verd_private.settle_guess(p public.friend_posts) returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  pick smallint;
  r    record;
begin
  if p.kind <> 'guess' then return; end if;
  select v.choice into pick from public.votes v where v.user_id = p.author and v.day = p.day;
  if pick is null then return; end if;
  for r in select x.user_id from public.friend_responses x where x.post_id = p.id and x.choice = pick and not x.by_link loop
    perform verd_private.emit_event(r.user_id, 'guess_right', jsonb_build_object('post', p.token, 'key', 'guess:' || p.token));
  end loop;
end $$;

-- ---------- Circles ----------
-- A circle's streak: days in a row that the owner and every member answered (today counts once everyone has).
create or replace function verd_private.circle_streak(cid bigint) returns int
language plpgsql stable security definer set search_path = public as $$
declare
  t   date := verd_private.today();
  ids uuid[];
  d   date;
  s   int := 0;
begin
  select array_agg(x) into ids from (
    select c.owner as x from public.circles c where c.id = cid
    union select m.user_id from public.circle_members m where m.circle_id = cid and m.status = 'member') a;
  if coalesce(cardinality(ids), 0) < 2 then return 0; end if;
  d := case when (select count(distinct v.user_id) from public.votes v where v.day = t and v.user_id = any (ids)) = cardinality(ids) then t else t - 1 end;
  while (select count(distinct v.user_id) from public.votes v where v.day = d and v.user_id = any (ids)) = cardinality(ids) and s < 400 loop
    s := s + 1; d := d - 1;
  end loop;
  return s;
end $$;

create or replace function verd_private.default_circle(uid uuid) returns bigint
language plpgsql volatile security definer set search_path = public as $$
declare
  cid bigint;
begin
  select c.id into cid from public.circles c where c.owner = uid and c.is_default;
  if cid is null then
    insert into public.circles (owner, name, color, emoji, is_default) values (uid, 'Close friends', 0, '💚', true)
    on conflict do nothing returning id into cid;
    if cid is null then select c.id into cid from public.circles c where c.owner = uid and c.is_default; end if;
  end if;
  return cid;
end $$;

create or replace function public.my_circles()
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  perform verd_private.ensure_profile(uid);
  perform verd_private.default_circle(uid);
  return jsonb_build_object(
    'mine', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'color', c.color, 'emoji', c.emoji, 'default', c.is_default,
               'notify', c.notify, 'streak', verd_private.circle_streak(c.id),
               'members', coalesce((select jsonb_agg(verd_private.person(m.user_id) || jsonb_build_object('status', m.status)
                                                     order by m.status desc, m.created_at)
                                      from public.circle_members m where m.circle_id = c.id and not verd_private.blocked_either(uid, m.user_id)), '[]'::jsonb),
               'count', (select count(*)::int from public.circle_members m where m.circle_id = c.id and m.status = 'member'
                           and verd_private.mutual(uid, m.user_id)))
             order by c.is_default desc, c.created_at)
        from public.circles c where c.owner = uid), '[]'::jsonb),
    'member_of', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'color', c.color, 'emoji', c.emoji, 'notify', m.notify,
               'streak', verd_private.circle_streak(c.id),
               'owner', verd_private.person(c.owner)) order by m.joined_at desc)
        from public.circle_members m join public.circles c on c.id = m.circle_id
       where m.user_id = uid and m.status = 'member' and verd_private.mutual(uid, c.owner)), '[]'::jsonb),
    'invites', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'color', c.color, 'emoji', c.emoji,
               'owner', verd_private.person(c.owner)) order by m.created_at desc)
        from public.circle_members m join public.circles c on c.id = m.circle_id
       where m.user_id = uid and m.status = 'invited' and verd_private.mutual(uid, c.owner)), '[]'::jsonb));
end $$;

-- Make a circle (cid null) or change one of yours: its name, colour and emoji.
create or replace function public.save_circle(cid bigint, n text, col smallint default 0, emo text default null)
returns bigint
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  nm  text := btrim(coalesce(n, ''));
  new_id bigint;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if char_length(nm) not between 1 and 30 then raise exception 'name your circle (up to 30 letters)' using errcode = '22023'; end if;
  if verd_private.blocked(nm) then raise exception 'blocked words' using errcode = '22023'; end if;
  if col is null or col not between 0 and 7 then raise exception 'bad colour' using errcode = '22023'; end if;
  emo := nullif(btrim(coalesce(emo, '')), '');
  if emo is not null and (char_length(emo) > 8 or emo ~ '[A-Za-z0-9<>]') then raise exception 'one emoji' using errcode = '22023'; end if;
  if cid is null then
    if (select count(*) from public.circles c where c.owner = uid) >= verd_private.cfg('circles_per_person') then
      raise exception 'that is as many circles as you can have' using errcode = '22023';
    end if;
    insert into public.circles (owner, name, color, emoji) values (uid, nm, col, emo) returning circles.id into new_id;
    return new_id;
  end if;
  update public.circles c set name = nm, color = col, emoji = emo where c.id = cid and c.owner = uid returning c.id into new_id;
  if new_id is null then raise exception 'not your circle' using errcode = '42501'; end if;
  return new_id;
end $$;

create or replace function public.delete_circle(cid bigint)
returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign in first' using errcode = '28000'; end if;
  delete from public.circles c where c.id = cid and c.owner = auth.uid() and not c.is_default;
  if not found then raise exception 'not a circle you can delete' using errcode = '22023'; end if;
end $$;

-- Invite friends (by code) to one of your circles. Only mutual friends; each has to accept before they're in.
create or replace function public.circle_invite(cid bigint, codes text[])
returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  c    public.circles;
  them uuid;
  k    text;
  n    int := 0;
  got  int;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  select * into c from public.circles x where x.id = cid and x.owner = uid;
  if not found then raise exception 'not your circle' using errcode = '42501'; end if;
  foreach k in array coalesce(codes[1:50], '{}') loop
    them := verd_private.by_code(k);
    continue when them is null or them = uid or not verd_private.mutual(uid, them);
    if (select count(*) from public.circle_members m where m.circle_id = cid) >= verd_private.cfg('circle_size_max') then
      raise exception 'that circle is full' using errcode = '22023';
    end if;
    insert into public.circle_members (circle_id, user_id) values (cid, them) on conflict do nothing;
    get diagnostics got = row_count;
    if got > 0 then
      n := n + 1;
      perform verd_private.notify(them, 'friends', 'circle_invite', uid,
        coalesce((select p.name from public.profiles p where p.id = uid), 'A friend') || ' invited you to their circle ' || c.name,
        '/friends?tab=circles', 'circle:' || cid);
    end if;
  end loop;
  return n;
end $$;

-- Say yes or no to a circle invite. No leaves no trace.
create or replace function public.circle_reply(cid bigint, yes boolean)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if yes then
    update public.circle_members m set status = 'member', joined_at = now() where m.circle_id = cid and m.user_id = uid and m.status = 'invited';
  else
    delete from public.circle_members m where m.circle_id = cid and m.user_id = uid and m.status = 'invited';
  end if;
  if not found then raise exception 'no invite to that circle' using errcode = '22023'; end if;
end $$;

-- Leave a circle you're in, or (the owner) take someone out of yours.
create or replace function public.leave_circle(cid bigint, c text default null)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if c is null then
    delete from public.circle_members m where m.circle_id = cid and m.user_id = uid;
  else
    delete from public.circle_members m where m.circle_id = cid and m.user_id = verd_private.by_code(c)
       and exists (select 1 from public.circles x where x.id = cid and x.owner = uid);
  end if;
end $$;

-- Notifications for one circle: yours (asks in it) or one you're in.
create or replace function public.circle_notify(cid bigint, yes boolean)
returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign in first' using errcode = '28000'; end if;
  update public.circles c set notify = coalesce(yes, true) where c.id = cid and c.owner = auth.uid();
  update public.circle_members m set notify = coalesce(yes, true) where m.circle_id = cid and m.user_id = auth.uid();
end $$;

-- ---------- Asking ----------
-- kind: approve | pick | advice | guess | rate. opts: for pick, 2 to 4 of {text, thumb} (thumb: a tiny blurred
-- preview, a data: URL under 2 KB); imgs: the photos, base64 JPEG, same order. Goes to the circles given and/or all
-- friends. hours: 24 by default, up to 72. 3 asks a day.
create or replace function public.create_ask(kind text, body text, context text default null, opts jsonb default '[]'::jsonb,
                                             circle_ids bigint[] default '{}', all_friends boolean default false, anonymous boolean default false,
                                             hours int default 24, ask_of text default null, imgs text[] default '{}', link boolean default false)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  why   text := verd_private.cannot_ask(uid);
  b     text := btrim(coalesce(body, ''));
  cx    text := nullif(btrim(coalesce(context, '')), '');
  o     jsonb := '[]'::jsonb;
  x     jsonb;
  tok   text;
  pid   bigint;
  cids  bigint[];
  aud   int;
  them  uuid;
  d     date := verd_private.today();
  q     record;
  i     int;
  jpg   bytea;
begin
  if why is not null then raise exception '%', why using errcode = '42501'; end if;
  if kind not in ('approve', 'pick', 'advice', 'guess', 'rate') then raise exception 'bad kind' using errcode = '22023'; end if;
  if (select count(*) from public.friend_posts p where p.author = uid and verd_private.day_of(p.created_at) = d) >= verd_private.cfg('asks_per_day') then
    raise exception 'that is 3 asks today. Your next ones can go tomorrow.' using errcode = '22023';
  end if;
  if kind = 'guess' then
    select * into q from verd_private.question_for(d);
    if exists (select 1 from public.votes v where v.user_id = uid and v.day = d) then
      raise exception 'you already answered today. Ask before you answer, so they can guess.' using errcode = '22023';
    end if;
    b := coalesce(nullif(b, ''), 'Guess my pick: ' || q.text);
    select jsonb_agg(jsonb_build_object('text', a)) into o from unnest(q.answers) a;
  elsif kind = 'pick' then
    if opts is null or jsonb_typeof(opts) <> 'array' or jsonb_array_length(opts) not between 2 and 4 then
      raise exception 'pick needs 2 to 4 options' using errcode = '22023';
    end if;
    i := 0;
    for x in select * from jsonb_array_elements(opts) loop
      if char_length(coalesce(btrim(x ->> 'text'), '')) > 40 or verd_private.blocked(coalesce(x ->> 'text', '')) then
        raise exception 'blocked words' using errcode = '22023';
      end if;
      if coalesce(btrim(x ->> 'text'), '') = '' and (imgs is null or coalesce(imgs[i + 1], '') = '') then
        raise exception 'each option needs words or a photo' using errcode = '22023';
      end if;
      o := o || jsonb_build_array(jsonb_build_object('text', nullif(btrim(x ->> 'text'), ''),
             'thumb', case when (x ->> 'thumb') ~ '^data:image/(jpeg|webp|png);base64,[A-Za-z0-9+/=]{1,2700}$' then x ->> 'thumb' end));
      i := i + 1;
    end loop;
  end if;
  if char_length(b) not between 1 and 200 then raise exception 'write your question (up to 200 letters)' using errcode = '22023'; end if;
  if cx is not null and char_length(cx) > 300 then raise exception 'context is up to 300 letters' using errcode = '22023'; end if;
  if verd_private.blocked(b) or verd_private.blocked(coalesce(cx, '')) then raise exception 'blocked words' using errcode = '22023'; end if;
  hours := coalesce(hours, 24);
  if hours < 1 or hours > verd_private.cfg('ask_max_hours') then raise exception 'an ask stays open 1 to 72 hours' using errcode = '22023'; end if;
  -- The audience: your own circles only, and at least someone.
  select array_agg(c.id) into cids from public.circles c where c.owner = uid and c.id = any (coalesce(circle_ids, '{}'));
  if ask_of is not null then
    them := verd_private.by_code(ask_of);
    if kind <> 'advice' or them is null or not verd_private.mutual(uid, them) then raise exception 'you can ask a friend directly for advice only' using errcode = '22023'; end if;
  end if;
  if coalesce(cardinality(cids), 0) = 0 and not coalesce(all_friends, false) and them is null and not coalesce(link, false) then
    raise exception 'pick who to ask' using errcode = '22023';
  end if;
  -- Anonymous answers only inside circles of 20 or fewer, never to all friends.
  if coalesce(anonymous, false) then
    select count(distinct m.user_id)::int into aud from public.circle_members m where m.circle_id = any (coalesce(cids, '{}')) and m.status = 'member';
    if coalesce(all_friends, false) or coalesce(cardinality(cids), 0) = 0 or aud > verd_private.cfg('anon_circle_max') then
      raise exception 'anonymous answers work in circles of 20 or fewer' using errcode = '22023';
    end if;
  end if;
  tok := verd_private.ask_token();
  insert into public.friend_posts (token, author, kind, body, context, options, all_friends, anonymous, link_on, ask_of, day, expires_at)
  values (tok, uid, kind, b, cx, coalesce(o, '[]'::jsonb), coalesce(all_friends, false), coalesce(anonymous, false), coalesce(link, false), them,
          case when kind = 'guess' then d end, now() + make_interval(hours => hours))
  returning id into pid;
  insert into public.friend_post_circles (post_id, circle_id) select pid, unnest(coalesce(cids, '{}')) on conflict do nothing;
  if kind = 'pick' and imgs is not null then
    for i in 1 .. least(cardinality(imgs), jsonb_array_length(o)) loop
      continue when coalesce(imgs[i], '') = '';
      jpg := verd_private.clean_jpeg(imgs[i]);
      if jpg is null then raise exception 'that photo did not work, try another' using errcode = '22023'; end if;
      insert into public.friend_post_images (post_id, idx, jpeg) values (pid, (i - 1)::smallint, jpg);
    end loop;
  end if;
  perform verd_private.emit_event(uid, 'friend_ask_created', jsonb_build_object('post', tok, 'kind', kind));
  -- Tell the audience, as one quiet line each (their caps and mutes apply).
  perform verd_private.notify(f, 'friends', case when f = them then 'ask_direct' else 'ask' end, uid,
            coalesce((select p.name from public.profiles p where p.id = uid), 'A friend') || case when f = them then ' asked you for advice' else ' wants your take' end,
            '/friends', 'ask:' || tok)
    from (select fr as f from verd_private.friends_of(uid) fr) a
   where exists (select 1 from public.friend_posts p where p.id = pid and verd_private.in_audience(p, f))
     and not exists (select 1 from public.circle_members m join public.friend_post_circles pc on pc.circle_id = m.circle_id
                      where pc.post_id = pid and m.user_id = f and not m.notify and not coalesce(all_friends, false));
  return jsonb_build_object('token', tok, 'expires', verd_private.ms(now() + make_interval(hours => hours)));
end $$;

-- Everything on the Friends page for you: asks waiting on you (oldest first, the inbox), asks from friends you've
-- answered, your own asks (the last 30 days, with their verdicts), circle invites, today's nudges and asks left today.
create or replace function public.friends_feed()
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  p   public.friend_posts;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  perform verd_private.ensure_profile(uid);
  for p in select * from public.friend_posts x where x.kind = 'guess' and x.status = 'open' and x.day >= verd_private.today() - 3
              and (x.author = uid or verd_private.in_audience(x, uid)) loop
    perform verd_private.settle_guess(p);
  end loop;
  return jsonb_build_object(
    'waiting', coalesce((select jsonb_agg(verd_private.ask_view(x, uid) order by exists (select 1 from public.mutes m where m.muter = uid and m.muted = x.author), x.created_at)
                           from public.friend_posts x
                          where verd_private.in_audience(x, uid)
                            and not exists (select 1 from public.friend_responses r where r.post_id = x.id and r.user_id = uid)), '[]'::jsonb),
    'answered', coalesce((select jsonb_agg(verd_private.ask_view(x, uid) order by x.created_at desc)
                            from (select * from public.friend_posts x
                                   where verd_private.in_audience(x, uid)
                                     and exists (select 1 from public.friend_responses r where r.post_id = x.id and r.user_id = uid)
                                   order by x.created_at desc limit 30) x), '[]'::jsonb),
    'mine', coalesce((select jsonb_agg(verd_private.ask_view(x, uid) order by x.created_at desc)
                        from (select * from public.friend_posts x where x.author = uid and x.status = 'open' and x.created_at > now() - interval '30 days'
                               order by x.created_at desc limit 30) x), '[]'::jsonb),
    'nudges', coalesce((select jsonb_agg(verd_private.person(n.from_user) || jsonb_build_object('t', verd_private.ms(n.created_at)) order by n.created_at desc)
                          from public.nudges n where n.to_user = uid and n.day = verd_private.today()
                           and verd_private.mutual(uid, n.from_user)
                           and not exists (select 1 from public.mutes m where m.muter = uid and m.muted = n.from_user)), '[]'::jsonb),
    'invites', (select count(*)::int from public.circle_members m join public.circles c on c.id = m.circle_id
                 where m.user_id = uid and m.status = 'invited' and verd_private.mutual(uid, c.owner)),
    'asks_left', greatest(0, verd_private.cfg('asks_per_day') - (select count(*)::int from public.friend_posts x where x.author = uid and verd_private.day_of(x.created_at) = verd_private.today())),
    'can_ask', verd_private.cannot_ask(uid),
    'friends', (select count(*)::int from verd_private.friends_of(uid)));
end $$;

-- One ask, for its audience and author only, opened from the inbox. Marks it seen.
create or replace function public.get_ask(t text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  p   public.friend_posts;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  select * into p from public.friend_posts x where x.token = lower(btrim(coalesce(t, '')));
  if not found or not verd_private.sees_ask(p, uid) then return null; end if;
  perform verd_private.settle_guess(p);
  insert into public.friend_seen (user_id, post_id) values (uid, p.id) on conflict do nothing;
  return verd_private.ask_view(p, uid);
end $$;

-- The photos of a Pick for me ask, as data: URLs, for its audience and author only.
create or replace function public.ask_photos(t text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  p public.friend_posts;
begin
  select * into p from public.friend_posts x where x.token = lower(btrim(coalesce(t, '')));
  if not found or not (verd_private.sees_ask(p, auth.uid()) or (p.link_on and p.status = 'open' and p.expires_at > now())) then return null; end if;
  return (select coalesce(jsonb_object_agg(i.idx, 'data:image/jpeg;base64,' || replace(encode(i.jpeg, 'base64'), E'\n', '')), '{}'::jsonb)
            from public.friend_post_images i where i.post_id = p.id);
end $$;

-- Answer an ask (or change your answer while it's open). approve: 0 yes, 1 no; pick and guess: the option;
-- rate: 0 agree, 1 disagree, 2 needs work; advice: words only. Words are up to 140 letters, filtered, and in an
-- anonymous ask they have to stay kind.
create or replace function verd_private.check_answer(p public.friend_posts, c smallint, words text) returns void
language plpgsql stable security definer set search_path = public as $$
declare
  n int := case p.kind when 'approve' then 2 when 'rate' then 3 when 'advice' then 0 else jsonb_array_length(p.options) end;
begin
  if p.kind = 'advice' then
    if words is null then raise exception 'write your advice' using errcode = '22023'; end if;
  elsif c is null or c < 0 or c >= n then
    raise exception 'bad answer' using errcode = '22023';
  end if;
  if words is not null and (char_length(words) > 140 or verd_private.blocked(words)) then raise exception 'blocked words' using errcode = '22023'; end if;
  if words is not null and p.anonymous and verd_private.unkind(words) then
    raise exception 'anonymous replies have to stay kind' using errcode = '22023';
  end if;
  if p.kind = 'guess' and exists (select 1 from public.votes v where v.user_id = p.author and v.day = p.day) then
    raise exception 'they already answered, so guessing is closed' using errcode = '22023';
  end if;
end $$;

create or replace function public.answer_ask(t text, c smallint default null, words text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  p    public.friend_posts;
  w    text := nullif(btrim(coalesce(words, '')), '');
  got  int;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  select * into p from public.friend_posts x where x.token = lower(btrim(coalesce(t, '')));
  if not found or not verd_private.in_audience(p, uid) then raise exception 'this ask is closed or not for you' using errcode = '42501'; end if;
  perform verd_private.check_answer(p, c, w);
  insert into public.friend_responses (post_id, user_id, choice, body) values (p.id, uid, case when p.kind = 'advice' then null else c end, w)
  on conflict (post_id, user_id) do update set choice = excluded.choice, body = excluded.body, updated_at = now()
    where not public.friend_responses.by_link;
  get diagnostics got = row_count;
  insert into public.friend_seen (user_id, post_id) values (uid, p.id) on conflict do nothing;
  if got > 0 and not exists (select 1 from public.events e where e.user_id = uid and e.type = 'friend_answer' and e.payload ->> 'post' = p.token) then
    perform verd_private.emit_event(uid, 'friend_answer', jsonb_build_object('post', p.token, 'kind', p.kind, 'key', 'answer:' || p.token));
    perform verd_private.notify(p.author, 'friends', 'answer', uid,
      case when p.anonymous then 'Someone answered your ask' else coalesce((select x.name from public.profiles x where x.id = uid), 'A friend') || ' answered your ask' end,
      '/friends', 'answers:' || p.token || ':' || verd_private.today());
  end if;
  return verd_private.ask_view(p, uid);
end $$;

-- Kind-only reactions: on the ask (rid null) or one reply. Tap again to take it back.
create or replace function public.react_ask(t text, rid bigint, e text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  p   public.friend_posts;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if e is null or e not in ('👍', '❤️', '😂', '🤝', '💡') then raise exception 'kind reactions only' using errcode = '22023'; end if;
  select * into p from public.friend_posts x where x.token = lower(btrim(coalesce(t, '')));
  if not found or not verd_private.sees_ask(p, uid) then raise exception 'not for you' using errcode = '42501'; end if;
  if rid is not null and not exists (select 1 from public.friend_responses r where r.id = rid and r.post_id = p.id) then
    raise exception 'no such reply' using errcode = '22023';
  end if;
  delete from public.friend_reactions f where f.post_id = p.id and coalesce(f.response_id, 0) = coalesce(rid, 0) and f.user_id = uid and f.emoji = e;
  if not found then
    insert into public.friend_reactions (post_id, response_id, user_id, emoji) values (p.id, rid, uid, e);
  end if;
  return verd_private.ask_view(p, uid);
end $$;

-- Advice: the author marks the most helpful reply, once. Its writer gets the Advisor point and XP.
create or replace function public.mark_helpful(t text, rid bigint)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  p   public.friend_posts;
  r   public.friend_responses;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  select * into p from public.friend_posts x where x.token = lower(btrim(coalesce(t, ''))) and x.author = uid and x.status = 'open';
  if not found then raise exception 'not your ask' using errcode = '42501'; end if;
  if p.kind <> 'advice' then raise exception 'only advice has a most helpful reply' using errcode = '22023'; end if;
  select * into r from public.friend_responses x where x.id = rid and x.post_id = p.id and not x.hidden;
  if not found then raise exception 'no such reply' using errcode = '22023'; end if;
  insert into public.friend_helpful_marks (post_id, response_id) values (p.id, rid) on conflict do nothing;
  if not found then raise exception 'you already picked the most helpful reply' using errcode = '22023'; end if;
  if r.user_id <> uid then
    perform verd_private.emit_event(uid, 'helpful_marked', jsonb_build_object('post', p.token, 'author_id', r.user_id, 'key', 'helpful:' || p.token));
    if not r.by_link then
      perform verd_private.notify(r.user_id, 'friends', 'helpful', uid, 'Your advice was marked most helpful', '/friends', 'helpful:' || p.token);
    end if;
  end if;
  return verd_private.ask_view(p, uid);
end $$;

-- The author keeps an ask open longer (up to 3 days from when it was made), or closes it now.
create or replace function public.extend_ask(t text, hours int)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  p   public.friend_posts;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  update public.friend_posts x
     set expires_at = least(x.created_at + make_interval(hours => verd_private.cfg('ask_max_hours')), greatest(now() + interval '1 second', now() + make_interval(hours => greatest(0, coalesce(hours, 0)))))
   where x.token = lower(btrim(coalesce(t, ''))) and x.author = uid and x.status = 'open'
  returning * into p;
  if not found then raise exception 'not your ask' using errcode = '42501'; end if;
  return verd_private.ask_view(p, uid);
end $$;

-- The author takes an ask down: it's gone for everyone, link included.
create or replace function public.delete_ask(t text)
returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'sign in first' using errcode = '28000'; end if;
  update public.friend_posts x set status = 'removed', link_on = false where x.token = lower(btrim(coalesce(t, ''))) and x.author = auth.uid();
  delete from public.friend_post_images i using public.friend_posts x where i.post_id = x.id and x.token = lower(btrim(coalesce(t, ''))) and x.author = auth.uid();
end $$;

-- Turn the link for friends not on Verd on or off.
create or replace function public.ask_link(t text, yes boolean)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  tok text;
begin
  if auth.uid() is null then raise exception 'sign in first' using errcode = '28000'; end if;
  update public.friend_posts x set link_on = coalesce(yes, false)
   where x.token = lower(btrim(coalesce(t, ''))) and x.author = auth.uid() and x.status = 'open'
  returning x.token into tok;
  if tok is null then raise exception 'not your ask' using errcode = '42501'; end if;
  return case when yes then tok end;
end $$;

-- Report a reply. Enough reports collapse it for everyone (the author and its writer still see it was hidden).
create or replace function public.report_reply(rid bigint, why text default null)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  r   public.friend_responses;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  select * into r from public.friend_responses x where x.id = rid;
  if not found or not exists (select 1 from public.friend_posts p where p.id = r.post_id and verd_private.sees_ask(p, uid)) then
    raise exception 'not for you' using errcode = '42501';
  end if;
  if r.user_id = uid then raise exception 'that is your own reply' using errcode = '22023'; end if;
  insert into public.friend_reports (reporter, response_id, reason) values (uid, rid, left(nullif(btrim(coalesce(why, '')), ''), 200)) on conflict do nothing;
  if (select count(*) from public.friend_reports f where f.response_id = rid) >= verd_private.cfg('reply_reports_hide') then
    update public.friend_responses x set hidden = true where x.id = rid;
  end if;
end $$;

-- A gentle nudge: "Maya wants your take". One a day to each friend, and nothing if they muted you or nudges.
create or replace function public.nudge_friend(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
  got  int;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if them is null or them = uid or not verd_private.mutual(uid, them) then raise exception 'you can nudge friends only' using errcode = '22023'; end if;
  insert into public.nudges (from_user, to_user, day) values (uid, them, verd_private.today()) on conflict do nothing;
  get diagnostics got = row_count;
  if got = 0 then return 'already'; end if;
  perform verd_private.notify(them, 'friends', 'nudge', uid,
    coalesce((select p.name from public.profiles p where p.id = uid), 'A friend') || ' wants your take', '/friends', 'nudge:' || uid || ':' || verd_private.today());
  return 'sent';
end $$;

-- ---------- A friend's card ----------
-- Agreement (only once you share enough days, and never with someone who keeps answers to themselves), the shared
-- streak, their Advisor stat, their look, and whether you muted them. For mutual friends only.
create or replace function verd_private.pair_streak(a uuid, b uuid) returns int
language plpgsql stable security definer set search_path = public as $$
declare
  t date := verd_private.today();
  d date;
  s int := 0;
begin
  -- Days both answered, counting back from today (or yesterday, while today is still open for one of you).
  d := case when exists (select 1 from public.votes x where x.user_id = a and x.day = t) and exists (select 1 from public.votes x where x.user_id = b and x.day = t) then t else t - 1 end;
  while exists (select 1 from public.votes x where x.user_id = a and x.day = d) and exists (select 1 from public.votes x where x.user_id = b and x.day = d) loop
    s := s + 1; d := d - 1;
  end loop;
  return s;
end $$;

create or replace function public.friend_card(c text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  them    uuid := verd_private.by_code(c);
  minimum int := verd_private.cfg('min_friend_overlap');
  sh      int;
  ag      int;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if them is null or not verd_private.mutual(uid, them) then return null; end if;
  select count(*)::int, (count(*) filter (where f.choice = m.choice))::int into sh, ag
    from public.votes f join public.votes m on m.user_id = uid and m.day = f.day
   where f.user_id = them and f.day < verd_private.today();
  return verd_private.person(them) || jsonb_build_object(
    'shared', sh,
    'agree', case when sh >= minimum and (select p.vote_visibility from public.profiles p where p.id = them) = 'friends'
                   and (select p.vote_visibility from public.profiles p where p.id = uid) = 'friends' then ag end,
    'pair_streak', verd_private.pair_streak(uid, them),
    'advisor', coalesce((select s.advisor_score from public.user_stats s where s.user_id = them), 0),
    'level', coalesce((select s.level from public.user_stats s where s.user_id = them), 1),
    'bio', (select to_jsonb(p) ->> 'bio' from public.profiles p where p.id = them),
    'pinned', coalesce((select to_jsonb(s.pinned) from public.user_settings s where s.user_id = them), '[]'::jsonb),
    'muted', exists (select 1 from public.mutes m where m.muter = uid and m.muted = them),
    'nudged', exists (select 1 from public.nudges n where n.from_user = uid and n.to_user = them and n.day = verd_private.today()));
end $$;

-- Twin and Opposite (the friends you agree with most and least) and this week's agreement with each friend, for
-- the Friends page and the Weekly Friends Recap. Same rules as friend_card: enough shared days, nobody private.
create or replace function public.friends_recap()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  t       date := verd_private.today();
  minimum int := verd_private.cfg('min_friend_overlap');
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  return (with f as (
            select p.id, p.code, p.name, p.username, p.avatar,
                   count(*)::int as shared, (count(*) filter (where fv.choice = mv.choice))::int as agree,
                   (count(*) filter (where fv.day >= t - 7))::int as week, (count(*) filter (where fv.day >= t - 7 and fv.choice = mv.choice))::int as week_agree
              from verd_private.friends_of(uid) fr
              join public.profiles p on p.id = fr and p.vote_visibility = 'friends'
              join public.votes fv on fv.user_id = p.id and fv.day < t
              join public.votes mv on mv.user_id = uid and mv.day = fv.day
             where (select q.vote_visibility from public.profiles q where q.id = uid) = 'friends'
             group by p.id, p.code, p.name, p.username, p.avatar)
          select jsonb_build_object(
            'twin', (select jsonb_build_object('code', code, 'name', name, 'username', username, 'avatar', avatar, 'agree', agree, 'shared', shared)
                       from f where shared >= minimum order by agree::float / shared desc, shared desc limit 1),
            'opposite', (select jsonb_build_object('code', code, 'name', name, 'username', username, 'avatar', avatar, 'agree', agree, 'shared', shared)
                           from f where shared >= minimum order by agree::float / shared, shared desc limit 1),
            'week', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'username', username, 'avatar', avatar, 'agree', week_agree, 'of', week)
                                                order by week_agree::float / week desc, week desc)
                                from f where week >= 3), '[]'::jsonb),
            'asks', (select count(*)::int from public.friend_posts x where x.author = uid and x.created_at > now() - interval '7 days'),
            'answers', (select count(*)::int from public.friend_responses r where r.user_id = uid and r.created_at > now() - interval '7 days'),
            'helpful', (select count(*)::int from public.friend_helpful_marks h join public.friend_responses r on r.id = h.response_id
                         where r.user_id = uid and h.created_at > now() - interval '7 days')));
end $$;

-- ---------- The link page (/f/<token>): answering without an account ----------
-- Whoever has the link sees this one ask: its question, options and the asker's first name, never anyone's account,
-- other replies' names or anything else of the asker's. Answering needs no sign-up: the page's quiet anonymous
-- session is enough, one answer per session, a few an hour.
create or replace function verd_private.link_view(p public.friend_posts, uid uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('token', p.token, 'kind', p.kind, 'body', p.body, 'context', p.context,
    'options', (select coalesce(jsonb_agg(o - 'img' || jsonb_build_object('img', exists (select 1 from public.friend_post_images i where i.post_id = p.id and i.idx = (n - 1)::smallint)) order by n), '[]'::jsonb)
                  from jsonb_array_elements(p.options) with ordinality x(o, n)),
    'asker', coalesce((select pr.name from public.profiles pr where pr.id = p.author), 'Your friend'),
    'open', p.expires_at > now(), 'expires', verd_private.ms(p.expires_at),
    'answered', exists (select 1 from public.friend_responses r where r.post_id = p.id and r.user_id = uid),
    'n', (select count(*)::int from public.friend_responses r where r.post_id = p.id),
    'tally', case when exists (select 1 from public.friend_responses r where r.post_id = p.id and r.user_id = uid) then
               (select jsonb_agg((select count(*) from public.friend_responses r where r.post_id = p.id and r.choice = k)::int order by k)
                  from generate_series(0, greatest(case p.kind when 'approve' then 1 when 'rate' then 2 else jsonb_array_length(p.options) - 1 end, 0)) k) end,
    'my_answer', (select jsonb_build_object('choice', r.choice, 'body', r.body) from public.friend_responses r where r.post_id = p.id and r.user_id = uid))
$$;

create or replace function public.link_ask(t text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  p public.friend_posts;
begin
  select * into p from public.friend_posts x where x.token = lower(btrim(coalesce(t, ''))) and x.link_on and x.status = 'open';
  if not found then return null; end if;
  return verd_private.link_view(p, auth.uid());
end $$;

create or replace function public.link_answer(t text, c smallint default null, words text default null, nm text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  p   public.friend_posts;
  w   text := nullif(btrim(coalesce(words, '')), '');
  n   text := nullif(btrim(coalesce(nm, '')), '');
  got int;
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  select * into p from public.friend_posts x where x.token = lower(btrim(coalesce(t, ''))) and x.link_on and x.status = 'open';
  if not found or p.expires_at <= now() then raise exception 'this ask is closed' using errcode = '22023'; end if;
  if p.author = uid then raise exception 'that is your own ask' using errcode = '22023'; end if;
  if verd_private.in_audience(p, uid) then return public.answer_ask(t, c, words); end if;
  if n is not null and (char_length(n) > 24 or verd_private.blocked(n)) then raise exception 'blocked words' using errcode = '22023'; end if;
  perform verd_private.check_answer(p, c, w);
  perform verd_private.spend_lookup(uid, 'link_answer', verd_private.cfg('link_answers_per_hour'));
  insert into public.friend_responses (post_id, user_id, by_link, link_name, choice, body)
  values (p.id, uid, true, n, case when p.kind = 'advice' then null else c end, w)
  on conflict (post_id, user_id) do nothing;
  get diagnostics got = row_count;
  if got > 0 then
    perform verd_private.ensure_profile(uid);
    perform verd_private.emit_event(uid, 'friend_answer', jsonb_build_object('post', p.token, 'kind', p.kind, 'by_link', true, 'key', 'answer:' || p.token));
    perform verd_private.notify(p.author, 'friends', 'answer', null, coalesce(n, 'Someone') || ' answered your ask from your link', '/friends',
      'answers:' || p.token || ':' || verd_private.today());
  end if;
  return verd_private.link_view(p, uid);
end $$;

-- ---------- Finding friends from your contacts (opt in, both sides) ----------
-- Nothing leaves the phone but SHA-256 hashes of "verd-contacts-v1:" + a normalised phone number or email. You can be
-- found by people who have your number only if you opted in (set_contact_hashes with your own); you look up your
-- contacts' hashes with match_contacts, a few times an hour, and see only people who opted in. Hashes you send to
-- look up are never kept.
create table if not exists public.contact_hashes (
  user_id uuid not null references auth.users (id) on delete cascade,
  hash    text not null check (hash ~ '^[0-9a-f]{64}$'),
  primary key (user_id, hash)
);
create index if not exists contact_hashes_by_hash on public.contact_hashes (hash);
alter table public.contact_hashes enable row level security;
revoke all on public.contact_hashes from public, anon, authenticated;

create or replace function public.set_contact_hashes(hs text[])
returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if cardinality(coalesce(hs, '{}')) > 4 then raise exception 'up to 4' using errcode = '22023'; end if;
  delete from public.contact_hashes c where c.user_id = uid;
  insert into public.contact_hashes (user_id, hash)
  select uid, h from unnest(coalesce(hs, '{}')) h where h ~ '^[0-9a-f]{64}$' on conflict do nothing;
  return (select count(*)::int from public.contact_hashes c where c.user_id = uid);
end $$;

create or replace function public.match_contacts(hs text[])
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if cardinality(coalesce(hs, '{}')) > 1000 then raise exception 'too many contacts at once' using errcode = '22023'; end if;
  perform verd_private.spend_lookup(uid, 'contacts', 3);
  return coalesce((select jsonb_agg(verd_private.person(x.user_id) || jsonb_build_object('friend', verd_private.mutual(uid, x.user_id)))
                     from (select distinct c.user_id from public.contact_hashes c
                            where c.hash = any (hs) and c.user_id <> uid and not verd_private.blocked_either(uid, c.user_id)
                            limit 50) x), '[]'::jsonb);
end $$;

-- ---------- Jobs ----------
-- Asks past their time close by themselves (nobody but the author sees them after). Their photos go after 7 days,
-- and the asks themselves, with every reply, after 30. Safe to run any number of times.
create or replace function verd_private.expire_asks() returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  n int;
begin
  delete from public.friend_post_images i using public.friend_posts p where i.post_id = p.id and p.expires_at < now() - interval '7 days';
  delete from public.friend_posts p where p.expires_at < now() - interval '30 days' or (p.status = 'removed' and p.created_at < now() - interval '1 day');
  get diagnostics n = row_count;
  update public.friend_posts p set link_on = false where p.link_on and p.expires_at < now();
  delete from public.nudges n where n.day < verd_private.today() - 7;
  delete from public.friend_seen s where s.seen_at < now() - interval '30 days';
  return n;
end $$;

revoke all on all functions in schema verd_private from public, anon, authenticated;
do $$
declare
  f text;
begin
  foreach f in array array['my_circles()', 'save_circle(bigint, text, smallint, text)', 'delete_circle(bigint)', 'circle_invite(bigint, text[])',
    'circle_reply(bigint, boolean)', 'leave_circle(bigint, text)', 'circle_notify(bigint, boolean)',
    'create_ask(text, text, text, jsonb, bigint[], boolean, boolean, int, text, text[], boolean)', 'friends_feed()', 'get_ask(text)',
    'ask_photos(text)', 'answer_ask(text, smallint, text)', 'react_ask(text, bigint, text)', 'mark_helpful(text, bigint)', 'extend_ask(text, int)',
    'delete_ask(text)', 'ask_link(text, boolean)', 'report_reply(bigint, text)', 'nudge_friend(text)', 'friend_card(text)', 'friends_recap()',
    'link_ask(text)', 'link_answer(text, smallint, text, text)', 'set_contact_hashes(text[])', 'match_contacts(text[])'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
end $$;
-- The link page shows its one ask (and its photos) before anyone has a session.
grant execute on function public.link_ask(text) to anon;
grant execute on function public.ask_photos(text) to anon;

-- Identity columns come with sequences, which the browser roles never need.
revoke all on all sequences in schema public from public, anon, authenticated;
