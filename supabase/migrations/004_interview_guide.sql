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
