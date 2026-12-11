-- ════════════════════════════════════════════════════════════════════════════
-- 028 · Clients per team
--
--   • clients.team ('legal' | 'accounting'): each team has its own client list,
--     like its own board (027). Every existing client is Legal's. A client that
--     works with both teams is added to each team separately.
--   • Members see, add, edit and delete only their own team's clients; admins
--     manage every team's. A client can't be moved to the other team.
--   • Billing terms (client_billing, 024) stay attached to the client row, so a
--     client in both teams has separate terms in each.
--
-- Run once in Supabase → SQL Editor after 027. Safe to re-run.
-- ════════════════════════════════════════════════════════════════════════════
begin;

alter table public.clients add column if not exists team text not null default 'legal';
alter table public.clients drop constraint if exists clients_team_check;
alter table public.clients add constraint clients_team_check check (team in ('legal', 'accounting'));
create index if not exists clients_team_idx on public.clients (team);

drop policy if exists "members manage clients" on public.clients;
drop policy if exists "members read team clients" on public.clients;
drop policy if exists "members add team clients" on public.clients;
drop policy if exists "members edit team clients" on public.clients;
drop policy if exists "members delete team clients" on public.clients;
create policy "members read team clients" on public.clients for select to authenticated
  using ((select public.is_admin()) or ((select public.is_member()) and team = (select public.current_member_team())));
create policy "members add team clients" on public.clients for insert to authenticated
  with check ((select public.is_admin()) or ((select public.is_member()) and team = (select public.current_member_team())));
create policy "members edit team clients" on public.clients for update to authenticated
  using ((select public.is_admin()) or ((select public.is_member()) and team = (select public.current_member_team())))
  with check ((select public.is_admin()) or ((select public.is_member()) and team = (select public.current_member_team())));
create policy "members delete team clients" on public.clients for delete to authenticated
  using ((select public.is_admin()) or ((select public.is_member()) and team = (select public.current_member_team())));

-- No moving a client — or a task (027) — to the other team, not even by admins.
create or replace function public.keep_team() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.team is distinct from old.team then
    raise exception 'A % cannot be moved to another team.', case tg_table_name when 'clients' then 'client' else 'task' end
      using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists keep_team on public.clients;
create trigger keep_team before update of team on public.clients
  for each row execute function public.keep_team();
drop trigger if exists keep_team on public.projects;
create trigger keep_team before update of team on public.projects
  for each row execute function public.keep_team();

commit;
