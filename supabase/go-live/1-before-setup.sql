-- Going live, 1 of 2: run once on the live database, just before setup.sql (v2).
--
-- The old site (https://heatedbandz.github.io/Verd/, the old Verd until its address forwards to the new site)
-- counts days in UTC, so its new question comes at 4 PM Pacific. v2 counts them in Pacific time, and setup.sql
-- switches the database over at the first moment both clocks agree. If that happened while the old site still
-- runs, the old site would be a day ahead every evening from 4 PM to midnight Pacific, and the database would
-- refuse its answers ("that question is closed"). So the database keeps UTC days, which v2 follows too, until the
-- old address forwards; then 2-after-switch.sql lets the switch to Pacific time happen.
create schema if not exists verd_private;
create table if not exists verd_private.clock (
  id           boolean primary key default true check (id),   -- one row
  pacific_from timestamptz not null
);
revoke all on verd_private.clock from public, anon, authenticated;
insert into verd_private.clock (pacific_from) values ('infinity') on conflict (id) do nothing;

select case when pacific_from = 'infinity' then 'Held: days stay on UTC, like the old site, until 2-after-switch.sql runs.'
            else 'Not held: this database already moves to Pacific days from ' || pacific_from || '.' end as result
  from verd_private.clock;
