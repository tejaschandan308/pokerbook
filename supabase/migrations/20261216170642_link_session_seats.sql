-- Existing history stays intact. A seat can belong to only one account.
begin;
create unique index pb_games_one_owner_per_seat on public.pb_games(player_id);
create index pb_games_session_idx on public.pb_games(session_id);
revoke insert on public.pb_games from authenticated, anon, public;

create table private.pb_seat_requests (
  owner uuid references public.pb_profiles(owner) on delete cascade,
  session_id uuid references public.sessions(id) on delete cascade,
  player_id uuid not null references public.players(id) on delete cascade,
  primary key(session_id,owner)
);
create index pb_seat_requests_player_idx on private.pb_seat_requests(player_id);
alter table private.pb_seat_requests enable row level security;
revoke all on private.pb_seat_requests from public, anon, authenticated;

-- Only @handles are reservations. Display names never establish identity.
-- Lock the session in the same order as the host roster and final-count RPCs.
create function public.pb_join_table(p_session_id uuid, p_action text default 'join', p_player_id uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  nickname text;
  seat uuid;
  requested uuid;
  available jsonb;
begin
  select handle into nickname from public.pb_profiles where owner=me;
  if nickname is null then return jsonb_build_object('state','profile'); end if;
  perform 1 from public.sessions where id=p_session_id and status='active' for update;
  if not found then return jsonb_build_object('state','closed'); end if;

  select player_id into seat from public.pb_games where owner=me and session_id=p_session_id;
  if seat is null then
    select id into seat from public.players
      where session_id=p_session_id and lower(btrim(name))='@'||nickname;
    if seat is not null then
      insert into public.pb_games(owner,session_id,player_id) values(me,p_session_id,seat);
      delete from private.pb_seat_requests where session_id=p_session_id and owner=me;
    end if;
  end if;
  if seat is not null then
    return jsonb_build_object('state','linked','seat',seat,'handle',nickname);
  end if;

  select coalesce(jsonb_agg(p.id),'[]'::jsonb) into available
  from public.players p
  where p.session_id=p_session_id and btrim(p.name) !~ '^@[a-zA-Z0-9_]{3,20}$'
    and not exists(select from public.pb_games g where g.player_id=p.id);

  if p_action='request' then
    if p_player_id is null or not (available ? p_player_id::text) then
      raise exception 'Seat unavailable';
    end if;
    insert into private.pb_seat_requests(owner,session_id,player_id) values(me,p_session_id,p_player_id)
      on conflict(session_id,owner) do update set player_id=excluded.player_id;
  elsif p_action='cancel' then
    delete from private.pb_seat_requests where session_id=p_session_id and owner=me;
  end if;
  select player_id into requested from private.pb_seat_requests where session_id=p_session_id and owner=me;
  return jsonb_build_object('state','viewer','handle',nickname,'available',available,'requested',requested);
end $$;

-- Hosts may approve only the specific seat a signed-in player requested.
create function public.pb_host_seats(p_session_id uuid, p_pin text, p_handle text default null,
  p_player_id uuid default null, p_approve boolean default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  applicant uuid;
begin
  perform private.assert_host(p_session_id,p_pin,p_approve is not null);
  if not exists(select from public.sessions where id=p_session_id and status='active' and host_pin is not null)
    then return '[]'::jsonb; end if;
  if p_approve is not null then
    select r.owner into applicant from private.pb_seat_requests r
      join public.pb_profiles f on f.owner=r.owner
      join public.players p on p.id=r.player_id and p.session_id=r.session_id
      where r.session_id=p_session_id and r.player_id=p_player_id and f.handle=p_handle
        and btrim(p.name) !~ '^@[a-zA-Z0-9_]{3,20}$';
    if applicant is null then raise exception 'Request no longer available'; end if;
    if p_approve then
      insert into public.pb_games(owner,session_id,player_id) values(applicant,p_session_id,p_player_id);
    end if;
    delete from private.pb_seat_requests where session_id=p_session_id
      and (owner=applicant or (p_approve and player_id=p_player_id));
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('handle',f.handle,'seat',r.player_id)),'[]'::jsonb)
    from private.pb_seat_requests r join public.pb_profiles f on f.owner=r.owner
    where r.session_id=p_session_id);
end $$;

create function private.pb_clear_seat_requests() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from private.pb_seat_requests where session_id=new.id;
  return new;
end $$;
revoke all on function private.pb_clear_seat_requests() from public,anon,authenticated;
create trigger pb_clear_seat_requests after update of status on public.sessions
  for each row when (new.status='ended') execute function private.pb_clear_seat_requests();

revoke all on function public.pb_join_table(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.pb_join_table(uuid,text,uuid) to authenticated;
revoke all on function public.pb_host_seats(uuid,text,text,uuid,boolean) from public,anon,authenticated;
grant execute on function public.pb_host_seats(uuid,text,text,uuid,boolean) to anon,authenticated;
commit;
