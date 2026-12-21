import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createRelayRuntime } from '../../../integrations/google-apps-script/lead-sheet-relay/appsScriptHarness';
import { processLeadSheetOutbox, relayConfig, relayLead, type OutboxRow, type OutboxStore } from './leadSheetRelay';

const SECRET = 'local-test-relay-secret-0123456789abcdef0123456789abcdef';
const RELAY_URL = 'https://relay.local.test/exec';

// In-memory outbox with the same lease and backoff rules as the SQL functions.
class FakeOutbox implements OutboxStore {
  rows: Array<OutboxRow & { status: string; lockedBy?: string; failedBy?: string; sheet?: string; email?: string; lastError?: string }> = [];

  add(payload: Record<string, unknown>) {
    const row = { id: this.rows.length + 1, lead_id: String(payload.lead_id), request_id: String(payload.request_id), payload, attempts: 0, status: 'pending' };
    this.rows.push(row);
    return row;
  }

  async claim(workerId: string, limit: number) {
    // A failed row is not due again within the same run (the SQL backoff is at least a minute).
    const due = this.rows.filter((row) => row.status === 'pending' && row.failedBy !== workerId).slice(0, limit);
    for (const row of due) {
      row.status = 'processing';
      row.lockedBy = workerId;
      row.attempts += 1;
    }
    return due.map((row) => ({ ...row }));
  }

  async complete(id: number, workerId: string, sheet: 'appended' | 'duplicate', email: string) {
    const row = this.rows[id - 1];
    if (row.status !== 'processing' || row.lockedBy !== workerId) return false;
    Object.assign(row, { status: 'delivered', sheet, email, lockedBy: undefined });
    return true;
  }

  async fail(id: number, workerId: string, error: string, permanent: boolean) {
    const row = this.rows[id - 1];
    if (row.status !== 'processing' || row.lockedBy !== workerId) return 'lease_lost';
    row.status = permanent || row.attempts >= 12 ? 'failed' : 'pending';
    row.lastError = error;
    row.failedBy = workerId;
    row.lockedBy = undefined;
    return row.status;
  }
}

function leadPayload(overrides: Record<string, unknown> = {}) {
  return {
    request_id: randomUUID(),
    lead_id: randomUUID(),
    form_type: 'free_trial',
    full_name: 'Amina Yusuf',
    whatsapp: '+20 100 123 4567',
    country: 'Egypt',
    student_age: '9',
    program: 'Quran Reading',
    utm_source: 'facebook',
    meta_event_id: '6f1c2a5e-3b7d-4e8f-9a0b-1c2d3e4f5a6b',
    ...overrides,
  };
}

const logs: Array<{ event: string; data: unknown }> = [];
const logger = {
  info: (event: string, data: unknown) => logs.push({ event, data }),
  warn: (event: string, data: unknown) => logs.push({ event, data }),
  error: (event: string, data: unknown) => logs.push({ event, data }),
};

let relay: ReturnType<typeof createRelayRuntime>;
let outage: 'none' | 'network' | 'http500' | 'html' = 'none';
let calls = 0;

// Routes fetch to the real Code.gs running in the harness, like Apps Script would after its redirect.
const relayFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  calls += 1;
  if (outage === 'network') throw new TypeError('fetch failed');
  if (outage === 'http500') return new Response('Internal error', { status: 500 });
  if (outage === 'html') return new Response('<html>Sign in - Google Accounts</html>', { status: 200 });
  const url = new URL(String(input));
  const query = Object.fromEntries(url.searchParams.entries());
  return new Response(JSON.stringify(relay.doPost(query, String(init?.body))), { status: 200 });
}) as typeof fetch;

const deps = { fetch: relayFetch, now: () => Date.now(), nonce: () => randomUUID() };
const config = { url: RELAY_URL, secret: SECRET };

beforeEach(() => {
  relay = createRelayRuntime({ RELAY_SECRET: SECRET, SHEET_ID: 'local-sheet', ADMIN_EMAIL: 'admissions@example.test' });
  outage = 'none';
  calls = 0;
  logs.length = 0;
});

describe('relayConfig', () => {
  it('needs a URL and a secret of at least 32 characters', () => {
    expect(relayConfig(() => undefined)).toBeNull();
    expect(relayConfig((name) => ({ LEAD_ENVIRONMENT: 'production', SHEET_RELAY_URL: RELAY_URL, SHEET_RELAY_SECRET: 'short' } as Record<string, string>)[name])).toBeNull();
    expect(relayConfig((name) => ({ LEAD_ENVIRONMENT: 'production', SHEET_RELAY_URL: RELAY_URL, SHEET_RELAY_SECRET: SECRET } as Record<string, string>)[name])).toEqual(config);
  });
});

describe('relayLead against the real Code.gs', () => {
  it('is accepted by the Apps Script signature check and appends one row', async () => {
    const outcome = await relayLead(config, leadPayload(), deps);
    expect(outcome).toEqual({ kind: 'delivered', sheet: 'appended', email: 'sent' });
    expect(relay.rows()).toHaveLength(2);
  });

  it('a wrong secret is refused by the relay and classified as retryable (misconfiguration, not data)', async () => {
    const outcome = await relayLead({ url: RELAY_URL, secret: 'x'.repeat(40) }, leadPayload(), deps);
    expect(outcome).toEqual({ kind: 'retry', error: 'relay_unauthorized' });
    expect(relay.rows()).toHaveLength(0);
  });

  it('an invalid payload is permanent', async () => {
    expect(await relayLead(config, leadPayload({ form_type: 'newsletter' }), deps)).toEqual({ kind: 'permanent', error: 'relay_invalid_payload' });
  });

  it.each([
    ['network', 'network_error'],
    ['http500', 'http_500'],
    ['html', 'unexpected_response'],
  ] as const)('a %s outage is retryable', async (mode, error) => {
    outage = mode;
    expect(await relayLead(config, leadPayload(), deps)).toEqual({ kind: 'retry', error });
  });

  it('a clock more than 5 minutes off is refused (and retried later)', async () => {
    const skewed = { ...deps, now: () => Date.now() - 10 * 60 * 1000 };
    expect(await relayLead(config, leadPayload(), skewed)).toEqual({ kind: 'retry', error: 'relay_unauthorized' });
  });
});

describe('processLeadSheetOutbox', () => {
  it('delivers due rows, keeping both registration types, attribution and the Meta event id', async () => {
    const outbox = new FakeOutbox();
    const trial = outbox.add(leadPayload());
    const teacher = outbox.add(leadPayload({ form_type: 'teacher_training', student_age: '', meta_event_id: '' }));
    const summary = await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, logger, ...deps });
    expect(summary).toEqual({ claimed: 2, delivered: 2, retrying: 0, failed: 0, leaseLost: 0, storeErrors: 0 });
    expect(outbox.rows.map((row) => [row.status, row.sheet, row.email])).toEqual([['delivered', 'appended', 'sent'], ['delivered', 'appended', 'sent']]);
    const sheetRows = relay.rows();
    expect(sheetRows.map((row) => row[1])).toEqual(['request_id', trial.request_id, teacher.request_id]);
    expect(sheetRows[1]).toContain('facebook');
    expect(sheetRows[1]).toContain('6f1c2a5e-3b7d-4e8f-9a0b-1c2d3e4f5a6b');
  });

  it('survives a Google outage: the row waits, then is delivered once, with one email', async () => {
    const outbox = new FakeOutbox();
    outbox.add(leadPayload());
    outage = 'network';
    expect(await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, logger, ...deps })).toMatchObject({ retrying: 1 });
    outage = 'http500';
    expect(await processLeadSheetOutbox({ store: outbox, config, workerId: 'w2', limit: 10, logger, ...deps })).toMatchObject({ retrying: 1 });
    outage = 'none';
    expect(await processLeadSheetOutbox({ store: outbox, config, workerId: 'w3', limit: 10, logger, ...deps })).toMatchObject({ delivered: 1 });
    expect(outbox.rows[0]).toMatchObject({ status: 'delivered', attempts: 3 });
    expect(relay.rows()).toHaveLength(2);
    expect(relay.state.emails).toHaveLength(1);
  });

  it('a lost response after the Sheet write is retried as a duplicate: no second row or email', async () => {
    const outbox = new FakeOutbox();
    const payload = leadPayload();
    outbox.add(payload);
    // The first attempt reaches the relay, but its answer never comes back.
    const lossy = (async (input: RequestInfo | URL, init?: RequestInit) => {
      await relayFetch(input, init);
      throw new TypeError('connection reset');
    }) as typeof fetch;
    await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, logger, ...deps, fetch: lossy });
    expect(outbox.rows[0].status).toBe('pending');
    await processLeadSheetOutbox({ store: outbox, config, workerId: 'w2', limit: 10, logger, ...deps });
    expect(outbox.rows[0]).toMatchObject({ status: 'delivered', sheet: 'duplicate', email: 'sent' });
    expect(relay.rows()).toHaveLength(2);
    expect(relay.state.emails).toHaveLength(1);
  });

  it('an email failure still completes the delivery and is reported', async () => {
    const outbox = new FakeOutbox();
    outbox.add(leadPayload());
    relay.state.mailFails = true;
    expect(await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, logger, ...deps })).toMatchObject({ delivered: 1 });
    expect(outbox.rows[0]).toMatchObject({ status: 'delivered', email: 'failed' });
    expect(logs.some((entry) => entry.event === 'lead_sheet.email_failed')).toBe(true);
  });

  it('a permanently invalid row is moved to failed at once, other rows still deliver', async () => {
    const outbox = new FakeOutbox();
    outbox.add(leadPayload({ full_name: '' }));
    outbox.add(leadPayload());
    const summary = await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, logger, ...deps });
    expect(summary).toMatchObject({ delivered: 1, failed: 1 });
    expect(outbox.rows[0]).toMatchObject({ status: 'failed', lastError: 'relay_invalid_payload' });
  });

  it('a row is given up after 12 attempts and left for manual recovery', async () => {
    const outbox = new FakeOutbox();
    outbox.add(leadPayload());
    outage = 'network';
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await processLeadSheetOutbox({ store: outbox, config, workerId: `w${attempt}`, limit: 10, logger, ...deps });
    }
    expect(outbox.rows[0]).toMatchObject({ status: 'failed', attempts: 12, lastError: 'network_error' });
    expect(calls).toBe(12);
  });

  it('two workers never deliver the same row twice (lease)', async () => {
    const outbox = new FakeOutbox();
    for (let index = 0; index < 5; index += 1) outbox.add(leadPayload());
    const [a, b] = await Promise.all([
      processLeadSheetOutbox({ store: outbox, config, workerId: 'a', limit: 10, logger, ...deps }),
      processLeadSheetOutbox({ store: outbox, config, workerId: 'b', limit: 10, logger, ...deps }),
    ]);
    expect(a.delivered + b.delivered).toBe(5);
    expect(relay.rows()).toHaveLength(6);
    expect(relay.state.emails).toHaveLength(5);
  });

  it('logs ids and outcomes only, never lead content', async () => {
    const outbox = new FakeOutbox();
    outbox.add(leadPayload());
    await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, logger, ...deps });
    const text = JSON.stringify(logs);
    expect(text).not.toContain('Amina');
    expect(text).not.toContain('100 123 4567');
    expect(text).not.toContain(SECRET);
  });

  it('claims one row at a time, just before relaying it', async () => {
    const outbox = new FakeOutbox();
    for (let index = 0; index < 3; index += 1) outbox.add(leadPayload());
    const limits: number[] = [];
    const claim = outbox.claim.bind(outbox);
    outbox.claim = async (workerId: string, limit: number) => { limits.push(limit); return claim(workerId, limit); };
    await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, logger, ...deps });
    expect(limits).toEqual([1, 1, 1, 1]);
  });

  it('starts no new row once the time budget could not cover a full relay attempt', async () => {
    const outbox = new FakeOutbox();
    for (let index = 0; index < 5; index += 1) outbox.add(leadPayload());
    const start = Date.now();
    let clock = 0;
    // Each relay call takes 20 simulated seconds; the budget is 70 seconds, the relay timeout 25.
    const slow = (async (input: RequestInfo | URL, init?: RequestInit) => { clock += 20_000; return relayFetch(input, init); }) as typeof fetch;
    const summary = await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, budgetMs: 70_000, logger, ...deps, fetch: slow, now: () => start + clock });
    expect(summary).toMatchObject({ claimed: 3, delivered: 3 });
    expect(outbox.rows.filter((row) => row.status === 'pending')).toHaveLength(2);
  });

  it('a database error while recording one result does not stop the other rows', async () => {
    const outbox = new FakeOutbox();
    outbox.add(leadPayload());
    outbox.add(leadPayload());
    const complete = outbox.complete.bind(outbox);
    let first = true;
    outbox.complete = async (...args: Parameters<FakeOutbox['complete']>) => {
      if (first) { first = false; throw new Error('connection terminated'); }
      return complete(...args);
    };
    const summary = await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, logger, ...deps });
    expect(summary).toMatchObject({ claimed: 2, delivered: 1, storeErrors: 1 });
    expect(logs.some((entry) => entry.event === 'lead_sheet.store_failed')).toBe(true);
  });

  it('a claim error ends the run quietly', async () => {
    const outbox = new FakeOutbox();
    outbox.claim = async () => { throw new Error('permission denied'); };
    expect(await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, logger, ...deps })).toMatchObject({ claimed: 0 });
  });

  it('a duplicate whose email state is unknown ("pending") completes as pending and is reported, with no email', async () => {
    const outbox = new FakeOutbox();
    const payload = leadPayload();
    await relayLead(config, payload, deps);
    relay.rows()[1][relay.rows()[0].indexOf('email_status')] = 'pending';
    relay.state.emails.length = 0;
    outbox.add(payload);
    expect(await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, logger, ...deps })).toMatchObject({ delivered: 1 });
    expect(outbox.rows[0]).toMatchObject({ status: 'delivered', sheet: 'duplicate', email: 'pending' });
    expect(relay.state.emails).toHaveLength(0);
    expect(logs.some((entry) => entry.event === 'lead_sheet.email_failed')).toBe(true);
  });

  it.each([
    ['a wrong header in "Website Leads"', () => relay.state.sheets.set('Website Leads', [['received_at']]), 'relay_sheet_schema_mismatch'],
    ['an unavailable spreadsheet', () => { relay.state.openByIdFails = true; }, 'relay_sheet_unavailable'],
  ])('%s is retried, never written, and delivered once fixed', async (_label, breakIt, error) => {
    const outbox = new FakeOutbox();
    outbox.add(leadPayload());
    breakIt();
    expect(await processLeadSheetOutbox({ store: outbox, config, workerId: 'w1', limit: 10, logger, ...deps })).toMatchObject({ retrying: 1 });
    expect(outbox.rows[0]).toMatchObject({ status: 'pending', lastError: error });
    relay.state.sheets.delete('Website Leads');
    relay.state.openByIdFails = false;
    expect(await processLeadSheetOutbox({ store: outbox, config, workerId: 'w2', limit: 10, logger, ...deps })).toMatchObject({ delivered: 1 });
    expect(relay.state.emails).toHaveLength(1);
  });
});
