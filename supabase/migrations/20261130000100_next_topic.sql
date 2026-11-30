-- Tomorrow's topic, for the line at the end of the feed ("Tomorrow's topic: Food"). Only the topic: tomorrow's
-- question itself stays hidden until its day. It comes with today's question (no day given, or today's).
create or replace function public.get_question(d date default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t    date := verd_private.today();
  k    date := coalesce(d, t);
  q    record;
  nxt  record;
  base jsonb;
begin
  if k > t then
    raise exception 'that question is not out yet' using errcode = '22023';
  end if;
  base := jsonb_build_object('day', k, 'today', t, 'next_at', verd_private.ms(verd_private.next_day_at(now())));
  if k = t then
    select * into nxt from verd_private.question_for(t + 1);
    base := base || jsonb_build_object('next_topic', nxt.topic);
  end if;
  select * into q from verd_private.question_for(k);
  if not found then
    return base || jsonb_build_object('text', null);
  end if;
  return base || jsonb_build_object('text', q.text, 'answers', to_jsonb(q.answers), 'topic', q.topic, 'rerun_of', q.rerun_of);
end $$;
