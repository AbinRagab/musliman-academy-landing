import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { createOutboxStore } from '../_shared/leadSheetOutboxStore.ts';
import { createSubmitLeadHandler, IdempotencyCache, type LeadStore } from './handler.ts';

function createStore(): LeadStore | null {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    return null;
  }

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  return {
    async findProgramById(id) {
      const { data, error } = await supabaseAdmin.from('programs').select('id').eq('id', id).maybeSingle();
      if (error) throw error;
      return data?.id || null;
    },
    async listPrograms() {
      const { data, error } = await supabaseAdmin.from('programs').select('id, name, slug');
      if (error) throw error;
      return data || [];
    },
    async findRecentLeads(formType, sinceIso, limit) {
      const { data, error } = await supabaseAdmin
        .from('leads')
        .select('id, whatsapp, full_name, student_age, program_name')
        .eq('form_type', formType)
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false })
        .limit(limit);
      if (error) throw error;
      return data || [];
    },
    async submitLead(input) {
      // Only ids come back: the public caller never sees the CRM record.
      const { data, error } = await supabaseAdmin.rpc('submit_website_lead', {
        p_submission_key: input.submissionKey,
        p_request_id: input.requestId,
        p_lead: input.row,
        p_activity_description: input.activityDescription,
        p_sheet_payload: input.sheetPayload,
      }).single<{ lead_id: string; replayed: boolean }>();
      if (error) throw error;
      return { leadId: data.lead_id, replayed: data.replayed };
    },
    outbox: () => createOutboxStore(supabaseAdmin),
  };
}

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

serve(createSubmitLeadHandler({
  createStore,
  env: (name) => Deno.env.get(name),
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  requestId: () => crypto.randomUUID(),
  logger: console,
  idempotency: new IdempotencyCache(),
  background: (work) => {
    const guarded = work.catch((error) => console.error('submit_lead.background_failed', { error: String(error).slice(0, 200) }));
    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(guarded);
  },
}));
