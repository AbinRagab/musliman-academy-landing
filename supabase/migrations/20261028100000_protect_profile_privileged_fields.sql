-- Profile privilege-escalation protection (SECURITY_REVIEW.md #1).
--
-- "Users can update their own profile" allows an authenticated user to update
-- every column of their own row, including role and status. A student could
-- therefore promote themselves with a direct API call:
--   update profiles set role = 'super_admin' where id = auth.uid();
-- The UI never offers this, but RLS only checks which row is changed, not which
-- columns.
--
-- Column privileges cannot close this on their own: administrators manage roles
-- and status through the same `authenticated` API role (accountsService.ts).
-- The trigger below therefore decides from trusted database context who may
-- change the protected columns, on every write path, including security
-- definer functions called by an end user.

create or replace function public.protect_profile_privileged_fields()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_request_role text := nullif(auth.role(), '');
  v_caller_id uuid := auth.uid();
  v_caller public.profiles%rowtype;
begin
  -- Trusted backend contexts:
  -- * service_role requests (Edge Functions such as create-user and
  --   teacher-compliance-check);
  -- * direct database sessions without an API request (migrations, pg_cron
  --   running run_dashboard_notification_cycle, the SQL editor).
  -- Every PostgREST request carries JWT claims, so end users never reach the
  -- second case.
  if v_request_role = 'service_role' or (v_request_role is null and v_caller_id is null) then
    return new;
  end if;

  if tg_op = 'UPDATE'
    and new.id is not distinct from old.id
    and new.role is not distinct from old.role
    and new.status is not distinct from old.status
    and new.email is not distinct from old.email then
    return new;
  end if;

  -- The caller's own row is always readable ("Users can view their own profile").
  select * into v_caller from public.profiles where id = v_caller_id;

  if v_caller.id is null
    or v_caller.status <> 'active'
    or v_caller.role not in ('super_admin', 'admin') then
    raise exception 'Only active administrators can change profile role, status, email or id.'
      using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' and new.id is distinct from old.id then
    raise exception 'Profile ids cannot be changed.' using errcode = '42501';
  end if;

  -- Super Admin accounts are managed only by Super Admins (the dashboard never
  -- offers these changes to Admins either).
  if v_caller.role <> 'super_admin'
    and (new.role = 'super_admin' or (tg_op = 'UPDATE' and old.role = 'super_admin')) then
    raise exception 'Only a Super Admin can grant or change Super Admin access.'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function public.protect_profile_privileged_fields() from public, anon, authenticated;

drop trigger if exists profiles_protect_privileged_fields on public.profiles;
create trigger profiles_protect_privileged_fields
  before insert or update on public.profiles
  for each row execute function public.protect_profile_privileged_fields();

-- Anonymous visitors never write profiles.
revoke insert, update, delete, truncate on public.profiles from anon;
-- TRUNCATE bypasses RLS and is never used by the dashboard.
revoke truncate on public.profiles from authenticated;
