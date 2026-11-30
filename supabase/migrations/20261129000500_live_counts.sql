-- Live counts. Each new answer sends the day's world totals to a private Realtime channel, results:<day>, at most
-- once every 3 seconds per day. Only people who answered that day can join it (the policy on realtime.messages
-- below), so nobody sees today's numbers before answering, and nobody can send on it. The totals follow the same
-- rule as get_results: below 10 answers only how many answered, never the split. The app also refreshes the
-- totals now and then, so answers that came in just after a send still show up.
--
-- Needs Supabase Realtime (realtime.send and realtime.messages). Without it votes still work: the send is skipped.

create table if not exists verd_private.live_sent (
  day     date primary key,
  sent_at timestamptz not null
);
revoke all on verd_private.live_sent from public, anon, authenticated;

create or replace function verd_private.send_live() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  last timestamptz;
  n    smallint;
begin
  if new.day < verd_private.today() - 1 then
    return null;   -- answers copied in for old days (import_votes) change nothing live
  end if;
  begin
    select s.sent_at into last from verd_private.live_sent s where s.day = new.day;
    if last > now() - interval '3 seconds' then
      return null;
    end if;
    -- One sender at a time per day; anyone else skips rather than waits, so answering never slows down.
    if not pg_try_advisory_xact_lock(7316, hashtext(new.day::text)) then
      return null;
    end if;
    insert into verd_private.live_sent (day, sent_at) values (new.day, now())
    on conflict (day) do update set sent_at = excluded.sent_at
     where verd_private.live_sent.sent_at <= now() - interval '3 seconds';
    if not found then
      return null;
    end if;
    select coalesce(cardinality(q.answers), 4)::smallint into n from verd_private.question_for(new.day) q;
    perform realtime.send(
      jsonb_build_object('day', new.day, 'world', verd_private.level(new.day, coalesce(n, 4::smallint), 'world', null, null, null, true)),
      'totals', 'results:' || new.day::text, true);
  exception when others then
    null;   -- live counts are extra: an answer never fails because of them
  end;
  return null;
end $$;
revoke all on all functions in schema verd_private from public, anon, authenticated;

drop trigger if exists votes_send_live on public.votes;
create trigger votes_send_live after insert on public.votes for each row execute function verd_private.send_live();

-- The policy check has to run as the browser's own role, so it lives in a schema the API doesn't publish.
create schema if not exists verd_live;
revoke all on schema verd_live from public, anon;
grant usage on schema verd_live to authenticated;

-- May the signed-in person hear this channel? Only results:<day>, and only after answering that day.
create or replace function verd_live.may_hear(topic text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  d date;
begin
  if topic is null or topic !~ '^results:[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return false;
  end if;
  begin
    d := substring(topic from 9)::date;
  exception when others then
    return false;
  end;
  return exists (select 1 from public.votes v where v.user_id = auth.uid() and v.day = d);
end $$;
revoke all on function verd_live.may_hear(text) from public, anon;
grant execute on function verd_live.may_hear(text) to authenticated;

do $$
begin
  if to_regclass('realtime.messages') is not null then
    drop policy if exists "verd: voters hear their day" on realtime.messages;
    create policy "verd: voters hear their day" on realtime.messages for select to authenticated
      using (realtime.messages.extension = 'broadcast' and verd_live.may_hear((select realtime.topic())));
  end if;
end $$;
