-- Alerts, Batch 6 of Heaton's plan (2026-12-07): "Sam and 4 others flamed your post", not five lines.
--   * A flame on your post now tells you (comments, replies and comment flames do since Batch 4's create_comment
--     and like_comment). Each person's flame on a post tells you once, however often they tap it.
--   * my_notifications groups flames, comments, replies and comment flames on the same post into one line,
--     naming the latest friend (or "Someone": an alert never says who a stranger is).
-- Safe to run twice, like every migration.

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
    if found and p.user_id <> uid then
      perform verd_private.notify(p.user_id, 'friends', 'flame', uid, verd_private.who_for(uid, p.user_id) || ' flamed your post',
                                  '/me?post=' || pid, 'flame:' || pid || ':' || uid);
    end if;
  else
    delete from public.post_likes l where l.post_id = pid and l.user_id = uid;
  end if;
  return jsonb_build_object('likes', (select count(*)::int from public.post_likes l where l.post_id = pid),
                            'liked', exists (select 1 from public.post_likes l where l.post_id = pid and l.user_id = uid));
end $$;
revoke all on function public.like_post(bigint, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.like_post(bigint, boolean, text, text, text) to authenticated;

-- The alerts list, as before, with activity on the same post grouped: one line, the newest first, n how many.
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
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', g.id, 'cat', g.cat, 'kind', g.kind, 'n', g.n, 'link', g.link,
                                          't', verd_private.ms(g.t), 'read', g.read,
                                          'text', case when g.n > 1
                                                       then verd_private.who_for(g.latest, uid) || ' and ' || (g.n - 1)
                                                            || case when g.n = 2 then ' other' else ' others' end
                                                            || case g.kind when 'flame' then ' flamed your post'
                                                                           when 'comment' then ' commented on your post'
                                                                           when 'reply' then ' replied to your comment'
                                                                           else ' flamed your comment' end
                                                       else g.text end)
                       order by g.t desc)
        from (select min(o.id) as id, o.cat, o.kind, min(o.link) as link, max(o.created_at) as t, bool_and(o.read_at is not null) as read,
                     count(*)::int as n,
                     (array_agg(o.text order by o.created_at desc))[1] as text,
                     (array_agg(o.from_user order by o.created_at desc))[1] as latest
                from (select * from public.notifications_outbox o where o.user_id = uid and o.status <> 'dropped'
                       order by o.created_at desc limit 120) o
               group by o.cat, o.kind,
                        case when o.kind in ('flame', 'comment', 'reply', 'comment_flame') then split_part(o.key, ':', 2) else o.id::text end,
                        case when o.kind in ('flame', 'comment', 'reply', 'comment_flame') then o.read_at is null end
               order by max(o.created_at) desc
               limit 40) g), '[]'::jsonb));
end $$;
