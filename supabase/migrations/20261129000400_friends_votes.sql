-- What your friends answered. Only mutual friends (each added the other, no block), and only for today once you
-- have answered it yourself, or for a day that is over. A friend who set "only me" shows as answered, never what.

create or replace function public.friends_votes(d date default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  t    date := verd_private.today();
  k    date := coalesce(d, t);
  mine smallint;
  open boolean;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if k > t then
    raise exception 'that question is not out yet' using errcode = '22023';
  end if;
  select v.choice into mine from public.votes v where v.day = k and v.user_id = uid;
  open := k < t or mine is not null;
  -- day; mine: your answer; open: whether answers show yet. friends: every friend, with whether they answered,
  -- their answer (c) when open and they share it, and private when they set "only me". Answered ones first.
  return jsonb_build_object(
    'day', k,
    'mine', mine,
    'open', open,
    'friends', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', p.code, 'username', p.username, 'avatar', p.avatar, 'name', p.name,
               'answered', v.user_id is not null,
               'private', p.vote_visibility = 'me',
               'c', case when open and p.vote_visibility = 'friends' then v.choice end)
             order by v.user_id is null, p.name nulls last, p.code)
        from verd_private.friends_of(uid) f
        join public.profiles p on p.id = f
        left join public.votes v on v.day = k and v.user_id = p.id), '[]'::jsonb));
end $$;

revoke all on function public.friends_votes(date) from public, anon;
grant execute on function public.friends_votes(date) to authenticated;
