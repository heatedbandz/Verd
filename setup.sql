-- Verd database for Supabase.
--
-- How to install (about 5 minutes, works from a phone):
--   1. Supabase dashboard > SQL Editor > New query. Paste this whole file. Press Run. The result should say
--      "Verd is set up, with posting". "Success. No rows returned" means an older copy of this file ran.
--   2. Authentication > Sign In / Providers > turn on "Allow anonymous sign-ins". Save.
--   3. Press Connect (or Settings > API Keys): copy the Project URL and the publishable key
--      (sb_publishable_..., called the anon public key on older projects) into CONFIG in app.js.
-- Running it again is safe: it keeps votes and replaces the functions.
--
-- Posting (people's own yes/no questions) stays closed until the account owner also does this:
--   4. Google Cloud console > Google Auth Platform: audience External, then Publish app. Clients > Create
--      client > Web application, with the authorized redirect URI
--      https://<your project>.supabase.co/auth/v1/callback. Copy the client ID and secret.
--   5. Authentication > Sign In / Providers > Google: turn it on, paste the ID and secret, Save.
--      Same page: turn on "Allow manual linking" (an anonymous account becomes the Google one). Save.
--   6. Authentication > URL Configuration: Site URL https://heatedbandz.github.io/Verd/ and the
--      redirect URL https://heatedbandz.github.io/Verd/** . Save.
--   7. The moderator signs in on the site (Me > Account), then runs this here with their email:
--        insert into public.moderators (user_id) select id from auth.users where email = 'their@email.com';
--   Posting opens the moment a moderator exists. To pause it straight away:
--        update public.app_config set value = 1 where key = 'posting_paused';   (0 opens it again)
--   New posts and comments wait for the moderator. To let them go live at once instead, with the moderator
--   seeing only what people report (only the account owner can switch this):
--        update public.app_config set value = 1 where key = 'auto_approve';     (0 makes them wait again)
--   Photo posts are on. They only ever go to mutual friends who are signed in and 13 or older, one report
--   hides one until the moderator looks, and nothing checks the photos themselves. To stop them in an emergency:
--        update public.app_config set value = 1 where key = 'photos_paused';    (0 turns them back on)
--
-- Why the publishable (anon) key can sit in a public web page:
--   * Every table has row level security ON with no policies, and the browser roles (anon,
--     authenticated) have no privileges on any table. A client cannot read, insert, update or
--     delete a single row directly.
--   * The app only calls the functions below. They run as the owner and check everything.
--   * One vote per person per question is the primary key (day, user_id). user_id is always
--     auth.uid(), never something the browser sends.
--   * Results are totals only. A split is returned only when enough people voted (app_config),
--     and today's totals only come back after you have voted, so nobody can peek.
--   * Location is stored as country, state and city only. Never coordinates.
--   * A friend match compares two people only when both added each other, over past days, and
--     never returns an answer. Friend lists are locked like votes: no browser role can read them.
--   * Posts and comments: only a real (Google) account, 13 or older by the birth month kept with it,
--     not blocked, can write. Everything waits for a moderator (unless the owner sets auto_approve),
--     words are filtered here, and the limits are counted here. Nobody's account id, email or name
--     ever leaves the database.
--   * Photos: friends only, seen only by mutual friends signed in and 13 or older.
--     Location, camera and every other bit of metadata is taken out here before a photo is kept, and
--     photos are deleted 30 days after they're posted.
--   * tests/db.test.mjs and tests/live-rls.mjs try to break all of this and must fail to.

-- Older test versions of this file used a different votes table (voter text). Replace it.
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'votes' and column_name = 'voter') then
    drop table public.votes cascade;
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'suggestions' and column_name = 'voter') then
    drop table public.suggestions cascade;
  end if;
end $$;
drop function if exists public.tally(text);
drop function if exists public.friend_votes(text[]);

-- ---------- Tables ----------

create table if not exists public.app_config (
  key   text primary key,
  value int  not null
);
insert into public.app_config (key, value) values
  ('min_world', 10),            -- no world percentages below 10 votes
  ('min_country', 30),          -- no country split below 30 votes
  ('min_state', 30),
  ('min_city', 30),
  ('min_friend_overlap', 3),    -- friend match needs 3 shared past answers
  ('suggestions_per_day', 3)
on conflict (key) do nothing;

create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  code        text not null unique check (code ~ '^[A-Z2-9]{6}$'),
  imported_at timestamptz,
  created_at  timestamptz not null default now()
);

create table if not exists public.votes (
  day        date     not null,
  user_id    uuid     not null references auth.users (id) on delete cascade,
  choice     smallint not null check (choice between 0 and 3),
  country    text     not null default 'XX' check (country ~ '^[A-Z]{2}$'),
  state      text     check (state is null or char_length(state) between 1 and 40),
  city       text     check (city is null or char_length(city) between 1 and 40),
  created_at timestamptz not null default now(),
  primary key (day, user_id)   -- one vote per person per question, enforced here
);
create index if not exists votes_by_country on public.votes (day, country);
create index if not exists votes_by_place   on public.votes (day, country, state, city);
create index if not exists votes_by_user    on public.votes (user_id, day);

-- Question ideas from players. This is the moderation queue: everything starts as pending.
-- Read and approve them in Table Editor > suggestions.
create table if not exists public.suggestions (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  question   text not null check (char_length(question) between 5 and 140),
  answers    text[] not null check (array_length(answers, 1) between 2 and 4),
  status     text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now()
);
create index if not exists suggestions_by_user on public.suggestions (user_id, created_at);

-- Words and patterns that are never allowed in anything a player writes.
-- Add your own rows in Table Editor > blocked_terms (they are matched case-insensitively as regex). Each is
-- checked on the text as written and with the swaps people use to dodge a filter undone (n1gg3r, f@g, ni99a).
-- Rows marked squeezed are checked with everything but letters taken out instead (n i g g a, n.i.g.g.e.r).
-- The app checks the same slurs before sending (core.js), and tests/db.test.mjs keeps the two lists equal.
create table if not exists public.blocked_terms (
  pattern text primary key
);
alter table public.blocked_terms add column if not exists squeezed boolean not null default false;
-- Rows from earlier copies of this file that the lists below replace. The link one had \b, which in Postgres
-- means a backspace, so it never matched. The slur ones missed common dodges and caught phrases like "a wet back".
delete from public.blocked_terms where pattern in (
  '\.(com|net|org|io|gg|me|ly)\b',
  '\mn+[i1!l|]+gg+(a|ah|as|az|er|ers|uh|uz|ress)?\M',
  '\mn[i1!]g{1,2}(let|lets|ra|ras)\M',
  '\mf+[a@4]+g+([o0]+t+s?|s|y|ie|ier)?\M',
  '\mk[i1!y]kes?\M',
  '\mch[i1!]nks?\M',
  '\msp[i1!]c?ks?\M',
  '\mwet ?backs?\M',
  '\mbeaners?\M',
  '\mg[o0][o0]ks?\M',
  '\mc[o0][o0]ns?\M',
  '\mjig(g)?ab[o0][o0]s?\M',
  '\mporch ?monkeys?\M',
  '\mjungle ?bunn(y|ies)\M',
  '\mtowel ?heads?\M',
  '\mrag ?heads?\M',
  '\msand ?n[i1!]gg',
  '\mzipper ?heads?\M',
  '\mpak[i1!]s\M',
  '\mdykes?\M',
  '\mtr[a@4]nn(y|ie|ies)\M',
  '\mshemales?\M',
  '\mret[a@4]rd(s|ed)?\M',
  '\mtard(s)?\M',
  '\mgyppos?\M',
  '\mkaff[i1]rs?\M');
insert into public.blocked_terms (pattern) values
  ('https?://'), ('www\.'), ('\.(com|net|org|io|gg|me|ly)\M'),   -- links
  ('@[a-z0-9_.]{2,}'),                                            -- @handles
  ('[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}'),                      -- emails
  ('\d[\d\s().-]{6,}\d'),                                         -- phone numbers
  ('\m(kys|kill (yo)?urself|kill you)\M'),                        -- threats
  ('\m(dm|snap|add|text|hmu)\s+me\M'), ('\mhmu\M'),                   -- asking strangers for contact
  ('\mmy\s+(snap|snapchat|insta|ig|discord|number|addy|address)\M'),
  ('\m(send|show)\s+(me\s+)?(a\s+)?(pics?|nudes?|photos?)\M'),          -- asking for pictures
  ('\mhow old (are|r) (you|u)\M'), ('\mwhere do (you|u) live\M'),      -- asking a stranger's age or home
  ('\m(nudes?|sext(ing)?|porn|onlyfans|horny)\M')                    -- sexual
on conflict (pattern) do nothing;
-- Slurs, refused outright so nothing hateful ever needs a person to check it. Doubled letters (niggga),
-- plurals and look-alike swaps (n1gg3r, f@g, n*gga) count. Whole words only, so "raccoon" and "spicy" still work.
-- Each one is in core.js as well.
insert into public.blocked_terms (pattern) values
  ('\mn+[i1!l|*]+g{2,}(a+|e+r+|u+h*|a+h+|r+e+s+)?[sz]?\M'), ('\mn+[i1!l|*]+g+(l+e+t+|r+a+)s?\M'),
  ('\mf+[a4@*]+g+(o+t+|i+t+|e+t+|y|i+e+r?)?s?\M'), ('\md+y+k+e+s?\M'), ('\mt+r+a+n+(y+|i+e+)s?\M'),
  ('\ms+h+e+-?m+a+l+e+s?\M'), ('\ml+e+s+b+o+s?\M'),
  ('\m(r+e+)?t+a+r+d+(s|e+d+|o+s?)?\M'), ('\mm+o+n+g+o+l+o+i+d+s?\M'),
  ('\mk+[i1!y]+k+e+s?\M'), ('\mc+h+[i1!]+n+k+(s|y)?\M'), ('\mg+o{2,}k+s?\M'), ('\ms+p+[i1!]+(c+k*|k+)s?\M'),
  ('\mw+e+t+-?b+a+c+k+s?\M'), ('\mb+e+a+n+e+r+s?\M'), ('\mc+o{2,}n+s?\M'), ('\mj+[i1!]+g+a+b+o+s?\M'),
  ('\mp+o+r+c+h+[\s-]*m+o+n+k+e+y+s?\M'), ('\mj+u+n+g+l+e+[\s-]*b+u+n+(y+|i+e+)s?\M'),
  ('\m(t+o+w+e+l+|r+a+g+|z+i+p+e+r+)-?h+e+a+d+s?\M'), ('\mp+a+k+i+s?\M'), ('\mr+e+d+s+k+i+n+s?\M'),
  ('\ms+q+u+a+w+s?\M'), ('\mg+y+p+o+s?\M'), ('\mk+a+f{2,}[i1!]+r+s?\M')
on conflict (pattern) do nothing;
insert into public.blocked_terms (pattern, squeezed) values
  ('(^|[^s])nigg+(er|a(?!rd)|uh|ah)', true), ('fagg+(o|i|e)t', true)   -- spelled out: n i g g a, f.a.g.g.o.t
on conflict (pattern) do nothing;

-- The friends each person added, by code. A friend match needs both people to have added each
-- other, so knowing someone's code is not enough to compare yourself with them.
create table if not exists public.friend_adds (
  user_id  uuid not null references auth.users (id) on delete cascade,
  code     text not null check (code ~ '^[A-Z2-9]{6}$'),
  added_at timestamptz not null default now(),
  primary key (user_id, code)
);
create index if not exists friend_adds_by_code on public.friend_adds (code);
-- Your name, as you typed it on Me. Only shown to people you're friends with, or who you added.
alter table public.profiles add column if not exists name text check (name is null or char_length(name) between 1 and 24);

-- Invite links. Whoever opens one and joins becomes the inviter's friend both ways, with nobody asked again:
-- the link itself is the inviter's yes. A link works for 14 days; the app reuses one for a week.
create table if not exists public.invites (
  token      text primary key check (token ~ '^[0-9a-f]{32}$'),
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists invites_by_user on public.invites (user_id, created_at);
-- Who joined from whose invite, so the inviter's app adds them back by itself.
create table if not exists public.invite_joins (
  inviter    uuid not null references auth.users (id) on delete cascade,
  joiner     uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (inviter, joiner)
);

-- Lock every table: RLS on, no policies, no privileges for the browser roles.
alter table public.app_config    enable row level security;
alter table public.profiles      enable row level security;
alter table public.votes         enable row level security;
alter table public.suggestions   enable row level security;
alter table public.blocked_terms enable row level security;
alter table public.friend_adds   enable row level security;
alter table public.invites       enable row level security;
alter table public.invite_joins  enable row level security;
revoke all on public.invites, public.invite_joins from public, anon, authenticated;
revoke all on public.app_config, public.profiles, public.votes, public.suggestions, public.blocked_terms, public.friend_adds
  from public, anon, authenticated;
revoke all on sequence public.suggestions_id_seq from public, anon, authenticated;

-- ---------- Private helpers (not reachable from the API) ----------

create schema if not exists verd_private;
revoke all on schema verd_private from public, anon, authenticated;

create or replace function verd_private.cfg(k text) returns int
language sql stable security definer set search_path = public as $$
  select value from public.app_config where key = k
$$;

create or replace function verd_private.today() returns date
language sql stable as $$ select (now() at time zone 'utc')::date $$;

-- Coarse place key: trimmed, lower case, at most 40 characters, empty means none.
create or replace function verd_private.place(x text) returns text
language sql immutable as $$
  select nullif(left(lower(btrim(regexp_replace(coalesce(x, ''), '\s+', ' ', 'g'))), 40), '')
$$;

create or replace function verd_private.country(x text) returns text
language sql immutable as $$
  select case when upper(coalesce(x, '')) ~ '^[A-Z]{2}$' then upper(x) else 'XX' end
$$;

-- The text with the swaps people use to slip past a filter undone: n1gg3r is nigger, f@g is fag. core.js does the same.
create or replace function verd_private.unleet(t text) returns text
language sql immutable as $$ select translate(lower(coalesce(t, '')), '0134@$5796', 'oieaasstgg') $$;

create or replace function verd_private.blocked(t text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.blocked_terms b
                  where case when b.squeezed then regexp_replace(verd_private.unleet(t), '[^a-z]', '', 'g') ~* b.pattern
                             else coalesce(t, '') ~* b.pattern or verd_private.unleet(t) ~* b.pattern end)
$$;

-- Friend code: 6 characters from a CSPRNG (gen_random_uuid), no 0/O/1/I.
create or replace function verd_private.ensure_profile(uid uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  c   text;
  b   bytea;
  abc constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
begin
  select code into c from public.profiles where id = uid;
  if c is not null then return c; end if;
  loop
    b := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    c := '';
    for i in 0..5 loop
      c := c || substr(abc, (get_byte(b, i) % 32) + 1, 1);
    end loop;
    begin
      insert into public.profiles (id, code) values (uid, c);
      return c;
    exception when unique_violation then
      select code into c from public.profiles where id = uid;   -- created by a parallel call?
      if c is not null then return c; end if;                   -- otherwise the code was taken: try again
    end;
  end loop;
end $$;

-- Totals for one level. counts is null unless the caller may see them and n meets the minimum.
create or replace function verd_private.level(d date, n smallint, lvl text, cc text, st text, ci text, can_see boolean)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  total   int;
  arr     int[];
  minimum int := verd_private.cfg('min_' || lvl);
begin
  select coalesce(sum(x.cnt), 0)::int, array_agg(coalesce(x.cnt, 0)::int order by i)
    into total, arr
    from generate_series(0, n - 1) as i
    left join (
      select v.choice, count(*) as cnt
        from public.votes v
       where v.day = d
         and v.choice < n
         and (lvl = 'world' or v.country = cc)
         and (lvl not in ('state', 'city') or v.state = st)
         and (lvl <> 'city' or v.city = ci)
       group by v.choice
    ) x on x.choice = i;
  return jsonb_build_object(
    'n', total,
    'counts', case when can_see and total >= minimum then to_jsonb(arr) end
  );
end $$;

revoke all on all functions in schema verd_private from public, anon, authenticated;

-- ---------- The API: the only things the app can call ----------

-- Results for a question. n = number of answers (2 to 4).
-- Today's counts only come back if the caller has voted today. Past days are open.
create or replace function public.get_results(d date, n smallint, cc text default null, st text default null, ci text default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  mine    smallint;
  can_see boolean;
  k_cc    text := verd_private.country(cc);
  k_st    text := verd_private.place(st);
  k_ci    text := verd_private.place(ci);
begin
  if d is null or n is null or n < 2 or n > 4 then
    raise exception 'bad request' using errcode = '22023';
  end if;
  if d > verd_private.today() then
    raise exception 'that question is not out yet' using errcode = '22023';
  end if;
  if uid is not null then
    select v.choice into mine from public.votes v where v.day = d and v.user_id = uid;
  end if;
  can_see := d < verd_private.today() or mine is not null;
  return jsonb_build_object(
    'day', d,
    'mine', mine,
    'visible', can_see,
    'min', jsonb_build_object(
      'world', verd_private.cfg('min_world'), 'country', verd_private.cfg('min_country'),
      'state', verd_private.cfg('min_state'), 'city', verd_private.cfg('min_city')),
    'world', verd_private.level(d, n, 'world', null, null, null, can_see),
    'country', case when k_cc <> 'XX' then verd_private.level(d, n, 'country', k_cc, null, null, can_see) end,
    'state', case when k_cc <> 'XX' and k_st is not null then verd_private.level(d, n, 'state', k_cc, k_st, null, can_see) end,
    'city', case when k_cc <> 'XX' and k_st is not null and k_ci is not null
                 then verd_private.level(d, n, 'city', k_cc, k_st, k_ci, can_see) end
  );
end $$;

-- Vote. Keeps your first answer; a second call changes nothing. Returns the results.
-- Today's question, plus yesterday's for votes made offline just before midnight UTC.
create or replace function public.cast_vote(d date, c smallint, n smallint, cc text default 'XX', st text default null, ci text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  k_st text := verd_private.place(st);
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
  perform verd_private.ensure_profile(uid);
  insert into public.votes (day, user_id, choice, country, state, city)
  values (d, uid, c, verd_private.country(cc), k_st,
          case when k_st is null then null else verd_private.place(ci) end)
  on conflict (day, user_id) do nothing;
  return public.get_results(d, n, cc, st, ci);
end $$;

-- Your friend code (made on first use), and what your account may do: real = signed in with a real
-- account, not anonymous; age_given / age_ok = month and year given, 13 or older; open = posting is open.
-- public_wait: minutes between your public posts (every, from your answer streak), seconds until the next
-- one can go (next), and the rule behind it (step off per streak day, down to min).
create or replace function public.my_profile()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  wait int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  wait := verd_private.public_wait(uid);
  return jsonb_build_object(
    'code', verd_private.ensure_profile(uid),
    'real', verd_private.real(uid),
    'age_given', (select p.born is not null from public.profiles p where p.id = uid),
    'age_ok', verd_private.age_ok(uid),
    'moderator', verd_private.is_mod(uid),
    'blocked', verd_private.banned(uid),
    'open', verd_private.posting_open(),
    'public_wait', jsonb_build_object('every', wait, 'next', verd_private.public_next(uid, wait),
                                      'step', coalesce(verd_private.cfg('public_wait_step'), 5),
                                      'min', coalesce(verd_private.cfg('public_wait_min'), 5)));
end $$;

-- One-time copy of answers this phone saved before the database existed.
-- Only days from launch to today, at most 60, once per person.
create or replace function public.import_votes(items jsonb)
returns int
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  done timestamptz;
  k    int := 0;
  it   jsonb;
  d    date;
  c    int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  perform verd_private.ensure_profile(uid);
  select imported_at into done from public.profiles where id = uid for update;
  if done is not null then return 0; end if;
  for it in select value from jsonb_array_elements(case when jsonb_typeof(items) = 'array' then items else '[]'::jsonb end) limit 60 loop
    begin
      d := (it ->> 'd')::date;
      c := (it ->> 'c')::int;
      if d between date '2026-11-17' and verd_private.today() and c between 0 and 3 then
        insert into public.votes (day, user_id, choice, country)
        values (d, uid, c, verd_private.country(it ->> 'cc'))
        on conflict (day, user_id) do nothing;
        if found then k := k + 1; end if;
      end if;
    exception when others then
      null;   -- skip a malformed item, keep the rest
    end;
  end loop;
  update public.profiles set imported_at = now() where id = uid;
  return k;
end $$;

-- How often you agree with friends, by their codes. Only friends who added you too get a row
-- (shared = 0 when you have no past answers in common yet). Past days only (today stays private),
-- agreement only once you share enough answers. Never returns anyone's actual answers.
-- name: the friend's name, now that you've both added each other.
drop function if exists public.friend_match(text[]);
create or replace function public.friend_match(codes text[])
returns table (code text, shared int, agree int, name text)
language plpgsql stable security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  minimum int := verd_private.cfg('min_friend_overlap');
  mine    text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select pr.code into mine from public.profiles pr where pr.id = uid;
  return query
    select p.code,
           count(m.day)::int,
           case when count(m.day) >= minimum then (count(*) filter (where f.choice = m.choice))::int end,
           p.name
      from public.profiles p
      join public.friend_adds i_added    on i_added.user_id = uid and i_added.code = p.code
      join public.friend_adds they_added on they_added.user_id = p.id and they_added.code = mine
      left join public.votes f on f.user_id = p.id and f.day < verd_private.today()
      left join public.votes m on m.user_id = uid and m.day = f.day
     where p.code = any (codes[1:50])
       and p.id <> uid
     group by p.code, p.name;
end $$;

-- Your name for your friends: letters, spaces, apostrophes and dashes, 1 to 24, nothing on the blocked list.
create or replace function public.set_my_name(n text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  clean text := left(btrim(regexp_replace(regexp_replace(coalesce(n, ''), '[^[:alpha:] ''’-]', '', 'g'), '\s+', ' ', 'g')), 24);
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if clean = '' then
    raise exception 'name needed' using errcode = '22023';
  end if;
  if verd_private.blocked(clean) or verd_private.blocked(n) then
    raise exception 'blocked words' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  update public.profiles set name = clean where id = uid;
  return clean;
end $$;

-- Your friend list, as the app has it. It replaces what was saved, so removing someone here ends
-- the match for both of you. Up to 50 codes; your own code and malformed ones are skipped.
create or replace function public.set_friends(codes text[])
returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  mine text;
  k    int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  mine := verd_private.ensure_profile(uid);
  -- Codes still on the list keep the time they were first added, so a friend request stays in its place.
  delete from public.friend_adds f
   where f.user_id = uid and f.code <> all (select coalesce(upper(c), '') from unnest((coalesce(codes, '{}'::text[]))[1:50]) as c);
  insert into public.friend_adds (user_id, code)
  select distinct uid, upper(c)
    from unnest((coalesce(codes, '{}'::text[]))[1:50]) as c
   where upper(c) ~ '^[A-Z2-9]{6}$' and upper(c) <> mine
  on conflict (user_id, code) do nothing;
  select count(*) into k from public.friend_adds f where f.user_id = uid;
  return k;
end $$;

-- Friend requests: people who added your code that you haven't added back, newest first (the last 60 days,
-- at most 20). Only their code comes back, never a name or anything else about them. Accepting is the app
-- adding their code to your list (set_friends); saying no is kept on the phone.
-- invited: they joined from your invite link, so the app adds them back without asking.
drop function if exists public.friend_requests();
create or replace function public.friend_requests()
returns table (code text, t bigint, invited boolean, name text)
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  mine text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select pr.code into mine from public.profiles pr where pr.id = uid;
  if mine is null then
    return;
  end if;
  return query
    select p.code, verd_private.ms(f.added_at),
           exists (select 1 from public.invite_joins j where j.inviter = uid and j.joiner = p.id),
           p.name
      from public.friend_adds f
      join public.profiles p on p.id = f.user_id
     where f.code = mine and p.id <> uid and f.added_at > now() - interval '60 days'
       and not exists (select 1 from public.friend_adds back where back.user_id = uid and back.code = p.code)
     order by f.added_at desc
     limit 20;
end $$;

-- Your invite link's token: the one made in the last 7 days, or a new one.
create or replace function public.my_invite()
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  tok text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  perform verd_private.ensure_profile(uid);
  select i.token into tok from public.invites i
   where i.user_id = uid and i.created_at > now() - interval '7 days' order by i.created_at desc limit 1;
  if tok is null then
    delete from public.invites i where i.user_id = uid and i.created_at < now() - interval '14 days';
    tok := replace(gen_random_uuid()::text, '-', '');
    insert into public.invites (token, user_id) values (tok, uid);
  end if;
  return tok;
end $$;

-- Join from an invite link: you add the inviter, and the inviter's app adds you back by itself
-- (friend_requests says invited). Returns the inviter's code, or own: true for your own link.
create or replace function public.accept_invite(tok text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  inviter uuid;
  theirs  text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select i.user_id into inviter from public.invites i
   where i.token = lower(coalesce(tok, '')) and i.created_at > now() - interval '14 days';
  if inviter is null then
    raise exception 'invite expired' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  theirs := verd_private.ensure_profile(inviter);
  if inviter = uid then
    return jsonb_build_object('own', true, 'code', theirs);
  end if;
  if (select count(*) from public.friend_adds f where f.user_id = uid) < 50 then
    insert into public.friend_adds (user_id, code) values (uid, theirs) on conflict do nothing;
  end if;
  insert into public.invite_joins (inviter, joiner) values (inviter, uid) on conflict do nothing;
  return jsonb_build_object('code', theirs, 'name', (select pr.name from public.profiles pr where pr.id = inviter));
end $$;

-- Today's board: countries (no cc), states in a country (no st) or cities in a state,
-- only places with enough votes, biggest first. Today's board needs your vote first.
create or replace function public.get_board(d date, n smallint, cc text default null, st text default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  k_cc    text := case when cc is null then null else verd_private.country(cc) end;
  k_st    text := verd_private.place(st);
  lvl     text := case when cc is null then 'country' when k_st is null then 'state' else 'city' end;
  minimum int := verd_private.cfg('min_' || lvl);
  result  jsonb;
begin
  if d is null or n is null or n < 2 or n > 4 or d > verd_private.today() then
    raise exception 'bad request' using errcode = '22023';
  end if;
  if d = verd_private.today() and (uid is null or not exists (
       select 1 from public.votes v where v.day = d and v.user_id = uid)) then
    return '[]'::jsonb;
  end if;
  with src as (
    select case lvl when 'country' then v.country when 'state' then v.state else v.city end as place, v.choice
      from public.votes v
     where v.day = d and v.choice < n
       and (lvl = 'country' or v.country = k_cc)
       and (lvl <> 'city' or v.state = k_st)
  ), per as (
    select src.place, src.choice, count(*)::int as cnt
      from src where src.place is not null and src.place <> 'XX'
     group by src.place, src.choice
  ), tot as (
    select per.place, sum(per.cnt)::int as total
      from per group by per.place
    having sum(per.cnt) >= minimum
     order by 2 desc
     limit 8
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'place', t.place,
           'n', t.total,
           'counts', (select to_jsonb(array_agg(coalesce(p.cnt, 0) order by i))
                        from generate_series(0, n - 1) as i
                        left join per p on p.place = t.place and p.choice = i))
         order by t.total desc), '[]'::jsonb)
    into result
    from tot t;
  return result;
end $$;

-- Suggest a question. Signed-in players only, a few a day, blocklist checked, held for review.
create or replace function public.suggest_question(q text, answers text[])
returns text
language plpgsql security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  recent int;
  clean  text[];
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  q := btrim(regexp_replace(coalesce(q, ''), '\s+', ' ', 'g'));
  if char_length(q) not between 5 and 140 then
    raise exception 'questions are 5 to 140 characters' using errcode = '22023';
  end if;
  clean := array(select left(btrim(a), 40) from unnest(coalesce(answers, '{}')) a where btrim(a) <> '' limit 4);
  if coalesce(array_length(clean, 1), 0) < 2 then
    raise exception 'give 2 to 4 answers' using errcode = '22023';
  end if;
  if verd_private.blocked(q || ' ' || array_to_string(clean, ' ')) then
    raise exception 'keep it friendly: no links, handles, numbers or threats' using errcode = '22023';
  end if;
  select count(*) into recent from public.suggestions s
   where s.user_id = uid and s.created_at > now() - interval '1 day';
  if recent >= verd_private.cfg('suggestions_per_day') then
    raise exception 'that is enough ideas for today' using errcode = '22023';
  end if;
  insert into public.suggestions (user_id, question, answers) values (uid, q, clean);
  return 'pending';
end $$;

-- ---------- Posting ----------
-- People's own yes/no questions, judged by everyone else.
--   * Every post and comment waits for a moderator before anyone else sees it. So posting stays closed
--     until the owner adds a moderator, and app_config posting_paused = 1 stops it at once.
--   * Unless the owner sets app_config auto_approve = 1: then new ones go live at once, the word filter is
--     the only check before they show, and the moderator sees what people report.
--   * Writing needs a real sign-in (not an anonymous session), an age given once and kept here (13 or
--     older), and no block. Judging and reporting only need a session, like voting.
--   * Rate limits and the blocked_terms list are checked here, so no app can skip them.
--   * Nobody's name or code is shown. A post or comment is "Someone" to everyone but mutual friends.
--   * Enough reports hide a post or comment for everyone until a moderator looks at it.

insert into public.app_config (key, value) values
  ('post_gap_seconds', 120),     -- any two posts at least 2 minutes apart; posts to friends have no other limit
  ('public_wait_start', 30),     -- public posts: one every 30 minutes with no answer streak,
  ('public_wait_step', 5),       -- 5 minutes less for each day of your streak,
  ('public_wait_min', 5),        -- and never closer than 5 minutes
  ('photo_posts_per_day', 3),    -- photos take room in the database, so photo posts keep a daily limit
  ('comments_per_day', 20),
  ('comment_gap_seconds', 20),
  ('reports_per_day', 30),
  ('hide_at_reports', 3),        -- hidden for everyone at 3 reports, until a moderator looks
  ('posting_paused', 0),         -- set to 1 to stop new posts and comments straight away
  ('auto_approve', 0),           -- 1: new posts and comments go live at once; the moderator sees what's reported
  ('photos', 0)                  -- 1: photo posts for friends; 0 stops them and hides every one at once
on conflict (key) do nothing;
-- Posts per day was replaced by the waits above (2026-11-20).
delete from public.app_config where key = 'posts_per_day';

-- The month someone was born, given once (year * 12 + month - 1). The app can't change it.
alter table public.profiles add column if not exists born int check (born between 1900 * 12 and 2200 * 12);
-- When your latest deleted public post was made, so deleting one doesn't shorten the wait for the next.
alter table public.profiles add column if not exists deleted_public_at timestamptz;

-- Who reviews posts. Add someone after they've signed in on the site:
--   insert into public.moderators (user_id) select id from auth.users where email = 'their@email.com';
create table if not exists public.moderators (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

-- People who can't post or comment. until = null means until a moderator deletes the row.
create table if not exists public.bans (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  until      timestamptz,
  reason     text,
  by_user    uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.posts (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  body        text not null check (char_length(body) between 4 and 200),
  color       smallint not null default 0 check (color between 0 and 31),
  scope       text not null check (scope in ('world', 'country', 'state', 'city', 'friends')),
  country     text not null default 'XX' check (country ~ '^[A-Z]{2}$'),
  state       text check (state is null or char_length(state) between 1 and 40),
  city        text check (city is null or char_length(city) between 1 and 40),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'removed')),
  reason      text,                    -- why a moderator turned it down, shown to the author
  created_at  timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users (id) on delete set null,
  kept_at     timestamptz              -- a moderator read its reports and kept it
);
create index if not exists posts_by_status on public.posts (status, created_at);
-- A post's own two answers, like "Lamborghini" and "Ferrari". Both empty means Yes and No.
alter table public.posts add column if not exists opt_a text check (opt_a is null or char_length(opt_a) between 1 and 30);
alter table public.posts add column if not exists opt_b text check (opt_b is null or char_length(opt_b) between 1 and 30);
-- How many photos a post has: 0, or 1 to 2 for a photo post (friends only). The photos are in post_photos.
alter table public.posts add column if not exists photos smallint not null default 0 check (photos between 0 and 2);
create index if not exists posts_by_user   on public.posts (user_id, created_at);

-- One judgment per person per post: 1 = yes (or "this one"), -1 = no.
create table if not exists public.post_votes (
  post_id    bigint   not null references public.posts (id) on delete cascade,
  user_id    uuid     not null references auth.users (id) on delete cascade,
  v          smallint not null check (v in (-1, 1)),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists public.comments (
  id          bigint generated always as identity primary key,
  post_id     bigint not null references public.posts (id) on delete cascade,
  user_id     uuid   not null references auth.users (id) on delete cascade,
  body        text   not null check (char_length(body) between 2 and 200),
  side        smallint check (side in (0, 1)),   -- the side the writer judged: 0 yes, 1 no
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'removed')),
  reason      text,
  created_at  timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users (id) on delete set null,
  kept_at     timestamptz
);
create index if not exists comments_by_post   on public.comments (post_id, created_at);
create index if not exists comments_by_status on public.comments (status, created_at);
create index if not exists comments_by_user   on public.comments (user_id, created_at);

create table if not exists public.reports (
  kind       text   not null check (kind in ('post', 'comment')),
  item_id    bigint not null,
  user_id    uuid   not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (kind, item_id, user_id)
);
create index if not exists reports_by_user on public.reports (user_id, created_at);

-- A photo post's photos, kept as plain JPEG with all metadata (location, camera, time) taken out.
create table if not exists public.post_photos (
  post_id bigint   not null references public.posts (id) on delete cascade,
  n       smallint not null check (n in (0, 1)),
  jpeg    bytea    not null check (octet_length(jpeg) between 100 and 250000),
  primary key (post_id, n)
);

-- Locked like the rest: RLS on, no policies, no privileges for the browser roles.
alter table public.moderators enable row level security;
alter table public.bans       enable row level security;
alter table public.posts      enable row level security;
alter table public.post_votes enable row level security;
alter table public.comments   enable row level security;
alter table public.reports    enable row level security;
alter table public.post_photos enable row level security;
revoke all on public.moderators, public.bans, public.posts, public.post_votes, public.comments, public.reports, public.post_photos
  from public, anon, authenticated;
revoke all on sequence public.posts_id_seq, public.comments_id_seq from public, anon, authenticated;

-- ---------- Posting: private helpers ----------

create or replace function verd_private.is_mod(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.moderators m where m.user_id = uid)
$$;

create or replace function verd_private.banned(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.bans b where b.user_id = uid and (b.until is null or b.until > now()))
$$;

-- Signed in with a real account, not an anonymous session.
create or replace function verd_private.real(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from auth.users u where u.id = uid and u.is_anonymous is false)
$$;

-- 13 or older: more than 156 whole months since the month given, the same rule as the app.
create or replace function verd_private.age_ok(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (extract(year from now() at time zone 'utc') * 12
                           + extract(month from now() at time zone 'utc') - 1)::int - p.born > 13 * 12
                     from public.profiles p where p.id = uid), false)
$$;

-- Open once someone can review, and not paused.
create or replace function verd_private.posting_open() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(verd_private.cfg('posting_paused'), 1) = 0 and exists (select 1 from public.moderators)
$$;

-- Why this person can't post or comment right now, or null when they can.
create or replace function verd_private.cannot_write(uid uuid) returns text
language plpgsql stable security definer set search_path = public as $$
begin
  if uid is null then return 'sign in first'; end if;
  if not verd_private.posting_open() then return 'posting is closed'; end if;
  if not verd_private.real(uid) then return 'sign in to post'; end if;
  if (select p.born from public.profiles p where p.id = uid) is null then return 'age needed'; end if;
  if not verd_private.age_ok(uid) then return 'posting is for 13 and older'; end if;
  if verd_private.banned(uid) then return 'posting is blocked for you'; end if;
  return null;
end $$;

-- Mutual friends: each added the other's code.
create or replace function verd_private.mutual(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select a is not null and b is not null and exists (
    select 1 from public.profiles pa, public.profiles pb
     where pa.id = a and pb.id = b
       and exists (select 1 from public.friend_adds f where f.user_id = a and f.code = pb.code)
       and exists (select 1 from public.friend_adds f where f.user_id = b and f.code = pa.code))
$$;

-- Hidden for everyone: enough reports since a moderator last kept it.
create or replace function verd_private.hidden(k text, item bigint, kept timestamptz) returns boolean
language sql stable security definer set search_path = public as $$
  select (select count(*) from public.reports r
           where r.kind = k and r.item_id = item and (kept is null or r.created_at > kept))
         >= verd_private.cfg('hide_at_reports')
$$;

-- Photo posts are switched on (app_config photos = 1).
create or replace function verd_private.photos_on() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(verd_private.cfg('photos'), 0) = 1
$$;

-- A photo as the app sends it (base64 JPEG), kept as the picture and nothing else: location, camera, time,
-- comments and any other metadata (EXIF, XMP, APP3 to APP13, APP15, COM) are cut out. Kept: the JFIF header,
-- a colour profile and the Adobe colour marker, which only say how to draw it. Null when it isn't a JPEG
-- of a sensible size.
create or replace function verd_private.clean_jpeg(b64 text) returns bytea
language plpgsql immutable as $$
declare
  raw bytea;
  out bytea := '\xffd8'::bytea;
  i   int := 2;
  m   int;
  len int;
begin
  begin
    raw := decode(b64, 'base64');
  exception when others then
    return null;
  end;
  if raw is null or octet_length(raw) < 100 or octet_length(raw) > 400000
     or get_byte(raw, 0) <> 255 or get_byte(raw, 1) <> 216 then
    return null;
  end if;
  loop
    if i + 4 > octet_length(raw) or get_byte(raw, i) <> 255 then
      return null;
    end if;
    m := get_byte(raw, i + 1);
    if m = 255 then   -- padding before a marker
      i := i + 1;
      continue;
    end if;
    if m = 218 then   -- start of scan: the picture data, kept to the end
      out := out || substring(raw from i + 1);
      exit;
    end if;
    if m in (0, 1, 216, 217) or m between 208 and 215 then
      return null;
    end if;
    len := get_byte(raw, i + 2) * 256 + get_byte(raw, i + 3);
    if len < 2 or i + 2 + len > octet_length(raw) then
      return null;
    end if;
    if (m between 224 and 239 or m = 254)   -- APP0 to APP15 and comments: metadata
       and not (m = 224 and substring(raw from i + 5 for 5) = '\x4a46494600'::bytea)         -- APP0 "JFIF"
       and not (m = 226 and substring(raw from i + 5 for 12) = '\x4943435f50524f46494c4500'::bytea)   -- APP2 "ICC_PROFILE"
       and not (m = 238 and substring(raw from i + 5 for 5) = '\x41646f6265'::bytea) then   -- APP14 "Adobe"
      null;   -- left out
    else
      out := out || substring(raw from i + 1 for 2 + len);
    end if;
    i := i + 2 + len;
  end loop;
  if octet_length(out) > 250000 or position('\xffd9'::bytea in out) = 0 then
    return null;
  end if;
  return out;
end $$;

-- May this viewer see this post in their feed? Approved, for their place or a mutual friend, not hidden,
-- not reported by them, and its writer isn't blocked. A photo post also needs photos switched on and a viewer
-- who is signed in (not anonymous) and 13 or older, and one report hides it until the moderator looks.
create or replace function verd_private.sees(p public.posts, uid uuid, k_cc text, k_st text, k_ci text) returns boolean
language sql stable security definer set search_path = public as $$
  select p.status = 'approved'
     and not verd_private.hidden('post', p.id, p.kept_at)
     and not verd_private.banned(p.user_id)
     and not exists (select 1 from public.reports r where r.kind = 'post' and r.item_id = p.id and r.user_id = uid)
     and (p.photos = 0
          or (verd_private.photos_on() and verd_private.real(uid) and verd_private.age_ok(uid)
              and not exists (select 1 from public.reports r
                               where r.kind = 'post' and r.item_id = p.id and (p.kept_at is null or r.created_at > p.kept_at))))
     and case p.scope
           when 'world'   then true
           when 'country' then p.country = k_cc
           when 'state'   then p.country = k_cc and p.state = k_st
           when 'city'    then p.country = k_cc and p.state = k_st and p.city = k_ci
           when 'friends' then verd_private.mutual(p.user_id, uid)
           else false
         end
$$;

-- What moderators see about a writer: how much of theirs was approved and turned down. Never who they are.
create or replace function verd_private.track(u uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'approved', (select count(*) from public.posts p where p.user_id = u and p.status = 'approved')
              + (select count(*) from public.comments c where c.user_id = u and c.status = 'approved'),
    'turned_down', (select count(*) from public.posts p where p.user_id = u and p.status in ('rejected', 'removed'))
                 + (select count(*) from public.comments c where c.user_id = u and c.status in ('rejected', 'removed')))
$$;

create or replace function verd_private.ms(t timestamptz) returns bigint
language sql stable as $$ select (extract(epoch from t) * 1000)::bigint $$;

-- New posts and comments wait for a moderator, unless the owner set app_config auto_approve to 1.
create or replace function verd_private.review_first() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(verd_private.cfg('auto_approve'), 0) <> 1
$$;

-- Your answer streak, counted the way the app counts it (streakOn and answerOn in core.js): days in a row
-- you answered, where everyone starts with one freeze, earns another for every 5 days answered (holding up
-- to 3), and a freeze covers a missed day by itself. Only answers given while their question was open
-- count, so answers copied in later (import_votes) can't make a streak.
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
            where v.user_id = uid and v.day <= t and (v.created_at at time zone 'utc')::date <= v.day + 1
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

-- Minutes between public posts: public_wait_start (30) with no streak, public_wait_step (5) less for each
-- day of your streak, and never under public_wait_min (5). Posts to friends don't wait like this.
create or replace function verd_private.public_wait(uid uuid) returns int
language sql stable security definer set search_path = public as $$
  select greatest(coalesce(verd_private.cfg('public_wait_min'), 5),
                  coalesce(verd_private.cfg('public_wait_start'), 30) - coalesce(verd_private.cfg('public_wait_step'), 5) * verd_private.streak(uid))
$$;

-- Seconds until your next public post can go (0: now), counted from your latest public post, even one
-- you deleted since.
create or replace function verd_private.public_next(uid uuid, wait_min int) returns int
language sql stable security definer set search_path = public as $$
  select greatest(0, ceil(extract(epoch from greatest(
           (select max(x.created_at) from public.posts x where x.user_id = uid and x.scope <> 'friends'),
           (select p.deleted_public_at from public.profiles p where p.id = uid))
         + make_interval(mins => wait_min) - now()))::int)
$$;

revoke all on all functions in schema verd_private from public, anon, authenticated;

-- ---------- Posting: the API ----------

-- Your month and year of birth, once. It can't be changed from the app afterwards.
create or replace function public.set_birth(y int, m int)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  b     int := y * 12 + m - 1;
  now_m int := (extract(year from now() at time zone 'utc') * 12 + extract(month from now() at time zone 'utc') - 1)::int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if y is null or m is null or m < 1 or m > 12 or y < 1900 or b > now_m then
    raise exception 'bad date' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  update public.profiles set born = b where id = uid and born is null;
  return jsonb_build_object('age_ok', verd_private.age_ok(uid));
end $$;

-- The feed's posts for this viewer and place: approved ones they may see, plus their own, from the last
-- 14 days, newest first. The split comes back only for your own posts and ones you've judged; before that,
-- only how many judged and whether it's close. Comments: approved ones, plus your own.
create or replace function public.get_posts(cc text default null, st text default null, ci text default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  k_cc text := verd_private.country(cc);
  k_st text := verd_private.place(st);
  k_ci text := verd_private.place(ci);
  list jsonb;
begin
  with shown as (
    select p.* from public.posts p
     where p.created_at > now() - interval '14 days'
       and (p.user_id = uid or verd_private.sees(p, uid, k_cc, k_st, k_ci))
     order by p.created_at desc
     limit 60
  ), tally as (
    select s.id,
           count(pv.v) filter (where pv.v = 1)::int  as yes,
           count(pv.v) filter (where pv.v = -1)::int as no,
           (select x.v from public.post_votes x where x.post_id = s.id and x.user_id = uid) as mine
      from shown s left join public.post_votes pv on pv.post_id = s.id
     group by s.id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'body', s.body, 'color', s.color, 'scope', s.scope, 'country', s.country, 'a', s.opt_a, 'b', s.opt_b,
           'photos', s.photos,
           't', verd_private.ms(s.created_at),
           'mine', s.user_id is not distinct from uid,
           'status', case when s.user_id = uid then s.status end,
           'reason', case when s.user_id = uid then s.reason end,
           'code', case when s.scope = 'friends' and s.user_id is distinct from uid
                        then (select pr.code from public.profiles pr where pr.id = s.user_id) end,
           'my_vote', t.mine,
           'total', t.yes + t.no,
           'yes', case when s.user_id = uid or t.mine is not null then t.yes end,
           'no',  case when s.user_id = uid or t.mine is not null then t.no end,
           'close', t.yes + t.no >= 4 and abs(t.yes * 100.0 / nullif(t.yes + t.no, 0) - 50) <= 10,
           'comments', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'id', c.id, 'body', c.body, 'side', c.side, 't', verd_private.ms(c.created_at),
                      'mine', c.user_id is not distinct from uid,
                      'status', case when c.user_id = uid then c.status end,
                      'code', case when c.user_id is distinct from uid and verd_private.mutual(c.user_id, uid)
                                   then (select pr.code from public.profiles pr where pr.id = c.user_id) end)
                    order by c.created_at), '[]'::jsonb)
               from public.comments c
              where c.post_id = s.id
                and (c.user_id = uid
                     or (c.status = 'approved'
                         and not verd_private.hidden('comment', c.id, c.kept_at)
                         and not verd_private.banned(c.user_id)
                         and not exists (select 1 from public.reports r
                                          where r.kind = 'comment' and r.item_id = c.id and r.user_id = uid))))
         ) order by s.created_at desc), '[]'::jsonb)
    into list
    from shown s join tally t on t.id = s.id;
  return jsonb_build_object('open', verd_private.posting_open(), 'review_first', verd_private.review_first(),
                            'photos_on', verd_private.photos_on(), 'posts', list);
end $$;

-- A photo post's photos (base64 JPEG, in order) for someone who may see it: its writer, a mutual friend who
-- is signed in and 13 or older (the same rule as the feed), or a moderator when it waits for review or was reported.
create or replace function public.get_photos(pid bigint)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  p   public.posts;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select * into p from public.posts x where x.id = pid;
  if not found or p.photos = 0
     or not (p.user_id = uid
             or verd_private.sees(p, uid, null, null, null)
             or (verd_private.is_mod(uid)
                 and (p.status = 'pending' or exists (select 1 from public.reports r where r.kind = 'post' and r.item_id = p.id)))) then
    raise exception 'no such post' using errcode = '22023';
  end if;
  return coalesce((select jsonb_agg(replace(encode(ph.jpeg, 'base64'), E'\n', '') order by ph.n)
                     from public.post_photos ph where ph.post_id = pid), '[]'::jsonb);
end $$;

-- Judge a post: yes = true or false. Once per post, never your own, only posts you can see.
create or replace function public.judge_post(pid bigint, yes boolean, cc text default null, st text default null, ci text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  p    public.posts;
  n_yes int;
  n_no  int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if yes is null then
    raise exception 'bad answer' using errcode = '22023';
  end if;
  select * into p from public.posts x where x.id = pid;
  if not found or not verd_private.sees(p, uid, verd_private.country(cc), verd_private.place(st), verd_private.place(ci)) then
    raise exception 'no such post' using errcode = '22023';
  end if;
  if p.user_id = uid then
    raise exception 'not on your own post' using errcode = '22023';
  end if;
  insert into public.post_votes (post_id, user_id, v) values (pid, uid, case when yes then 1 else -1 end)
  on conflict (post_id, user_id) do nothing;
  select count(*) filter (where x.v = 1)::int, count(*) filter (where x.v = -1)::int
    into n_yes, n_no from public.post_votes x where x.post_id = pid;
  return jsonb_build_object('yes', n_yes, 'no', n_no,
    'my_vote', (select x.v from public.post_votes x where x.post_id = pid and x.user_id = uid));
end $$;

-- Write a post. It waits for a moderator (or goes live at once with auto_approve). A few a day, a couple of
-- minutes apart, blocked words refused. pics: 1 or 2 photos (base64 JPEG) make a photo post, which goes to
-- friends only, answered Yes or No (This one or That one with two), once the owner has switched photos on.
-- Earlier versions had six arguments, then eight. Two versions side by side would confuse the API.
drop function if exists public.create_post(text, smallint, text, text, text, text);
drop function if exists public.create_post(text, smallint, text, text, text, text, text, text);
create or replace function public.create_post(body text, color smallint, scope text, cc text default 'XX', st text default null, ci text default null,
                                              opt_a text default null, opt_b text default null, pics text[] default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  why    text := verd_private.cannot_write(auth.uid());
  clean  text := btrim(regexp_replace(coalesce(body, ''), '\s+', ' ', 'g'));
  a      text := nullif(btrim(regexp_replace(coalesce(opt_a, ''), '\s+', ' ', 'g')), '');
  b      text := nullif(btrim(regexp_replace(coalesce(opt_b, ''), '\s+', ' ', 'g')), '');
  k_cc   text := verd_private.country(cc);
  k_st   text := verd_private.place(st);
  k_ci   text := verd_private.place(ci);
  left_s int;
  prev   timestamptz;
  new_id bigint;
  now_is text;
  shots  bytea[] := '{}';
  shot   bytea;
  pic    text;
begin
  if why is not null then
    raise exception '%', why using errcode = '42501';
  end if;
  if char_length(clean) < 4 or char_length(clean) > 200 then
    raise exception 'posts are 4 to 200 characters' using errcode = '22023';
  end if;
  if coalesce(cardinality(pics), 0) > 0 then
    if not verd_private.photos_on() then
      raise exception 'photos are off' using errcode = '22023';
    end if;
    if cardinality(pics) > 2 then
      raise exception 'at most 2 photos' using errcode = '22023';
    end if;
    if scope is distinct from 'friends' then
      raise exception 'photo posts go to friends' using errcode = '22023';
    end if;
    if a is not null or b is not null then
      raise exception 'photo posts have no answers of their own' using errcode = '22023';
    end if;
  end if;
  if scope is null or scope not in ('world', 'country', 'state', 'city', 'friends') then
    raise exception 'bad audience' using errcode = '22023';
  end if;
  if (scope in ('country', 'state', 'city') and k_cc = 'XX') or (scope in ('state', 'city') and k_st is null)
     or (scope = 'city' and k_ci is null) then
    raise exception 'set your place first' using errcode = '22023';
  end if;
  if (a is null) <> (b is null) or lower(a) = lower(b) then
    raise exception 'give two different answers' using errcode = '22023';
  end if;
  if char_length(a) > 30 or char_length(b) > 30 then
    raise exception 'answers are 1 to 30 characters' using errcode = '22023';
  end if;
  if verd_private.blocked(clean) or verd_private.blocked(a) or verd_private.blocked(b) then
    raise exception 'blocked words' using errcode = '22023';
  end if;
  -- One post at a time per person, so two sent at once can't both slip under the limits.
  perform pg_advisory_xact_lock(hashtext('verd posts'), hashtext(uid::text));
  select max(x.created_at) into prev from public.posts x where x.user_id = uid;
  if prev > now() - make_interval(secs => verd_private.cfg('post_gap_seconds')) then
    raise exception 'wait a moment' using errcode = '22023';
  end if;
  if coalesce(cardinality(pics), 0) > 0 and (select count(*) from public.posts x where x.user_id = uid and x.photos > 0
       and x.created_at > now() - interval '1 day') >= coalesce(verd_private.cfg('photo_posts_per_day'), 3) then
    raise exception 'that is enough photo posts for today' using errcode = '22023';
  end if;
  if scope <> 'friends' then
    left_s := verd_private.public_next(uid, verd_private.public_wait(uid));
    if left_s > 0 then
      raise exception 'next public post in % min', ceil(left_s / 60.0)::int using errcode = '22023';
    end if;
  end if;
  foreach pic in array coalesce(pics, '{}'::text[]) loop
    shot := verd_private.clean_jpeg(pic);
    if shot is null then
      raise exception 'bad photo' using errcode = '22023';
    end if;
    shots := shots || shot;
  end loop;
  insert into public.posts (user_id, body, color, scope, country, state, city, status, opt_a, opt_b, photos)
  values (uid, clean, greatest(0, least(31, coalesce(color, 0))), scope, k_cc,
          case when scope in ('state', 'city') then k_st end, case when scope = 'city' then k_ci end,
          case when verd_private.review_first() then 'pending' else 'approved' end, a, b, cardinality(shots))
  returning id, status into new_id, now_is;
  if cardinality(shots) > 0 then
    insert into public.post_photos (post_id, n, jpeg)
    select new_id, (k - 1)::smallint, shots[k] from generate_subscripts(shots, 1) as k;
    -- Posts leave the feed after 14 days. Their photos aren't kept long after that.
    delete from public.post_photos ph using public.posts x
     where ph.post_id = x.id and x.created_at < now() - interval '30 days';
  end if;
  return jsonb_build_object('id', new_id, 'status', now_is);
end $$;

-- Comment on a post you've judged (or your own). It waits for a moderator too (or goes live with auto_approve).
create or replace function public.create_comment(pid bigint, body text, cc text default null, st text default null, ci text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  why    text := verd_private.cannot_write(auth.uid());
  clean  text := btrim(regexp_replace(coalesce(body, ''), '\s+', ' ', 'g'));
  p      public.posts;
  mine   smallint;
  n      int;
  prev   timestamptz;
  new_id bigint;
  now_is text;
begin
  if why is not null then
    raise exception '%', why using errcode = '42501';
  end if;
  select * into p from public.posts x where x.id = pid;
  if not found or p.status <> 'approved'
     or (p.user_id <> uid and not verd_private.sees(p, uid, verd_private.country(cc), verd_private.place(st), verd_private.place(ci))) then
    raise exception 'no such post' using errcode = '22023';
  end if;
  select x.v into mine from public.post_votes x where x.post_id = pid and x.user_id = uid;
  if mine is null and p.user_id <> uid then
    raise exception 'judge it first' using errcode = '22023';
  end if;
  if char_length(clean) < 2 or char_length(clean) > 200 then
    raise exception 'comments are 2 to 200 characters' using errcode = '22023';
  end if;
  if verd_private.blocked(clean) then
    raise exception 'blocked words' using errcode = '22023';
  end if;
  select count(*), max(x.created_at) into n, prev
    from public.comments x where x.user_id = uid and x.created_at > now() - interval '1 day';
  if n >= verd_private.cfg('comments_per_day') then
    raise exception 'that is enough comments for today' using errcode = '22023';
  end if;
  if prev > now() - make_interval(secs => verd_private.cfg('comment_gap_seconds')) then
    raise exception 'wait a moment' using errcode = '22023';
  end if;
  insert into public.comments (post_id, user_id, body, side, status)
  values (pid, uid, clean, case mine when 1 then 0 when -1 then 1 end,
          case when verd_private.review_first() then 'pending' else 'approved' end)
  returning id, status into new_id, now_is;
  return jsonb_build_object('id', new_id, 'status', now_is);
end $$;

-- Report a post or comment you can see. Anyone with a session; enough reports hide it for everyone.
create or replace function public.report_item(what text, iid bigint, cc text default null, st text default null, ci text default null)
returns text
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  p    public.posts;
  cm   public.comments;
  n    int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if what = 'comment' then
    select * into cm from public.comments x where x.id = iid;
    if not found or cm.user_id = uid or cm.status <> 'approved' then
      raise exception 'no such comment' using errcode = '22023';
    end if;
    select * into p from public.posts x where x.id = cm.post_id;
    if not found or (p.user_id <> uid and not verd_private.sees(p, uid, verd_private.country(cc), verd_private.place(st), verd_private.place(ci))) then
      raise exception 'no such comment' using errcode = '22023';
    end if;
  elsif what = 'post' then
    select * into p from public.posts x where x.id = iid;
    if not found or p.user_id = uid or not verd_private.sees(p, uid, verd_private.country(cc), verd_private.place(st), verd_private.place(ci)) then
      raise exception 'no such post' using errcode = '22023';
    end if;
  else
    raise exception 'bad kind' using errcode = '22023';
  end if;
  select count(*) into n from public.reports x where x.user_id = uid and x.created_at > now() - interval '1 day';
  if n >= verd_private.cfg('reports_per_day') then
    raise exception 'that is enough reports for today' using errcode = '22023';
  end if;
  insert into public.reports (kind, item_id, user_id) values (what, iid, uid) on conflict do nothing;
  return 'reported';
end $$;

-- Delete your own post (with its judgments and comments) or comment.
create or replace function public.delete_mine(what text, iid bigint)
returns text
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  k   int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if what = 'post' then
    -- A deleted public post still counts for the wait before the next one.
    update public.profiles pr set deleted_public_at = greatest(pr.deleted_public_at, x.created_at)
      from public.posts x where x.id = iid and x.user_id = uid and x.scope <> 'friends' and pr.id = uid;
    delete from public.posts x where x.id = iid and x.user_id = uid;
  elsif what = 'comment' then
    delete from public.comments x where x.id = iid and x.user_id = uid;
  else
    raise exception 'bad kind' using errcode = '22023';
  end if;
  get diagnostics k = row_count;
  if k = 0 then
    raise exception 'no such item' using errcode = '22023';
  end if;
  delete from public.reports r where r.kind = what and r.item_id = iid;
  delete from public.reports r where r.kind = 'comment' and not exists (select 1 from public.comments x where x.id = r.item_id);
  return 'deleted';
end $$;

-- Moderators only: what waits for review (oldest first), and approved things that were reported.
create or replace function public.review_queue()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if not verd_private.is_mod(uid) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'waiting', (select coalesce(jsonb_agg(jsonb_build_object('kind', q.kind, 'id', q.id, 'body', q.body, 'on', q.on_post,
                                          'scope', q.scope, 'photos', q.photos, 't', verd_private.ms(q.t), 'writer', verd_private.track(q.user_id))
                                        order by q.t), '[]'::jsonb)
                  from (select 'post' as kind, p.id, p.body, null::text as on_post, p.scope, p.photos, p.created_at as t, p.user_id
                          from public.posts p where p.status = 'pending' and not verd_private.banned(p.user_id)
                        union all
                        select 'comment', c.id, c.body, p.body, p.scope, 0::smallint, c.created_at, c.user_id
                          from public.comments c join public.posts p on p.id = c.post_id
                         where c.status = 'pending' and not verd_private.banned(c.user_id)) q),
    -- A photo post is hidden at its first report (friends only means few people see it to report it).
    'reported', (select coalesce(jsonb_agg(jsonb_build_object('kind', q.kind, 'id', q.id, 'body', q.body, 'on', q.on_post,
                                           'photos', q.photos, 'reports', q.n,
                                           'hidden', q.n >= verd_private.cfg('hide_at_reports') or q.photos > 0,
                                           'writer', verd_private.track(q.user_id))
                                         order by q.n desc, q.id), '[]'::jsonb)
                   from (select 'post' as kind, p.id, p.body, null::text as on_post, p.photos, p.user_id,
                                (select count(*) from public.reports r where r.kind = 'post' and r.item_id = p.id
                                    and (p.kept_at is null or r.created_at > p.kept_at))::int as n
                           from public.posts p where p.status = 'approved'
                         union all
                         select 'comment', c.id, c.body, p.body, 0::smallint, c.user_id,
                                (select count(*) from public.reports r where r.kind = 'comment' and r.item_id = c.id
                                    and (c.kept_at is null or r.created_at > c.kept_at))::int
                           from public.comments c join public.posts p on p.id = c.post_id where c.status = 'approved') q
                  where q.n > 0),
    'review_first', verd_private.review_first());
end $$;

-- Moderators only: approve or reject what's waiting, keep or remove what was reported.
-- why is shown to the writer when something is turned down.
create or replace function public.review_item(what text, iid bigint, decision text, why text default null)
returns text
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  k   int;
  r   text := nullif(left(btrim(coalesce(why, '')), 80), '');
begin
  if not verd_private.is_mod(uid) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  if decision is null or decision not in ('approve', 'reject', 'keep', 'remove') then
    raise exception 'bad decision' using errcode = '22023';
  end if;
  if what = 'post' then
    update public.posts x set
      status = case decision when 'approve' then 'approved' when 'reject' then 'rejected' when 'remove' then 'removed' else x.status end,
      reason = case when decision in ('reject', 'remove') then r else x.reason end,
      kept_at = case when decision = 'keep' then now() else x.kept_at end,
      reviewed_at = now(), reviewed_by = uid
     where x.id = iid
       and ((decision in ('approve', 'reject') and x.status = 'pending') or (decision in ('keep', 'remove') and x.status = 'approved'));
  elsif what = 'comment' then
    update public.comments x set
      status = case decision when 'approve' then 'approved' when 'reject' then 'rejected' when 'remove' then 'removed' else x.status end,
      reason = case when decision in ('reject', 'remove') then r else x.reason end,
      kept_at = case when decision = 'keep' then now() else x.kept_at end,
      reviewed_at = now(), reviewed_by = uid
     where x.id = iid
       and ((decision in ('approve', 'reject') and x.status = 'pending') or (decision in ('keep', 'remove') and x.status = 'approved'));
  else
    raise exception 'bad kind' using errcode = '22023';
  end if;
  get diagnostics k = row_count;
  if k = 0 then
    raise exception 'already decided' using errcode = '22023';
  end if;
  return decision;
end $$;

-- Moderators only: stop the writer of a post or comment from posting, for some days or until lifted.
-- Everything of theirs still waiting is turned down, and their posts and comments stop showing.
create or replace function public.ban_author(what text, iid bigint, for_days int default null, why text default null)
returns text
language plpgsql security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  writer uuid;
  r      text := nullif(left(btrim(coalesce(why, '')), 80), '');
begin
  if not verd_private.is_mod(uid) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  if what = 'post' then
    select x.user_id into writer from public.posts x where x.id = iid;
  elsif what = 'comment' then
    select x.user_id into writer from public.comments x where x.id = iid;
  end if;
  if writer is null then
    raise exception 'no such item' using errcode = '22023';
  end if;
  if verd_private.is_mod(writer) then
    raise exception 'moderators cannot be blocked here' using errcode = '22023';
  end if;
  insert into public.bans (user_id, until, reason, by_user)
  values (writer, case when for_days > 0 then now() + make_interval(days => for_days) end, r, uid)
  on conflict (user_id) do update set until = excluded.until, reason = excluded.reason, by_user = excluded.by_user, created_at = now();
  update public.posts x set status = 'rejected', reason = coalesce(r, 'Blocked by a moderator'), reviewed_at = now(), reviewed_by = uid
   where x.user_id = writer and x.status = 'pending';
  update public.comments x set status = 'rejected', reason = coalesce(r, 'Blocked by a moderator'), reviewed_at = now(), reviewed_by = uid
   where x.user_id = writer and x.status = 'pending';
  return 'blocked';
end $$;

-- Who may call what. Results and boards are open (they are totals with minimums);
-- everything that writes or is about you needs a session (anonymous counts).
revoke all on function public.get_results(date, smallint, text, text, text) from public;
revoke all on function public.cast_vote(date, smallint, smallint, text, text, text) from public;
revoke all on function public.my_profile() from public;
revoke all on function public.import_votes(jsonb) from public;
revoke all on function public.friend_match(text[]) from public;
revoke all on function public.set_my_name(text) from public;
revoke all on function public.set_friends(text[]) from public;
revoke all on function public.friend_requests() from public;
revoke all on function public.my_invite() from public;
revoke all on function public.accept_invite(text) from public;
revoke all on function public.get_board(date, smallint, text, text) from public;
revoke all on function public.suggest_question(text, text[]) from public;
revoke all on function public.cast_vote(date, smallint, smallint, text, text, text) from anon;
revoke all on function public.my_profile() from anon;
revoke all on function public.import_votes(jsonb) from anon;
revoke all on function public.friend_match(text[]) from anon;
revoke all on function public.set_my_name(text) from anon;
revoke all on function public.set_friends(text[]) from anon;
revoke all on function public.friend_requests() from anon;
revoke all on function public.my_invite() from anon;
revoke all on function public.accept_invite(text) from anon;
revoke all on function public.suggest_question(text, text[]) from anon;
grant execute on function public.get_results(date, smallint, text, text, text) to anon, authenticated;
grant execute on function public.get_board(date, smallint, text, text) to anon, authenticated;
grant execute on function public.cast_vote(date, smallint, smallint, text, text, text) to authenticated;
grant execute on function public.my_profile() to authenticated;
grant execute on function public.import_votes(jsonb) to authenticated;
grant execute on function public.friend_match(text[]) to authenticated;
grant execute on function public.set_my_name(text) to authenticated;
grant execute on function public.set_friends(text[]) to authenticated;
grant execute on function public.friend_requests() to authenticated;
grant execute on function public.my_invite() to authenticated;
grant execute on function public.accept_invite(text) to authenticated;
grant execute on function public.suggest_question(text, text[]) to authenticated;

-- Posting: the feed is open (approved posts only). Everything else needs a session, and each function
-- checks the rest itself: a real account, age, blocks, moderators.
revoke all on function public.get_posts(text, text, text) from public;
revoke all on function public.set_birth(int, int) from public, anon;
revoke all on function public.judge_post(bigint, boolean, text, text, text) from public, anon;
revoke all on function public.create_post(text, smallint, text, text, text, text, text, text, text[]) from public, anon;
revoke all on function public.get_photos(bigint) from public, anon;
revoke all on function public.create_comment(bigint, text, text, text, text) from public, anon;
revoke all on function public.report_item(text, bigint, text, text, text) from public, anon;
revoke all on function public.delete_mine(text, bigint) from public, anon;
revoke all on function public.review_queue() from public, anon;
revoke all on function public.review_item(text, bigint, text, text) from public, anon;
revoke all on function public.ban_author(text, bigint, int, text) from public, anon;
grant execute on function public.get_posts(text, text, text) to anon, authenticated;
grant execute on function public.set_birth(int, int) to authenticated;
grant execute on function public.judge_post(bigint, boolean, text, text, text) to authenticated;
grant execute on function public.create_post(text, smallint, text, text, text, text, text, text, text[]) to authenticated;
grant execute on function public.get_photos(bigint) to authenticated;
grant execute on function public.create_comment(bigint, text, text, text, text) to authenticated;
grant execute on function public.report_item(text, bigint, text, text, text) to authenticated;
grant execute on function public.delete_mine(text, bigint) to authenticated;
grant execute on function public.review_queue() to authenticated;
grant execute on function public.review_item(text, bigint, text, text) to authenticated;
grant execute on function public.ban_author(text, bigint, int, text) to authenticated;

-- With auto_approve on, nothing should still be waiting from before it was switched on: let those go live too,
-- unless they hold something on the blocked list (slurs included), which are turned down.
do $$ begin
  if not verd_private.review_first() then
    update public.posts set status = case when verd_private.blocked(body) then 'rejected' else 'approved' end,
      reason = case when verd_private.blocked(body) then 'Mean or unsafe' end, reviewed_at = now() where status = 'pending';
    update public.comments set status = case when verd_private.blocked(body) then 'rejected' else 'approved' end,
      reason = case when verd_private.blocked(body) then 'Mean or unsafe' end, reviewed_at = now() where status = 'pending';
  end if;
  -- Anything already up that the list now catches (the slurs added on 2026-11-20) comes down.
  update public.posts set status = 'removed', reason = 'Mean or unsafe', reviewed_at = now() where status = 'approved' and verd_private.blocked(body);
  update public.comments set status = 'removed', reason = 'Mean or unsafe', reviewed_at = now() where status = 'approved' and verd_private.blocked(body);
end $$;

-- ---------- supabase/migrations/20261129000100_pacific_day.sql ----------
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

-- ---------- supabase/migrations/20261129000200_questions.sql ----------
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

-- ---------- supabase/migrations/20261129000300_people.sql ----------
-- People: @usernames, emoji pictures, who sees your answers, adding a friend, saying no to a request, removing a
-- friend, blocking, reporting a person, and limits on friend requests and @username searches.
--
-- A block works both ways: the friendship and any request between the two end, and neither can find, see or add
-- the other, in friend requests, friend lists, matches, @username searches, invite links, posts, comments and
-- photos. Everything here that takes a person takes their friend code, which the app has for everyone it shows.
-- Only find_user and username_check take an @username, and both are limited per hour, so nobody can test names
-- in bulk.

insert into public.app_config (key, value) values
  ('friend_requests_per_hour', 20),     -- new friend requests (to people who haven't added you) per person per hour
  ('lookups_per_hour', 60),             -- @username searches per hour, signed in with Google
  ('lookups_per_hour_anonymous', 10),   -- and without signing in
  ('username_checks_per_hour', 120),    -- "is this @username free?" checks while someone picks one
  ('people_reports_per_day', 10)        -- reports about people, per person per day
on conflict (key) do nothing;

-- ---------- Profiles ----------

-- The emoji someone can pick as their picture. The app shows the same list.
create or replace function verd_private.avatars() returns text[]
language sql immutable as $$
  select array['😀', '😎', '🤠', '🥳', '😺', '🐶', '🦊', '🐼', '🐸', '🐵', '🦁', '🐯', '🐨', '🐙', '🦄', '🐝', '🦋', '🐢', '🐬', '🌵',
               '🌻', '🌈', '⭐', '🔥', '⚡', '🌙', '🌞', '🍕', '🍩', '🍉', '🥑', '🎧', '🎮', '🏀', '⚽', '🛹', '🎸', '🚀', '💎', '🎨']
$$;

-- username: unique, 3 to 20 lowercase letters, numbers or _, with at least one letter. Only accounts signed in with
-- Google get one, so an @username always belongs to a real account.
alter table public.profiles add column if not exists username text
  check (username is null or (username ~ '^[a-z0-9_]{3,20}$' and username ~ '[a-z]'));
create unique index if not exists profiles_by_username on public.profiles (username) where username is not null;
alter table public.profiles add column if not exists avatar text check (avatar is null or avatar = any (verd_private.avatars()));
-- Who may see your answer to each question: your friends (the default) or only you. Strangers never can.
alter table public.profiles add column if not exists vote_visibility text not null default 'friends'
  check (vote_visibility in ('friends', 'me'));
-- Whether you can come up in other people's friend suggestions.
alter table public.profiles add column if not exists suggestable boolean not null default true;

-- ---------- Blocks, declines, reports ----------

create table if not exists public.blocks (
  blocker    uuid not null references auth.users (id) on delete cascade,
  blocked    uuid not null references auth.users (id) on delete cascade,
  shown      jsonb,   -- the username, picture and name the blocker could already see, for their list of blocks
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
create index if not exists blocks_by_blocked on public.blocks (blocked);

-- Someone said no to a friend request, or removed a friend. That person's requests stop showing for them, until
-- they add the person themselves.
create table if not exists public.friend_declines (
  user_id    uuid not null references auth.users (id) on delete cascade,   -- who said no
  from_user  uuid not null references auth.users (id) on delete cascade,   -- to whom
  created_at timestamptz not null default now(),
  primary key (user_id, from_user)
);

-- Reports about a person (posts and comments are reported with report_item). Moderators read them with
-- reported_people. One per reporter and person: a new one replaces the old.
create table if not exists public.user_reports (
  reporter   uuid not null references auth.users (id) on delete cascade,
  reported   uuid not null references auth.users (id) on delete cascade,
  reason     text check (reason is null or char_length(reason) between 1 and 200),
  created_at timestamptz not null default now(),
  primary key (reporter, reported),
  check (reporter <> reported)
);
create index if not exists user_reports_by_reported on public.user_reports (reported, created_at);

-- @username searches and checks in the last hour, so they can be limited.
create table if not exists verd_private.lookups (
  user_id uuid not null,
  kind    text not null,
  at      timestamptz not null default now()
);
create index if not exists lookups_by_user on verd_private.lookups (user_id, kind, at);
create index if not exists lookups_by_time on verd_private.lookups (at);

alter table public.blocks          enable row level security;
alter table public.friend_declines enable row level security;
alter table public.user_reports    enable row level security;
revoke all on public.blocks, public.friend_declines, public.user_reports from public, anon, authenticated;
revoke all on all tables in schema verd_private from public, anon, authenticated;

-- ---------- Helpers ----------

-- A username as typed: no @ in front, no spaces around it, lower case.
create or replace function verd_private.username_clean(n text) returns text
language sql immutable as $$ select lower(btrim(regexp_replace(coalesce(n, ''), '^\s*@', ''))) $$;

-- Why this (cleaned) username can't be had, or null when it can. Whether it's taken is checked separately.
create or replace function verd_private.username_problem(n text) returns text
language sql stable security definer set search_path = public as $$
  select case
    when n !~ '^[a-z0-9_]{3,20}$' or n !~ '[a-z]' then 'bad username'
    when n = any (array['verd', 'verdapp', 'verd_app', 'verd_official', 'verdofficial', 'verd_team', 'verdteam', 'team_verd',
                        'teamverd', 'verd_support', 'verdsupport', 'admin', 'administrator', 'mod', 'mods', 'moderator',
                        'moderators', 'support', 'help', 'official', 'team', 'staff', 'root', 'system', 'null', 'undefined',
                        'anonymous', 'someone', 'everyone', 'friends', 'settings', 'account', 'login', 'signin', 'signup',
                        'about', 'privacy', 'terms', 'api', 'www', 'app'])
      then 'username not allowed'
    when verd_private.blocked(n) or verd_private.blocked(replace(n, '_', ' ')) then 'blocked words'
  end
$$;

create or replace function verd_private.blocked_either(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.blocks k
                  where (k.blocker = a and k.blocked = b) or (k.blocker = b and k.blocked = a))
$$;

-- Mutual friends: each added the other's code, and neither blocked the other.
create or replace function verd_private.mutual(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select a is not null and b is not null and exists (
    select 1 from public.profiles pa, public.profiles pb
     where pa.id = a and pb.id = b
       and exists (select 1 from public.friend_adds f where f.user_id = a and f.code = pb.code)
       and exists (select 1 from public.friend_adds f where f.user_id = b and f.code = pa.code))
     and not verd_private.blocked_either(a, b)
$$;

-- Everyone who is mutual friends with uid.
create or replace function verd_private.friends_of(uid uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  select x.id
    from public.profiles me
    join public.friend_adds mine on mine.user_id = me.id
    join public.profiles x on x.code = mine.code
   where me.id = uid and x.id <> uid
     and exists (select 1 from public.friend_adds back where back.user_id = x.id and back.code = me.code)
     and not verd_private.blocked_either(uid, x.id)
$$;

-- How many friends two people have in common.
create or replace function verd_private.mutual_count(a uuid, b uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int
    from (select f from verd_private.friends_of(a) f intersect select f from verd_private.friends_of(b) f) s
   where s.f <> a and s.f <> b
$$;

-- The person with this friend code, or null.
create or replace function verd_private.by_code(c text) returns uuid
language sql stable security definer set search_path = public as $$
  select p.id from public.profiles p where p.code = upper(btrim(coalesce(c, '')))
$$;

-- Count one search or check of this kind for uid, or refuse when the last hour already had per_hour of them.
create or replace function verd_private.spend_lookup(uid uuid, k text, per_hour int) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  delete from verd_private.lookups l where l.at < now() - interval '1 hour';
  if (select count(*) from verd_private.lookups l where l.user_id = uid and l.kind = k) >= per_hour then
    raise exception 'that is enough searches for now' using errcode = '22023';
  end if;
  insert into verd_private.lookups (user_id, kind) values (uid, k);
end $$;

-- May this viewer see this post in their feed? Approved, for their place or a mutual friend, not hidden,
-- not reported by them, its writer isn't blocked from posting, and neither of them blocked the other. A photo post also needs photos switched on and a viewer
-- who is signed in (not anonymous) and 13 or older, and one report hides it until the moderator looks.
create or replace function verd_private.sees(p public.posts, uid uuid, k_cc text, k_st text, k_ci text) returns boolean
language sql stable security definer set search_path = public as $$
  select p.status = 'approved'
     and not verd_private.hidden('post', p.id, p.kept_at)
     and not verd_private.banned(p.user_id)
     and not verd_private.blocked_either(p.user_id, uid)
     and not exists (select 1 from public.reports r where r.kind = 'post' and r.item_id = p.id and r.user_id = uid)
     and (p.photos = 0
          or (verd_private.photos_on() and verd_private.real(uid) and verd_private.age_ok(uid)
              and not exists (select 1 from public.reports r
                               where r.kind = 'post' and r.item_id = p.id and (p.kept_at is null or r.created_at > p.kept_at))))
     and case p.scope
           when 'world'   then true
           when 'country' then p.country = k_cc
           when 'state'   then p.country = k_cc and p.state = k_st
           when 'city'    then p.country = k_cc and p.state = k_st and p.city = k_ci
           when 'friends' then verd_private.mutual(p.user_id, uid)
           else false
         end
$$;

revoke all on all functions in schema verd_private from public, anon, authenticated;

-- ---------- Usernames, pictures, privacy ----------

-- Whether a username is free, for the check while someone picks one. If not: why, and up to 3 free ones like it.
create or replace function public.username_check(n text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  uname text := verd_private.username_clean(n);
  why   text;
  base  text;
  c     text;
  free  text[] := '{}';
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if not verd_private.real(uid) then
    raise exception 'sign in with Google first' using errcode = '42501';
  end if;
  perform verd_private.spend_lookup(uid, 'check', coalesce(verd_private.cfg('username_checks_per_hour'), 120));
  why := verd_private.username_problem(uname);
  if why is null and exists (select 1 from public.profiles p where p.username = uname and p.id <> uid) then
    why := 'username taken';
  end if;
  if why is null then
    return jsonb_build_object('name', uname, 'ok', true, 'why', null, 'suggestions', '[]'::jsonb);
  end if;
  base := left(regexp_replace(uname, '[^a-z0-9_]', '', 'g'), 16);
  if why in ('username taken', 'username not allowed') and base ~ '[a-z]' and char_length(base) >= 2 then
    foreach c in array array[base || (10 + floor(random() * 90))::int, base || '_' || (100 + floor(random() * 900))::int,
                             base || '_' || (10 + floor(random() * 90))::int, base || (100 + floor(random() * 900))::int,
                             'the_' || base, base || '_hq'] loop
      exit when coalesce(array_length(free, 1), 0) = 3;
      if verd_private.username_problem(c) is null and not exists (select 1 from public.profiles p where p.username = c) then
        free := free || c;
      end if;
    end loop;
  end if;
  return jsonb_build_object('name', uname, 'ok', false, 'why', why, 'suggestions', to_jsonb(free));
end $$;

-- Claim or change your @username. Needs an account signed in with Google. Errors, in plain words for the app:
-- bad username, username not allowed, blocked words, username taken.
create or replace function public.set_username(n text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  uname text := verd_private.username_clean(n);
  why   text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if not verd_private.real(uid) then
    raise exception 'sign in with Google first' using errcode = '42501';
  end if;
  why := verd_private.username_problem(uname);
  if why is not null then
    raise exception '%', why using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  begin
    update public.profiles set username = uname where id = uid;
  exception when unique_violation then
    raise exception 'username taken' using errcode = '22023';
  end;
  return uname;
end $$;

-- Your picture: one of the emoji in the list, or null for none.
create or replace function public.set_avatar(a text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if a is not null and not (a = any (verd_private.avatars())) then
    raise exception 'bad avatar' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  update public.profiles set avatar = a where id = uid;
  return a;
end $$;

-- Who sees your answers ('friends' or 'me') and whether you can come up in friend suggestions. Leaving one out
-- keeps it as it is.
create or replace function public.set_privacy(who_sees text default null, in_suggestions boolean default null)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  p   public.profiles;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if who_sees is not null and who_sees not in ('friends', 'me') then
    raise exception 'bad setting' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  update public.profiles x
     set vote_visibility = coalesce(who_sees, x.vote_visibility), suggestable = coalesce(in_suggestions, x.suggestable)
   where x.id = uid
  returning * into p;
  return jsonb_build_object('who_sees', p.vote_visibility, 'in_suggestions', p.suggestable);
end $$;

-- Moderators only: take away an @username that isn't OK, by code. Its owner can pick a new one.
create or replace function public.clear_username(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
begin
  if not verd_private.is_mod(auth.uid()) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  update public.profiles p set username = null where p.code = upper(btrim(coalesce(c, '')));
  if not found then
    raise exception 'no such person' using errcode = '22023';
  end if;
  return 'cleared';
end $$;

-- ---------- Finding and adding friends ----------

-- Find someone by their exact @username: no partial matches and no browsing, a few searches an hour. Never
-- yourself, and nobody with a block between you (they look like nobody has the name). Comes back with their code,
-- username and picture, how many friends you share, whether you're friends already or a request is waiting either
-- way, and their name only if you're friends or they added you (the same rule as everywhere else).
create or replace function public.find_user(n text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  uname text := verd_private.username_clean(n);
  mine  text;
  p     public.profiles;
  they  boolean;
  fr    boolean;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  perform verd_private.spend_lookup(uid, 'find',
    case when verd_private.real(uid) then coalesce(verd_private.cfg('lookups_per_hour'), 60)
         else coalesce(verd_private.cfg('lookups_per_hour_anonymous'), 10) end);
  mine := verd_private.ensure_profile(uid);
  select * into p from public.profiles x where x.username = uname and x.id <> uid;
  if not found or verd_private.blocked_either(uid, p.id) then
    return null;
  end if;
  they := exists (select 1 from public.friend_adds f where f.user_id = p.id and f.code = mine);
  fr := verd_private.mutual(uid, p.id);
  return jsonb_build_object(
    'code', p.code, 'username', p.username, 'avatar', p.avatar,
    'name', case when fr or they then p.name end,
    'mutual_friends', verd_private.mutual_count(uid, p.id),
    'friends', fr,
    'you_asked', exists (select 1 from public.friend_adds f where f.user_id = uid and f.code = p.code),
    'they_asked', they);
end $$;

-- Add one friend by code: a friend request, or a yes to theirs. Comes back with status 'friends' (you'd both added
-- each other) or 'requested'. New requests are limited per hour and paused while an account is blocked from
-- posting; saying yes to a request never is. Adding someone takes back an earlier no to them.
create or replace function public.add_friend(c text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  them   uuid := verd_private.by_code(c);
  mine   text;
  yes    boolean;
  recent int;
  p      public.profiles;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  mine := verd_private.ensure_profile(uid);
  if them is null or them = uid or verd_private.blocked_either(uid, them) then
    raise exception 'no such person' using errcode = '22023';
  end if;
  select * into p from public.profiles x where x.id = them;
  yes := exists (select 1 from public.friend_adds f where f.user_id = them and f.code = mine);
  if not exists (select 1 from public.friend_adds f where f.user_id = uid and f.code = p.code) then
    if (select count(*) from public.friend_adds f where f.user_id = uid) >= 50 then
      raise exception 'your friend list is full' using errcode = '22023';
    end if;
    if not yes then
      if verd_private.banned(uid) then
        raise exception 'friend requests are paused for this account' using errcode = '42501';
      end if;
      select count(*) into recent from public.friend_adds f
       where f.user_id = uid and f.added_at > now() - interval '1 hour'
         and not exists (select 1 from public.profiles x join public.friend_adds back on back.user_id = x.id and back.code = mine
                          where x.code = f.code);
      if recent >= coalesce(verd_private.cfg('friend_requests_per_hour'), 20) then
        raise exception 'that is enough friend requests for now' using errcode = '22023';
      end if;
    end if;
    insert into public.friend_adds (user_id, code) values (uid, p.code) on conflict do nothing;
  end if;
  delete from public.friend_declines d where d.user_id = uid and d.from_user = them;
  return jsonb_build_object('code', p.code, 'username', p.username, 'avatar', p.avatar,
                            'name', case when yes then p.name end,
                            'status', case when yes then 'friends' else 'requested' end);
end $$;

-- Your friend list, as the app has it. It replaces what was saved, so removing someone here ends the match for
-- both of you. Up to 50 codes; your own code, malformed ones and anyone with a block between you are skipped. New
-- requests beyond the hourly limit (or any, while the account is blocked from posting) are left out this time and
-- go in on a later save; yeses to requests always go in. Returns how many codes are saved.
create or replace function public.set_friends(codes text[])
returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  mine   text;
  wanted text[];
  fresh  text[];
  room   int;
  k      int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  mine := verd_private.ensure_profile(uid);
  select coalesce(array_agg(distinct upper(c)), '{}') into wanted
    from unnest((coalesce(codes, '{}'::text[]))[1:50]) as c
   where upper(c) ~ '^[A-Z2-9]{6}$' and upper(c) <> mine
     and not exists (select 1 from public.profiles p where p.code = upper(c) and verd_private.blocked_either(uid, p.id));
  -- Codes still on the list keep the time they were first added, so a friend request stays in its place.
  delete from public.friend_adds f where f.user_id = uid and f.code <> all (wanted);
  select coalesce(array_agg(c order by c), '{}') into fresh
    from unnest(wanted) as c
   where not exists (select 1 from public.friend_adds f where f.user_id = uid and f.code = c)
     and not exists (select 1 from public.profiles p join public.friend_adds back on back.user_id = p.id and back.code = mine
                      where p.code = c);
  if cardinality(fresh) > 0 then
    if verd_private.banned(uid) then
      room := 0;
    else
      select greatest(0, coalesce(verd_private.cfg('friend_requests_per_hour'), 20) - count(*)) into room
        from public.friend_adds f
       where f.user_id = uid and f.added_at > now() - interval '1 hour'
         and not exists (select 1 from public.profiles p join public.friend_adds back on back.user_id = p.id and back.code = mine
                          where p.code = f.code);
    end if;
    if cardinality(fresh) > room then
      wanted := array(select c from unnest(wanted) as c where c <> all (fresh[room + 1:]));
    end if;
  end if;
  insert into public.friend_adds (user_id, code) select uid, c from unnest(wanted) as c
  on conflict (user_id, code) do nothing;
  delete from public.friend_declines d
   where d.user_id = uid and d.from_user in (select p.id from public.profiles p where p.code = any (wanted));
  select count(*) into k from public.friend_adds f where f.user_id = uid;
  return k;
end $$;

-- Friend requests: people who added your code that you haven't added back, newest first (the last 60 days, at most
-- 20). Never anyone with a block between you, and never someone you said no to or removed (until you add them
-- yourself). Accepting is add_friend (or adding their code to your list with set_friends); saying no is
-- decline_friend. invited: they joined from your invite link, so the app adds them back without asking.
drop function if exists public.friend_requests();
create or replace function public.friend_requests()
returns table (code text, t bigint, invited boolean, name text, username text, avatar text)
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  mine text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select pr.code into mine from public.profiles pr where pr.id = uid;
  if mine is null then
    return;
  end if;
  return query
    select p.code, verd_private.ms(f.added_at),
           exists (select 1 from public.invite_joins j where j.inviter = uid and j.joiner = p.id),
           p.name, p.username, p.avatar
      from public.friend_adds f
      join public.profiles p on p.id = f.user_id
     where f.code = mine and p.id <> uid and f.added_at > now() - interval '60 days'
       and not exists (select 1 from public.friend_adds back where back.user_id = uid and back.code = p.code)
       and not verd_private.blocked_either(uid, p.id)
       and not exists (select 1 from public.friend_declines d where d.user_id = uid and d.from_user = p.id)
     order by f.added_at desc
     limit 20;
end $$;

-- How often you agree with friends, by their codes. Only friends who added you too get a row (shared = 0 when you
-- have no past answers in common yet), never across a block. Past days only (today stays private), agreement only
-- once you share enough answers. Never anyone's actual answers: friends_votes shows those, when they allow it.
-- name, username, avatar: the friend's, now that you've both added each other.
drop function if exists public.friend_match(text[]);
create or replace function public.friend_match(codes text[])
returns table (code text, shared int, agree int, name text, username text, avatar text)
language plpgsql stable security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  minimum int := verd_private.cfg('min_friend_overlap');
  mine    text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select pr.code into mine from public.profiles pr where pr.id = uid;
  return query
    select p.code,
           count(m.day)::int,
           case when count(m.day) >= minimum then (count(*) filter (where f.choice = m.choice))::int end,
           p.name, p.username, p.avatar
      from public.profiles p
      join public.friend_adds i_added    on i_added.user_id = uid and i_added.code = p.code
      join public.friend_adds they_added on they_added.user_id = p.id and they_added.code = mine
      left join public.votes f on f.user_id = p.id and f.day < verd_private.today()
      left join public.votes m on m.user_id = uid and m.day = f.day
     where p.code = any (codes[1:50])
       and p.id <> uid
       and not verd_private.blocked_either(uid, p.id)
     group by p.code, p.name, p.username, p.avatar;
end $$;

-- Join from an invite link: you add the inviter, and the inviter's app adds you back by itself (friend_requests
-- says invited). Returns the inviter's code, name, username and picture, or own: true for your own link. A link
-- from someone with a block between you works like an expired one.
create or replace function public.accept_invite(tok text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  inviter uuid;
  theirs  text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select i.user_id into inviter from public.invites i
   where i.token = lower(coalesce(tok, '')) and i.created_at > now() - interval '14 days';
  if inviter is null or verd_private.blocked_either(uid, inviter) then
    raise exception 'invite expired' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  theirs := verd_private.ensure_profile(inviter);
  if inviter = uid then
    return jsonb_build_object('own', true, 'code', theirs);
  end if;
  if (select count(*) from public.friend_adds f where f.user_id = uid) < 50 then
    insert into public.friend_adds (user_id, code) values (uid, theirs) on conflict do nothing;
  end if;
  delete from public.friend_declines d where d.user_id = uid and d.from_user = inviter;
  insert into public.invite_joins (inviter, joiner) values (inviter, uid) on conflict do nothing;
  return (select jsonb_build_object('code', theirs, 'name', pr.name, 'username', pr.username, 'avatar', pr.avatar)
            from public.profiles pr where pr.id = inviter);
end $$;

-- Say no to a friend request, by code. Their requests stop showing for you, until you add them yourself.
create or replace function public.decline_friend(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if them is null or them = uid then
    raise exception 'no such person' using errcode = '22023';
  end if;
  insert into public.friend_declines (user_id, from_user) values (uid, them) on conflict do nothing;
  delete from public.invite_joins j where j.inviter = uid and j.joiner = them;
  return 'declined';
end $$;

-- Remove a friend, by code: the friendship ends for both of you, and their requests stop showing for you until you
-- add them again yourself.
create or replace function public.remove_friend(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
  mine text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if them is null or them = uid then
    raise exception 'no such person' using errcode = '22023';
  end if;
  mine := verd_private.ensure_profile(uid);
  delete from public.friend_adds f
   where (f.user_id = uid and f.code = upper(btrim(c))) or (f.user_id = them and f.code = mine);
  delete from public.invite_joins j where (j.inviter = uid and j.joiner = them) or (j.inviter = them and j.joiner = uid);
  insert into public.friend_declines (user_id, from_user) values (uid, them) on conflict do nothing;
  return 'removed';
end $$;

-- ---------- Blocking and reporting ----------

-- Block someone, by code. Ends any friendship and request between you, and from then on neither of you can find,
-- see or add the other. The list of blocks keeps only what you could already see of them.
create or replace function public.block_user(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
  mine text;
  seen jsonb;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if them is null or them = uid then
    raise exception 'no such person' using errcode = '22023';
  end if;
  mine := verd_private.ensure_profile(uid);
  if verd_private.mutual(uid, them) or exists (select 1 from public.friend_adds f where f.user_id = them and f.code = mine) then
    select jsonb_build_object('username', p.username, 'avatar', p.avatar, 'name', p.name) into seen
      from public.profiles p where p.id = them;
  end if;
  insert into public.blocks (blocker, blocked, shown) values (uid, them, seen)
  on conflict (blocker, blocked) do update set shown = coalesce(public.blocks.shown, excluded.shown);
  delete from public.friend_adds f
   where (f.user_id = uid and f.code = upper(btrim(c))) or (f.user_id = them and f.code = mine);
  delete from public.invite_joins j where (j.inviter = uid and j.joiner = them) or (j.inviter = them and j.joiner = uid);
  return 'blocked';
end $$;

-- Unblock, by code (from my_blocks). It doesn't make you friends again.
create or replace function public.unblock_user(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  delete from public.blocks k where k.blocker = uid and k.blocked = verd_private.by_code(c);
  return 'unblocked';
end $$;

-- The people you blocked, newest first, so you can unblock them: their code, when, and the username, picture and
-- name you could see when you blocked them (null when you couldn't).
create or replace function public.my_blocks()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('code', p.code, 't', verd_private.ms(k.created_at),
                                                       'username', k.shown ->> 'username', 'avatar', k.shown ->> 'avatar',
                                                       'name', k.shown ->> 'name') order by k.created_at desc)
                     from public.blocks k join public.profiles p on p.id = k.blocked
                    where k.blocker = uid), '[]'::jsonb);
end $$;

-- Report a person, by code, with an optional reason. A new report about the same person replaces your old one.
-- A few a day. Moderators see them in reported_people.
create or replace function public.report_user(c text, why text default null)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
  r    text := nullif(left(btrim(coalesce(why, '')), 200), '');
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if them is null or them = uid then
    raise exception 'no such person' using errcode = '22023';
  end if;
  if verd_private.blocked(r) then
    r := null;   -- the report still counts; the words aren't kept
  end if;
  if (select count(*) from public.user_reports u where u.reporter = uid and u.created_at > now() - interval '1 day')
     >= coalesce(verd_private.cfg('people_reports_per_day'), 10) then
    raise exception 'that is enough reports for today' using errcode = '22023';
  end if;
  insert into public.user_reports (reporter, reported, reason) values (uid, them, r)
  on conflict (reporter, reported) do update set reason = excluded.reason, created_at = now();
  return 'reported';
end $$;

-- Moderators only: people reported in the last 30 days, most reported first. Their code, username and picture, how
-- many people reported them, the latest reasons, how much of theirs was approved and turned down, and whether
-- they're blocked from posting. Never a name, an email or who reported them.
create or replace function public.reported_people()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not verd_private.is_mod(auth.uid()) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(x.j order by x.k desc, x.latest desc)
      from (select count(*) as k, max(u.created_at) as latest,
                   jsonb_build_object('code', p.code, 'username', p.username, 'avatar', p.avatar, 'reports', count(*),
                                      'reasons', (select coalesce(jsonb_agg(z.reason), '[]'::jsonb)
                                                    from (select u2.reason from public.user_reports u2
                                                           where u2.reported = p.id and u2.reason is not null
                                                             and u2.created_at > now() - interval '30 days'
                                                           order by u2.created_at desc limit 5) z),
                                      'track', verd_private.track(p.id),
                                      'blocked', verd_private.banned(p.id),
                                      't', verd_private.ms(max(u.created_at))) as j
              from public.user_reports u join public.profiles p on p.id = u.reported
             where u.created_at > now() - interval '30 days'
             group by p.id, p.code, p.username, p.avatar) x), '[]'::jsonb);
end $$;

-- Moderators only: stop a reported person posting, commenting and sending friend requests, by code, for some days
-- or until a moderator deletes their row in bans. Everything of theirs still waiting for review is turned down.
create or replace function public.ban_person(c text, for_days int default null, why text default null)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  them uuid := verd_private.by_code(c);
  r    text := nullif(left(btrim(coalesce(why, '')), 80), '');
begin
  if not verd_private.is_mod(uid) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  if them is null then
    raise exception 'no such person' using errcode = '22023';
  end if;
  if verd_private.is_mod(them) then
    raise exception 'moderators cannot be blocked here' using errcode = '22023';
  end if;
  insert into public.bans (user_id, until, reason, by_user)
  values (them, case when for_days > 0 then now() + make_interval(days => for_days) end, r, uid)
  on conflict (user_id) do update set until = excluded.until, reason = excluded.reason, by_user = excluded.by_user, created_at = now();
  update public.posts x set status = 'rejected', reason = coalesce(r, 'Blocked by a moderator'), reviewed_at = now(), reviewed_by = uid
   where x.user_id = them and x.status = 'pending';
  update public.comments x set status = 'rejected', reason = coalesce(r, 'Blocked by a moderator'), reviewed_at = now(), reviewed_by = uid
   where x.user_id = them and x.status = 'pending';
  return 'blocked';
end $$;

-- ---------- Your profile ----------

-- Your friend code (made on first use), and what your account may do: real = signed in with a real account, not
-- anonymous; age_given / age_ok = month and year given, 13 or older; open = posting is open; editor = may queue
-- questions. public_wait: minutes between your public posts (every, from your answer streak), seconds until the
-- next one can go (next), and the rule behind it (step off per streak day, down to min). Then your @username,
-- picture, who sees your answers, whether you can come up in suggestions, and your answer streak, counted here
-- from this account's answers, so every phone shows the same.
create or replace function public.my_profile()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  wait int;
  p    public.profiles;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  wait := verd_private.public_wait(uid);
  perform verd_private.ensure_profile(uid);
  select * into p from public.profiles x where x.id = uid;
  return jsonb_build_object(
    'code', p.code,
    'real', verd_private.real(uid),
    'age_given', p.born is not null,
    'age_ok', verd_private.age_ok(uid),
    'moderator', verd_private.is_mod(uid),
    'editor', verd_private.is_editor(uid),
    'blocked', verd_private.banned(uid),
    'open', verd_private.posting_open(),
    'public_wait', jsonb_build_object('every', wait, 'next', verd_private.public_next(uid, wait),
                                      'step', coalesce(verd_private.cfg('public_wait_step'), 5),
                                      'min', coalesce(verd_private.cfg('public_wait_min'), 5)),
    'username', p.username,
    'avatar', p.avatar,
    'who_sees', p.vote_visibility,
    'in_suggestions', p.suggestable,
    'streak', verd_private.streak(uid));
end $$;

-- The feed's posts for this viewer and place: approved ones they may see, plus their own, from the last
-- 14 days, newest first. The split comes back only for your own posts and ones you've judged; before that,
-- only how many judged and whether it's close. Comments: approved ones, plus your own. Nothing from anyone
-- with a block between them and the viewer.
create or replace function public.get_posts(cc text default null, st text default null, ci text default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  k_cc text := verd_private.country(cc);
  k_st text := verd_private.place(st);
  k_ci text := verd_private.place(ci);
  list jsonb;
begin
  with shown as (
    select p.* from public.posts p
     where p.created_at > now() - interval '14 days'
       and (p.user_id = uid or verd_private.sees(p, uid, k_cc, k_st, k_ci))
     order by p.created_at desc
     limit 60
  ), tally as (
    select s.id,
           count(pv.v) filter (where pv.v = 1)::int  as yes,
           count(pv.v) filter (where pv.v = -1)::int as no,
           (select x.v from public.post_votes x where x.post_id = s.id and x.user_id = uid) as mine
      from shown s left join public.post_votes pv on pv.post_id = s.id
     group by s.id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id, 'body', s.body, 'color', s.color, 'scope', s.scope, 'country', s.country, 'a', s.opt_a, 'b', s.opt_b,
           'photos', s.photos,
           't', verd_private.ms(s.created_at),
           'mine', s.user_id is not distinct from uid,
           'status', case when s.user_id = uid then s.status end,
           'reason', case when s.user_id = uid then s.reason end,
           'code', case when s.scope = 'friends' and s.user_id is distinct from uid
                        then (select pr.code from public.profiles pr where pr.id = s.user_id) end,
           'my_vote', t.mine,
           'total', t.yes + t.no,
           'yes', case when s.user_id = uid or t.mine is not null then t.yes end,
           'no',  case when s.user_id = uid or t.mine is not null then t.no end,
           'close', t.yes + t.no >= 4 and abs(t.yes * 100.0 / nullif(t.yes + t.no, 0) - 50) <= 10,
           'comments', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'id', c.id, 'body', c.body, 'side', c.side, 't', verd_private.ms(c.created_at),
                      'mine', c.user_id is not distinct from uid,
                      'status', case when c.user_id = uid then c.status end,
                      'code', case when c.user_id is distinct from uid and verd_private.mutual(c.user_id, uid)
                                   then (select pr.code from public.profiles pr where pr.id = c.user_id) end)
                    order by c.created_at), '[]'::jsonb)
               from public.comments c
              where c.post_id = s.id
                and (c.user_id = uid
                     or (c.status = 'approved'
                         and not verd_private.hidden('comment', c.id, c.kept_at)
                         and not verd_private.banned(c.user_id)
                         and not verd_private.blocked_either(c.user_id, uid)
                         and not exists (select 1 from public.reports r
                                          where r.kind = 'comment' and r.item_id = c.id and r.user_id = uid))))
         ) order by s.created_at desc), '[]'::jsonb)
    into list
    from shown s join tally t on t.id = s.id;
  return jsonb_build_object('open', verd_private.posting_open(), 'review_first', verd_private.review_first(),
                            'photos_on', verd_private.photos_on(), 'posts', list);
end $$;

revoke all on function public.username_check(text) from public, anon;
revoke all on function public.set_username(text) from public, anon;
revoke all on function public.set_avatar(text) from public, anon;
revoke all on function public.set_privacy(text, boolean) from public, anon;
revoke all on function public.clear_username(text) from public, anon;
revoke all on function public.find_user(text) from public, anon;
revoke all on function public.add_friend(text) from public, anon;
revoke all on function public.set_friends(text[]) from public, anon;
revoke all on function public.friend_requests() from public, anon;
revoke all on function public.friend_match(text[]) from public, anon;
revoke all on function public.accept_invite(text) from public, anon;
revoke all on function public.decline_friend(text) from public, anon;
revoke all on function public.remove_friend(text) from public, anon;
revoke all on function public.block_user(text) from public, anon;
revoke all on function public.unblock_user(text) from public, anon;
revoke all on function public.my_blocks() from public, anon;
revoke all on function public.report_user(text, text) from public, anon;
revoke all on function public.reported_people() from public, anon;
revoke all on function public.ban_person(text, int, text) from public, anon;
revoke all on function public.my_profile() from public, anon;
revoke all on function public.get_posts(text, text, text) from public;
grant execute on function public.username_check(text) to authenticated;
grant execute on function public.set_username(text) to authenticated;
grant execute on function public.set_avatar(text) to authenticated;
grant execute on function public.set_privacy(text, boolean) to authenticated;
grant execute on function public.clear_username(text) to authenticated;
grant execute on function public.find_user(text) to authenticated;
grant execute on function public.add_friend(text) to authenticated;
grant execute on function public.set_friends(text[]) to authenticated;
grant execute on function public.friend_requests() to authenticated;
grant execute on function public.friend_match(text[]) to authenticated;
grant execute on function public.accept_invite(text) to authenticated;
grant execute on function public.decline_friend(text) to authenticated;
grant execute on function public.remove_friend(text) to authenticated;
grant execute on function public.block_user(text) to authenticated;
grant execute on function public.unblock_user(text) to authenticated;
grant execute on function public.my_blocks() to authenticated;
grant execute on function public.report_user(text, text) to authenticated;
grant execute on function public.reported_people() to authenticated;
grant execute on function public.ban_person(text, int, text) to authenticated;
grant execute on function public.my_profile() to authenticated;
grant execute on function public.get_posts(text, text, text) to anon, authenticated;

-- ---------- supabase/migrations/20261129000400_friends_votes.sql ----------
-- What your friends answered. Only mutual friends (each added the other, no block), and only for today once you
-- have answered it yourself, or for a day that is over. A friend who set "only me" shows as answered, never what.

create or replace function public.friends_votes(d date default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  t    date := verd_private.today();
  k    date := coalesce(d, t);
  mine smallint;
  open boolean;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if k > t then
    raise exception 'that question is not out yet' using errcode = '22023';
  end if;
  select v.choice into mine from public.votes v where v.day = k and v.user_id = uid;
  open := k < t or mine is not null;
  -- day; mine: your answer; open: whether answers show yet. friends: every friend, with whether they answered,
  -- their answer (c) when open and they share it, and private when they set "only me". Answered ones first.
  return jsonb_build_object(
    'day', k,
    'mine', mine,
    'open', open,
    'friends', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', p.code, 'username', p.username, 'avatar', p.avatar, 'name', p.name,
               'answered', v.user_id is not null,
               'private', p.vote_visibility = 'me',
               'c', case when open and p.vote_visibility = 'friends' then v.choice end)
             order by v.user_id is null, p.name nulls last, p.code)
        from verd_private.friends_of(uid) f
        join public.profiles p on p.id = f
        left join public.votes v on v.day = k and v.user_id = p.id), '[]'::jsonb));
end $$;

revoke all on function public.friends_votes(date) from public, anon;
grant execute on function public.friends_votes(date) to authenticated;

-- ---------- supabase/migrations/20261129000500_live_counts.sql ----------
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

-- ---------- supabase/migrations/20261129000600_delete_account.sql ----------
-- Deleting your account, for real: the sign-in itself and everything that hangs off it (answers, friends, invites,
-- posts, comments, judgments, reports, blocks, settings) goes, through the cascades on auth.users. Your friend code
-- is taken off everyone's friend lists too, so a future account that happens to get the same code inherits nothing.
-- The app asks first and signs out after. Results for past days lose these answers, as promised.

create or replace function public.delete_account(sure boolean default false)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  mine text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if sure is not true then
    raise exception 'confirm first' using errcode = '22023';
  end if;
  select p.code into mine from public.profiles p where p.id = uid;
  if mine is not null then
    delete from public.friend_adds f where f.code = mine;
  end if;
  delete from verd_private.lookups l where l.user_id = uid;
  delete from auth.users u where u.id = uid;
  return 'deleted';
end $$;

revoke all on function public.delete_account(boolean) from public, anon;
grant execute on function public.delete_account(boolean) to authenticated;

-- ---------- supabase/migrations/20261130000100_next_topic.sql ----------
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

-- ---------- supabase/migrations/20261130000200_friends_list.sql ----------
-- The friends screens, from the database. Until now the app kept your friend list on the phone and sent all of it
-- with set_friends, so a second phone with an older list could undo a friend added on the first, and a new phone
-- started with nobody. Now the database is the list: the app adds with add_friend, removes with remove_friend and
-- reads everything back with my_friends, so every phone you sign in on shows the same friends. set_friends stays
-- for apps that still send their list.

-- Everything the Friends screens show, in one call:
-- friends: mutual friends (each added the other, no block). Their code, @username, picture and name, how many past
--   questions you both answered (shared) and how many alike (agree, only once shared reaches min_friend_overlap, and
--   never for someone who keeps their answers to themselves: 0% or 100% would give their picks away), whether they
--   answered today (never what: friends_votes shows that, when they share it), whether they keep their answers to
--   themselves (private), and how many friends you have in common.
-- sent: people you added who haven't added you back, newest first. Their code, @username and picture: what adding
--   them showed you already, and whether you joined from their invite link (their app adds you back by itself
--   next time it opens). Never a name, and never whether they said no.
-- requests: the people friend_requests lists, with how many friends you have in common.
-- suggestions: friends of at least 2 of your friends, most friends in common first, at most 10. Only people with an
--   @username who haven't stepped out of suggestions, and never anyone you're connected to already, said no to or
--   removed, anyone with a block either way, or anyone blocked from posting. Only their @username, picture and how
--   many friends you share: never who those friends are, and never a name.
-- blocked: how many people you blocked (my_blocks lists them).
create or replace function public.my_friends()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  t       date := verd_private.today();
  minimum int := verd_private.cfg('min_friend_overlap');
  mine    text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select pr.code into mine from public.profiles pr where pr.id = uid;
  if mine is null then
    return jsonb_build_object('friends', '[]'::jsonb, 'sent', '[]'::jsonb, 'requests', '[]'::jsonb, 'suggestions', '[]'::jsonb, 'blocked', 0);
  end if;
  return jsonb_build_object(
    'friends', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', p.code, 'username', p.username, 'avatar', p.avatar, 'name', p.name,
               'shared', m.shared, 'agree', case when m.shared >= minimum and p.vote_visibility = 'friends' then m.agree end,
               'answered', exists (select 1 from public.votes v where v.user_id = p.id and v.day = t),
               'private', p.vote_visibility = 'me',
               'mutual_friends', verd_private.mutual_count(uid, p.id))
             order by lower(coalesce(p.name, p.username, p.code)), p.code)
        from verd_private.friends_of(uid) f
        join public.profiles p on p.id = f
        cross join lateral (
          select count(*)::int as shared, (count(*) filter (where fv.choice = mv.choice))::int as agree
            from public.votes fv
            join public.votes mv on mv.user_id = uid and mv.day = fv.day
           where fv.user_id = p.id and fv.day < t) m), '[]'::jsonb),
    'sent', coalesce((
      select jsonb_agg(jsonb_build_object('code', p.code, 'username', p.username, 'avatar', p.avatar, 't', verd_private.ms(f.added_at),
                                          'invited', exists (select 1 from public.invite_joins j where j.inviter = p.id and j.joiner = uid))
             order by f.added_at desc, p.code)
        from public.friend_adds f
        join public.profiles p on p.code = f.code
       where f.user_id = uid and p.id <> uid
         and not exists (select 1 from public.friend_adds back where back.user_id = p.id and back.code = mine)
         and not verd_private.blocked_either(uid, p.id)), '[]'::jsonb),
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object('code', r.code, 't', r.t, 'invited', r.invited, 'name', r.name, 'username', r.username,
                                          'avatar', r.avatar, 'mutual_friends', verd_private.mutual_count(uid, verd_private.by_code(r.code)))
             order by r.t desc, r.code)
        from public.friend_requests() r), '[]'::jsonb),
    'suggestions', coalesce((
      select jsonb_agg(jsonb_build_object('code', z.code, 'username', z.username, 'avatar', z.avatar, 'mutual_friends', z.k)
             order by z.k desc, z.username)
        from (select p.code, p.username, p.avatar, s.k
                from (select y as who, count(*)::int as k
                        from verd_private.friends_of(uid) mf, lateral verd_private.friends_of(mf) y
                       where y <> uid
                       group by y) s
                join public.profiles p on p.id = s.who
               where s.k >= 2 and p.username is not null and p.suggestable
                 and not verd_private.banned(p.id)
                 and not verd_private.blocked_either(uid, p.id)
                 and not exists (select 1 from public.friend_adds a
                                  where (a.user_id = uid and a.code = p.code) or (a.user_id = p.id and a.code = mine))
                 and not exists (select 1 from public.friend_declines d where d.user_id = uid and d.from_user = p.id)
               order by s.k desc, p.username
               limit 10) z), '[]'::jsonb),
    'blocked', (select count(*)::int from public.blocks k where k.blocker = uid));
end $$;

-- Remove a friend, or take back a friend request you sent, by code. A friendship ends for both of you, and their
-- requests stop showing for you until you add them again yourself. Taking back a request they never answered
-- leaves their own requests to you alone, so a mistaken tap costs nothing later.
create or replace function public.remove_friend(c text)
returns text
language plpgsql volatile security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  them   uuid := verd_private.by_code(c);
  mine   text;
  theirs boolean;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if them is null or them = uid then
    raise exception 'no such person' using errcode = '22023';
  end if;
  mine := verd_private.ensure_profile(uid);
  theirs := exists (select 1 from public.friend_adds f where f.user_id = them and f.code = mine);
  delete from public.friend_adds f
   where (f.user_id = uid and f.code = upper(btrim(c))) or (f.user_id = them and f.code = mine);
  delete from public.invite_joins j where (j.inviter = uid and j.joiner = them) or (j.inviter = them and j.joiner = uid);
  if theirs then
    insert into public.friend_declines (user_id, from_user) values (uid, them) on conflict do nothing;
  end if;
  return 'removed';
end $$;

-- The same rule for apps that still ask by codes: no agreement with someone who keeps their answers to themselves.
create or replace function public.friend_match(codes text[])
returns table (code text, shared int, agree int, name text, username text, avatar text)
language plpgsql stable security definer set search_path = public as $$
declare
  uid     uuid := auth.uid();
  minimum int := verd_private.cfg('min_friend_overlap');
  mine    text;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select pr.code into mine from public.profiles pr where pr.id = uid;
  return query
    select p.code,
           count(m.day)::int,
           case when count(m.day) >= minimum and p.vote_visibility = 'friends' then (count(*) filter (where f.choice = m.choice))::int end,
           p.name, p.username, p.avatar
      from public.profiles p
      join public.friend_adds i_added    on i_added.user_id = uid and i_added.code = p.code
      join public.friend_adds they_added on they_added.user_id = p.id and they_added.code = mine
      left join public.votes f on f.user_id = p.id and f.day < verd_private.today()
      left join public.votes m on m.user_id = uid and m.day = f.day
     where p.code = any (codes[1:50])
       and p.id <> uid
       and not verd_private.blocked_either(uid, p.id)
     group by p.code, p.name, p.username, p.avatar, p.vote_visibility;
end $$;

revoke all on function public.my_friends() from public, anon;
grant execute on function public.my_friends() to authenticated;
revoke all on function public.friend_match(text[]) from public, anon;
grant execute on function public.friend_match(text[]) to authenticated;

-- ---------- supabase/migrations/20261201000100_sharper_questions.sql ----------
-- Sharper daily questions (Heaton, 2026-11-30: "make the daily question very intriguing, so people want to start
-- using the app more"). The days still to come get questions with a real dilemma, a price on both sides or an
-- honest confession, so nobody can guess how the world splits before they answer. Plain this-or-that picks
-- (summer or winter, tea or coffee) are gone, and the bank now runs to February 28.
--
-- A day only changes while it still holds the question it was given here, nobody queued it, and nobody has answered
-- it: a question people already answered never changes under their answers, and an editor's day is never touched.
-- Running this file again changes nothing more.

update public.questions q
   set text = n.text, answers = n.answers, topic = n.topic
  from (values
  ('2026-12-01'::date, 'Summer or winter?', 'Would you want to know what everyone really thinks of you?', array['Tell me', 'I''d rather not'], 'life'),
  ('2026-12-02'::date, 'Would you trust a self-driving car with your life?', 'Would you ride in a car with no steering wheel?', array['Get in', 'No way'], 'tech'),
  ('2026-12-03'::date, 'Do you believe in aliens?', 'If aliens sent Earth a message, should we answer?', array['Answer them', 'Stay quiet'], 'future'),
  ('2026-12-05'::date, 'Books or movies?', 'Rich and unknown, or famous and broke?', array['Rich and unknown', 'Famous and broke'], 'rather'),
  ('2026-12-06'::date, 'Should everyone learn to code at school?', 'Is it ever okay to read someone else''s texts?', array['Sometimes', 'Never'], 'life'),
  ('2026-12-07'::date, 'Would you rather be famous or rich?', 'Should kids get paid for good grades?', array['Pay them', 'No way'], 'school'),
  ('2026-12-08'::date, 'Do you shower in the morning or at night?', 'Would you take a pill so you never need sleep again?', array['Give me the pill', 'I love sleep'], 'future'),
  ('2026-12-10'::date, 'Is cereal a soup?', 'Would you eat a burger grown in a lab?', array['I''d try it', 'Gross'], 'food'),
  ('2026-12-11'::date, 'Would you rather never use social media again or never watch TV again?', 'Have you ever faked being sick to skip school?', array['Guilty', 'Never'], 'school'),
  ('2026-12-12'::date, 'Do you think AI will make life better overall?', 'Will AI make your life better or worse?', array['Better', 'Worse', 'Not sure'], 'tech'),
  ('2026-12-13'::date, 'Would you rather have no homework or no exams?', 'Would you rather have 1 best friend or 50 good friends?', array['1 best friend', '50 good friends'], 'rather'),
  ('2026-12-14'::date, 'Tea or coffee?', '$1,000 today or $1,500 a year from now?', array['Today', 'Wait a year'], 'money'),
  ('2026-12-15'::date, 'Would you live 200 years if you could?', 'Would you live to 200 if nobody you love could?', array['I''d do it', 'Not without them'], 'future'),
  ('2026-12-16'::date, 'Would you rather be the funniest or the smartest person in the room?', 'Would you tell your best friend a hard truth that could end the friendship?', array['Tell them', 'Keep quiet'], 'life'),
  ('2026-12-18'::date, 'Do you make your bed every morning?', 'Would you rather have no homework or no exams?', array['No homework', 'No exams'], 'school'),
  ('2026-12-19'::date, 'Would you rather time travel to the past or the future?', 'Do you tell people when they have food in their teeth?', array['I tell them', 'I stay quiet'], 'life'),
  ('2026-12-20'::date, 'Is it better to rent or to own a home?', 'Would you give up music forever for $1 million?', array['Take the money', 'Keep my music'], 'music'),
  ('2026-12-22'::date, 'Do you sleep with socks on?', 'Would you let an AI pick your future job?', array['Let it pick', 'I''ll decide'], 'tech'),
  ('2026-12-23'::date, 'Would you rather work from home or in an office?', 'Would you rather never be cold again or never be hot again?', array['Never cold', 'Never hot'], 'rather'),
  ('2026-12-27'::date, 'Is water wet?', 'Is it okay to regift a present?', array['Totally fine', 'Never'], 'takes'),
  ('2026-12-28'::date, 'Pancakes or waffles?', 'Would you rather talk to animals or read minds?', array['Talk to animals', 'Read minds'], 'rather'),
  ('2026-12-29'::date, 'Would you rather talk to animals or read minds?', 'Do you check your phone within 5 minutes of waking up?', array['Guilty', 'Not me'], 'tech'),
  ('2026-12-31'::date, 'Would you rather be 5 years older or 5 years younger?', 'Will next year be better than this one?', array['Better', 'Worse', 'Same'], 'life'),
  ('2027-01-01'::date, 'Would you want to know your future job right now?', 'Have you ever kept a New Year''s resolution all year?', array['I have', 'Never'], 'life'),
  ('2027-01-02'::date, 'Does ketchup go in the fridge or the cupboard?', 'Would you rather be 5 years older or 5 years younger?', array['Older', 'Younger'], 'rather'),
  ('2027-01-06'::date, 'Big city or small town?', 'Would you move to another country alone for a year?', array['Pack my bags', 'Stay home'], 'life')
  ) as n (day, was, text, answers, topic)
 where q.active_date = n.day and q.text = n.was and q.created_by is null
   and not exists (select 1 from public.votes v where v.day = q.active_date);

-- January 10 to February 28, after the queue that ended on January 9.
insert into public.questions (active_date, text, answers, topic) values
  ('2027-01-10', 'Best player on a losing team, or worst player on a winning team?', array['Best on a losing team', 'Worst on a winning team'], 'sports'),
  ('2027-01-11', 'Should tipping be replaced with higher prices?', array['Ditch tipping', 'Keep tipping'], 'money'),
  ('2027-01-12', 'Would you rather have a photographic memory or forget anything you want?', array['Photographic memory', 'Forget on command'], 'rather'),
  ('2027-01-13', 'Is it cheating to use AI on homework?', array['Cheating', 'Smart', 'Depends'], 'school'),
  ('2027-01-14', 'Would you trade one year of your life for $1 million?', array['Deal', 'No deal'], 'money'),
  ('2027-01-15', 'Should zoos exist?', array['Yes', 'No', 'Only for rescues'], 'takes'),
  ('2027-01-16', 'Would you fight 1 horse-sized duck or 100 duck-sized horses?', array['1 horse-sized duck', '100 duck-sized horses'], 'rather'),
  ('2027-01-17', 'Is it ever okay to lie to protect someone''s feelings?', array['Yes', 'No', 'Depends'], 'life'),
  ('2027-01-18', 'Should the voting age be 16?', array['Lower it to 16', 'Keep it at 18'], 'takes'),
  ('2027-01-19', 'Would you rather always be 10 minutes late or 20 minutes early?', array['Always late', 'Always early'], 'rather'),
  ('2027-01-20', 'Should schools teach taxes instead of algebra?', array['Teach taxes', 'Keep algebra'], 'school'),
  ('2027-01-21', 'Would you trust a robot doctor over a human one?', array['Robot doctor', 'Human doctor'], 'tech'),
  ('2027-01-22', 'Unlimited free flights or unlimited free food?', array['Free flights', 'Free food'], 'rather'),
  ('2027-01-23', 'Would you survive a zombie apocalypse?', array['Easily', 'Not a chance'], 'takes'),
  ('2027-01-24', 'Do you secretly judge people by their music taste?', array['Guilty', 'Never'], 'music'),
  ('2027-01-25', 'Would you rather lose your sense of taste or smell?', array['Taste', 'Smell'], 'rather'),
  ('2027-01-26', 'Should cash disappear for good?', array['Go cashless', 'Keep cash'], 'money'),
  ('2027-01-27', 'Would you go to space if the ticket was free?', array['Book it', 'I''ll stay here'], 'future'),
  ('2027-01-28', 'Are athletes paid too much?', array['Way too much', 'They earn it'], 'sports'),
  ('2027-01-29', 'Would you rather be the smartest person alive or the happiest?', array['Smartest', 'Happiest'], 'rather'),
  ('2027-01-30', 'Would you stay friends with someone who''s rude to waiters?', array['Stay friends', 'I''m out'], 'life'),
  ('2027-01-31', 'Would you rather see 10 minutes into the future or 100 years?', array['10 minutes', '100 years'], 'future'),
  ('2027-02-01', 'A job you love that pays little, or one you hate that pays a lot?', array['The job I love', 'The big paycheck'], 'money'),
  ('2027-02-02', 'Should video games be in the Olympics?', array['Add them', 'Keep them out'], 'sports'),
  ('2027-02-03', 'Super strength or super speed?', array['Strength', 'Speed'], 'rather'),
  ('2027-02-04', 'Are you smarter than most people?', array['Yes', 'No', 'About the same'], 'life'),
  ('2027-02-05', 'Would you rather give up sweets or fast food forever?', array['Sweets', 'Fast food'], 'food'),
  ('2027-02-06', 'Would you clone yourself if you could?', array['Clone me', 'One of me is enough'], 'future'),
  ('2027-02-07', 'Win the lottery or live twice as long?', array['The lottery', 'Twice as long'], 'money'),
  ('2027-02-08', 'Should school uniforms be required?', array['Require them', 'Wear what we want'], 'school'),
  ('2027-02-09', 'Have you ever pretended to text to avoid someone?', array['Guilty', 'Never'], 'life'),
  ('2027-02-10', 'Would you go on a reality show for $100,000?', array['Sign me up', 'Never'], 'money'),
  ('2027-02-11', 'Should you be able to see who looked at your profile?', array['Show me', 'Keep it private'], 'tech'),
  ('2027-02-12', 'Really good at one thing, or pretty good at everything?', array['One thing', 'Everything'], 'rather'),
  ('2027-02-13', 'Would you eat the same meal every day for a year for $50,000?', array['Deal', 'No deal'], 'food'),
  ('2027-02-14', 'Is Valentine''s Day overrated?', array['Overrated', 'Love it'], 'takes'),
  ('2027-02-15', 'Should kids under 13 have phones?', array['Yes', 'Not yet'], 'tech'),
  ('2027-02-16', 'Would you rather live 100 years in the past or 100 years in the future?', array['The past', 'The future'], 'future'),
  ('2027-02-17', 'Is it okay to cheat at a board game if nobody notices?', array['If nobody notices', 'Never'], 'takes'),
  ('2027-02-18', 'Should parents be able to see their kids'' location?', array['Yes', 'No'], 'tech'),
  ('2027-02-19', 'Main character or funny sidekick?', array['Main character', 'The sidekick'], 'rather'),
  ('2027-02-20', 'Know every test answer, or never take a test again?', array['Every answer', 'No more tests'], 'school'),
  ('2027-02-21', 'Would you give up your favorite food forever to never get sick again?', array['Deal', 'Keep my food'], 'food'),
  ('2027-02-22', 'Will humans ever meet aliens?', array['Yes', 'No', 'Already have'], 'future'),
  ('2027-02-23', '$1 million, or your dream job guaranteed?', array['$1 million', 'Dream job'], 'money'),
  ('2027-02-24', 'Should every country share one language?', array['One language', 'Keep them all'], 'takes'),
  ('2027-02-25', 'Would you rather be a kid forever or an adult right now?', array['Kid forever', 'Adult now'], 'rather'),
  ('2027-02-26', 'Do you listen to music while you study?', array['Always', 'Sometimes', 'Never'], 'music'),
  ('2027-02-27', 'Which matters more: being liked or being respected?', array['Liked', 'Respected'], 'life'),
  ('2027-02-28', 'Would you rather change one thing about the world or one thing about yourself?', array['The world', 'Myself'], 'rather')
on conflict (active_date) do nothing;

-- ---------- supabase/migrations/20261201000200_photos_for_everyone.sql ----------
-- Photo posts for everyone who can post (Heaton, 2026-11-30: "There should be no such thing as a parent switch on
-- for that. Just add the photo option"). They used to wait for the account owner to switch them on; now they're
-- simply on. Everything else about them stays as it was: friends only, seen only by mutual friends who are signed in
-- with Google and 13 or older, every bit of metadata cut out here, 2 photos a post, 3 photo posts a day, one report
-- hides a photo post for everyone until the moderator looks, and photos are deleted 30 days after they're posted.
--
-- What stays is an emergency stop, for a moderator or the account owner, in the SQL Editor:
--   update public.app_config set value = 1 where key = 'photos_paused';   (0 turns them back on)
-- Like the old switch, it stops new photo posts and hides every photo post at once (their writers still see theirs).

insert into public.app_config (key, value) values ('photos_paused', 0) on conflict (key) do nothing;
delete from public.app_config where key = 'photos';   -- the old switch (the setup above writes it again; this takes it out)

create or replace function verd_private.photos_on() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(verd_private.cfg('photos_paused'), 0) = 0
$$;
revoke all on function verd_private.photos_on() from public, anon, authenticated;

-- ---------- supabase/migrations/20261201000300_post_preview.sql ----------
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

-- ---------- supabase/migrations/20261202000100_events.sql ----------
-- Reward events (Thread 1 foundation). One row per thing someone did that a reward could count: Thread 3's reward
-- engine reads this table; nothing here awards anything yet. The page never reads it.
--
-- Authoritative events are written by the database inside the function that does the action
-- (verd_private.emit_event), so a vote can't be faked by calling an API. The page may record only what only the page
-- sees (share, invite_created) through record_event, rate limited and kept once per key.
-- The contract (types, payload shapes) is in CHANGELOG-thread-1.md and docs/CONTRACT-thread-1.md.


create table if not exists public.events (
  id         uuid        primary key default gen_random_uuid(),   -- the reward engine's idempotency key
  user_id    uuid        not null references auth.users (id) on delete cascade,
  type       text        not null check (type in ('vote', 'first_vote_of_day', 'share', 'queue_submit', 'queue_upvote',
               'invite_created', 'argument_posted', 'argument_upvoted', 'mind_changed', 'friend_ask_created',
               'friend_answer', 'helpful_marked')),
  payload    jsonb       not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object' and pg_column_size(payload) <= 4096),
  created_at timestamptz not null default now()
);
create index if not exists events_user_time on public.events (user_id, created_at desc);
create index if not exists events_type_time on public.events (type, created_at desc);
-- One first_vote_of_day per person per day, and an event the page sends twice (a retry) is kept once.
create unique index if not exists events_first_vote_once on public.events (user_id, (payload->>'day')) where type = 'first_vote_of_day';
create unique index if not exists events_key_once on public.events (user_id, type, (payload->>'key')) where payload ? 'key';

alter table public.events enable row level security;
revoke all on public.events from public, anon, authenticated;

-- Records an event for someone. Returns its id, or null when it was already recorded (the unique indexes above).
create or replace function verd_private.emit_event(uid uuid, t text, p jsonb default '{}'::jsonb)
returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare
  new_id uuid;
begin
  if uid is null then return null; end if;
  insert into public.events (user_id, type, payload) values (uid, t, coalesce(p, '{}'::jsonb))
  on conflict do nothing
  returning id into new_id;
  return new_id;
end $$;
revoke all on function verd_private.emit_event(uuid, text, jsonb) from public, anon, authenticated;

-- From the page: only what only the page sees. 60 an hour each.
create or replace function public.record_event(t text, p jsonb default '{}'::jsonb)
returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  n    int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if t is null or t not in ('share', 'invite_created') then
    raise exception 'not an event the page records' using errcode = '22023';
  end if;
  if p is null or jsonb_typeof(p) <> 'object' or pg_column_size(p) > 2048 then
    raise exception 'bad payload' using errcode = '22023';
  end if;
  select count(*) into n from public.events e where e.user_id = uid and e.type = t and e.created_at > now() - interval '1 hour';
  if n >= 60 then
    raise exception 'too many events, wait a moment' using errcode = '22023';
  end if;
  return verd_private.emit_event(uid, t, p);
end $$;
revoke all on function public.record_event(text, jsonb) from public, anon;
grant execute on function public.record_event(text, jsonb) to authenticated;

-- Voting records the vote, and the day's first vote, once each. Otherwise exactly as before.
create or replace function public.cast_vote(d date, c smallint, n smallint, cc text default 'XX', st text default null, ci text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  k_st text := verd_private.place(st);
  k    int;
  got  int;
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
  get diagnostics got = row_count;
  if got > 0 then
    perform verd_private.emit_event(uid, 'vote', jsonb_build_object('kind', 'daily', 'day', d, 'choice', c));
    perform verd_private.emit_event(uid, 'first_vote_of_day', jsonb_build_object('day', verd_private.today(), 'kind', 'daily'));
  end if;
  return public.get_results(d, n, cc, st, ci);
end $$;

-- ---------- supabase/migrations/20261202000200_queue.sql ----------
-- The question queue (Thread 1, Section 1.5), early reads, comments on the daily question, reports with reasons,
-- and page speed numbers from real phones.
--
-- Queue: anyone with a session (a guest's anonymous one counts) asks the world a question. An automated rules check
-- runs first (length, a question mark, no shouting, no slurs, contact details or links, no duplicates, 3 a day), then
-- it is in the public queue straight away. People who have answered at least 3 daily questions upvote. At the cutoff
-- that starts a day (midnight Pacific), the queue's top question with enough upvotes cast before the cutoff becomes
-- that day's question, credited to its asker by @name when they have one. It takes the place of a built-in question
-- only (one an editor queued wins); the built-in one moves to the first free day after the last. Each day is decided
-- once (queue_days), whether a question won or not, so running it again changes nothing.
--
-- It runs from get_question (the first call of a day decides it) and cast_vote, and every hour from pg_cron where
-- pg_cron is switched on (job verd-close-day). Either alone is enough.

-- ---------- Early reads: world counts from 3 votes ----------
-- The app shows raw counts ("3 of 4") under 25 votes and calls them an early read, and the verdict at 50. Places
-- (country, state, city) keep their minimum of 30: a small place's split says more about each person in it.
update public.app_config set value = 3 where key = 'min_world' and value = 10;

insert into public.app_config (key, value) values
  ('queue_per_day', 3),          -- questions one person can ask in a day
  ('queue_min_upvotes', 3),      -- upvotes a question needs before it can become a daily question
  ('queue_voter_days', 3),       -- daily questions answered before someone can upvote
  ('upvotes_per_day', 60),
  ('day_comments_per_day', 20),
  ('day_comment_gap_seconds', 15)
on conflict (key) do nothing;

-- ---------- Tables ----------
create table if not exists public.queue_items (
  id           bigint      generated always as identity primary key,
  user_id      uuid        not null references auth.users (id) on delete cascade,
  text         text        not null check (char_length(text) between 10 and 140),
  answers      text[]      not null check (verd_private.answers_ok(answers)),
  topic        text        not null default 'takes' check (topic ~ '^[a-z]{2,12}$'),
  norm         text        not null,                      -- letters and numbers only, lower case: finds repeats
  status       text        not null default 'queued' check (status in ('queued', 'promoted', 'removed')),
  upvotes      int         not null default 0 check (upvotes >= 0),
  created_at   timestamptz not null default now(),
  promoted_for date        unique,                        -- the day it ran
  kept_at      timestamptz,                               -- a moderator looked at its reports and kept it
  removed_why  text
);
create index if not exists queue_items_rank on public.queue_items (upvotes desc, id) where status = 'queued';
create index if not exists queue_items_by_user on public.queue_items (user_id, created_at desc);
create unique index if not exists queue_items_norm_open on public.queue_items (norm) where status <> 'removed';

create table if not exists public.queue_votes (
  item_id    bigint      not null references public.queue_items (id) on delete cascade,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (item_id, user_id)
);
create index if not exists queue_votes_by_user on public.queue_votes (user_id, created_at desc);

-- Each day decided once: the question that won it, or none.
create table if not exists public.queue_days (
  day        date        primary key,
  item_id    bigint      references public.queue_items (id) on delete set null,
  decided_at timestamptz not null default now()
);

-- A promoted question remembers where it came from, for "Asked by @maya".
alter table public.questions add column if not exists source_item bigint references public.queue_items (id) on delete set null;

-- Comments on a daily question: from people who answered it, signed in with Google, under the same rules as posts.
create table if not exists public.day_comments (
  id         bigint      generated always as identity primary key,
  day        date        not null,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  side       smallint    not null check (side between 0 and 3),
  body       text        not null check (char_length(body) between 1 and 280),
  status     text        not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  kept_at    timestamptz
);
create index if not exists day_comments_by_day on public.day_comments (day, id desc);
create index if not exists day_comments_by_user on public.day_comments (user_id, created_at desc);

-- Reports with a reason, for questions in the queue and comments on daily questions. The reporter stops seeing it
-- at once; at hide_at_reports (3) it is hidden for everyone until a moderator keeps or removes it.
create table if not exists public.flags (
  kind       text        not null check (kind in ('queue', 'day_comment')),
  item_id    bigint      not null,
  user_id    uuid        not null references auth.users (id) on delete cascade,
  reason     text        not null check (reason in ('offensive', 'spam', 'personal', 'duplicate', 'other')),
  created_at timestamptz not null default now(),
  primary key (kind, item_id, user_id)
);
create index if not exists flags_by_item on public.flags (kind, item_id);
create index if not exists flags_by_user on public.flags (user_id, created_at desc);

-- Page speed from real phones (largest paint, input delay, layout shift, and Verd's own marks). No address, no
-- device id; user_id only to limit how often one phone sends, and every row is gone after 30 days.
create table if not exists public.rum (
  id         bigint      generated always as identity primary key,
  user_id    uuid        references auth.users (id) on delete cascade,
  metric     text        not null check (metric ~ '^[a-z_]{2,40}$'),
  value      real        not null check (value >= 0 and value < 600000),
  route      text        check (route is null or route ~ '^[a-z]{2,20}$'),
  created_at timestamptz not null default now()
);
create index if not exists rum_by_time on public.rum (created_at desc);
create index if not exists rum_by_user on public.rum (user_id, created_at desc);

alter table public.queue_items  enable row level security;
alter table public.queue_votes  enable row level security;
alter table public.queue_days   enable row level security;
alter table public.day_comments enable row level security;
alter table public.flags        enable row level security;
alter table public.rum          enable row level security;
revoke all on public.queue_items, public.queue_votes, public.queue_days, public.day_comments, public.flags, public.rum
  from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;

-- ---------- Helpers ----------
create or replace function verd_private.norm_q(t text) returns text
language sql immutable as $$ select regexp_replace(lower(coalesce(t, '')), '[^a-z0-9]+', '', 'g') $$;

-- When a question day starts (midnight Pacific).
create or replace function verd_private.day_start(d date) returns timestamptz
language sql stable as $$ select d::timestamp at time zone 'America/Los_Angeles' $$;

-- Daily questions this person has answered.
create or replace function verd_private.answered_days(uid uuid) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from public.votes v where v.user_id = uid
$$;

-- Hidden for everyone: enough reports since a moderator last kept it.
create or replace function verd_private.flagged(k text, item bigint, kept timestamptz) returns boolean
language sql stable security definer set search_path = public as $$
  select (select count(*) from public.flags f where f.kind = k and f.item_id = item and (kept is null or f.created_at > kept))
         >= verd_private.cfg('hide_at_reports')
$$;

-- The @name an item is credited to, or null.
create or replace function verd_private.handle(uid uuid) returns text
language sql stable security definer set search_path = public as $$
  select p.username from public.profiles p where p.id = uid and verd_private.real(uid)
$$;

-- Upvote counts follow the votes, including when an account (and its votes) is deleted.
create or replace function verd_private.count_upvote() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    update public.queue_items set upvotes = upvotes + 1 where id = new.item_id;
  else
    update public.queue_items set upvotes = greatest(upvotes - 1, 0) where id = old.item_id;
  end if;
  return null;
end $$;
drop trigger if exists queue_votes_count on public.queue_votes;
create trigger queue_votes_count after insert or delete on public.queue_votes for each row execute function verd_private.count_upvote();

-- Decides day d: the queue's top question (upvotes cast before d started, at least queue_min_upvotes, not hidden)
-- becomes d's question, in place of a built-in one. Idempotent: a day already decided is left as it is.
create or replace function verd_private.open_day(d date) returns bigint
language plpgsql volatile security definer set search_path = public as $$
declare
  cut    timestamptz := verd_private.day_start(d);
  win    record;
  cur    record;
  spare  date;
begin
  if d is null or exists (select 1 from public.queue_days q where q.day = d) then
    return null;
  end if;
  if now() < cut then
    return null;   -- not started yet: its queue is still open
  end if;
  -- One decider at a time per day; anyone else goes on with the day as it is.
  if not pg_try_advisory_xact_lock(7317, hashtext(d::text)) then
    return null;
  end if;
  if exists (select 1 from public.queue_days q where q.day = d) then
    return null;
  end if;

  select i.id, i.user_id, i.text, i.answers, i.topic, c.n into win
    from public.queue_items i
    cross join lateral (select count(*)::int as n from public.queue_votes v where v.item_id = i.id and v.created_at < cut) c
   where i.status = 'queued' and i.created_at < cut
     and not verd_private.flagged('queue', i.id, i.kept_at)
     and c.n >= verd_private.cfg('queue_min_upvotes')
   order by c.n desc, i.id
   limit 1;

  select q.active_date, q.text, q.answers, q.topic, q.created_by, q.source_item into cur
    from public.questions q where q.active_date = d;

  if win.id is not null and (cur.active_date is null or (cur.created_by is null and cur.source_item is null)) then
    if cur.active_date is not null then
      -- The built-in question it replaces runs on the first free day after the last one.
      select max(q.active_date) + 1 into spare from public.questions q;
      insert into public.questions (active_date, text, answers, topic) values (spare, cur.text, cur.answers, cur.topic);
      update public.questions set text = win.text, answers = win.answers, topic = win.topic,
             created_by = win.user_id, source_item = win.id, created_at = now()
       where active_date = d;
    else
      insert into public.questions (active_date, text, answers, topic, created_by, source_item)
      values (d, win.text, win.answers, win.topic, win.user_id, win.id);
    end if;
    update public.queue_items set status = 'promoted', promoted_for = d where id = win.id;
    insert into public.queue_days (day, item_id) values (d, win.id);
    return win.id;
  end if;
  insert into public.queue_days (day, item_id) values (d, null);
  -- Housekeeping once a day: page speed numbers older than 30 days.
  delete from public.rum r where r.created_at < now() - interval '30 days';
  return null;
end $$;

revoke all on all functions in schema verd_private from public, anon, authenticated;

-- ---------- Today's question, now deciding the day first ----------
-- Volatile, because the first call of a day decides it. Adds asked_by (the asker's @name) and from_queue for a
-- question the queue picked, and next_topic only when tomorrow isn't being picked by the queue (it can't be known).
create or replace function public.get_question(d date default null)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  t     date := verd_private.today();
  k     date := coalesce(d, t);
  q     record;
  nxt   record;
  src_item bigint;
  src_by   text;
  base  jsonb;
  racing boolean;
begin
  if k > t then
    raise exception 'that question is not out yet' using errcode = '22023';
  end if;
  perform verd_private.open_day(t);
  base := jsonb_build_object('day', k, 'today', t, 'next_at', verd_private.ms(verd_private.next_day_at(now())));
  if k = t then
    racing := exists (select 1 from public.queue_items i
                       where i.status = 'queued' and i.upvotes >= verd_private.cfg('queue_min_upvotes')
                         and not verd_private.flagged('queue', i.id, i.kept_at));
    select * into nxt from verd_private.question_for(t + 1);
    base := base || jsonb_build_object('next_topic', case when racing then null else nxt.topic end, 'next_from_queue', racing);
  end if;
  select * into q from verd_private.question_for(k);
  if not found then
    return base || jsonb_build_object('text', null);
  end if;
  if q.rerun_of is null then
    select x.source_item, verd_private.handle(i.user_id) into src_item, src_by
      from public.questions x left join public.queue_items i on i.id = x.source_item
     where x.active_date = k;
  end if;
  return base || jsonb_build_object('text', q.text, 'answers', to_jsonb(q.answers), 'topic', q.topic, 'rerun_of', q.rerun_of,
    'from_queue', src_item is not null, 'asked_by', src_by);
end $$;
revoke all on function public.get_question(date) from public;
grant execute on function public.get_question(date) to anon, authenticated;

-- Voting makes sure today is decided first, so no vote is ever counted against a question that is then replaced.
create or replace function public.cast_vote(d date, c smallint, n smallint, cc text default 'XX', st text default null, ci text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  k_st text := verd_private.place(st);
  k    int;
  got  int;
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
  perform verd_private.open_day(verd_private.today());
  select array_length(q.answers, 1) into k from verd_private.question_for(d) q;
  if k is not null and c >= k then
    raise exception 'bad answer' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  insert into public.votes (day, user_id, choice, country, state, city)
  values (d, uid, c, verd_private.country(cc), k_st,
          case when k_st is null then null else verd_private.place(ci) end)
  on conflict (day, user_id) do nothing;
  get diagnostics got = row_count;
  if got > 0 then
    perform verd_private.emit_event(uid, 'vote', jsonb_build_object('kind', 'daily', 'day', d, 'choice', c));
    perform verd_private.emit_event(uid, 'first_vote_of_day', jsonb_build_object('day', verd_private.today(), 'kind', 'daily'));
  end if;
  return public.get_results(d, n, cc, st, ci);
end $$;

-- ---------- The queue ----------
-- Ask the world. The rules check runs here, then it's in the queue. Returns { id, rank, upvotes }.
create or replace function public.submit_question(q text, answers text[] default null, topic text default 'takes')
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid    uuid := auth.uid();
  clean  text[];
  letters text;
  n      int;
  new_id bigint;
  born   int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if verd_private.banned(uid) then
    raise exception 'asking is blocked for you' using errcode = '42501';
  end if;
  select p.born into born from public.profiles p where p.id = uid;
  if born is not null and not verd_private.age_ok(uid) then
    raise exception 'asking is for 13 and older' using errcode = '42501';
  end if;
  q := btrim(regexp_replace(coalesce(q, ''), '\s+', ' ', 'g'));
  if q <> '' and q !~ '[?.!]$' then
    q := q || '?';
  end if;
  q := upper(left(q, 1)) || substr(q, 2);
  if char_length(q) not between 10 and 140 then
    raise exception 'questions are 10 to 140 characters' using errcode = '22023';
  end if;
  letters := regexp_replace(q, '[^A-Za-z]', '', 'g');
  if char_length(letters) >= 8 and char_length(regexp_replace(letters, '[^A-Z]', '', 'g')) * 10 > char_length(letters) * 6 then
    raise exception 'write it without all caps' using errcode = '22023';
  end if;
  clean := array(select btrim(regexp_replace(a, '\s+', ' ', 'g')) from unnest(coalesce(answers, '{}'::text[])) a
                  where btrim(coalesce(a, '')) <> '' limit 4);
  if coalesce(array_length(clean, 1), 0) = 0 then
    clean := array['Yes', 'No'];
  end if;
  if not verd_private.answers_ok(clean) then
    raise exception 'give 2 to 4 different answers, up to 30 characters each' using errcode = '22023';
  end if;
  if topic is null or topic !~ '^[a-z]{2,12}$' then
    topic := 'takes';
  end if;
  if verd_private.blocked(q || ' ' || array_to_string(clean, ' ')) then
    raise exception 'keep it friendly: no slurs, contact details, links or threats' using errcode = '22023';
  end if;
  if exists (select 1 from public.questions x where verd_private.norm_q(x.text) = verd_private.norm_q(q))
     or exists (select 1 from public.queue_items i where i.norm = verd_private.norm_q(q) and i.status <> 'removed') then
    raise exception 'that question has been asked already' using errcode = '23505';
  end if;
  select count(*) into n from public.queue_items i where i.user_id = uid and i.created_at > now() - interval '1 day';
  if n >= verd_private.cfg('queue_per_day') then
    raise exception 'that is 3 questions today, ask more tomorrow' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  insert into public.queue_items (user_id, text, answers, topic, norm)
  values (uid, q, clean, topic, verd_private.norm_q(q))
  returning id into new_id;
  perform verd_private.emit_event(uid, 'queue_submit', jsonb_build_object('item', new_id, 'key', 'q' || new_id));
  return jsonb_build_object('id', new_id, 'text', q, 'answers', to_jsonb(clean), 'upvotes', 0,
    'rank', (select count(*) + 1 from public.queue_items i where i.status = 'queued' and i.id <> new_id and i.upvotes > 0
               and not verd_private.flagged('queue', i.id, i.kept_at)));
end $$;

-- The queue, most upvoted first, a page at a time: pass the last item's upvotes and id to get the next page.
-- Hidden items and the ones you reported are left out. rank is the place in the whole queue.
create or replace function public.queue_list(lim int default 20, after_upvotes int default null, after_id bigint default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  want int  := greatest(1, least(coalesce(lim, 20), 50));
  t    date := verd_private.today();
  days int  := case when uid is null then 0 else verd_private.answered_days(uid) end;
  items jsonb;
begin
  with visible as (
    select i.*, row_number() over (order by i.upvotes desc, i.id) as rank
      from public.queue_items i
     where i.status = 'queued' and not verd_private.flagged('queue', i.id, i.kept_at)
       and not exists (select 1 from public.flags f where f.kind = 'queue' and f.item_id = i.id and f.user_id = uid)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', v.id, 'text', v.text, 'answers', to_jsonb(v.answers), 'topic', v.topic, 'upvotes', v.upvotes, 'rank', v.rank,
           'asked_by', verd_private.handle(v.user_id), 'mine', v.user_id = uid,
           'upvoted', exists (select 1 from public.queue_votes qv where qv.item_id = v.id and qv.user_id = uid),
           't', verd_private.ms(v.created_at)) order by v.upvotes desc, v.id), '[]'::jsonb)
    into items
    from (select * from visible
           where after_upvotes is null or (upvotes, -id) < (after_upvotes, -after_id)
           order by upvotes desc, id limit want) v;
  return jsonb_build_object(
    'items', items,
    'closes_at', verd_private.ms(verd_private.next_day_at(now())),
    'runs_on', t + 1,
    'min_upvotes', verd_private.cfg('queue_min_upvotes'),
    'voter_days', verd_private.cfg('queue_voter_days'),
    'my_days', days,
    'can_upvote', uid is not null and days >= verd_private.cfg('queue_voter_days'),
    'total', (select count(*) from public.queue_items i where i.status = 'queued' and not verd_private.flagged('queue', i.id, i.kept_at)));
end $$;

-- Upvote (up true) or take it back (up false). Only people who have answered queue_voter_days daily questions, never
-- your own question. Returns the item's upvotes and rank.
create or replace function public.upvote_question(qid bigint, up boolean default true)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  it   record;
  n    int;
  got  int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  select * into it from public.queue_items i where i.id = qid;
  if not found or it.status <> 'queued' then
    raise exception 'that question is not in the queue' using errcode = '22023';
  end if;
  if it.user_id = uid then
    raise exception 'you can''t upvote your own question' using errcode = '22023';
  end if;
  if verd_private.answered_days(uid) < verd_private.cfg('queue_voter_days') then
    raise exception 'answer 3 daily questions to upvote' using errcode = '42501';
  end if;
  if coalesce(up, true) then
    select count(*) into n from public.queue_votes v where v.user_id = uid and v.created_at > now() - interval '1 day';
    if n >= verd_private.cfg('upvotes_per_day') then
      raise exception 'that is enough upvotes for today' using errcode = '22023';
    end if;
    insert into public.queue_votes (item_id, user_id) values (qid, uid) on conflict do nothing;
    get diagnostics got = row_count;
    if got > 0 then
      perform verd_private.emit_event(uid, 'queue_upvote', jsonb_build_object('item', qid, 'key', 'u' || qid));
    end if;
  else
    delete from public.queue_votes v where v.item_id = qid and v.user_id = uid;
  end if;
  select i.upvotes into n from public.queue_items i where i.id = qid;
  return jsonb_build_object('id', qid, 'upvotes', n, 'upvoted', coalesce(up, true),
    'rank', (select count(*) + 1 from public.queue_items i where i.status = 'queued' and (i.upvotes, -i.id) > (n, -qid)
               and not verd_private.flagged('queue', i.id, i.kept_at)));
end $$;

-- Your questions: where each stands ("In queue · #4 · 38 upvotes"), or the day it ran.
create or replace function public.my_queue()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', i.id, 'text', i.text, 'answers', to_jsonb(i.answers), 'topic', i.topic, 'status',
             case when i.status = 'queued' and verd_private.flagged('queue', i.id, i.kept_at) then 'held' else i.status end,
             'upvotes', i.upvotes, 'promoted_for', i.promoted_for, 'why', i.removed_why, 't', verd_private.ms(i.created_at),
             'rank', case when i.status = 'queued' then
               (select count(*) + 1 from public.queue_items x where x.status = 'queued' and (x.upvotes, -x.id) > (i.upvotes, -i.id)
                  and not verd_private.flagged('queue', x.id, x.kept_at)) end)
           order by i.created_at desc)
      from (select * from public.queue_items y where y.user_id = uid order by y.created_at desc limit 50) i), '[]'::jsonb);
end $$;

-- Take back your own question while it's in the queue.
create or replace function public.withdraw_question(qid bigint)
returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  update public.queue_items set status = 'removed', removed_why = 'withdrawn'
   where id = qid and user_id = auth.uid() and status = 'queued';
  if not found then
    raise exception 'that question is not yours to take back' using errcode = '22023';
  end if;
end $$;

-- ---------- Comments on a daily question ----------
-- A day's comments, newest first, a page at a time (before_id = the last id you have). Today's only once you've answered
-- it; earlier days' for everyone. Yours show while they wait for a moderator.
create or replace function public.day_comments(d date, before_id bigint default null, lim int default 30)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  t    date := verd_private.today();
  want int  := greatest(1, least(coalesce(lim, 30), 50));
  voted boolean;
begin
  if d is null or d > t then
    raise exception 'that question is not out yet' using errcode = '22023';
  end if;
  voted := uid is not null and exists (select 1 from public.votes v where v.day = d and v.user_id = uid);
  if d = t and not voted then
    return jsonb_build_object('open', false, 'items', '[]'::jsonb);
  end if;
  return jsonb_build_object(
    'open', true,
    'can_write', voted and verd_private.cannot_write(uid) is null,
    'why_not', case when not voted then 'answer first' else verd_private.cannot_write(uid) end,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'body', c.body, 'side', c.side, 'mine', c.user_id = uid,
               'by', verd_private.handle(c.user_id), 'status', c.status, 't', verd_private.ms(c.created_at)) order by c.id desc)
        from (select * from public.day_comments x
               where x.day = d and (before_id is null or x.id < before_id)
                 and (x.user_id = uid or (x.status = 'approved' and not verd_private.flagged('day_comment', x.id, x.kept_at)
                      and not verd_private.blocked_either(uid, x.user_id)))
                 and not exists (select 1 from public.flags f where f.kind = 'day_comment' and f.item_id = x.id and f.user_id = uid)
               order by x.id desc limit want) c), '[]'::jsonb));
end $$;

create or replace function public.add_day_comment(d date, body text)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  why  text := verd_private.cannot_write(uid);
  mine smallint;
  n    int;
  last timestamptz;
  st   text;
  new_id bigint;
begin
  if why is not null then
    raise exception '%', why using errcode = '42501';
  end if;
  select v.choice into mine from public.votes v where v.day = d and v.user_id = uid;
  if mine is null then
    raise exception 'answer first' using errcode = '42501';
  end if;
  body := btrim(regexp_replace(coalesce(body, ''), '\s+', ' ', 'g'));
  if char_length(body) not between 1 and 280 then
    raise exception 'comments are up to 280 characters' using errcode = '22023';
  end if;
  if verd_private.blocked(body) then
    raise exception 'keep it friendly: no slurs, contact details, links or threats' using errcode = '22023';
  end if;
  select count(*), max(c.created_at) into n, last from public.day_comments c where c.user_id = uid and c.created_at > now() - interval '1 day';
  if n >= verd_private.cfg('day_comments_per_day') then
    raise exception 'that is enough comments for today' using errcode = '22023';
  end if;
  if last > now() - make_interval(secs => verd_private.cfg('day_comment_gap_seconds')) then
    raise exception 'wait a few seconds' using errcode = '22023';
  end if;
  st := case when verd_private.review_first() then 'pending' else 'approved' end;
  insert into public.day_comments (day, user_id, side, body, status) values (d, uid, mine, body, st) returning id into new_id;
  return jsonb_build_object('id', new_id, 'status', st);
end $$;

create or replace function public.delete_day_comment(cid bigint)
returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  delete from public.day_comments c where c.id = cid and c.user_id = auth.uid();
end $$;

-- ---------- Reports with a reason ----------
-- kind: 'queue' or 'day_comment'. Hidden for you at once; for everyone at hide_at_reports.
create or replace function public.flag_item(kind text, iid bigint, reason text)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  n   int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if kind not in ('queue', 'day_comment') or reason not in ('offensive', 'spam', 'personal', 'duplicate', 'other') then
    raise exception 'bad report' using errcode = '22023';
  end if;
  if (kind = 'queue' and not exists (select 1 from public.queue_items i where i.id = iid))
     or (kind = 'day_comment' and not exists (select 1 from public.day_comments c where c.id = iid)) then
    raise exception 'nothing to report' using errcode = '22023';
  end if;
  select count(*) into n from public.flags f where f.user_id = uid and f.created_at > now() - interval '1 day';
  if n >= verd_private.cfg('reports_per_day') then
    raise exception 'that is enough reports for today' using errcode = '22023';
  end if;
  insert into public.flags (kind, item_id, user_id, reason) values (kind, iid, uid, reason) on conflict do nothing;
end $$;

-- Each reason and how many gave it, for one reported item.
create or replace function verd_private.reasons(k text, iid bigint) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(x.reason, x.n), '{}'::jsonb)
    from (select f.reason, count(*) as n from public.flags f where f.kind = k and f.item_id = iid group by f.reason) x
$$;
revoke all on function verd_private.reasons(text, bigint) from public, anon, authenticated;

-- Moderators: everything reported, most reported first, with each reason's count; and comments waiting.
create or replace function public.flagged_items()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not verd_private.is_mod(auth.uid()) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'reported', coalesce((
      select jsonb_agg(r order by (r->>'reports')::int desc, (r->>'id')::bigint)
        from (select jsonb_build_object('kind', f.kind, 'id', f.item_id, 'reports', count(*),
                       'reasons', verd_private.reasons(f.kind, f.item_id),
                       'text', case f.kind when 'queue' then (select i.text from public.queue_items i where i.id = f.item_id)
                                           else (select c.body from public.day_comments c where c.id = f.item_id) end,
                       'hidden', case f.kind when 'queue' then verd_private.flagged('queue', f.item_id, (select i.kept_at from public.queue_items i where i.id = f.item_id))
                                             else verd_private.flagged('day_comment', f.item_id, (select c.kept_at from public.day_comments c where c.id = f.item_id)) end) as r
                from public.flags f
               where (f.kind = 'queue' and exists (select 1 from public.queue_items i where i.id = f.item_id and i.status = 'queued'
                                                    and (i.kept_at is null or f.created_at > i.kept_at)))
                  or (f.kind = 'day_comment' and exists (select 1 from public.day_comments c where c.id = f.item_id and c.status <> 'rejected'
                                                    and (c.kept_at is null or f.created_at > c.kept_at)))
               group by f.kind, f.item_id) x), '[]'::jsonb),
    'waiting', coalesce((
      select jsonb_agg(jsonb_build_object('kind', 'day_comment', 'id', c.id, 'text', c.body, 'day', c.day) order by c.id)
        from (select * from public.day_comments x where x.status = 'pending' order by x.id limit 100) c), '[]'::jsonb));
end $$;

-- keep: it stays up (reports so far no longer count). remove: a queue question leaves the queue, a comment is rejected.
-- approve: a waiting comment goes up.
create or replace function public.moderate_item(kind text, iid bigint, decision text, why text default null)
returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if not verd_private.is_mod(auth.uid()) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  if decision not in ('keep', 'remove', 'approve') or kind not in ('queue', 'day_comment') then
    raise exception 'bad decision' using errcode = '22023';
  end if;
  if kind = 'queue' then
    update public.queue_items set kept_at = case when decision = 'remove' then kept_at else now() end,
           status = case when decision = 'remove' and status = 'queued' then 'removed' else status end,
           removed_why = case when decision = 'remove' then coalesce(left(why, 200), 'removed by a moderator') else removed_why end
     where id = iid;
  else
    update public.day_comments set kept_at = case when decision = 'remove' then kept_at else now() end,
           status = case decision when 'remove' then 'rejected' when 'approve' then 'approved' else status end
     where id = iid;
  end if;
end $$;

-- ---------- Page speed from real phones ----------
-- Up to 12 numbers a call, 60 an hour per person. Names: lcp, inp, cls (x1000), ttfb, fcp, and Verd's marks.
create or replace function public.record_rum(m jsonb)
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  n   int;
  k   text;
  v   jsonb;
  rt  text := nullif(m->>'route', '');
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if m is null or jsonb_typeof(m) <> 'object' or jsonb_typeof(m->'v') <> 'object' or pg_column_size(m) > 2048 then
    raise exception 'bad payload' using errcode = '22023';
  end if;
  if rt is not null and rt !~ '^[a-z]{2,20}$' then rt := null; end if;
  select count(*) into n from public.rum r where r.user_id = uid and r.created_at > now() - interval '1 hour';
  if n >= 60 then
    return;
  end if;
  for k, v in select * from jsonb_each(m->'v') limit 12 loop
    if k ~ '^[a-z_]{2,40}$' and jsonb_typeof(v) = 'number' and (v::text)::real >= 0 and (v::text)::real < 600000 then
      insert into public.rum (user_id, metric, value, route) values (uid, k, (v::text)::real, rt);
    end if;
  end loop;
end $$;

-- Editors: the 75th percentile of each number over the last 7 days, and how many samples.
create or replace function public.rum_summary()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not verd_private.is_editor(auth.uid()) then
    raise exception 'editors only' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_object_agg(x.metric, jsonb_build_object('p75', x.p75, 'n', x.n))
      from (select r.metric, round(percentile_cont(0.75) within group (order by r.value)::numeric, 1) as p75, count(*) as n
              from public.rum r where r.created_at > now() - interval '7 days' group by r.metric) x), '{}'::jsonb);
end $$;

-- ---------- Who can call what ----------
revoke all on all functions in schema verd_private from public, anon, authenticated;
revoke all on function public.submit_question(text, text[], text) from public, anon;
revoke all on function public.queue_list(int, int, bigint) from public;
revoke all on function public.upvote_question(bigint, boolean) from public, anon;
revoke all on function public.my_queue() from public, anon;
revoke all on function public.withdraw_question(bigint) from public, anon;
revoke all on function public.day_comments(date, bigint, int) from public;
revoke all on function public.add_day_comment(date, text) from public, anon;
revoke all on function public.delete_day_comment(bigint) from public, anon;
revoke all on function public.flag_item(text, bigint, text) from public, anon;
revoke all on function public.flagged_items() from public, anon;
revoke all on function public.moderate_item(text, bigint, text, text) from public, anon;
revoke all on function public.record_rum(jsonb) from public, anon;
revoke all on function public.rum_summary() from public, anon;
revoke all on function public.cast_vote(date, smallint, smallint, text, text, text) from public, anon;
grant execute on function public.queue_list(int, int, bigint) to anon, authenticated;
grant execute on function public.day_comments(date, bigint, int) to anon, authenticated;
grant execute on function public.submit_question(text, text[], text) to authenticated;
grant execute on function public.upvote_question(bigint, boolean) to authenticated;
grant execute on function public.my_queue() to authenticated;
grant execute on function public.withdraw_question(bigint) to authenticated;
grant execute on function public.add_day_comment(date, text) to authenticated;
grant execute on function public.delete_day_comment(bigint) to authenticated;
grant execute on function public.flag_item(text, bigint, text) to authenticated;
grant execute on function public.flagged_items() to authenticated;
grant execute on function public.moderate_item(text, bigint, text, text) to authenticated;
grant execute on function public.record_rum(jsonb) to authenticated;
grant execute on function public.rum_summary() to authenticated;
grant execute on function public.cast_vote(date, smallint, smallint, text, text, text) to authenticated;

-- ---------- Every hour, where pg_cron is switched on ----------
-- Supabase: Database > Extensions > pg_cron. Without it the first visit of each day decides it (get_question).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('verd-close-day', '2 * * * *', 'select verd_private.open_day(verd_private.today())');
  end if;
exception when others then
  raise notice 'pg_cron job not scheduled: %', sqlerrm;
end $$;

-- ---------- supabase/migrations/20261202000300_seed_questions.sql ----------
-- 60 more daily questions, one a day from 2027-03-01 (scripts/seed-questions.mjs writes this file).
-- Safe to run twice: a question already in the database is skipped, and one whose day is taken (an editor's pick or
-- a question the queue promoted) goes to the first free day after it.
do $$
declare
  r record;
  d date;
begin
  for r in select * from (values
    ('2027-03-01'::date, 'Is your country the best place to grow up?', array['Yes', 'No', 'Not sure'], 'takes'),
    ('2027-03-02'::date, 'Would you rather read people''s minds for a day or be invisible for a day?', array['Read minds', 'Be invisible'], 'rather'),
    ('2027-03-03'::date, 'Is breakfast the most important meal of the day?', array['Yes', 'No', 'I skip it'], 'food'),
    ('2027-03-04'::date, 'Should homework be banned?', array['Ban it', 'Keep it'], 'school'),
    ('2027-03-05'::date, 'Would you rather lose your phone or your wallet?', array['My phone', 'My wallet'], 'rather'),
    ('2027-03-06'::date, 'Do you sing in the shower?', array['Every time', 'Never'], 'music'),
    ('2027-03-07'::date, 'Is it okay to wear socks with sandals?', array['Totally fine', 'Never'], 'style'),
    ('2027-03-08'::date, 'Would you rather win an Olympic gold or a Nobel Prize?', array['Olympic gold', 'Nobel Prize'], 'sports'),
    ('2027-03-09'::date, 'Should you split the bill on a first date?', array['Split it', 'Whoever asked pays'], 'dating'),
    ('2027-03-10'::date, 'Would you save or spend a surprise $500?', array['Save it', 'Spend it'], 'money'),
    ('2027-03-11'::date, 'Will robots do most jobs in 30 years?', array['Yes', 'No', 'Some of them'], 'future'),
    ('2027-03-12'::date, 'Is it rude to wear headphones while someone talks to you?', array['Rude', 'It''s fine'], 'life'),
    ('2027-03-13'::date, 'Would you rather have more time or more money?', array['More time', 'More money'], 'rather'),
    ('2027-03-14'::date, 'Is a hot dog better with ketchup or mustard?', array['Ketchup', 'Mustard', 'Both'], 'food'),
    ('2027-03-15'::date, 'Should students grade their teachers?', array['Yes', 'No'], 'school'),
    ('2027-03-16'::date, 'Would you delete all your social media for a year for $5,000?', array['Deal', 'No deal'], 'tech'),
    ('2027-03-17'::date, 'Do you like your own name?', array['I love it', 'It''s fine', 'I''d change it'], 'life'),
    ('2027-03-18'::date, 'Would you rather be a famous singer or a famous athlete?', array['Singer', 'Athlete'], 'rather'),
    ('2027-03-19'::date, 'Is it okay to listen to holiday music before December?', array['Anytime', 'Wait for December'], 'music'),
    ('2027-03-20'::date, 'Should sports teams have women and men play together?', array['Yes', 'No', 'Some sports'], 'sports'),
    ('2027-03-21'::date, 'Would you rather live without the internet or without air conditioning?', array['No internet', 'No AC'], 'rather'),
    ('2027-03-22'::date, 'Are sneakers okay with a suit?', array['Looks great', 'Never'], 'style'),
    ('2027-03-23'::date, 'Is it worth paying for an expensive phone?', array['Worth it', 'Not worth it'], 'money'),
    ('2027-03-24'::date, 'Would you rather visit the moon or the bottom of the ocean?', array['The moon', 'The ocean floor'], 'rather'),
    ('2027-03-25'::date, 'Should everyone learn a second language at school?', array['Yes', 'No'], 'school'),
    ('2027-03-26'::date, 'Is it okay to text someone you like first?', array['Go for it', 'Wait for them'], 'dating'),
    ('2027-03-27'::date, 'Do you eat pizza crust?', array['Always', 'Never'], 'food'),
    ('2027-03-28'::date, 'Would you want a robot that does all your chores?', array['Yes please', 'No thanks'], 'tech'),
    ('2027-03-29'::date, 'Are you a morning shower or a night shower person?', array['Morning', 'Night'], 'life'),
    ('2027-03-30'::date, 'Would you rather have a pet dragon or a pet unicorn?', array['Dragon', 'Unicorn'], 'rather'),
    ('2027-03-31'::date, 'Will people still drive their own cars in 2050?', array['Yes', 'No'], 'future'),
    ('2027-04-01'::date, 'Should every student get a free lunch at school?', array['Yes', 'No'], 'school'),
    ('2027-04-02'::date, 'Is it better to be early or exactly on time?', array['Early', 'Exactly on time'], 'life'),
    ('2027-04-03'::date, 'Would you rather never eat chocolate again or never eat cheese again?', array['No chocolate', 'No cheese'], 'food'),
    ('2027-04-04'::date, 'Is it okay to skip the ads you could skip?', array['Always skip', 'I watch them'], 'tech'),
    ('2027-04-05'::date, 'Would you take a free trip anywhere if you had to go alone?', array['I''d go', 'Not alone'], 'life'),
    ('2027-04-06'::date, 'Is it better to buy clothes for comfort or for style?', array['Comfort', 'Style'], 'style'),
    ('2027-04-07'::date, 'Would you rather be the best player on the team or the captain?', array['Best player', 'The captain'], 'sports'),
    ('2027-04-08'::date, 'Should lyrics with swearing be bleeped on the radio?', array['Bleep them', 'Leave them'], 'music'),
    ('2027-04-09'::date, 'Would you rather have a car that flies or a car that drives itself?', array['Flies', 'Drives itself'], 'rather'),
    ('2027-04-10'::date, 'Is it okay to have a best friend you''ve never met in person?', array['Yes', 'No'], 'tech'),
    ('2027-04-11'::date, 'Should kids get an allowance for chores?', array['Yes', 'No'], 'money'),
    ('2027-04-12'::date, 'Would you rather be really tall or really short?', array['Really tall', 'Really short'], 'rather'),
    ('2027-04-13'::date, 'Is cereal better with cold milk or no milk?', array['Cold milk', 'No milk'], 'food'),
    ('2027-04-14'::date, 'Should people be able to choose their own school subjects?', array['Yes', 'No', 'Some of them'], 'school'),
    ('2027-04-15'::date, 'Would you want to live on a space station for a year?', array['Sign me up', 'No way'], 'future'),
    ('2027-04-16'::date, 'Is it okay to ghost someone after one date?', array['It''s fine', 'Say something'], 'dating'),
    ('2027-04-17'::date, 'Do you reread your old messages?', array['All the time', 'Never'], 'tech'),
    ('2027-04-18'::date, 'Would you rather always say what you think or never speak again?', array['Say everything', 'Never speak'], 'rather'),
    ('2027-04-19'::date, 'Is it better to have a few great clothes or lots of okay ones?', array['A few great', 'Lots of okay'], 'style'),
    ('2027-04-20'::date, 'Would you rather watch a game live or at home?', array['Live', 'At home'], 'sports'),
    ('2027-04-21'::date, 'Is it worth saving for something big instead of buying small things now?', array['Save for big', 'Small things now'], 'money'),
    ('2027-04-22'::date, 'Would you rather have a song stuck in your head forever or never hear music again?', array['Song stuck forever', 'No more music'], 'music'),
    ('2027-04-23'::date, 'Should the school day end at noon?', array['Yes', 'No'], 'school'),
    ('2027-04-24'::date, 'Would you rather have a personal chef or a personal driver?', array['A chef', 'A driver'], 'rather'),
    ('2027-04-25'::date, 'Will we find life on another planet in your lifetime?', array['Yes', 'No'], 'future'),
    ('2027-04-26'::date, 'Is it okay to use your phone at the dinner table?', array['It''s fine', 'Never'], 'life'),
    ('2027-04-27'::date, 'Spicy food: love it or hate it?', array['Love it', 'Hate it'], 'food'),
    ('2027-04-28'::date, 'Would you rather always win arguments or always know when someone is lying?', array['Win arguments', 'Spot lies'], 'rather'),
    ('2027-04-29'::date, 'Is it better to have one big dream or lots of small goals?', array['One big dream', 'Small goals'], 'life')
  ) as s(day, text, answers, topic) order by day loop
    if exists (select 1 from public.questions q where verd_private.norm_q(q.text) = verd_private.norm_q(r.text)) then
      continue;
    end if;
    d := r.day;
    while exists (select 1 from public.questions q where q.active_date = d) loop
      d := d + 1;
    end loop;
    insert into public.questions (active_date, text, answers, topic) values (d, r.text, r.answers, r.topic);
  end loop;
end $$;

-- ---------- supabase/migrations/20261202000400_profile.sql ----------
-- Me (Thread 1, Workstream 8): a short bio and a title you pick, shown with your @name to your friends. Both are
-- optional, and only accounts signed in with Google have them (like the @name). The bio goes through the same word
-- filter as everything else people write; the title is one of a list (verd_private.title_ok), so it can't say anything else.

alter table public.profiles add column if not exists bio text check (bio is null or char_length(bio) between 1 and 120);
alter table public.profiles add column if not exists title text check (title is null or title ~ '^[a-z_]{2,30}$');

-- Which titles this person may pick. Everyone: the self-description ones below. Thread 3 redefines this to add the
-- titles people earn (levels, opinion types) once they have earned them.
create or replace function verd_private.title_ok(uid uuid, t text) returns boolean
language sql stable security definer set search_path = public as $$
  select t = any (array['night_owl', 'early_bird', 'hot_takes', 'fence_sitter', 'devils_advocate', 'optimist', 'realist', 'question_asker'])
$$;
revoke all on function verd_private.title_ok(uuid, text) from public, anon, authenticated;

-- null leaves one as it is; '' clears it.
create or replace function public.set_profile(bio text default null, title text default null)
returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  b   text := btrim(regexp_replace(coalesce(bio, ''), '\s+', ' ', 'g'));
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if not verd_private.real(uid) then
    raise exception 'sign in with Google first' using errcode = '42501';
  end if;
  if bio is not null and char_length(b) > 120 then
    raise exception 'a bio is up to 120 characters' using errcode = '22023';
  end if;
  if bio is not null and b <> '' and verd_private.blocked(b) then
    raise exception 'keep it friendly: no slurs, contact details, links or threats' using errcode = '22023';
  end if;
  if title is not null and title <> '' and not verd_private.title_ok(uid, title) then
    raise exception 'pick one of the titles' using errcode = '22023';
  end if;
  perform verd_private.ensure_profile(uid);
  update public.profiles p set
    bio = case when set_profile.bio is null then p.bio when b = '' then null else b end,
    title = case when set_profile.title is null then p.title when set_profile.title = '' then null else set_profile.title end
   where p.id = uid;
  return (select jsonb_build_object('bio', p.bio, 'title', p.title) from public.profiles p where p.id = uid);
end $$;
revoke all on function public.set_profile(text, text) from public, anon;
grant execute on function public.set_profile(text, text) to authenticated;

-- my_profile, plus the bio and title.
create or replace function public.my_profile()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  wait int;
  p    public.profiles;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  wait := verd_private.public_wait(uid);
  perform verd_private.ensure_profile(uid);
  select * into p from public.profiles x where x.id = uid;
  return jsonb_build_object(
    'code', p.code,
    'real', verd_private.real(uid),
    'age_given', p.born is not null,
    'age_ok', verd_private.age_ok(uid),
    'moderator', verd_private.is_mod(uid),
    'editor', verd_private.is_editor(uid),
    'blocked', verd_private.banned(uid),
    'open', verd_private.posting_open(),
    'public_wait', jsonb_build_object('every', wait, 'next', verd_private.public_next(uid, wait),
                                      'step', coalesce(verd_private.cfg('public_wait_step'), 5),
                                      'min', coalesce(verd_private.cfg('public_wait_min'), 5)),
    'username', p.username,
    'avatar', p.avatar,
    'bio', p.bio,
    'title', p.title,
    'who_sees', p.vote_visibility,
    'in_suggestions', p.suggestable,
    'answered', verd_private.answered_days(uid),
    'streak', verd_private.streak(uid));
end $$;

-- ---------- supabase/migrations/20261202000500_contact.sql ----------
-- Contact: Me > Settings > Contact. A short message (and a link, for an appeal about a post or a debate) to the
-- moderators' inbox. There is no email address to publish, so the inbox lives here. Safe to run twice.

create table if not exists public.contact_messages (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  topic      text not null default 'other' check (topic in ('appeal', 'report', 'bug', 'idea', 'privacy', 'other')),
  body       text not null check (char_length(body) between 5 and 1000),
  link       text check (link is null or char_length(link) <= 300),
  status     text not null default 'open' check (status in ('open', 'done')),
  created_at timestamptz not null default now(),
  done_at    timestamptz
);
create index if not exists contact_messages_open on public.contact_messages (created_at desc) where status = 'open';
create index if not exists contact_messages_user on public.contact_messages (user_id, created_at desc);
alter table public.contact_messages enable row level security;
revoke all on public.contact_messages from public, anon, authenticated;

-- Anyone with a session, guests too (an appeal shouldn't need an account). Three a day each.
create or replace function public.send_contact(body text, link text default null, topic text default 'other')
returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  b   text := btrim(regexp_replace(coalesce(body, ''), '\s+', ' ', 'g'));
  l   text := nullif(btrim(coalesce(link, '')), '');
  n   int;
begin
  if uid is null then
    raise exception 'sign in first' using errcode = '28000';
  end if;
  if char_length(b) < 5 or char_length(b) > 1000 then
    raise exception 'write between 5 and 1000 characters' using errcode = '22023';
  end if;
  if topic is null or topic not in ('appeal', 'report', 'bug', 'idea', 'privacy', 'other') then
    raise exception 'bad topic' using errcode = '22023';
  end if;
  if l is not null and (char_length(l) > 300 or l !~ '^(https://|/)[^\s<>"]*$') then
    raise exception 'that link does not look right' using errcode = '22023';
  end if;
  select count(*) into n from public.contact_messages c where c.user_id = uid and c.created_at > now() - interval '1 day';
  if n >= 3 then
    raise exception 'that is enough messages for today' using errcode = '22023';
  end if;
  insert into public.contact_messages (user_id, topic, body, link) values (uid, topic, b, l);
end $$;

-- Moderators: open messages, newest first, with who sent them (their @name if they have one) and whether they have
-- an account. done: mark one handled.
create or replace function public.contact_inbox()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not verd_private.is_mod(auth.uid()) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', c.id, 'topic', c.topic, 'body', c.body, 'link', c.link,
                                        'from', verd_private.handle(c.user_id), 'account', verd_private.real(c.user_id),
                                        't', verd_private.ms(c.created_at)) order by c.created_at desc)
      from (select * from public.contact_messages x where x.status = 'open' order by x.created_at desc limit 100) c), '[]'::jsonb);
end $$;

create or replace function public.close_contact(mid bigint)
returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if not verd_private.is_mod(auth.uid()) then
    raise exception 'moderators only' using errcode = '42501';
  end if;
  update public.contact_messages set status = 'done', done_at = now() where id = mid and status = 'open';
end $$;

revoke all on function public.send_contact(text, text, text) from public, anon;
revoke all on function public.contact_inbox() from public, anon;
revoke all on function public.close_contact(bigint) from public, anon;
grant execute on function public.send_contact(text, text, text) to authenticated;
grant execute on function public.contact_inbox() to authenticated;
grant execute on function public.close_contact(bigint) to authenticated;

-- ---------- Done ----------
-- Tells the API about these functions straight away, then says which version just ran: the SQL Editor shows this
-- line as the result. "Success. No rows returned" instead means an older copy of this file ran.
notify pgrst, 'reload schema';
select 'Verd is set up, with posting and v2 (setup.sql of 2026-12-02, with questions in the database to April 29, usernames, blocks, answers from friends, live counts, account deletion, tomorrow''s topic, photo posts for friends, link pictures for World posts, reward events, the question queue, early reads, comments on daily questions, reports with reasons and a contact inbox). New posts '
       || case when verd_private.review_first() then 'wait for review.' else 'go live at once.' end
       || case when verd_private.photos_on() then ' Photo posts are on.' else ' Photo posts are off.' end as result;
