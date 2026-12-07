-- Friends and profile, Batch 5 of Heaton's plan (2026-12-07): Verd is social media, not a game.
--   * Close friends: one list you pick from your friends (they're never asked or told), and posts only they see.
--     It takes the place of circles, which only ever worked with friends' asks (switched off).
--   * One link on your profile, next to the bio, for friends to see.
--   * Your own posts for the grid on Me (my_posts).
--   * The Friends Recap is monthly: who you agreed with most over the last 30 days.
-- Safe to run twice, like every migration.

-- ---------- Close friends ----------
create table if not exists public.close_friends (
  owner      uuid        not null references auth.users (id) on delete cascade,
  friend     uuid        not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (owner, friend),
  check (owner <> friend)
);
create index if not exists close_friends_by_friend on public.close_friends (friend);
alter table public.close_friends enable row level security;
revoke all on public.close_friends from public, anon, authenticated;

-- Add or take off one friend, by code. Only a mutual friend can be added. Returns your whole list (codes).
create or replace function public.set_close_friend(c text, on_ boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if on_ is null then raise exception 'bad choice' using errcode = '22023'; end if;
  if on_ then
    if them is null or not verd_private.mutual(uid, them) then
      raise exception 'only friends can be close friends' using errcode = '22023';
    end if;
    if (select count(*) from public.close_friends x where x.owner = uid) >= 100 then
      raise exception 'that is enough close friends' using errcode = '22023';
    end if;
    insert into public.close_friends (owner, friend) values (uid, them) on conflict do nothing;
  elsif them is not null then
    delete from public.close_friends x where x.owner = uid and x.friend = them;
  end if;
  return public.my_close_friends();
end $$;

-- Your close friends' codes. Someone who stopped being a friend drops off by themselves.
create or replace function public.my_close_friends()
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(p.code order by p.code), '[]'::jsonb)
    from public.close_friends x join public.profiles p on p.id = x.friend
   where x.owner = auth.uid() and verd_private.mutual(x.owner, x.friend)
$$;
revoke all on function public.set_close_friend(text, boolean) from public, anon;
revoke all on function public.my_close_friends() from public, anon;
grant execute on function public.set_close_friend(text, boolean) to authenticated;
grant execute on function public.my_close_friends() to authenticated;

-- Posts to close friends: scope 'close'. Only the poster's mutual friends who are on the poster's list see them.
alter table public.posts drop constraint if exists posts_scope_check;
alter table public.posts add constraint posts_scope_check check (scope in ('world', 'country', 'state', 'city', 'friends', 'close'));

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
           when 'close'   then verd_private.mutual(p.user_id, uid)
                               and exists (select 1 from public.close_friends x where x.owner = p.user_id and x.friend = uid)
           else false
         end
$$;
revoke all on function verd_private.sees(public.posts, uuid, text, text, text) from public, anon, authenticated;

-- Close-friends posts don't count toward the wait between public posts, like friends posts.
create or replace function verd_private.public_next(uid uuid, wait_min int) returns int
language sql stable security definer set search_path = public as $$
  select greatest(0, ceil(extract(epoch from greatest(
           (select max(x.created_at) from public.posts x where x.user_id = uid and x.scope not in ('friends', 'close')),
           (select p.deleted_public_at from public.profiles p where p.id = uid))
         + make_interval(mins => wait_min) - now()))::int)
$$;
revoke all on function verd_private.public_next(uuid, int) from public, anon, authenticated;

create or replace function public.delete_mine(what text, iid bigint)
returns text
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  k   int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if what = 'post' then
    -- A deleted public post still counts for the wait before the next one.
    update public.profiles pr set deleted_public_at = greatest(pr.deleted_public_at, x.created_at)
      from public.posts x where x.id = iid and x.user_id = uid and x.scope not in ('friends', 'close') and pr.id = uid;
    delete from public.posts x where x.id = iid and x.user_id = uid;
  elsif what = 'comment' then
    delete from public.comments x where x.id = iid and x.user_id = uid;
  else
    raise exception 'bad kind' using errcode = '22023';
  end if;
  get diagnostics k = row_count;
  if k = 0 then
    raise exception 'no such item' using errcode = '22023';
  end if;
  return 'deleted';
end $$;

-- create_post_v2 learns 'close': checked like a friends post, then kept as close friends only.
create or replace function public.create_post_v2(body text, scope text, cc text default 'XX', st text default null, ci text default null,
                                                 opts text[] default null, kind text default 'post', pics text[] default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k     text := coalesce(kind, 'post');
  is_close boolean := scope = 'close';
  o     text[] := array(select nullif(btrim(regexp_replace(coalesce(x, ''), '\s+', ' ', 'g')), '') from unnest(coalesce(opts, '{}'::text[])) x);
  r     jsonb;
  x     text;
begin
  o := array(select y from unnest(o) y where y is not null);
  if k not in ('post', 'advice') then
    raise exception 'bad kind' using errcode = '22023';
  end if;
  if k = 'advice' and (scope not in ('friends', 'close') or scope is null or cardinality(o) > 0) then
    raise exception 'advice posts go to friends, with no answers' using errcode = '22023';
  end if;
  if cardinality(o) = 1 or cardinality(o) > 4 then
    raise exception 'give 2 to 4 answers' using errcode = '22023';
  end if;
  if (select count(distinct lower(y)) from unnest(o) y) <> cardinality(o) then
    raise exception 'give different answers' using errcode = '22023';
  end if;
  foreach x in array o loop
    if char_length(x) > 30 then raise exception 'answers are 1 to 30 characters' using errcode = '22023'; end if;
    if verd_private.blocked(x) then raise exception 'blocked words' using errcode = '22023'; end if;
  end loop;
  r := public.create_post(body, 0::smallint, case when is_close then 'friends' else scope end, cc, st, ci, o[1], o[2], pics);
  if cardinality(o) > 2 or k <> 'post' or is_close then
    update public.posts p set opt_c = o[3], opt_d = o[4], kind = k, scope = case when is_close then 'close' else p.scope end
     where p.id = (r ->> 'id')::bigint;
  end if;
  return r;
end $$;
revoke all on function public.create_post_v2(text, text, text, text, text, text[], text, text[]) from public, anon;
grant execute on function public.create_post_v2(text, text, text, text, text, text[], text, text[]) to authenticated;

-- ---------- One link on your profile ----------
alter table public.profiles add column if not exists link text check (link is null or char_length(link) between 8 and 100);

-- An http(s) address with no spaces, up to 100 characters; empty takes it off. Only your friends ever see it.
create or replace function public.set_profile_link(link text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  l   text := btrim(coalesce(link, ''));
begin
  if uid is null then raise exception 'sign in first' using errcode = '28000'; end if;
  if l <> '' and l !~* '^https?://' then l := 'https://' || l; end if;
  if l <> '' and (char_length(l) > 100 or l !~* '^https?://[a-z0-9-]+(\.[a-z0-9-]+)+(:[0-9]+)?(/[^\s<>"]*)?$') then
    raise exception 'that does not look like a link' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  update public.profiles p set link = nullif(l, '') where p.id = uid;
  return jsonb_build_object('link', nullif(l, ''));
end $$;
revoke all on function public.set_profile_link(text) from public, anon;
grant execute on function public.set_profile_link(text) to authenticated;

-- my_profile, plus the link.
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
    'bio', p.bio,
    'link', p.link,
    'title', p.title,
    'who_sees', p.vote_visibility,
    'in_suggestions', p.suggestable,
    'answered', verd_private.answered_days(uid),
    'streak', verd_private.streak(uid));
end $$;

-- friend_card, plus their link and whether they're on your close friends.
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
    'link', (select p.link from public.profiles p where p.id = them),
    'close', exists (select 1 from public.close_friends x where x.owner = uid and x.friend = them),
    'pinned', coalesce((select to_jsonb(s.pinned) from public.user_settings s where s.user_id = them), '[]'::jsonb),
    'muted', exists (select 1 from public.mutes m where m.muter = uid and m.muted = them),
    'nudged', exists (select 1 from public.nudges n where n.from_user = uid and n.to_user = them and n.day = verd_private.today()));
end $$;

-- ---------- Your posts, for the grid on Me ----------
-- Your last 60 posts, any age, newest first, with how they did. Only ever your own.
create or replace function public.my_posts()
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'body', p.body, 'scope', p.scope, 'kind', p.kind, 'photos', p.photos, 'status', p.status,
           't', verd_private.ms(p.created_at), 'a', p.opt_a, 'b', p.opt_b, 'c', p.opt_c, 'd', p.opt_d, 'edited', p.edited_at is not null,
           'counts', (select jsonb_build_array(count(*) filter (where v.v = 1), count(*) filter (where v.v = -1),
                                               count(*) filter (where v.v = 2), count(*) filter (where v.v = 3))
                        from public.post_votes v where v.post_id = p.id),
           'likes', (select count(*)::int from public.post_likes l where l.post_id = p.id),
           'comments', (select count(*)::int from public.comments c where c.post_id = p.id and c.status = 'approved'))
         order by p.created_at desc), '[]'::jsonb)
    from (select * from public.posts x where x.user_id = auth.uid() order by x.created_at desc limit 60) p
$$;
revoke all on function public.my_posts() from public, anon;
grant execute on function public.my_posts() to authenticated;

-- ---------- The Friends Recap, monthly ----------
-- As before, plus month: each friend's agreement with you over the last 30 days (5 shared days or more), most first.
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
                   (count(*) filter (where fv.day >= t - 7))::int as week, (count(*) filter (where fv.day >= t - 7 and fv.choice = mv.choice))::int as week_agree,
                   (count(*) filter (where fv.day >= t - 30))::int as month, (count(*) filter (where fv.day >= t - 30 and fv.choice = mv.choice))::int as month_agree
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
            'month', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'username', username, 'avatar', avatar, 'agree', month_agree, 'of', month)
                                                 order by month_agree::float / month desc, month desc)
                                 from f where month >= 5), '[]'::jsonb),
            'month_answers', (select count(*)::int from public.votes v where v.user_id = uid and v.day >= t - 30 and v.day < t),
            'asks', (select count(*)::int from public.friend_posts x where x.author = uid and x.created_at > now() - interval '7 days'),
            'answers', (select count(*)::int from public.friend_responses r where r.user_id = uid and r.created_at > now() - interval '7 days'),
            'helpful', (select count(*)::int from public.friend_helpful_marks h join public.friend_responses r on r.id = h.response_id
                         where r.user_id = uid and h.created_at > now() - interval '7 days')));
end $$;
