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

// The workers are invoked only by trusted server code (a scheduler, pg_net or
// another function) holding this project's service role key. The anon key and
// user sessions pass the gateway's JWT check but are refused here.
export function isServiceRoleCaller(authorization: string | null | undefined, serviceRoleKey: string | undefined): boolean {
  return sameSecret(bearerToken(authorization), serviceRoleKey || '');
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
