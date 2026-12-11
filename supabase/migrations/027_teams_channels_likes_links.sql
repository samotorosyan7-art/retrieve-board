-- ════════════════════════════════════════════════════════════════════════════
-- 027 · Team workspaces, editable chat channels, comment likes, task links
--
--   • Teams: team_members.team and projects.team ('legal' | 'accounting').
--     Everyone and everything that exists today is Legal. Members see only their
--     own team's tasks (and comments, files, history and activity on them);
--     admins see every team and switch between them in the app.
--     Members can create tasks only in their own team and can't move a task to
--     another team. (Clients are split per team in 028.)
--   • Chat stays shared by both teams. Channels move from the app's code into
--     chat_channels: admins create, rename and delete them and choose who is in
--     each one, by team (everyone in Legal / Accounting, now and later) and/or
--     person by person. Admins can open every channel. The old "billing" rule
--     (admins only) becomes a channel whose members are today's admins.
--     DMs are unchanged.
--   • Comment likes: task_comments.likes holds the ids of members who gave the
--     comment a thumbs up. toggle_comment_like() adds or removes the caller.
--   • Task links: projects.links, a list of { url, label } (http/https only).
--
-- Run once in Supabase → SQL Editor after 026, then deploy the matching app.
-- Safe to re-run.
-- ════════════════════════════════════════════════════════════════════════════
begin;

-- ── 1. Teams ────────────────────────────────────────────────────────────────
alter table public.team_members add column if not exists team text not null default 'legal';
alter table public.team_members drop constraint if exists team_members_team_check;
alter table public.team_members add constraint team_members_team_check check (team in ('legal', 'accounting'));

alter table public.projects add column if not exists team text not null default 'legal';
alter table public.projects drop constraint if exists projects_team_check;
alter table public.projects add constraint projects_team_check check (team in ('legal', 'accounting'));
create index if not exists projects_team_idx on public.projects (team);

alter table public.activity add column if not exists team text not null default 'legal';
alter table public.activity drop constraint if exists activity_team_check;
alter table public.activity add constraint activity_team_check check (team in ('legal', 'accounting'));

create or replace function public.current_member_team() returns text
language sql stable security definer set search_path = public as $$
  select team from public.team_members where id = public.current_member_id()
$$;
revoke execute on function public.current_member_team() from public, anon;
grant execute on function public.current_member_team() to authenticated;

-- Tasks: the rules from 025, plus "only your own team's tasks" for everyone but admins.
drop policy if exists "members read visible matters" on public.projects;
create policy "members read visible matters" on public.projects for select to authenticated
  using ((select public.is_admin()) or ((select public.is_member())
    and team = (select public.current_member_team())
    and (not is_private or created_by = (select public.current_member_id()) or supervisor = (select public.current_member_id()))
    and case when (select public.is_administration())
      then coalesce(to_jsonb(assignees), '[]'::jsonb) ? (select public.current_member_id())
        or created_by = (select public.current_member_id()) or supervisor = (select public.current_member_id())
      else not (coalesce(to_jsonb(assignees), '[]'::jsonb) ?| (select public.administration_member_ids()))
    end));

drop policy if exists "members update visible matters" on public.projects;
create policy "members update visible matters" on public.projects for update to authenticated
  using ((select public.is_admin()) or ((select public.is_member())
    and team = (select public.current_member_team())
    and (not is_private or created_by = (select public.current_member_id()) or supervisor = (select public.current_member_id()))
    and case when (select public.is_administration())
      then coalesce(to_jsonb(assignees), '[]'::jsonb) ? (select public.current_member_id())
        or created_by = (select public.current_member_id()) or supervisor = (select public.current_member_id())
      else not (coalesce(to_jsonb(assignees), '[]'::jsonb) ?| (select public.administration_member_ids()))
    end))
  with check ((select public.is_admin()) or ((select public.is_member()) and team = (select public.current_member_team())));

drop policy if exists "members create matters" on public.projects;
create policy "members create matters" on public.projects for insert to authenticated
  with check ((select public.is_admin()) or ((select public.is_member()) and team = (select public.current_member_team())));

-- Same rules for a given member (notifications, 021) and for the signed-in one (017).
create or replace function public.member_can_see_task(mid text, pid text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.projects p
    join public.team_members t on t.id = mid
    where p.id = pid and (t.is_admin or (
      p.team = t.team
      and (not p.is_private or p.created_by = mid or p.supervisor = mid)
      and case when t.is_administration
        then coalesce(to_jsonb(p.assignees), '[]'::jsonb) ? mid or p.created_by = mid or p.supervisor = mid
        else not public.is_administration_task(to_jsonb(p.assignees))
      end)))
$$;
revoke execute on function public.member_can_see_task(text, text) from public, anon, authenticated;

-- Activity: members see their own team's entries (plus the Administration rules from 017).
drop policy if exists "members read activity" on public.activity;
create policy "members read activity" on public.activity for select to authenticated
  using ((select public.is_member()) and ((select public.is_admin())
    or (team = (select public.current_member_team()) and (
      ((select public.is_administration()) and (restricted or who = (select public.current_member_id())))
      or (not (select public.is_administration()) and not restricted)))));

-- ── 2. Chat channels ────────────────────────────────────────────────────────
create table if not exists public.chat_channels (
  id          text primary key check (id ~ '^[a-z0-9_-]{1,40}$' and id not like 'dm\_%'),
  name        text not null check (length(btrim(name)) between 1 and 40),
  description text not null default '' check (length(description) <= 200),
  icon        text not null default 'hash' check (length(icon) <= 20),
  -- Everyone in these teams is in the channel (including people who join the team later)…
  teams       text[] not null default '{}' check (teams <@ array['legal', 'accounting']),
  -- …plus these members, one by one.
  members     text[] not null default '{}' check (cardinality(members) <= 200),
  position    integer not null default 0,
  created_by  text,
  created_at  timestamptz not null default now()
);

-- Today's channels (they were hard-coded in the app). Billing was admins only.
insert into public.chat_channels (id, name, description, icon, teams, members, position) values
  ('general', 'General',     'Firm-wide announcements', 'building', array['legal', 'accounting'], '{}', 0),
  ('matters', 'Cases',       'Case discussion',         'scale',    array['legal', 'accounting'], '{}', 1),
  ('billing', 'Billing',     'Invoices & financials',   'receipt',  '{}',
    array(select id from public.team_members where is_admin or is_billing order by id), 2),
  ('admin',   'Admin & Ops', 'Internal office topics',  'settings', array['legal', 'accounting'], '{}', 3),
  ('random',  'Random',      'Off-topic',               'coffee',   array['legal', 'accounting'], '{}', 4)
on conflict (id) do nothing;

-- Channels the signed-in member is in: admins are in all of them.
create or replace function public.my_chat_channels() returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(c.id), '{}')
  from public.chat_channels c
  join public.team_members t on t.id = public.current_member_id()
  where t.is_admin or t.id = any (c.members) or t.team = any (c.teams)
$$;
revoke execute on function public.my_chat_channels() from public, anon;
grant execute on function public.my_chat_channels() to authenticated;

-- Replaces the 'billing' rule from 002; DMs unchanged. Used by sending, deleting and chat files (013, 014).
create or replace function public.can_access_room(room text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_member() and case
    when room like 'dm\_%' then public.current_member_id() = any (string_to_array(substr(room, 4), '__'))
    else room = any (public.my_chat_channels())
  end
$$;

drop policy if exists "members read their rooms" on public.messages;
create policy "members read their rooms" on public.messages for select to authenticated
  using ((select public.is_member()) and case
    when room_id like 'dm\_%' then (select public.current_member_id()) = any (string_to_array(substr(room_id, 4), '__'))
    else room_id = any ((select public.my_chat_channels())::text[])
  end);

alter table public.chat_channels enable row level security;
revoke all on public.chat_channels from anon;
grant select, insert, update on public.chat_channels to authenticated;

drop policy if exists "members read their channels" on public.chat_channels;
drop policy if exists "admins create channels" on public.chat_channels;
drop policy if exists "admins update channels" on public.chat_channels;
create policy "members read their channels" on public.chat_channels for select to authenticated
  using ((select public.is_admin()) or id = any ((select public.my_chat_channels())::text[]));
create policy "admins create channels" on public.chat_channels for insert to authenticated
  with check ((select public.is_admin()));
create policy "admins update channels" on public.chat_channels for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- Deleting a channel removes its messages and read markers too (admins only).
-- Files sent in it stay in storage, reachable by nobody but admins.
create or replace function public.delete_chat_channel(channel text) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Only admins can delete channels.' using errcode = '42501';
  end if;
  delete from public.messages where room_id = channel;
  delete from public.chat_reads where room_id = channel;
  delete from public.chat_channels where id = channel;
end $$;
revoke execute on function public.delete_chat_channel(text) from public, anon;
grant execute on function public.delete_chat_channel(text) to authenticated;

-- Live: channel changes go out on the chat topic (018); members re-read the row, so RLS decides who sees it.
drop trigger if exists live_broadcast on public.chat_channels;
create trigger live_broadcast after insert or update or delete on public.chat_channels
  for each row execute function public.broadcast_change('live:chat');

-- Unread counts (026) with the channel rule instead of 'billing'.
create or replace function public.chat_unread_counts() returns table (room_id text, unread bigint)
language sql stable security definer set search_path = public as $$
  with recursive
  me as (select public.current_member_id() as id, public.my_chat_channels() as channels),
  rooms as (
    (select m.room_id from public.messages m order by m.room_id limit 1)
    union all
    select (select m.room_id from public.messages m where m.room_id > r.room_id order by m.room_id limit 1)
    from rooms r where r.room_id is not null
  ),
  visible as (
    select r.room_id, me.id as member_id
    from rooms r cross join me
    where r.room_id is not null and me.id is not null and case
      when r.room_id like 'dm\_%' then me.id = any (string_to_array(substr(r.room_id, 4), '__'))
      else r.room_id = any (me.channels)
    end
  )
  select v.room_id, c.n
  from visible v
  left join public.chat_reads cr on cr.member_id = v.member_id and cr.room_id = v.room_id
  cross join lateral (
    select count(*) as n from (
      select 1 from public.messages m
      where m.room_id = v.room_id
        and m.created_at > coalesce(cr.last_read_at, '-infinity'::timestamptz)
        and m.sender_id is distinct from v.member_id
        and m.deleted_at is null
      limit 100
    ) x
  ) c
  where c.n > 0
$$;
revoke execute on function public.chat_unread_counts() from public, anon;
grant execute on function public.chat_unread_counts() to authenticated;

-- ── 3. Comment likes ────────────────────────────────────────────────────────
alter table public.task_comments add column if not exists likes text[] not null default '{}';

-- Comments can't be edited directly, so this is the only way to change likes: it adds or removes the caller.
create or replace function public.toggle_comment_like(comment uuid) returns text[]
language plpgsql volatile security definer set search_path = public as $$
declare me text := public.current_member_id(); result text[];
begin
  if me is null or not exists (
    select 1 from public.task_comments c where c.id = comment and public.member_can_see_task(me, c.project_id)
  ) then
    raise exception 'Comment not found.' using errcode = '42501';
  end if;
  update public.task_comments
  set likes = case when me = any (likes) then array_remove(likes, me) else array_append(likes, me) end
  where id = comment
  returning likes into result;
  return result;
end $$;
revoke execute on function public.toggle_comment_like(uuid) from public, anon;
grant execute on function public.toggle_comment_like(uuid) to authenticated;

-- ── 4. Task links ───────────────────────────────────────────────────────────
create or replace function public.task_links_valid(links jsonb) returns boolean
language sql immutable as $$
  select jsonb_typeof(links) = 'array' and jsonb_array_length(links) <= 30 and not exists (
    select 1 from jsonb_array_elements(links) l
    where jsonb_typeof(l) <> 'object'
       or coalesce(l ->> 'url', '') !~* '^https?://'
       or length(l ->> 'url') > 2000
       or length(coalesce(l ->> 'label', '')) > 200
  )
$$;

alter table public.projects add column if not exists links jsonb not null default '[]'::jsonb;
alter table public.projects drop constraint if exists projects_links_check;
alter table public.projects add constraint projects_links_check check (public.task_links_valid(links));

commit;
