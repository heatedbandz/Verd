-- Deleting your account, for real: the sign-in itself and everything that hangs off it (answers, friends, invites,
-- posts, comments, judgments, reports, blocks, settings) goes, through the cascades on auth.users. Your friend code
-- is taken off everyone's friend lists too, so a future account that happens to get the same code inherits nothing.
-- The app asks first and signs out after. Results for past days lose these answers, as promised.

create or replace function public.delete_account(sure boolean default false)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  mine text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if sure is not true then
    raise exception 'confirm first' using errcode = '22023';
  end if;
  select p.code into mine from public.profiles p where p.id = uid;
  if mine is not null then
    delete from public.friend_adds f where f.code = mine;
  end if;
  delete from verd_private.lookups l where l.user_id = uid;
  delete from auth.users u where u.id = uid;
  return 'deleted';
end $$;

revoke all on function public.delete_account(boolean) from public, anon;
grant execute on function public.delete_account(boolean) to authenticated;
