// Which deployment a lead function runs in, set explicitly per Supabase project with the
// LEAD_ENVIRONMENT secret: production, staging or local. Anything else (including unset) is
// treated as non-production, so a missing setting can only switch integrations off.
//
// Production integrations (Meta Conversions API, the production Sheet relay) run only where
// LEAD_ENVIRONMENT=production. A staging project therefore cannot trigger them even if
// production credentials were copied into it by mistake.

export type LeadEnvironment = 'production' | 'staging' | 'local';

type Env = (name: string) => string | undefined;

export function leadEnvironment(env: Env): { value: LeadEnvironment | null; configured: boolean } {
  const raw = (env('LEAD_ENVIRONMENT') || '').trim().toLowerCase();
  if (raw === 'production' || raw === 'staging' || raw === 'local') return { value: raw, configured: true };
  return { value: null, configured: raw !== '' };
}

export function isProduction(env: Env) {
  return leadEnvironment(env).value === 'production';
}

// Meta conversions are production-only, with no override: a test event still reaches the
// production pixel, so staging and local never call Meta at all.
export function metaAllowed(env: Env) {
  return isProduction(env);
}

// The Sheet relay runs in production, or in another environment only when that environment's
// own relay is explicitly enabled (LEAD_SHEET_RELAY_ALLOW_NON_PRODUCTION=true, e.g. a staging
// sheet with its own secret).
export function sheetRelayAllowed(env: Env) {
  if (isProduction(env)) return true;
  return leadEnvironment(env).value !== null && env('LEAD_SHEET_RELAY_ALLOW_NON_PRODUCTION') === 'true';
}
