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
