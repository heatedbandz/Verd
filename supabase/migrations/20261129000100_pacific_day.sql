-- A new question at midnight Pacific instead of midnight UTC (4 PM Pacific).
--
-- The switch can't happen at just any moment. From midnight UTC to midnight Pacific the UTC date is a day ahead,
-- so switching then would take everyone back to yesterday's question. The first run of this file writes down
-- the first moment both clocks agree: straight away from midnight to 4 PM Pacific, otherwise the next Pacific
-- midnight. Before that moment days follow UTC, after it Pacific. The question that is open across the switch
-- stays open up to 32 hours, and no day is skipped or repeated. Running this file again keeps the first moment.

create table if not exists verd_private.clock (
  id           boolean primary key default true check (id),   -- one row
  pacific_from timestamptz not null
);
revoke all on verd_private.clock from public, anon, authenticated;

-- The first moment at or after t when the UTC date and the Pacific date are the same day.
create or replace function verd_private.first_shared_moment(t timestamptz) returns timestamptz
language sql stable as $$
  select case when (t at time zone 'utc')::date = (t at time zone 'America/Los_Angeles')::date then t
              else ((t at time zone 'America/Los_Angeles')::date + 1)::timestamp at time zone 'America/Los_Angeles' end
$$;

insert into verd_private.clock (pacific_from) values (verd_private.first_shared_moment(now()))
on conflict (id) do nothing;

-- The question day a moment belongs to.
create or replace function verd_private.day_of(t timestamptz) returns date
language sql stable security definer set search_path = public as $$
  select case when t < coalesce((select c.pacific_from from verd_private.clock c), '-infinity'::timestamptz)
              then (t at time zone 'utc')::date
              else (t at time zone 'America/Los_Angeles')::date end
$$;

create or replace function verd_private.today() returns date
language sql stable as $$ select verd_private.day_of(now()) $$;

-- When the next question opens after moment t: the next UTC midnight while days still follow UTC, otherwise
-- the next Pacific midnight. (The switch itself never changes the day, so it is never the answer.)
create or replace function verd_private.next_day_at(t timestamptz) returns timestamptz
language plpgsql stable security definer set search_path = public as $$
declare
  d    date := verd_private.day_of(t);
  pf   timestamptz := coalesce((select c.pacific_from from verd_private.clock c), '-infinity'::timestamptz);
  utc  timestamptz := (d + 1)::timestamp at time zone 'utc';
begin
  if t < pf and utc < pf then
    return utc;
  end if;
  return (d + 1)::timestamp at time zone 'America/Los_Angeles';
end $$;

-- The answer streak, counted the same way as before, with "while the question was open" judged by the
-- question day of the moment the answer came in.
create or replace function verd_private.streak(uid uuid) returns int
language plpgsql stable security definer set search_path = public as $$
declare
  t    date := verd_private.today();
  d    date;
  last date;
  s    int := 0;   -- the streak so far
  fz   int := 1;   -- freezes held
  n    int := 0;   -- days answered
begin
  for d in select v.day from public.votes v
            where v.user_id = uid and v.day <= t and verd_private.day_of(v.created_at) <= v.day + 1
            order by v.day loop
    n := n + 1;
    if last is not null and d - last - 1 <= fz then
      fz := fz - (d - last - 1);
      s := s + 1;
    else
      s := 1;
    end if;
    if n % 5 = 0 and fz < 3 then
      fz := fz + 1;
    end if;
    last := d;
  end loop;
  return case when last is not null and t - last - 1 <= fz then s else 0 end;
end $$;

revoke all on all functions in schema verd_private from public, anon, authenticated;
