-- LOCAL TEST DATABASES ONLY. Applied by `npm run test:db -- --apply-migrations`
-- before schema.sql. Never run against staging or production.
--
-- Older Supabase projects, including the academy's, grant the API roles full
-- table privileges on new tables in `public`; row level security then decides
-- what each user sees. The dashboard depends on this (for example, users read
-- and update `profiles` through the `authenticated` role). Newer local images
-- grant only TRUNCATE, REFERENCES, TRIGGER and MAINTAIN by default, which would
-- make every API request fail with "permission denied" and hide what RLS and
-- the triggers actually do. This restores the older defaults so local tests
-- exercise the same layers as the hosted project.

alter default privileges for role postgres in schema public
  grant select, insert, update, delete, truncate, references, trigger on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant usage, select, update on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant execute on functions to anon, authenticated, service_role;
