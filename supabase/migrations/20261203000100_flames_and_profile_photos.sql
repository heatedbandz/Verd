-- Flames (likes) on people's posts, and profile photos (Heaton, 2026-12-03: "add a like button with a like count ...
-- make it a flame", "add profile photos"). Safe to run twice.

-- ---------- Flames ----------
-- One flame per person per post. Anyone who can see a post can flame it (their own too), and take it back.
create table if not exists public.post_likes (
  post_id    bigint      not null references public.posts (id) on delete cascade,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);
create index if not exists post_likes_user on public.post_likes (user_id);
alter table public.post_likes enable row level security;
revoke all on public.post_likes from public, anon, authenticated;

create or replace function public.like_post(pid bigint, liked boolean, cc text default null, st text default null, ci text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  p   public.posts;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if liked is null then
    raise exception 'bad like' using errcode = '22023';
  end if;
  select * into p from public.posts x where x.id = pid;
  if not found or not (p.user_id = uid or verd_private.sees(p, uid, verd_private.country(cc), verd_private.place(st), verd_private.place(ci))) then
    raise exception 'no such post' using errcode = '22023';
  end if;
  if liked then
    insert into public.post_likes (post_id, user_id) values (pid, uid) on conflict (post_id, user_id) do nothing;
  else
    delete from public.post_likes l where l.post_id = pid and l.user_id = uid;
  end if;
  return jsonb_build_object('likes', (select count(*)::int from public.post_likes l where l.post_id = pid),
                            'liked', exists (select 1 from public.post_likes l where l.post_id = pid and l.user_id = uid));
end $$;
revoke all on function public.like_post(bigint, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.like_post(bigint, boolean, text, text, text) to authenticated;

-- The feed, as before, plus each post's flames (likes) and whether you gave one (liked).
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
           (select x.v from public.post_votes x where x.post_id = s.id and x.user_id = uid) as mine,
           (select count(*)::int from public.post_likes l where l.post_id = s.id) as likes,
           exists (select 1 from public.post_likes l where l.post_id = s.id and l.user_id = uid) as liked
      from shown s left join public.post_votes pv on pv.post_id = s.id
     group by s.id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'body', s.body, 'color', s.color, 'scope', s.scope, 'country', s.country, 'a', s.opt_a, 'b', s.opt_b,
           'photos', s.photos,
           'likes', t.likes,
           'liked', t.liked,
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
revoke all on function public.get_posts(text, text, text) from public;
grant execute on function public.get_posts(text, text, text) to anon, authenticated;

-- ---------- Profile photos ----------
-- One small square photo per person (the app sends about 320 px). Kept as plain JPEG with every bit of metadata cut
-- out (verd_private.clean_jpeg), like post photos. Only you and your mutual friends ever get it. Signed in with Google,
-- 13 or older, not blocked.
create table if not exists public.profile_photos (
  user_id    uuid        primary key references auth.users (id) on delete cascade,
  jpeg       bytea       not null,
  updated_at timestamptz not null default now()
);
alter table public.profile_photos enable row level security;
revoke all on public.profile_photos from public, anon, authenticated;

-- pic: base64 JPEG, or null to take your photo down.
create or replace function public.set_profile_photo(pic text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  shot bytea;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if pic is null then
    delete from public.profile_photos x where x.user_id = uid;
    return jsonb_build_object('photo', false);
  end if;
  if not verd_private.real(uid) then
    raise exception 'sign in with google first' using errcode = '42501';
  end if;
  if (select p.born from public.profiles p where p.id = uid) is null then
    raise exception 'age needed' using errcode = '42501';
  end if;
  if not verd_private.age_ok(uid) then
    raise exception 'photos are for 13 and older' using errcode = '42501';
  end if;
  if verd_private.banned(uid) then
    raise exception 'blocked' using errcode = '42501';
  end if;
  shot := verd_private.clean_jpeg(pic);
  if shot is null or octet_length(shot) > 80000 then
    raise exception 'bad photo' using errcode = '22023';
  end if;
  insert into public.profile_photos (user_id, jpeg) values (uid, shot)
  on conflict (user_id) do update set jpeg = excluded.jpeg, updated_at = now();
  return jsonb_build_object('photo', true);
end $$;
revoke all on function public.set_profile_photo(text) from public, anon, authenticated;
grant execute on function public.set_profile_photo(text) to authenticated;

-- Photos for people by code: { code: base64 JPEG }, only yours and your mutual friends', at most 200 asked at once.
create or replace function public.profile_photos(codes text[])
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    return '{}'::jsonb;
  end if;
  return coalesce((
    select jsonb_object_agg(p.code, replace(encode(ph.jpeg, 'base64'), E'\n', ''))
      from public.profiles p
      join public.profile_photos ph on ph.user_id = p.id
     where p.code = any (codes[1:200])
       and (p.id = uid or (verd_private.mutual(p.id, uid) and not verd_private.banned(p.id)))), '{}'::jsonb);
end $$;
revoke all on function public.profile_photos(text[]) from public, anon, authenticated;
grant execute on function public.profile_photos(text[]) to authenticated;
