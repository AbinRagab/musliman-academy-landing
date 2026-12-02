// Who may call the sending functions and who may receive their messages.
// No Deno or network APIs, so the dashboard's Vitest suite tests it directly.

// ---------------------------------------------------------------------------
// Callers
// ---------------------------------------------------------------------------

export function bearerToken(authorization: string | null | undefined): string {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization || '');
  return match ? match[1] : '';
}

// Constant-time for equal lengths; a length mismatch returns early (the key's
// length is not a secret worth protecting).
export function sameSecret(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type ServiceCallerEnv = {
  supabaseUrl: string;
  // SUPABASE_SERVICE_ROLE_KEY as the function sees it: on projects with the new
  // API keys this is an sb_secret_ key, not the legacy service-role JWT.
  serviceRoleKey?: string;
  // SUPABASE_SECRET_KEYS: a JSON object of named sb_secret_ keys.
  secretKeysJson?: string;
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
};

function jwtRole(token: string): string {
  const part = token.split('.')[1];
  if (!part || token.split('.').length !== 3) return '';
  try {
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='));
    const role = JSON.parse(json)?.role;
    return typeof role === 'string' ? role : '';
  } catch {
    return '';
  }
}

function projectSecretKeys(env: ServiceCallerEnv): string[] {
  const keys = [env.serviceRoleKey || ''];
  try {
    const parsed = JSON.parse(env.secretKeysJson || '{}');
    if (parsed && typeof parsed === 'object') keys.push(...Object.values(parsed).filter((v): v is string => typeof v === 'string'));
  } catch {
    // Not set or not JSON: only SUPABASE_SERVICE_ROLE_KEY counts.
  }
  return keys.filter(Boolean);
}

// The workers are invoked only by trusted server code (a scheduler, pg_net or
// another function) holding this project's service role key or a secret key.
// The anon key and user sessions pass the gateway's JWT check but are refused.
// 1. The function's own secret keys are compared directly.
// 2. A JWT that claims the service_role is confirmed by Auth itself (an admin
//    lookup of a nil user answers 404 only to a genuine service-role key), so a
//    forged token fails even if the function is deployed without JWT checks.
// Nothing else causes a network call.
export async function isServiceRoleCaller(authorization: string | null | undefined, env: ServiceCallerEnv): Promise<boolean> {
  const token = bearerToken(authorization);
  if (!token) return false;
  if (projectSecretKeys(env).some((key) => sameSecret(token, key))) return true;
  if (jwtRole(token) !== 'service_role' || !env.supabaseUrl) return false;
  try {
    const response = await env.fetch(`${env.supabaseUrl}/auth/v1/admin/users/00000000-0000-0000-0000-000000000000`, {
      headers: { apikey: token, Authorization: `Bearer ${token}` },
    });
    await response.body?.cancel();
    return response.status === 404 || response.status === 200;
  } catch {
    return false;
  }
}

export function serviceCallerEnv(get: (name: string) => string | undefined, fetcher: ServiceCallerEnv['fetch']): ServiceCallerEnv {
  return { supabaseUrl: get('SUPABASE_URL') || '', serviceRoleKey: get('SUPABASE_SERVICE_ROLE_KEY'), secretKeysJson: get('SUPABASE_SECRET_KEYS'), fetch: fetcher };
}

// ---------------------------------------------------------------------------
// Recipients
// ---------------------------------------------------------------------------

export type DeliveryMode = 'enabled' | 'allowlist' | 'disabled';

export type DeliveryPolicy = {
  // Academy session emails: 'enabled' sends to everyone, 'allowlist' only to
  // the allowlist, 'disabled' (default) sends none.
  academyMode: DeliveryMode;
  allowlist: string[];
};

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function readDeliveryPolicy(get: (name: string) => string | undefined): DeliveryPolicy {
  const raw = (get('ACADEMY_EMAIL_DELIVERY') || '').trim();
  const academyMode: DeliveryMode = raw === 'enabled' || raw === 'allowlist' ? raw : 'disabled';
  const allowlist = (get('ACADEMY_EMAIL_ALLOWLIST') || '')
    .split(',').map((value) => value.trim().toLowerCase()).filter((value) => emailPattern.test(value));
  return { academyMode, allowlist };
}

// Applies to every outgoing email and WhatsApp message, academy or not. In
// allowlist (staff test) mode only allowlisted addresses receive email and no
// WhatsApp message is sent at all (there is no phone allowlist).
export function deliveryBlockReason(policy: DeliveryPolicy, channel: 'email' | 'whatsapp', address: string): string | null {
  if (policy.academyMode !== 'allowlist') return null;
  if (channel === 'whatsapp') return 'WhatsApp is not sent in allowlist mode.';
  const email = String(address || '').trim().toLowerCase();
  return policy.allowlist.includes(email) ? null : 'Recipient is not on ACADEMY_EMAIL_ALLOWLIST.';
}

export class DeliveryBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeliveryBlockedError';
  }
}
