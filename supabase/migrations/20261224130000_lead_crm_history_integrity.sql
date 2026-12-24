-- Phase 4B follow-up: the timeline entries of the new contact and duplicate actions
-- cannot be imitated, edited or deleted through the API.
--
-- record_lead_contact(), mark_lead_duplicate() and unmark_lead_duplicate() write the
-- authoritative, append-only records (lead_contact_attempts, lead_duplicate_events)
-- with auth.uid(), and mirror each action into lead_activity_logs for the timeline.
-- lead_activity_logs is writable by admin and admissions staff (legacy policy), so on
-- its own a mirror row could be inserted, edited or deleted directly. From here on,
-- for API sessions (anon, authenticated):
--   * a 'contact_attempt', 'duplicate_linked' or 'duplicate_unlinked' row is accepted
--     only when the same user wrote the matching authoritative record in the same
--     transaction, i.e. through one of the three functions;
--   * such rows can never be updated or deleted, and no row can be turned into one.
-- Other activity types are unchanged (legacy behaviour, tracked separately).
-- Depends on 20261224100000. Changes no existing row.

create or replace function public.protect_lead_crm_activity()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_reserved constant text[] := array['contact_attempt', 'duplicate_linked', 'duplicate_unlinked'];
  v_uid uuid := auth.uid();
begin
  if coalesce(auth.role(), '') not in ('anon', 'authenticated') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op in ('UPDATE', 'DELETE') and old.action_type = any(v_reserved) then
    raise exception 'Contact and duplicate history cannot be changed or deleted.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.action_type = any(v_reserved) then
    raise exception 'Contact and duplicate history is recorded only by the contact and duplicate actions.' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' and new.action_type = any(v_reserved) then
    -- Each authoritative record written by this user in this transaction backs one
    -- timeline row per lead; there must be one not yet mirrored.
    if v_uid is null or new.created_by is distinct from v_uid
       or (case new.action_type
             when 'contact_attempt' then (
               select count(*) from public.lead_contact_attempts a
                where a.lead_id = new.lead_id and a.recorded_by = v_uid and a.created_at = now())
             else (
               select count(*) from public.lead_duplicate_events e
                where e.action = case new.action_type when 'duplicate_linked' then 'linked' else 'unlinked' end
                  and e.actor_id = v_uid and e.created_at = now()
                  and new.lead_id in (e.lead_id, e.primary_lead_id))
           end)
          <= (select count(*) from public.lead_activity_logs l
               where l.lead_id = new.lead_id and l.action_type = new.action_type
                 and l.created_by = v_uid and l.created_at = now()) then
      raise exception 'Contact and duplicate history is recorded only by the contact and duplicate actions.' using errcode = '42501';
    end if;
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function public.protect_lead_crm_activity() from public, anon, authenticated, service_role;

drop trigger if exists lead_activity_logs_protect_crm_history on public.lead_activity_logs;
create trigger lead_activity_logs_protect_crm_history before insert or update or delete on public.lead_activity_logs
  for each row execute function public.protect_lead_crm_activity();
