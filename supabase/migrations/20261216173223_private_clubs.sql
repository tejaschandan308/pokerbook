begin;

-- Keep all club metadata outside the API schema.
create table private.pb_clubs (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  creator uuid references public.pb_profiles(owner) on delete set null
);
create table private.pb_members (
  club uuid references private.pb_clubs on delete cascade,
  person uuid references public.pb_profiles(owner) on delete cascade,
  accepted boolean not null default false,
  primary key (club,person)
);
create index pb_member_inbox on private.pb_members(person);
create table private.pb_series (
  id uuid primary key default gen_random_uuid(),
  club uuid not null references private.pb_clubs,
  title text not null check (char_length(title) between 1 and 60),
  buyin integer not null check(buyin between 1 and 1000000),
  starts timestamptz not null,
  cadence integer not null check (cadence in (0,7,14))
);
create index pb_series_by_club on private.pb_series(club);
create table private.pb_tables (
  session_id uuid primary key references public.sessions on delete cascade,
  club uuid not null references private.pb_clubs
);
create index pb_club_history on private.pb_tables(club);
alter table private.pb_clubs enable row level security;
alter table private.pb_members enable row level security;
alter table private.pb_series enable row level security;
alter table private.pb_tables enable row level security;
revoke all on private.pb_clubs,private.pb_members,private.pb_series,private.pb_tables from public,anon,authenticated;

-- Ordinary sessions stay link-shareable. Apply the same check to definer RPCs
-- that bypass RLS, even when a non-member knows a real host PIN.
create function public.pb_can_view(p_session_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(
    select from public.sessions s left join private.pb_tables t on t.session_id=s.id
    where s.id=p_session_id and (t.club is null or exists(
      select from private.pb_members m where m.club=t.club and m.person=auth.uid() and m.accepted
    ))
  )
$$;
revoke all on function public.pb_can_view(uuid) from public;
grant execute on function public.pb_can_view(uuid) to anon,authenticated;
alter policy sessions_public_read on public.sessions using (public.pb_can_view(id));
alter policy players_public_read on public.players using (public.pb_can_view(session_id));

create or replace function private.assert_host(p_session_id uuid,p_pin text,p_lock boolean default false)
returns void language plpgsql set search_path='' as $$
declare stored text;
begin
  if not public.pb_can_view(p_session_id) then raise exception 'session not found'; end if;
  if p_lock then
    select host_pin into stored from public.sessions where id=p_session_id for update;
  else
    select host_pin into stored from public.sessions where id=p_session_id;
  end if;
  if not found then raise exception 'session not found'; end if;
  if stored is not null and stored is distinct from p_pin then raise exception 'invalid pin'; end if;
end $$;

create or replace function public.session_has_pin(p_session_id uuid) returns boolean
language sql security definer set search_path='' as $$
 select public.pb_can_view(p_session_id) and exists(
   select from public.sessions where id=p_session_id and host_pin is not null)
$$;
create or replace function public.verify_session_pin(p_session_id uuid,p_pin text) returns boolean
language sql security definer set search_path='' as $$
 select public.pb_can_view(p_session_id) and exists(
   select from public.sessions where id=p_session_id and (host_pin is null or host_pin=p_pin))
$$;

alter function public.finalize_session_with_pin(uuid,text,jsonb) set schema private;
alter function public.pb_join_table(uuid,text,uuid) set schema private;
revoke all on function private.finalize_session_with_pin(uuid,text,jsonb),private.pb_join_table(uuid,text,uuid)
 from public,anon,authenticated;
create function public.finalize_session_with_pin(p_session_id uuid,p_pin text,p_counts jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not public.pb_can_view(p_session_id) then raise exception 'session not found'; end if;
  return private.finalize_session_with_pin(p_session_id,p_pin,p_counts);
end $$;
create function public.pb_join_table(p_session_id uuid,p_action text default 'join',p_player_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if not public.pb_can_view(p_session_id) then raise exception 'session not found'; end if;
  return private.pb_join_table(p_session_id,p_action,p_player_id);
end $$;
revoke all on function public.finalize_session_with_pin(uuid,text,jsonb),public.pb_join_table(uuid,text,uuid)
 from public,anon,authenticated;
grant execute on function public.finalize_session_with_pin(uuid,text,jsonb) to anon,authenticated;
grant execute on function public.pb_join_table(uuid,text,uuid) to authenticated;

-- Next occurrence on or after today in India. Starting a game advances the
-- series transactionally. Unplayed past repeats never accumulate as games.
create function private.pb_next_game(starts timestamptz, cadence integer)
returns timestamptz language sql stable set search_path='' set timezone='Asia/Kolkata' as $$
 select case when cadence=0 then starts else
   starts + (greatest(0,ceil((current_date-starts::date)::numeric/cadence))::int*cadence)*interval '1 day'
 end
$$;
revoke all on function private.pb_next_game(timestamptz,integer) from public,anon,authenticated;

create function public.pb_club_action(p_action text,p_club uuid default null,p_data jsonb default '{}')
returns uuid language plpgsql security definer set search_path='' as $$
declare
  me uuid:=auth.uid();
  my_handle text;
  target uuid;
  creator_id uuid;
  label text:=btrim(p_data->>'name');
  game_time timestamptz;
begin
  select handle into my_handle from public.pb_profiles where owner=me;
  if my_handle is null then raise exception 'Create a profile first'; end if;
  if p_action='create' then
    insert into private.pb_clubs(name,creator) values(label,me) returning id into p_club;
    insert into private.pb_members values(p_club,me,true);
    return p_club;
  end if;
  select creator into creator_id from private.pb_clubs where id=p_club for update;
  if not found then raise exception 'Club unavailable'; end if;
  if p_action='accept' then
    update private.pb_members set accepted=true where club=p_club and person=me and not accepted;
    if not found then raise exception 'Invitation unavailable'; end if;
    return p_club;
  end if;
  if p_action in ('leave','decline') and creator_id is distinct from me then
    delete from private.pb_members where club=p_club and person=me and accepted=(p_action='leave');
      delete from private.pb_seat_requests r using private.pb_tables t
        where t.session_id=r.session_id and t.club=p_club and r.owner=me;
    return null;
  end if;
  if creator_id is distinct from me then raise exception 'Owner required'; end if;
  if p_action in ('invite','remove') then
    select owner into target from public.pb_profiles where handle=p_data->>'handle';
    if target is null or target=me then raise exception 'Invalid member'; end if;
    if p_action='invite' then
      if not exists(select from public.pb_requests a join public.pb_requests b
         on b.sender=a.recipient and b.recipient=a.sender
         where a.sender=my_handle and a.recipient=p_data->>'handle') then
        raise exception 'Mutual friends only';
      end if;
      insert into private.pb_members(club,person) values(p_club,target);
    else
      delete from private.pb_members where club=p_club and person=target;
      delete from private.pb_seat_requests r using private.pb_tables t
        where t.session_id=r.session_id and t.club=p_club and r.owner=target;
    end if;
  elsif p_action='schedule' then
    game_time:=(p_data->>'starts')::timestamptz;
    if not isfinite(game_time) or game_time<=now() then raise exception 'Choose a future time'; end if;
    insert into private.pb_series(club,title,buyin,starts,cadence)
      values(p_club,label,(p_data->>'buyin')::integer,game_time,(p_data->>'cadence')::integer);
  elsif p_action='cancel' then
    delete from private.pb_series where club=p_club and id=(p_data->>'series')::uuid;
  else raise exception 'Unknown action';
  end if;
  return p_club;
end $$;

create function public.pb_start_club_game(p_club uuid,p_series uuid,p_due timestamptz,
 p_name text,p_buy_in_amount integer,p_host_pin text,p_short_code text,p_players jsonb)
returns table(id uuid, short_code text) language plpgsql security definer set search_path='' as $$
declare
  event private.pb_series%rowtype;
  created uuid;
begin
  perform 1 from private.pb_clubs c where c.id=p_club and c.creator=auth.uid() for update;
  if not found then raise exception 'Owner required'; end if;
  if p_series is not null then
    select * into event from private.pb_series e where e.id=p_series and e.club=p_club;
    if not found or private.pb_next_game(event.starts,event.cadence) is distinct from p_due then
      raise exception 'Schedule changed';
    end if;
    p_name:=event.title;
    p_buy_in_amount:=event.buyin;
    if event.cadence=0 then
      delete from private.pb_series as e where e.id=p_series;
    else
      update private.pb_series as e set starts=p_due+event.cadence*interval '24 hours' where e.id=p_series;
    end if;
  end if;
  if exists(select from jsonb_array_elements_text(p_players) n where not exists(
    select from private.pb_members m join public.pb_profiles f on f.owner=m.person
    where m.club=p_club and m.accepted and '@'||f.handle=n.value
  )) then raise exception 'Members only'; end if;
  select s.id into created from public.create_session_with_players(
    p_name,p_buy_in_amount,p_host_pin,p_short_code,p_players) s;
  insert into private.pb_tables values(created,p_club);
  return query select created,p_short_code;
end $$;

-- Pending invites expose only the name and creator. No P&L is shared.
create function public.pb_clubs_home() returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('handle',me.handle,
    'friends',coalesce((select jsonb_agg(a.recipient order by a.recipient)
      from public.pb_requests a join public.pb_requests b
      on b.sender=a.recipient and b.recipient=a.sender where a.sender=me.handle),'[]'),
    'clubs',coalesce((select jsonb_agg(jsonb_build_object(
      'id',c.id,'name',c.name,'owner',host.handle,'accepted',mine.accepted
    ) order by c.name,c.id)
    from private.pb_members mine join private.pb_clubs c on c.id=mine.club
    left join public.pb_profiles host on host.owner=c.creator
    where mine.person=me.owner),'[]'))
  from public.pb_profiles me where me.owner=auth.uid()
$$;

create function public.pb_club_details(p_club uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not exists(select from private.pb_members where person=auth.uid() and club=p_club and accepted)
    then raise exception 'Members only'; end if;
  return jsonb_build_object(
    'members',coalesce((select jsonb_agg(jsonb_build_object(
      'handle',r.handle,'games',r.games,'wins',r.wins
    ) order by r.wins desc,r.games,r.handle) from (
      select f.handle,count(p.id) games,
        count(*) filter(where p.final_chips>p.total_buy_ins::bigint*s.buy_in_amount) wins
      from private.pb_members m join public.pb_profiles f on f.owner=m.person
      left join public.pb_games g on g.owner=m.person
      left join private.pb_tables t on t.session_id=g.session_id and t.club=m.club
      left join public.sessions s on s.id=t.session_id and s.status='ended'
      left join public.players p on p.id=g.player_id and p.session_id=s.id and p.final_chips is not null
      where m.club=p_club and m.accepted group by f.handle
    ) r),'[]'),
    'pending',coalesce((select jsonb_agg(f.handle order by f.handle)
      from private.pb_members m join public.pb_profiles f on f.owner=m.person
      join private.pb_clubs c on c.id=m.club and c.creator=auth.uid()
      where m.club=p_club and not m.accepted),'[]'),
    'series',coalesce((select jsonb_agg(jsonb_build_object(
      'id',e.id,'name',e.title,'buyin',e.buyin,'cadence',e.cadence,
      'due',private.pb_next_game(e.starts,e.cadence)
    ) order by private.pb_next_game(e.starts,e.cadence))
      from private.pb_series e where e.club=p_club),'[]'),
    'games',coalesce((select jsonb_agg(jsonb_build_object(
      'id',s.id,'name',s.name,'status',s.status,'date',s.created_at,'buyin',s.buy_in_amount
    ) order by s.created_at desc)
      from private.pb_tables t join public.sessions s on s.id=t.session_id where t.club=p_club),'[]')
  );
end $$;

revoke all on function public.pb_clubs_home(), public.pb_club_details(uuid),
 public.pb_club_action(text,uuid,jsonb), public.pb_start_club_game(uuid,uuid,timestamptz,text,integer,text,text,jsonb)
 from public,anon,authenticated;
grant execute on function public.pb_clubs_home(), public.pb_club_details(uuid),
 public.pb_club_action(text,uuid,jsonb), public.pb_start_club_game(uuid,uuid,timestamptz,text,integer,text,text,jsonb)
 to authenticated;
commit;
