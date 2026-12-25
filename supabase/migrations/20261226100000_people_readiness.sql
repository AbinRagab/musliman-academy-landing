-- Phase 5B: readiness worked out in the database (owner decision D2, clarification 2).
--
-- Readiness uses only essential requirements; optional profile fields never count.
--   Student (active): program, teaching language, learner type, assigned teacher, valid time zone,
--                     an active weekly schedule, and a guardian when the learner is a child.
--   Teacher (active): an active dashboard account, programs with teaching languages, weekly
--                     availability, a valid time zone.
-- The dashboard badges (admin/people/readiness.ts) follow the same rules.
--
-- Read-only: no table, no data, no policy and no existing function changes. Booking, the teacher
-- assignment guard and Preparation Mode are untouched.
--   academy_student_readiness_missing / academy_teacher_readiness_missing: SECURITY INVOKER, so they see
--     only rows the caller's policies allow (null for anything else).
--   get_people_readiness_summary: SECURITY INVOKER, academic roles only; exact totals for Today and the
--     workspaces.
--   get_student_profile_status: SECURITY DEFINER with an explicit academic-role check, because the account
--     status helper is not executable by API roles. Academic, subscription, payment and account statuses are
--     returned as separate values (clarification 6); payment and subscription only to roles that can already
--     read payments.

create or replace function public.academy_student_readiness_missing(p_student_id uuid)
returns text[]
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select array_remove(array[
    case when s.program_id is null then 'program' end,
    case when nullif(btrim(coalesce(s.teaching_language, '')), '') is null then 'teaching_language' end,
    case when s.learner_type is null then 'learner_type' end,
    case when s.assigned_teacher_id is null then 'teacher' end,
    case when s.timezone is null or not public.academy_valid_timezone(s.timezone) then 'timezone' end,
    case when not exists (select 1 from public.class_schedules cs where cs.student_id = s.id and cs.status = 'active') then 'schedule' end,
    case when s.learner_type = 'child' and s.guardian_id is null then 'guardian' end
  ], null)
  from public.students s
  where s.id = p_student_id;
$$;

create or replace function public.academy_teacher_readiness_missing(p_teacher_id uuid)
returns text[]
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select array_remove(array[
    case when not exists (select 1 from public.profiles p where p.id = t.profile_id and p.status = 'active') then 'account' end,
    case when not exists (select 1 from public.teacher_program_languages q where q.teacher_id = t.id) then 'programs' end,
    case when not exists (select 1 from public.teacher_weekly_availability w where w.teacher_id = t.id) then 'availability' end,
    case when t.timezone is null or not public.academy_valid_timezone(t.timezone) then 'timezone' end
  ], null)
  from public.teachers t
  where t.id = p_teacher_id;
$$;

create or replace function public.get_people_readiness_summary()
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_students jsonb;
  v_teachers jsonb;
begin
  if not public.academy_has_role(array['super_admin', 'admin', 'academic_manager']) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;

  with s as (
    select public.academy_student_readiness_missing(st.id) as missing
    from public.students st
    where coalesce(st.status, 'active') = 'active'
  ), items as (
    select item, count(*) as n from s, unnest(s.missing) as item group by item
  )
  select jsonb_build_object(
    'active', (select count(*) from s),
    'ready', (select count(*) from s where cardinality(missing) = 0),
    'needs_setup', (select count(*) from s where cardinality(missing) > 0),
    'missing', coalesce((select jsonb_object_agg(item, n) from items), '{}'::jsonb)
  ) into v_students;

  with t as (
    select public.academy_teacher_readiness_missing(te.id) as missing
    from public.teachers te
    where coalesce(te.status, 'active') = 'active'
  ), items as (
    select item, count(*) as n from t, unnest(t.missing) as item group by item
  )
  select jsonb_build_object(
    'active', (select count(*) from t),
    'ready', (select count(*) from t where cardinality(missing) = 0),
    'onboarding', (select count(*) from t where cardinality(missing) > 0),
    'missing', coalesce((select jsonb_object_agg(item, n) from items), '{}'::jsonb)
  ) into v_teachers;

  return jsonb_build_object('students', v_students, 'teachers', v_teachers);
end;
$$;

create or replace function public.get_student_profile_status(p_student_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_student public.students%rowtype;
  v_missing text[];
  v_finance boolean := public.academy_has_role(array['super_admin', 'admin', 'finance']);
  v_payment jsonb;
  v_package jsonb;
begin
  if not public.academy_has_role(array['super_admin', 'admin', 'academic_manager']) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  select * into v_student from public.students where id = p_student_id;
  if v_student.id is null then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;

  v_missing := array_remove(array[
    case when v_student.program_id is null then 'program' end,
    case when nullif(btrim(coalesce(v_student.teaching_language, '')), '') is null then 'teaching_language' end,
    case when v_student.learner_type is null then 'learner_type' end,
    case when v_student.assigned_teacher_id is null then 'teacher' end,
    case when v_student.timezone is null or not public.academy_valid_timezone(v_student.timezone) then 'timezone' end,
    case when not exists (select 1 from public.class_schedules cs where cs.student_id = v_student.id and cs.status = 'active') then 'schedule' end,
    case when v_student.learner_type = 'child' and v_student.guardian_id is null then 'guardian' end
  ], null);

  if v_finance then
    select jsonb_build_object('status', p.status, 'payment_date', p.payment_date, 'next_due_date', p.next_due_date)
      into v_payment
    from public.payments p where p.student_id = v_student.id
    order by p.payment_date desc nulls last, p.created_at desc limit 1;

    select jsonb_build_object('package_name', pk.name, 'sessions_included', p.sessions_included,
        'sessions_remaining', p.sessions_remaining, 'payment_status', p.status)
      into v_package
    from public.payments p left join public.payment_packages pk on pk.id = p.package_id
    where p.student_id = v_student.id and (p.package_id is not null or p.sessions_included is not null)
    order by p.payment_date desc nulls last, p.created_at desc limit 1;
  end if;

  return jsonb_build_object(
    'student_id', v_student.id,
    'readiness', jsonb_build_object(
      'state', case when coalesce(v_student.status, 'active') <> 'active' then 'inactive'
        when cardinality(v_missing) = 0 then 'ready' else 'needs_setup' end,
      'missing', to_jsonb(v_missing)),
    'academic_status', coalesce(v_student.status, 'active'),
    'account_status', public.academy_student_account_status(v_student.id),
    'finance_visible', v_finance,
    'payment', case when v_finance then coalesce(v_payment, jsonb_build_object('status', 'none')) end,
    'subscription', case when v_finance then coalesce(v_package, jsonb_build_object('package_name', null)) end
  );
end;
$$;

revoke all on function public.academy_student_readiness_missing(uuid) from public, anon;
revoke all on function public.academy_teacher_readiness_missing(uuid) from public, anon;
revoke all on function public.get_people_readiness_summary() from public, anon;
revoke all on function public.get_student_profile_status(uuid) from public, anon;
grant execute on function public.academy_student_readiness_missing(uuid) to authenticated;
grant execute on function public.academy_teacher_readiness_missing(uuid) to authenticated;
grant execute on function public.get_people_readiness_summary() to authenticated;
grant execute on function public.get_student_profile_status(uuid) to authenticated;

comment on function public.get_people_readiness_summary() is
  'Phase 5B: exact readiness totals for active students and teachers (essential requirements only). Academic roles.';
comment on function public.get_student_profile_status(uuid) is
  'Phase 5B: readiness plus academic, subscription, payment and account statuses as separate values. Academic roles; finance details only for roles that can read payments.';
