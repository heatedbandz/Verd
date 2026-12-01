-- Link previews for posts (Heaton, 2026-12-01: every Verd link should show one large picture in a chat app).
-- A post's link, /p/<id>, has a picture drawn by the website (api/og.js), which asks this function, with the public
-- key and no account, for the words to draw. The page itself still never asks the database anything.
--
-- It is the one narrow exception to "a post's link says nothing about the post": only a post anyone in the world can
-- already read in the feed, that is a World post that's up (approved, not hidden by reports, its writer not blocked
-- from posting, no photos, posted in the last 14 days like everything the feed shows). Then only its question, its
-- two answers and its colour: never who wrote it, its votes, comments, photos or place. Every other post (friends',
-- a country's, a state's or a city's, one waiting for review, turned down, taken down or hidden) and an id that
-- isn't there all give the same null, so a guessed id says nothing about whether a friends-only post exists.
create or replace function public.get_post_preview(pid bigint)
returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('text', p.body, 'opt_a', p.opt_a, 'opt_b', p.opt_b, 'color', p.color)
    from public.posts p
   where p.id = pid
     and p.scope = 'world'
     and p.status = 'approved'
     and p.photos = 0
     and p.created_at > now() - interval '14 days'
     and not verd_private.hidden('post', p.id, p.kept_at)
     and not verd_private.banned(p.user_id)
$$;

-- Only the website's picture maker asks, signed out (the anon role). Nobody signed in needs it: the app has the feed.
revoke all on function public.get_post_preview(bigint) from public, authenticated;
grant execute on function public.get_post_preview(bigint) to anon;
