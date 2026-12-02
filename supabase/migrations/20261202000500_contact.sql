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
