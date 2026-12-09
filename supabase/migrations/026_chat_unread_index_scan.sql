-- ════════════════════════════════════════════════════════════════════════════
-- 026 · Unread chat counts without reading the whole messages table
--
--   • chat_unread_counts() (005, 025) joined every message ever sent against
--     chat_reads and checked the messages policy row by row, so each call read
--     the full chat history. It runs on every app load, every realtime
--     reconnect and when a tab comes back, for every member, so it got more
--     expensive as chat history grew and kept using up the Disk IO budget.
--   • Now it lists the rooms by skipping through messages_room_created_idx
--     (one index probe per room), keeps only rooms the caller may see (same
--     rules as can_access_room, 002), and counts each room's unread messages
--     with an index range scan that reads only messages after last_read_at.
--   • A room's count stops at 100; the app shows anything over 99 as "99+".
--   • Same name, arguments and result, so no app change is needed.
--
-- Run once in Supabase → SQL Editor after 025. Safe to re-run.
-- ════════════════════════════════════════════════════════════════════════════
begin;

create or replace function public.chat_unread_counts() returns table (room_id text, unread bigint)
language sql stable security definer set search_path = public as $$
  with recursive
  me as (select public.current_member_id() as id, public.is_billing() as billing),
  -- Distinct room ids via the (room_id, created_at) index: one probe per room, not one row per message.
  rooms as (
    (select m.room_id from public.messages m order by m.room_id limit 1)
    union all
    select (select m.room_id from public.messages m where m.room_id > r.room_id order by m.room_id limit 1)
    from rooms r where r.room_id is not null
  ),
  -- Runs as the definer (row-level security doesn't apply), so the room rules are checked here.
  visible as (
    select r.room_id, me.id as member_id
    from rooms r cross join me
    where r.room_id is not null and me.id is not null and case
      when r.room_id like 'dm\_%' then me.id = any (string_to_array(substr(r.room_id, 4), '__'))
      when r.room_id = 'billing'  then me.billing
      else true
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

commit;
