-- Going live, 2 of 2: run once the old address forwards to the new site (see .github/workflows/pages.yml).
--
-- Days move to Pacific time at the next moment both clocks agree: straight away between midnight and 4 PM
-- Pacific, otherwise at the coming midnight Pacific. The question open across the switch stays open up to
-- 32 hours, and no day is skipped or repeated (verd_private.day_of in setup.sql).
update verd_private.clock set pacific_from = verd_private.first_shared_moment(now()) where pacific_from = 'infinity';

select 'New questions come at midnight Pacific from '
       || to_char(pacific_from at time zone 'America/Los_Angeles', 'FMMonth FMDD, FMHH12:MI AM') || ' Pacific.' as result
  from verd_private.clock;
