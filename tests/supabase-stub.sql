-- Just enough of Supabase for tests/db.test.mjs to run setup.sql on a plain local Postgres:
-- the anon/authenticated roles, auth.users, auth.uid() (same definition Supabase uses) and
-- Supabase's default grants (every new table and function granted to the browser roles,
-- so setup.sql has to lock things down itself, exactly like on the real thing).
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
end $$;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, is_anonymous boolean not null default true, email text);
alter table auth.users add column if not exists email text;
-- Supabase keeps when each account was made; Debates weigh votes by account age.
alter table auth.users add column if not exists created_at timestamptz not null default now();
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
-- Realtime, as far as setup.sql uses it: realtime.send() writes a broadcast into realtime.messages, and a client
-- may read (hear) one only where a policy on realtime.messages allows it, with realtime.topic() = its channel.
create schema if not exists realtime;
create table if not exists realtime.messages (
  id          bigint generated always as identity primary key,
  topic       text not null,
  extension   text not null,
  event       text,
  payload     jsonb,
  private     boolean default false,
  inserted_at timestamptz not null default now()
);
alter table realtime.messages enable row level security;
create or replace function realtime.topic() returns text language sql stable as $$
  select nullif(current_setting('realtime.topic', true), '')
$$;
create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
language sql as $$
  insert into realtime.messages (topic, extension, event, payload, private) values (topic, 'broadcast', event, payload, private)
$$;
grant usage on schema realtime to anon, authenticated;
grant select, insert on realtime.messages to anon, authenticated;
grant execute on function realtime.topic() to anon, authenticated;
