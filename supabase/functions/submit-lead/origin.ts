// Approved browser origins for submit-lead.
//
// LEAD_ALLOWED_ORIGINS lists exact origins, comma-separated, for example
//   https://www.muslimanacademy.com,https://muslimanacademy.com
// Each entry must be a bare origin (scheme, host, optional port; no path, query, wildcard or
// trailing slash). Production accepts https only; staging and local may also list
// http://localhost or http://127.0.0.1 for local testing. Any invalid entry, or an empty list,
// makes the policy invalid and every submission is refused (fail closed).
//
// The check keeps browsers on other sites (Vercel previews, look-alikes, staging pages pointed at
// production) from creating production leads or Meta conversions. It is not authentication: a
// non-browser client can send any Origin header. Turnstile (LEAD_BOT_CHECK=enforce, hostname- and
// action-checked) remains the control against scripted submissions.

import type { LeadEnvironment } from '../_shared/leadEnvironment.ts';

export type OriginPolicy =
  | { ok: true; origins: string[]; hosts: string[] }
  | { ok: false; problem: string };

export type OriginCheck =
  | { ok: true; origin: string; host: string }
  | { ok: false; reason: 'missing_origin' | 'opaque_origin' | 'origin_not_allowed' | 'referer_mismatch'; originHost?: string };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

export function parseOriginPolicy(value: string | undefined, environment: LeadEnvironment | null): OriginPolicy {
  const entries = (value || '').split(',').map((entry) => entry.trim()).filter(Boolean);
  if (entries.length === 0) return { ok: false, problem: 'LEAD_ALLOWED_ORIGINS is not set' };
  const origins: string[] = [];
  for (const entry of entries) {
    if (entry.includes('*')) return { ok: false, problem: 'LEAD_ALLOWED_ORIGINS must not contain wildcards' };
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      return { ok: false, problem: 'LEAD_ALLOWED_ORIGINS has an entry that is not an origin' };
    }
    if (url.origin !== entry.toLowerCase()) {
      return { ok: false, problem: 'LEAD_ALLOWED_ORIGINS entries must be bare origins (no path or trailing slash)' };
    }
    const local = LOCAL_HOSTS.has(url.hostname);
    const httpsOk = url.protocol === 'https:';
    const localHttpOk = url.protocol === 'http:' && local && environment !== 'production';
    if (!httpsOk && !localHttpOk) {
      return { ok: false, problem: 'LEAD_ALLOWED_ORIGINS entries must use https (http only for localhost outside production)' };
    }
    if (local && environment === 'production') {
      return { ok: false, problem: 'LEAD_ALLOWED_ORIGINS must not list localhost in production' };
    }
    origins.push(url.origin);
  }
  return { ok: true, origins, hosts: [...new Set(origins.map((origin) => new URL(origin).hostname))] };
}

// Origin hosts are site configuration, not personal data; still bounded and reduced to the host.
function safeHost(value: string) {
  try {
    return new URL(value).host.slice(0, 100);
  } catch {
    return 'unparsable';
  }
}

export function checkRequestOrigin(req: Request, policy: Extract<OriginPolicy, { ok: true }>): OriginCheck {
  const origin = (req.headers.get('origin') || '').trim();
  // Browsers always send Origin on this cross-origin POST (and its preflight); a missing one means
  // a non-browser caller, which has no legitimate path here.
  if (!origin) return { ok: false, reason: 'missing_origin' };
  if (origin === 'null') return { ok: false, reason: 'opaque_origin' };
  const normalized = origin.toLowerCase();
  if (!policy.origins.includes(normalized)) return { ok: false, reason: 'origin_not_allowed', originHost: safeHost(origin) };

  // A Referer is optional (privacy settings may drop it), but when present it must come from the
  // same approved origin: a page elsewhere cannot borrow an approved Origin through a browser.
  const referer = (req.headers.get('referer') || '').trim();
  if (referer) {
    let refererOrigin: string;
    try {
      refererOrigin = new URL(referer).origin;
    } catch {
      return { ok: false, reason: 'referer_mismatch', originHost: safeHost(origin) };
    }
    if (refererOrigin !== normalized) return { ok: false, reason: 'referer_mismatch', originHost: safeHost(origin) };
  }
  return { ok: true, origin: normalized, host: new URL(normalized).hostname };
}
