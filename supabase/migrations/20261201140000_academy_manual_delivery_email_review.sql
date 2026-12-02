-- Academy operations, step 6: manual (WhatsApp) delivery tracking and a
-- reviewable first email rollout.
--
-- * Staff copy the guest link and send it themselves; the application never
--   sends WhatsApp messages. "Mark invitation sent via WhatsApp" records who,
--   when, and which version of the session (time, zone, duration) was shared.
--   Repeating it for the same version returns the same record.
-- * Manual delivery is reported separately from email delivery. After a
--   reschedule the earlier record stays in history and the session shows that
--   the updated time still has to be shared.
-- * Administrators review queued academy emails before customer delivery is
--   enabled, and can dismiss a stale invitation or change notice. Reminders
--   cannot be dismissed here, so a current reminder is never affected.
-- Requires 20261201130000_academy_dashboards_reconciliation.sql.

create table if not exists public.session_manual_deliveries (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes(id) on delete cascade,
  channel text not null default 'whatsapp' check (channel in ('whatsapp')),
  class_version integer not null,
  shared_starts_at timestamptz not null,
  shared_timezone text not null,
  shared_duration_minutes integer not null,
  note text check (note is null or length(note) <= 500),
  recorded_by uuid references public.profiles(id) on delete set null,
  recorded_at timestamptz not null default now(),
  constraint session_manual_deliveries_once_per_version unique (class_id, channel, class_version)
);
create index if not exists session_manual_deliveries_class_idx on public.session_manual_deliveries(class_id, recorded_at);

drop trigger if exists session_manual_deliveries_append_only on public.session_manual_deliveries;
create trigger session_manual_deliveries_append_only before update or delete on public.session_manual_deliveries
  for each row execute function public.academy_append_only();

alter table public.session_manual_deliveries enable row level security;
revoke insert, update, delete on public.session_manual_deliveries from anon, authenticated;
drop policy if exists "Operations staff read manual deliveries" on public.session_manual_deliveries;
create policy "Operations staff read manual deliveries" on public.session_manual_deliveries
  for select to authenticated using (public.academy_can_view_operations());

-- not_shared | shared_current | needs_update | cancelled_after_share
-- "shared_current": a record exists for the session's current start, zone and duration.
create or replace function public.academy_manual_delivery_status(p_class_id uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when not exists (select 1 from public.session_manual_deliveries d where d.class_id = c.id) then 'not_shared'
    when c.status = 'cancelled' then 'cancelled_after_share'
    when exists (
      select 1 from public.session_manual_deliveries d
      where d.class_id = c.id and d.shared_starts_at = c.starts_at
        and d.shared_duration_minutes = coalesce(c.duration_minutes, 30)
        and d.shared_timezone = public.academy_learner_timezone(c.id)
    ) then 'shared_current'
    else 'needs_update'
  end
  from public.classes c where c.id = p_class_id;
$$;

create or replace function public.academy_manual_deliveries_json(p_class_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id, 'channel', d.channel, 'class_version', d.class_version,
    'shared_starts_at', d.shared_starts_at, 'shared_timezone', d.shared_timezone, 'shared_duration_minutes', d.shared_duration_minutes,
    'note', d.note, 'recorded_at', d.recorded_at, 'recorded_by', (select full_name from public.profiles where id = d.recorded_by)
  ) order by d.recorded_at), '[]'::jsonb)
  from public.session_manual_deliveries d where d.class_id = p_class_id;
$$;

create or replace function public.mark_session_shared_manually(p_class_id uuid, p_note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_class public.classes%rowtype;
  v_delivery public.session_manual_deliveries%rowtype;
  v_created boolean := false;
  v_zone text;
begin
  -- Lock the occurrence so a concurrent reschedule cannot slip between the
  -- version read here and the record written.
  select * into v_class from public.classes where id = p_class_id for update;
  perform public.academy_assert_can_change_session(v_class);
  if v_class.status not in ('scheduled', 'rescheduled', 'live') then
    raise exception 'Only upcoming sessions can be marked as shared.' using errcode = 'P0001';
  end if;
  v_zone := public.academy_learner_timezone(v_class.id);

  insert into public.session_manual_deliveries (class_id, channel, class_version, shared_starts_at, shared_timezone, shared_duration_minutes, note, recorded_by)
  values (v_class.id, 'whatsapp', v_class.version, v_class.starts_at, v_zone, coalesce(v_class.duration_minutes, 30),
    nullif(btrim(coalesce(p_note, '')), ''), auth.uid())
  on conflict on constraint session_manual_deliveries_once_per_version do nothing
  returning * into v_delivery;

  if v_delivery.id is not null then
    v_created := true;
    -- The guest link the staff member copied must exist.
    perform public.academy_ensure_guest_link(v_class.id);
    perform public.academy_log_class_event(v_class.id, 'shared_via_whatsapp', null,
      jsonb_build_object('version', v_class.version, 'starts_at', v_class.starts_at, 'timezone', v_zone), p_note);
    perform public.academy_lead_log(v_class.lead_id, 'invitation_shared_whatsapp',
      format('Invitation sent via WhatsApp for %s (%s).', to_char(v_class.starts_at at time zone v_zone, 'YYYY-MM-DD HH24:MI'), v_zone),
      null, v_class.version::text);
  else
    select * into v_delivery from public.session_manual_deliveries
    where class_id = v_class.id and channel = 'whatsapp' and class_version = v_class.version;
  end if;

  return jsonb_build_object(
    'id', v_delivery.id, 'created', v_created, 'class_version', v_delivery.class_version,
    'recorded_at', v_delivery.recorded_at, 'manual_status', public.academy_manual_delivery_status(v_class.id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Email backlog review (before customer delivery is enabled)
-- ---------------------------------------------------------------------------

create or replace function public.list_academy_email_backlog(p_limit integer default 500)
returns table (
  event_id uuid,
  event_type text,
  category text,
  status text,
  recipient_role text,
  recipient_email text,
  learner_name text,
  class_id uuid,
  session_type text,
  session_status text,
  session_starts_at timestamptz,
  learner_timezone text,
  queued_at timestamptz,
  age_minutes integer,
  scheduled_for timestamptz,
  attempt_count integer,
  event_version integer,
  current_version integer,
  version_is_current boolean,
  whatsapp_status text,
  whatsapp_shared_current_version boolean,
  would_be_cancelled_because text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if not public.academy_has_role(array['super_admin', 'admin']) then
    raise exception 'Only administrators review the email backlog.' using errcode = '42501';
  end if;
  return query
    select e.id, e.event_type,
      case e.event_type when 'academy.trial_invitation' then 'invitation' when 'academy.session_rescheduled' then 'change_notice' else 'reminder' end,
      e.status, e.recipient_role, public.academy_event_recipient_email(e),
      (select learner_name from public.academy_learner_contact(c.id)),
      c.id, c.session_type, c.status::text, c.starts_at, public.academy_learner_timezone(c.id),
      e.created_at, (extract(epoch from (now() - e.created_at)) / 60)::integer, e.scheduled_for, e.attempt_count,
      e.session_version, c.version,
      e.event_type = 'academy.trial_invitation' or coalesce(e.session_version, 0) = c.version,
      public.academy_manual_delivery_status(c.id),
      exists (select 1 from public.session_manual_deliveries d where d.class_id = c.id and d.class_version = c.version),
      public.academy_notification_invalid_reason(e)
    from public.notification_events e
    join public.classes c on c.id = e.related_entity_id
    where e.event_type like 'academy.%' and e.status in ('pending', 'processing')
    order by coalesce(e.scheduled_for, e.created_at), e.created_at
    limit greatest(1, least(coalesce(p_limit, 500), 2000));
end;
$$;

-- Resolve one stale invitation or change notice. Reminders are refused, and
-- only this one event changes, so current reminders are never affected.
create or replace function public.dismiss_academy_email(p_event_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_event public.notification_events;
  v_actor text;
begin
  if not public.academy_has_role(array['super_admin', 'admin']) then
    raise exception 'Only administrators dismiss queued emails.' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required.' using errcode = '22023';
  end if;
  select * into v_event from public.notification_events where id = p_event_id and event_type like 'academy.%' for update;
  if v_event.id is null then
    raise exception 'Email not found.' using errcode = 'P0002';
  end if;
  if v_event.event_type not in ('academy.trial_invitation', 'academy.session_rescheduled') then
    raise exception 'Only invitations and change notices can be dismissed; reminders follow the session schedule.' using errcode = 'P0001';
  end if;
  if v_event.status = 'cancelled' then
    return jsonb_build_object('event_id', v_event.id, 'status', 'cancelled', 'changed', false);
  end if;
  if v_event.status not in ('pending', 'processing') or v_event.send_authorized_at is not null then
    raise exception 'This email is % and can no longer be dismissed.', case when v_event.send_authorized_at is not null then 'being sent' else v_event.status end
      using errcode = 'P0001';
  end if;

  select full_name into v_actor from public.profiles where id = auth.uid();
  perform set_config('musliman.academy_notifications', 'on', true);
  update public.notification_events
  set status = 'cancelled', cancelled_at = now(),
      cancel_reason = left(format('Dismissed by %s: %s', coalesce(v_actor, 'administrator'), btrim(p_reason)), 500),
      claimed_by = null, claimed_at = null, lease_expires_at = null
  where id = v_event.id;
  perform set_config('musliman.academy_notifications', '', true);
  perform public.academy_log_class_event(v_event.related_entity_id, 'email_dismissed',
    jsonb_build_object('event_id', v_event.id, 'event_type', v_event.event_type, 'queued_at', v_event.created_at), null, p_reason);
  return jsonb_build_object('event_id', v_event.id, 'status', 'cancelled', 'changed', true);
end;
$$;

revoke all on function public.academy_manual_delivery_status(uuid) from public, anon, authenticated;
revoke all on function public.academy_manual_deliveries_json(uuid) from public, anon, authenticated;
revoke all on function public.mark_session_shared_manually(uuid, text) from public, anon;
grant execute on function public.mark_session_shared_manually(uuid, text) to authenticated;
revoke all on function public.list_academy_email_backlog(integer) from public, anon;
grant execute on function public.list_academy_email_backlog(integer) to authenticated;
revoke all on function public.dismiss_academy_email(uuid, text) from public, anon;
grant execute on function public.dismiss_academy_email(uuid, text) to authenticated;

comment on table public.session_manual_deliveries is 'Staff-recorded manual delivery (WhatsApp) of a session invitation, per session version. The application never sends WhatsApp messages.';
