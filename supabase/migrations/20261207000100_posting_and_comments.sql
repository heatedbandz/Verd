-- Posting and comments, Batch 4 of Heaton's plan (2026-12-07): Verd is social media, not a game.
--   * Polls: a post can have 2 to 4 answers of its own (opt_c and opt_d join opt_a and opt_b).
--   * Advice posts: "Ask my friends for advice", friends only, answered with comments instead of buttons.
--   * Edit a post for 5 minutes after posting (edited_at shows it was).
--   * Replies to comments (one level deep) and flames on comments.
--   * Public posts wait by account age, not by answer streak: 30 minutes in your first week, 10 after.
-- Safe to run twice, like every migration.

-- ---------- Posts: up to four answers, a kind, an edit time ----------
alter table public.posts add column if not exists opt_c text check (opt_c is null or char_length(opt_c) between 1 and 30);
alter table public.posts add column if not exists opt_d text check (opt_d is null or char_length(opt_d) between 1 and 30);
alter table public.posts add column if not exists kind text not null default 'post' check (kind in ('post', 'advice'));
alter table public.posts add column if not exists edited_at timestamptz;

-- A vote on a post: 1 the first answer, -1 the second (as before), 2 the third, 3 the fourth.
alter table public.post_votes drop constraint if exists post_votes_v_check;
alter table public.post_votes add constraint post_votes_v_check check (v in (-1, 1, 2, 3));

-- ---------- Comments: replies and flames ----------
alter table public.comments add column if not exists parent_id bigint references public.comments (id) on delete cascade;
create index if not exists comments_by_parent on public.comments (parent_id) where parent_id is not null;

create table if not exists public.comment_likes (
  comment_id bigint      not null references public.comments (id) on delete cascade,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, user_id)
);
create index if not exists comment_likes_user on public.comment_likes (user_id);
alter table public.comment_likes enable row level security;
revoke all on public.comment_likes from public, anon, authenticated;

-- ---------- Public posts wait by account age ----------
-- public_wait_min now means the wait after the first week (my_profile already sends it as min).
update public.app_config set value = 10 where key = 'public_wait_min' and value = 5;
create or replace function verd_private.public_wait(uid uuid) returns int
language sql stable security definer set search_path = public as $$
  select case when coalesce((select p.created_at from public.profiles p where p.id = uid), now()) > now() - interval '7 days'
              then coalesce(verd_private.cfg('public_wait_start'), 30)
              else coalesce(verd_private.cfg('public_wait_min'), 10) end
$$;
revoke all on function verd_private.public_wait(uuid) from public, anon, authenticated;

-- ---------- How an alert names someone ----------
-- A mutual friend by their name (or @name); anyone else is "Someone", so an alert never says who a stranger is.
create or replace function verd_private.who_for(actor uuid, viewer uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when actor is not null and verd_private.mutual(actor, viewer)
              then coalesce((select coalesce(nullif(btrim(p.name), ''), '@' || p.username) from public.profiles p where p.id = actor), 'A friend')
              else 'Someone' end
$$;
revoke all on function verd_private.who_for(uuid, uuid) from public, anon, authenticated;

-- ---------- Writing a post: answers, kind ----------
-- create_post does the checks and the limits as before; this adds the third and fourth answers and the kind.
-- opts: none (Yes and No), or 2 to 4 different answers of 1 to 30 characters. kind 'advice' goes to friends only
-- and has no answers.
create or replace function public.create_post_v2(body text, scope text, cc text default 'XX', st text default null, ci text default null,
                                                 opts text[] default null, kind text default 'post', pics text[] default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  k     text := coalesce(kind, 'post');
  o     text[] := array(select nullif(btrim(regexp_replace(coalesce(x, ''), '\s+', ' ', 'g')), '') from unnest(coalesce(opts, '{}'::text[])) x);
  r     jsonb;
  x     text;
begin
  o := array(select y from unnest(o) y where y is not null);
  if k not in ('post', 'advice') then
    raise exception 'bad kind' using errcode = '22023';
  end if;
  if k = 'advice' and (scope is distinct from 'friends' or cardinality(o) > 0) then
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
  r := public.create_post(body, 0::smallint, scope, cc, st, ci, o[1], o[2], pics);
  if cardinality(o) > 2 or k <> 'post' then
    update public.posts p set opt_c = o[3], opt_d = o[4], kind = k where p.id = (r ->> 'id')::bigint;
  end if;
  return r;
end $$;
revoke all on function public.create_post_v2(text, text, text, text, text, text[], text, text[]) from public, anon;
grant execute on function public.create_post_v2(text, text, text, text, text, text[], text, text[]) to authenticated;

-- ---------- Answering a post with 2 to 4 answers ----------
-- choice: 0 to 3, by the post's own order. judge_post (Yes or No) still works for two-answer posts.
create or replace function public.vote_post(pid bigint, choice int, cc text default null, st text default null, ci text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  p   public.posts;
  val smallint;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select * into p from public.posts x where x.id = pid;
  if not found or not verd_private.sees(p, uid, verd_private.country(cc), verd_private.place(st), verd_private.place(ci)) then
    raise exception 'no such post' using errcode = '22023';
  end if;
  if p.user_id = uid then
    raise exception 'not on your own post' using errcode = '22023';
  end if;
  if p.kind = 'advice' or choice is null or choice < 0 or choice > 3
     or (choice = 2 and p.opt_c is null) or (choice = 3 and p.opt_d is null) then
    raise exception 'bad answer' using errcode = '22023';
  end if;
  val := case choice when 0 then 1 when 1 then -1 else choice end;
  insert into public.post_votes (post_id, user_id, v) values (pid, uid, val) on conflict (post_id, user_id) do nothing;
  return jsonb_build_object('counts', verd_private.post_counts(pid),
    'my_vote', (select x.v from public.post_votes x where x.post_id = pid and x.user_id = uid));
end $$;
revoke all on function public.vote_post(bigint, int, text, text, text) from public, anon;
grant execute on function public.vote_post(bigint, int, text, text, text) to authenticated;

-- How many picked each of a post's answers, in its own order: [first, second, third, fourth].
create or replace function verd_private.post_counts(pid bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_array(count(*) filter (where x.v = 1), count(*) filter (where x.v = -1),
                           count(*) filter (where x.v = 2), count(*) filter (where x.v = 3))
    from public.post_votes x where x.post_id = pid
$$;
revoke all on function verd_private.post_counts(bigint) from public, anon, authenticated;

-- ---------- Editing your post for 5 minutes ----------
create or replace function public.edit_post(pid bigint, body text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  clean text := btrim(regexp_replace(coalesce(body, ''), '\s+', ' ', 'g'));
  p     public.posts;
  now_is text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select * into p from public.posts x where x.id = pid and x.user_id = uid;
  if not found or p.status in ('rejected', 'removed') then
    raise exception 'no such post' using errcode = '22023';
  end if;
  if p.created_at < now() - interval '5 minutes' then
    raise exception 'posts can be edited for 5 minutes' using errcode = '22023';
  end if;
  if char_length(clean) < 4 or char_length(clean) > 200 then
    raise exception 'posts are 4 to 200 characters' using errcode = '22023';
  end if;
  if verd_private.blocked(clean) then
    raise exception 'blocked words' using errcode = '22023';
  end if;
  update public.posts x set body = clean, edited_at = case when x.body is distinct from clean then now() else x.edited_at end,
         status = case when x.body is distinct from clean and verd_private.review_first() then 'pending' else x.status end
   where x.id = pid
  returning x.status into now_is;
  return jsonb_build_object('id', pid, 'body', clean, 'status', now_is);
end $$;
revoke all on function public.edit_post(bigint, text) from public, anon;
grant execute on function public.edit_post(bigint, text) to authenticated;

-- ---------- Comments: on advice posts without answering, and replies ----------
-- Replying to a reply answers the comment it replied to, so threads stay one level deep.
drop function if exists public.create_comment(bigint, text, text, text, text);
create or replace function public.create_comment(pid bigint, body text, cc text default null, st text default null, ci text default null,
                                                 reply_to bigint default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  why    text := verd_private.cannot_write(auth.uid());
  clean  text := btrim(regexp_replace(coalesce(body, ''), '\s+', ' ', 'g'));
  p      public.posts;
  mine   smallint;
  n      int;
  prev   timestamptz;
  par    bigint;
  to_whom uuid;
  new_id bigint;
  now_is text;
begin
  if why is not null then
    raise exception '%', why using errcode = '42501';
  end if;
  select * into p from public.posts x where x.id = pid;
  if not found or p.status <> 'approved'
     or (p.user_id <> uid and not verd_private.sees(p, uid, verd_private.country(cc), verd_private.place(st), verd_private.place(ci))) then
    raise exception 'no such post' using errcode = '22023';
  end if;
  select x.v into mine from public.post_votes x where x.post_id = pid and x.user_id = uid;
  if mine is null and p.user_id <> uid and p.kind <> 'advice' then
    raise exception 'judge it first' using errcode = '22023';
  end if;
  if reply_to is not null then
    select coalesce(c.parent_id, c.id) into par from public.comments c
     where c.id = reply_to and c.post_id = pid and (c.status = 'approved' or c.user_id = uid);
    if par is null then
      raise exception 'no such comment' using errcode = '22023';
    end if;
  end if;
  if char_length(clean) < 2 or char_length(clean) > 200 then
    raise exception 'comments are 2 to 200 characters' using errcode = '22023';
  end if;
  if verd_private.blocked(clean) then
    raise exception 'blocked words' using errcode = '22023';
  end if;
  select count(*), max(x.created_at) into n, prev
    from public.comments x where x.user_id = uid and x.created_at > now() - interval '1 day';
  if n >= verd_private.cfg('comments_per_day') then
    raise exception 'that is enough comments for today' using errcode = '22023';
  end if;
  if prev > now() - make_interval(secs => verd_private.cfg('comment_gap_seconds')) then
    raise exception 'wait a moment' using errcode = '22023';
  end if;
  insert into public.comments (post_id, user_id, body, side, status, parent_id)
  values (pid, uid, clean, case mine when 1 then 0 when -1 then 1 end,
          case when verd_private.review_first() then 'pending' else 'approved' end, par)
  returning id, status into new_id, now_is;
  -- Alerts (grouped in my_notifications): the post's owner, and whoever wrote the comment replied to.
  if now_is = 'approved' then
    if p.user_id <> uid then
      perform verd_private.notify(p.user_id, 'friends', 'comment', uid, verd_private.who_for(uid, p.user_id) || ' commented on your post',
                                  '/me?post=' || pid, 'comment:' || pid || ':' || new_id);
    end if;
    if reply_to is not null then
      select c.user_id into to_whom from public.comments c where c.id = reply_to;
      if to_whom is not null and to_whom <> uid and to_whom <> p.user_id then
        perform verd_private.notify(to_whom, 'friends', 'reply', uid, verd_private.who_for(uid, to_whom) || ' replied to your comment', '/',
                                    'reply:' || pid || ':' || new_id);
      end if;
    end if;
  end if;
  return jsonb_build_object('id', new_id, 'status', now_is, 'parent', par);
end $$;
revoke all on function public.create_comment(bigint, text, text, text, text, bigint) from public, anon;
grant execute on function public.create_comment(bigint, text, text, text, text, bigint) to authenticated;

-- A flame on a comment you can see.
create or replace function public.like_comment(cid bigint, liked boolean, cc text default null, st text default null, ci text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  c   public.comments;
  p   public.posts;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if liked is null then
    raise exception 'bad like' using errcode = '22023';
  end if;
  select * into c from public.comments x where x.id = cid;
  if found then select * into p from public.posts x where x.id = c.post_id; end if;
  if c.id is null or p.id is null or (c.status <> 'approved' and c.user_id <> uid)
     or not (p.user_id = uid or verd_private.sees(p, uid, verd_private.country(cc), verd_private.place(st), verd_private.place(ci))) then
    raise exception 'no such comment' using errcode = '22023';
  end if;
  if liked then
    insert into public.comment_likes (comment_id, user_id) values (cid, uid) on conflict do nothing;
    if found and c.user_id <> uid then
      perform verd_private.notify(c.user_id, 'friends', 'comment_flame', uid, verd_private.who_for(uid, c.user_id) || ' flamed your comment', '/',
                                  'cflame:' || c.post_id || ':' || cid || ':' || uid);
    end if;
  else
    delete from public.comment_likes l where l.comment_id = cid and l.user_id = uid;
  end if;
  return jsonb_build_object('likes', (select count(*)::int from public.comment_likes l where l.comment_id = cid),
                            'liked', exists (select 1 from public.comment_likes l where l.comment_id = cid and l.user_id = uid));
end $$;
revoke all on function public.like_comment(bigint, boolean, text, text, text) from public, anon;
grant execute on function public.like_comment(bigint, boolean, text, text, text) to authenticated;

-- ---------- The feed: answers c and d, counts, kind, edited, and comment replies and flames ----------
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
           count(pv.v) filter (where pv.v = 2)::int  as c3,
           count(pv.v) filter (where pv.v = 3)::int  as c4,
           (select x.v from public.post_votes x where x.post_id = s.id and x.user_id = uid) as mine,
           (select count(*)::int from public.post_likes l where l.post_id = s.id) as likes,
           exists (select 1 from public.post_likes l where l.post_id = s.id and l.user_id = uid) as liked
      from shown s left join public.post_votes pv on pv.post_id = s.id
     group by s.id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'body', s.body, 'color', s.color, 'scope', s.scope, 'country', s.country, 'a', s.opt_a, 'b', s.opt_b,
           'c', s.opt_c, 'd', s.opt_d, 'kind', s.kind, 'edited', s.edited_at is not null,
           'photos', s.photos,
           'likes', t.likes,
           'liked', t.liked,
           't', verd_private.ms(s.created_at),
           'mine', s.user_id is not distinct from uid,
           'status', case when s.user_id = uid then s.status end,
           'reason', case when s.user_id = uid then s.reason end,
           'code', case when s.scope in ('friends', 'close') and s.user_id is distinct from uid
                        then (select pr.code from public.profiles pr where pr.id = s.user_id) end,
           'my_vote', t.mine,
           'total', t.yes + t.no + t.c3 + t.c4,
           'yes', case when s.user_id = uid or t.mine is not null then t.yes end,
           'no',  case when s.user_id = uid or t.mine is not null then t.no end,
           'counts', case when s.user_id = uid or t.mine is not null then jsonb_build_array(t.yes, t.no, t.c3, t.c4) end,
           'close', t.yes + t.no >= 4 and t.c3 + t.c4 = 0 and abs(t.yes * 100.0 / nullif(t.yes + t.no, 0) - 50) <= 10,
           'comments', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'id', c.id, 'body', c.body, 'side', c.side, 't', verd_private.ms(c.created_at),
                      'parent', c.parent_id,
                      'likes', (select count(*)::int from public.comment_likes l where l.comment_id = c.id),
                      'liked', exists (select 1 from public.comment_likes l where l.comment_id = c.id and l.user_id = uid),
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
