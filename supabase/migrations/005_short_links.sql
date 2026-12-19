-- 005: Short booking links (/interview and /case) find the active cycle on their own.
-- Safe to run more than once.
create or replace function public_active_cycle() returns uuid
language sql stable security definer set search_path = public as $$
  select id from cycles where status = 'active' order by created_at desc limit 1
$$;
grant execute on function public_active_cycle() to anon, authenticated;
