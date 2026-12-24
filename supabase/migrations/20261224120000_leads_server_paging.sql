-- Phase 4D-2: Admissions lists paged on the server with exact filtered counts (B-6.6a, R-P1-7, ENG-002).
--
-- academy_leads_page(filters, sort, limit, offset) returns one page of leads for a queue, the exact number of
-- leads matching the filters, the count per status (for the pipeline and the Status filter), and how many
-- linked duplicates the filters hide. SECURITY INVOKER: rows are exactly those the caller's leads policies
-- allow, so nobody sees more than before. Filters, search and sort follow the dashboard's client logic
-- (admissions/leadList.ts); dates use the Cairo calendar. Read-only; no table or policy is changed.
-- Works with or without the ENG-001 policy change (4D-1); with it, large lists are fast.

create or replace function public.academy_leads_page(
  p_filters jsonb default '{}'::jsonb,
  p_sort text default 'created_desc',
  p_limit integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_tz constant text := 'Africa/Cairo';
  v_today date := (now() at time zone v_tz)::date;
  v_today_start timestamptz := v_today::timestamp at time zone v_tz;
  v_today_end timestamptz := (v_today + 1)::timestamp at time zone v_tz;
  v_queue text := coalesce(nullif(p_filters ->> 'queue', ''), 'student');
  v_status text := coalesce(nullif(p_filters ->> 'status', ''), 'all');
  v_program text := coalesce(nullif(p_filters ->> 'program', ''), 'all');
  v_source text := coalesce(nullif(p_filters ->> 'source', ''), 'all');
  v_owner text := coalesce(nullif(p_filters ->> 'owner', ''), 'all');
  v_teacher text := coalesce(nullif(p_filters ->> 'teacher', ''), 'all');
  v_follow text := coalesce(nullif(p_filters ->> 'followUp', ''), 'all');
  v_from date := nullif(p_filters ->> 'from', '')::date;
  v_to date := nullif(p_filters ->> 'to', '')::date;
  v_dups text := coalesce(nullif(p_filters ->> 'duplicates', ''), 'hide');
  v_search text := lower(regexp_replace(btrim(coalesce(p_filters ->> 'search', '')), '\s+', ' ', 'g'));
  v_digits text;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_pipeline text[];
  v_result jsonb;
begin
  if v_queue not in ('student', 'training') then
    raise exception 'Unknown queue.' using errcode = '22023';
  end if;
  if p_sort not in ('created_desc', 'created_asc', 'follow_up_asc', 'name_asc', 'status_asc') then
    raise exception 'Unknown sort.' using errcode = '22023';
  end if;
  if v_follow not in ('all', 'due', 'overdue', 'none') or v_dups not in ('hide', 'show') then
    raise exception 'Unknown filter value.' using errcode = '22023';
  end if;
  v_pipeline := case when v_queue = 'training' then array['new', 'contacted', 'follow_up_later', 'lost']
                     else array['new', 'contacted', 'no_response', 'follow_up_later', 'trial_scheduled', 'trial_completed', 'enrolled', 'lost'] end;
  -- Digits-only searches match WhatsApp numbers ignoring spaces, "+" and leading zeros (as the client does).
  if v_search ~ '^[0-9\s+()-]+$' and length(regexp_replace(v_search, '\D', '', 'g')) >= 3 then
    v_digits := regexp_replace(regexp_replace(v_search, '\D', '', 'g'), '^0+', '');
  end if;

  with queue_all as (
    -- The whole queue the caller can see (for "N more hidden by filters" and the Source filter).
    select l.source
      from public.leads l
     where (case when v_queue = 'training' then l.lead_type = 'teacher_training' else coalesce(l.lead_type, 'student') <> 'teacher_training' end)
  ),
  base as (
    -- Every filter except status and duplicates (those are counted separately below).
    select l.*
      from public.leads l
     where (case when v_queue = 'training' then l.lead_type = 'teacher_training' else coalesce(l.lead_type, 'student') <> 'teacher_training' end)
       and (v_program = 'all' or l.program_id::text = v_program or l.program_name = v_program
            or exists (select 1 from public.programs p where p.id = l.program_id and p.name = v_program))
       and (v_source = 'all' or coalesce(l.source, 'website') = v_source)
       and (v_owner = 'all' or (v_owner = 'unassigned' and l.assigned_to is null) or l.assigned_to::text = v_owner)
       and (v_queue = 'training' or v_teacher = 'all' or (v_teacher = 'unassigned' and l.assigned_teacher_id is null) or l.assigned_teacher_id::text = v_teacher)
       and (v_follow = 'all'
            or (v_follow = 'due' and l.status not in ('enrolled', 'lost') and l.next_follow_up_at < v_today_end)
            or (v_follow = 'overdue' and l.status not in ('enrolled', 'lost') and l.next_follow_up_at < v_today_start)
            or (v_follow = 'none' and l.status not in ('enrolled', 'lost') and l.next_follow_up_at is null))
       and (v_from is null or (l.created_at at time zone v_tz)::date >= v_from)
       and (v_to is null or (l.created_at at time zone v_tz)::date <= v_to)
       and (v_search = ''
            or lower(l.full_name) like '%' || v_search || '%'
            or lower(coalesce(l.email, '')) like '%' || v_search || '%'
            or lower(coalesce(l.country, '')) like '%' || v_search || '%'
            or lower(coalesce(l.program_name, '')) like '%' || v_search || '%'
            or exists (select 1 from public.programs p where p.id = l.program_id and lower(p.name) like '%' || v_search || '%')
            or (v_digits is not null and v_digits <> '' and regexp_replace(coalesce(l.whatsapp, ''), '\D', '', 'g') like '%' || v_digits || '%')
            or lower(concat_ws(' ', l.utm_source, l.utm_campaign, l.campaign_name, l.adset_name, l.ad_name)) like '%' || v_search || '%')
  ),
  visible as (
    select * from base where v_dups = 'show' or duplicate_of is null
  ),
  matched as (
    select * from visible where v_status = 'all' or status::text = v_status
  ),
  ordered as (
    select m.*, row_number() over (order by
       case when p_sort = 'created_asc' then m.created_at end asc,
       case when p_sort = 'follow_up_asc' then coalesce(m.next_follow_up_at, 'infinity'::timestamptz) end asc,
       case when p_sort = 'name_asc' then lower(m.full_name) end asc,
       case when p_sort = 'status_asc' then coalesce(array_position(v_pipeline, m.status::text), array_length(v_pipeline, 1) + 1) end asc,
       case when p_sort = 'created_asc' then m.id end asc,
       m.created_at desc,
       m.id asc) as rn
      from matched m
  ),
  page as (
    select * from ordered where rn > v_offset and rn <= v_offset + v_limit
  )
  select jsonb_build_object(
    'total', (select count(*) from matched),
    'limit', v_limit,
    'offset', v_offset,
    'rows', coalesce((select jsonb_agg(to_jsonb(p) - 'rn' order by p.rn) from page p), '[]'::jsonb),
    'status_counts', coalesce((select jsonb_object_agg(status, n) from (select status::text as status, count(*) as n from visible group by status) s), '{}'::jsonb),
    'hidden_duplicates', case when v_dups = 'hide'
                              then (select count(*) from base where duplicate_of is not null and (v_status = 'all' or status::text = v_status))
                              else 0 end,
    'queue_total', (select count(*) from queue_all),
    'sources', coalesce((select jsonb_agg(distinct coalesce(source, 'website')) from queue_all), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function public.academy_leads_page(jsonb, text, integer, integer) from public, anon;
grant execute on function public.academy_leads_page(jsonb, text, integer, integer) to authenticated, service_role;
