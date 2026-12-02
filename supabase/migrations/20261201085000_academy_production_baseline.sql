-- Production baseline the repository never had (exported from production on 2026-12-02,
-- see DASHBOARD_SETUP.md "Production compatibility"). Everything here is created only when it
-- is missing: on production this migration changes nothing.
--
-- * payment_session_usage: one usage row per class; reversals and re-applications are recorded
--   in payment_session_usage_adjustments (production's ledger).
-- * try_record_payment_session_usage / reconcile_payment_session_usage: production's source, verbatim.
-- * current_user_has_role / current_user_has_role_or_service: used by production's functions.
--   RECONSTRUCTED until the production definitions are exported (replace with the exact text).

alter table public.payment_session_usage
  add column if not exists reversed_at timestamptz,
  add column if not exists reversed_by uuid references public.profiles(id) on delete set null,
  add column if not exists reversal_reason text;

do $$
begin
  if not exists (
    select 1 from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = all(c.conkey)
    where c.conrelid = 'public.payment_session_usage'::regclass and c.contype = 'u' and array_length(c.conkey, 1) = 1 and a.attname = 'class_id'
  ) then
    if exists (select 1 from public.payment_session_usage group by class_id having count(*) > 1) then
      raise exception 'payment_session_usage has several rows for one class; resolve them before this migration (production allows one row per class).';
    end if;
    alter table public.payment_session_usage add constraint payment_session_usage_class_id_key unique (class_id);
  end if;
  -- Redundant once class_id alone is unique; production does not have it.
  alter table public.payment_session_usage drop constraint if exists payment_session_usage_payment_id_class_id_key;
end $$;

create table if not exists public.payment_session_usage_adjustments (
  id uuid primary key default gen_random_uuid(),
  usage_id uuid not null references public.payment_session_usage(id) on delete cascade,
  payment_id uuid not null references public.payments(id) on delete cascade,
  class_id uuid not null references public.classes(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  adjustment_type text not null constraint payment_session_usage_adjustments_adjustment_type_check check (adjustment_type = any (array['reversed'::text, 'reapplied'::text])),
  sessions_delta integer not null constraint payment_session_usage_adjustments_sessions_delta_check check (sessions_delta <> 0),
  reason text not null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists payment_session_usage_adjustments_usage_idx on public.payment_session_usage_adjustments(usage_id, created_at desc);
alter table public.payment_session_usage_adjustments enable row level security;
revoke all on public.payment_session_usage_adjustments from anon;

do $outer$
begin
  if to_regprocedure('public.current_user_has_role(text[])') is null then
    execute $ddl$create function public.current_user_has_role(p_roles text[]) returns boolean language sql stable security definer set search_path = public
as $prod$
  select exists (select 1 from public.profiles where id = auth.uid() and role::text = any(p_roles) and status = 'active')
$prod$;$ddl$;
    
  end if;
end $outer$;

do $outer$
begin
  if to_regprocedure('public.current_user_has_role_or_service(text[])') is null then
    execute $ddl$create function public.current_user_has_role_or_service(p_roles text[]) returns boolean language sql stable security definer set search_path = public
as $prod$
  select coalesce(auth.role(), '') = 'service_role' or public.current_user_has_role(p_roles)
$prod$;$ddl$;
    
  end if;
end $outer$;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'payment_session_usage_adjustments') then
    create policy "Finance admins view payment session usage adjustments" on public.payment_session_usage_adjustments
      for select to authenticated using (public.current_user_has_role(array['super_admin', 'admin', 'finance']));
  end if;
end $$;

do $outer$
begin
  if to_regprocedure('public.reconcile_payment_session_usage(uuid,text)') is null then
    execute $ddl$create function public.reconcile_payment_session_usage(p_class_id uuid, p_reversal_reason text) returns jsonb language plpgsql security definer set search_path = public
as $prod$
declare
  v_class public.classes%rowtype;
  v_usage public.payment_session_usage%rowtype;
  v_payment public.payments%rowtype;
  v_teacher_id uuid;
  v_authorized_admin boolean;
  v_restored integer;
begin
  v_teacher_id := public.current_teacher_id();
  v_authorized_admin := public.current_user_has_role_or_service(array['super_admin', 'admin', 'finance']);

  select * into v_class
  from public.classes
  where id = p_class_id
  for update;

  if not found then
    raise exception 'Class not found.';
  end if;

  if v_authorized_admin then
    null;
  elsif auth.uid() is not null and v_teacher_id is not null and v_class.teacher_id = v_teacher_id then
    null;
  elsif public.current_user_has_role(array['student']) then
    raise exception 'Students cannot reconcile payment session usage.';
  else
    raise exception 'Not authorized to reconcile payment session usage.';
  end if;

  select * into v_usage
  from public.payment_session_usage psu
  where psu.class_id = p_class_id
  for update;

  if v_usage.id is null then
    return jsonb_build_object('status', 'no_active_usage', 'reason', p_reversal_reason);
  end if;

  if v_usage.reversed_at is not null then
    return jsonb_build_object('status', 'already_reversed', 'reason', v_usage.reversal_reason, 'usageId', v_usage.id);
  end if;

  select * into v_payment
  from public.payments
  where id = v_usage.payment_id
  for update;

  if v_payment.id is null then
    raise exception 'Payment record for session usage was not found.';
  end if;

  v_restored := v_usage.sessions_used;

  update public.payments
  set sessions_remaining = case
        when sessions_included is not null then least(sessions_included, coalesce(sessions_remaining, 0) + v_restored)
        else coalesce(sessions_remaining, 0) + v_restored
      end,
      updated_at = now()
  where id = v_payment.id;

  update public.payment_session_usage
  set reversed_at = now(),
      reversed_by = auth.uid(),
      reversal_reason = p_reversal_reason
  where id = v_usage.id
  returning * into v_usage;

  insert into public.payment_session_usage_adjustments(
    usage_id,
    payment_id,
    class_id,
    student_id,
    adjustment_type,
    sessions_delta,
    reason,
    created_by
  )
  values (
    v_usage.id,
    v_usage.payment_id,
    v_usage.class_id,
    v_usage.student_id,
    'reversed',
    v_restored,
    p_reversal_reason,
    auth.uid()
  );

  return jsonb_build_object('status', 'reversed', 'reason', p_reversal_reason, 'paymentId', v_usage.payment_id, 'usageId', v_usage.id);
end;
$prod$;$ddl$;
    revoke all on function public.reconcile_payment_session_usage(uuid, text) from public, anon, authenticated;
    grant execute on function public.reconcile_payment_session_usage(uuid, text) to service_role;
  end if;
end $outer$;

do $outer$
begin
  if to_regprocedure('public.try_record_payment_session_usage(uuid,boolean)') is null then
    execute $ddl$create function public.try_record_payment_session_usage(p_class_id uuid, p_raise_for_missing_package boolean) returns jsonb language plpgsql security definer set search_path = public
as $prod$
declare
  v_class public.classes%rowtype;
  v_attendance public.attendance%rowtype;
  v_payment public.payments%rowtype;
  v_usage public.payment_session_usage%rowtype;
  v_teacher_id uuid;
  v_authorized_admin boolean;
  v_reason text;
  v_reversal jsonb;
begin
  v_teacher_id := public.current_teacher_id();
  v_authorized_admin := public.current_user_has_role_or_service(array['super_admin', 'admin', 'finance']);

  select * into v_class
  from public.classes
  where id = p_class_id
  for update;

  if not found then
    raise exception 'Class not found.';
  end if;

  if v_authorized_admin then
    null;
  elsif auth.uid() is not null and v_teacher_id is not null and v_class.teacher_id = v_teacher_id then
    null;
  elsif public.current_user_has_role(array['student']) then
    raise exception 'Students cannot record payment session usage.';
  else
    raise exception 'Not authorized to record session usage.';
  end if;

  if not v_authorized_admin and v_teacher_id is not null and v_class.teacher_id is distinct from v_teacher_id then
    raise exception 'Teachers can only consume sessions for their own assigned classes.';
  end if;

  select * into v_attendance
  from public.attendance
  where class_id = p_class_id and student_id = v_class.student_id
  order by marked_at desc
  limit 1;

  if v_class.status in ('cancelled', 'teacher_absent', 'rescheduled') then
    v_reversal := public.reconcile_payment_session_usage(p_class_id, 'non_chargeable_class_status');
    return jsonb_build_object('status', 'skipped', 'reason', 'non_chargeable_class_status', 'reversal', v_reversal);
  end if;

  if found and v_attendance.status in ('excused', 'cancelled') then
    v_reversal := public.reconcile_payment_session_usage(p_class_id, 'non_chargeable_attendance_status:' || v_attendance.status);
    return jsonb_build_object('status', 'skipped', 'reason', 'non_chargeable_attendance_status', 'reversal', v_reversal);
  end if;

  if v_class.status not in ('completed', 'student_absent') then
    return jsonb_build_object('status', 'skipped', 'reason', 'class_not_complete');
  end if;

  if not found and v_class.status <> 'student_absent' then
    return jsonb_build_object('status', 'skipped', 'reason', 'attendance_required');
  end if;

  v_reason := case
    when v_class.status = 'student_absent' or (found and v_attendance.status = 'absent') then 'student_absent'
    when found and v_attendance.status = 'late' then 'completed_late'
    else 'completed_present'
  end;

  select * into v_usage
  from public.payment_session_usage psu
  where psu.class_id = p_class_id
  for update;

  if v_usage.id is not null and v_usage.reversed_at is null then
    return jsonb_build_object('status', 'already_consumed', 'reason', v_reason, 'paymentId', v_usage.payment_id, 'usageId', v_usage.id);
  end if;

  if v_usage.id is not null and v_usage.reversed_at is not null then
    select * into v_payment
    from public.payments
    where id = v_usage.payment_id
    for update;

    if v_payment.id is null then
      raise exception 'Payment record for reversed usage was not found.';
    end if;

    if coalesce(v_payment.sessions_remaining, 0) <= 0 then
      if p_raise_for_missing_package then
        raise exception 'No restored session is available on the original payment record.';
      end if;
      return jsonb_build_object('status', 'blocked', 'reason', 'no_restored_session_available');
    end if;

    update public.payments
    set sessions_remaining = greatest(coalesce(sessions_remaining, 0) - v_usage.sessions_used, 0),
        updated_at = now()
    where id = v_payment.id;

    update public.payment_session_usage
    set reason = v_reason,
        reversed_at = null,
        reversed_by = null,
        reversal_reason = null
    where id = v_usage.id
    returning * into v_usage;

    insert into public.payment_session_usage_adjustments(
      usage_id,
      payment_id,
      class_id,
      student_id,
      adjustment_type,
      sessions_delta,
      reason,
      created_by
    )
    values (
      v_usage.id,
      v_usage.payment_id,
      v_usage.class_id,
      v_usage.student_id,
      'reapplied',
      -v_usage.sessions_used,
      v_reason,
      auth.uid()
    );

    return jsonb_build_object('status', 'consumed', 'reason', v_reason, 'paymentId', v_usage.payment_id, 'usageId', v_usage.id);
  end if;

  select * into v_payment
  from public.payments
  where student_id = v_class.student_id
    and status = 'paid'
    and coalesce(sessions_remaining, 0) > 0
  order by coalesce(payment_date, created_at::date) asc, created_at asc
  limit 1
  for update;

  if not found then
    if p_raise_for_missing_package then
      raise exception 'No paid package with remaining sessions is available for this student.';
    end if;
    return jsonb_build_object('status', 'blocked', 'reason', 'no_remaining_paid_sessions');
  end if;

  insert into public.payment_session_usage(payment_id, student_id, class_id, sessions_used, reason, created_by)
  values (v_payment.id, v_class.student_id, p_class_id, 1, v_reason, auth.uid())
  on conflict (class_id) do nothing
  returning * into v_usage;

  if v_usage.id is null then
    select * into v_usage
    from public.payment_session_usage
    where class_id = p_class_id
    for update;

    if v_usage.reversed_at is null then
      return jsonb_build_object('status', 'already_consumed', 'reason', v_reason, 'paymentId', v_usage.payment_id, 'usageId', v_usage.id);
    end if;

    return public.try_record_payment_session_usage(p_class_id, p_raise_for_missing_package);
  end if;

  update public.payments
  set sessions_remaining = greatest(coalesce(sessions_remaining, 0) - 1, 0),
      updated_at = now()
  where id = v_payment.id;

  return jsonb_build_object('status', 'consumed', 'reason', v_reason, 'paymentId', v_payment.id, 'usageId', v_usage.id);
end;
$prod$;$ddl$;
    revoke all on function public.try_record_payment_session_usage(uuid, boolean) from public, anon, authenticated;
    grant execute on function public.try_record_payment_session_usage(uuid, boolean) to service_role;
  end if;
end $outer$;
