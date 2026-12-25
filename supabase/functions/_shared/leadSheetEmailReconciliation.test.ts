import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createRelayRuntime } from '../../../integrations/google-apps-script/lead-sheet-relay/appsScriptHarness';
import { processLeadSheetOutbox, type OutboxRow, type OutboxStore } from './leadSheetRelay';

// Uncertain notification emails, end to end: outbox worker -> signed relay -> the real Code.gs.
// "Uncertain" means the Sheet row exists but nobody knows whether its email went out. The rules:
//   - the relay resends an email only when the Sheet row says "failed"; "pending" (unknown) is never resent;
//   - the outbox records the relay's answer in email_result; "pending" shows up as email_unknown in the
//     health check, which alerts until an operator settles it (P2B-email-reconciliation.sql):
//       confirm  -> email_result = 'sent'; nothing is sent;
//       resend   -> the operator first sets the Sheet cell to "failed", then requeues the row; exactly one
//                   email follows. Requeueing without changing the cell sends nothing.

const SECRET = 'local-test-relay-secret-0123456789abcdef0123456789abcdef';
const config = { url: 'https://relay.local.test/exec', secret: SECRET };

type Row = OutboxRow & { status: string; lockedBy?: string; failedBy?: string; sheet?: string; email?: string; lastError?: string };

// Same lease and backoff rules as the SQL functions (see leadSheetRelay.test.ts).
class FakeOutbox implements OutboxStore {
  rows: Row[] = [];
  add(payload: Record<string, unknown>) {
    const row: Row = { id: this.rows.length + 1, lead_id: String(payload.lead_id), request_id: String(payload.request_id), payload, attempts: 0, status: 'pending' };
    this.rows.push(row);
    return row;
  }
  async claim(workerId: string, limit: number) {
    const due = this.rows.filter((row) => row.status === 'pending' && row.failedBy !== workerId).slice(0, limit);
    for (const row of due) Object.assign(row, { status: 'processing', lockedBy: workerId, attempts: row.attempts + 1 });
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
    Object.assign(row, { status: permanent || row.attempts >= 12 ? 'failed' : 'pending', lastError: error, failedBy: workerId, lockedBy: undefined });
    return row.status;
  }
  // lead_sheet_outbox_health().email_unknown
  emailUnknown() {
    return this.rows.filter((row) => row.email === 'pending').length;
  }
  // P2B-email-reconciliation.sql, action "confirm" (only a delivered row whose email is unknown).
  confirm(id: number) {
    const row = this.rows[id - 1];
    if (row.status === 'delivered' && row.email === 'pending') row.email = 'sent';
  }
  // P2B-email-reconciliation.sql, action "requeue" (only a delivered row whose email is unknown or failed).
  requeue(id: number) {
    const row = this.rows[id - 1];
    if (row.status === 'delivered' && (row.email === 'pending' || row.email === 'failed')) {
      Object.assign(row, { status: 'pending', failedBy: undefined });
    }
  }
}

let relay: ReturnType<typeof createRelayRuntime>;
let outbox: FakeOutbox;
// After Code.gs has run, the caller may still see a Google error page (execution timeout, lost response).
let loseResponse = false;
let worker = 0;
const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

const relayFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const query = Object.fromEntries(new URL(String(input)).searchParams.entries());
  const answer = relay.doPost(query, String(init?.body));
  if (loseResponse) return new Response('<html>Google Apps Script: Exceeded maximum execution time</html>', { status: 200 });
  return new Response(JSON.stringify(answer), { status: 200 });
}) as typeof fetch;

// Each run is a new worker invocation (as each scheduler tick is).
function run() {
  worker += 1;
  return processLeadSheetOutbox({ store: outbox, config, workerId: `w${worker}`, limit: 10, fetch: relayFetch, now: () => Date.now(), nonce: () => randomUUID(), logger });
}

function addLead() {
  return outbox.add({ request_id: randomUUID(), lead_id: randomUUID(), form_type: 'free_trial', full_name: 'Synthetic Tester', whatsapp: '+10000000000', country: 'Egypt' });
}

function sheetEmailCell() {
  const rows = relay.rows();
  const column = rows[0].indexOf('email_status');
  return { get: () => rows[1][column], set: (value: string) => { rows[1][column] = value; } };
}

beforeEach(() => {
  relay = createRelayRuntime({ RELAY_SECRET: SECRET, SHEET_ID: 'local-sheet', ADMIN_EMAIL: 'admissions@example.test' });
  outbox = new FakeOutbox();
  loseResponse = false;
  worker = 0;
});

describe('uncertain notification emails are settled without repeats', () => {
  it('the script dies after sending: one email, the row is recorded as unknown and never resent', async () => {
    const row = addLead();
    relay.state.failStatusWrite = true;
    expect(await run()).toMatchObject({ claimed: 1, retrying: 1 });
    expect(relay.state.emails).toHaveLength(1);
    expect(sheetEmailCell().get()).toBe('pending');
    expect(outbox.rows[0]).toMatchObject({ status: 'pending', lastError: 'relay_internal' });

    relay.state.failStatusWrite = false;
    expect(await run()).toMatchObject({ claimed: 1, delivered: 1 });
    expect(outbox.rows[0]).toMatchObject({ status: 'delivered', sheet: 'duplicate', email: 'pending' });
    expect(outbox.emailUnknown()).toBe(1);
    for (let i = 0; i < 3; i += 1) expect(await run()).toMatchObject({ claimed: 0 });
    expect(relay.state.emails).toHaveLength(1);
    expect(relay.rows()).toHaveLength(2);
    expect(row.id).toBe(1);
  });

  it('a lost response after a sent email is retried as a duplicate, and nothing is sent twice', async () => {
    addLead();
    loseResponse = true;
    expect(await run()).toMatchObject({ retrying: 1 });
    loseResponse = false;
    expect(await run()).toMatchObject({ delivered: 1 });
    expect(outbox.rows[0]).toMatchObject({ status: 'delivered', sheet: 'duplicate', email: 'sent' });
    expect(relay.state.emails).toHaveLength(1);
    expect(outbox.emailUnknown()).toBe(0);
  });

  it('operator confirms the email arrived: the alert count clears and nothing is sent', async () => {
    addLead();
    relay.state.failStatusWrite = true;
    await run();
    relay.state.failStatusWrite = false;
    await run();
    expect(outbox.emailUnknown()).toBe(1);

    outbox.confirm(1);
    expect(outbox.emailUnknown()).toBe(0);
    expect(await run()).toMatchObject({ claimed: 0 });
    expect(relay.state.emails).toHaveLength(1);
  });

  it('operator finds no email: marking the Sheet cell "failed" and requeueing sends exactly one email', async () => {
    addLead();
    relay.state.failStatusWrite = true;
    await run();
    relay.state.failStatusWrite = false;
    await run();
    relay.state.emails.length = 0; // the first message never reached the inbox

    sheetEmailCell().set('failed');
    outbox.requeue(1);
    expect(await run()).toMatchObject({ delivered: 1 });
    expect(relay.state.emails).toHaveLength(1);
    expect(outbox.rows[0]).toMatchObject({ status: 'delivered', email: 'sent' });
    expect(sheetEmailCell().get()).toBe('sent');
    expect(outbox.emailUnknown()).toBe(0);

    // A second requeue by mistake: the row is no longer unknown or failed, so it is not requeued, and
    // even a forced retry finds "sent" in the Sheet.
    outbox.requeue(1);
    expect(await run()).toMatchObject({ claimed: 0 });
    outbox.rows[0].status = 'pending';
    expect(await run()).toMatchObject({ delivered: 1 });
    expect(relay.state.emails).toHaveLength(1);
  });

  it('requeueing an unknown row without changing the Sheet cell sends nothing (the Sheet cell is the gate)', async () => {
    addLead();
    relay.state.failStatusWrite = true;
    await run();
    relay.state.failStatusWrite = false;
    await run();

    outbox.requeue(1);
    expect(await run()).toMatchObject({ delivered: 1 });
    expect(outbox.rows[0]).toMatchObject({ email: 'pending' });
    expect(relay.state.emails).toHaveLength(1);
  });

  it('an email Gmail delivered but reported as failed is recorded "failed" and not retried automatically', async () => {
    addLead();
    relay.state.mailDeliveredThenThrows = true;
    expect(await run()).toMatchObject({ delivered: 1 });
    relay.state.mailDeliveredThenThrows = false;
    expect(outbox.rows[0]).toMatchObject({ status: 'delivered', sheet: 'appended', email: 'failed' });
    for (let i = 0; i < 3; i += 1) expect(await run()).toMatchObject({ claimed: 0 });
    expect(relay.state.emails).toHaveLength(1);
    // Only an explicit operator requeue would resend it; the runbook says to check the inbox first,
    // because this is the one case where a resend can duplicate.
  });

  it('a failed email whose response was lost is resent once by the automatic retry (it was never sent)', async () => {
    addLead();
    relay.state.mailFails = true;
    loseResponse = true;
    expect(await run()).toMatchObject({ retrying: 1 });
    expect(relay.state.emails).toHaveLength(0);
    relay.state.mailFails = false;
    loseResponse = false;
    expect(await run()).toMatchObject({ delivered: 1 });
    expect(outbox.rows[0]).toMatchObject({ sheet: 'duplicate', email: 'sent' });
    expect(relay.state.emails).toHaveLength(1);
    expect(await run()).toMatchObject({ claimed: 0 });
    expect(relay.state.emails).toHaveLength(1);
  });
});
