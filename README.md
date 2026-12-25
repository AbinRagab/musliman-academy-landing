# Musliman Academy Platform

Musliman Academy Platform is a single React and Vite application for the academy's public website and authenticated portals. The project now includes the multilingual landing website, Admin Dashboard, Teacher Portal, Student Portal, Supabase authentication, database integrations, storage-aware workflows, migrations, and Edge Functions.

The repository intentionally remains one application. Public URLs and dashboard routes are preserved while the source tree is organized by product area.

## Product areas

- Public multilingual landing website with RTL support, program content, testimonials, FAQs, WhatsApp entry points, and lead capture.
- Admin Dashboard for CRM leads, accounts and roles, students, teachers, classes, scheduling, attendance, payments, compliance, reports, and settings.
- Teacher Portal for assigned students, schedules, classes, attendance, evaluations, reports, messages, profile, and settings.
- Student Portal for dashboard overview, schedule, classes, free trial flow, attendance, homework, progress, messages, payments, profile, and settings.
- Supabase-backed authentication and role-based access control for admin, teacher, and student experiences.

## Supported languages

The public website supports English, Arabic, Spanish, German, Italian, Urdu, and Turkish. RTL behavior is preserved for RTL languages through the existing i18n setup.

## Architecture

```text
src/
  app/          Application shell, top-level routes, and providers
  landing/      Public website code, landing data, and lead services
  dashboard/    Auth, admin, teacher, student, shared dashboard components, layouts, services, styles
  shared/       Reusable UI primitives shared across product areas
  i18n/         Translation setup and resources
  lib/          Supabase client and external integration clients
  main.tsx      Vite entrypoint
```

Dashboard routes are lazy-loaded from the main app shell so the public landing page does not load the full dashboard bundle on first render.

## Environment variables

Create a local `.env` file with the required public Supabase values. Do not commit real credentials.

```bash
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
# Optional: Cloudflare Turnstile site key for the booking form. Leave unset to render no widget.
# Locally, use Cloudflare's test key 1x00000000000000000000AA (always passes).
VITE_TURNSTILE_SITE_KEY=
```

The Next.js public site (`apps/public-site`) reads the same values as `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `NEXT_PUBLIC_TURNSTILE_SITE_KEY`. Set the production Turnstile site key in each Vercel project's Production environment only, never in a committed file.

Supabase Edge Functions may require additional server-side secrets configured in Supabase, not in the frontend repository. `submit-lead` reads `LEAD_BOT_CHECK` (`off`, `monitor` or `enforce`; default `off`), `LEAD_ALLOWED_HOSTS` (exact hostnames, comma-separated), `TURNSTILE_SECRET_KEY`, `LEAD_TURNSTILE_ACTION` (default `submit_lead`) and, for local tests only, `LEAD_TURNSTILE_ALLOW_TESTING_KEYS=true`.

Two further `submit-lead` secrets are **required**:

- `LEAD_ALLOWED_ORIGINS`: the exact browser origins allowed to submit, comma-separated, with no paths or wildcards (production: `https://www.muslimanacademy.com,https://muslimanacademy.com`). Requests from any other origin, or with no `Origin`, are refused with 403 before anything is stored or sent. If the setting is missing or invalid, every submission is refused. This is a browser-context guard, not authentication; scripted submissions are handled by `LEAD_BOT_CHECK=enforce`.
- `LEAD_ENVIRONMENT`: `production`, `staging` or `local`. The Meta Conversions API runs only where it is `production`. The Sheet relay runs in production, or elsewhere only with `LEAD_SHEET_RELAY_ALLOW_NON_PRODUCTION=true` and that environment's own relay secrets. If the setting is unset or unknown, both stay off.

Without `LEAD_ALLOWED_HOSTS`, the hosts of `LEAD_ALLOWED_ORIGINS` are used for Turnstile and `event_source_url`. A Meta event is sent only when its `event_source_url` is on the request's own origin.

## Local setup

```bash
npm ci
npm run dev
```

## Quality commands

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run format:check
```

Use `npm run format` to apply Prettier formatting.

## Supabase setup

Use the files under `supabase/` for database schema, migrations, policies, and Edge Functions. The frontend expects the existing Supabase tables, RLS policies, and function names to remain compatible.

Current architecture work does not change the database schema or RLS policies.

## Deployment

Build the Vite app with:

```bash
npm run build
```

Deploy the generated `dist/` output to the existing hosting target. Configure `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in the deployment environment. Supabase Edge Function secrets should be configured in Supabase.

## Security considerations

Known security findings are documented in `SECURITY_REVIEW.md`. Current priorities include tightening profile update policies, adding abuse protection to the public lead endpoint, validating homework ownership in RLS policies, and turning the base Supabase schema into a complete initial migration.

Recommended repository display name: `musliman-academy-platform`. The remote repository name has not been changed.
