import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { emailProviderConfigured, sendEmailNotification } from '../_shared/providers.ts';
import { resolveDashboardOrigin, resolveSupportEmail, safeErrorMessage } from '../_shared/emailDelivery.ts';
import { runAcademyNotificationBatch, type ClaimedAcademyEvent } from '../_shared/academyWorker.ts';
import { isServiceRoleCaller, readDeliveryPolicy, serviceCallerEnv } from '../_shared/deliveryPolicy.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

serve(async (req) => {
  try {
    return await handle(req);
  } catch (error) {
    // Never an unexplained 500: report a safe message (no URLs, keys or tokens).
    console.error('process-scheduled-notifications failed', safeErrorMessage(error));
    return jsonResponse({ error: safeErrorMessage(error) }, 500);
  }
});

async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: 'Missing required Supabase Edge Function environment variables.' }, 500);
  }

  // Trusted callers only: a scheduler or pg_net job, or teacher-compliance-check,
  // each holding the service role key or a secret key. The anon key and user sessions are refused.
  if (!await isServiceRoleCaller(req.headers.get('Authorization'), serviceCallerEnv((name) => Deno.env.get(name), fetch))) {
    return jsonResponse({ error: 'Only trusted server callers may run the notification worker.' }, 403);
  }

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let limit = 50;
  try {
    const payload = await req.json().catch(() => ({}));
    limit = Number(payload.limit || 50);
  } catch {
    limit = 50;
  }

  const { data: events, error } = await supabaseAdmin
    .from('notification_events')
    .select('id')
    .eq('status', 'pending')
    .lte('scheduled_for', new Date().toISOString())
    // Academy session emails have their own claiming worker below.
    .not('event_type', 'like', 'academy.%')
    .order('scheduled_for', { ascending: true, nullsFirst: true })
    .limit(Math.max(1, Math.min(limit, 200)));

  if (error) {
    return jsonResponse({ error: error.message }, 500);
  }

  const functionUrl = `${supabaseUrl}/functions/v1/send-notification`;
  const results: Array<{ event_id: string; ok: boolean; status: number }> = [];

  for (const event of events || []) {
    // One failed legacy call (for example the platform's function-to-function rate limit)
    // must not stop the rest of the run, in particular the academy emails below.
    try {
      const response = await fetch(functionUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${serviceRoleKey}`,
          apikey: serviceRoleKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ event_id: event.id }),
      });
      await response.body?.cancel();
      results.push({ event_id: event.id, ok: response.ok, status: response.status });
    } catch (legacyError) {
      console.error('legacy notification call failed', safeErrorMessage(legacyError));
      results.push({ event_id: event.id, ok: false, status: 0 });
    }
  }

  // Academy session emails (trial invitations, reminders, change notices).
  // ACADEMY_EMAIL_DELIVERY: 'enabled' sends to everyone; 'allowlist' sends only
  // to ACADEMY_EMAIL_ALLOWLIST (staff test mode; all other emails stay queued);
  // anything else sends nothing.
  const { academyMode, allowlist: academyAllowlist } = readDeliveryPolicy((name) => Deno.env.get(name));
  let academy: Record<string, unknown> = { skipped: 'ACADEMY_EMAIL_DELIVERY is not enabled' };
  if (academyMode === 'allowlist' && academyAllowlist.length === 0) {
    academy = { skipped: 'ACADEMY_EMAIL_DELIVERY=allowlist but ACADEMY_EMAIL_ALLOWLIST has no valid address' };
  } else if (academyMode === 'enabled' || academyMode === 'allowlist') {
    if (!emailProviderConfigured()) {
      academy = { skipped: 'EMAIL_API_KEY and EMAIL_FROM are not configured' };
    } else {
      try {
        academy = { mode: academyMode, ...await runAcademyNotificationBatch({
          workerId: crypto.randomUUID(),
          settings: {
            dashboardOrigin: resolveDashboardOrigin(Deno.env.get('ACADEMY_DASHBOARD_ORIGIN') || Deno.env.get('TRAINING_DASHBOARD_ORIGIN')),
            supportEmail: resolveSupportEmail(Deno.env.get('ACADEMY_SUPPORT_EMAIL') || Deno.env.get('TRAINING_SUPPORT_EMAIL')),
          },
          batchSize: Number(Deno.env.get('ACADEMY_EMAIL_BATCH_SIZE') || 20),
          allowlist: academyMode === 'allowlist' ? academyAllowlist : null,
          claim: async (workerId, batchSize, leaseSeconds) => {
            const { data, error: claimError } = await supabaseAdmin.rpc('claim_academy_notifications', {
              p_worker: workerId,
              p_limit: batchSize,
              p_lease_seconds: leaseSeconds,
              p_allowlist: academyMode === 'allowlist' ? academyAllowlist : null,
            });
            if (claimError) throw claimError;
            return (data || []) as ClaimedAcademyEvent[];
          },
          complete: async (eventId, workerId, provider, providerMessageId) => {
            const { data, error: completeError } = await supabaseAdmin.rpc('complete_academy_notification', {
              p_event_id: eventId,
              p_worker: workerId,
              p_provider: provider,
              p_provider_message_id: providerMessageId,
            });
            if (completeError) throw completeError;
            return data === true;
          },
          fail: async (eventId, workerId, message, permanent) => {
            const { data, error: failError } = await supabaseAdmin.rpc('fail_academy_notification', {
              p_event_id: eventId,
              p_worker: workerId,
              p_error: message,
              p_permanent: permanent,
            });
            if (failError) throw failError;
            return String(data);
          },
          authorize: async (eventId, workerId) => {
            const { data, error: authorizeError } = await supabaseAdmin.rpc('authorize_academy_notification_send', {
              p_event_id: eventId,
              p_worker: workerId,
            });
            if (authorizeError) throw authorizeError;
            return String(data);
          },
          send: (email) =>
            sendEmailNotification({ id: '', email: email.to }, email.subject, email.text, {
              html: email.html,
              replyTo: email.replyTo,
              idempotencyKey: email.idempotencyKey,
            }),
        }) };
      } catch (academyError) {
        academy = { error: academyError instanceof Error ? academyError.message : 'Academy email batch failed.' };
      }
    }
  }


  return jsonResponse({
    success: true,
    processed: results.length,
    sent: results.filter((result) => result.ok).length,
    failed: results.filter((result) => !result.ok).length,
    results,
    academy,
  });
}
