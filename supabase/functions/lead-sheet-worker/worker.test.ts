import { describe, expect, it } from 'vitest';
import type { OutboxHealth, OutboxStore } from '../_shared/leadSheetRelay.ts';
import { createLeadSheetWorker, WORKER_SECRET_HEADER, workerSecret } from './worker.ts';

const SERVICE_KEY = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2VydmljZS1rZXktZm9yLXRlc3Rz';
const ANON_KEY = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.YW5vbi1rZXktZm9yLXRlc3Rz';
const TRIGGER_SECRET = 'local-test-worker-trigger-secret-0123456789abcdef0123456789';
const env = (values: Record<string, string>) => (name: string) => values[name];
const base = {
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  SUPABASE_ANON_KEY: ANON_KEY,
  LEAD_ENVIRONMENT: 'production',
  SHEET_RELAY_URL: 'https://relay.local.test/exec',
  SHEET_RELAY_SECRET: 'local-test-relay-secret-0123456789abcdef0123456789abcdef',
};
const configured = env({ ...base, LEAD_SHEET_WORKER_SECRET: TRIGGER_SECRET });
const health: OutboxHealth = { pending: 2, due: 1, processing: 0, failed: 0, oldest_pending_seconds: 90, email_failed_24h: 0, email_unknown: 0, delivered_24h: 3 };
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

function setup(values = configured, outbox: Partial<OutboxStore & { health(): Promise<OutboxHealth> }> = {}) {
  const background: Array<Promise<unknown>> = [];
  const claims: number[] = [];
  const store = {
    claim: async (_worker: string, limit: number) => { claims.push(limit); return []; },
    complete: async () => true,
    fail: async () => 'pending',
    health: async () => health,
    ...outbox,
  };
  const handle = createLeadSheetWorker({
    env: values,
    createOutbox: () => store,
    fetch,
    now: () => Date.now(),
    logger,
    background: (work) => { background.push(work); },
  });
  const call = (headers: Record<string, string> = {}, method = 'POST') =>
    handle(new Request('http://localhost/functions/v1/lead-sheet-worker', { method, headers }));
  return { call, background, claims };
}

describe('lead-sheet-worker: authentication', () => {
  it.each([
    ['no secret header', {}],
    ['an empty secret', { [WORKER_SECRET_HEADER]: '' }],
    ['a prefix of the secret', { [WORKER_SECRET_HEADER]: TRIGGER_SECRET.slice(0, -1) }],
    ['the secret with a suffix', { [WORKER_SECRET_HEADER]: `${TRIGGER_SECRET}x` }],
    ['the secret as a bearer token instead of the header', { Authorization: `Bearer ${TRIGGER_SECRET}` }],
    ['the service-role key as bearer (no longer accepted)', { Authorization: `Bearer ${SERVICE_KEY}` }],
    ['the service-role key in the secret header', { [WORKER_SECRET_HEADER]: SERVICE_KEY }],
    ['the anon key alone (what the gateway admits)', { Authorization: `Bearer ${ANON_KEY}`, apikey: ANON_KEY }],
  ])('refuses %s with 401 and starts nothing', async (_label, headers) => {
    const t = setup();
    expect((await t.call(headers)).status).toBe(401);
    expect(t.background).toHaveLength(0);
  });

  it('accepts the dedicated secret (with the anon key the gateway needs), answers 202 with health, and delivers in the background', async () => {
    const t = setup();
    const response = await t.call({ Authorization: `Bearer ${ANON_KEY}`, apikey: ANON_KEY, [WORKER_SECRET_HEADER]: TRIGGER_SECRET });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: true, health });
    expect(t.background).toHaveLength(1);
    await Promise.all(t.background);
    expect(t.claims).toEqual([1]);
  });

  it('refuses GET', async () => {
    expect((await setup().call({ [WORKER_SECRET_HEADER]: TRIGGER_SECRET }, 'GET')).status).toBe(405);
  });
});

describe('lead-sheet-worker: configuration', () => {
  it.each([
    ['no trigger secret', {}],
    ['a short trigger secret', { LEAD_SHEET_WORKER_SECRET: 'short' }],
    ['the service-role key as trigger secret', { LEAD_SHEET_WORKER_SECRET: SERVICE_KEY }],
    ['the anon key as trigger secret', { LEAD_SHEET_WORKER_SECRET: ANON_KEY }],
    ['any JWT as trigger secret', { LEAD_SHEET_WORKER_SECRET: `eyJ${'a'.repeat(20)}.${'b'.repeat(20)}.${'c'.repeat(20)}` }],
    ['a Supabase secret key as trigger secret', { LEAD_SHEET_WORKER_SECRET: `sb_secret_${'x'.repeat(40)}` }],
  ])('is unavailable (503) with %s, whatever the caller sends', async (_label, extra) => {
    const values = env({ ...base, ...extra } as Record<string, string>);
    expect(workerSecret(values)).toBeNull();
    const t = setup(values);
    const presented = (extra as Record<string, string>).LEAD_SHEET_WORKER_SECRET ?? TRIGGER_SECRET;
    expect((await t.call({ [WORKER_SECRET_HEADER]: presented })).status).toBe(503);
    expect(t.background).toHaveLength(0);
  });

  it('reports 503 without a relay secret', async () => {
    const t = setup(env({ SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, LEAD_SHEET_WORKER_SECRET: TRIGGER_SECRET }));
    expect((await t.call({ [WORKER_SECRET_HEADER]: TRIGGER_SECRET })).status).toBe(503);
  });

  it('still delivers when the health query fails, and reports health as null', async () => {
    const t = setup(configured, { health: async () => { throw new Error('rpc failed'); } });
    const response = await t.call({ [WORKER_SECRET_HEADER]: TRIGGER_SECRET });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: true, health: null });
    expect(t.background).toHaveLength(1);
  });
});
