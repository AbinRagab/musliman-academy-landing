-- Representative records as they exist on a database at the origin/main schema,
-- before the Academy Operations migrations. Loaded by scripts/test-academy-upgrade.mjs
-- (committed, not rolled back), then the academy migrations run on top.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email) values
  ('c1000000-0000-4000-8000-000000000001', 'legacy-admin@test.local'),
  ('c1000000-0000-4000-8000-000000000002', 'legacy-teacher-a@test.local'),
  ('c1000000-0000-4000-8000-000000000003', 'legacy-teacher-b@test.local'),
  ('c1000000-0000-4000-8000-000000000004', 'legacy-family@test.local');

insert into public.profiles (id, full_name, email, role, status) values
  ('c1000000-0000-4000-8000-000000000001', 'Legacy Admin', 'legacy-admin@test.local', 'admin', 'active'),
  ('c1000000-0000-4000-8000-000000000002', 'Legacy Teacher A', 'legacy-teacher-a@test.local', 'teacher', 'active'),
  ('c1000000-0000-4000-8000-000000000003', 'Legacy Teacher B', 'legacy-teacher-b@test.local', 'teacher', 'active'),
  ('c1000000-0000-4000-8000-000000000004', 'Legacy Family', 'legacy-family@test.local', 'student', 'active');

insert into public.teachers (id, profile_id, full_name, status, hourly_rate) values
  ('c2000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000002', 'Legacy Teacher A', 'active', 80),
  ('c2000000-0000-4000-8000-000000000003', 'c1000000-0000-4000-8000-000000000003', 'Legacy Teacher B', 'active', null);

-- L1 converted (and, as happened with the old CRM path, converted twice).
-- L2 a trial booked the old way (trial row + "Free trial class" row): one match.
-- L3 two trials sharing teacher/date/time with two candidate rows: ambiguous.
-- L4 a trial whose calendar row was never created (the old silent failure).
insert into public.leads (id, full_name, whatsapp, country, program_id, lead_type, status, form_type, source) values
  ('c3000000-0000-4000-8000-000000000001', 'Legacy Converted', '+201', 'Egypt', (select id from public.programs where slug = 'quran-reading'), 'student', 'enrolled', 'free_trial', 'website'),
  ('c3000000-0000-4000-8000-000000000002', 'Legacy Trial Linked', '+202', 'Egypt', (select id from public.programs where slug = 'quran-reading'), 'student', 'trial_scheduled', 'free_trial', 'website'),
  ('c3000000-0000-4000-8000-000000000003', 'Legacy Trial Ambiguous', '+203', 'Egypt', null, 'student', 'trial_scheduled', 'free_trial', 'website'),
  ('c3000000-0000-4000-8000-000000000004', 'Legacy Trial No Row', '+204', 'Egypt', null, 'student', 'trial_completed', 'free_trial', 'website');

insert into public.students (id, profile_id, lead_id, student_name, parent_name, program_id, assigned_teacher_id, status, start_date) values
  ('c4000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000004', 'c3000000-0000-4000-8000-000000000001', 'Legacy Student', 'Legacy Family',
   (select id from public.programs where slug = 'quran-reading'), 'c2000000-0000-4000-8000-000000000002', 'active', current_date - 60),
  ('c4000000-0000-4000-8000-000000000002', null, 'c3000000-0000-4000-8000-000000000001', 'Legacy Student (duplicate)', null, null, null, 'active', null);
update public.leads set converted_student_id = 'c4000000-0000-4000-8000-000000000001' where id = 'c3000000-0000-4000-8000-000000000001';

insert into public.class_schedules (id, student_id, program_id, teacher_profile_id, day_of_week, start_time, duration_minutes, timezone, status) values
  ('c5000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000001', (select id from public.programs where slug = 'quran-reading'), 'c1000000-0000-4000-8000-000000000002', 'Monday', '16:00', 30, 'Africa/Cairo', 'active'),
  ('c5000000-0000-4000-8000-000000000002', 'c4000000-0000-4000-8000-000000000001', (select id from public.programs where slug = 'quran-reading'), 'c1000000-0000-4000-8000-000000000002', 'Tuesday', '16:00', 30, 'Africa/Cairo', 'archived');

-- Classes: completed and absent history, a future class, a superseded "rescheduled" ghost, and trial rows.
insert into public.classes (id, schedule_id, student_id, teacher_id, program_id, class_date, start_time, end_time, duration_minutes, status, lesson_title, lesson_covered, teacher_notes, meeting_link, timezone, updated_at) values
  ('c6000000-0000-4000-8000-000000000001', 'c5000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000002', null, current_date - 21, '16:00', '16:30', 30, 'completed', 'Scheduled class', 'Surah Al-Fatiha', 'Parent asked for more homework', 'https://zoom.us/j/111', 'Africa/Cairo', '2026-01-01 10:00+00'),
  ('c6000000-0000-4000-8000-000000000002', 'c5000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000002', null, current_date - 14, '16:00', '16:30', 30, 'student_absent', 'Scheduled class', null, null, 'https://zoom.us/j/111', 'Africa/Cairo', '2026-01-01 10:00+00'),
  ('c6000000-0000-4000-8000-000000000003', 'c5000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000002', null, current_date - 7, '16:00', '16:30', 30, 'completed', 'Scheduled class', 'Surah An-Nas', null, 'https://zoom.us/j/111', 'Africa/Cairo', '2026-01-01 10:00+00'),
  ('c6000000-0000-4000-8000-000000000004', null, 'c4000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000002', null, current_date - 3, '16:00', '16:30', 30, 'scheduled', 'Scheduled class', null, null, null, 'Africa/Cairo', '2026-01-01 10:00+00'),
  ('c6000000-0000-4000-8000-000000000005', 'c5000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000002', null, current_date + 7, '16:00', '16:30', 30, 'scheduled', 'Scheduled class', null, null, 'https://zoom.us/j/111', 'Africa/Cairo', '2026-01-01 10:00+00'),
  ('c6000000-0000-4000-8000-000000000006', 'c5000000-0000-4000-8000-000000000002', 'c4000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000002', null, current_date + 8, '16:00', '16:30', 30, 'rescheduled', 'Scheduled class', null, null, null, 'Africa/Cairo', '2026-01-01 10:00+00'),
  ('c6000000-0000-4000-8000-000000000011', null, null, 'c2000000-0000-4000-8000-000000000002', null, current_date + 2, '10:00', '10:30', 30, 'scheduled', 'Free trial class', null, null, 'https://zoom.us/j/222', 'Africa/Cairo', '2026-01-01 10:00+00'),
  ('c6000000-0000-4000-8000-000000000012', null, null, 'c2000000-0000-4000-8000-000000000003', null, current_date + 3, '11:00', '11:30', 30, 'scheduled', 'Free trial class', null, null, null, 'Africa/Cairo', '2026-01-01 10:00+00'),
  ('c6000000-0000-4000-8000-000000000013', null, null, 'c2000000-0000-4000-8000-000000000003', null, current_date + 3, '11:00', '11:30', 30, 'scheduled', 'Free trial class', null, null, null, 'Africa/Cairo', '2026-01-01 10:00+00');

insert into public.free_trials (id, lead_id, teacher_id, program_id, trial_date, trial_time, meeting_link, status, teacher_feedback) values
  ('c7000000-0000-4000-8000-000000000001', 'c3000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000002', null, current_date - 70, '10:00', null, 'converted', 'Strong reader'),
  ('c7000000-0000-4000-8000-000000000002', 'c3000000-0000-4000-8000-000000000002', 'c2000000-0000-4000-8000-000000000002', null, current_date + 2, '10:00', 'https://zoom.us/j/222', 'scheduled', 'Prep: knows Qaidah'),
  ('c7000000-0000-4000-8000-000000000003', 'c3000000-0000-4000-8000-000000000003', 'c2000000-0000-4000-8000-000000000003', null, current_date + 3, '11:00', null, 'scheduled', null),
  ('c7000000-0000-4000-8000-000000000004', 'c3000000-0000-4000-8000-000000000003', 'c2000000-0000-4000-8000-000000000003', null, current_date + 3, '11:00', null, 'rescheduled', null),
  ('c7000000-0000-4000-8000-000000000005', 'c3000000-0000-4000-8000-000000000004', 'c2000000-0000-4000-8000-000000000003', null, current_date - 5, '12:00', null, 'completed', 'Good engagement');

insert into public.attendance (class_id, student_id, teacher_id, status, marked_by) values
  ('c6000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000002', 'present', 'c1000000-0000-4000-8000-000000000002'),
  ('c6000000-0000-4000-8000-000000000002', 'c4000000-0000-4000-8000-000000000001', 'c2000000-0000-4000-8000-000000000002', 'absent', 'c1000000-0000-4000-8000-000000000002');

-- A paid package with two sessions already used through the old RPC; the
-- third completed class was never recorded against it.
insert into public.payments (id, student_id, amount, currency, status, payment_date, next_due_date, sessions_included, sessions_remaining) values
  ('c8000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000001', 100, 'USD', 'paid', current_date - 30, current_date + 5, 8, 6);
insert into public.payment_session_usage (payment_id, student_id, class_id, sessions_used, reason) values
  ('c8000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000001', 'c6000000-0000-4000-8000-000000000001', 1, 'completed_present'),
  ('c8000000-0000-4000-8000-000000000001', 'c4000000-0000-4000-8000-000000000001', 'c6000000-0000-4000-8000-000000000002', 1, 'student_absent');

-- A pending legacy (non-academy) notification event.
insert into public.notification_events (id, event_type, related_entity_type, related_entity_id, recipient_id, recipient_role, channel, template_key, payload, status, scheduled_for) values
  ('c9000000-0000-4000-8000-000000000001', 'class_reminder', 'class', 'c6000000-0000-4000-8000-000000000005', 'c1000000-0000-4000-8000-000000000004', 'student', 'email', 'class_reminder_email', '{}'::jsonb, 'pending', now() + interval '1 day');

commit;
