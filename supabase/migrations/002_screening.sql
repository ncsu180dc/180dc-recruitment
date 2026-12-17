-- Blind application screening
-- Run once in the Supabase SQL editor, after 001_schema.sql.
--
-- Each applicant gets a stable number per cycle (Applicant #017) so reviewers can screen without
-- seeing names. An admin splits applicants evenly between reviewers (2 each by default); each
-- reviewer votes Green / Yellow / Red, stored in reviews.vote as Yes / Maybe / No.

alter table applicants add column if not exists blind_no int;

with n as (
  select id, row_number() over (partition by cycle_id order by coalesce(submitted_at, created_at), id) as rn
  from applicants
)
update applicants a set blind_no = n.rn from n where n.id = a.id and a.blind_no is null;

create or replace function set_blind_no() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.blind_no is null then
    perform pg_advisory_xact_lock(hashtext('blind_no:' || new.cycle_id::text));
    select coalesce(max(blind_no), 0) + 1 into new.blind_no from applicants where cycle_id = new.cycle_id;
  end if;
  return new;
end $$;
drop trigger if exists applicants_blind_no on applicants;
create trigger applicants_blind_no before insert on applicants for each row execute function set_blind_no();
revoke all on function set_blind_no() from public, anon, authenticated;

alter table cycles add column if not exists blind_screening boolean not null default true;
alter table cycles add column if not exists reviewers_per_app int not null default 2 check (reviewers_per_app between 1 and 5);
update cycles set blind_screening = false where status = 'archived';

create table if not exists screen_assignments (
  applicant_id uuid not null references applicants(id) on delete cascade,
  member_id    uuid not null references members(id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (applicant_id, member_id)
);
create index if not exists screen_assignments_member on screen_assignments (member_id);

alter table screen_assignments enable row level security;
drop policy if exists "roster reads assignments" on screen_assignments;
drop policy if exists "admins edit assignments" on screen_assignments;
create policy "roster reads assignments" on screen_assignments for select to authenticated using (is_member());
create policy "admins edit assignments"  on screen_assignments for all    to authenticated using (is_admin()) with check (is_admin());
grant select, insert, update, delete on screen_assignments to authenticated;
