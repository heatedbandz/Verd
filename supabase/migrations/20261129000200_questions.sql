-- Questions live in the database: editors can queue days ahead, everyone gets the same question for a day, and
-- the archive shows past questions with their final results. A day nobody queued reruns an older question and
-- says which, so Verd never goes without one.

-- 2 to 4 answers, each 1 to 30 characters with no spaces around it, no two the same.
create or replace function verd_private.answers_ok(a text[]) returns boolean
language sql immutable as $$
  select a is not null and array_ndims(a) = 1 and array_length(a, 1) between 2 and 4
     and not exists (select 1 from unnest(a) x where x is null or x <> btrim(x) or char_length(x) not between 1 and 30)
     and (select count(distinct lower(x)) from unnest(a) x) = array_length(a, 1)
$$;

create table if not exists public.questions (
  active_date date   primary key,                 -- one question per day
  text        text   not null check (char_length(text) between 5 and 140),
  answers     text[] not null check (verd_private.answers_ok(answers)),
  topic       text   not null default 'takes' check (topic ~ '^[a-z]{2,12}$'),
  created_by  uuid   references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);

-- Who may queue questions (besides moderators). The account owner adds someone in the SQL Editor:
--   insert into public.editors (user_id) select id from auth.users where email = 'their@email.com';
create table if not exists public.editors (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

alter table public.questions enable row level security;
alter table public.editors   enable row level security;
revoke all on public.questions, public.editors from public, anon, authenticated;

-- The questions Verd has asked since launch, on the days they ran, then the ones queued after them.
-- An editor's change to a day still to come is kept when this file runs again.
insert into public.questions (active_date, text, answers, topic) values
  ('2026-11-17', 'Would you rather be able to fly or be invisible?', array['Fly', 'Be invisible'], 'rather'),
  ('2026-11-18', 'Cats or dogs?', array['Cats', 'Dogs'], 'takes'),
  ('2026-11-19', 'Is a hot dog a sandwich?', array['Yes', 'No'], 'food'),
  ('2026-11-20', 'Would you go to Mars if you could never come back?', array['Yes, I''d go', 'No way'], 'future'),
  ('2026-11-21', 'Which is better: morning or night?', array['Morning', 'Night'], 'life'),
  ('2026-11-22', 'Would you rather know the future or change the past?', array['Know the future', 'Change the past'], 'rather'),
  ('2026-11-23', 'Do you put pineapple on pizza?', array['Yes', 'Never'], 'food'),
  ('2026-11-24', 'Should school start later in the day?', array['Yes', 'No'], 'school'),
  ('2026-11-25', 'Would you rather live by the beach or in the mountains?', array['Beach', 'Mountains'], 'rather'),
  ('2026-11-26', 'Will humans live on another planet within 50 years?', array['Yes', 'No'], 'future'),
  ('2026-11-27', 'Would you take $1 million now or $5,000 a month for life?', array['$1 million now', '$5,000 a month'], 'money'),
  ('2026-11-28', 'Sweet or salty snacks?', array['Sweet', 'Salty'], 'food'),
  ('2026-11-29', 'Would you rather speak every language or play every instrument?', array['Every language', 'Every instrument'], 'rather'),
  ('2026-11-30', 'Is it okay to text while someone is talking to you?', array['Sometimes', 'Never'], 'tech'),
  ('2026-12-01', 'Summer or winter?', array['Summer', 'Winter'], 'takes'),
  ('2026-12-02', 'Would you trust a self-driving car with your life?', array['Yes', 'Not yet'], 'tech'),
  ('2026-12-03', 'Do you believe in aliens?', array['Yes', 'No', 'Not sure'], 'future'),
  ('2026-12-04', 'Would you give up your phone for a month for $10,000?', array['Easily', 'No chance'], 'money'),
  ('2026-12-05', 'Books or movies?', array['Books', 'Movies'], 'takes'),
  ('2026-12-06', 'Should everyone learn to code at school?', array['Yes', 'No'], 'school'),
  ('2026-12-07', 'Would you rather be famous or rich?', array['Famous', 'Rich'], 'rather'),
  ('2026-12-08', 'Do you shower in the morning or at night?', array['Morning', 'Night'], 'life'),
  ('2026-12-09', 'Would you rather explore space or the deep ocean?', array['Space', 'Deep ocean'], 'rather'),
  ('2026-12-10', 'Is cereal a soup?', array['Yes', 'No'], 'food'),
  ('2026-12-11', 'Would you rather never use social media again or never watch TV again?', array['No social media', 'No TV'], 'rather'),
  ('2026-12-12', 'Do you think AI will make life better overall?', array['Better', 'Worse', 'Not sure'], 'tech'),
  ('2026-12-13', 'Would you rather have no homework or no exams?', array['No homework', 'No exams'], 'school'),
  ('2026-12-14', 'Tea or coffee?', array['Tea', 'Coffee', 'Neither'], 'food'),
  ('2026-12-15', 'Would you live 200 years if you could?', array['Yes', 'No'], 'future'),
  ('2026-12-16', 'Would you rather be the funniest or the smartest person in the room?', array['Funniest', 'Smartest'], 'rather'),
  ('2026-12-17', 'Should the minimum age for social media be 16?', array['Yes', 'No'], 'tech'),
  ('2026-12-18', 'Do you make your bed every morning?', array['Yes', 'No'], 'life'),
  ('2026-12-19', 'Would you rather time travel to the past or the future?', array['Past', 'Future'], 'rather'),
  ('2026-12-20', 'Is it better to rent or to own a home?', array['Rent', 'Own'], 'money'),
  ('2026-12-21', 'Would you eat bugs to save the planet?', array['Yes', 'No'], 'food'),
  ('2026-12-22', 'Do you sleep with socks on?', array['Yes', 'No'], 'life'),
  ('2026-12-23', 'Would you rather work from home or in an office?', array['Home', 'Office'], 'rather'),
  ('2026-12-24', 'Should we bring back extinct animals like the mammoth?', array['Yes', 'No'], 'future'),
  ('2026-12-25', 'Would you rather have a rewind button or a pause button for your life?', array['Rewind', 'Pause'], 'rather'),
  ('2026-12-26', 'Are you happier today than a year ago?', array['Happier', 'Same', 'Less happy'], 'life'),
  -- The 14 starter questions the owner approved on 2026-11-28, from the day after the built-in 40 end.
  ('2026-12-27', 'Is water wet?', array['Yes', 'No'], 'takes'),
  ('2026-12-28', 'Pancakes or waffles?', array['Pancakes', 'Waffles'], 'food'),
  ('2026-12-29', 'Would you rather talk to animals or read minds?', array['Talk to animals', 'Read minds'], 'rather'),
  ('2026-12-30', 'Is it rude to leave someone on read?', array['Rude', 'It''s fine'], 'tech'),
  ('2026-12-31', 'Would you rather be 5 years older or 5 years younger?', array['Older', 'Younger'], 'rather'),
  ('2027-01-01', 'Would you want to know your future job right now?', array['Tell me', 'Surprise me'], 'future'),
  ('2027-01-02', 'Does ketchup go in the fridge or the cupboard?', array['Fridge', 'Cupboard'], 'food'),
  ('2027-01-03', 'Is it okay to recline your seat on a plane?', array['Go for it', 'Never'], 'takes'),
  ('2027-01-04', 'Should phones be banned in class?', array['Ban them', 'Keep them'], 'school'),
  ('2027-01-05', 'Can money buy happiness?', array['Yes', 'No', 'A little'], 'money'),
  ('2027-01-06', 'Big city or small town?', array['Big city', 'Small town'], 'life'),
  ('2027-01-07', 'Would you get a brain chip that lets you learn anything instantly?', array['Sign me up', 'No way'], 'future'),
  ('2027-01-08', 'Is it worth paying more for a brand name?', array['Worth it', 'Never'], 'money'),
  ('2027-01-09', 'Would you take a 4-day school week with longer days?', array['Take it', 'Keep 5 days'], 'school')
on conflict (active_date) do nothing;

-- The question for a day: its own row, or for a day nobody queued, a rerun of an older one (rerun_of says which,
-- and the same day always reruns the same one). Nothing before the first question.
create or replace function verd_private.question_for(d date)
returns table (day date, text text, answers text[], topic text, rerun_of date)
language plpgsql stable security definer set search_path = public as $$
declare
  k     int;
  first date;
begin
  return query select q.active_date, q.text, q.answers, q.topic, null::date from public.questions q where q.active_date = d;
  if found then return; end if;
  select count(*), min(q.active_date) into k, first from public.questions q where q.active_date < d;
  if k = 0 then return; end if;
  return query
    select d, q.text, q.answers, q.topic, q.active_date
      from public.questions q where q.active_date < d
     order by q.active_date offset ((d - first) % k) limit 1;
end $$;

-- Editors: someone on the editors list or a moderator, signed in with a real account.
create or replace function verd_private.is_editor(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select uid is not null and verd_private.real(uid)
     and (exists (select 1 from public.editors e where e.user_id = uid) or verd_private.is_mod(uid))
$$;

revoke all on all functions in schema verd_private from public, anon, authenticated;

-- Today's question (no day given) or an earlier one. Anyone can read it; days still to come stay hidden.
-- today: the question day right now. next_at: when the next question opens, in ms, for the countdown.
create or replace function public.get_question(d date default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t date := verd_private.today();
  k date := coalesce(d, t);
  q record;
  base jsonb;
begin
  if k > t then
    raise exception 'that question is not out yet' using errcode = '22023';
  end if;
  base := jsonb_build_object('day', k, 'today', t, 'next_at', verd_private.ms(verd_private.next_day_at(now())));
  select * into q from verd_private.question_for(k);
  if not found then
    return base || jsonb_build_object('text', null);
  end if;
  return base || jsonb_build_object('text', q.text, 'answers', to_jsonb(q.answers), 'topic', q.topic, 'rerun_of', q.rerun_of);
end $$;

-- Past questions, newest first, starting the day before `before` (default today), with their final world results
-- under the same minimum as get_results. At most 30 a call.
create or replace function public.get_archive(before date default null, lim int default 14)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  t     date := verd_private.today();
  d     date := least(coalesce(before, t), t) - 1;
  want  int  := greatest(1, least(coalesce(lim, 14), 30));
  first date := (select min(q.active_date) from public.questions q);
  out   jsonb := '[]'::jsonb;
  q     record;
begin
  while first is not null and d >= first and jsonb_array_length(out) < want loop
    select * into q from verd_private.question_for(d);
    if found then
      out := out || jsonb_build_array(jsonb_build_object(
        'day', d, 'text', q.text, 'answers', to_jsonb(q.answers), 'topic', q.topic, 'rerun_of', q.rerun_of,
        'world', verd_private.level(d, array_length(q.answers, 1)::smallint, 'world', null, null, null, true)));
    end if;
    d := d - 1;
  end loop;
  return out;
end $$;

-- Your own answers, newest first (at most 400): the day, the answer, and whether it came in while its question was
-- open, which is what counts for a streak. The app works the streak out from these with the same rules as here.
create or replace function public.my_votes()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('d', v.day, 'c', v.choice, 'on_time', verd_private.day_of(v.created_at) <= v.day + 1)
                     order by v.day desc)
      from (select x.day, x.choice, x.created_at from public.votes x where x.user_id = uid order by x.day desc limit 400) v), '[]'::jsonb);
end $$;

-- Vote. Keeps your first answer; a second call changes nothing. Returns the results.
-- Today's question, plus yesterday's for votes made offline just before the new one opened. The answer has to be one
-- the day's question has.
create or replace function public.cast_vote(d date, c smallint, n smallint, cc text default 'XX', st text default null, ci text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  k_st text := verd_private.place(st);
  k    int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if d is null or d < verd_private.today() - 1 or d > verd_private.today() then
    raise exception 'that question is closed' using errcode = '22023';
  end if;
  if n is null or n < 2 or n > 4 or c is null or c < 0 or c >= n then
    raise exception 'bad answer' using errcode = '22023';
  end if;
  select array_length(q.answers, 1) into k from verd_private.question_for(d) q;
  if k is not null and c >= k then
    raise exception 'bad answer' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  insert into public.votes (day, user_id, choice, country, state, city)
  values (d, uid, c, verd_private.country(cc), k_st,
          case when k_st is null then null else verd_private.place(ci) end)
  on conflict (day, user_id) do nothing;
  return public.get_results(d, n, cc, st, ci);
end $$;

-- The queue, for editors: every question from tomorrow on, how many days in a row are ready from tomorrow, and the
-- first day without one.
create or replace function public.question_queue()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  t     date := verd_private.today();
  ready int  := 0;
begin
  if not verd_private.is_editor(uid) then
    raise exception 'editors only' using errcode = '42501';
  end if;
  while ready < 400 and exists (select 1 from public.questions q where q.active_date = t + ready + 1) loop
    ready := ready + 1;
  end loop;
  return jsonb_build_object(
    'today', t, 'days_ready', ready, 'first_gap', t + ready + 1,
    'queue', coalesce((select jsonb_agg(jsonb_build_object('day', q.active_date, 'text', q.text, 'answers', to_jsonb(q.answers), 'topic', q.topic)
                                        order by q.active_date)
                         from public.questions q where q.active_date > t), '[]'::jsonb));
end $$;

-- Put a question on a day still to come, or replace the one there. Days that are open or past never change,
-- because people's answers point at them. Same word filter as everything else.
create or replace function public.queue_question(d date, q text, answers text[], topic text default 'takes')
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  clean text := btrim(regexp_replace(coalesce(q, ''), '\s+', ' ', 'g'));
  tp    text := lower(btrim(coalesce(topic, 'takes')));
  a     text[];
begin
  if not verd_private.is_editor(uid) then
    raise exception 'editors only' using errcode = '42501';
  end if;
  if d is null or d <= verd_private.today() then
    raise exception 'only days still to come' using errcode = '22023';
  end if;
  if d > verd_private.today() + 366 then
    raise exception 'at most a year ahead' using errcode = '22023';
  end if;
  select array_agg(btrim(regexp_replace(x, '\s+', ' ', 'g')) order by i) into a
    from unnest(answers) with ordinality as u(x, i);
  if char_length(clean) not between 5 and 140 or not verd_private.answers_ok(a) or tp !~ '^[a-z]{2,12}$' then
    raise exception 'bad question' using errcode = '22023';
  end if;
  if verd_private.blocked(clean || ' ' || array_to_string(a, ' ')) then
    raise exception 'blocked words' using errcode = '22023';
  end if;
  insert into public.questions (active_date, text, answers, topic, created_by)
  values (d, clean, a, tp, uid)
  on conflict (active_date) do update
     set text = excluded.text, answers = excluded.answers, topic = excluded.topic, created_by = excluded.created_by, created_at = now();
  return public.question_queue();
end $$;

create or replace function public.unqueue_question(d date)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if not verd_private.is_editor(uid) then
    raise exception 'editors only' using errcode = '42501';
  end if;
  if d is null or d <= verd_private.today() then
    raise exception 'only days still to come' using errcode = '22023';
  end if;
  delete from public.questions q where q.active_date = d;
  return public.question_queue();
end $$;

revoke all on function public.get_question(date) from public;
revoke all on function public.get_archive(date, int) from public;
revoke all on function public.my_votes() from public, anon;
revoke all on function public.question_queue() from public, anon;
revoke all on function public.queue_question(date, text, text[], text) from public, anon;
revoke all on function public.unqueue_question(date) from public, anon;
grant execute on function public.get_question(date) to anon, authenticated;
grant execute on function public.get_archive(date, int) to anon, authenticated;
grant execute on function public.my_votes() to authenticated;
grant execute on function public.question_queue() to authenticated;
grant execute on function public.queue_question(date, text, text[], text) to authenticated;
grant execute on function public.unqueue_question(date) to authenticated;
