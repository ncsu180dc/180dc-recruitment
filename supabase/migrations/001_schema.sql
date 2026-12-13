-- 180DC NC State recruitment: database schema
-- Run this once in the Supabase SQL editor (or with `supabase db push`).
--
-- How data gets in:
--   * Applicants come from the Google Form's CSV export, through the app's Import tab
--     (import_applicants below). Re-importing a newer export updates people, never duplicates them.
--   * Interviews come from Google Calendar bookings. A small Google Apps Script (google/CalendarSync.gs)
--     posts booked events to calendar_sync below every 10 minutes. Each booking is matched to an
--     applicant by email (or name) and becomes an interview row the team rates.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------
create table app_settings (            -- readable by everyone on the roster
  key   text primary key,
  value text not null
);
insert into app_settings (key, value) values
  ('club_name', '180 Degrees Consulting at NC State'),
  ('time_zone', 'America/New_York');

create table private_settings (        -- nobody reads this directly; only the functions below
  key   text primary key,
  value text not null
);
insert into private_settings (key, value) values ('calendar_sync_secret', encode(gen_random_bytes(24), 'hex'));

-- ---------------------------------------------------------------
-- People on exec who run recruitment (the login roster)
-- ---------------------------------------------------------------
create table members (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  email      text unique,                -- sign-in address; null = listed for history but cannot sign in
  role       text not null default 'exec' check (role in ('admin', 'exec', 'shadow')),
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index members_email_lower on members (lower(email));

-- ---------------------------------------------------------------
-- Recruitment cycles (one per semester)
-- ---------------------------------------------------------------
create table cycles (
  id             uuid primary key default gen_random_uuid(),
  name           text not null unique,
  status         text not null default 'setup' check (status in ('setup', 'active', 'archived')),
  w_r1           numeric(4,3) not null default 0.6,   -- behavioral weight
  w_r2           numeric(4,3) not null default 0.4,   -- case weight
  teams          text[] not null default '{}',
  r1_booking_url text,                                -- Google Calendar booking page for round 1 (goes in invite emails)
  r2_booking_url text,
  r1_match       text not null default 'round 1, r1, behavioral',  -- calendar event titles containing any of these are round 1
  r2_match       text not null default 'round 2, r2, case',
  import_map     jsonb not null default '{}',          -- remembered CSV column choices: {"Header text": "field"}
  created_at     timestamptz not null default now()
);
-- Only one cycle is live at a time. Calendar bookings and emails go to the active cycle.
create unique index one_active_cycle on cycles (status) where status = 'active';

-- ---------------------------------------------------------------
-- Applicants: one row per person per cycle
-- ---------------------------------------------------------------
create table applicants (
  id             uuid primary key default gen_random_uuid(),
  cycle_id       uuid not null references cycles(id) on delete cascade,
  created_at     timestamptz not null default now(),
  submitted_at   timestamptz,                -- the Google Form timestamp
  first_name     text not null,
  last_name      text not null default '',
  email          text not null check (email = lower(email)),   -- NC State email, the match key
  personal_email text check (personal_email = lower(personal_email)),
  track          text not null check (track in ('Consultant', 'DCP')),
  year           text,
  major          text,
  minor          text,
  grad           text,
  resume_url     text,
  answers        jsonb not null default '[]',  -- [{"q": "...", "a": "..."}]
  app_decision   text check (app_decision   in ('Yes', 'No')),
  r1_decision    text check (r1_decision    in ('Yes', 'No')),
  r2_decision    text check (r2_decision    in ('Yes', 'Waitlist', 'No')),
  final_decision text check (final_decision in ('Accepted', 'Waitlist', 'No reply', 'Declined')),
  team           text,
  notes          text,
  stage          text generated always as (
    case
      when final_decision = 'Accepted' then 'Member'
      when final_decision is not null  then final_decision
      when r2_decision = 'Yes'         then 'Offer pending'
      when r2_decision = 'Waitlist'    then 'Waitlist'
      when r2_decision = 'No'          then 'Cut at R2'
      when r1_decision = 'Yes'         then 'Round 2'
      when r1_decision = 'No'          then 'Cut at R1'
      when app_decision = 'Yes'        then 'Round 1'
      when app_decision = 'No'         then 'Cut at app'
      else 'Applied'
    end) stored,
  unique (cycle_id, email)
);
create index applicants_cycle on applicants (cycle_id);

-- ---------------------------------------------------------------
-- Application reviews (exec / shadow votes), like the Exec Vote / Shadow Vote columns
-- ---------------------------------------------------------------
create table reviews (
  id           uuid primary key default gen_random_uuid(),
  applicant_id uuid not null references applicants(id) on delete cascade,
  member_id    uuid not null references members(id) on delete cascade,
  vote         text check (vote in ('Yes', 'Maybe', 'No')),
  comment      text,
  created_at   timestamptz not null default now(),
  unique (applicant_id, member_id)
);

-- ---------------------------------------------------------------
-- Interviews. One row per candidate per round; the rating lives here.
-- Rows are created from Google Calendar bookings, or added by hand in the app.
-- ---------------------------------------------------------------
create table slots (
  id           uuid primary key default gen_random_uuid(),
  cycle_id     uuid not null references cycles(id) on delete cascade,
  round        text not null check (round in ('R1', 'R2')),
  starts_at    timestamptz,               -- null only for imported history without a time
  minutes      int not null default 25,
  room         text,
  exec_id      uuid references members(id) on delete set null,
  shadow_id    uuid references members(id) on delete set null,
  applicant_id uuid references applicants(id) on delete set null,
  rating       numeric(4,2) check (rating between 0 and 10),
  comments     text,
  advocates    text,
  created_at   timestamptz not null default now()
);
create index slots_cycle on slots (cycle_id, round, starts_at);
-- A candidate has at most one interview per round.
create unique index one_slot_per_round on slots (applicant_id, round) where applicant_id is not null;

-- ---------------------------------------------------------------
-- Google Calendar bookings, as last seen by the sync script
-- ---------------------------------------------------------------
create table calendar_events (
  id           text primary key,            -- Google's event id
  source       text not null,               -- which calendar it came from
  cycle_id     uuid not null references cycles(id) on delete cascade,
  round        text not null check (round in ('R1', 'R2')),
  title        text,
  starts_at    timestamptz not null,
  ends_at      timestamptz,
  location     text,
  organizer    text,                         -- calendar owner's email; becomes the interview's exec if they're on the roster
  guest_email  text,
  guest_name   text,
  applicant_id uuid references applicants(id) on delete set null,
  slot_id      uuid references slots(id) on delete set null,
  status       text not null default 'unmatched' check (status in ('matched', 'unmatched', 'ignored', 'cancelled')),
  manual       boolean not null default false,  -- someone linked it by hand: the sync won't re-match it
  note         text,
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now()
);
create index calendar_events_cycle on calendar_events (cycle_id, status);

-- ---------------------------------------------------------------
-- Scores: average rating per round and the weighted final score
-- ---------------------------------------------------------------
create view applicant_scores with (security_invoker = true) as
select a.id as applicant_id,
       a.cycle_id,
       r1.rating as r1_rating,
       r2.rating as r2_rating,
       case when r1.rating is not null and r2.rating is not null
            then round(r1.rating * c.w_r1 + r2.rating * c.w_r2, 2) end as final_score
from applicants a
join cycles c on c.id = a.cycle_id
left join lateral (select round(avg(rating), 2) as rating from slots s where s.applicant_id = a.id and s.round = 'R1' and s.rating is not null) r1 on true
left join lateral (select round(avg(rating), 2) as rating from slots s where s.applicant_id = a.id and s.round = 'R2' and s.rating is not null) r2 on true;

-- ---------------------------------------------------------------
-- Email templates and outbox (optional: only used if you set up sending)
-- ---------------------------------------------------------------
create table email_templates (
  key        text primary key,
  label      text not null,
  stage      text,              -- queue this email when an applicant enters this stage
  subject    text not null,
  body       text not null,
  auto_send  boolean not null default false,   -- false = waits in the outbox for approval
  active     boolean not null default true
);

create table outbox (
  id           uuid primary key default gen_random_uuid(),
  applicant_id uuid not null references applicants(id) on delete cascade,
  template_key text not null,
  to_email     text not null,
  subject      text not null,
  body         text not null,
  status       text not null default 'pending' check (status in ('pending', 'approved', 'sent', 'failed', 'skipped')),
  error        text,
  created_at   timestamptz not null default now(),
  sent_at      timestamptz,
  unique (applicant_id, template_key)        -- never queue the same email twice
);

-- ---------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------
create or replace function setting(k text) returns text
language sql stable security definer set search_path = public as
$$ select value from app_settings where key = k $$;

-- Is the signed-in user on the active roster?
create or replace function is_member() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from members
                  where active and email is not null
                    and lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))) $$;

create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from members
                  where active and role = 'admin'
                    and lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))) $$;

create or replace function me() returns members
language sql stable security definer set search_path = public as
$$ select * from members where active and lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) limit 1 $$;

-- "Mary-Kate  O'Neil " -> "marykate oneil"
create or replace function norm_name(t text) returns text
language sql immutable as
$$ select trim(regexp_replace(regexp_replace(lower(coalesce(t, '')), '[^a-z ]', '', 'g'), '\s+', ' ', 'g')) $$;

-- Fill {{placeholders}} in a template for one applicant.
create or replace function render_email(t text, a applicants) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  cyc cycles;
begin
  select * into cyc from cycles where id = a.cycle_id;
  t := replace(t, '{{First}}', coalesce(a.first_name, ''));
  t := replace(t, '{{Name}}', trim(coalesce(a.first_name, '') || ' ' || coalesce(a.last_name, '')));
  t := replace(t, '{{Track}}', a.track);
  t := replace(t, '{{Team}}', coalesce(a.team, 'your client team'));
  t := replace(t, '{{Cycle}}', cyc.name);
  t := replace(t, '{{Club}}', coalesce(setting('club_name'), ''));
  t := replace(t, '{{R1BookingLink}}', coalesce(cyc.r1_booking_url, '[add the round 1 booking link in Settings]'));
  t := replace(t, '{{R2BookingLink}}', coalesce(cyc.r2_booking_url, '[add the round 2 booking link in Settings]'));
  t := replace(t, '{{BookingLink}}', coalesce(case when a.stage = 'Round 2' then cyc.r2_booking_url else cyc.r1_booking_url end,
                                              '[add the booking link in Settings]'));
  return t;
end $$;

create or replace function queue_email(a applicants, tkey text) returns void
language plpgsql security definer set search_path = public as $$
declare tpl email_templates;
begin
  select * into tpl from email_templates where key = tkey and active;
  if not found then return; end if;
  insert into outbox (applicant_id, template_key, to_email, subject, body, status)
  values (a.id, tkey, a.email, render_email(tpl.subject, a), render_email(tpl.body, a),
          case when tpl.auto_send then 'approved' else 'pending' end)
  on conflict (applicant_id, template_key) do nothing;
end $$;

-- When an applicant's stage changes in the active cycle, queue the matching email.
create or replace function on_stage_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare tkey text;
begin
  if (tg_op = 'UPDATE' and new.stage is not distinct from old.stage) then return new; end if;
  if not exists (select 1 from cycles where id = new.cycle_id and status = 'active') then return new; end if;
  for tkey in select key from email_templates where stage = new.stage and active loop
    perform queue_email(new, tkey);
  end loop;
  return new;
end $$;
create trigger applicants_stage_email after insert or update on applicants
  for each row execute function on_stage_change();

-- ---------------------------------------------------------------
-- Importing a Google Form CSV
-- The browser parses the CSV and maps columns; this upserts by NC State email.
-- Re-importing updates profile fields and answers. Decisions, reviews and notes are never touched.
-- ---------------------------------------------------------------
create or replace function import_applicants(p_cycle uuid, p_rows jsonb, p_map jsonb default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r        jsonb;
  em       text;
  ins      boolean;
  n_new    int := 0;
  n_upd    int := 0;
  skipped  jsonb := '[]';
begin
  if not is_member() then raise exception 'Only people on the roster can import.'; end if;
  if not exists (select 1 from cycles where id = p_cycle) then raise exception 'That cycle does not exist.'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 3000 then raise exception 'Expected a list of at most 3000 rows.'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    em := lower(trim(coalesce(r ->> 'email', '')));
    if em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
      skipped := skipped || jsonb_build_array(coalesce(nullif(trim(concat_ws(' ', r ->> 'first_name', r ->> 'last_name')), ''), '(no name)') || ': no valid email');
      continue;
    end if;
    if coalesce(trim(r ->> 'first_name'), '') = '' then
      skipped := skipped || jsonb_build_array(em || ': no name');
      continue;
    end if;
    insert into applicants as a (cycle_id, submitted_at, first_name, last_name, email, personal_email, track,
                                 year, major, minor, grad, resume_url, answers)
    values (p_cycle, nullif(r ->> 'submitted_at', '')::timestamptz,
            left(trim(r ->> 'first_name'), 80), left(trim(coalesce(r ->> 'last_name', '')), 80), em,
            nullif(lower(trim(coalesce(r ->> 'personal_email', ''))), em),
            case when r ->> 'track' = 'DCP' then 'DCP' else 'Consultant' end,
            nullif(left(trim(r ->> 'year'), 40), ''), nullif(left(trim(r ->> 'major'), 120), ''),
            nullif(left(trim(r ->> 'minor'), 120), ''), nullif(left(trim(r ->> 'grad'), 40), ''),
            nullif(left(trim(r ->> 'resume_url'), 500), ''),
            coalesce(r -> 'answers', '[]'))
    on conflict (cycle_id, email) do update set
      submitted_at   = coalesce(excluded.submitted_at, a.submitted_at),
      first_name     = excluded.first_name,
      last_name      = excluded.last_name,
      personal_email = coalesce(excluded.personal_email, a.personal_email),
      track          = excluded.track,
      year           = coalesce(excluded.year, a.year),
      major          = coalesce(excluded.major, a.major),
      minor          = coalesce(excluded.minor, a.minor),
      grad           = coalesce(excluded.grad, a.grad),
      resume_url     = coalesce(excluded.resume_url, a.resume_url),
      answers        = case when jsonb_array_length(excluded.answers) > 0 then excluded.answers else a.answers end
    returning (xmax = 0) into ins;
    if ins then n_new := n_new + 1; else n_upd := n_upd + 1; end if;
  end loop;
  if p_map is not null then
    update cycles set import_map = import_map || p_map where id = p_cycle;
  end if;
  -- people who were waiting on a calendar booking may match now
  perform rematch_calendar(p_cycle);
  return jsonb_build_object('added', n_new, 'updated', n_upd, 'skipped', skipped);
end $$;

-- ---------------------------------------------------------------
-- Google Calendar sync
-- ---------------------------------------------------------------

-- Find the applicant a booking belongs to: email first, then name. Null if unsure.
create or replace function match_applicant(p_cycle uuid, p_email text, p_name text) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare
  hit uuid;
  n   text := norm_name(p_name);
  cnt int;
begin
  if coalesce(p_email, '') <> '' then
    select id into hit from applicants
     where cycle_id = p_cycle and (email = lower(p_email) or personal_email = lower(p_email)) limit 1;
    if hit is not null then return hit; end if;
  end if;
  if n = '' or position(' ' in n) = 0 then return null; end if;   -- need at least first + last
  select count(*), min(id::text)::uuid into cnt, hit from applicants
   where cycle_id = p_cycle
     and (replace(norm_name(first_name || ' ' || last_name), ' ', '') = replace(n, ' ', '')
          or (split_part(norm_name(first_name), ' ', 1) = split_part(n, ' ', 1)
              and regexp_replace(norm_name(last_name), '^.* ', '') = regexp_replace(n, '^.* ', '')));
  return case when cnt = 1 then hit end;
end $$;

-- Let go of an event's interview row. Rows with a rating or notes are kept so nobody loses their write-up.
create or replace function release_event_slot(p_event text) returns void
language plpgsql security definer set search_path = public as $$
declare s slots;
begin
  select sl.* into s from slots sl join calendar_events e on e.slot_id = sl.id where e.id = p_event;
  if s.id is null then return; end if;
  update calendar_events set slot_id = null where id = p_event;
  if s.rating is null and coalesce(s.comments, '') = '' and coalesce(s.advocates, '') = '' then
    delete from slots where id = s.id;
  end if;
end $$;

-- Make sure a matched event has its interview row, with the calendar's time and room.
create or replace function attach_event(p_event text) returns text
language plpgsql security definer set search_path = public as $$
declare
  e   calendar_events;
  s   slots;
  ex  uuid;
  mins int;
begin
  select * into e from calendar_events where id = p_event;
  if e.status in ('ignored', 'cancelled') then perform release_event_slot(p_event); return e.status; end if;
  if e.applicant_id is null then
    perform release_event_slot(p_event);
    update calendar_events set status = 'unmatched' where id = p_event;
    return 'unmatched';
  end if;

  if e.slot_id is not null then
    select * into s from slots where id = e.slot_id;
    if s.applicant_id is distinct from e.applicant_id or s.round <> e.round then
      perform release_event_slot(p_event);        -- relinked to someone else, or the round changed
      s := null;
    end if;
  end if;

  if s.id is null then
    select * into s from slots where applicant_id = e.applicant_id and round = e.round;
    if s.id is not null then
      if exists (select 1 from calendar_events o where o.slot_id = s.id and o.id <> e.id and o.status = 'matched') then
        update calendar_events set status = 'unmatched',
               note = 'This person already has another ' || e.round || ' booking. Cancel one in Google Calendar, or link this one to someone else.'
         where id = p_event;
        return 'unmatched';
      end if;
      update calendar_events set slot_id = null where slot_id = s.id and id <> e.id;   -- take over a cancelled or hand-made row
    end if;
  end if;

  select id into ex from members where active and email is not null and lower(email) = lower(coalesce(e.organizer, '')) limit 1;
  mins := coalesce(greatest(5, least(240, (extract(epoch from (e.ends_at - e.starts_at)) / 60)::int)), case e.round when 'R1' then 25 else 35 end);

  if s.id is null then
    insert into slots (cycle_id, round, starts_at, minutes, room, applicant_id, exec_id)
    values (e.cycle_id, e.round, e.starts_at, mins, nullif(e.location, ''), e.applicant_id, ex)
    returning * into s;
  else
    update slots set starts_at = e.starts_at, minutes = mins,
                     room = coalesce(nullif(e.location, ''), room), exec_id = coalesce(exec_id, ex)
     where id = s.id;
  end if;
  update calendar_events set slot_id = s.id, status = 'matched', note = null where id = p_event;
  return 'matched';
end $$;

-- Try again to match bookings nobody was found for (e.g. after a new CSV import).
create or replace function rematch_calendar(p_cycle uuid) returns int
language plpgsql security definer set search_path = public as $$
declare
  e   calendar_events;
  hit uuid;
  n   int := 0;
begin
  for e in select * from calendar_events where cycle_id = p_cycle and status = 'unmatched' and not manual loop
    hit := coalesce(e.applicant_id, match_applicant(p_cycle, e.guest_email, e.guest_name));
    if hit is not null then
      update calendar_events set applicant_id = hit where id = e.id;
      if attach_event(e.id) = 'matched' then n := n + 1; end if;
    end if;
  end loop;
  return n;
end $$;

-- Does an event title look like round 1 or round 2? Keywords are comma separated and match whole words.
create or replace function event_round(c cycles, title text) returns text
language sql stable as $$
  select case
    when exists (select 1 from unnest(string_to_array(c.r2_match, ',')) k
                 where trim(k) <> '' and title ~* ('\m' || regexp_replace(trim(k), '([^a-zA-Z0-9 ])', '\\\1', 'g') || '\M')) then 'R2'
    when exists (select 1 from unnest(string_to_array(c.r1_match, ',')) k
                 where trim(k) <> '' and title ~* ('\m' || regexp_replace(trim(k), '([^a-zA-Z0-9 ])', '\\\1', 'g') || '\M')) then 'R1'
  end
$$;

-- Called by google/CalendarSync.gs. p_events is every booked event on one calendar between p_from and p_to:
-- [{"id","title","start","end","location","guests":[{"email","name"}],"description"}]
create or replace function calendar_sync(p_secret text, p_source text, p_organizer text,
                                         p_from timestamptz, p_to timestamptz, p_events jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cyc      cycles;
  ev       jsonb;
  g        jsonb;
  rnd      text;
  gname    text;
  gemail   text;
  old      calendar_events;
  hit      uuid;
  seen     text[] := '{}';
  n_match  int := 0;
  n_un     int := 0;
  n_skip   int := 0;
  n_cancel int := 0;
  res      text;
  summary  jsonb;
begin
  if p_secret is null or length(p_secret) < 20
     or p_secret is distinct from (select value from private_settings where key = 'calendar_sync_secret') then
    raise exception 'Calendar sync secret is wrong. Copy it again from Settings in the app.';
  end if;
  select * into cyc from cycles where status = 'active' limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'No active cycle. Set a cycle to Active in Settings.');
  end if;
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 2000 then
    raise exception 'Expected a list of at most 2000 events.';
  end if;

  for ev in select * from jsonb_array_elements(p_events) loop
    rnd := event_round(cyc, coalesce(ev ->> 'title', '') || ' ' || coalesce(ev ->> 'calendar_name', ''));
    if rnd is null or coalesce(ev ->> 'id', '') = '' or (ev ->> 'start') is null then n_skip := n_skip + 1; continue; end if;

    -- the booker: first guest who isn't the calendar owner
    gemail := null; gname := null;
    for g in select * from jsonb_array_elements(coalesce(ev -> 'guests', '[]')) loop
      if lower(coalesce(g ->> 'email', '')) <> lower(coalesce(p_organizer, '')) then
        gemail := lower(nullif(trim(g ->> 'email'), ''));
        gname  := nullif(trim(g ->> 'name'), '');
        exit;
      end if;
    end loop;
    if gemail is null and gname is null then n_skip := n_skip + 1; continue; end if;
    -- Google appointment bookings put "Booked by\nName\nemail" in the description; titles often end in "(Name)"
    gname := coalesce(gname,
                      nullif(trim((regexp_match(coalesce(ev ->> 'description', ''), 'Booked by\s*\n\s*([^\n<]+)', 'i'))[1]), ''),
                      nullif(trim((regexp_match(coalesce(ev ->> 'title', ''), '\(([^()]+)\)\s*$'))[1]), ''));
    if gname is not null and gname ~ '@' then gname := null; end if;

    seen := seen || (ev ->> 'id');
    select * into old from calendar_events where id = ev ->> 'id';

    insert into calendar_events as c (id, source, cycle_id, round, title, starts_at, ends_at, location, organizer, guest_email, guest_name, last_seen)
    values (ev ->> 'id', p_source, cyc.id, rnd, left(ev ->> 'title', 300), (ev ->> 'start')::timestamptz,
            nullif(ev ->> 'end', '')::timestamptz, left(nullif(trim(ev ->> 'location'), ''), 120), lower(p_organizer),
            gemail, left(gname, 120), now())
    on conflict (id) do update set
      source = excluded.source, cycle_id = excluded.cycle_id, round = excluded.round, title = excluded.title,
      starts_at = excluded.starts_at, ends_at = excluded.ends_at, location = excluded.location,
      organizer = excluded.organizer, guest_email = excluded.guest_email, guest_name = excluded.guest_name,
      last_seen = now(),
      status = case when c.status = 'cancelled' then 'unmatched' else c.status end;

    if old.id is not null and old.status = 'ignored' then continue; end if;

    hit := case when old.id is not null and (old.manual or old.applicant_id is not null) then old.applicant_id
                else match_applicant(cyc.id, gemail, gname) end;
    update calendar_events set applicant_id = hit where id = ev ->> 'id';
    res := attach_event(ev ->> 'id');
    if res = 'matched' then n_match := n_match + 1; else n_un := n_un + 1; end if;
  end loop;

  -- bookings from this calendar that disappeared were cancelled
  for old in select * from calendar_events
              where source = p_source and cycle_id = cyc.id and status in ('matched', 'unmatched')
                and starts_at >= p_from and starts_at <= p_to and not (id = any(seen)) loop
    perform release_event_slot(old.id);
    update calendar_events set status = 'cancelled',
           note = case when exists (select 1 from slots where id = old.slot_id) then 'Cancelled in Google Calendar. The interview row was kept because it has notes.' end
     where id = old.id;
    n_cancel := n_cancel + 1;
  end loop;

  summary := jsonb_build_object('ok', true, 'cycle', cyc.name, 'calendar', p_source, 'at', now(),
                                'matched', n_match, 'unmatched', n_un, 'cancelled', n_cancel, 'skipped', n_skip);
  insert into app_settings (key, value) values ('calendar_last_sync', summary::text)
  on conflict (key) do update set value = excluded.value;
  return summary;
end $$;

-- Roster actions on bookings from the app
create or replace function link_calendar_event(p_event text, p_applicant uuid) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not is_member() then raise exception 'Only people on the roster can do this.'; end if;
  if p_applicant is not null and not exists (
      select 1 from applicants a join calendar_events e on e.cycle_id = a.cycle_id where a.id = p_applicant and e.id = p_event) then
    raise exception 'That applicant is not in this cycle.';
  end if;
  update calendar_events set applicant_id = p_applicant, manual = true, note = null,
         status = case when status = 'ignored' then 'unmatched' else status end
   where id = p_event;
  if not found then raise exception 'That booking no longer exists.'; end if;
  return attach_event(p_event);
end $$;

create or replace function ignore_calendar_event(p_event text, p_ignore boolean) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not is_member() then raise exception 'Only people on the roster can do this.'; end if;
  if p_ignore then
    update calendar_events set status = 'ignored' where id = p_event;
    perform release_event_slot(p_event);
    return 'ignored';
  end if;
  update calendar_events set status = 'unmatched' where id = p_event and status = 'ignored';
  return attach_event(p_event);
end $$;

create or replace function calendar_sync_secret() returns text
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only admins can see the sync secret.'; end if;
  return (select value from private_settings where key = 'calendar_sync_secret');
end $$;

create or replace function rotate_calendar_sync_secret() returns text
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only admins can change the sync secret.'; end if;
  update private_settings set value = encode(gen_random_bytes(24), 'hex') where key = 'calendar_sync_secret';
  return (select value from private_settings where key = 'calendar_sync_secret');
end $$;

-- ---------------------------------------------------------------
-- Row level security: only people on the roster can see or change anything.
-- The calendar script gets in only through calendar_sync with its secret.
-- ---------------------------------------------------------------
alter table app_settings     enable row level security;
alter table private_settings enable row level security;   -- no policies: unreachable except through functions
alter table members          enable row level security;
alter table cycles           enable row level security;
alter table applicants       enable row level security;
alter table reviews          enable row level security;
alter table slots            enable row level security;
alter table calendar_events  enable row level security;
alter table email_templates  enable row level security;
alter table outbox           enable row level security;

create policy "roster reads settings"   on app_settings    for select to authenticated using (is_member());
create policy "admins edit settings"    on app_settings    for all    to authenticated using (is_admin()) with check (is_admin());
create policy "roster reads members"    on members         for select to authenticated using (is_member());
create policy "admins edit members"     on members         for all    to authenticated using (is_admin()) with check (is_admin());
create policy "roster reads cycles"     on cycles          for select to authenticated using (is_member());
create policy "admins edit cycles"      on cycles          for all    to authenticated using (is_admin()) with check (is_admin());
create policy "roster: applicants"      on applicants      for all    to authenticated using (is_member()) with check (is_member());
create policy "roster: slots"           on slots           for all    to authenticated using (is_member()) with check (is_member());
create policy "roster reads bookings"   on calendar_events for select to authenticated using (is_member());
create policy "roster: templates"       on email_templates for all    to authenticated using (is_member()) with check (is_member());
create policy "roster: outbox"          on outbox          for all    to authenticated using (is_member()) with check (is_member());
create policy "roster reads reviews"    on reviews         for select to authenticated using (is_member());
-- You can only write or change your own review.
create policy "own review insert"       on reviews         for insert to authenticated with check (is_member() and member_id = (me()).id);
create policy "own review update"       on reviews         for update to authenticated using (member_id = (me()).id) with check (member_id = (me()).id);
create policy "own review delete"       on reviews         for delete to authenticated using (member_id = (me()).id or is_admin());

-- Table access for signed-in users; the policies above decide which rows they see.
-- (Explicit so it works even when "Grant API access to new tables automatically" is off.)
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant select on applicant_scores to authenticated;

-- Function access. Supabase lets anyone call public functions by default, so lock them down.
revoke all on function import_applicants(uuid, jsonb, jsonb)        from public, anon;
revoke all on function link_calendar_event(text, uuid)               from public, anon;
revoke all on function ignore_calendar_event(text, boolean)          from public, anon;
revoke all on function calendar_sync_secret()                        from public, anon;
revoke all on function rotate_calendar_sync_secret()                 from public, anon;
grant execute on function import_applicants(uuid, jsonb, jsonb)      to authenticated;
grant execute on function link_calendar_event(text, uuid)            to authenticated;
grant execute on function ignore_calendar_event(text, boolean)       to authenticated;
grant execute on function calendar_sync_secret()                     to authenticated;
grant execute on function rotate_calendar_sync_secret()              to authenticated;
-- the calendar script calls this with the public anon key; the secret is the real check
revoke all on function calendar_sync(text, text, text, timestamptz, timestamptz, jsonb) from public;
grant execute on function calendar_sync(text, text, text, timestamptz, timestamptz, jsonb) to anon, authenticated;
-- internal helpers are not callable from the browser
revoke all on function queue_email(applicants, text)        from public, anon, authenticated;
revoke all on function render_email(text, applicants)       from public, anon, authenticated;
revoke all on function match_applicant(uuid, text, text)    from public, anon, authenticated;
revoke all on function release_event_slot(text)             from public, anon, authenticated;
revoke all on function attach_event(text)                   from public, anon, authenticated;
revoke all on function rematch_calendar(uuid)               from public, anon, authenticated;
revoke all on table private_settings from anon, authenticated;

-- ---------------------------------------------------------------
-- Default email templates (edit them in the app's Settings tab)
-- Google Forms and Google Calendar already send "received" and "booked" confirmations,
-- so these cover the decisions only. Nothing sends until someone approves it in the Outbox.
-- ---------------------------------------------------------------
insert into email_templates (key, label, stage, subject, body, auto_send) values
('r1_invite', 'Round 1 invite', 'Round 1',
 'Book your {{Club}} interview',
 E'Hi {{First}},\n\nThank you for applying. We''d like to invite you to a behavioral interview for the {{Track}} role.\n\nPick a time that works for you here:\n{{R1BookingLink}}\n\nPlease book with the same email you applied with.\n\nBest,\n{{Club}}', false),
('app_decline', 'Application decline', 'Cut at app',
 'Your {{Club}} application',
 E'Hi {{First}},\n\nThank you for applying. We received many strong applications this cycle, and we won''t be moving forward with yours at this time. We''d love to see you apply again in a future semester.\n\nBest,\n{{Club}}', false),
('r2_invite', 'Round 2 invite', 'Round 2',
 'You''re through to the {{Club}} case round',
 E'Hi {{First}},\n\nCongratulations, you''ve advanced to our second round, a case interview.\n\nPick a time here:\n{{R2BookingLink}}\n\nPlease book with the same email you applied with.\n\nBest,\n{{Club}}', false),
('r1_decline', 'Round 1 decline', 'Cut at R1',
 'Your {{Club}} interview',
 E'Hi {{First}},\n\nThank you for interviewing with us. After careful consideration, we won''t be moving you forward this cycle. We appreciated getting to know you and hope you''ll apply again.\n\nBest,\n{{Club}}', false),
('offer', 'Offer', 'Offer pending',
 'Welcome to {{Club}}!',
 E'Hi {{First}},\n\nCongratulations! We''re excited to offer you a place as a {{Track}} for {{Cycle}}. Please reply to this email to accept.\n\nBest,\n{{Club}}', false),
('r2_decline', 'Round 2 decline', 'Cut at R2',
 'Your {{Club}} interview',
 E'Hi {{First}},\n\nThank you for making it to our final round. This cycle was very competitive, and we won''t be extending an offer this time. We were impressed by you and hope you''ll apply again.\n\nBest,\n{{Club}}', false),
('waitlist', 'Waitlist', 'Waitlist',
 'Your {{Club}} application',
 E'Hi {{First}},\n\nThank you for your time through our interview process. We''ve placed you on our waitlist for {{Cycle}} and will reach out if a spot opens up.\n\nBest,\n{{Club}}', false);
