-- 003: Candidates book their own interview time (replaces Google booking / SignUpGenius).
-- Exec add open times (time, room, interviewer) in the Interviews tab. An open time is a row in
-- slots with no applicant. Candidates open the public booking page, enter the email they applied
-- with, and pick an open time. They only see times, never who is interviewing.
-- Safe to run more than once.

-- Open times for a round, for the public booking page. Times only: no names, no rooms.
-- Several rooms at the same time show as one time; booking takes one of them.
create or replace function public_open_slots(p_cycle uuid, p_round text)
returns table (id uuid, starts_at timestamptz, minutes int)
language sql stable security definer set search_path = public as $$
  select distinct on (s.starts_at) s.id, s.starts_at, s.minutes
  from slots s join cycles c on c.id = s.cycle_id
  where s.cycle_id = p_cycle and s.round = p_round and c.status = 'active'
    and s.applicant_id is null and s.starts_at > now() + interval '1 hour'
  order by s.starts_at, s.id
$$;

-- Finds the invited candidate for an email: they must be in this cycle and at this round's stage.
create or replace function booking_applicant(p_cycle uuid, p_round text, p_email text) returns applicants
language sql stable security definer set search_path = public as $$
  select a.* from applicants a join cycles c on c.id = a.cycle_id
  where a.cycle_id = p_cycle and c.status = 'active'
    and a.stage = case p_round when 'R1' then 'Round 1' when 'R2' then 'Round 2' end
    and (a.email = lower(trim(p_email)) or lower(a.personal_email) = lower(trim(p_email)))
  limit 1
$$;

-- What the candidate has booked so far (time and room only).
create or replace function public_my_booking(p_cycle uuid, p_round text, p_email text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a applicants; s slots;
begin
  a := booking_applicant(p_cycle, p_round, p_email);
  if a.id is null then
    return jsonb_build_object('ok', false, 'error', 'We couldn''t find an interview invite for that email. Use the email you applied with.');
  end if;
  select * into s from slots where applicant_id = a.id and round = p_round;
  return jsonb_build_object('ok', true, 'first', a.first_name,
    'slot', case when s.id is null then null else jsonb_build_object('id', s.id, 'starts_at', s.starts_at, 'minutes', s.minutes, 'room', s.room) end);
end $$;

-- Book (or move to) an open time. Moving frees the old time.
create or replace function public_book(p_cycle uuid, p_round text, p_email text, p_slot uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare a applicants; s slots; old slots;
begin
  a := booking_applicant(p_cycle, p_round, p_email);
  if a.id is null then
    return jsonb_build_object('ok', false, 'error', 'We couldn''t find an interview invite for that email. Use the email you applied with.');
  end if;
  select * into s from slots where id = p_slot and cycle_id = p_cycle and round = p_round for update;
  if s.id is null or s.starts_at <= now() + interval '1 hour' then
    return jsonb_build_object('ok', false, 'error', 'That time isn''t available anymore. Pick another one.');
  end if;
  if s.applicant_id = a.id then
    return jsonb_build_object('ok', true, 'slot', jsonb_build_object('id', s.id, 'starts_at', s.starts_at, 'minutes', s.minutes, 'room', s.room));
  end if;
  if s.applicant_id is not null then
    -- Taken: use another free room at the same time, if there is one.
    select * into s from slots where cycle_id = p_cycle and round = p_round and starts_at = s.starts_at and applicant_id is null
      order by id limit 1 for update skip locked;
    if s.id is null then
      return jsonb_build_object('ok', false, 'error', 'Someone just took that time. Pick another one.');
    end if;
  end if;
  select * into old from slots where applicant_id = a.id and round = p_round for update;
  if old.id is not null then
    if old.starts_at is not null and old.starts_at <= now() + interval '12 hours' then
      return jsonb_build_object('ok', false, 'error', 'Your interview is less than 12 hours away, so it can''t be changed online. Reply to your invite email to change it.');
    end if;
    if old.rating is not null or old.comments is not null then
      return jsonb_build_object('ok', false, 'error', 'Your interview can''t be changed online anymore. Reply to your invite email to change it.');
    end if;
    update slots set applicant_id = null where id = old.id;
  end if;
  update slots set applicant_id = a.id where id = s.id;
  return jsonb_build_object('ok', true, 'moved', old.id is not null,
    'slot', jsonb_build_object('id', s.id, 'starts_at', s.starts_at, 'minutes', s.minutes, 'room', s.room));
end $$;

revoke all on function booking_applicant(uuid, text, text) from public, anon, authenticated;
grant execute on function public_open_slots(uuid, text) to anon, authenticated;
grant execute on function public_my_booking(uuid, text, text) to anon, authenticated;
grant execute on function public_book(uuid, text, text, uuid) to anon, authenticated;
