-- ---------- Done ----------
-- Tells the API about these functions straight away, then says which version just ran: the SQL Editor shows this
-- line as the result. "Success. No rows returned" instead means an older copy of this file ran.
notify pgrst, 'reload schema';
select 'Verd is set up, with posting and v2 (setup.sql of 2026-12-01, with questions in the database to February 28, usernames, blocks, answers from friends, live counts, account deletion, tomorrow''s topic, photo posts for friends and link pictures for World posts). New posts '
       || case when verd_private.review_first() then 'wait for review.' else 'go live at once.' end
       || case when verd_private.photos_on() then ' Photo posts are on.' else ' Photo posts are off.' end as result;
