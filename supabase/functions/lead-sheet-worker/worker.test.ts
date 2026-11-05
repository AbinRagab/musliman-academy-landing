import { describe, expect, it } from 'vitest';
import type { OutboxStore } from '../_shared/leadSheetRelay.ts';
import { createLeadSheetWorker } from './worker.ts';

const SERVICE_KEY = 'service-role-key-for-local-tests-only-0123456789';
const env = (values: Record<string, string>) => (name: string) => values[name];
const configured = env({
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  SHEET_RELAY_URL: 'https://relay.local.test/exec',
  SHEET_RELAY_SECRET: 'local-test-relay-secret-0123456789abcdef0123456789abcdef',
});
const emptyOutbox: OutboxStore = { claim: async () => [], complete: async () => true, fail: async () => 'pending' };
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

function worker(values = configured) {
  return createLeadSheetWorker({ env: values, createOutbox: () => emptyOutbox, fetch: fetch, now: () => Date.now(), logger });
}

const call = (authorization?: string, method = 'POST') => worker()(new Request('http://localhost/functions/v1/lead-sheet-worker', {
  method,
  headers: authorization ? { Authorization: authorization } : {},
}));

describe('lead-sheet-worker', () => {
  it.each([
    ['no header', undefined],
    ['an empty bearer', 'Bearer '],
    ['the anon key', 'Bearer public-anon-key'],
    ['a prefix of the service key', `Bearer ${SERVICE_KEY.slice(0, -1)}`],
    ['the service key with a suffix', `Bearer ${SERVICE_KEY}x`],
  ])('refuses %s with 401', async (_label, authorization) => {
    expect((await call(authorization)).status).toBe(401);
  });

  it('accepts only the service-role key and reports a summary', async () => {
    const response = await call(`Bearer ${SERVICE_KEY}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, claimed: 0, delivered: 0, retrying: 0, failed: 0, leaseLost: 0 });
  });

  it('refuses GET', async () => {
    expect((await call(`Bearer ${SERVICE_KEY}`, 'GET')).status).toBe(405);
  });

  it('reports a configuration error without a relay secret', async () => {
    const response = await worker(env({ SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY }))(new Request('http://localhost/', { method: 'POST', headers: { Authorization: `Bearer ${SERVICE_KEY}` } }));
    expect(response.status).toBe(500);
  });
});
