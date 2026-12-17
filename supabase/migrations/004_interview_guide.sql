-- 004: Interview guide notes and two ratings per interview.
-- rating / comments are Interviewer 1's; rating2 / comment2 are Interviewer 2's.
-- guide_notes holds the per-question notes: {"<question #>": {"note": "...", "skipped": true}}.
-- A round's score is the average of every rating given in that round.
-- Safe to run more than once.

alter table slots add column if not exists rating2 numeric(4,2) check (rating2 between 0 and 10);
alter table slots add column if not exists comment2 text;
alter table slots add column if not exists attire boolean;
alter table slots add column if not exists guide_notes jsonb not null default '{}'::jsonb;

create or replace view applicant_scores with (security_invoker = true) as
select a.id as applicant_id,
       a.cycle_id,
       r1.rating as r1_rating,
       r2.rating as r2_rating,
       case when r1.rating is not null and r2.rating is not null
            then round(r1.rating * c.w_r1 + r2.rating * c.w_r2, 2) end as final_score
from applicants a
join cycles c on c.id = a.cycle_id
left join lateral (select round(avg(v), 2) as rating from slots s cross join lateral (values (s.rating), (s.rating2)) t(v)
                   where s.applicant_id = a.id and s.round = 'R1' and v is not null) r1 on true
left join lateral (select round(avg(v), 2) as rating from slots s cross join lateral (values (s.rating), (s.rating2)) t(v)
                   where s.applicant_id = a.id and s.round = 'R2' and v is not null) r2 on true;

grant select on applicant_scores to authenticated;

-- The booking page hides open times once a booking can't be moved online
-- (it has a rating or comments, or it starts within 12 hours).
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
    'slot', case when s.id is null then null else jsonb_build_object('id', s.id, 'starts_at', s.starts_at, 'minutes', s.minutes, 'room', s.room,
      'locked', s.rating is not null or s.rating2 is not null or s.comments is not null or s.comment2 is not null
                or (s.starts_at is not null and s.starts_at <= now() + interval '12 hours')) end);
end $$;
grant execute on function public_my_booking(uuid, text, text) to anon, authenticated;
