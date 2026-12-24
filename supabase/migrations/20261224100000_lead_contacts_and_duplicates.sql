-- Phase 4B: lead contact log and reversible duplicate links (Admissions & CRM, owner decisions D2, D4, D5).
-- Additive only. No existing row, status, date or KPI definition is changed; dashboard_kpis() is not touched.
--
-- 1. lead_contact_attempts: append-only record of real contact attempts (when, channel, outcome, note, the
--    next action and follow-up, who recorded it). Written only by record_lead_contact().
--    leads.last_contact_at is set only from a recorded attempt whose outcome is "reached";
--    leads.last_contact_attempt_at from any recorded attempt. Neither is ever derived from a status change or a
--    note, and historical leads are not backfilled (D5): a lead without attempts has "no contact recorded".
--    An existing last_contact_at value (none in production on 2026-12-23) is left as it is.
-- 2. leads.next_action: the next step for an open lead (D4). Required when a contact is recorded and the lead
--    stays open; also written when a follow-up is scheduled.
-- 3. Duplicate links (D2): leads.duplicate_of points a confirmed duplicate to the record kept as primary.
--    Nothing is merged or deleted; both records keep all fields and activity; a link can be removed.
--    Rules: same lead type, never itself, one level only (no chains, so no cycles), an enrolled lead is never
--    the duplicate, a reason of at least 10 meaningful characters, explicit confirmation, active staff who
--    manage leads. Every link and unlink is written to lead_duplicate_events (append-only) and to both leads'
--    activity. A shared phone number alone is only a candidate, never a link.
-- 4. lead_unique_counts(from, to): raw submissions stay A1/T1 in dashboard_kpis(); unique leads exclude
--    confirmed linked duplicates created in the period. See PHASE_4_PLAN.md §8.

------------------------------------------------------------------------------
-- 1. Contact log
------------------------------------------------------------------------------

alter table public.leads
  add column if not exists next_action text,
  add column if not exists last_contact_attempt_at timestamptz,
  add column if not exists duplicate_of uuid references public.leads(id) on delete set null,
  add column if not exists duplicate_reason text,
  add column if not exists duplicate_marked_by uuid references public.profiles(id) on delete set null,
  add column if not exists duplicate_marked_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'leads_duplicate_not_self') then
    alter table public.leads add constraint leads_duplicate_not_self check (duplicate_of is null or duplicate_of <> id);
  end if;
end $$;
create index if not exists leads_duplicate_of_idx on public.leads (duplicate_of) where duplicate_of is not null;

create table if not exists public.lead_contact_attempts (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  attempted_at timestamptz not null,
  channel text not null check (channel in ('whatsapp', 'phone', 'email', 'in_person', 'other')),
  outcome text not null check (outcome in ('reached', 'no_answer', 'left_message', 'wrong_number', 'other')),
  note text,
  next_action text,
  next_follow_up_at timestamptz,
  status_before public.lead_status,
  status_after public.lead_status,
  recorded_by uuid references public.profiles(id) on delete set null,
  recorded_role text,
  created_at timestamptz not null default now()
);
create index if not exists lead_contact_attempts_lead_idx on public.lead_contact_attempts (lead_id, attempted_at desc);

alter table public.lead_contact_attempts enable row level security;
drop policy if exists "Lead managers view contact attempts" on public.lead_contact_attempts;
create policy "Lead managers view contact attempts" on public.lead_contact_attempts
  for select to authenticated using ((select public.academy_can_manage_trials()));
revoke all on public.lead_contact_attempts from public, anon, authenticated;
grant select on public.lead_contact_attempts to authenticated;
grant all on public.lead_contact_attempts to service_role;

create table if not exists public.lead_duplicate_events (
  id bigint generated always as identity primary key,
  lead_id uuid references public.leads(id) on delete set null,
  primary_lead_id uuid references public.leads(id) on delete set null,
  action text not null check (action in ('linked', 'unlinked')),
  reason text not null,
  actor_id uuid,
  actor_role text,
  created_at timestamptz not null default now()
);
create index if not exists lead_duplicate_events_lead_idx on public.lead_duplicate_events (lead_id, created_at desc);
alter table public.lead_duplicate_events enable row level security;
drop policy if exists "Lead managers view duplicate events" on public.lead_duplicate_events;
create policy "Lead managers view duplicate events" on public.lead_duplicate_events
  for select to authenticated using ((select public.academy_can_manage_trials()));
revoke all on public.lead_duplicate_events from public, anon, authenticated;
grant select on public.lead_duplicate_events to authenticated;
grant all on public.lead_duplicate_events to service_role;

-- Append-only: contact attempts and duplicate events are never edited or deleted through the API.
create or replace function public.reject_lead_log_change()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if coalesce(auth.role(), '') in ('anon', 'authenticated') then
    raise exception 'This history is append-only.' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function public.reject_lead_log_change() from public, anon, authenticated, service_role;
drop trigger if exists lead_contact_attempts_append_only on public.lead_contact_attempts;
create trigger lead_contact_attempts_append_only before update or delete on public.lead_contact_attempts
  for each row execute function public.reject_lead_log_change();
drop trigger if exists lead_duplicate_events_append_only on public.lead_duplicate_events;
create trigger lead_duplicate_events_append_only before update or delete on public.lead_duplicate_events
  for each row execute function public.reject_lead_log_change();

-- Contact dates and duplicate links change only through the functions below (direct API writes refused).
create or replace function public.guard_lead_contact_and_duplicate()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_api boolean := coalesce(auth.role(), '') in ('anon', 'authenticated');
  v_via_rpc boolean := coalesce(current_setting('musliman.lead_crm', true), '') = 'on';
begin
  if not v_api or v_via_rpc then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.last_contact_at is not null or new.last_contact_attempt_at is not null then
      raise exception 'Record a contact attempt to set a contact date.' using errcode = '42501';
    end if;
    if new.duplicate_of is not null or new.duplicate_reason is not null or new.duplicate_marked_at is not null or new.duplicate_marked_by is not null then
      raise exception 'Use the duplicate link action to link leads.' using errcode = '42501';
    end if;
  else
    if new.last_contact_at is distinct from old.last_contact_at or new.last_contact_attempt_at is distinct from old.last_contact_attempt_at then
      raise exception 'Record a contact attempt to change a contact date.' using errcode = '42501';
    end if;
    if new.duplicate_of is distinct from old.duplicate_of or new.duplicate_reason is distinct from old.duplicate_reason
       or new.duplicate_marked_at is distinct from old.duplicate_marked_at or new.duplicate_marked_by is distinct from old.duplicate_marked_by then
      raise exception 'Use the duplicate link action to change a duplicate link.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_lead_contact_and_duplicate() from public, anon, authenticated, service_role;
drop trigger if exists leads_guard_contact_and_duplicate on public.leads;
create trigger leads_guard_contact_and_duplicate before insert or update on public.leads
  for each row execute function public.guard_lead_contact_and_duplicate();

-- A next action must say what happens, not just "follow up".
create or replace function public.lead_next_action_is_meaningful(p_text text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select char_length(btrim(coalesce(p_text, ''))) >= 5
     and lower(regexp_replace(btrim(coalesce(p_text, '')), '[[:punct:][:space:]]+', ' ', 'g'))
         not in ('follow up', 'followup', 'todo', 'to do', 'tbd', 'call', 'later', 'n a', 'none', 'test')
     and (select count(*) from regexp_matches(coalesce(p_text, ''), '[[:alpha:]]', 'g')) >= 3;
$$;
revoke all on function public.lead_next_action_is_meaningful(text) from public, anon;
grant execute on function public.lead_next_action_is_meaningful(text) to authenticated, service_role;

create or replace function public.record_lead_contact(
  p_lead_id uuid,
  p_attempted_at timestamptz,
  p_channel text,
  p_outcome text,
  p_note text default null,
  p_status public.lead_status default null,
  p_next_action text default null,
  p_next_follow_up_at timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := public.get_current_user_role()::text;
  v_lead public.leads%rowtype;
  v_status public.lead_status;
  v_open boolean;
  v_training boolean;
  v_attempt public.lead_contact_attempts%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_action text := nullif(btrim(coalesce(p_next_action, '')), '');
  v_labels constant jsonb := '{"whatsapp":"WhatsApp","phone":"Phone call","email":"Email","in_person":"In person","other":"Other channel"}';
  v_outcomes constant jsonb := '{"reached":"reached","no_answer":"no answer","left_message":"left a message","wrong_number":"wrong number","other":"other outcome"}';
begin
  if not public.academy_can_manage_trials() then
    raise exception 'Only active admissions staff can record contact attempts.' using errcode = '42501';
  end if;
  select * into v_lead from public.leads where id = p_lead_id for update;
  if not found then
    raise exception 'Lead not found.' using errcode = 'P0002';
  end if;
  if p_attempted_at is null then
    raise exception 'Enter when the contact attempt happened.' using errcode = '22023';
  end if;
  if p_attempted_at > now() + interval '5 minutes' then
    raise exception 'A contact attempt cannot be in the future.' using errcode = '22023';
  end if;
  if p_attempted_at < v_lead.created_at - interval '30 days' then
    raise exception 'The contact attempt is long before this lead was created.' using errcode = '22023';
  end if;
  if p_channel is null or not (v_labels ? p_channel) then
    raise exception 'Choose how you contacted them.' using errcode = '22023';
  end if;
  if p_outcome is null or not (v_outcomes ? p_outcome) then
    raise exception 'Choose the outcome.' using errcode = '22023';
  end if;
  if v_lead.status in ('enrolled', 'lost') and p_status is not null and p_status <> v_lead.status then
    raise exception 'This lead is closed. Reopen it from the lead details before changing its stage.' using errcode = '22023';
  end if;

  v_training := v_lead.lead_type = 'teacher_training';
  v_status := coalesce(p_status, v_lead.status);
  if v_status is distinct from v_lead.status then
    if v_status in ('enrolled', 'trial_scheduled', 'trial_completed') then
      raise exception 'Use the trial and enrolment actions for this stage.' using errcode = '22023';
    end if;
    if v_training and v_status not in ('new', 'contacted', 'follow_up_later', 'lost') then
      raise exception 'Teacher training leads follow a separate review flow.' using errcode = '22023';
    end if;
  end if;
  v_open := v_status not in ('enrolled', 'lost');

  if v_open then
    if not public.lead_next_action_is_meaningful(v_action) then
      raise exception 'Describe the next action for this open lead.' using errcode = '22023';
    end if;
    if p_next_follow_up_at is null or p_next_follow_up_at <= now() then
      raise exception 'Choose a follow-up time in the future for this open lead.' using errcode = '22023';
    end if;
  elsif v_status = 'lost' and v_status is distinct from v_lead.status and char_length(coalesce(v_note, '')) < 3 then
    raise exception 'Add the reason this lead is lost.' using errcode = '22023';
  end if;

  insert into public.lead_contact_attempts (lead_id, attempted_at, channel, outcome, note, next_action, next_follow_up_at,
                                            status_before, status_after, recorded_by, recorded_role)
  values (p_lead_id, p_attempted_at, p_channel, p_outcome, v_note, case when v_open then v_action end,
          case when v_open then p_next_follow_up_at end, v_lead.status, v_status, auth.uid(), v_role)
  returning * into v_attempt;

  perform set_config('musliman.lead_crm', 'on', true);
  update public.leads
     set last_contact_attempt_at = greatest(coalesce(last_contact_attempt_at, p_attempted_at), p_attempted_at),
         last_contact_at = case when p_outcome = 'reached' then greatest(coalesce(last_contact_at, p_attempted_at), p_attempted_at) else last_contact_at end,
         status = v_status,
         next_action = case when v_open then v_action else null end,
         next_follow_up_at = case when v_open then p_next_follow_up_at else null end,
         lost_reason = case when v_status = 'lost' and v_lead.status <> 'lost' then v_note else lost_reason end
   where id = p_lead_id;
  perform set_config('musliman.lead_crm', '', true);

  insert into public.lead_activity_logs (lead_id, action_type, description, old_value, new_value, created_by)
  values (p_lead_id, 'contact_attempt',
          format('%s contact: %s.', v_labels ->> p_channel, v_outcomes ->> p_outcome) || coalesce(' ' || v_note, ''),
          null, p_outcome, auth.uid());
  if v_status is distinct from v_lead.status then
    insert into public.lead_activity_logs (lead_id, action_type, description, old_value, new_value, created_by)
    values (p_lead_id, case when v_status = 'lost' then 'lost' else 'status_changed' end,
            format('Lead moved from %s to %s.', v_lead.status, v_status), v_lead.status::text, v_status::text, auth.uid());
  end if;

  return to_jsonb(v_attempt);
end;
$$;
revoke all on function public.record_lead_contact(uuid, timestamptz, text, text, text, public.lead_status, text, timestamptz) from public, anon;
grant execute on function public.record_lead_contact(uuid, timestamptz, text, text, text, public.lead_status, text, timestamptz) to authenticated, service_role;

------------------------------------------------------------------------------
-- 2. Duplicate links
------------------------------------------------------------------------------

create or replace function public.mark_lead_duplicate(p_lead_id uuid, p_primary_id uuid, p_reason text, p_confirm boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := public.get_current_user_role()::text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_lead public.leads%rowtype;
  v_primary public.leads%rowtype;
begin
  if not public.academy_can_manage_trials() then
    raise exception 'Only active admissions staff can link duplicate leads.' using errcode = '42501';
  end if;
  if p_confirm is not true then
    raise exception 'Confirm that these records are the same enquiry.' using errcode = '22023';
  end if;
  if not public.account_change_reason_is_meaningful(v_reason) then
    raise exception 'A reason of at least 10 characters is required to link a duplicate.' using errcode = '22023';
  end if;
  if p_lead_id is null or p_primary_id is null or p_lead_id = p_primary_id then
    raise exception 'A lead cannot be a duplicate of itself.' using errcode = '22023';
  end if;
  -- Lock both rows in a fixed order so two people linking at once cannot build a chain.
  perform 1 from public.leads where id in (p_lead_id, p_primary_id) order by id for update;
  select * into v_lead from public.leads where id = p_lead_id;
  select * into v_primary from public.leads where id = p_primary_id;
  if v_lead.id is null or v_primary.id is null then
    raise exception 'Lead not found.' using errcode = 'P0002';
  end if;
  if coalesce(v_lead.lead_type, 'student') <> coalesce(v_primary.lead_type, 'student') then
    raise exception 'A student lead and a teacher training application cannot be duplicates.' using errcode = '22023';
  end if;
  if v_lead.duplicate_of is not null then
    raise exception 'This lead is already linked as a duplicate. Remove that link first.' using errcode = '22023';
  end if;
  if v_primary.duplicate_of is not null then
    raise exception 'The chosen record is itself a duplicate. Link to the record it points to.' using errcode = '22023';
  end if;
  if exists (select 1 from public.leads where duplicate_of = p_lead_id) then
    raise exception 'Other records are linked to this lead. It must stay the primary record.' using errcode = '22023';
  end if;
  if v_lead.status = 'enrolled' or v_lead.converted_student_id is not null then
    raise exception 'An enrolled lead must stay the primary record.' using errcode = '22023';
  end if;

  perform set_config('musliman.lead_crm', 'on', true);
  update public.leads
     set duplicate_of = p_primary_id, duplicate_reason = v_reason, duplicate_marked_by = auth.uid(), duplicate_marked_at = now()
   where id = p_lead_id;
  perform set_config('musliman.lead_crm', '', true);

  insert into public.lead_duplicate_events (lead_id, primary_lead_id, action, reason, actor_id, actor_role)
  values (p_lead_id, p_primary_id, 'linked', v_reason, auth.uid(), v_role);
  insert into public.lead_activity_logs (lead_id, action_type, description, old_value, new_value, created_by) values
    (p_lead_id, 'duplicate_linked', 'Linked as a duplicate: ' || v_reason, null, p_primary_id::text, auth.uid()),
    (p_primary_id, 'duplicate_linked', 'A duplicate record was linked to this lead: ' || v_reason, null, p_lead_id::text, auth.uid());

  return jsonb_build_object('lead_id', p_lead_id, 'duplicate_of', p_primary_id);
end;
$$;
revoke all on function public.mark_lead_duplicate(uuid, uuid, text, boolean) from public, anon;
grant execute on function public.mark_lead_duplicate(uuid, uuid, text, boolean) to authenticated, service_role;

create or replace function public.unmark_lead_duplicate(p_lead_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := public.get_current_user_role()::text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_lead public.leads%rowtype;
begin
  if not public.academy_can_manage_trials() then
    raise exception 'Only active admissions staff can remove duplicate links.' using errcode = '42501';
  end if;
  if not public.account_change_reason_is_meaningful(v_reason) then
    raise exception 'A reason of at least 10 characters is required to remove a duplicate link.' using errcode = '22023';
  end if;
  select * into v_lead from public.leads where id = p_lead_id for update;
  if not found then
    raise exception 'Lead not found.' using errcode = 'P0002';
  end if;
  if v_lead.duplicate_of is null then
    raise exception 'This lead is not linked as a duplicate.' using errcode = '22023';
  end if;

  perform set_config('musliman.lead_crm', 'on', true);
  update public.leads set duplicate_of = null, duplicate_reason = null, duplicate_marked_by = null, duplicate_marked_at = null
   where id = p_lead_id;
  perform set_config('musliman.lead_crm', '', true);

  insert into public.lead_duplicate_events (lead_id, primary_lead_id, action, reason, actor_id, actor_role)
  values (p_lead_id, v_lead.duplicate_of, 'unlinked', v_reason, auth.uid(), v_role);
  insert into public.lead_activity_logs (lead_id, action_type, description, old_value, new_value, created_by) values
    (p_lead_id, 'duplicate_unlinked', 'Duplicate link removed: ' || v_reason, v_lead.duplicate_of::text, null, auth.uid()),
    (v_lead.duplicate_of, 'duplicate_unlinked', 'A linked duplicate was separated from this lead: ' || v_reason, p_lead_id::text, null, auth.uid());

  return jsonb_build_object('lead_id', p_lead_id, 'duplicate_of', null);
end;
$$;
revoke all on function public.unmark_lead_duplicate(uuid, text) from public, anon;
grant execute on function public.unmark_lead_duplicate(uuid, text) to authenticated, service_role;

-- Possible duplicates of one lead, with the evidence. Security invoker: rows follow the leads policies.
create or replace function public.lead_duplicate_candidates(p_lead_id uuid)
returns table (lead_id uuid, full_name text, status public.lead_status, created_at timestamptz, duplicate_of uuid,
               same_phone boolean, same_email boolean, same_name boolean, minutes_apart integer)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with me as (select * from public.leads where id = p_lead_id)
  select l.id, l.full_name, l.status, l.created_at, l.duplicate_of,
         public.lead_phone_key(l.whatsapp) is not null and public.lead_phone_key(l.whatsapp) = public.lead_phone_key(me.whatsapp),
         nullif(lower(btrim(l.email)), '') is not null and lower(btrim(l.email)) = lower(btrim(me.email)),
         public.lead_name_key(l.full_name) is not null and public.lead_name_key(l.full_name) = public.lead_name_key(me.full_name),
         abs(extract(epoch from (l.created_at - me.created_at)) / 60)::integer
    from public.leads l, me
   where l.id <> me.id
     and coalesce(l.lead_type, 'student') = coalesce(me.lead_type, 'student')
     and ((public.lead_phone_key(l.whatsapp) is not null and public.lead_phone_key(l.whatsapp) = public.lead_phone_key(me.whatsapp))
          or (nullif(lower(btrim(l.email)), '') is not null and lower(btrim(l.email)) = lower(btrim(me.email))))
   order by l.created_at
   limit 20;
$$;
revoke all on function public.lead_duplicate_candidates(uuid) from public, anon;
grant execute on function public.lead_duplicate_candidates(uuid) to authenticated, service_role;

------------------------------------------------------------------------------
-- 3. Unique-lead counts (dashboard_kpis() is unchanged)
------------------------------------------------------------------------------

create or replace function public.lead_unique_counts(p_from date default null, p_to date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_tz constant text := 'Africa/Cairo';
  v_from date := coalesce(p_from, date_trunc('month', now() at time zone v_tz)::date);
  v_to date := coalesce(p_to, (date_trunc('month', now() at time zone v_tz) + interval '1 month - 1 day')::date);
  v_from_ts timestamptz;
  v_to_ts timestamptz;
begin
  if not public.academy_can_manage_trials() then
    raise exception 'Only active admissions staff can view lead counts.' using errcode = '42501';
  end if;
  if v_to < v_from then
    raise exception 'The end date is before the start date.' using errcode = '22023';
  end if;
  v_from_ts := v_from::timestamp at time zone v_tz;
  v_to_ts := (v_to + 1)::timestamp at time zone v_tz;
  -- Same populations as A1 and T1 in dashboard_kpis(): regular (not Internal/Test) leads created in the period.
  return (
    with p as (select * from public.leads where not is_internal and created_at >= v_from_ts and created_at < v_to_ts),
    s as (select * from p where coalesce(lead_type, 'student') = 'student'),
    t as (select * from p where lead_type = 'teacher_training')
    select jsonb_build_object(
      'period', jsonb_build_object('from', v_from, 'to', v_to, 'timezone', v_tz),
      'A1_submissions', (select count(*) from s),
      'A1_linked_duplicates', (select count(*) from s where duplicate_of is not null),
      'A1_unique', (select count(*) from s where duplicate_of is null),
      'T1_submissions', (select count(*) from t),
      'T1_linked_duplicates', (select count(*) from t where duplicate_of is not null),
      'T1_unique', (select count(*) from t where duplicate_of is null),
      'linked_duplicates_open', (select count(*) from public.leads where duplicate_of is not null and status not in ('enrolled', 'lost'))
    ));
end;
$$;
revoke all on function public.lead_unique_counts(date, date) from public, anon;
grant execute on function public.lead_unique_counts(date, date) to authenticated, service_role;
