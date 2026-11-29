-- ---------- Done ----------
-- Tells the API about these functions straight away, then says which version just ran: the SQL Editor shows this
-- line as the result. "Success. No rows returned" instead means an older copy of this file ran.
notify pgrst, 'reload schema';
select 'Verd is set up, with posting (setup.sql of 2026-11-20, with the stronger slur filter, custom answers, friend requests, invite links, photos for friends, friend names and streak post limits). New posts '
       || case when verd_private.review_first() then 'wait for review.' else 'go live at once.' end
       || case when verd_private.photos_on() then ' Photo posts are on.' else ' Photo posts are off.' end as result;
