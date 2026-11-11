import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { createOutboxStore } from '../_shared/leadSheetOutboxStore.ts';
import { createLeadSheetWorker } from './worker.ts';

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

serve(createLeadSheetWorker({
  env: (name) => Deno.env.get(name),
  createOutbox: () => {
    const url = Deno.env.get('SUPABASE_URL');
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) return null;
    return createOutboxStore(createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } }));
  },
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  logger: console,
  background: (work) => {
    const guarded = work.catch((error) => console.error('lead_sheet.worker_background_failed', { error: String(error).slice(0, 200) }));
    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(guarded);
  },
}));
