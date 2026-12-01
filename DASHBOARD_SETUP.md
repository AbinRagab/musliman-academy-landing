# Musliman Academy Dashboard Setup

## Environment

Create `.env` in the project root:

```bash
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=your-public-anon-key
```

Only the anon key belongs in the Vite frontend. Do not expose the Supabase service role key in local frontend env files, Vercel frontend env vars, or client code.

## Database Setup

For a fresh database, run `supabase/schema.sql` first, then `supabase/seed.sql`, then every migration in timestamp order:

```text
20260724_leads_crm_pipeline.sql
20260724_public_lead_types.sql
20260726_private_storage_uploads.sql
20260726_z_homework_upload_rls_fix.sql
20260729_notifications_compliance.sql
20260809_programs_read_policies.sql
20260809_student_assignment_update_policy.sql
20260809_teacher_assigned_class_updates.sql
20260809_teacher_assignment_linking_fix.sql
20260809_teacher_operational_ids.sql
20260810_class_schedules.sql
20260816_marketing_attribution_fields.sql
20260823095000_reconcile_dashboard_prerequisites.sql
20260823100000_dashboard_data_contract_cleanup.sql
20260823105000_class_status_live.sql
20260823110000_class_lifecycle_engine.sql
```

`schema.sql` is the baseline schema. Migrations are additive fixes and must not be skipped on an existing project.

## Existing Production Reconciliation

The current production Supabase database was found to be partially migrated: the base schema and `20260816_marketing_attribution_fields.sql` are already present, but Supabase migration history only records `20260816 marketing_attribution_fields` and several dashboard prerequisite objects are missing.

Do not replay all historical migrations against that production database. Instead, run the reconciliation migration first, then Phase 1:

```text
20260823095000_reconcile_dashboard_prerequisites.sql
20260823100000_dashboard_data_contract_cleanup.sql
20260823105000_class_status_live.sql
20260823110000_class_lifecycle_engine.sql
```

The reconciliation migration restores missing dashboard prerequisites without reapplying the 20260816 marketing attribution columns. It creates or reconciles lead CRM support objects, notification/compliance tables, `class_schedules`, `public.current_teacher_id()`, operational teacher-id foreign keys, indexes, triggers, and RLS policies required before Phase 1.

The reconciliation migration may abort intentionally if it finds ambiguous teacher mappings, unmappable teacher references, duplicate teacher profile links, duplicate notification keys, duplicate teacher check-ins, or duplicate teacher warning keys. Clean those records manually before retrying.

## Latest Phase 1 Migration

`20260823100000_dashboard_data_contract_cleanup.sql` adds:

- `profiles.timezone` and `profiles.preferred_contact_method`.
- Optional `payment_packages`.
- `payments.package_id`, `sessions_included`, `sessions_remaining`, `receipt_url`, and `receipt_file_path`.
- Unique constraints to prevent duplicate attendance and duplicate class/student/teacher evaluations.
- RLS cleanup so teacher operational tables use `public.current_teacher_id()`.

If the unique constraints fail because duplicate rows already exist, clean duplicate attendance/evaluation records and rerun the migration.

## Class Lifecycle Engine

Run `20260823105000_class_status_live.sql` before `20260823110000_class_lifecycle_engine.sql`.

The lifecycle migration adds:

- `classes.schedule_id` linking concrete class occurrences to recurring `class_schedules`.
- `classes_schedule_date_unique` to prevent duplicate materialized occurrences.
- `public.materialize_scheduled_classes(from_date, to_date)` for idempotent rolling class generation.
- `public.replace_student_class_schedules(...)` for atomic schedule replacement with teacher/student overlap validation.
- `public.update_teacher_class_lifecycle(...)` so Ready/Join/Start/End updates check-ins and class status together.
- `homework_assignments` so assigning homework is separate from student `homework_submissions`.
- `20260823120000_admin_operations_completion.sql` adds admin review/follow-up state, atomic trial conversion, one-off class reschedule/cancel RPCs, `academy_settings`, `payment_session_usage`, teacher profile fields, and a local notification-cycle cron function.

Recurring schedules remain the source of timetable rules. Attendance, reports, homework, evaluations, and teacher check-ins must use concrete `classes.id` rows.

## Payment Session Consumption

Since the Academy Operations migrations, this rule is the default of the configurable `academy_operations_policy.student_package` and is applied automatically and idempotently whenever an outcome or attendance changes (see Academy Operations); `public.record_payment_session_usage(class_id)` runs the same sync. The original rule:

- Consumes one paid session for completed/present, completed/late, completed/absent, or `student_absent` class outcomes.
- Does not consume a paid session for `cancelled`, `teacher_absent`, `rescheduled`, `excused`, or `cancelled` attendance.
- Writes one row to `payment_session_usage` with `unique(payment_id, class_id)` so the same class cannot decrement a package twice.
- Decrements `payments.sessions_remaining` only after the usage ledger insert succeeds.

## Teacher IDs

Use these ids consistently:

- Auth/account identity: `profiles.id`.
- Operational teacher records: `teachers.id`.
- Operational references must store `teachers.id`: `students.assigned_teacher_id`, `classes.teacher_id`, `attendance.teacher_id`, `evaluations.teacher_id`, and `free_trials.teacher_id`.
- `class_schedules.teacher_profile_id` intentionally stores `profiles.id` for the current recurring schedule architecture.

Frontend code should resolve ids through `teachersService` / `teacherOperationsService`, not by guessing.

## Storage Buckets

Private upload migrations configure these buckets/policies where available:

- `homework-submissions`
- `class-materials`
- `payment-documents`
- `teacher-documents`
- `profile-images`

TODO: Historical storage RLS still needs a dedicated audit. This Phase 1 patch does not change storage policies.

## RLS Expectations

- Admin roles manage academy operational data.
- Teachers access assigned students, classes, trials, attendance, evaluations, homework, and check-ins through operational `teachers.id`.
- Students access only their own student records, classes, attendance, evaluations, payments, messages, homework, and notifications.
- Do not use service role credentials from frontend code to bypass RLS.

## Edge Functions

Deploy the account creation and public lead functions:

```bash
npx supabase functions deploy create-user
npx supabase functions deploy submit-lead
npx supabase functions deploy teacher-compliance-check
npx supabase functions deploy process-scheduled-notifications
npx supabase functions deploy send-notification
npx supabase functions deploy send-test-notification
npx supabase functions deploy notification-provider-status
```

Supabase provides reserved runtime values such as `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions. Do not add service role keys to the Vite app.

Required Edge Function secrets by name only:

- `RESEND_API_KEY` or `SENDGRID_API_KEY` or SMTP variables such as `SMTP_HOST`
- `WHATSAPP_TOKEN`
- `WHATSAPP_PHONE_NUMBER_ID`

`notification-provider-status` returns only `{ emailConfigured, whatsappConfigured }`.

## Cron and Realtime

- Apply migrations in timestamp order. Do not run remote migrations from the frontend project.
- Enable Supabase Realtime for `public.in_app_notifications` so the topbar bell updates without refresh.
- The latest migration attempts to schedule `public.run_dashboard_notification_cycle()` every 5 minutes via `pg_cron` when the extension is available. If Supabase does not allow the migration to create the extension/job, configure the same 5-minute job manually in the Supabase dashboard.
- To process provider-backed email/WhatsApp events, schedule `teacher-compliance-check` or `process-scheduled-notifications` every 5 minutes in Supabase Scheduled Functions.

## Academy Operations (lead to paid teacher statement)

Migrations `20261201090000` to `20261201130000` add the student operations workflow: booking a trial from a lead, invitations and reminders, guest Join, trial report and family decision, enrollment, attendance and package usage, teacher rates, monthly statements and the operations board. Teacher Training is untouched (it keeps its own tables, emails and worker).

### Where staff find each action

| Who | Where | What |
|---|---|---|
| Admissions, admins | Leads CRM, lead drawer, "Trial and Enrollment" | Learner/guardian email, Book Free Trial (teacher with specialization and load, program, date, time, time zone, duration, link, preparation notes), trial stage (scheduled, invitation, joined, report, decision), Open Session, Copy Guest Link, Send Invitation, Record Decision, Enroll, Rebook after a no-show |
| Admissions, admins | Trial Classes | Open Session, Record Decision, Enroll (same form and operation as the CRM), reschedule and teacher change (same occurrence) |
| Everyone with an admin area | Operations (`/dashboard/admin/operations`) | Each role sees its own lists: new and unassigned leads, upcoming trials, failed emails (Retry), trials without email, trials awaiting feedback, families awaiting a decision, no-shows to rebook, enrollment setup incomplete, past sessions without outcome, overdue reports, missing links, payments due, low balances, sessions needing a package decision, missing rates, hours awaiting review, statements awaiting approval or payment |
| Staff | Session page (`/dashboard/admin/sessions/:id`) | One occurrence end to end: times in the session, teacher and viewer zones; invitation, Join clicks, attendance, completion and payable minutes kept as separate facts; emails with Retry; history (who, when, why, previous time); package usage; earnings (finance only); Reschedule, Reassign Teacher, Add/Change Link, Copy Guest Link, Cancel (who cancelled), Record/Correct Outcome (reason required) |
| Academic admins | Teachers -> "Profile, Metrics and Pay" (`/dashboard/admin/teachers/:id`) | HR profile, availability, agreed hours per week, monthly metrics (students, scheduled/completed/payable hours, trials held/enrolled/declined/pending/no-shows, conversion rate with its denominator) |
| Finance, admins | Teacher Pay (`/dashboard/admin/payroll`) | Statements by month (rows, adjustments, totals per currency, Send for Review, Approve, Record Payment, Add Adjustment), Pay Rates (with effective dates), Policies, Data Review (admins: reconciliation report) |
| Teachers | My Sessions, dashboard home, Hours & Earnings | Today's sessions, assigned trials, Join, Record Outcome, class report (student-visible vs internal), trial report, monthly hours and own statement (read-only) |
| Students and guardians | Dashboard home | Per child (switcher for siblings): next session in their zone, teacher, Join, recent changes, latest summary and homework, remaining sessions, next payment due |
| Guests (no account) | `/dashboard/join/<token>` from the invitation | Session details and a Join button. Opening or previewing the page records nothing |

### Design notes

- `classes.id` identifies every occurrence (regular or trial). `free_trials.class_id` links a trial's assessment to its occurrence one to one. `classes.starts_at` (UTC) is derived from the local date, time and IANA zone, so daylight-saving changes are handled by Postgres. `free_trials.timezone` keeps the learner's zone; emails show each recipient's own zone.
- Booking (`book_trial_session`) is one transaction: it locks the lead, takes a per-teacher advisory lock, checks overlaps, and creates the occurrence, trial, guest link, activity entry and emails together. The same booking key returns the same booking (double click, retry after timeout); another key for a lead with an upcoming trial is `TRIAL_ALREADY_BOOKED`.
- Reschedule, cancel, teacher change and link change update the same row, bump `classes.version`, write `class_occurrence_events` (previous values, actor, reason), cancel unsent reminders of older versions and queue new ones. Delivered sessions cannot be moved or reassigned.
- Copying a guest link is not recorded as delivery; only emails have a delivery status.
- Join: `join_class_session` (teacher or linked learner) and `guest_join_session` (token) check the window and link, record at most one `session_join_events` row per participant per minute, and return the link. A join click is never attendance or minutes.
- Teachers can no longer edit time, status or minutes of a class, or any trial column, directly; they use `record_session_outcome`, `submit_class_report` and `submit_trial_feedback`. Internal notes live in `class_internal_notes` (existing `classes.teacher_notes` were moved there).
- Enrollment (`enroll_learner`) is the only path for both entry points (`convert_trial_to_student` delegates to it). It locks the lead and returns the existing student on retry. It writes the student (adult with own details, or child with a guardian shared by email), real `class_schedules` and materialized classes for 8 weeks, and an optional `payments` row. The permanent teacher defaults to the trial teacher; the trial keeps the teacher who delivered it.
- Package usage: one active deduction per class (`payment_session_usage`, reversible with who/when/why). Teacher pay: one `teacher_earning_entries` row per class for the teacher who delivered it, `amount = round(payable_minutes x hourly_rate / 60, 2)` per session (half away from zero), totals per currency, rate effective on the session date. Approved and paid statements are frozen; later changes become `correction` adjustments on the teacher's next open statement. Missing rates and undecided policies flag rows (never zero) and block approval.
- Sessions before the cut-over date (`academy_settings.academy_operations_cutover`, set to the day the migration runs) are never priced or deducted automatically.

### Business settings to decide before live use

Edit them in Teacher Pay -> Policies (administrators). Until a rule is chosen, affected rows are flagged for finance.

| Setting | Default shipped | Effect |
|---|---|---|
| Trial held: teacher pay | not decided | Trials show "policy needed" in statements |
| Trial no-show: teacher pay | not decided | Same |
| Student absent: teacher pay | not decided | Same |
| Student late cancellation: teacher pay | not decided | Same |
| Student late cancellation: package | not decided | Session marked "review required" for finance |
| Student absent: package | uses one session | From the earlier documented rule (Payment Session Consumption) |
| Completed class: teacher pay | minutes taught | Can be "scheduled minutes" instead |
| Reminders | 24 h and 1 h before, learner and teacher | Minutes before start, comma separated |
| Join window | opens 15 min before, closes 15 min after the end | |

### Edge Functions and secrets

`process-scheduled-notifications` now also runs the academy email worker (claim, final authorization, send, record) when `ACADEMY_EMAIL_DELIVERY` is `enabled` or `allowlist`. `create-user` accepts `link_student_id` to give an enrolled learner (and siblings sharing the guardian) an account without creating another student record.

| Secret | Used for |
|---|---|
| `ACADEMY_EMAIL_DELIVERY` | `enabled`: send to everyone. `allowlist`: send only to `ACADEMY_EMAIL_ALLOWLIST` (staff test mode). Anything else (default): send nothing; emails stay queued |
| `ACADEMY_EMAIL_ALLOWLIST` | Comma-separated staff addresses, used only with `allowlist`. With no valid address, nothing is sent |
| `ACADEMY_DASHBOARD_ORIGIN` | https origin for guest links and the teacher dashboard link (falls back to `TRAINING_DASHBOARD_ORIGIN`, then `https://www.muslimanacademy.com`) |
| `ACADEMY_SUPPORT_EMAIL` | Reply-to and help address (falls back to `TRAINING_SUPPORT_EMAIL`) |
| `EMAIL_API_KEY`, `EMAIL_FROM`, `EMAIL_PROVIDER_URL` | The existing email provider settings |

**Worker schedule (required before any academy email can go out).** The academy worker runs only when `process-scheduled-notifications` is invoked, and nothing in this repository schedules it; whether production has a schedule is unknown. Invoke it with the service role key every minute (recommended; one schedule serves the academy and training workers), and never less often than every 5 minutes: a reminder more than 30 minutes past its send time is dropped rather than sent late, and the 1-hour reminder is only as punctual as the schedule. Use the `pg_cron` + `pg_net` example under Training email notifications -> Scheduler (service role key in Vault) or a Supabase scheduled function. The existing `pg_cron` jobs (`musliman-dashboard-notification-cycle`, `musliman-process-scheduled-notifications`) only run the SQL processor, which skips academy emails.

### Staging email procedure (staff mailbox only)

`ACADEMY_EMAIL_DELIVERY=allowlist` is the staff-only test path. The database claims only emails whose current recipient address is in `ACADEMY_EMAIL_ALLOWLIST`; every other academy email stays `pending` with no attempt used, and the worker refuses to send to any other address even if one were claimed. Customer delivery stays off.

1. Set `EMAIL_API_KEY`, `EMAIL_FROM` (a verified sender), `ACADEMY_DASHBOARD_ORIGIN` (the staging dashboard origin), `ACADEMY_EMAIL_DELIVERY=allowlist` and `ACADEMY_EMAIL_ALLOWLIST=<staff mailbox>`.
2. In the CRM, create a test lead and save the staff mailbox as its email. Book a trial at least 2 hours ahead with a real Zoom/Meet/Teams participant link.
3. Invoke `process-scheduled-notifications` once with the service role key. The response shows `academy.mode = "allowlist"` and `sent = 1`; the session page shows the invitation as `sent`. Open the email: details, local time with zone, and a link to `/dashboard/join/<token>` that shows the session and a closed Join button until 15 minutes before the start.
4. Reschedule the test trial and invoke the worker again: the change notice arrives. The teacher's notice goes out only if the teacher's address is also on the allowlist.
5. Confirm nothing reached customers: run the backlog query below; customer rows are still `pending` with `attempt_count = 0`.
6. Before `enabled`, decide what to do with that backlog (next section). Then set `ACADEMY_EMAIL_DELIVERY=enabled`.

### Queued emails when delivery is switched on

Emails are queued at booking, rescheduling and enrollment whether delivery is on or not, and nothing expires them on a timer. At the first run in `enabled` mode, the worker claims every due email and rechecks each one immediately before sending:

| Queued email | Sent at the first enabled run? |
|---|---|
| Session cancelled (any email) | No: cancelled when the session was cancelled, and rechecked at claim |
| Session over (start + duration passed) | No: cancelled (`Session is over.`) |
| Session rescheduled after the email was queued | Reminders and change notices for the old version: no (`Session details changed...`). The invitation: yes, re-rendered with the current time |
| Reminder, session already started | No: cancelled |
| Reminder more than 30 minutes past its send time | No: cancelled (`Reminder is no longer timely...`) |
| Reminder still due within 30 minutes of its time | Yes |
| Invitation for a trial that has not ended | **Yes, even if days late and even if staff already sent the guest link by WhatsApp.** Includes trials already in progress |
| Change notice for the current version, session not over | **Yes, even if late** |
| Recipient email removed or invalid | No: cancelled at claim |
| Failed after all attempts | No: stays `failed` until staff press Retry |

Business decision before `enabled`: whether a late invitation or change notice is acceptable. There is no bulk cancel in the dashboard; review the backlog first (read-only, in the Supabase SQL editor with project access):

```sql
select e.event_type, e.recipient_role, e.status, e.scheduled_for, e.attempt_count, c.starts_at, c.status as session_status,
       public.academy_notification_invalid_reason(e) as would_be_cancelled_because
from public.notification_events e join public.classes c on c.id = e.related_entity_id
where e.event_type like 'academy.%' and e.status in ('pending', 'processing')
order by coalesce(e.scheduled_for, e.created_at);
```

### Admissions: a lead with no email

The public form does not collect an email (unchanged here because of the lead-hardening work). For such a lead:

| Step | Where | Status shown |
|---|---|---|
| Book the trial | Leads CRM -> lead drawer -> Trial and Enrollment -> Book Free Trial | No invitation is queued. Trial card: `Invitation: No email on file`. Session page: Invitation `no email`, and "No email on file: copy the guest link and send it manually." Operations: listed under "Trials without an email" |
| Send the link by WhatsApp | Copy Guest Link on the trial card in the lead drawer, or on the session page (Operations -> Trials without an email -> learner) | The copied link opens `/dashboard/join/<token>` for that session only. The status stays `No email on file`: the dashboard does not record that a link was sent manually. When the learner presses Join, the trial card shows `Learner pressed Join: Yes` and the session page lists the click |
| Add an email later | Lead drawer -> "Learner or guardian email (for invitations)" -> Save | Status changes to `Invitation not sent`, and a Send Invitation button appears on the trial card and the session page. Adding an email does not send anything by itself |
| Send the invitation | Send Invitation | `Invitation queued` until a worker run with delivery on (or the address on the allowlist), then `Invitation sent`, or `Invitation failed` with the provider error and Retry (session page and Operations) |
| At enrollment | Enroll form: guardian email (child) or student email (adult) | Saved on the guardian/student record, and copied to the lead if the lead had none. Used for the student's later reminders and dashboard account |


### Local verification

```bash
# Database (disposable local stack, see Local database tests): 132 academy checks with the rest.
TEST_DB_CONTAINER=supabase_db_<folder> npm run test:db -- --apply-migrations

# End to end through the real functions, with emails captured locally (never sent):
node scripts/local-email-capture.mjs --port 8787 --out ../<folder>/captured-emails --mailpit http://127.0.0.1:54324
# In the local project folder: copy supabase/functions there, then
#   npx supabase functions serve --env-file functions.env
# with EMAIL_API_KEY=local, EMAIL_FROM="Musliman Academy <academy@localhost.test>",
# EMAIL_PROVIDER_URL=http://host.docker.internal:8787/emails, ACADEMY_EMAIL_DELIVERY=enabled
LOCAL_SUPABASE_URL=http://127.0.0.1:54321 LOCAL_SUPABASE_ANON_KEY=<local> LOCAL_SUPABASE_SERVICE_ROLE_KEY=<local> \
  CAPTURE_DIR=../<folder>/captured-emails npm run test:academy-e2e
```

### Rollout (staging first; production needs a separate decision)

1. Back up, or confirm point-in-time recovery. Apply the five migrations in order on staging (`20261201090000` runs on its own session; the replay tool does this). They depend on the Teacher Training migrations of this branch being applied first.
2. Read the result of the `do $$` blocks: if `free_trials_one_conversion_per_lead` or `payment_session_usage_one_active_per_class` were skipped (a notice says so), clean the duplicates listed by `select public.academy_reconciliation_report();` and create the index by rerunning that block.
3. Deploy the dashboard build together with the migrations (teacher actions and the CRM call the new RPCs; the older `reschedule_class_occurrence`/`cancel_class_occurrence` keep working and delegate to the new ones).
4. Deploy `process-scheduled-notifications` and `create-user`. Set the secrets above with `ACADEMY_EMAIL_DELIVERY` unset (off), and schedule the worker (see Worker schedule).
5. Choose the business settings (table above) and enter teacher rates with effective dates (legacy `teachers.hourly_rate` values are listed in Data Review; they are not used automatically because their currency and dates are unknown).
6. Review Data Review: legacy trials without a calendar session, unlinked trial-like classes, duplicate students per lead, superseded "rescheduled" occurrences, unknown time zones.
7. Verify on staging with real accounts (admissions, academic manager, finance, two teachers, a guardian with two children, an adult learner). Test email with `ACADEMY_EMAIL_DELIVERY=allowlist` as in Staging email procedure, review the queued backlog, then decide on `enabled`.

### Rollback

The new tables (`guardians`, `class_occurrence_events`, `class_internal_notes`, `session_guest_links`, `session_join_events`, `teacher_pay_rates`, `teacher_earning_entries`, `teacher_pay_statements`, `teacher_pay_adjustments`) can be exported and dropped before real use. New columns are nullable or defaulted and can stay. Restoring the earlier behaviour of `replace_student_class_schedules`, `convert_trial_to_student`, `record_payment_session_usage`, `update_teacher_class_lifecycle`, `reschedule_class_occurrence`, `cancel_class_occurrence`, `set_academy_setting` and `process_scheduled_notification_events` means re-running their definitions from the earlier migrations, and rolling back the dashboard build first. Internal notes moved to `class_internal_notes` can be copied back to `classes.teacher_notes`. The `cancelled` trial status cannot be removed from the enum; leave it unused.

## Local Validation

Run:

```bash
npm install
npm test
npm run typecheck
npm run lint
npm run build
```

Then sign in at:

```text
http://localhost:5173/dashboard/login
```

Role redirects:

- `super_admin`, `admin`, `admissions`, `academic_manager`, `viewer` -> `/dashboard/admin`
- `finance` -> `/dashboard/admin/payments`
- `teacher` -> `/dashboard/teacher`
- `student` -> `/dashboard/student`

## Data Validation Checklist

- Create or confirm a `profiles` row for each auth user.
- Confirm teacher users have a linked `teachers.profile_id`.
- Confirm student assignments store `teachers.id`, not `profiles.id`.
- Confirm recurring schedules store `class_schedules.teacher_profile_id`.
- Confirm student dashboard sections show real data, empty states, or errors without mock fallback data.
- Confirm payments use `payments` plus optional `payment_packages`, not a nonexistent `packages` table.
- Confirm messages use `messages` for direct communication and `in_app_notifications` for system alerts.
