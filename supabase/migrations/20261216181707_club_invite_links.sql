begin;

create table private.pb_invite_links (
  club uuid primary key references private.pb_clubs on delete cascade,
  token uuid unique not null default gen_random_uuid(),
  expires timestamptz not null default (now() + interval '7 days')
);
alter table private.pb_invite_links enable row level security;
revoke all on private.pb_invite_links from public, anon, authenticated;

-- Removing an accepted player also invalidates any link they might still have.
create function private.pb_invalidate_link() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if old.accepted and old.person is distinct from auth.uid() then
    delete from private.pb_invite_links where club=old.club;
  end if;
  return old;
end $$;
revoke all on function private.pb_invalidate_link() from public,anon,authenticated;
create trigger pb_member_removed after delete on private.pb_members
for each row execute function private.pb_invalidate_link();

create function public.pb_invite_link(p_action text,p_club uuid default null,p_token uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid:=auth.uid();
  target uuid;
  result jsonb;
begin
  if me is null then raise exception 'Sign in required'; end if;
  if p_action in ('get','create','revoke') then
    perform 1 from private.pb_clubs where id=p_club and creator=me for update;
    if not found then raise exception 'Owner required'; end if;
    if p_action='revoke' then
      delete from private.pb_invite_links where club=p_club;
      return null;
    elsif p_action='create' then
      delete from private.pb_invite_links where club=p_club and expires<=clock_timestamp();
      insert into private.pb_invite_links(club) values(p_club) on conflict (club) do nothing;
    end if;
    select jsonb_build_object('token',token,'expires',expires) into result
    from private.pb_invite_links where club=p_club and expires>clock_timestamp();
    return result;
  end if;
  if p_action is null or p_action not in ('preview','join') then raise exception 'Unknown action'; end if;
  -- Serialize joins with owner revocations and removals, then check freshness.
  select club into target from private.pb_invite_links where token=p_token;
  perform 1 from private.pb_clubs where id=target for update;
  select jsonb_build_object('id',c.id,'name',c.name,'host',f.handle) into result
    from private.pb_invite_links l join private.pb_clubs c on c.id=l.club
    join public.pb_profiles f on f.owner=c.creator
    where l.club=target and l.token=p_token and l.expires>clock_timestamp();
  if result is null then raise exception 'Invite unavailable'; end if;
  if p_action='join' then
    if not exists(select from public.pb_profiles where owner=me) then raise exception 'Profile required'; end if;
    insert into private.pb_members(club,person,accepted) values(target,me,true)
      on conflict (club,person) do update set accepted=true;
  end if;
  return result;
end $$;
revoke all on function public.pb_invite_link(text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.pb_invite_link(text,uuid,uuid) to authenticated;
commit;
