-- ---------- Done ----------
-- Tells the API about these functions straight away, then says which version just ran: the SQL Editor shows this
-- line as the result. "Success. No rows returned" instead means an older copy of this file ran.
notify pgrst, 'reload schema';
select 'Verd is set up, with posting and v2 (setup.sql of 2026-12-02, with questions in the database to April 29, usernames, blocks, answers from friends, live counts, account deletion, tomorrow''s topic, photo posts for friends, link pictures for World posts, reward events, the question queue, early reads, comments on daily questions, reports with reasons and a contact inbox). New posts '
       || case when verd_private.review_first() then 'wait for review.' else 'go live at once.' end
       || case when verd_private.photos_on() then ' Photo posts are on.' else ' Photo posts are off.' end as result;
