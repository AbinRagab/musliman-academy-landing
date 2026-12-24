-- Phase 4D-1 (ENG-001): leads and lead_activity_logs row-level security, evaluated once per statement.
--
-- The five policies on these tables call get_current_user_role() / current_teacher_id() / auth.uid() directly,
-- so Postgres evaluates them once per row. Wrapping each call in a scalar sub-select, `(select f())`, lets the
-- planner evaluate it once per statement (an InitPlan). The functions are STABLE, so the value is the same for
-- every row of a statement: who can see or change which rows is exactly the same.
--
-- Only the USING / WITH CHECK expressions change. ALTER POLICY keeps each policy's name, command, roles and
-- permissive mode. The migration first checks that every policy still has the definition reviewed for this
-- change and stops without changing anything if one differs (for example a production-only edit).
-- Separate approval is required before applying this remotely (owner decision D3).

do $$
declare
  v_expected jsonb := jsonb_build_object(
    'leads|Admin admissions manage leads',
      'ALL|{authenticated}|(get_current_user_role() = ANY (ARRAY[''super_admin''::user_role, ''admin''::user_role, ''admissions''::user_role]))|(get_current_user_role() = ANY (ARRAY[''super_admin''::user_role, ''admin''::user_role, ''admissions''::user_role]))',
    'leads|Teachers can view assigned leads',
      'SELECT|{public}|(assigned_teacher_id = current_teacher_id())|',
    'lead_activity_logs|Admin admissions manage lead activity',
      'ALL|{authenticated}|(get_current_user_role() = ANY (ARRAY[''super_admin''::user_role, ''admin''::user_role, ''admissions''::user_role]))|(get_current_user_role() = ANY (ARRAY[''super_admin''::user_role, ''admin''::user_role, ''admissions''::user_role]))',
    'lead_activity_logs|Teachers can view assigned lead activity',
      E'SELECT|{public}|(EXISTS ( SELECT 1\n   FROM leads l\n  WHERE ((l.id = lead_activity_logs.lead_id) AND (l.assigned_teacher_id = current_teacher_id()))))|',
    'lead_activity_logs|Teachers can insert assigned trial activity',
      E'INSERT|{public}||((created_by = auth.uid()) AND (EXISTS ( SELECT 1\n   FROM leads l\n  WHERE ((l.id = lead_activity_logs.lead_id) AND (l.assigned_teacher_id = current_teacher_id())))))'
  );
  v_actual jsonb;
  v_key text;
begin
  select coalesce(jsonb_object_agg(tablename || '|' || policyname,
           cmd || '|' || roles::text || '|' || coalesce(qual, '') || '|' || coalesce(with_check, '')), '{}'::jsonb)
    into v_actual
    from pg_policies
   where schemaname = 'public' and tablename in ('leads', 'lead_activity_logs');

  if (select count(*) from jsonb_object_keys(v_actual)) <> 5 then
    raise exception 'ENG-001: expected exactly 5 policies on leads and lead_activity_logs, found %: %', (select count(*) from jsonb_object_keys(v_actual)), v_actual;
  end if;
  for v_key in select jsonb_object_keys(v_expected) loop
    if v_actual ->> v_key is distinct from v_expected ->> v_key then
      raise exception 'ENG-001: policy "%" differs from the reviewed definition; nothing was changed. Found: %', v_key, coalesce(v_actual ->> v_key, '(missing)');
    end if;
  end loop;
end $$;

alter policy "Admin admissions manage leads" on public.leads
  using ((select public.get_current_user_role()) = any (array['super_admin', 'admin', 'admissions']::public.user_role[]))
  with check ((select public.get_current_user_role()) = any (array['super_admin', 'admin', 'admissions']::public.user_role[]));

alter policy "Teachers can view assigned leads" on public.leads
  using (assigned_teacher_id = (select public.current_teacher_id()));

alter policy "Admin admissions manage lead activity" on public.lead_activity_logs
  using ((select public.get_current_user_role()) = any (array['super_admin', 'admin', 'admissions']::public.user_role[]))
  with check ((select public.get_current_user_role()) = any (array['super_admin', 'admin', 'admissions']::public.user_role[]));

alter policy "Teachers can view assigned lead activity" on public.lead_activity_logs
  using (exists (select 1 from public.leads l
                  where l.id = lead_activity_logs.lead_id and l.assigned_teacher_id = (select public.current_teacher_id())));

alter policy "Teachers can insert assigned trial activity" on public.lead_activity_logs
  with check (created_by = (select auth.uid())
              and exists (select 1 from public.leads l
                           where l.id = lead_activity_logs.lead_id and l.assigned_teacher_id = (select public.current_teacher_id())));
