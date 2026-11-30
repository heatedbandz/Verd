-- The friends screens, from the database. Until now the app kept your friend list on the phone and sent all of it
-- with set_friends, so a second phone with an older list could undo a friend added on the first, and a new phone
-- started with nobody. Now the database is the list: the app adds with add_friend, removes with remove_friend and
-- reads everything back with my_friends, so every phone you sign in on shows the same friends. set_friends stays
-- for apps that still send their list.

-- Everything the Friends screens show, in one call:
-- friends: mutual friends (each added the other, no block). Their code, @username, picture and name, how many past
--   questions you both answered (shared) and how many alike (agree, only once shared reaches min_friend_overlap, and
--   never for someone who keeps their answers to themselves: 0% or 100% would give their picks away), whether they
--   answered today (never what: friends_votes shows that, when they share it), whether they keep their answers to
--   themselves (private), and how many friends you have in common.
-- sent: people you added who haven't added you back, newest first. Their code, @username and picture: what adding
--   them showed you already, and whether you joined from their invite link (their app adds you back by itself
--   next time it opens). Never a name, and never whether they said no.
-- requests: the people friend_requests lists, with how many friends you have in common.
-- suggestions: friends of at least 2 of your friends, most friends in common first, at most 10. Only people with an
--   @username who haven't stepped out of suggestions, and never anyone you're connected to already, said no to or
--   removed, anyone with a block either way, or anyone blocked from posting. Only their @username, picture and how
--   many friends you share: never who those friends are, and never a name.
-- blocked: how many people you blocked (my_blocks lists them).
create or replace function public.my_friends()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  t       date := verd_private.today();
  minimum int := verd_private.cfg('min_friend_overlap');
  mine    text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select pr.code into mine from public.profiles pr where pr.id = uid;
  if mine is null then
    return jsonb_build_object('friends', '[]'::jsonb, 'sent', '[]'::jsonb, 'requests', '[]'::jsonb, 'suggestions', '[]'::jsonb, 'blocked', 0);
  end if;
  return jsonb_build_object(
    'friends', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', p.code, 'username', p.username, 'avatar', p.avatar, 'name', p.name,
               'shared', m.shared, 'agree', case when m.shared >= minimum and p.vote_visibility = 'friends' then m.agree end,
               'answered', exists (select 1 from public.votes v where v.user_id = p.id and v.day = t),
               'private', p.vote_visibility = 'me',
               'mutual_friends', verd_private.mutual_count(uid, p.id))
             order by lower(coalesce(p.name, p.username, p.code)), p.code)
        from verd_private.friends_of(uid) f
        join public.profiles p on p.id = f
        cross join lateral (
          select count(*)::int as shared, (count(*) filter (where fv.choice = mv.choice))::int as agree
            from public.votes fv
            join public.votes mv on mv.user_id = uid and mv.day = fv.day
           where fv.user_id = p.id and fv.day < t) m), '[]'::jsonb),
    'sent', coalesce((
      select jsonb_agg(jsonb_build_object('code', p.code, 'username', p.username, 'avatar', p.avatar, 't', verd_private.ms(f.added_at),
                                          'invited', exists (select 1 from public.invite_joins j where j.inviter = p.id and j.joiner = uid))
             order by f.added_at desc, p.code)
        from public.friend_adds f
        join public.profiles p on p.code = f.code
       where f.user_id = uid and p.id <> uid
         and not exists (select 1 from public.friend_adds back where back.user_id = p.id and back.code = mine)
         and not verd_private.blocked_either(uid, p.id)), '[]'::jsonb),
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object('code', r.code, 't', r.t, 'invited', r.invited, 'name', r.name, 'username', r.username,
                                          'avatar', r.avatar, 'mutual_friends', verd_private.mutual_count(uid, verd_private.by_code(r.code)))
             order by r.t desc, r.code)
        from public.friend_requests() r), '[]'::jsonb),
    'suggestions', coalesce((
      select jsonb_agg(jsonb_build_object('code', z.code, 'username', z.username, 'avatar', z.avatar, 'mutual_friends', z.k)
             order by z.k desc, z.username)
        from (select p.code, p.username, p.avatar, s.k
                from (select y as who, count(*)::int as k
                        from verd_private.friends_of(uid) mf, lateral verd_private.friends_of(mf) y
                       where y <> uid
                       group by y) s
                join public.profiles p on p.id = s.who
               where s.k >= 2 and p.username is not null and p.suggestable
                 and not verd_private.banned(p.id)
                 and not verd_private.blocked_either(uid, p.id)
                 and not exists (select 1 from public.friend_adds a
                                  where (a.user_id = uid and a.code = p.code) or (a.user_id = p.id and a.code = mine))
                 and not exists (select 1 from public.friend_declines d where d.user_id = uid and d.from_user = p.id)
               order by s.k desc, p.username
               limit 10) z), '[]'::jsonb),
    'blocked', (select count(*)::int from public.blocks k where k.blocker = uid));
end $$;

-- Remove a friend, or take back a friend request you sent, by code. A friendship ends for both of you, and their
-- requests stop showing for you until you add them again yourself. Taking back a request they never answered
-- leaves their own requests to you alone, so a mistaken tap costs nothing later.
create or replace function public.remove_friend(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  them   uuid := verd_private.by_code(c);
  mine   text;
  theirs boolean;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if them is null or them = uid then
    raise exception 'no such person' using errcode = '22023';
  end if;
  mine := verd_private.ensure_profile(uid);
  theirs := exists (select 1 from public.friend_adds f where f.user_id = them and f.code = mine);
  delete from public.friend_adds f
   where (f.user_id = uid and f.code = upper(btrim(c))) or (f.user_id = them and f.code = mine);
  delete from public.invite_joins j where (j.inviter = uid and j.joiner = them) or (j.inviter = them and j.joiner = uid);
  if theirs then
    insert into public.friend_declines (user_id, from_user) values (uid, them) on conflict do nothing;
  end if;
  return 'removed';
end $$;

-- The same rule for apps that still ask by codes: no agreement with someone who keeps their answers to themselves.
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
           case when count(m.day) >= minimum and p.vote_visibility = 'friends' then (count(*) filter (where f.choice = m.choice))::int end,
           p.name, p.username, p.avatar
      from public.profiles p
      join public.friend_adds i_added    on i_added.user_id = uid and i_added.code = p.code
      join public.friend_adds they_added on they_added.user_id = p.id and they_added.code = mine
      left join public.votes f on f.user_id = p.id and f.day < verd_private.today()
      left join public.votes m on m.user_id = uid and m.day = f.day
     where p.code = any (codes[1:50])
       and p.id <> uid
       and not verd_private.blocked_either(uid, p.id)
     group by p.code, p.name, p.username, p.avatar, p.vote_visibility;
end $$;

revoke all on function public.my_friends() from public, anon;
grant execute on function public.my_friends() to authenticated;
revoke all on function public.friend_match(text[]) from public, anon;
grant execute on function public.friend_match(text[]) to authenticated;
