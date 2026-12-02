-- Academy operations, step 4: outcomes, package usage and teacher pay.
--
-- Facts are kept apart: join clicks (session_join_events), attendance
-- (attendance), the session outcome and completed minutes (classes), package
-- usage (payment_session_usage) and payable minutes (teacher_earning_entries).
--
-- Every change to an outcome, attendance row or rate re-runs one idempotent
-- sync per session, from triggers, so no entry point can deduct a package twice
-- or create a second earnings entry:
-- * package usage: at most one active deduction per class; a correction
--   reverses it (the row is kept, with who/when/why).
-- * earnings: exactly one entry per class, for the teacher who delivered it.
--   Session earnings = payable minutes x hourly rate / 60, rounded to 0.01
--   (half away from zero) per session; totals are sums of rounded rows, per
--   currency. The rate is the one effective on the session date.
-- * approved or paid statements are frozen (snapshots); later changes are
--   posted as explicit correction adjustments on the teacher's open statement.
-- Unknown business rules (trial pay, absences, late cancellation) are null in
-- academy_operations_policy and flag the row for review instead of guessing.
-- Requires 20261201110000_academy_enrollment.sql.

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------

alter table public.payment_session_usage
  add column if not exists reversed_at timestamptz,
  add column if not exists reversed_by uuid references public.profiles(id) on delete set null,
  add column if not exists reversal_reason text,
  add column if not exists updated_at timestamptz;

do $$
declare
  v_duplicates integer;
begin
  select count(*) into v_duplicates from (
    select class_id from public.payment_session_usage group by class_id having count(*) > 1
  ) d;
  if v_duplicates = 0 then
    create unique index if not exists payment_session_usage_one_active_per_class
      on public.payment_session_usage(class_id) where reversed_at is null;
  else
    raise notice 'payment_session_usage_one_active_per_class not created: % class(es) have several deductions.', v_duplicates;
  end if;
end $$;

create table if not exists public.teacher_pay_rates (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.teachers(id) on delete restrict,
  hourly_rate numeric(12, 2) not null check (hourly_rate > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  effective_from date not null,
  note text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint teacher_pay_rates_one_per_date unique (teacher_id, effective_from)
);

create table if not exists public.teacher_pay_statements (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.teachers(id) on delete restrict,
  period_month date not null check (extract(day from period_month) = 1),
  status text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'paid')),
  submitted_by uuid references public.profiles(id) on delete set null,
  submitted_at timestamptz,
  approved_by uuid references public.profiles(id) on delete set null,
  approved_at timestamptz,
  paid_by uuid references public.profiles(id) on delete set null,
  paid_at timestamptz,
  paid_on date,
  payment_reference text,
  payment_note text,
  totals jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint teacher_pay_statements_one_per_month unique (teacher_id, period_month)
);

create table if not exists public.teacher_earning_entries (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null unique references public.classes(id) on delete restrict,
  teacher_id uuid not null references public.teachers(id) on delete restrict,
  session_date date not null,
  period_month date not null,
  session_type text not null,
  outcome text not null,
  scheduled_minutes integer not null,
  completed_minutes integer,
  payable_minutes integer,
  rate_id uuid references public.teacher_pay_rates(id) on delete restrict,
  hourly_rate numeric(12, 2),
  currency text,
  amount numeric(12, 2),
  flag text check (flag is null or flag in ('missing_rate', 'policy_required')),
  -- 'statement': counted as a row of its month's statement; 'adjustment': its
  -- money moves through correction adjustments (the month was already approved).
  settlement text not null default 'statement' check (settlement in ('statement', 'adjustment')),
  approved_statement_id uuid references public.teacher_pay_statements(id) on delete restrict,
  approved_teacher_id uuid references public.teachers(id) on delete restrict,
  approved_payable_minutes integer,
  approved_amount numeric(12, 2),
  approved_currency text,
  approved_hourly_rate numeric(12, 2),
  approved_at timestamptz,
  computed_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists teacher_earning_entries_teacher_period_idx on public.teacher_earning_entries(teacher_id, period_month);
create index if not exists teacher_earning_entries_statement_idx on public.teacher_earning_entries(approved_statement_id);

create table if not exists public.teacher_pay_adjustments (
  id uuid primary key default gen_random_uuid(),
  statement_id uuid not null references public.teacher_pay_statements(id) on delete restrict,
  teacher_id uuid not null references public.teachers(id) on delete restrict,
  class_id uuid references public.classes(id) on delete restrict,
  kind text not null check (kind in ('correction', 'manual')),
  minutes integer not null default 0,
  amount numeric(12, 2) not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  reason text not null check (length(btrim(reason)) between 3 and 1000),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists teacher_pay_adjustments_statement_idx on public.teacher_pay_adjustments(statement_id);
create index if not exists teacher_pay_adjustments_class_idx on public.teacher_pay_adjustments(class_id);

drop trigger if exists teacher_pay_statements_set_updated_at on public.teacher_pay_statements;
create trigger teacher_pay_statements_set_updated_at before update on public.teacher_pay_statements
  for each row execute function public.set_updated_at();
drop trigger if exists teacher_pay_adjustments_append_only on public.teacher_pay_adjustments;
create trigger teacher_pay_adjustments_append_only before update or delete on public.teacher_pay_adjustments
  for each row execute function public.academy_append_only();

-- ---------------------------------------------------------------------------
-- Package usage
-- ---------------------------------------------------------------------------

-- 'deduct', 'no_deduct', 'review' (policy unknown), 'pending' (no outcome yet)
-- or 'not_applicable' (trials, classes without a student).
create or replace function public.academy_package_rule(p_class public.classes)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_attendance text;
  v_key text;
  v_rule text;
begin
  if p_class.session_type <> 'regular' or p_class.student_id is null then
    return 'not_applicable';
  end if;
  select status::text into v_attendance from public.attendance
  where class_id = p_class.id and student_id = p_class.student_id order by marked_at desc limit 1;

  v_key := case
    when p_class.status in ('completed', 'student_absent') and v_attendance in ('excused', 'cancelled') then 'excused'
    when p_class.status = 'student_absent' or (p_class.status = 'completed' and v_attendance = 'absent') then 'student_absent'
    when p_class.status = 'completed' then 'completed'
    when p_class.status = 'teacher_absent' then 'teacher_absent'
    when p_class.status = 'cancelled' and p_class.cancellation_kind = 'student_late' then 'student_late_cancellation'
    when p_class.status = 'cancelled' and p_class.cancellation_kind = 'student_advance' then 'student_advance_cancellation'
    when p_class.status = 'cancelled' then 'academy_cancellation'
    else null
  end;
  if v_key is null then
    return 'pending';
  end if;
  v_rule := public.academy_policy(array['student_package', v_key]) #>> '{}';
  return case v_rule when 'deduct' then 'deduct' when 'no_deduct' then 'no_deduct' else 'review' end;
end;
$$;

create or replace function public.academy_sync_package_usage(p_class_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
  v_rule text;
  v_active public.payment_session_usage%rowtype;
  v_reversed public.payment_session_usage%rowtype;
  v_payment public.payments%rowtype;
  v_status text;
begin
  select * into v_class from public.classes where id = p_class_id for update;
  if v_class.id is null then
    return null;
  end if;
  v_rule := public.academy_package_rule(v_class);
  select * into v_active from public.payment_session_usage where class_id = v_class.id and reversed_at is null for update;

  if v_rule = 'deduct' then
    if v_active.id is not null then
      v_status := 'deducted';
    else
      -- Re-use the package of an earlier, reversed deduction when it still has room.
      select u.* into v_reversed from public.payment_session_usage u
      join public.payments p on p.id = u.payment_id
      where u.class_id = v_class.id and u.reversed_at is not null and p.status = 'paid' and coalesce(p.sessions_remaining, 0) > 0
      order by u.reversed_at desc limit 1;

      if v_reversed.id is not null then
        select * into v_payment from public.payments where id = v_reversed.payment_id for update;
      else
        select * into v_payment from public.payments
        where student_id = v_class.student_id and status = 'paid' and coalesce(sessions_remaining, 0) > 0
        order by coalesce(payment_date, created_at::date), created_at
        limit 1 for update;
      end if;

      if v_payment.id is null then
        v_status := 'no_package';
      else
        if v_reversed.id is null then
          select * into v_reversed from public.payment_session_usage where class_id = v_class.id and payment_id = v_payment.id;
        end if;
        if v_reversed.id is not null then
          update public.payment_session_usage
          set reversed_at = null, reversed_by = null, reversal_reason = null, updated_at = now(),
              reason = case when v_class.status = 'student_absent' then 'student_absent' else 'completed' end
          where id = v_reversed.id;
        else
          insert into public.payment_session_usage (payment_id, student_id, class_id, sessions_used, reason, created_by)
          values (v_payment.id, v_class.student_id, v_class.id, 1,
            case when v_class.status = 'student_absent' then 'student_absent' else 'completed' end, auth.uid());
        end if;
        update public.payments set sessions_remaining = greatest(coalesce(sessions_remaining, 0) - 1, 0), updated_at = now()
        where id = v_payment.id;
        v_status := 'deducted';
      end if;
    end if;
  else
    if v_active.id is not null then
      update public.payment_session_usage
      set reversed_at = now(), reversed_by = auth.uid(), updated_at = now(),
          reversal_reason = format('Session is now %s (%s).', v_class.status, v_rule)
      where id = v_active.id;
      update public.payments
      set sessions_remaining = case when sessions_included is null then coalesce(sessions_remaining, 0) + 1
                                    else least(coalesce(sessions_remaining, 0) + 1, sessions_included) end,
          updated_at = now()
      where id = v_active.payment_id;
    end if;
    v_status := case v_rule when 'review' then 'review_required' when 'pending' then 'pending'
      when 'not_applicable' then 'not_applicable' else 'not_consumed' end;
  end if;

  if v_class.package_status is distinct from v_status then
    update public.classes set package_status = v_status where id = v_class.id;
  end if;
  return v_status;
end;
$$;

-- ---------------------------------------------------------------------------
-- Teacher pay
-- ---------------------------------------------------------------------------

-- Payable minutes under the policy: (payable, flag, outcome). payable is null
-- while the policy is unknown (flag 'policy_required') or no outcome exists.
create or replace function public.academy_teacher_pay_minutes(p_class public.classes)
returns table (payable integer, flag text, outcome text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_scheduled integer := greatest(coalesce(p_class.duration_minutes, 30), 1);
  v_completed integer := coalesce(p_class.completed_minutes, v_scheduled);
  v_key text;
  v_rule text;
begin
  outcome := case
    when p_class.status = 'completed' then 'completed'
    when p_class.status = 'student_absent' then case when p_class.session_type = 'trial' then 'no_show' else 'student_absent' end
    when p_class.status = 'teacher_absent' then 'teacher_absent'
    when p_class.status = 'cancelled' and p_class.cancellation_kind = 'student_late' then 'late_cancellation'
    when p_class.status = 'cancelled' then 'cancelled'
    else 'pending'
  end;

  if p_class.payable_minutes_override is not null and outcome <> 'pending' then
    payable := p_class.payable_minutes_override;
    flag := null;
    return next;
    return;
  end if;

  v_key := case outcome
    when 'completed' then case when p_class.session_type = 'trial' then 'trial_held' else 'regular_completed' end
    when 'no_show' then 'trial_no_show'
    when 'student_absent' then 'student_absent'
    when 'late_cancellation' then 'student_late_cancellation'
    else null
  end;

  if outcome = 'pending' then
    payable := null;
  elsif v_key is null then
    payable := 0;
  else
    v_rule := public.academy_policy(array['teacher_pay', v_key]) #>> '{}';
    payable := case v_rule
      when 'completed_minutes' then case when outcome = 'completed' then v_completed else v_scheduled end
      when 'regular_rate' then case when outcome = 'completed' then v_completed else v_scheduled end
      when 'scheduled_minutes' then v_scheduled
      when 'unpaid' then 0
      else null
    end;
    if payable is null then
      flag := 'policy_required';
    end if;
  end if;
  return next;
end;
$$;

create or replace function public.academy_statement_locked(p_teacher_id uuid, p_period date)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.teacher_pay_statements
    where teacher_id = p_teacher_id and period_month = p_period and status in ('approved', 'paid')
  );
$$;

-- The statement that receives corrections now: the current academy month's,
-- or the next month whose statement is still open.
create or replace function public.academy_open_statement(p_teacher_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_month date := date_trunc('month', (now() at time zone 'Africa/Cairo'))::date;
  v_statement public.teacher_pay_statements%rowtype;
  v_guard integer := 0;
begin
  loop
    select * into v_statement from public.teacher_pay_statements where teacher_id = p_teacher_id and period_month = v_month;
    if v_statement.id is null then
      insert into public.teacher_pay_statements (teacher_id, period_month) values (p_teacher_id, v_month)
      on conflict (teacher_id, period_month) do nothing;
      select * into v_statement from public.teacher_pay_statements where teacher_id = p_teacher_id and period_month = v_month;
    end if;
    if v_statement.status in ('draft', 'in_review') then
      return v_statement.id;
    end if;
    v_month := (v_month + interval '1 month')::date;
    v_guard := v_guard + 1;
    if v_guard > 36 then
      raise exception 'No open statement found for this teacher.';
    end if;
  end loop;
end;
$$;

create or replace function public.academy_post_earning_corrections(p_class_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_entry public.teacher_earning_entries%rowtype;
  v_row record;
  v_posted integer := 0;
begin
  select * into v_entry from public.teacher_earning_entries where class_id = p_class_id for update;
  if v_entry.id is null or (v_entry.approved_statement_id is null and v_entry.settlement = 'statement') then
    return 0;
  end if;
  if v_entry.flag is not null or v_entry.amount is null then
    -- Cannot be priced yet; it stays flagged for finance.
    return 0;
  end if;

  for v_row in
    with desired as (
      select v_entry.teacher_id as teacher_id, v_entry.currency as currency,
        coalesce(v_entry.payable_minutes, 0) as minutes, v_entry.amount as amount
    ),
    effective as (
      select v_entry.approved_teacher_id as teacher_id, v_entry.approved_currency as currency,
        coalesce(v_entry.approved_payable_minutes, 0) as minutes, coalesce(v_entry.approved_amount, 0) as amount
      where v_entry.approved_statement_id is not null
      union all
      select a.teacher_id, a.currency, a.minutes, a.amount
      from public.teacher_pay_adjustments a where a.class_id = v_entry.class_id and a.kind = 'correction'
    ),
    keys as (select teacher_id, currency from desired union select teacher_id, currency from effective)
    select k.teacher_id, k.currency,
      coalesce((select sum(d.minutes) from desired d where d.teacher_id = k.teacher_id and d.currency = k.currency), 0)
        - coalesce((select sum(e.minutes) from effective e where e.teacher_id = k.teacher_id and e.currency = k.currency), 0) as delta_minutes,
      coalesce((select sum(d.amount) from desired d where d.teacher_id = k.teacher_id and d.currency = k.currency), 0)
        - coalesce((select sum(e.amount) from effective e where e.teacher_id = k.teacher_id and e.currency = k.currency), 0) as delta_amount
    from keys k
  loop
    continue when v_row.delta_amount = 0 and v_row.delta_minutes = 0;
    insert into public.teacher_pay_adjustments (statement_id, teacher_id, class_id, kind, minutes, amount, currency, reason, created_by)
    values (
      public.academy_open_statement(v_row.teacher_id), v_row.teacher_id, v_entry.class_id, 'correction',
      v_row.delta_minutes, v_row.delta_amount, v_row.currency,
      format('Correction for the %s session on %s (approved month): now %s, %s payable minutes.',
        v_entry.session_type, v_entry.session_date, v_entry.outcome, coalesce(v_entry.payable_minutes, 0)),
      auth.uid()
    );
    v_posted := v_posted + 1;
  end loop;
  return v_posted;
end;
$$;

create or replace function public.academy_sync_teacher_earning(p_class_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
  v_entry public.teacher_earning_entries%rowtype;
  v_pay record;
  v_rate public.teacher_pay_rates%rowtype;
  v_amount numeric(12, 2);
  v_flag text;
  v_period date;
  v_settlement text;
begin
  select * into v_class from public.classes where id = p_class_id;
  if v_class.id is null or v_class.teacher_id is null then
    return;
  end if;
  select * into v_pay from public.academy_teacher_pay_minutes(v_class);
  select * into v_entry from public.teacher_earning_entries where class_id = v_class.id for update;
  if v_pay.outcome = 'pending' and v_entry.id is null then
    return;
  end if;

  v_period := date_trunc('month', v_class.class_date)::date;
  select * into v_rate from public.teacher_pay_rates
  where teacher_id = v_class.teacher_id and effective_from <= v_class.class_date
  order by effective_from desc limit 1;

  v_flag := v_pay.flag;
  if v_pay.payable is null then
    v_amount := null;
  elsif v_pay.payable = 0 then
    v_amount := 0;
  elsif v_rate.id is null then
    v_amount := null;
    v_flag := coalesce(v_flag, 'missing_rate');
  else
    v_amount := round(v_pay.payable::numeric * v_rate.hourly_rate / 60, 2);
  end if;

  v_settlement := case
    when v_entry.settlement = 'adjustment' or v_entry.approved_statement_id is not null then 'adjustment'
    when public.academy_statement_locked(v_class.teacher_id, v_period) then 'adjustment'
    else 'statement'
  end;
  -- An entry already frozen in an approved statement keeps 'statement' for that
  -- statement's rows; its later changes are corrections.
  if v_entry.approved_statement_id is not null then
    v_settlement := v_entry.settlement;
  end if;

  insert into public.teacher_earning_entries (
    class_id, teacher_id, session_date, period_month, session_type, outcome, scheduled_minutes, completed_minutes,
    payable_minutes, rate_id, hourly_rate, currency, amount, flag, settlement, computed_at
  )
  values (
    v_class.id, v_class.teacher_id, v_class.class_date, v_period, v_class.session_type, v_pay.outcome,
    greatest(coalesce(v_class.duration_minutes, 30), 1),
    case when v_pay.outcome = 'completed' then coalesce(v_class.completed_minutes, v_class.duration_minutes, 30) end,
    v_pay.payable, v_rate.id, v_rate.hourly_rate, coalesce(v_rate.currency, v_entry.currency), v_amount, v_flag, v_settlement, now()
  )
  on conflict (class_id) do update
    set teacher_id = excluded.teacher_id, session_date = excluded.session_date, period_month = excluded.period_month,
        session_type = excluded.session_type, outcome = excluded.outcome, scheduled_minutes = excluded.scheduled_minutes,
        completed_minutes = excluded.completed_minutes, payable_minutes = excluded.payable_minutes,
        rate_id = excluded.rate_id, hourly_rate = excluded.hourly_rate, currency = excluded.currency,
        amount = excluded.amount, flag = excluded.flag, settlement = excluded.settlement, computed_at = now();

  perform public.academy_post_earning_corrections(v_class.id);
end;
$$;

create or replace function public.academy_sync_session_finance(p_class_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text := public.academy_ops_enter();
begin
  perform public.academy_sync_package_usage(p_class_id);
  perform public.academy_sync_teacher_earning(p_class_id);
  perform public.academy_ops_exit(v_ops);
end;
$$;

create or replace function public.academy_classes_after_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT'
     or (new.status, new.completed_minutes, new.payable_minutes_override, new.teacher_id, new.duration_minutes,
         new.class_date, new.cancellation_kind, new.student_id, new.session_type)
        is distinct from
        (old.status, old.completed_minutes, old.payable_minutes_override, old.teacher_id, old.duration_minutes,
         old.class_date, old.cancellation_kind, old.student_id, old.session_type) then
    perform public.academy_sync_session_finance(new.id);
  end if;
  return null;
end;
$$;

drop trigger if exists academy_classes_after_write on public.classes;
create trigger academy_classes_after_write after insert or update on public.classes
  for each row execute function public.academy_classes_after_write();

create or replace function public.academy_attendance_after_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_class_id uuid := case when tg_op = 'DELETE' then old.class_id else new.class_id end;
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return null;
  end if;
  insert into public.class_occurrence_events (class_id, event_type, old_values, new_values, reason, actor_id)
  select v_class_id, 'attendance_changed',
    case when tg_op <> 'INSERT' then jsonb_build_object('status', old.status, 'student_id', old.student_id) end,
    case when tg_op <> 'DELETE' then jsonb_build_object('status', new.status, 'student_id', new.student_id, 'marked_by', new.marked_by) end,
    case when tg_op <> 'DELETE' then new.correction_note end,
    auth.uid()
  where v_class_id is not null;
  if v_class_id is not null then
    perform public.academy_sync_session_finance(v_class_id);
  end if;
  return null;
end;
$$;

drop trigger if exists academy_attendance_after_write on public.attendance;
create trigger academy_attendance_after_write after insert or update or delete on public.attendance
  for each row execute function public.academy_attendance_after_write();

-- ---------------------------------------------------------------------------
-- Outcome, trial report and class report
-- ---------------------------------------------------------------------------

create or replace function public.record_session_outcome(
  p_class_id uuid,
  p_outcome text,
  p_completed_minutes integer default null,
  p_student_attendance text default null,
  p_note text default null,
  p_reason text default null,
  p_payable_minutes_override integer default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_class public.classes%rowtype;
  v_before public.classes%rowtype;
  v_teacher_id uuid := public.current_teacher_id();
  v_is_teacher boolean;
  v_is_admin boolean;
  v_already boolean;
  v_minutes integer;
  v_attendance text;
begin
  select * into v_class from public.classes where id = p_class_id for update;
  if v_class.id is null then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;
  v_before := v_class;
  v_is_teacher := v_teacher_id is not null and v_class.teacher_id = v_teacher_id;
  v_is_admin := public.academy_can_manage_classes() or (v_class.session_type = 'trial' and public.academy_can_manage_trials());
  if not (v_is_teacher or v_is_admin) then
    raise exception 'You cannot record the outcome of this session.' using errcode = '42501';
  end if;
  if p_outcome not in ('completed', 'student_absent', 'teacher_absent') then
    raise exception 'Outcome must be completed, student_absent or teacher_absent.' using errcode = '22023';
  end if;
  if v_class.starts_at > now() then
    raise exception 'The outcome can be recorded once the session has started.' using errcode = 'P0001';
  end if;
  if p_student_attendance is not null and p_student_attendance not in ('present', 'late', 'absent', 'excused') then
    raise exception 'Unsupported attendance status.' using errcode = '22023';
  end if;

  v_already := v_class.status in ('completed', 'student_absent', 'teacher_absent', 'cancelled');
  v_minutes := case when p_outcome = 'completed' then coalesce(p_completed_minutes, v_class.completed_minutes, v_class.duration_minutes, 30) end;

  if not v_is_admin then
    if p_outcome = 'teacher_absent' then
      raise exception 'Teacher absence is recorded by the academy.' using errcode = '42501';
    end if;
    if p_payable_minutes_override is not null then
      raise exception 'Payable minutes are set by the academy.' using errcode = '42501';
    end if;
    if v_minutes is not null and (v_minutes < 1 or v_minutes > coalesce(v_class.duration_minutes, 30)) then
      raise exception 'Completed minutes must be between 1 and the scheduled % minutes.', coalesce(v_class.duration_minutes, 30) using errcode = '22023';
    end if;
    if v_already then
      -- Repeating the same submission (or adding minutes to a lifecycle completion) is fine.
      if v_class.status::text = p_outcome and (v_class.completed_minutes is null or v_class.completed_minutes = v_minutes or v_minutes is null) then
        if p_outcome = 'completed' and v_class.completed_minutes is null and v_minutes is not null then
          v_ops := public.academy_ops_enter();
          update public.classes set completed_minutes = v_minutes, updated_at = now() where id = v_class.id;
          perform public.academy_ops_exit(v_ops);
        end if;
        return jsonb_build_object('class_id', v_class.id, 'status', p_outcome, 'changed', false);
      end if;
      raise exception 'This outcome was already recorded. Ask an academic administrator to correct it.' using errcode = 'P0001';
    end if;
  else
    if v_minutes is not null and (v_minutes < 1 or v_minutes > 600) then
      raise exception 'Completed minutes must be between 1 and 600.' using errcode = '22023';
    end if;
    if v_already and nullif(btrim(coalesce(p_reason, '')), '') is null then
      raise exception 'A reason is required to correct a recorded outcome.' using errcode = '22023';
    end if;
  end if;

  v_ops := public.academy_ops_enter();

  update public.classes
  set status = p_outcome::public.class_status,
      completed_minutes = v_minutes,
      completed_at = case when p_outcome = 'completed' then coalesce(completed_at, now()) end,
      completed_by = case when p_outcome = 'completed' then coalesce(completed_by, auth.uid()) end,
      outcome_recorded_at = now(),
      outcome_recorded_by = auth.uid(),
      outcome_note = nullif(btrim(coalesce(p_note, '')), ''),
      payable_minutes_override = case when v_is_admin then p_payable_minutes_override else payable_minutes_override end,
      cancellation_kind = case when p_outcome <> 'cancelled' then null else cancellation_kind end,
      updated_at = now()
  where id = v_class.id
  returning * into v_class;

  if v_class.session_type = 'regular' and v_class.student_id is not null and p_outcome <> 'teacher_absent' then
    v_attendance := coalesce(p_student_attendance, case p_outcome when 'completed' then 'present' else 'absent' end);
    insert into public.attendance (class_id, student_id, teacher_id, status, notes, marked_by, marked_at, admin_review_status, correction_note)
    values (v_class.id, v_class.student_id, v_class.teacher_id, v_attendance::public.attendance_status, nullif(btrim(coalesce(p_note, '')), ''),
      auth.uid(), now(), case when v_is_admin then 'confirmed' else 'pending' end, nullif(btrim(coalesce(p_reason, '')), ''))
    on conflict (class_id, student_id) do update
      set status = excluded.status, teacher_id = excluded.teacher_id, notes = coalesce(excluded.notes, public.attendance.notes),
          marked_by = excluded.marked_by, marked_at = excluded.marked_at,
          admin_review_status = excluded.admin_review_status, correction_note = coalesce(excluded.correction_note, public.attendance.correction_note);
  end if;

  if v_class.session_type = 'trial' then
    update public.free_trials
    set status = case
          when status in ('converted', 'not_converted') and p_outcome = 'completed' then status
          when p_outcome = 'completed' then 'completed'::public.trial_status
          when p_outcome = 'student_absent' then 'no_show'::public.trial_status
          else 'cancelled'::public.trial_status
        end,
        family_decision = case when p_outcome = 'completed' then coalesce(family_decision, 'awaiting_decision') else family_decision end,
        updated_at = now()
    where class_id = v_class.id;

    update public.leads
    set status = case when p_outcome = 'completed' then 'trial_completed'::public.lead_status else 'follow_up_later'::public.lead_status end,
        updated_at = now()
    where id = v_class.lead_id and converted_student_id is null and status not in ('lost', 'enrolled');

    perform public.academy_lead_log(v_class.lead_id,
      case p_outcome when 'completed' then 'trial_completed' when 'student_absent' then 'trial_no_show' else 'trial_teacher_absent' end,
      case p_outcome when 'completed' then 'Trial took place.' when 'student_absent' then 'Learner did not attend the trial (no-show). Available for rebooking.'
        else 'Teacher did not attend the trial. Rebook it.' end,
      v_before.status::text, p_outcome);
  end if;

  perform public.academy_log_class_event(v_class.id, case when v_already then 'outcome_corrected' else 'outcome_recorded' end,
    jsonb_build_object('status', v_before.status, 'completed_minutes', v_before.completed_minutes, 'payable_minutes_override', v_before.payable_minutes_override),
    jsonb_build_object('status', v_class.status, 'completed_minutes', v_class.completed_minutes, 'payable_minutes_override', v_class.payable_minutes_override,
      'student_attendance', v_attendance),
    coalesce(p_reason, p_note));

  perform public.academy_ops_exit(v_ops);
  return jsonb_build_object('class_id', v_class.id, 'status', v_class.status, 'changed', true, 'package_status',
    (select package_status from public.classes where id = v_class.id));
end;
$$;

create or replace function public.submit_trial_feedback(p_trial_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_trial public.free_trials%rowtype;
  v_class public.classes%rowtype;
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_held text := coalesce(nullif(v_payload ->> 'held', ''), 'held');
  v_recommendation text := nullif(v_payload ->> 'recommendation', '');
  v_first boolean;
begin
  select * into v_trial from public.free_trials where id = p_trial_id for update;
  if v_trial.id is null then
    raise exception 'Trial not found.' using errcode = 'P0002';
  end if;
  if not (
    (public.current_teacher_id() is not null and v_trial.teacher_id = public.current_teacher_id())
    or public.academy_can_manage_trials() or public.academy_can_manage_classes()
  ) then
    raise exception 'Only the trial teacher can submit this report.' using errcode = '42501';
  end if;
  if v_held not in ('held', 'no_show') then
    raise exception 'Say whether the trial took place.' using errcode = '22023';
  end if;
  if v_held = 'held' and v_recommendation is null then
    raise exception 'Choose a recommendation.' using errcode = '22023';
  end if;

  select * into v_class from public.classes where id = v_trial.class_id;
  if v_class.id is not null and v_class.status in ('scheduled', 'rescheduled', 'live') then
    perform public.record_session_outcome(v_class.id, case when v_held = 'held' then 'completed' else 'student_absent' end,
      nullif(v_payload ->> 'completed_minutes', '')::integer, null, null, null, null);
  elsif v_class.id is null and v_trial.status in ('scheduled', 'rescheduled') then
    -- Legacy trial without an occurrence: record the outcome on the trial only.
    v_ops := public.academy_ops_enter();
    update public.free_trials set status = case when v_held = 'held' then 'completed'::public.trial_status else 'no_show'::public.trial_status end
    where id = v_trial.id;
    perform public.academy_ops_exit(v_ops);
  end if;

  v_first := v_trial.feedback_submitted_at is null;
  v_ops := public.academy_ops_enter();
  update public.free_trials
  set recitation_level = nullif(btrim(coalesce(v_payload ->> 'recitation_level', '')), ''),
      tajweed_level = nullif(btrim(coalesce(v_payload ->> 'tajweed_level', '')), ''),
      arabic_level = nullif(btrim(coalesce(v_payload ->> 'arabic_level', '')), ''),
      engagement = nullif(btrim(coalesce(v_payload ->> 'engagement', '')), ''),
      recommended_level = nullif(btrim(coalesce(v_payload ->> 'recommended_level', '')), ''),
      recommended_program_id = nullif(v_payload ->> 'recommended_program_id', '')::uuid,
      recommendation = case when v_held = 'held' then v_recommendation end,
      session_notes = nullif(btrim(coalesce(v_payload ->> 'session_notes', '')), ''),
      teacher_feedback = concat_ws(E'\n',
        case when v_held = 'no_show' then 'Learner did not attend.' end,
        'Recitation / reading level: ' || nullif(btrim(coalesce(v_payload ->> 'recitation_level', '')), ''),
        'Tajweed level: ' || nullif(btrim(coalesce(v_payload ->> 'tajweed_level', '')), ''),
        'Arabic level: ' || nullif(btrim(coalesce(v_payload ->> 'arabic_level', '')), ''),
        'Engagement: ' || nullif(btrim(coalesce(v_payload ->> 'engagement', '')), ''),
        'Recommended level: ' || nullif(btrim(coalesce(v_payload ->> 'recommended_level', '')), ''),
        'Recommendation: ' || v_recommendation,
        'Notes: ' || nullif(btrim(coalesce(v_payload ->> 'session_notes', '')), '')),
      result = coalesce(v_recommendation, 'no_show'),
      feedback_submitted_at = now(),
      feedback_submitted_by = auth.uid(),
      updated_at = now()
  where id = v_trial.id
  returning * into v_trial;

  perform public.academy_lead_log(v_trial.lead_id, case when v_first then 'trial_feedback_submitted' else 'trial_feedback_updated' end,
    format('Teacher report: %s%s.', case when v_held = 'held' then 'held, recommendation ' else 'no-show' end, coalesce(v_recommendation, '')),
    null, v_recommendation);
  perform public.academy_ops_exit(v_ops);
  return to_jsonb(v_trial);
end;
$$;

create or replace function public.submit_class_report(
  p_class_id uuid,
  p_lesson_covered text,
  p_progress text,
  p_homework text,
  p_next_session text,
  p_student_summary text,
  p_internal_note text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_class public.classes%rowtype;
  v_first boolean;
begin
  select * into v_class from public.classes where id = p_class_id for update;
  if v_class.id is null then
    raise exception 'Session not found.' using errcode = 'P0002';
  end if;
  if not ((public.current_teacher_id() is not null and v_class.teacher_id = public.current_teacher_id()) or public.academy_can_manage_classes()) then
    raise exception 'Only the session teacher can submit this report.' using errcode = '42501';
  end if;
  if v_class.session_type <> 'regular' then
    raise exception 'Trials use the trial report.' using errcode = 'P0001';
  end if;
  if v_class.status not in ('live', 'completed', 'student_absent') then
    raise exception 'Record the session outcome before submitting the report.' using errcode = 'P0001';
  end if;
  if nullif(btrim(coalesce(p_lesson_covered, '')), '') is null and v_class.status = 'completed' then
    raise exception 'Describe the lesson covered.' using errcode = '22023';
  end if;

  v_first := v_class.report_submitted_at is null;
  v_ops := public.academy_ops_enter();
  update public.classes
  set lesson_covered = nullif(btrim(coalesce(p_lesson_covered, '')), ''),
      progress_note = nullif(btrim(coalesce(p_progress, '')), ''),
      homework = nullif(btrim(coalesce(p_homework, '')), ''),
      next_lesson_plan = nullif(btrim(coalesce(p_next_session, '')), ''),
      student_summary = nullif(btrim(coalesce(p_student_summary, '')), ''),
      report_submitted_at = coalesce(report_submitted_at, now()),
      updated_at = now()
  where id = v_class.id
  returning * into v_class;

  if nullif(btrim(coalesce(p_internal_note, '')), '') is not null then
    insert into public.class_internal_notes (class_id, note, updated_by, updated_at)
    values (v_class.id, btrim(p_internal_note), auth.uid(), now())
    on conflict (class_id) do update set note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  end if;

  if nullif(btrim(coalesce(p_homework, '')), '') is not null and v_class.student_id is not null then
    insert into public.homework_assignments (class_id, student_id, teacher_id, title, instructions, status)
    values (v_class.id, v_class.student_id, v_class.teacher_id, left(coalesce(nullif(btrim(p_lesson_covered), ''), 'Class') || ' homework', 200), btrim(p_homework), 'assigned')
    on conflict (class_id, student_id, teacher_id) do update set instructions = excluded.instructions, updated_at = now();
  end if;

  perform public.academy_log_class_event(v_class.id, case when v_first then 'report_submitted' else 'report_updated' end, null, null, null);
  perform public.academy_ops_exit(v_ops);
  return jsonb_build_object('class_id', v_class.id, 'report_submitted_at', v_class.report_submitted_at);
end;
$$;

-- The earlier package RPC now runs the same idempotent sync (and only for
-- finance/admin roles or the class's own teacher).
create or replace function public.record_payment_session_usage(p_class_id uuid)
returns public.payment_session_usage
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_usage public.payment_session_usage%rowtype;
begin
  if not (
    public.academy_can_manage_finance() or public.academy_can_manage_classes()
    or exists (select 1 from public.classes c where c.id = p_class_id and c.teacher_id = public.current_teacher_id())
  ) then
    raise exception 'Not authorized to record session usage.';
  end if;
  perform public.academy_sync_session_finance(p_class_id);
  select * into v_usage from public.payment_session_usage where class_id = p_class_id and reversed_at is null;
  return v_usage;
end;
$$;

-- ---------------------------------------------------------------------------
-- Rates, statements and adjustments
-- ---------------------------------------------------------------------------

create or replace function public.academy_resync_teacher_from(p_teacher_id uuid, p_from date)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_class_id uuid;
  v_count integer := 0;
begin
  for v_class_id in
    select c.id from public.classes c
    where c.teacher_id = p_teacher_id and c.class_date >= p_from
      and (c.status in ('completed', 'student_absent', 'teacher_absent', 'cancelled')
           or exists (select 1 from public.teacher_earning_entries e where e.class_id = c.id))
    union
    select e.class_id from public.teacher_earning_entries e where e.teacher_id = p_teacher_id and e.session_date >= p_from
  loop
    perform public.academy_sync_teacher_earning(v_class_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create or replace function public.set_teacher_pay_rate(p_teacher_id uuid, p_hourly_rate numeric, p_currency text, p_effective_from date, p_note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_rate public.teacher_pay_rates%rowtype;
  v_resynced integer;
begin
  if not public.academy_can_manage_finance() then
    raise exception 'Only finance and administrators set teacher pay rates.' using errcode = '42501';
  end if;
  if p_hourly_rate is null or p_hourly_rate <= 0 or p_hourly_rate <> round(p_hourly_rate, 2) then
    raise exception 'Hourly rate must be positive with at most two decimals.' using errcode = '22023';
  end if;
  if upper(coalesce(p_currency, '')) !~ '^[A-Z]{3}$' then
    raise exception 'Currency must be a three-letter code such as EGP or USD.' using errcode = '22023';
  end if;
  if p_effective_from is null then
    raise exception 'Effective date is required.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.teachers where id = p_teacher_id) then
    raise exception 'Teacher not found.' using errcode = 'P0002';
  end if;

  select * into v_rate from public.teacher_pay_rates where teacher_id = p_teacher_id and effective_from = p_effective_from for update;
  if v_rate.id is not null then
    if exists (select 1 from public.teacher_earning_entries where rate_id = v_rate.id and approved_statement_id is not null) then
      raise exception 'This rate is part of an approved statement. Add a rate with a new effective date instead.' using errcode = 'P0001';
    end if;
    update public.teacher_pay_rates set hourly_rate = p_hourly_rate, currency = upper(p_currency), note = nullif(btrim(coalesce(p_note, '')), '')
    where id = v_rate.id returning * into v_rate;
  else
    insert into public.teacher_pay_rates (teacher_id, hourly_rate, currency, effective_from, note, created_by)
    values (p_teacher_id, p_hourly_rate, upper(p_currency), p_effective_from, nullif(btrim(coalesce(p_note, '')), ''), auth.uid())
    returning * into v_rate;
  end if;

  v_ops := public.academy_ops_enter();
  v_resynced := public.academy_resync_teacher_from(p_teacher_id, p_effective_from);
  perform public.academy_ops_exit(v_ops);
  return jsonb_build_object('rate_id', v_rate.id, 'resynced_sessions', v_resynced);
end;
$$;

-- Totals per currency. Approved and paid statements return their frozen snapshot.
create or replace function public.academy_statement_totals(p_statement_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_statement public.teacher_pay_statements%rowtype;
begin
  select * into v_statement from public.teacher_pay_statements where id = p_statement_id;
  if v_statement.id is null then
    return '[]'::jsonb;
  end if;
  if v_statement.status in ('approved', 'paid') and v_statement.totals is not null then
    return v_statement.totals;
  end if;

  return coalesce((
    with rows as (
      select e.session_type, e.currency, coalesce(e.payable_minutes, 0) as minutes, coalesce(e.amount, 0) as amount
      from public.teacher_earning_entries e
      where e.teacher_id = v_statement.teacher_id and e.period_month = v_statement.period_month
        and e.approved_statement_id is null and e.settlement = 'statement' and e.currency is not null
    ),
    adjustments as (
      select a.currency, a.minutes, a.amount from public.teacher_pay_adjustments a where a.statement_id = v_statement.id
    ),
    currencies as (select currency from rows union select currency from adjustments)
    select jsonb_agg(jsonb_build_object(
      'currency', c.currency,
      'regular_minutes', coalesce((select sum(minutes) from rows r where r.currency = c.currency and r.session_type = 'regular'), 0),
      'trial_minutes', coalesce((select sum(minutes) from rows r where r.currency = c.currency and r.session_type = 'trial'), 0),
      'session_minutes', coalesce((select sum(minutes) from rows r where r.currency = c.currency), 0),
      'session_amount', coalesce((select sum(amount) from rows r where r.currency = c.currency), 0),
      'adjustment_minutes', coalesce((select sum(minutes) from adjustments a where a.currency = c.currency), 0),
      'adjustment_amount', coalesce((select sum(amount) from adjustments a where a.currency = c.currency), 0),
      'payable_minutes', coalesce((select sum(minutes) from rows r where r.currency = c.currency), 0)
        + coalesce((select sum(minutes) from adjustments a where a.currency = c.currency), 0),
      'total_due', coalesce((select sum(amount) from rows r where r.currency = c.currency), 0)
        + coalesce((select sum(amount) from adjustments a where a.currency = c.currency), 0)
    ) order by c.currency)
    from currencies c
  ), '[]'::jsonb);
end;
$$;

create or replace function public.academy_can_read_teacher_pay(p_teacher_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.academy_can_manage_finance()
    or (public.current_teacher_id() is not null and public.current_teacher_id() = p_teacher_id);
$$;

create or replace function public.get_teacher_statement(p_teacher_id uuid, p_month date)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_statement public.teacher_pay_statements%rowtype;
  v_locked boolean;
  v_teacher record;
begin
  if not public.academy_can_read_teacher_pay(p_teacher_id) then
    raise exception 'You cannot view this statement.' using errcode = '42501';
  end if;
  select t.id, coalesce(p.full_name, t.full_name) as full_name into v_teacher
  from public.teachers t left join public.profiles p on p.id = t.profile_id where t.id = p_teacher_id;
  if v_teacher.id is null then
    raise exception 'Teacher not found.' using errcode = 'P0002';
  end if;

  select * into v_statement from public.teacher_pay_statements where teacher_id = p_teacher_id and period_month = v_month;
  if v_statement.id is null and public.academy_can_manage_finance() then
    insert into public.teacher_pay_statements (teacher_id, period_month) values (p_teacher_id, v_month)
    on conflict (teacher_id, period_month) do nothing;
    select * into v_statement from public.teacher_pay_statements where teacher_id = p_teacher_id and period_month = v_month;
  end if;
  v_locked := v_statement.status in ('approved', 'paid');

  return jsonb_build_object(
    'teacher', jsonb_build_object('id', v_teacher.id, 'full_name', v_teacher.full_name),
    'period_month', v_month,
    'statement', case when v_statement.id is null then jsonb_build_object('status', 'draft') else jsonb_build_object(
      'id', v_statement.id, 'status', v_statement.status, 'submitted_at', v_statement.submitted_at,
      'approved_at', v_statement.approved_at, 'approved_by', (select full_name from public.profiles where id = v_statement.approved_by),
      'paid_at', v_statement.paid_at, 'paid_on', v_statement.paid_on, 'payment_reference', v_statement.payment_reference,
      'payment_note', v_statement.payment_note) end,
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'class_id', e.class_id,
        'session_date', e.session_date,
        'starts_at', c.starts_at,
        'timezone', c.timezone,
        'session_type', e.session_type,
        'program', pr.name,
        'learner', coalesce(s.student_name, l.full_name),
        'outcome', e.outcome,
        'completed_minutes', e.completed_minutes,
        'payable_minutes', case when v_locked then e.approved_payable_minutes else e.payable_minutes end,
        'hourly_rate', case when v_locked then e.approved_hourly_rate else e.hourly_rate end,
        'currency', case when v_locked then e.approved_currency else e.currency end,
        'amount', case when v_locked then e.approved_amount else e.amount end,
        'flag', case when v_locked then null else e.flag end
      ) order by e.session_date, c.starts_at)
      from public.teacher_earning_entries e
      join public.classes c on c.id = e.class_id
      left join public.programs pr on pr.id = c.program_id
      left join public.students s on s.id = c.student_id
      left join public.leads l on l.id = c.lead_id
      where (v_locked and e.approved_statement_id = v_statement.id)
         or (not v_locked and e.teacher_id = p_teacher_id and e.period_month = v_month and e.approved_statement_id is null and e.settlement = 'statement')
    ), '[]'::jsonb),
    'adjustments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'kind', a.kind, 'class_id', a.class_id, 'minutes', a.minutes, 'amount', a.amount, 'currency', a.currency,
        'reason', a.reason, 'created_at', a.created_at, 'created_by', (select full_name from public.profiles where id = a.created_by)
      ) order by a.created_at)
      from public.teacher_pay_adjustments a where a.statement_id = v_statement.id
    ), '[]'::jsonb),
    'totals', case when v_statement.id is null then '[]'::jsonb else public.academy_statement_totals(v_statement.id) end,
    'flagged_rows', (select count(*) from public.teacher_earning_entries e
      where e.teacher_id = p_teacher_id and e.period_month = v_month and e.approved_statement_id is null and e.settlement = 'statement' and e.flag is not null),
    'unresolved_sessions', (select count(*) from public.classes c
      where c.teacher_id = p_teacher_id and date_trunc('month', c.class_date)::date = v_month
        and c.status in ('scheduled', 'rescheduled', 'live') and c.starts_at < now())
  );
end;
$$;

create or replace function public.list_teacher_statements(p_month date)
returns table (
  teacher_id uuid, teacher_name text, statement_id uuid, status text, totals jsonb,
  flagged_rows bigint, missing_rate_rows bigint, unresolved_sessions bigint
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_month date := date_trunc('month', p_month)::date;
begin
  if not public.academy_can_manage_finance() then
    raise exception 'Only finance and administrators can list statements.' using errcode = '42501';
  end if;
  return query
    with teachers_in_month as (
      select e.teacher_id from public.teacher_earning_entries e where e.period_month = v_month
      union select s.teacher_id from public.teacher_pay_statements s where s.period_month = v_month
      union select c.teacher_id from public.classes c where date_trunc('month', c.class_date)::date = v_month and c.teacher_id is not null
        and c.status <> 'cancelled'
    )
    select t.id, coalesce(p.full_name, t.full_name), s.id, coalesce(s.status, 'draft'),
      case when s.id is null then '[]'::jsonb else public.academy_statement_totals(s.id) end,
      (select count(*) from public.teacher_earning_entries e where e.teacher_id = t.id and e.period_month = v_month
        and e.approved_statement_id is null and e.settlement = 'statement' and e.flag is not null),
      (select count(*) from public.teacher_earning_entries e where e.teacher_id = t.id and e.period_month = v_month
        and e.approved_statement_id is null and e.flag = 'missing_rate'),
      (select count(*) from public.classes c where c.teacher_id = t.id and date_trunc('month', c.class_date)::date = v_month
        and c.status in ('scheduled', 'rescheduled', 'live') and c.starts_at < now())
    from teachers_in_month m
    join public.teachers t on t.id = m.teacher_id
    left join public.profiles p on p.id = t.profile_id
    left join public.teacher_pay_statements s on s.teacher_id = t.id and s.period_month = v_month
    order by 2;
end;
$$;

create or replace function public.submit_teacher_statement_for_review(p_statement_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_statement public.teacher_pay_statements%rowtype;
begin
  if not public.academy_can_manage_finance() then
    raise exception 'Only finance and administrators manage statements.' using errcode = '42501';
  end if;
  update public.teacher_pay_statements set status = 'in_review', submitted_by = auth.uid(), submitted_at = now()
  where id = p_statement_id and status = 'draft' returning * into v_statement;
  if v_statement.id is null then
    raise exception 'Only draft statements can be sent for review.' using errcode = 'P0001';
  end if;
  return to_jsonb(v_statement);
end;
$$;

create or replace function public.approve_teacher_statement(p_statement_id uuid, p_acknowledge_unresolved boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_statement public.teacher_pay_statements%rowtype;
  v_flagged integer;
  v_unresolved integer;
  v_totals jsonb;
begin
  if not public.academy_can_manage_finance() then
    raise exception 'Only finance and administrators approve statements.' using errcode = '42501';
  end if;
  select * into v_statement from public.teacher_pay_statements where id = p_statement_id for update;
  if v_statement.id is null then
    raise exception 'Statement not found.' using errcode = 'P0002';
  end if;
  if v_statement.status not in ('draft', 'in_review') then
    raise exception 'This statement is already %.', v_statement.status using errcode = 'P0001';
  end if;

  select count(*) into v_flagged from public.teacher_earning_entries e
  where e.teacher_id = v_statement.teacher_id and e.period_month = v_statement.period_month
    and e.approved_statement_id is null and e.settlement = 'statement' and e.flag is not null;
  if v_flagged > 0 then
    raise exception 'FLAGGED_ROWS: Resolve % flagged row(s) (missing rate or pay policy) before approving.', v_flagged using errcode = 'P0001';
  end if;

  select count(*) into v_unresolved from public.classes c
  where c.teacher_id = v_statement.teacher_id and date_trunc('month', c.class_date)::date = v_statement.period_month
    and c.status in ('scheduled', 'rescheduled', 'live') and c.starts_at < now();
  if v_unresolved > 0 and not coalesce(p_acknowledge_unresolved, false) then
    raise exception 'UNRESOLVED_SESSIONS: % past session(s) this month have no outcome yet. Record them or approve anyway; late outcomes become adjustments.', v_unresolved
      using errcode = 'P0001';
  end if;

  v_totals := public.academy_statement_totals(v_statement.id);

  update public.teacher_earning_entries
  set approved_statement_id = v_statement.id, approved_teacher_id = teacher_id, approved_payable_minutes = payable_minutes,
      approved_amount = amount, approved_currency = currency, approved_hourly_rate = hourly_rate, approved_at = now()
  where teacher_id = v_statement.teacher_id and period_month = v_statement.period_month
    and approved_statement_id is null and settlement = 'statement';

  update public.teacher_pay_statements
  set status = 'approved', approved_by = auth.uid(), approved_at = now(), totals = v_totals
  where id = v_statement.id returning * into v_statement;
  return to_jsonb(v_statement);
end;
$$;

create or replace function public.mark_teacher_statement_paid(p_statement_id uuid, p_paid_on date, p_reference text, p_note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_statement public.teacher_pay_statements%rowtype;
begin
  if not public.academy_can_manage_finance() then
    raise exception 'Only finance and administrators record teacher payments.' using errcode = '42501';
  end if;
  if p_paid_on is null then
    raise exception 'Payment date is required.' using errcode = '22023';
  end if;
  update public.teacher_pay_statements
  set status = 'paid', paid_by = auth.uid(), paid_at = now(), paid_on = p_paid_on,
      payment_reference = nullif(btrim(coalesce(p_reference, '')), ''), payment_note = nullif(btrim(coalesce(p_note, '')), '')
  where id = p_statement_id and status = 'approved'
  returning * into v_statement;
  if v_statement.id is null then
    raise exception 'Only approved statements can be marked paid.' using errcode = 'P0001';
  end if;
  return to_jsonb(v_statement);
end;
$$;

create or replace function public.add_teacher_pay_adjustment(p_statement_id uuid, p_minutes integer, p_amount numeric, p_currency text, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_statement public.teacher_pay_statements%rowtype;
  v_adjustment public.teacher_pay_adjustments%rowtype;
begin
  if not public.academy_can_manage_finance() then
    raise exception 'Only finance and administrators add adjustments.' using errcode = '42501';
  end if;
  select * into v_statement from public.teacher_pay_statements where id = p_statement_id for update;
  if v_statement.id is null or v_statement.status not in ('draft', 'in_review') then
    raise exception 'Adjustments can only be added to open statements.' using errcode = 'P0001';
  end if;
  if p_amount is null or p_amount <> round(p_amount, 2) then
    raise exception 'Amount must have at most two decimals.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null or length(btrim(p_reason)) < 3 then
    raise exception 'A reason is required.' using errcode = '22023';
  end if;
  insert into public.teacher_pay_adjustments (statement_id, teacher_id, kind, minutes, amount, currency, reason, created_by)
  values (v_statement.id, v_statement.teacher_id, 'manual', coalesce(p_minutes, 0), p_amount, upper(p_currency), btrim(p_reason), auth.uid())
  returning * into v_adjustment;
  return to_jsonb(v_adjustment);
end;
$$;

-- Saving the policy re-prices open (unapproved) entries and pending package
-- decisions. Approved statements are never recalculated.
create or replace function public.save_academy_operations_policy(p_value jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_ops text;
  v_key text;
  v_value text;
  v_class_id uuid;
begin
  if not public.academy_has_role(array['super_admin', 'admin']) then
    raise exception 'Only administrators change academy policies.' using errcode = '42501';
  end if;
  for v_key, v_value in select key, value #>> '{}' from jsonb_each(coalesce(p_value -> 'student_package', '{}'::jsonb)) loop
    if v_value is not null and v_value not in ('deduct', 'no_deduct') then
      raise exception 'Package rule % must be deduct, no_deduct or unset.', v_key using errcode = '22023';
    end if;
  end loop;
  for v_key, v_value in select key, value #>> '{}' from jsonb_each(coalesce(p_value -> 'teacher_pay', '{}'::jsonb)) loop
    if v_value is not null and v_value not in ('completed_minutes', 'scheduled_minutes', 'regular_rate', 'unpaid') then
      raise exception 'Pay rule % must be completed_minutes, scheduled_minutes, regular_rate, unpaid or unset.', v_key using errcode = '22023';
    end if;
  end loop;
  if exists (select 1 from jsonb_array_elements_text(coalesce(p_value #> '{reminders,offsets_minutes}', '[]'::jsonb)) o where o.value !~ '^\d+$' or o.value::integer not between 5 and 10080) then
    raise exception 'Reminder offsets must be between 5 minutes and 7 days.' using errcode = '22023';
  end if;

  perform public.set_academy_setting('academy_operations_policy', p_value);

  v_ops := public.academy_ops_enter();
  for v_class_id in
    select e.class_id from public.teacher_earning_entries e
    where e.approved_statement_id is null and e.settlement = 'statement'
      and not public.academy_statement_locked(e.teacher_id, e.period_month)
    union
    select c.id from public.classes c where c.package_status in ('review_required', 'not_consumed', 'deducted', 'no_package')
      and c.class_date >= (current_date - 120)
    union
    select c.id from public.classes c
    where c.status in ('completed', 'student_absent', 'cancelled') and c.class_date >= (current_date - 120)
      and not exists (select 1 from public.teacher_earning_entries e where e.class_id = c.id)
  loop
    perform public.academy_sync_session_finance(v_class_id);
  end loop;
  perform public.academy_ops_exit(v_ops);
  return p_value;
end;
$$;

-- ---------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------
alter table public.teacher_pay_rates enable row level security;
alter table public.teacher_pay_statements enable row level security;
alter table public.teacher_earning_entries enable row level security;
alter table public.teacher_pay_adjustments enable row level security;

drop policy if exists "Finance reads teacher pay rates" on public.teacher_pay_rates;
create policy "Finance reads teacher pay rates" on public.teacher_pay_rates
  for select to authenticated using (public.academy_can_manage_finance());
drop policy if exists "Teachers read own pay rates" on public.teacher_pay_rates;
create policy "Teachers read own pay rates" on public.teacher_pay_rates
  for select to authenticated using (teacher_id = public.current_teacher_id());

drop policy if exists "Finance reads statements" on public.teacher_pay_statements;
create policy "Finance reads statements" on public.teacher_pay_statements
  for select to authenticated using (public.academy_can_manage_finance());
drop policy if exists "Teachers read own statements" on public.teacher_pay_statements;
create policy "Teachers read own statements" on public.teacher_pay_statements
  for select to authenticated using (teacher_id = public.current_teacher_id());

drop policy if exists "Finance reads earnings" on public.teacher_earning_entries;
create policy "Finance reads earnings" on public.teacher_earning_entries
  for select to authenticated using (public.academy_can_manage_finance());
drop policy if exists "Teachers read own earnings" on public.teacher_earning_entries;
create policy "Teachers read own earnings" on public.teacher_earning_entries
  for select to authenticated using (teacher_id = public.current_teacher_id());

drop policy if exists "Finance reads adjustments" on public.teacher_pay_adjustments;
create policy "Finance reads adjustments" on public.teacher_pay_adjustments
  for select to authenticated using (public.academy_can_manage_finance());
drop policy if exists "Teachers read own adjustments" on public.teacher_pay_adjustments;
create policy "Teachers read own adjustments" on public.teacher_pay_adjustments
  for select to authenticated using (teacher_id = public.current_teacher_id());

do $$
declare
  v_name text;
begin
  foreach v_name in array array[
    'academy_package_rule(public.classes)', 'academy_sync_package_usage(uuid)', 'academy_teacher_pay_minutes(public.classes)',
    'academy_statement_locked(uuid, date)', 'academy_open_statement(uuid)', 'academy_post_earning_corrections(uuid)',
    'academy_sync_teacher_earning(uuid)', 'academy_sync_session_finance(uuid)', 'academy_resync_teacher_from(uuid, date)',
    'academy_statement_totals(uuid)', 'academy_classes_after_write()', 'academy_attendance_after_write()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_name);
  end loop;

  foreach v_name in array array[
    'record_session_outcome(uuid, text, integer, text, text, text, integer)', 'submit_trial_feedback(uuid, jsonb)',
    'submit_class_report(uuid, text, text, text, text, text, text)', 'record_payment_session_usage(uuid)',
    'set_teacher_pay_rate(uuid, numeric, text, date, text)', 'get_teacher_statement(uuid, date)', 'list_teacher_statements(date)',
    'submit_teacher_statement_for_review(uuid)', 'approve_teacher_statement(uuid, boolean)',
    'mark_teacher_statement_paid(uuid, date, text, text)', 'add_teacher_pay_adjustment(uuid, integer, numeric, text, text)',
    'save_academy_operations_policy(jsonb)', 'academy_can_read_teacher_pay(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', v_name);
    execute format('grant execute on function public.%s to authenticated', v_name);
  end loop;
end $$;

comment on table public.teacher_earning_entries is 'One entry per delivered session for the teacher who delivered it. amount = round(payable_minutes * hourly_rate / 60, 2).';
comment on table public.teacher_pay_adjustments is 'Explicit statement adjustments: manual (finance) or correction (posted automatically when an approved session changes).';
