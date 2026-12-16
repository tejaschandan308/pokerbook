begin;
-- Keep small raster thumbnails under the same access controls as profile names.
alter table public.pb_profiles
  add column display_name text check (
    char_length(display_name) between 1 and 48
    and display_name=btrim(display_name)
    and display_name !~ '[[:cntrl:]]'
  ),
  add column avatar text check (
    octet_length(avatar) <= 98304
    and avatar ~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]+={0,2}$'
  );

-- The existing personal policy checks owner=auth.uid() on both old and new rows.
grant update(display_name, avatar) on public.pb_profiles to authenticated;

create function public.pb_profile_cards()
returns table(handle text,display_name text,avatar text)
language sql stable security definer set search_path='' as $$
  select f.handle,f.display_name,f.avatar
  from public.pb_profiles me
  join public.pb_requests a on a.sender=me.handle
  join public.pb_requests b on b.sender=a.recipient and b.recipient=me.handle
  join public.pb_profiles f on f.handle=a.recipient
  where me.owner=auth.uid()
$$;
revoke all on function public.pb_profile_cards() from public,anon,authenticated;
grant execute on function public.pb_profile_cards() to authenticated;
commit;
