// Delivers website leads from public.lead_sheet_outbox to the signed Apps Script relay
// (integrations/google-apps-script/lead-sheet-relay/Code.gs). No Deno or supabase-js imports, so it
// runs under Vitest too. Every attempt is signed with a fresh timestamp and nonce; the relay is
// idempotent by request_id, so a retry never adds a second row or a second email.

export type OutboxRow = {
  id: number;
  lead_id: string;
  request_id: string;
  payload: Record<string, unknown>;
  attempts: number;
};

export interface OutboxStore {
  claim(workerId: string, limit: number, leaseSeconds: number): Promise<OutboxRow[]>;
  complete(id: number, workerId: string, sheetResult: 'appended' | 'duplicate', emailResult: string): Promise<boolean>;
  fail(id: number, workerId: string, error: string, permanent: boolean): Promise<string>;
}

export type RelayConfig = { url: string; secret: string };

export type RelayOutcome =
  | { kind: 'delivered'; sheet: 'appended' | 'duplicate'; email: 'sent' | 'failed' | 'skipped' | 'pending' }
  | { kind: 'retry'; error: string }
  | { kind: 'permanent'; error: string };

type Logger = Pick<Console, 'info' | 'warn' | 'error'>;

const RELAY_TIMEOUT_MS = 25_000;
const LEASE_SECONDS = 60;
// Codes the relay returns for a request it will never accept, however often it is retried.
const PERMANENT_CODES = new Set(['invalid_payload']);

export function relayConfig(env: (name: string) => string | undefined): RelayConfig | null {
  const url = (env('SHEET_RELAY_URL') || '').trim();
  const secret = env('SHEET_RELAY_SECRET') || '';
  if (!url || secret.length < 32) return null;
  return { url, secret };
}

async function hmacHex(secret: string, message: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(signature)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function relayLead(
  config: RelayConfig,
  payload: Record<string, unknown>,
  deps: { fetch: typeof fetch; now: () => number; nonce: () => string },
): Promise<RelayOutcome> {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(deps.now() / 1000));
  const nonce = deps.nonce();
  const sig = await hmacHex(config.secret, `${ts}.${nonce}.${body}`);
  const url = new URL(config.url);
  url.searchParams.set('ts', ts);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('sig', sig);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RELAY_TIMEOUT_MS);
  try {
    // Apps Script answers a POST with a redirect to the result; fetch follows it.
    const response = await deps.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body,
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!response.ok) return { kind: 'retry', error: `http_${response.status}` };
    const text = await response.text();
    let result: { ok?: boolean; code?: string; result?: string; email?: string };
    try {
      result = JSON.parse(text);
    } catch {
      // For example a Google sign-in page when the deployment's access setting is wrong.
      return { kind: 'retry', error: 'unexpected_response' };
    }
    if (result.ok === true && (result.result === 'appended' || result.result === 'duplicate')) {
      const email = ['sent', 'failed', 'skipped', 'pending'].includes(String(result.email)) ? result.email as 'sent' : 'skipped';
      return { kind: 'delivered', sheet: result.result, email };
    }
    const code = typeof result.code === 'string' ? result.code.slice(0, 40) : 'unknown';
    return PERMANENT_CODES.has(code) ? { kind: 'permanent', error: `relay_${code}` } : { kind: 'retry', error: `relay_${code}` };
  } catch (error) {
    return { kind: 'retry', error: error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'network_error' };
  } finally {
    clearTimeout(timer);
  }
}

export type ProcessSummary = { claimed: number; delivered: number; retrying: number; failed: number; leaseLost: number };

export async function processLeadSheetOutbox(options: {
  store: OutboxStore;
  config: RelayConfig;
  workerId: string;
  limit: number;
  fetch: typeof fetch;
  now: () => number;
  nonce: () => string;
  logger: Logger;
}): Promise<ProcessSummary> {
  const summary: ProcessSummary = { claimed: 0, delivered: 0, retrying: 0, failed: 0, leaseLost: 0 };
  let rows: OutboxRow[];
  try {
    rows = await options.store.claim(options.workerId, options.limit, LEASE_SECONDS);
  } catch (error) {
    options.logger.error('lead_sheet.claim_failed', { error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
    return summary;
  }
  summary.claimed = rows.length;

  for (const row of rows) {
    const outcome = await relayLead(options.config, row.payload, options);
    if (outcome.kind === 'delivered') {
      const kept = await options.store.complete(row.id, options.workerId, outcome.sheet, outcome.email);
      if (kept) summary.delivered += 1;
      else summary.leaseLost += 1;
      options.logger.info('lead_sheet.delivered', { lead_id: row.lead_id, request_id: row.request_id, attempt: row.attempts, sheet: outcome.sheet, email: outcome.email });
      if (outcome.email === 'failed') {
        options.logger.warn('lead_sheet.email_failed', { lead_id: row.lead_id, request_id: row.request_id });
      }
      continue;
    }
    const status = await options.store.fail(row.id, options.workerId, outcome.error, outcome.kind === 'permanent');
    if (status === 'failed') summary.failed += 1;
    else if (status === 'lease_lost') summary.leaseLost += 1;
    else summary.retrying += 1;
    const log = status === 'failed' ? options.logger.error : options.logger.warn;
    log('lead_sheet.delivery_failed', { lead_id: row.lead_id, request_id: row.request_id, attempt: row.attempts, error: outcome.error, next_state: status });
  }
  return summary;
}
