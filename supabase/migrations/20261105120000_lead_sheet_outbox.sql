-- Website leads: one atomic, idempotent write and a durable outbox for the Google Sheet relay.
-- PROTOTYPE, NOT APPROVED FOR PRODUCTION. Applied only to disposable local databases.
--
-- submit_website_lead() stores the lead, its "created" activity row and an outbox row in one
-- transaction, keyed by a submission key, so a retried or concurrent copy of the same submission
-- returns the first lead instead of creating another (across every edge worker, unlike the P1
-- in-memory cache). Sheet delivery happens later from the outbox, with leases and backoff.
-- Every function here is for the service role only: EXECUTE is revoked from PUBLIC, anon and
-- authenticated, and the table has RLS with no policies. Supabase's default privileges would also
-- give anon and authenticated ALL on the new table, view and identity sequence; all of that is
-- revoked, and service_role keeps only what the Edge Functions use.
--
-- Not applied with `supabase db push`: production records its migrations by hand (see
-- SECURITY-AUDIT-PHASE-2.md), so this file runs once with psql, then gets its own ledger row.

create table if not exists public.lead_sheet_outbox (
  id bigint generated always as identity primary key,
  lead_id uuid not null unique references public.leads(id) on delete cascade,
  submission_key text not null unique check (length(submission_key) between 1 and 200),
  request_id text not null check (length(request_id) between 1 and 100),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'processing', 'delivered', 'failed')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_by text,
  locked_until timestamptz,
  sheet_result text check (sheet_result in ('appended', 'duplicate')),
  -- 'pending': the Sheet row exists but its email state is unknown (the relay stopped mid-send), so
  -- it is not resent automatically; the health check reports it for manual follow-up.
  email_result text check (email_result in ('sent', 'failed', 'skipped', 'pending')),
  last_error text,
  created_at timestamptz not null default now(),
  delivered_at timestamptz
);

create index if not exists lead_sheet_outbox_due_idx
  on public.lead_sheet_outbox (next_attempt_at)
  where status in ('pending', 'processing');

alter table public.lead_sheet_outbox enable row level security;
revoke all on public.lead_sheet_outbox from public, anon, authenticated, service_role;
grant select, insert, update on public.lead_sheet_outbox to service_role;
-- Identity inserts need no sequence privilege, so nobody but the owner keeps any. Deleting a lead
-- still removes its outbox row: the cascade runs with the table owner's rights.
revoke all on sequence public.lead_sheet_outbox_id_seq from public, anon, authenticated, service_role;

-- Stores one website lead atomically. Returns the lead id and whether this call was a replay.
create or replace function public.submit_website_lead(
  p_submission_key text,
  p_request_id text,
  p_lead jsonb,
  p_activity_description text,
  p_sheet_payload jsonb
)
returns table (lead_id uuid, replayed boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_lead_id uuid;
begin
  -- Serializes copies of the same submission; different submissions never wait on each other.
  perform pg_advisory_xact_lock(hashtextextended('submit_website_lead:' || p_submission_key, 0));

  select o.lead_id into v_lead_id from public.lead_sheet_outbox o where o.submission_key = p_submission_key;
  if found then
    return query select v_lead_id, true;
    return;
  end if;

  -- Explicit column list: the caller cannot set status, priority, assignment or any other CRM field.
  -- jsonb_to_record() parses only the keys named below; any other key in p_lead is ignored.
  insert into public.leads (
    full_name, whatsapp, country, student_age, program_id, program_name, preferred_time, message, source,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term, campaign_id, adset_id, ad_id,
    campaign_name, adset_name, ad_name, landing_page, referrer, fbclid,
    form_type, lead_type, status, lead_priority
  )
  select
    r.full_name, r.whatsapp, r.country, r.student_age, r.program_id, r.program_name, r.preferred_time, r.message, 'website',
    r.utm_source, r.utm_medium, r.utm_campaign, r.utm_content, r.utm_term, r.campaign_id, r.adset_id, r.ad_id,
    r.campaign_name, r.adset_name, r.ad_name, r.landing_page, r.referrer, r.fbclid,
    r.form_type, r.lead_type, 'new', 'normal'
  from jsonb_to_record(p_lead) as r(
    full_name text, whatsapp text, country text, student_age text, program_id uuid, program_name text,
    preferred_time text, message text,
    utm_source text, utm_medium text, utm_campaign text, utm_content text, utm_term text, campaign_id text,
    adset_id text, ad_id text, campaign_name text, adset_name text, ad_name text, landing_page text,
    referrer text, fbclid text, form_type text, lead_type text
  )
  returning id into v_lead_id;

  insert into public.lead_activity_logs (lead_id, action_type, description, new_value)
  values (v_lead_id, 'created', p_activity_description, 'new');

  insert into public.lead_sheet_outbox (lead_id, submission_key, request_id, payload)
  values (
    v_lead_id,
    p_submission_key,
    p_request_id,
    p_sheet_payload || jsonb_build_object('lead_id', v_lead_id, 'request_id', p_request_id)
  );

  return query select v_lead_id, false;
end;
$$;

-- Leases up to p_limit due rows (pending and due, or processing with an expired lease).
create or replace function public.claim_lead_sheet_outbox(p_worker text, p_limit integer, p_lease_seconds integer)
returns setof public.lead_sheet_outbox
language sql
security invoker
set search_path = public
as $$
  update public.lead_sheet_outbox o
  set status = 'processing',
      locked_by = p_worker,
      locked_until = now() + make_interval(secs => greatest(p_lease_seconds, 10)),
      attempts = o.attempts + 1
  where o.id in (
    select c.id
    from public.lead_sheet_outbox c
    where (c.status = 'pending' and c.next_attempt_at <= now())
       or (c.status = 'processing' and c.locked_until < now())
    order by c.next_attempt_at, c.id
    limit greatest(least(p_limit, 50), 1)
    for update skip locked
  )
  returning o.*;
$$;

-- Marks a leased row delivered. False when the lease was lost to another worker.
create or replace function public.complete_lead_sheet_outbox(p_id bigint, p_worker text, p_sheet_result text, p_email_result text)
returns boolean
language sql
security invoker
set search_path = public
as $$
  with done as (
    update public.lead_sheet_outbox
    set status = 'delivered', delivered_at = now(), sheet_result = p_sheet_result, email_result = p_email_result,
        last_error = null, locked_by = null, locked_until = null
    where id = p_id and status = 'processing' and locked_by = p_worker
    returning 1
  )
  select exists (select 1 from done);
$$;

-- Releases a leased row for a later retry with exponential backoff (1, 2, 4 ... minutes, at most
-- 6 hours), or marks it failed when permanent or after 12 attempts. Returns the new status.
create or replace function public.fail_lead_sheet_outbox(p_id bigint, p_worker text, p_error text, p_permanent boolean)
returns text
language sql
security invoker
set search_path = public
as $$
  with next_state as (
    update public.lead_sheet_outbox
    set status = case when p_permanent or attempts >= 12 then 'failed' else 'pending' end,
        next_attempt_at = now() + least(interval '1 minute' * power(2, greatest(attempts - 1, 0)), interval '6 hours'),
        last_error = left(coalesce(p_error, 'unknown error'), 300),
        locked_by = null,
        locked_until = null
    where id = p_id and status = 'processing' and locked_by = p_worker
    returning status
  )
  select coalesce((select status from next_state), 'lease_lost');
$$;

-- Counts only, for the scheduler's health check and alerts; no lead data.
create or replace function public.lead_sheet_outbox_health()
returns table (
  pending integer, due integer, processing integer, failed integer, oldest_pending_seconds integer,
  email_failed_24h integer, email_unknown integer, delivered_24h integer
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    count(*) filter (where status = 'pending')::integer,
    count(*) filter (where status = 'pending' and next_attempt_at <= now())::integer,
    count(*) filter (where status = 'processing')::integer,
    count(*) filter (where status = 'failed')::integer,
    coalesce(extract(epoch from now() - min(created_at) filter (where status in ('pending', 'processing')))::integer, 0),
    count(*) filter (where email_result = 'failed' and delivered_at > now() - interval '24 hours')::integer,
    count(*) filter (where email_result = 'pending')::integer,
    count(*) filter (where status = 'delivered' and delivered_at > now() - interval '24 hours')::integer
  from public.lead_sheet_outbox;
$$;

revoke execute on function public.submit_website_lead(text, text, jsonb, text, jsonb) from public, anon, authenticated;
revoke execute on function public.claim_lead_sheet_outbox(text, integer, integer) from public, anon, authenticated;
revoke execute on function public.complete_lead_sheet_outbox(bigint, text, text, text) from public, anon, authenticated;
revoke execute on function public.fail_lead_sheet_outbox(bigint, text, text, boolean) from public, anon, authenticated;
grant execute on function public.submit_website_lead(text, text, jsonb, text, jsonb) to service_role;
grant execute on function public.claim_lead_sheet_outbox(text, integer, integer) to service_role;
grant execute on function public.complete_lead_sheet_outbox(bigint, text, text, text) to service_role;
grant execute on function public.fail_lead_sheet_outbox(bigint, text, text, boolean) to service_role;
revoke execute on function public.lead_sheet_outbox_health() from public, anon, authenticated;
grant execute on function public.lead_sheet_outbox_health() to service_role;

-- Reconciliation for operations (read-only): website leads whose Sheet delivery is not done.
create or replace view public.lead_sheet_reconciliation
with (security_invoker = true)
as
select l.id as lead_id, l.created_at, l.form_type, o.request_id, o.status, o.attempts, o.next_attempt_at,
       o.sheet_result, o.email_result, o.last_error,
       case
         when o.id is null then 'no_outbox_row'
         when o.status = 'failed' then 'failed'
         when o.status <> 'delivered' then 'in_progress'
         else 'delivered'
       end as reconciliation_state
from public.leads l
left join public.lead_sheet_outbox o on o.lead_id = l.id
where l.source = 'website';

revoke all on public.lead_sheet_reconciliation from public, anon, authenticated, service_role;
grant select on public.lead_sheet_reconciliation to service_role;
