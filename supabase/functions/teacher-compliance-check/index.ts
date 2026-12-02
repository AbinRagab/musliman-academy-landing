import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { bearerToken, isServiceRoleCaller, serviceCallerEnv } from '../_shared/deliveryPolicy.ts';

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

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // A scheduler with the service role key, or an active admin from the dashboard.
  // It then runs the notification worker with the service role key, so it must
  // not be open to the anon key or other users.
  if (!await isServiceRoleCaller(req.headers.get('Authorization'), serviceCallerEnv((name) => Deno.env.get(name), fetch))) {
    const token = bearerToken(req.headers.get('Authorization'));
    const { data: callerData, error: callerError } = token ? await supabaseAdmin.auth.getUser(token) : { data: { user: null }, error: null };
    if (callerError || !callerData.user) {
      return jsonResponse({ error: 'Invalid or expired authorization token.' }, 401);
    }
    const { data: callerProfile } = await supabaseAdmin
      .from('profiles')
      .select('role, status')
      .eq('id', callerData.user.id)
      .maybeSingle();
    if (!callerProfile || !['super_admin', 'admin', 'academic_manager'].includes(callerProfile.role) || callerProfile.status !== 'active') {
      return jsonResponse({ error: 'Only active admin accounts can run the compliance check.' }, 403);
    }
  }

  const { data, error } = await supabaseAdmin.rpc('run_teacher_compliance_check');

  if (error) {
    await supabaseAdmin.from('notification_logs').insert({
      provider: 'teacher-compliance-check',
      status: 'failed',
      error_message: error.message,
    });
    return jsonResponse({ error: error.message }, 500);
  }

  const processResponse = await fetch(`${supabaseUrl}/functions/v1/process-scheduled-notifications`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${serviceRoleKey}`,
      apikey: serviceRoleKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ limit: 100 }),
  });

  const processResult = await processResponse.json().catch(() => ({}));

  return jsonResponse({
    success: true,
    compliance: data,
    notifications: processResult,
  });
});
