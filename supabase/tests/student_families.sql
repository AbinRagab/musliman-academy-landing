-- Phase 5C: family relationships and direct student creation (migration 20261226110000).
-- Run only against a disposable LOCAL database with `npm run test:db`; never against production.
-- Every check runs as a real API role with JWT claims; everything is rolled back.

\set ON_ERROR_STOP on
begin;

-- @include support/helpers.sql

-- Structure --------------------------------------------------------------------------------------------------
select tests.expect_value('both tables have row level security',
  $$select string_agg(relname || ':' || relrowsecurity::text, ',' order by relname) from pg_class where relname in ('student_guardians', 'student_history_events')$$,
  'student_guardians:true,student_history_events:true');
select tests.expect_value('API roles can only read the tables (no insert, update or delete)',
  $$select bool_or(has_table_privilege(r, t, p))::text from unnest(array['anon', 'authenticated']) r,
    unnest(array['public.student_guardians', 'public.student_history_events']) t, unnest(array['insert', 'update', 'delete']) p$$, 'false');
select tests.expect_value('anon cannot read either table',
  $$select (has_table_privilege('anon', 'public.student_guardians', 'select') or has_table_privilege('anon', 'public.student_history_events', 'select'))::text$$, 'false');
select tests.expect_value('write functions are security definer; anon cannot execute any',
  $$select bool_and(prosecdef)::text || '|' || bool_or(has_function_privilege('anon', oid, 'execute'))::text from pg_proc
    where proname in ('link_student_guardian', 'unlink_student_guardian', 'set_student_guardian_roles', 'create_guardian', 'create_student_direct', 'get_student_family', 'get_guardian_family', 'find_student_matches', 'find_guardian_matches')$$,
  'true|false');
select tests.expect_value('internal helpers are not executable by API roles',
  $$select bool_or(has_function_privilege('authenticated', oid, 'execute'))::text from pg_proc
    where proname in ('academy_student_event', 'academy_sync_primary_guardian', 'academy_students_link_new_guardian')$$, 'false');
select tests.expect_value('no policy grants access through guardian links',
  $$select count(*)::text from pg_policies where (qual ilike '%student_guardians%' or with_check ilike '%student_guardians%') and tablename <> 'student_guardians'$$, '0');

-- Fixtures ---------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('f5c00000-0000-4000-8000-000000000001', 'p5c-admin@test.local'),
  ('f5c00000-0000-4000-8000-000000000002', 'p5c-manager@test.local'),
  ('f5c00000-0000-4000-8000-000000000003', 'p5c-admissions@test.local'),
  ('f5c00000-0000-4000-8000-000000000004', 'p5c-teacher@test.local'),
  ('f5c00000-0000-4000-8000-000000000005', 'p5c-finance@test.local'),
  ('f5c00000-0000-4000-8000-000000000006', 'p5c-guardian-account@test.local'),
  ('f5c00000-0000-4000-8000-000000000007', 'p5c-suspended@test.local');
insert into public.profiles (id, full_name, email, role, status) values
  ('f5c00000-0000-4000-8000-000000000001', 'P5C Admin', 'p5c-admin@test.local', 'admin', 'active'),
  ('f5c00000-0000-4000-8000-000000000002', 'P5C Manager', 'p5c-manager@test.local', 'academic_manager', 'active'),
  ('f5c00000-0000-4000-8000-000000000003', 'P5C Admissions', 'p5c-admissions@test.local', 'admissions', 'active'),
  ('f5c00000-0000-4000-8000-000000000004', 'P5C Teacher', 'p5c-teacher@test.local', 'teacher', 'active'),
  ('f5c00000-0000-4000-8000-000000000005', 'P5C Finance', 'p5c-finance@test.local', 'finance', 'active'),
  ('f5c00000-0000-4000-8000-000000000006', 'P5C Guardian Account', 'p5c-guardian-account@test.local', 'student', 'active'),
  ('f5c00000-0000-4000-8000-000000000007', 'P5C Suspended', 'p5c-suspended@test.local', 'academic_manager', 'suspended')
on conflict (id) do update set role = excluded.role, status = excluded.status;
insert into public.teachers (id, profile_id, full_name, status) values ('f5c10000-0000-4000-8000-000000000001', 'f5c00000-0000-4000-8000-000000000004', 'P5C Teacher', 'active');

create temporary table p5c_ctx on commit drop as select (select id from public.programs order by name limit 1) as program_id;
grant select on p5c_ctx to authenticated;

-- G1 has a dashboard account (to prove linking grants no access); G2, G3 do not.
insert into public.guardians (id, full_name, email, phone, relationship, profile_id) values
  ('f5c20000-0000-4000-8000-000000000001', 'P5C Mother', 'p5c-mother@test.local', '+201000005101', 'mother', 'f5c00000-0000-4000-8000-000000000006'),
  ('f5c20000-0000-4000-8000-000000000002', 'P5C Father', 'p5c-father@test.local', '+201000005102', 'father', null),
  ('f5c20000-0000-4000-8000-000000000003', 'P5C Aunt', null, '+201000005103', 'aunt', null);
insert into public.students (id, student_name, status, learner_type, program_id, teaching_language, timezone, email) values
  ('f5c30000-0000-4000-8000-000000000001', 'P5C Child One', 'active', 'child', (select program_id from p5c_ctx), 'en', 'Africa/Cairo', null),
  ('f5c30000-0000-4000-8000-000000000002', 'P5C Child Two', 'active', 'child', (select program_id from p5c_ctx), 'en', 'Africa/Cairo', null),
  ('f5c30000-0000-4000-8000-000000000003', 'P5C Existing Adult', 'active', 'adult', (select program_id from p5c_ctx), 'en', 'Africa/Cairo', 'p5c-dup@test.local');

-- Linking (academic manager) -----------------------------------------------------------------------------------
select tests.login('f5c00000-0000-4000-8000-000000000002');
select tests.expect_denied('a short reason is refused', 'REASON_REQUIRED',
  $$select public.link_student_guardian('f5c30000-0000-4000-8000-000000000001', 'f5c20000-0000-4000-8000-000000000001', 'mother', false, false, 'short')$$, array['22023']);
select tests.expect_ok('the manager links the mother to child one',
  $$select public.link_student_guardian('f5c30000-0000-4000-8000-000000000001', 'f5c20000-0000-4000-8000-000000000001', 'mother', false, false, 'Mother confirmed by phone call')$$);
select tests.expect_value('the first guardian becomes the primary contact; students.guardian_id mirrors it',
  $$select l.is_primary_contact::text || '|' || l.is_payer::text || '|' || (s.guardian_id = l.guardian_id)::text
    from public.student_guardians l join public.students s on s.id = l.student_id
    where l.student_id = 'f5c30000-0000-4000-8000-000000000001' and l.unlinked_at is null$$, 'true|false|true');
select tests.expect_ok('the father is linked as payer',
  $$select public.link_student_guardian('f5c30000-0000-4000-8000-000000000001', 'f5c20000-0000-4000-8000-000000000002', 'father', false, true, 'Father pays the monthly package')$$);
select tests.expect_value('two guardians, one primary (mother), one payer (father)',
  $$select string_agg(g.full_name || ':' || l.is_primary_contact || ':' || l.is_payer, ',' order by g.full_name)
    from public.student_guardians l join public.guardians g on g.id = l.guardian_id where l.student_id = 'f5c30000-0000-4000-8000-000000000001' and l.unlinked_at is null$$,
  'P5C Father:false:true,P5C Mother:true:false');
select tests.expect_denied('the same guardian cannot be linked twice', 'ALREADY_LINKED',
  $$select public.link_student_guardian('f5c30000-0000-4000-8000-000000000001', 'f5c20000-0000-4000-8000-000000000002', 'father', false, false, 'Duplicate link attempt here')$$, array['23505']);
select tests.expect_ok('the mother is also linked to child two (siblings)',
  $$select public.link_student_guardian('f5c30000-0000-4000-8000-000000000002', 'f5c20000-0000-4000-8000-000000000001', 'mother', true, true, 'Sibling enrolled this month')$$);
select tests.expect_value('child one''s family shows two guardians and the mother''s other child',
  $$select jsonb_array_length(f -> 'links')::text || '|' || (f -> 'links' -> 0 ->> 'full_name') || '|' || (f -> 'links' -> 0 -> 'siblings' -> 0 ->> 'name')
    from (select public.get_student_family('f5c30000-0000-4000-8000-000000000001') f) q$$, '2|P5C Mother|P5C Child Two');
select tests.expect_value('the mother''s family view lists both children',
  $$select jsonb_array_length(public.get_guardian_family('f5c20000-0000-4000-8000-000000000001') -> 'learners')::text$$, '2');
select tests.expect_value('history records each link with the actor and the reason',
  $$select count(*)::text || '|' || bool_and(actor_id = 'f5c00000-0000-4000-8000-000000000002')::text || '|' || bool_and(length(reason) >= 10)::text
    from public.student_history_events where student_id = 'f5c30000-0000-4000-8000-000000000001' and kind = 'guardian_linked'$$, '2|true|true');

-- Roles: primary and payer move, never duplicate ------------------------------------------------------------
select tests.expect_ok('the father becomes primary contact',
  $$select public.set_student_guardian_roles((select id from public.student_guardians where student_id = 'f5c30000-0000-4000-8000-000000000001' and guardian_id = 'f5c20000-0000-4000-8000-000000000002' and unlinked_at is null), true, null, 'Father asked to be the main contact')$$);
select tests.expect_value('one primary (father), guardian_id follows, payer unchanged',
  $$select string_agg(g.full_name || ':' || l.is_primary_contact || ':' || l.is_payer, ',' order by g.full_name) || '|' ||
      (select (guardian_id = 'f5c20000-0000-4000-8000-000000000002')::text from public.students where id = 'f5c30000-0000-4000-8000-000000000001')
    from public.student_guardians l join public.guardians g on g.id = l.guardian_id where l.student_id = 'f5c30000-0000-4000-8000-000000000001' and l.unlinked_at is null$$,
  'P5C Father:true:true,P5C Mother:false:false|true');
select tests.expect_ok('the mother becomes the payer',
  $$select public.set_student_guardian_roles((select id from public.student_guardians where student_id = 'f5c30000-0000-4000-8000-000000000001' and guardian_id = 'f5c20000-0000-4000-8000-000000000001' and unlinked_at is null), null, true, 'Mother pays from January onwards')$$);
select tests.expect_value('exactly one payer (mother)',
  $$select string_agg(g.full_name, ',') from public.student_guardians l join public.guardians g on g.id = l.guardian_id
    where l.student_id = 'f5c30000-0000-4000-8000-000000000001' and l.unlinked_at is null and l.is_payer$$, 'P5C Mother');
select tests.expect_denied('the primary contact cannot simply stop being primary', 'PRIMARY_REQUIRED',
  $$select public.set_student_guardian_roles((select id from public.student_guardians where student_id = 'f5c30000-0000-4000-8000-000000000001' and is_primary_contact and unlinked_at is null), false, null, 'Remove primary without replacement')$$, array['22023']);
select tests.expect_denied('the primary contact cannot be unlinked while another guardian is linked', 'PRIMARY_REQUIRED',
  $$select public.unlink_student_guardian((select id from public.student_guardians where student_id = 'f5c30000-0000-4000-8000-000000000001' and is_primary_contact and unlinked_at is null), 'Father moved abroad this year')$$, array['22023']);

-- Unlinking keeps the record ---------------------------------------------------------------------------------
select tests.expect_ok('the mother is unlinked from child one with a reason',
  $$select public.unlink_student_guardian((select id from public.student_guardians where student_id = 'f5c30000-0000-4000-8000-000000000001' and guardian_id = 'f5c20000-0000-4000-8000-000000000001' and unlinked_at is null), 'Linked to the wrong child by mistake')$$);
select tests.expect_value('the link row is kept with who and why; it is no longer payer',
  $$select (unlinked_by = 'f5c00000-0000-4000-8000-000000000002')::text || '|' || unlink_reason || '|' || is_payer::text
    from public.student_guardians where student_id = 'f5c30000-0000-4000-8000-000000000001' and guardian_id = 'f5c20000-0000-4000-8000-000000000001'$$,
  'true|Linked to the wrong child by mistake|false');
select tests.expect_value('child two keeps the mother (siblings are independent)',
  $$select count(*)::text from public.student_guardians where student_id = 'f5c30000-0000-4000-8000-000000000002' and unlinked_at is null$$, '1');
select tests.expect_ok('the mother can be linked again later',
  $$select public.link_student_guardian('f5c30000-0000-4000-8000-000000000001', 'f5c20000-0000-4000-8000-000000000001', 'mother', false, false, 'Correct child after all, relinked')$$);
select tests.expect_value('history shows link, roles, unlink and relink in order',
  $$select string_agg(kind, ',' order by created_at, kind) from public.student_history_events where student_id = 'f5c30000-0000-4000-8000-000000000001'$$,
  'guardian_linked,guardian_linked,guardian_roles_changed,guardian_roles_changed,guardian_unlinked,guardian_linked');
reset role; select tests.logout();

-- Admissions: only students that came from a lead (the students admissions can already see) ---------------------
insert into public.leads (id, full_name, whatsapp, source, form_type, status) values ('f5c40000-0000-4000-8000-000000000001', 'P5C Lead Family', '+201000005150', 'dashboard', 'manual', 'enrolled');
insert into public.students (id, student_name, status, learner_type, lead_id) values ('f5c30000-0000-4000-8000-000000000006', 'P5C Lead Child', 'active', 'child', 'f5c40000-0000-4000-8000-000000000001');
select tests.login('f5c00000-0000-4000-8000-000000000003');
select tests.expect_ok('admissions links a guardian to a student enrolled from a lead',
  $$select public.link_student_guardian('f5c30000-0000-4000-8000-000000000006', 'f5c20000-0000-4000-8000-000000000003', 'aunt', false, false, 'Aunt brings the child to classes')$$);
select tests.expect_denied('admissions cannot link for a student without a lead', 'Not allowed',
  $$select public.link_student_guardian('f5c30000-0000-4000-8000-000000000003', 'f5c20000-0000-4000-8000-000000000003', 'aunt', false, false, 'Not an admissions student')$$);
select tests.expect_denied('admissions cannot read the family of a student without a lead', 'Not allowed',
  $$select public.get_student_family('f5c30000-0000-4000-8000-000000000001')$$);
select tests.expect_value('admissions sees only links of students from leads',
  $$select string_agg(distinct student_id::text, ',') from public.student_guardians$$, 'f5c30000-0000-4000-8000-000000000006');
select tests.expect_value('the guardian view lists only learners admissions can see',
  $$select jsonb_array_length(public.get_guardian_family('f5c20000-0000-4000-8000-000000000001') -> 'learners')::text$$, '0');
select tests.expect_denied('admissions cannot unlink a link it cannot see (reported as not found)', 'not found',
  $$select public.unlink_student_guardian((select id from public.student_guardians where student_id = 'f5c30000-0000-4000-8000-000000000002' limit 1), 'Trying to remove a hidden link')$$, array['P0002']);
reset role; select tests.logout();
select tests.expect_value('that unlink attempt changed nothing',
  $$select count(*)::text from public.student_guardians where student_id = 'f5c30000-0000-4000-8000-000000000002' and unlinked_at is null$$, '1');

-- Linking never grants access (clarification 1) --------------------------------------------------------------
select tests.expect_value('linking left students.profile_id untouched',
  $$select count(*)::text from public.students where id in ('f5c30000-0000-4000-8000-000000000001', 'f5c30000-0000-4000-8000-000000000002') and profile_id is not null$$, '0');
select tests.login('f5c00000-0000-4000-8000-000000000006');
select tests.expect_value('the guardian''s own account sees neither child nor any link',
  $$select (select count(*) from public.students where id in ('f5c30000-0000-4000-8000-000000000001', 'f5c30000-0000-4000-8000-000000000002'))::text || '|' ||
           (select count(*) from public.student_guardians)::text || '|' || (select count(*) from public.student_history_events)::text$$, '0|0|0');
select tests.expect_denied('the guardian account cannot read the family', 'Not allowed', $$select public.get_student_family('f5c30000-0000-4000-8000-000000000001')$$);
reset role; select tests.logout();

select tests.login('f5c00000-0000-4000-8000-000000000004');
select tests.expect_value('a teacher sees no links and no history', $$select ((select count(*) from public.student_guardians) + (select count(*) from public.student_history_events))::text$$, '0');
select tests.expect_denied('a teacher cannot link guardians', 'Not allowed',
  $$select public.link_student_guardian('f5c30000-0000-4000-8000-000000000003', 'f5c20000-0000-4000-8000-000000000003', 'aunt', false, false, 'Teacher should not do this')$$);
reset role; select tests.logout();

select tests.login('f5c00000-0000-4000-8000-000000000005');
select tests.expect_value('finance reads links (to see the payer) but not history',
  $$select ((select count(*) from public.student_guardians where student_id = 'f5c30000-0000-4000-8000-000000000001') > 0)::text || '|' || (select count(*) from public.student_history_events)::text$$, 'true|0');
select tests.expect_denied('finance cannot link guardians', 'Not allowed',
  $$select public.link_student_guardian('f5c30000-0000-4000-8000-000000000003', 'f5c20000-0000-4000-8000-000000000003', 'aunt', false, false, 'Finance should not do this')$$);
reset role; select tests.logout();

select tests.login('f5c00000-0000-4000-8000-000000000001');
select tests.expect_denied('even an admin cannot write links directly', 'permission denied',
  $$insert into public.student_guardians (student_id, guardian_id, link_reason) values ('f5c30000-0000-4000-8000-000000000003', 'f5c20000-0000-4000-8000-000000000003', 'Direct insert attempt')$$);
select tests.expect_denied('history cannot be edited', 'permission denied', $$update public.student_history_events set reason = 'changed reason text'$$);
select tests.expect_denied('history cannot be deleted', 'permission denied', $$delete from public.student_history_events$$);
reset role; select tests.logout();

select tests.login('f5c00000-0000-4000-8000-000000000007');
select tests.expect_denied('a suspended manager cannot link', 'Not allowed',
  $$select public.link_student_guardian('f5c30000-0000-4000-8000-000000000003', 'f5c20000-0000-4000-8000-000000000003', 'aunt', false, false, 'Suspended account attempt')$$);
reset role; select tests.logout();

-- Guardians set before 5C and new students saved with a guardian ----------------------------------------------
insert into public.students (id, student_name, status, learner_type) values ('f5c30000-0000-4000-8000-000000000004', 'P5C Legacy Child', 'active', 'child');
update public.students set guardian_id = 'f5c20000-0000-4000-8000-000000000003' where id = 'f5c30000-0000-4000-8000-000000000004';
select tests.login('f5c00000-0000-4000-8000-000000000002');
select tests.expect_value('a guardian set before 5C is shown as unconfirmed, not linked automatically',
  $$select (f -> 'unconfirmed_guardian' ->> 'full_name') || '|' || jsonb_array_length(f -> 'links')::text
    from (select public.get_student_family('f5c30000-0000-4000-8000-000000000004') f) q$$, 'P5C Aunt|0');
reset role; select tests.logout();
insert into public.students (id, student_name, status, learner_type, guardian_id) values ('f5c30000-0000-4000-8000-000000000005', 'P5C Enrolled Child', 'active', 'child', 'f5c20000-0000-4000-8000-000000000002');
select tests.expect_value('a student saved with a guardian gets it as the primary link with an enrolment reason',
  $$select is_primary_contact::text || '|' || link_reason from public.student_guardians where student_id = 'f5c30000-0000-4000-8000-000000000005'$$,
  'true|Guardian entered at enrolment.');

-- Direct creation (D8, clarification 5) ----------------------------------------------------------------------
select tests.login('f5c00000-0000-4000-8000-000000000001');
create temporary table p5c_kpi_admin on commit drop as select public.dashboard_kpis(current_date - 30, current_date) -> 'admissions' as before_kpis;
reset role; select tests.logout();

select tests.login('f5c00000-0000-4000-8000-000000000003');
select tests.expect_denied('admissions cannot create students directly (academic roles only)', 'Not allowed',
  $$select public.create_student_direct('{"student_name": "x"}', 'Admissions should not do this')$$);
reset role; select tests.logout();

select tests.login('f5c00000-0000-4000-8000-000000000002');
select tests.expect_denied('a reason is required', 'REASON_REQUIRED',
  $$select public.create_student_direct(jsonb_build_object('student_name', 'P5C Direct', 'learner_type', 'adult', 'program_id', (select program_id from p5c_ctx), 'teaching_language', 'en', 'timezone', 'Africa/Cairo', 'email', 'a@test.local'), 'no')$$, array['22023']);
select tests.expect_denied('a child needs a guardian', 'GUARDIAN_REQUIRED',
  $$select public.create_student_direct(jsonb_build_object('student_name', 'P5C Direct Child', 'learner_type', 'child', 'program_id', (select program_id from p5c_ctx), 'teaching_language', 'en', 'timezone', 'Africa/Cairo'), 'Sibling of an existing learner')$$, array['22023']);
select tests.expect_denied('an unknown time zone is refused', 'valid time zone',
  $$select public.create_student_direct(jsonb_build_object('student_name', 'P5C Direct', 'learner_type', 'adult', 'program_id', (select program_id from p5c_ctx), 'teaching_language', 'en', 'timezone', 'Mars/Phobos', 'email', 'a@test.local'), 'Transfer from another academy')$$, array['22023']);
select tests.expect_denied('a new guardian with an existing email is not merged silently', 'GUARDIAN_EXISTS',
  $$select public.create_student_direct(jsonb_build_object('student_name', 'P5C Direct Child', 'learner_type', 'child', 'program_id', (select program_id from p5c_ctx), 'teaching_language', 'en', 'timezone', 'Africa/Cairo',
      'guardian', jsonb_build_object('new', jsonb_build_object('full_name', 'Someone', 'email', 'P5C-MOTHER@test.local'))), 'Sibling of an existing learner')$$, array['23505']);
select tests.expect_value('nothing was created by the refused attempts',
  $$select count(*)::text from public.students where student_name like 'P5C Direct%'$$, '0');

create temporary table p5c_direct on commit drop as
  select public.create_student_direct(jsonb_build_object('student_name', 'P5C Direct Adult', 'learner_type', 'adult', 'program_id', (select program_id from p5c_ctx),
    'teaching_language', 'en', 'timezone', 'Europe/London', 'email', 'p5c-dup@test.local'), 'Transfer from a partner academy') as r;
select tests.expect_value('an adult with the same email as an existing student is created, with the match as a warning',
  $$select (r -> 'matches' -> 'students' -> 0 ->> 'name') || '|' || (r -> 'matches' -> 'students' -> 0 ->> 'same_email') from p5c_direct$$, 'P5C Existing Adult|true');
select tests.expect_value('no merge: both students exist and the existing one is unchanged',
  $$select count(*)::text || '|' || (select student_name from public.students where id = 'f5c30000-0000-4000-8000-000000000003') from public.students where lower(email) = 'p5c-dup@test.local'$$,
  '2|P5C Existing Adult');
select tests.expect_value('the new student has no lead, no enrolment time, no account, and records who created it',
  $$select (s.lead_id is null)::text || '|' || (s.enrolled_at is null)::text || '|' || (s.profile_id is null)::text || '|' || (s.enrolled_by = 'f5c00000-0000-4000-8000-000000000002')::text || '|' || s.status
    from public.students s join p5c_direct d on s.id = (d.r ->> 'student_id')::uuid$$, 'true|true|true|true|active');
select tests.expect_value('the creation event records the actor, the reason and the possible duplicate',
  $$select e.kind || '|' || (e.actor_id = 'f5c00000-0000-4000-8000-000000000002')::text || '|' || e.reason || '|' || jsonb_array_length(e.details -> 'possible_duplicates' -> 'students')::text
    from public.student_history_events e join p5c_direct d on e.student_id = (d.r ->> 'student_id')::uuid$$, 'created_direct|true|Transfer from a partner academy|1');

create temporary table p5c_child on commit drop as
  select public.create_student_direct(jsonb_build_object('student_name', 'P5C Direct Child', 'learner_type', 'child', 'program_id', (select program_id from p5c_ctx),
    'teaching_language', 'en', 'timezone', 'Africa/Cairo',
    'guardian', jsonb_build_object('new', jsonb_build_object('full_name', 'P5C New Guardian', 'phone', '+201000005199', 'relationship', 'grandmother'), 'is_payer', true)),
    'Walk-in family, grandmother enrolling') as r;
select tests.expect_value('a child with a new guardian: guardian created without an account, linked as primary and payer with the reason',
  $$select (g.profile_id is null)::text || '|' || l.is_primary_contact::text || '|' || l.is_payer::text || '|' || l.link_reason || '|' || (l.linked_by = 'f5c00000-0000-4000-8000-000000000002')::text
    from p5c_child c join public.student_guardians l on l.student_id = (c.r ->> 'student_id')::uuid join public.guardians g on g.id = l.guardian_id$$,
  'true|true|true|Walk-in family, grandmother enrolling|true');
create temporary table p5c_sibling on commit drop as
  select public.create_student_direct(jsonb_build_object('student_name', 'P5C Direct Sibling', 'learner_type', 'child', 'program_id', (select program_id from p5c_ctx),
    'teaching_language', 'en', 'timezone', 'Africa/Cairo', 'guardian', jsonb_build_object('guardian_id', 'f5c20000-0000-4000-8000-000000000002')), 'Sibling of P5C Child One') as r;
select tests.expect_value('the child is linked to an existing guardian when one is chosen',
  $$select l.guardian_id::text from public.student_guardians l join p5c_sibling c on l.student_id = (c.r ->> 'student_id')::uuid$$,
  'f5c20000-0000-4000-8000-000000000002');
select tests.expect_value('manager: lead matches hide names (no leads access)',
  $$select jsonb_typeof(public.find_student_matches('P5C Nobody', null, null) -> 'leads')$$, 'array');
reset role; select tests.logout();

select tests.login('f5c00000-0000-4000-8000-000000000001');
select tests.expect_value('admissions KPIs (A8 lead conversion, A9 trial conversion, A10 enrolments) are unchanged by direct creation',
  $$select ((select before_kpis -> 'A8_lead_conversion' from p5c_kpi_admin) = k -> 'A8_lead_conversion'
        and (select before_kpis -> 'A9_trial_conversion' from p5c_kpi_admin) = k -> 'A9_trial_conversion'
        and (select before_kpis -> 'A10_enrolments' from p5c_kpi_admin) = k -> 'A10_enrolments')::text
    from (select public.dashboard_kpis(current_date - 30, current_date) -> 'admissions' as k) q$$, 'true');
reset role; select tests.logout();

select tests.login_as('anon');
select tests.expect_denied('anon cannot create students', 'permission denied', $$select public.create_student_direct('{}', 'anonymous attempt here')$$);
select tests.expect_denied('anon cannot read families', 'permission denied', $$select public.get_student_family('f5c30000-0000-4000-8000-000000000001')$$);
reset role; select tests.logout();

rollback;
