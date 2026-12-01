-- Photo posts for everyone who can post (Heaton, 2026-11-30: "There should be no such thing as a parent switch on
-- for that. Just add the photo option"). They used to wait for the account owner to switch them on; now they're
-- simply on. Everything else about them stays as it was: friends only, seen only by mutual friends who are signed in
-- with Google and 13 or older, every bit of metadata cut out here, 2 photos a post, 3 photo posts a day, one report
-- hides a photo post for everyone until the moderator looks, and photos are deleted 30 days after they're posted.
--
-- What stays is an emergency stop, for a moderator or the account owner, in the SQL Editor:
--   update public.app_config set value = 1 where key = 'photos_paused';   (0 turns them back on)
-- Like the old switch, it stops new photo posts and hides every photo post at once (their writers still see theirs).

insert into public.app_config (key, value) values ('photos_paused', 0) on conflict (key) do nothing;
delete from public.app_config where key = 'photos';   -- the old switch (the setup above writes it again; this takes it out)

create or replace function verd_private.photos_on() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(verd_private.cfg('photos_paused'), 0) = 0
$$;
revoke all on function verd_private.photos_on() from public, anon, authenticated;
