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

Since the Academy Operations migrations, this rule is the default of the configurable `academy_operations_policy.student_package` and is applied automatically and idempotently whenever an outcome or attendance changes (see Academy Operations). `public.record_payment_session_usage(class_id)` keeps production's version: only server code may call it, and it runs `try_record_payment_session_usage`. The original rule:

- Consumes one paid session for completed/present, completed/late, completed/absent, or `student_absent` class outcomes.
- Does not consume a paid session for `cancelled`, `teacher_absent`, `rescheduled`, `excused`, or `cancelled` attendance.
- Keeps one row per class in `payment_session_usage` (`unique(class_id)`, as in production). A reversal marks that row reversed and restores the session; a re-application clears the mark and uses the session again. Each actual reversal or re-application writes exactly one row to `payment_session_usage_adjustments`; repeating a request changes nothing.
- Re-applies only to the original package. When that package has no session left, the result is `blocked`: no balance changes, no second usage row and no ledger entry (production's rule; charging another package would need a separate decision).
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

Deploy the account creation and notification functions:

```bash
npx supabase functions deploy create-user
npx supabase functions deploy teacher-compliance-check
npx supabase functions deploy process-scheduled-notifications
npx supabase functions deploy send-notification
npx supabase functions deploy send-test-notification
npx supabase functions deploy notification-provider-status
```

**`submit-lead`** is the hardened version (validation, idempotency, approved origins, production-only integrations). It writes through `submit_website_lead()` from migration `20261105120000_lead_sheet_outbox.sql`, so apply that migration first. Set its secrets **before** deploying, or every submission is refused:

| Secret | Value |
|---|---|
| `LEAD_ALLOWED_ORIGINS` | Exact origins that may submit, comma-separated, https only (`http://localhost`/`127.0.0.1` allowed outside production). Missing or invalid: every submission gets a 500. Production: `https://www.muslimanacademy.com,https://muslimanacademy.com` |
| `LEAD_ENVIRONMENT` | `production`, `staging` or `local`. Meta CAPI and the Sheet relay run only in `production`; unset turns both off |

Deploy it only as part of a reviewed release, and check an unapproved origin gets 403 afterwards.

Callers: `process-scheduled-notifications` and `send-notification` accept only the project's service role or secret key (a scheduler, `pg_net`, or another function); the anon key and user sessions get 403. Projects with the new API keys give functions an `sb_secret_` key, while a scheduler may hold the legacy service-role JWT: the secret keys are compared directly, and a JWT claiming `service_role` is accepted only after Auth confirms it. `teacher-compliance-check` accepts the service role key or an active `super_admin`, `admin` or `academic_manager` session. `send-notification` takes the recipient only from database records (the recipient's profile, or for a student class message that class's student record), never from the event payload.

When `ACADEMY_EMAIL_DELIVERY=allowlist`, every email from these functions, academy or not, goes only to `ACADEMY_EMAIL_ALLOWLIST`, and no WhatsApp message is sent. The provider helpers enforce this as well as the callers.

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

Migrations `20261201085000` to `20261201150000` add the student operations workflow: booking a trial from a lead, invitations and reminders, guest Join, trial report and family decision, enrollment, attendance and package usage, teacher rates, monthly statements and the operations board. It ships on its own from origin/main; Teacher Training is a separate product (see Release order with Teacher Training).

### Where staff find each action

| Who | Where | What |
|---|---|---|
| Admissions, admins | Leads CRM, lead drawer, "Trial and Enrollment" | Learner/guardian email, Book Free Trial (teacher with specialization and load, program, date, time, time zone, duration, link, preparation notes), trial stage (scheduled, email invitation, WhatsApp delivery, joined, report, decision), Open Session, Copy Guest Link, Mark invitation sent via WhatsApp, Send Invitation, Record Decision, Enroll, Rebook after a no-show |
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
- Copying a guest link records nothing. Staff record a manual WhatsApp delivery separately (`mark_session_shared_manually`, one record per session version in `session_manual_deliveries`); email and WhatsApp delivery are reported separately.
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

`process-scheduled-notifications` runs the academy email worker (claim, final authorization, send, record) when `ACADEMY_EMAIL_DELIVERY` is `enabled` or `allowlist`; its legacy loop and `send-notification` never touch academy emails. `create-user` accepts `link_student_id` to give an enrolled learner (and siblings sharing the guardian) an account without creating another student record. `_shared/providers.ts` gained HTML, reply-to and idempotency-key support and provider error classification (`_shared/emailDelivery.ts`).

| Secret | Used for |
|---|---|
| `ACADEMY_EMAIL_DELIVERY` | `enabled`: send to everyone. `allowlist`: send only to `ACADEMY_EMAIL_ALLOWLIST` (staff test mode). Anything else (default): send nothing; emails stay queued |
| `ACADEMY_EMAIL_ALLOWLIST` | Comma-separated staff addresses, used only with `allowlist`. With no valid address, nothing is sent |
| `ACADEMY_DASHBOARD_ORIGIN` | https origin for guest links and the teacher dashboard link (default `https://www.muslimanacademy.com`) |
| `ACADEMY_SUPPORT_EMAIL` | Reply-to and help address (default `musliman.link@gmail.com`) |
| `EMAIL_API_KEY`, `EMAIL_FROM`, `EMAIL_PROVIDER_URL` | The existing email provider settings (`EMAIL_FROM` must be a verified sender) |

### Worker schedule (required before any academy email can go out)

The academy worker runs only when `process-scheduled-notifications` is invoked, and nothing in this repository schedules it; whether production has a schedule is unknown. Requirement: invoke it with the service role key **every minute** (recommended) and **never less often than every 5 minutes**. A reminder more than 30 minutes past its send time is dropped rather than sent late, and the 1-hour reminder is only as punctual as the schedule. Overlapping runs are safe (claims skip locked rows; a lease and a final authorization prevent double sends).

Use a Supabase scheduled function (Dashboard, Edge Functions, Schedules), or `pg_cron` with `pg_net` and the service role key kept in Vault:

```sql
-- Example only: run in the target project after review, never from this repository.
select cron.schedule('musliman-academy-email-worker', '* * * * *', $job$
  select net.http_post(
    url := 'https://<project-ref>.supabase.co/functions/v1/process-scheduled-notifications',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key'),
      'Content-Type', 'application/json'),
    body := '{}'::jsonb);
$job$);
```

The existing `pg_cron` jobs (`musliman-dashboard-notification-cycle`, `musliman-process-scheduled-notifications`) only run the SQL processor, which skips academy emails. The function refuses any caller that does not present the service role key, and a run only processes emails that are already due.

### Staging email procedure (staff mailbox only)

`ACADEMY_EMAIL_DELIVERY=allowlist` is the staff-only test path. The database claims only emails whose current recipient address is in `ACADEMY_EMAIL_ALLOWLIST`; every other academy email stays `pending` with no attempt used, and the worker refuses to send to any other address even if one were claimed. Customer delivery stays off. **Keep staging and the first production rollout in `allowlist` mode until the resend policy below is decided.**

1. Set `EMAIL_API_KEY`, `EMAIL_FROM` (a verified sender), `ACADEMY_DASHBOARD_ORIGIN` (the staging dashboard origin), `ACADEMY_EMAIL_DELIVERY=allowlist` and `ACADEMY_EMAIL_ALLOWLIST=<staff mailbox>`.
2. In the CRM, create a test lead and save the staff mailbox as its email. Book a trial at least 2 hours ahead with a real Zoom/Meet/Teams participant link.
3. Invoke `process-scheduled-notifications` once with the service role key. The response shows `academy.mode = "allowlist"` and `sent = 1`; the session page shows the email invitation as `sent`. Open the email: details, local time with zone, and a link to `/dashboard/join/<token>` that shows the session and a closed Join button until 15 minutes before the start.
4. Reschedule the test trial and invoke the worker again: the change notice arrives. The teacher's notice goes out only if the teacher's address is also on the allowlist.
5. Confirm nothing reached customers: Operations -> Email backlog review lists customer emails still queued (`attempt_count` stays 0).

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
| **Invitation for a trial that has not ended** | **Yes, even if days late and even if staff already sent the guest link by WhatsApp.** Includes trials already in progress |
| **Change notice for the current version, session not over** | **Yes, even if late** |
| Recipient email removed or invalid | No: cancelled at claim |
| Failed after all attempts | No: stays `failed` until staff press Retry |

### Email backlog review and resolving stale items

Operations -> **Email backlog review** (super admins and admins; RPC `list_academy_email_backlog`) lists every queued academy email with: email type and recipient, learner, session time in the learner's zone and session status, how long ago it was queued, the version it was queued for and the session's current version (`outdated` when they differ), the WhatsApp status and whether the **current** version was shared via WhatsApp, and whether it would be sent or cancelled if the worker ran now (and why). Reminders are hidden unless "Show reminders too" is ticked.

To resolve a stale item, an administrator presses **Dismiss** on that row and gives a reason (RPC `dismiss_academy_email`). It cancels only that one email, records the administrator and reason on it (`cancel_reason`) and in the session history (`email_dismissed`). Only invitations and change notices can be dismissed; reminders are refused, so a current reminder is never affected. An email already handed to the provider cannot be dismissed.

**Resend policy for Ahmed to choose** (applies to the two bold rows above; the system does not decide it):

| Option | What the operator does before switching to `enabled` |
|---|---|
| A. Send everything still valid | Nothing; the worker sends late invitations and change notices with the current details |
| B. Do not duplicate WhatsApp | Dismiss invitations and change notices whose row shows the current version shared via WhatsApp; send the rest |
| C. Send only recent items | Dismiss invitations and change notices queued more than N hours ago (N chosen by Ahmed); send the rest |
| D. Send nothing from the backlog | Dismiss every queued invitation and change notice; only new bookings and changes send |

### Admissions: a lead with no email

The public form does not collect an email (unchanged because of the lead-hardening work). Email and WhatsApp delivery are tracked and shown separately. The application never sends WhatsApp messages; staff send the link themselves and record it.

| Step | Where | Status shown |
|---|---|---|
| Book the trial | Leads CRM -> lead drawer -> Trial and Enrollment -> Book Free Trial | No email is queued. Trial card: `Email invitation: No email on file` and `WhatsApp: not recorded`. Operations: "Trials without an email" |
| Send the link by WhatsApp | **Copy Guest Link** (trial card or session page), paste it into WhatsApp | Copying records nothing. The link opens `/dashboard/join/<token>` for that session only |
| Record it | **Mark invitation sent via WhatsApp** (trial card or session page) | `WhatsApp: current time shared`, with who, when and the time and zone that were shared. Stored with the session version; pressing it again for the same version returns the same record. Email status stays `No email on file` |
| Session rescheduled | (automatic) | The earlier record stays in the session's WhatsApp history. `WhatsApp: updated time not shared yet`, a warning on the trial card and session page, and Operations -> "Time changes to share on WhatsApp" (now vs was). Send the new time and press Mark again: a second record for the new version |
| Session cancelled after sharing | (automatic) | `WhatsApp: tell the family it was cancelled`, listed under "Time changes to share on WhatsApp" until the original time passes |
| Learner joins | Guest page Join | Trial card `Learner pressed Join: Yes`; session page Join clicks |
| Add an email later | Lead drawer -> "Learner or guardian email (for invitations)" -> Save | `Email invitation: Invitation not sent` and a Send Invitation button. Adding an email sends nothing by itself |
| Send the email | Send Invitation | `Invitation queued` until a worker run (in `allowlist` mode only staff addresses), then `Invitation sent`, or `Invitation failed` with Retry |

### Local verification

All of these run against a disposable local Supabase stack (`npx supabase start` in a folder outside the repository; the scripts only use `docker exec` or localhost URLs and refuse anything else). If `storage-api` does not start under Docker Desktop on Windows, start without it and apply the Storage service's own schema migrations first.

```bash
npm run check:migration-plan                      # plan matches the migration files
npm run test:migration-replay -- --container supabase_db_<folder> --confirm-disposable supabase_db_<folder> --manifest ../replay.json
TEST_DB_CONTAINER=supabase_db_<folder> npm run test:db          # 154 academy checks
TEST_DB_CONTAINER=supabase_db_<folder> npm run test:academy-upgrade   # fresh database: origin/main schema + existing records, then the academy migrations

# End to end through the real functions, emails captured locally (never sent):
npm run email:capture -- --port 8787 --out ../<folder>/captured-emails --mailpit http://127.0.0.1:54324
#   in the local project folder: copy supabase/functions there, then
#   npx supabase functions serve --env-file functions.env
#   (EMAIL_API_KEY=local, EMAIL_FROM="Musliman Academy <academy@localhost.test>",
#    EMAIL_PROVIDER_URL=http://host.docker.internal:8787/emails, ACADEMY_EMAIL_DELIVERY=enabled,
#    LEAD_ENVIRONMENT=local, LEAD_ALLOWED_ORIGINS=http://localhost)
LOCAL_SUPABASE_URL=http://127.0.0.1:54321 LOCAL_SUPABASE_ANON_KEY=<local> LOCAL_SUPABASE_SERVICE_ROLE_KEY=<local> \
  CAPTURE_DIR=../<folder>/captured-emails npm run test:academy-e2e
```

After adding or changing a migration, regenerate the plan with `node scripts/replay-migrations.mjs --print-plan > supabase/migration-plan.json` and review the diff.

### Release order with Teacher Training

This branch ships without Teacher Training. If Teacher Training is merged later:

- Its notifications migration (`20261028130000`) adds the same queue columns and dedupe index with `if not exists` (no conflict), but it redefines `process_scheduled_notification_events()` without the `academy.%` exclusion. Because its timestamp is earlier, a database that already has Academy would get that older definition. Add a migration timestamped after both that redefines `process_scheduled_notification_events()` skipping both `training.%` and `academy.%` (the definition in `20261201100000_academy_sessions_core.sql`).
- `supabase/migration-plan.json`, `scripts/replay-migrations.mjs` (verification lists), `package.json` scripts, `_shared/providers.ts` (`ProviderError` import: Training uses `trainingWorker.ts`, this branch `emailDelivery.ts`), `process-scheduled-notifications/index.ts` (both workers), `DashboardRoutes.tsx`, `Sidebar.tsx`, `accessControl.ts`, `vercel.json` and the Arabic dictionary will conflict textually; keep both sides and regenerate the plan.
- The lead-hardening branch adds `20261105120000_lead_sheet_outbox.sql`; whichever merges second regenerates the plan.

### Rollout (staging first; production needs a separate decision)

1. Back up, or confirm point-in-time recovery. Apply the eight migrations in order (`20261201090000` runs in its own session; the replay tool shows the mode). They need only what is already on origin/main. `20261201085000` adds production's package ledger objects only where they are missing, and `20261201150000` keeps production's behaviour on top of Academy (see Production compatibility).
2. Read the notices of the `do $$` blocks: if `free_trials_one_conversion_per_lead` or `payment_session_usage_one_active_per_class` were skipped, clean the duplicates listed by `select public.academy_reconciliation_report();` and create the index by rerunning that block.
3. Deploy the dashboard build together with the migrations (teacher actions and the CRM call the new RPCs; the older `reschedule_class_occurrence`/`cancel_class_occurrence` keep working and delegate to the new ones).
4. Deploy `process-scheduled-notifications`, `send-notification` and `create-user` (`submit-lead` only with its secrets and migration; see Edge Functions). Set the secrets with `ACADEMY_EMAIL_DELIVERY` unset (off), then schedule the worker.
5. Choose the business settings and enter teacher rates with effective dates (legacy `teachers.hourly_rate` values are listed in Data Review; they are not used automatically because their currency and dates are unknown).
6. Review Data Review: legacy trials without a calendar session, unlinked trial-like classes, duplicate students per lead, superseded "rescheduled" occurrences, unknown time zones.
7. Verify with real accounts, test email in `allowlist` mode as above, review the backlog, apply the resend policy Ahmed chose, and only then consider `enabled`.

### Production compatibility

Production was changed directly in the past (no source in the repository). The export of 2026-12-02 is the baseline; `20261201150000_academy_production_compat.sql` keeps:

- **Package corrections:** production's one-row-per-class ledger, each real reversal or re-application recorded once, and `blocked` (no change) when the original package is used up.
- **`process_scheduled_notification_events`:** production's in-app processor (row locks with `skip locked`, in-app only, due events only, delivered with or without a recipient), plus the Academy/Training exclusion. Email and WhatsApp events are never touched by it.
- **Roles:** reschedule and cancel from the classes page by `super_admin`, `admin`, `academic_manager`; trial conversion by `super_admin`, `admin`, `admissions`; schedule replacement by active `super_admin`, `admin`, `academic_manager` accounts.
- **Class lifecycle:** live or completed classes cannot be rescheduled or cancelled from the classes page; teacher check-in refuses cancelled and teacher-absent classes and needs a signed-in teacher; completing still calls production's package function and returns `paymentSessionUsage`.
- **`run_teacher_compliance_check`:** fixed (it failed with "cannot cast type record to classes" whenever a class was due, which stopped the whole SQL notification cycle).

`20261201085000_academy_production_baseline.sql` creates the ledger table, the one-row-per-class rule, `try_record_payment_session_usage`, `reconcile_payment_session_usage` and the role helpers only where they are missing. The role helpers are reconstructed until production's exact definitions are exported.

Owner decisions (2026-12-02):

- **Replacing a schedule** cancels its superseded future classes (`cancellation_kind = academy`, reason "Recurring schedule replaced.", recorded in the class history) and cancels their pending Academy and legacy reminders. Their guest links show "cancelled" and cannot join. The replacement classes are ordinary scheduled classes.
- **An outcome correction whose re-application is blocked** (original package used up) saves the corrected outcome, changes no balance and writes no ledger entry, also on retries. The outcome dialog says so, the session shows the package as `blocked`, and Operations lists it under "Sessions needing a package decision". Charging another package would need a separate decision. Teacher completion through check-in keeps production's behaviour.
- **Live sessions** cannot be cancelled from either the Classes page or the Sessions page; the server refuses both.
- **Legacy reminders** (teacher 10-minute, student 1-hour from the compliance check) skip Academy sessions: trials, and classes Academy has queued its own emails for. Other classes keep them. Check-in rows and missed-check-in warnings are unchanged. This applies to newly created events only; events already queued are not changed.

### Rollback

The new tables (`guardians`, `class_occurrence_events`, `class_internal_notes`, `session_guest_links`, `session_join_events`, `session_manual_deliveries`, `teacher_pay_rates`, `teacher_earning_entries`, `teacher_pay_statements`, `teacher_pay_adjustments`) can be exported and dropped before real use. New columns are nullable or defaulted and can stay. Restoring the earlier behaviour of `replace_student_class_schedules`, `convert_trial_to_student`, `record_payment_session_usage`, `update_teacher_class_lifecycle`, `reschedule_class_occurrence`, `cancel_class_occurrence`, `set_academy_setting` and `process_scheduled_notification_events` means re-running their definitions from the earlier migrations, and rolling back the dashboard build first. Internal notes moved to `class_internal_notes` can be copied back to `classes.teacher_notes`. The `cancelled` trial status cannot be removed from the enum; leave it unused.

## Timetable, Availability and Qualified-Teacher Booking

Migration `20261204100000_academy_timetable_availability.sql` adds the weekly timetable, teacher hours, learner
availability and program/language matching. It changes no existing appointment: every class and every legacy
trial stays visible on the timetable, even for a teacher with no hours or qualifications yet.

### Preparation mode, then enforced rules

The migration installs **preparation mode**. Nothing is blocked by missing teacher data, so bookings keep working
from the moment the migration is applied, with the current dashboard and with the new one:

- Teacher hours and program/teaching-language qualifications are recorded and shown, but do not block a booking.
  The booking flow lists **confirmed matches** first, then a labelled **manual choice** for teachers whose setup is
  incomplete, naming exactly what is missing. A time typed in by staff is checked against both calendars and is
  never shown as a confirmed free slot; the summary repeats what is unconfirmed and needs an explicit tick.
- Teacher and learner **double-booking is refused in both modes**.
- Sidebar → **Timetable** → *Scheduling rules* lists the active teachers who still need a time zone, hours or a
  qualification, and the upcoming appointments whose teacher would not satisfy the rules.

An **administrator** (super admin or admin) switches to **enforced** from that panel when the data is ready. With
open items the switch needs an explicit confirmation. Switching back to preparation is always allowed; neither
switch changes teacher setup, appointments or guest links, and every change is logged
(`academy_scheduling_mode_history`). The same switch exists as `set_scheduling_mode` for the release kit.

The migration file can be applied again to a database that already has an earlier revision of it (staging): it
upgrades the functions in place and enters preparation mode.

### Minimum setup before the rules are enforced

Once the rules are enforced, new bookings (free trials, regular sessions, weekly schedules, enrollment schedules,
reschedules and teacher reassignments) are refused by the database until the chosen teacher has all of the
following. Existing bookings are not affected.

1. **Teacher time zone and weekly hours** — entered when the teacher is added (see *Adding a teacher* below), or
   later on the teacher record → *Teaching setup* → **Edit teaching setup**. Several windows per day are allowed.
   Until this is saved the teacher shows "Availability not configured" and cannot be booked or have a session moved.
2. **Programs and teaching languages** — same form. Tick each program the teacher teaches, then each language of
   instruction for that program. Nothing is inferred from the free-text specialization or spoken-languages fields.
3. **Teaching language on the learner** — asked in the booking flow if missing (lead or student record).
4. Optional: **learner availability** (lead drawer, student record, or the first booking step). Without it,
   offered times are labelled "Learner availability unconfirmed".

Roles: academic administrators (super admin, admin, academic manager) maintain teacher hours and qualifications;
admissions books trials; academic administrators book regular sessions and weekly schedules. Teachers and
students only see their own appointments on the timetable.

### Adding a teacher

Migration `20261205100000_academy_teacher_onboarding.sql` adds `save_teacher_setup` (time zone, weekly hours and
program–language qualifications saved in one transaction, with the same validation as before) and tells the
booking flow what a non-matching teacher *is* qualified for. It changes no table, teacher or appointment.

Staff add a teacher in one flow: Dashboard → **Add Teacher**, Teachers → **Add Teacher**, or Accounts & Roles →
**Create Account** with the role *Teacher* (which continues to the same form; other roles are created as before).
Only super admins and admins create accounts.

1. **Account and profile** — name, email, phone, temporary password, status. The deployed `create-user` function
   creates the login, the profile and the linked teacher record together (all or nothing).
2. **Programs and teaching languages** — each program with its own languages, shown as
   "Quran Reading — Arabic, English".
3. **Weekly availability** — the teacher's time zone (required for hours) and one or more windows per day in the
   teacher's local time; a day without windows is a day off. Overlapping or reversed windows are flagged at once.
   Date-specific time off and extra windows are added on the teacher record afterwards.
4. **Review** — everything together. The normal button is **Create teacher and complete setup**. If details are
   genuinely missing, **Save with incomplete setup** needs an explicit tick and names what is missing; such a
   teacher stays on Timetable → *Scheduling rules* and is never shown as a confirmed match.

If the account is created but the setup save fails, the form shows what is actually saved and offers **Retry
saving setup** on the same teacher. If an earlier attempt created the account but the answer was lost, a retry
reports the existing teacher and offers to save the setup onto it. Neither creates a second account.

The teacher record's **Teaching setup** card shows the same summary and opens the same form (**Edit teaching
setup**) for academic administrators. Changes apply to the next booking search at once; existing appointments are
kept and any that no longer fit are listed under "Bookings that need attention".

In the booking flow, teachers whose records are complete but who are not set up for the requested program and
language are listed separately ("Not qualified for … in …", with what they do teach) and cannot be picked; a
qualified teacher with no shared time this week says so ("try another week"). The labelled manual choice in
preparation mode remains for teachers whose setup is incomplete.

### Where staff find it

| Screen | What it does |
| --- | --- |
| Sidebar → **Timetable** | Academy-wide week (Sunday–Saturday) with filters for teacher, learner or trial lead, program, type and status; academy, teacher, learner or device time; agenda by day on small screens. |
| CRM lead → **Book Free Trial** | Learner → program and teaching language → qualified teacher → date and time → summary → confirm. |
| Students → **Book Session** / **Set Schedule** | The same flow for one regular session or a weekly schedule (every occurrence in the chosen range is checked first; nothing is saved if one date conflicts). |
| Session details → **Reschedule** | The same slot picker; the session does not block itself. |
| Dashboard / Teachers → **Add Teacher** | Account, programs and teaching languages, weekly hours and review in one flow. |
| Teacher record | *Teaching setup* summary and **Edit teaching setup** (same form), one-date changes (day off, shortened day, extra window), and bookings that need attention after a change. |

### Rules enforced on the server

- Slot search and every booking entry point call the same functions (`academy_teacher_available_ranges`,
  `academy_find_slot_conflict`). A trigger on `classes` applies the conflict rule to any other write too.
- Teacher hours are evaluated in the teacher's named zone and sessions as instants, so daylight-saving changes
  keep the teacher's local hours. The whole session must fit; back-to-back sessions are allowed.
- Bookings are serialized per teacher and per learner (advisory locks): of two simultaneous requests for the
  same time only one succeeds. A lead's trial keeps blocking the same learner after enrollment.
- The rolling schedule extension (`materialize_scheduled_classes`, run by dashboard page loads) never
  double-books: an occurrence whose time is taken is skipped and listed on the Timetable page under
  "Weekly classes that could not be generated".
- Booking past times stays possible on the server (recording a trial that already happened); the slot picker
  only offers future times.

### Tests

```bash
TEST_DB_CONTAINER=supabase_db_<project> npm run test:db        # includes supabase/tests/timetable_availability.sql
# On a local stack (synthetic @demo.test people; localhost only):
LOCAL_SUPABASE_URL=http://127.0.0.1:<port> LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... npm run test:timetable-api
# With the dashboard dev server pointed at the same stack (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY):
DASHBOARD_URL=http://127.0.0.1:5199 SCREENSHOT_DIR=<outside the repo> npm run test:timetable-browser
# Teacher onboarding (also needs `supabase functions serve` for create-user):
DASHBOARD_URL=http://127.0.0.1:5199 SCREENSHOT_DIR=<outside the repo> npm run test:teacher-onboarding-browser
```

Run `npm run test:db` on a fresh database before the other two: the Academy Operations checks count every queued
invitation in the database.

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
