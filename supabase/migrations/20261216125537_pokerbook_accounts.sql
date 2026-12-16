-- Apply once after the existing PIN and access cutover.
begin;
create table public.pb_profiles (
  owner uuid primary key default auth.uid() references auth.users on delete cascade,
  handle text unique not null check(handle ~ '^[a-z0-9_]{3,20}$')
);
create table public.pb_requests (
  sender text references public.pb_profiles(handle) on delete cascade,
  recipient text references public.pb_profiles(handle) on delete cascade,
  primary key(sender,recipient), check(sender <> recipient)
);
create table public.pb_games (
  owner uuid default auth.uid() references auth.users on delete cascade,
  session_id uuid references public.sessions on delete cascade,
  player_id uuid not null references public.players on delete cascade,
  primary key(owner,session_id)
);
alter table public.pb_profiles enable row level security;
alter table public.pb_requests enable row level security;
alter table public.pb_games enable row level security;
revoke all on public.pb_profiles, public.pb_requests, public.pb_games from public,anon,authenticated;
grant select,insert on public.pb_profiles to authenticated;
grant select,insert,delete on public.pb_requests,public.pb_games to authenticated;
create policy personal on public.pb_profiles for all to authenticated using(owner=auth.uid()) with check(owner=auth.uid());
create policy participants on public.pb_requests for all to authenticated
 using(exists(select from public.pb_profiles where handle in(sender,recipient)))
 with check(exists(select from public.pb_profiles where handle=sender));
create policy history on public.pb_games for all to authenticated using(owner=auth.uid())
 with check(owner=auth.uid() and exists(select from public.players p join public.sessions s on s.id=p.session_id
 where p.id=pb_games.player_id and s.id=pb_games.session_id and s.status='ended'));

create function public.pb_board() returns table(handle text,games bigint,wins bigint)
language sql stable security definer set search_path='' as $$
 select f.handle,count(p.id),count(*) filter(where p.final_chips > p.total_buy_ins::bigint*s.buy_in_amount)
 from public.pb_profiles me join public.pb_profiles f on f.owner=me.owner or exists(
   select from public.pb_requests a join public.pb_requests b on a.sender=b.recipient and a.recipient=b.sender
   where a.sender=me.handle and a.recipient=f.handle)
 left join public.pb_games g on g.owner=f.owner
 left join public.sessions s on s.id=g.session_id and s.status='ended'
 left join public.players p on p.id=g.player_id and p.session_id=s.id and p.final_chips is not null
 where me.owner=auth.uid() group by f.handle order by 3 desc,1
$$;
revoke all on function public.pb_board() from public,anon;
grant execute on function public.pb_board() to authenticated;
commit;
