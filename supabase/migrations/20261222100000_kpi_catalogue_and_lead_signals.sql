-- Phase 1C: one KPI catalogue, Internal/Test lead classification, possible-duplicate signals.
-- Additive only: new columns default to "not internal", no existing row or status is changed.
--
-- 1. leads.is_internal (+ reason, who, when). Only active super admins and admins can change it, through
--    set_lead_classification(), with a meaningful reason. Every change is written to the append-only
--    lead_classification_events table and to the lead's activity timeline. Direct API writes are refused.
-- 2. lead_contact_signals(): per lead, how many other leads share its WhatsApp number or email, and how many
--    of those look like the same enquiry (possible duplicate) rather than another learner on a shared family
--    contact. Read-only; nothing is merged, deleted or excluded.
-- 3. dashboard_kpis(from, to): every dashboard KPI from one definition (see PHASE_1C_AUDIT_AND_KPI_PROPOSAL.md
--    §5). Academy calendar Africa/Cairo, ranges [from 00:00, to + 1 day 00:00), exact counts, rates as
--    numerator/denominator, money per currency only. Groups are returned only to roles allowed to see them.

------------------------------------------------------------------------------
-- 1. Internal/Test classification
------------------------------------------------------------------------------

alter table public.leads
  add column if not exists is_internal boolean not null default false,
  add column if not exists internal_reason text,
  add column if not exists internal_marked_at timestamptz,
  add column if not exists internal_marked_by uuid references public.profiles(id) on delete set null;

create table if not exists public.lead_classification_events (
  id bigint generated always as identity primary key,
  lead_id uuid references public.leads(id) on delete set null,
  from_internal boolean not null,
  to_internal boolean not null,
  reason text not null,
  actor_id uuid,
  actor_role text,
  created_at timestamptz not null default now()
);
create index if not exists lead_classification_events_lead_idx on public.lead_classification_events (lead_id, created_at desc);

alter table public.lead_classification_events enable row level security;
revoke all on public.lead_classification_events from public, anon, authenticated;
grant select on public.lead_classification_events to authenticated, service_role;
drop policy if exists "Active administrators can read lead classification events" on public.lead_classification_events;
create policy "Active administrators can read lead classification events" on public.lead_classification_events
  for select to authenticated using (public.get_current_user_role() in ('super_admin', 'admin'));

create or replace function public.reject_lead_classification_event_change()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'Lead classification events are append-only.' using errcode = '42501';
end;
$$;
revoke all on function public.reject_lead_classification_event_change() from public, anon, authenticated, service_role;

drop trigger if exists lead_classification_events_append_only on public.lead_classification_events;
create trigger lead_classification_events_append_only before update or delete on public.lead_classification_events
  for each row execute function public.reject_lead_classification_event_change();
drop trigger if exists lead_classification_events_no_truncate on public.lead_classification_events;
create trigger lead_classification_events_no_truncate before truncate on public.lead_classification_events
  for each statement execute function public.reject_lead_classification_event_change();

-- API callers (anon/authenticated) cannot set or change the classification directly; only
-- set_lead_classification() can, by setting musliman.lead_classification for its own write.
create or replace function public.guard_lead_classification()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_api boolean := coalesce(auth.role(), '') in ('anon', 'authenticated');
  v_via_rpc boolean := coalesce(current_setting('musliman.lead_classification', true), '') = 'on';
begin
  if not v_api or v_via_rpc then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.is_internal or new.internal_reason is not null or new.internal_marked_at is not null or new.internal_marked_by is not null then
      raise exception 'Leads are created as regular leads. An administrator can classify them as internal afterwards.' using errcode = '42501';
    end if;
  elsif new.is_internal is distinct from old.is_internal
     or new.internal_reason is distinct from old.internal_reason
     or new.internal_marked_at is distinct from old.internal_marked_at
     or new.internal_marked_by is distinct from old.internal_marked_by then
    raise exception 'Use the Internal/Test classification action to change this.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_lead_classification() from public, anon, authenticated, service_role;

drop trigger if exists leads_guard_classification on public.leads;
create trigger leads_guard_classification before insert or update on public.leads
  for each row execute function public.guard_lead_classification();

create or replace function public.set_lead_classification(p_lead_id uuid, p_internal boolean, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := public.get_current_user_role()::text;
  v_lead public.leads%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_role is null or v_role not in ('super_admin', 'admin') then
    raise exception 'Only an active administrator can classify leads.' using errcode = '42501';
  end if;
  if p_internal is null then
    raise exception 'Choose Internal/Test or Regular.' using errcode = '22023';
  end if;
  if not public.account_change_reason_is_meaningful(v_reason) then
    raise exception 'A reason of at least 10 characters is required to change a lead classification.' using errcode = '22023';
  end if;

  select * into v_lead from public.leads where id = p_lead_id for update;
  if not found then
    raise exception 'Lead not found.' using errcode = 'P0002';
  end if;
  if v_lead.is_internal = p_internal then
    raise exception 'The lead already has this classification.' using errcode = '22023';
  end if;

  perform set_config('musliman.lead_classification', 'on', true);
  update public.leads
     set is_internal = p_internal,
         internal_reason = case when p_internal then v_reason else null end,
         internal_marked_at = case when p_internal then now() else null end,
         internal_marked_by = case when p_internal then auth.uid() else null end
   where id = p_lead_id;
  perform set_config('musliman.lead_classification', '', true);

  insert into public.lead_classification_events (lead_id, from_internal, to_internal, reason, actor_id, actor_role)
  values (p_lead_id, v_lead.is_internal, p_internal, v_reason, auth.uid(), v_role);

  insert into public.lead_activity_logs (lead_id, action_type, description, old_value, new_value, created_by)
  values (p_lead_id, 'classification_changed',
          case when p_internal then 'Classified as Internal/Test: ' else 'Classified as a regular lead: ' end || v_reason,
          case when v_lead.is_internal then 'internal' else 'regular' end,
          case when p_internal then 'internal' else 'regular' end,
          auth.uid());

  return jsonb_build_object('lead_id', p_lead_id, 'is_internal', p_internal);
end;
$$;
revoke all on function public.set_lead_classification(uuid, boolean, text) from public, anon;
grant execute on function public.set_lead_classification(uuid, boolean, text) to authenticated, service_role;

------------------------------------------------------------------------------
-- 2. Contact signals: possible duplicates and shared family contacts
------------------------------------------------------------------------------

-- WhatsApp numbers are compared on their last 9 digits, so "+20 10…" and "010…" match.
create or replace function public.lead_phone_key(p_phone text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')) >= 9 then right(regexp_replace(p_phone, '\D', '', 'g'), 9)
    when length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')) >= 7 then regexp_replace(p_phone, '\D', '', 'g')
  end
$$;

create or replace function public.lead_name_key(p_name text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select nullif(lower(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g')), '')
$$;

-- For each requested lead: other leads on the same WhatsApp number or email (shared_contact_count), and how
-- many of those look like the same enquiry (possible_duplicate_count): same lead type and either the same
-- name and age, or submitted within 10 minutes with the same age and program. A different learner on the
-- same family contact (siblings) counts only as a shared contact. trial_awaiting_outcome: an open trial whose
-- session ended more than an hour ago without an outcome.
create or replace function public.lead_contact_signals(p_lead_ids uuid[])
returns table (lead_id uuid, shared_contact_count integer, possible_duplicate_count integer, trial_awaiting_outcome boolean)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.academy_can_manage_trials() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if coalesce(array_length(p_lead_ids, 1), 0) > 2000 then
    raise exception 'Ask for at most 2000 leads at a time.' using errcode = '22023';
  end if;

  -- Every lead's contact keys are computed once; matches use equality joins on those keys.
  return query
  with keyed as materialized (
    select k.* from (
      select l.id, coalesce(l.lead_type, 'student') as ltype, public.lead_phone_key(l.whatsapp) as phone_key,
             nullif(lower(btrim(coalesce(l.email, ''))), '') as email_key, public.lead_name_key(l.full_name) as name_key,
             nullif(btrim(coalesce(l.student_age, '')), '') as age, l.program_id, l.created_at
      from public.leads l
    ) k
    where k.phone_key is not null or k.email_key is not null
  ),
  wanted as materialized (select distinct w.id from unnest(p_lead_ids) as w(id) where w.id is not null),
  target as materialized (select k.* from keyed k join wanted w on w.id = k.id),
  matches as materialized (
    select t.id as target_id, o.id as other_id, t.ltype as t_ltype, o.ltype as o_ltype, t.name_key as t_name, o.name_key as o_name,
           t.age as t_age, o.age as o_age, t.program_id as t_program, o.program_id as o_program, t.created_at as t_created, o.created_at as o_created
    from target t join keyed o on o.phone_key = t.phone_key and o.id <> t.id
    union
    select t.id, o.id, t.ltype, o.ltype, t.name_key, o.name_key, t.age, o.age, t.program_id, o.program_id, t.created_at, o.created_at
    from target t join keyed o on o.email_key = t.email_key and o.id <> t.id
  ),
  agg as (
    select m.target_id,
           count(distinct m.other_id) as shared,
           count(distinct m.other_id) filter (where m.t_ltype = m.o_ltype and (
              (m.t_name is not null and m.t_name = m.o_name and (m.t_age is null or m.o_age is null or m.t_age = m.o_age))
              or (abs(extract(epoch from (m.t_created - m.o_created))) <= 600 and m.t_age is not distinct from m.o_age and m.t_program is not distinct from m.o_program)
           )) as dup
    from matches m group by m.target_id
  ),
  awaiting as (
    select distinct ft.lead_id
    from public.free_trials ft join public.classes c on c.id = ft.class_id join wanted w on w.id = ft.lead_id
    where ft.status in ('scheduled', 'rescheduled') and c.status in ('scheduled', 'rescheduled', 'live')
      and c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30) + 60) < now()
  )
  select l.id, coalesce(a.shared, 0)::integer, coalesce(a.dup, 0)::integer, (aw.lead_id is not null)
  from public.leads l
  join wanted w on w.id = l.id
  left join agg a on a.target_id = l.id
  left join awaiting aw on aw.lead_id = l.id;
end;
$$;
revoke all on function public.lead_contact_signals(uuid[]) from public, anon;
grant execute on function public.lead_contact_signals(uuid[]) to authenticated, service_role;

------------------------------------------------------------------------------
-- 3. KPI catalogue
------------------------------------------------------------------------------

create or replace function public.dashboard_kpis(p_from date default null, p_to date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_tz constant text := 'Africa/Cairo';
  v_today date := (now() at time zone v_tz)::date;
  v_from date := coalesce(p_from, date_trunc('month', now() at time zone v_tz)::date);
  v_to date := coalesce(p_to, (date_trunc('month', now() at time zone v_tz) + interval '1 month - 1 day')::date);
  v_from_ts timestamptz;
  v_to_ts timestamptz;
  v_today_start timestamptz := v_today::timestamp at time zone v_tz;
  v_today_end timestamptz := (v_today + 1)::timestamp at time zone v_tz;
  v_cutover date := coalesce((select (value ->> 'date')::date from public.academy_settings where key = 'academy_operations_cutover'), date '1900-01-01');
  v_result jsonb;
  v_any boolean := false;
begin
  if v_to < v_from then
    raise exception 'The end date is before the start date.' using errcode = '22023';
  end if;
  if v_to - v_from > 1100 then
    raise exception 'Choose a period of at most three years.' using errcode = '22023';
  end if;
  v_from_ts := v_from::timestamp at time zone v_tz;
  v_to_ts := (v_to + 1)::timestamp at time zone v_tz;

  v_result := jsonb_build_object('period', jsonb_build_object(
    'from', v_from, 'to', v_to, 'today', v_today, 'timezone', v_tz, 'cutover', v_cutover, 'generated_at', now()));

  -- Admissions (student pipeline excludes teacher-training and Internal/Test leads) and training.
  if public.academy_can_manage_trials() then
    v_any := true;
    v_result := v_result || jsonb_build_object('admissions', (
      with sl as (select * from public.leads where coalesce(lead_type, 'student') = 'student' and not is_internal),
      tl as (select * from public.leads where lead_type = 'teacher_training' and not is_internal),
      -- Trials attributable to the student pipeline: no lead, or a regular student lead.
      tr as (
        select ft.id, ft.status, c.starts_at, c.status as class_status, c.duration_minutes
        from public.free_trials ft
        left join public.classes c on c.id = ft.class_id
        left join public.leads l on l.id = ft.lead_id
        where ft.lead_id is null or (coalesce(l.lead_type, 'student') = 'student' and not l.is_internal)
      ),
      held as (select * from tr where status in ('completed', 'converted', 'not_converted') and starts_at >= v_from_ts and starts_at < v_to_ts),
      cohort as (select * from sl where created_at >= v_from_ts and created_at < v_to_ts)
      select jsonb_build_object(
        'A1_new_student_leads', (select count(*) from sl where created_at >= v_from_ts and created_at < v_to_ts),
        'A2_awaiting_first_contact', (select count(*) from sl where status = 'new'),
        'A2_oldest_age_days', (select (v_today - min((created_at at time zone v_tz)::date)) from sl where status = 'new'),
        'A3_unassigned', (select count(*) from sl where status in ('new', 'contacted') and assigned_to is null),
        'A4_follow_ups_due', (select count(*) from sl where status not in ('enrolled', 'lost') and next_follow_up_at < v_today_end),
        'A4_follow_ups_overdue', (select count(*) from sl where status not in ('enrolled', 'lost') and next_follow_up_at < v_today_start),
        'A5_trials_next_7_days', (select count(*) from tr where status in ('scheduled', 'rescheduled') and class_status in ('scheduled', 'rescheduled', 'live')
                                    and starts_at >= now() and starts_at < now() + interval '7 days'),
        'A5b_trials_awaiting_outcome', (select count(*) from tr where status in ('scheduled', 'rescheduled') and class_status in ('scheduled', 'rescheduled', 'live')
                                    and starts_at + make_interval(mins => coalesce(duration_minutes, 30) + 60) < now()),
        'A6_trials_held', (select count(*) from held),
        'A7_trial_show_rate', jsonb_build_object(
            'numerator', (select count(*) from held),
            'denominator', (select count(*) from held) + (select count(*) from tr where status = 'no_show' and starts_at >= v_from_ts and starts_at < v_to_ts)),
        'A8_lead_conversion', jsonb_build_object(
            'numerator', (select count(*) from cohort where converted_student_id is not null),
            'denominator', (select count(*) from cohort)),
        'A9_trial_conversion', jsonb_build_object(
            'numerator', (select count(*) from held where status = 'converted'),
            'denominator', (select count(*) from held)),
        'A10_enrolments', (select count(*) from public.students s left join public.leads l on l.id = s.lead_id
                            where s.enrolled_at >= v_from_ts and s.enrolled_at < v_to_ts and not coalesce(l.is_internal, false)),
        'T1_new_training_applications', (select count(*) from tl where created_at >= v_from_ts and created_at < v_to_ts),
        'T2_training_awaiting_contact', (select count(*) from tl where status = 'new'),
        'internal_leads_excluded', (select count(*) from public.leads where is_internal)
      )));
  end if;

  if public.academy_can_manage_classes() then
    v_any := true;
    v_result := v_result || jsonb_build_object('operations', jsonb_build_object(
      'O1_sessions_today', (select count(*) from public.classes where starts_at >= v_today_start and starts_at < v_today_end and status <> 'cancelled'),
      'O2_sessions_without_outcome', (select count(*) from public.classes where status in ('scheduled', 'rescheduled', 'live')
          and starts_at + make_interval(mins => coalesce(duration_minutes, 30) + 60) < now() and class_date >= v_cutover),
      'O3_reports_overdue', (select count(*) from public.classes where session_type = 'regular' and status = 'completed'
          and report_submitted_at is null and starts_at < now() - interval '24 hours' and class_date >= v_cutover),
      'O4_attendance_issues_today', (select count(*) from public.attendance a join public.classes c on c.id = a.class_id
          where a.status in ('absent', 'late') and c.starts_at >= v_today_start and c.starts_at < v_today_end),
      'O5_sessions_completed', (select jsonb_build_object(
          'total', count(*), 'trial', count(*) filter (where session_type = 'trial'), 'regular', count(*) filter (where coalesce(session_type, 'regular') = 'regular'))
          from public.classes where status = 'completed' and starts_at >= v_from_ts and starts_at < v_to_ts),
      'O6_report_completion', (select jsonb_build_object('numerator', count(*) filter (where report_submitted_at is not null), 'denominator', count(*))
          from public.classes where session_type = 'regular' and status = 'completed' and starts_at >= v_from_ts and starts_at < v_to_ts and class_date >= v_cutover),
      'O7_attendance', (select jsonb_build_object(
          'numerator', count(*) filter (where a.status in ('present', 'late')),
          'denominator', count(*) filter (where a.status in ('present', 'late', 'absent')),
          'present', count(*) filter (where a.status = 'present'), 'late', count(*) filter (where a.status = 'late'),
          'absent', count(*) filter (where a.status = 'absent'), 'excused', count(*) filter (where a.status = 'excused'),
          'cancelled', count(*) filter (where a.status = 'cancelled'))
          from public.attendance a join public.classes c on c.id = a.class_id where c.starts_at >= v_from_ts and c.starts_at < v_to_ts),
      'O8_open_teacher_warnings', (select count(*) from public.teacher_warnings where resolved_at is null),
      -- Totals behind the Operations lists, with the same filters as academy_ops_overview(), so a cut-off list
      -- can say "showing 50 of N".
      'list_totals', jsonb_build_object(
        'outcomes_missing', (select count(*) from public.classes where status in ('scheduled', 'rescheduled', 'live')
            and starts_at + make_interval(mins => coalesce(duration_minutes, 30) + 60) < now() and class_date >= v_cutover),
        'reports_overdue', (select count(*) from public.classes where session_type = 'regular' and status = 'completed'
            and report_submitted_at is null and starts_at < now() - interval '24 hours' and class_date >= v_cutover),
        'links_missing', (select count(*) from public.classes where status in ('scheduled', 'rescheduled')
            and starts_at between now() and now() + interval '7 days' and public.academy_link_status(meeting_link) <> 'ready'))
    ));
  end if;

  if public.academy_can_manage_trials() then
    v_result := jsonb_set(v_result, '{admissions,list_totals}', jsonb_build_object(
      'new_leads', (select count(*) from public.leads where status = 'new' and coalesce(lead_type, 'student') = 'student'),
      'upcoming_trials', (select count(*) from public.classes c join public.free_trials ft on ft.class_id = c.id
          where c.session_type = 'trial' and c.status in ('scheduled', 'rescheduled', 'live')
            and c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30)) > now() and c.starts_at < now() + interval '7 days')));
  end if;

  if public.academy_can_enroll() or public.academy_can_manage_classes() then
    v_any := true;
    v_result := v_result || jsonb_build_object('students', jsonb_build_object(
      'S1_active_students', (select count(*) from public.students where status = 'active'),
      'S2_active_without_teacher', (select count(*) from public.students where status = 'active' and assigned_teacher_id is null)));
  end if;

  -- Finance: never adds currencies together. A row without a currency is reported under '(none)'.
  if public.academy_can_manage_finance() then
    v_any := true;
    v_result := v_result || jsonb_build_object('finance', jsonb_build_object(
      'F1_collected', coalesce((select jsonb_agg(jsonb_build_object('currency', cur, 'amount', amt, 'rows', n) order by cur) from (
          select coalesce(nullif(btrim(currency), ''), '(none)') cur, sum(coalesce(amount, 0)) amt, count(*) n
          from public.payments where status = 'paid' and payment_date >= v_from and payment_date <= v_to group by 1) x), '[]'::jsonb),
      'F2_outstanding', coalesce((select jsonb_agg(jsonb_build_object('currency', cur, 'amount', amt, 'rows', n, 'overdue_amount', oamt, 'overdue_rows', orows) order by cur) from (
          select coalesce(nullif(btrim(currency), ''), '(none)') cur, sum(coalesce(amount, 0)) amt, count(*) n,
                 coalesce(sum(coalesce(amount, 0)) filter (where next_due_date < v_today), 0) oamt, count(*) filter (where next_due_date < v_today) orows
          from public.payments where status in ('pending', 'overdue') group by 1) x), '[]'::jsonb),
      'F2_outstanding_rows', (select count(*) from public.payments where status in ('pending', 'overdue')),
      'F2_overdue_rows', (select count(*) from public.payments where status in ('pending', 'overdue') and next_due_date < v_today),
      'F4_payments_due_7_days', (select count(*) from public.payments p join public.students s on s.id = p.student_id
          where p.status in ('pending', 'overdue') and (p.next_due_date is null or p.next_due_date <= v_today + 7)),
      'F5_statements_awaiting', (select count(*) from public.teacher_pay_statements where status in ('in_review', 'approved')),
      'payment_counts', (select jsonb_build_object(
          'paid', count(*) filter (where status = 'paid'),
          'pending_not_due', count(*) filter (where status in ('pending', 'overdue') and (next_due_date is null or next_due_date >= v_today)),
          'overdue', count(*) filter (where status in ('pending', 'overdue') and next_due_date < v_today),
          'refunded', count(*) filter (where status = 'refunded'), 'cancelled', count(*) filter (where status = 'cancelled'),
          'total', count(*)) from public.payments),
      'currencies_without_code', (select count(*) from public.payments where nullif(btrim(coalesce(currency, '')), '') is null),
      -- Same filter as academy_ops_overview().payments_due (Cairo date, see below), so the
      -- Operations list can say "showing 50 of N".
      'list_totals', jsonb_build_object(
        'payments_due', (select count(*) from public.payments p join public.students s on s.id = p.student_id
            where p.status in ('pending', 'overdue') and (p.next_due_date is null or p.next_due_date <= v_today + 7)),
        'statements_awaiting', (select count(*) from public.teacher_pay_statements where status in ('in_review', 'approved')))
    ));
  end if;

  if not v_any then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return v_result;
end;
$$;
revoke all on function public.dashboard_kpis(date, date) from public, anon;
grant execute on function public.dashboard_kpis(date, date) to authenticated, service_role;

-- The Operations "Payments due" list used the database date (UTC), while the KPIs use Cairo. Between
-- 00:00 and 02:00/03:00 Cairo the two could differ by one day of payments. This is the function from
-- 20261201150000 with one change: `current_date + 7` becomes `v_today + 7` (v_today is the Cairo date).
-- Existing grants are kept by create or replace.
create or replace function public.academy_ops_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_result jsonb := '{}'::jsonb;
  v_today date := (now() at time zone 'Africa/Cairo')::date;
begin
  if not public.academy_can_view_operations() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;

  if public.academy_can_manage_trials() then
    v_result := v_result || jsonb_build_object(
      'new_leads', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('lead_id', l.id, 'full_name', l.full_name, 'program', coalesce(p.name, l.program_name), 'created_at', l.created_at,
          'owner', (select full_name from public.profiles where id = l.assigned_to), 'country', l.country) as x
        from public.leads l left join public.programs p on p.id = l.program_id
        where l.status = 'new' and coalesce(l.lead_type, 'student') = 'student'
        order by l.created_at desc limit 25) q), '[]'::jsonb),
      'unassigned_leads', (select count(*) from public.leads l where l.assigned_to is null and l.status in ('new', 'contacted') and coalesce(l.lead_type, 'student') = 'student'),
      'upcoming_trials', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'trial_id', ft.id, 'lead_id', c.lead_id, 'learner', l.full_name, 'starts_at', c.starts_at,
          'timezone', c.timezone, 'teacher', (select teacher_name from public.academy_teacher_contact(c.teacher_id)),
          'link_status', public.academy_link_status(c.meeting_link), 'invitation_status', public.academy_invitation_status(c.id),
          'manual_status', public.academy_manual_delivery_status(c.id)) as x
        from public.classes c join public.free_trials ft on ft.class_id = c.id left join public.leads l on l.id = c.lead_id
        where c.session_type = 'trial' and c.status in ('scheduled', 'rescheduled', 'live') and c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30)) > now()
          and c.starts_at < now() + interval '7 days'
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'failed_invitations', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('event_id', e.id, 'class_id', e.related_entity_id, 'event_type', e.event_type, 'recipient', e.recipient_role,
          'last_error', e.last_error, 'learner', (select learner_name from public.academy_learner_contact(e.related_entity_id)), 'failed_at', e.processed_at) as x
        from public.notification_events e join public.classes c on c.id = e.related_entity_id
        where e.event_type like 'academy.%' and e.status = 'failed' and c.status in ('scheduled', 'rescheduled', 'live')
        order by e.processed_at desc nulls last limit 50) q), '[]'::jsonb),
      'trials_missing_email', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'lead_id', c.lead_id, 'learner', l.full_name, 'starts_at', c.starts_at, 'timezone', c.timezone,
          'manual_status', public.academy_manual_delivery_status(c.id)) as x
        from public.classes c join public.leads l on l.id = c.lead_id
        where c.session_type = 'trial' and c.status in ('scheduled', 'rescheduled') and c.starts_at > now() and nullif(btrim(coalesce(l.email, '')), '') is null
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'whatsapp_updates_needed', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'lead_id', c.lead_id, 'learner', (select learner_name from public.academy_learner_contact(c.id)),
          'starts_at', c.starts_at, 'timezone', public.academy_learner_timezone(c.id),
          'last_shared_starts_at', (select d.shared_starts_at from public.session_manual_deliveries d where d.class_id = c.id order by d.recorded_at desc limit 1),
          'manual_status', public.academy_manual_delivery_status(c.id)) as x
        from public.classes c
        where c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30)) > now()
          and exists (select 1 from public.session_manual_deliveries d where d.class_id = c.id)
          and public.academy_manual_delivery_status(c.id) in ('needs_update', 'cancelled_after_share')
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'awaiting_feedback', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'trial_id', ft.id, 'lead_id', ft.lead_id, 'learner', l.full_name, 'starts_at', c.starts_at, 'timezone', c.timezone,
          'teacher', (select teacher_name from public.academy_teacher_contact(ft.teacher_id)), 'outcome_recorded', c.status not in ('scheduled', 'rescheduled', 'live')) as x
        from public.free_trials ft join public.classes c on c.id = ft.class_id left join public.leads l on l.id = ft.lead_id
        where ft.feedback_submitted_at is null and ft.status in ('scheduled', 'rescheduled', 'completed')
          and c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30)) < now()
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'awaiting_decision', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('trial_id', ft.id, 'class_id', ft.class_id, 'lead_id', ft.lead_id, 'learner', l.full_name,
          'recommendation', ft.recommendation, 'family_decision', ft.family_decision, 'follow_up_at', ft.follow_up_at,
          'owner', (select full_name from public.profiles where id = coalesce(ft.follow_up_owner_id, l.assigned_to)),
          'teacher', (select teacher_name from public.academy_teacher_contact(ft.teacher_id))) as x
        from public.free_trials ft join public.leads l on l.id = ft.lead_id
        where ft.status = 'completed' and l.converted_student_id is null
          and coalesce(ft.family_decision, 'awaiting_decision') in ('awaiting_decision', 'follow_up_required')
        order by coalesce(ft.follow_up_at, ft.updated_at) limit 50) q), '[]'::jsonb),
      'no_shows_to_rebook', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('trial_id', ft.id, 'class_id', ft.class_id, 'lead_id', ft.lead_id, 'learner', l.full_name, 'trial_date', ft.trial_date) as x
        from public.free_trials ft join public.leads l on l.id = ft.lead_id
        where ft.status = 'no_show' and l.converted_student_id is null and l.status <> 'lost'
          and not exists (select 1 from public.free_trials f2 where f2.lead_id = ft.lead_id and f2.created_at > ft.created_at)
        order by ft.updated_at desc limit 50) q), '[]'::jsonb)
    );
  end if;

  if public.academy_can_enroll() then
    v_result := v_result || jsonb_build_object(
      'enrollment_incomplete', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('student_id', s.id, 'student_name', s.student_name, 'lead_id', s.lead_id, 'missing', array_remove(array[
          case when s.assigned_teacher_id is null then 'teacher' end,
          case when not exists (select 1 from public.class_schedules cs where cs.student_id = s.id and cs.status = 'active') then 'schedule' end,
          case when public.academy_link_status(coalesce(s.meeting_link, (select cs.meeting_link from public.class_schedules cs where cs.student_id = s.id and cs.status = 'active' limit 1))) <> 'ready' then 'meeting_link' end,
          case when not exists (select 1 from public.payments p where p.student_id = s.id) then 'payment' end,
          case when s.profile_id is null then 'dashboard_access' end
        ], null)) as x
        from public.students s
        where s.enrolled_at is not null and coalesce(s.status, 'active') in ('active', 'pending_start')
        order by s.enrolled_at desc limit 100) q where jsonb_array_length(x -> 'missing') > 0), '[]'::jsonb)
    );
  end if;

  if public.academy_can_manage_classes() then
    v_result := v_result || jsonb_build_object(
      'sessions_today', (select count(*) from public.classes c where (c.starts_at at time zone 'Africa/Cairo')::date = v_today and c.status <> 'cancelled'),
      'outcomes_missing', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'session_type', c.session_type, 'starts_at', c.starts_at, 'timezone', c.timezone,
          'teacher', (select teacher_name from public.academy_teacher_contact(c.teacher_id)),
          'learner', (select learner_name from public.academy_learner_contact(c.id))) as x
        from public.classes c
        where c.status in ('scheduled', 'rescheduled', 'live') and c.starts_at + make_interval(mins => coalesce(c.duration_minutes, 30) + 60) < now()
          and c.class_date >= public.academy_cutover_date()
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'reports_overdue', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'starts_at', c.starts_at, 'timezone', c.timezone,
          'teacher', (select teacher_name from public.academy_teacher_contact(c.teacher_id)),
          'learner', (select learner_name from public.academy_learner_contact(c.id))) as x
        from public.classes c
        where c.session_type = 'regular' and c.status = 'completed' and c.report_submitted_at is null
          and c.starts_at < now() - interval '24 hours' and c.class_date >= public.academy_cutover_date()
        order by c.starts_at limit 50) q), '[]'::jsonb),
      'links_missing', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'session_type', c.session_type, 'starts_at', c.starts_at, 'timezone', c.timezone,
          'link_status', public.academy_link_status(c.meeting_link), 'learner', (select learner_name from public.academy_learner_contact(c.id))) as x
        from public.classes c
        where c.status in ('scheduled', 'rescheduled') and c.starts_at between now() and now() + interval '7 days'
          and public.academy_link_status(c.meeting_link) <> 'ready'
        order by c.starts_at limit 50) q), '[]'::jsonb)
    );
  end if;

  if public.academy_can_manage_finance() then
    v_result := v_result || jsonb_build_object(
      'payments_due', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('payment_id', p.id, 'student_id', p.student_id, 'student_name', s.student_name, 'amount', p.amount, 'currency', p.currency,
          'status', p.status, 'next_due_date', p.next_due_date) as x
        from public.payments p join public.students s on s.id = p.student_id
        where p.status in ('pending', 'overdue') and (p.next_due_date is null or p.next_due_date <= v_today + 7)
        order by p.next_due_date nulls first limit 50) q), '[]'::jsonb),
      'low_balances', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('student_id', s.id, 'student_name', s.student_name,
          'remaining', coalesce((select sum(p.sessions_remaining) from public.payments p where p.student_id = s.id and p.status = 'paid'), 0)) as x
        from public.students s
        where coalesce(s.status, 'active') = 'active'
          and coalesce((select sum(p.sessions_remaining) from public.payments p where p.student_id = s.id and p.status = 'paid'), 0) <= 2
          and exists (select 1 from public.class_schedules cs where cs.student_id = s.id and cs.status = 'active')
        order by 1 limit 50) q), '[]'::jsonb),
      'sessions_without_package', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('class_id', c.id, 'student_name', (select student_name from public.students where id = c.student_id),
          'starts_at', c.starts_at, 'package_status', c.package_status) as x
        from public.classes c where c.package_status in ('no_package', 'review_required', 'blocked')
        order by c.starts_at desc limit 50) q), '[]'::jsonb),
      'missing_rates', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('teacher_id', e.teacher_id, 'teacher', (select teacher_name from public.academy_teacher_contact(e.teacher_id)),
          'rows', count(*), 'earliest', min(e.session_date)) as x
        from public.teacher_earning_entries e where e.flag = 'missing_rate' and e.approved_statement_id is null
        group by e.teacher_id) q), '[]'::jsonb),
      'policy_required_rows', (select count(*) from public.teacher_earning_entries e where e.flag = 'policy_required' and e.approved_statement_id is null),
      'hours_awaiting_review', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('teacher_id', e.teacher_id, 'teacher', (select teacher_name from public.academy_teacher_contact(e.teacher_id)),
          'period_month', e.period_month, 'payable_minutes', sum(coalesce(e.payable_minutes, 0)), 'rows', count(*)) as x
        from public.teacher_earning_entries e
        where e.approved_statement_id is null and e.settlement = 'statement'
        group by e.teacher_id, e.period_month order by e.period_month, 1 limit 50) q), '[]'::jsonb),
      'statements_awaiting', coalesce((select jsonb_agg(x) from (
        select jsonb_build_object('statement_id', st.id, 'teacher_id', st.teacher_id, 'teacher', (select teacher_name from public.academy_teacher_contact(st.teacher_id)),
          'period_month', st.period_month, 'status', st.status, 'totals', public.academy_statement_totals(st.id)) as x
        from public.teacher_pay_statements st where st.status in ('in_review', 'approved')
        order by st.period_month, st.status limit 50) q), '[]'::jsonb)
    );
  end if;

  return v_result;
end;
$$;
