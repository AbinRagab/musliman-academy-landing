import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildWebsiteLeadPayload, type LandingBookingLeadData } from '../../../src/landing/services/leadPayload';
import { createRelayRuntime } from '../../../integrations/google-apps-script/lead-sheet-relay/appsScriptHarness';
import type { OutboxStore } from '../_shared/leadSheetRelay.ts';
import { createSubmitLeadHandler, IdempotencyCache, type LeadRow, type LeadStore, type RecentLead, type SubmitLeadInput } from './handler.ts';

const PROGRAM_ID = '11111111-2222-4333-8444-555555555555';
const SITE = 'www.muslimanacademy.test';
const ORIGIN = `https://${SITE}`;
const CLIENT_IP = '203.0.113.77';

type StoredLead = LeadRow & { id: string; created_at: string };

class FakeStore implements LeadStore {
  leads: StoredLead[] = [];
  activities: Array<{ lead_id: string; action_type: string; description: string; new_value: string }> = [];
  failInsert = false;
  failActivity = false;
  failPrograms = false;
  failRecent = false;
  insertDelayMs = 0;
  private sequence = 0;

  constructor(private clock: () => number) {}

  async findProgramById(id: string) {
    if (this.failPrograms) throw { code: 'XX000', message: 'programs unavailable' };
    return id === PROGRAM_ID ? PROGRAM_ID : null;
  }

  async listPrograms() {
    if (this.failPrograms) throw { code: 'XX000', message: 'programs unavailable' };
    return [{ id: PROGRAM_ID, name: 'Quran Reading', slug: 'quran-reading' }];
  }

  async findRecentLeads(formType: string, sinceIso: string, limit: number): Promise<RecentLead[]> {
    if (this.failRecent) throw { code: 'XX000', message: 'recent unavailable' };
    return this.leads
      .filter((lead) => lead.form_type === formType && lead.created_at >= sinceIso)
      .slice(-limit)
      .reverse()
      .map(({ id, whatsapp, full_name, student_age, program_name }) => ({ id, whatsapp, full_name, student_age, program_name }));
  }

  outboxRows: Array<{ id: number; lead_id: string; request_id: string; submission_key: string; payload: Record<string, unknown>; attempts: number; status: string; failedBy?: string }> = [];

  // Mirrors public.submit_website_lead(): lead, activity and outbox row together, or nothing; a known
  // submission key returns the first lead as a replay.
  async submitLead(input: SubmitLeadInput) {
    if (this.insertDelayMs) await new Promise((resolve) => setTimeout(resolve, this.insertDelayMs));
    const known = this.outboxRows.find((row) => row.submission_key === input.submissionKey);
    if (known) return { leadId: known.lead_id, replayed: true };
    if (this.failInsert) {
      throw { code: '23514', message: 'new row violates check constraint', details: `Failing row contains (${input.row.full_name}, ${input.row.whatsapp})` };
    }
    if (this.failActivity) throw { code: 'XX000', message: 'activity unavailable' };
    this.sequence += 1;
    const id = `00000000-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`;
    this.leads.push({ ...input.row, id, created_at: new Date(this.clock()).toISOString() });
    this.activities.push({ lead_id: id, action_type: 'created', description: input.activityDescription, new_value: 'new' });
    this.outboxRows.push({
      id: this.outboxRows.length + 1,
      lead_id: id,
      request_id: input.requestId,
      submission_key: input.submissionKey,
      payload: { ...input.sheetPayload, lead_id: id, request_id: input.requestId },
      attempts: 0,
      status: 'pending',
    });
    return { leadId: id, replayed: false };
  }

  outbox(): OutboxStore {
    return {
      // A failed row is not due again within the same run (the SQL backoff is at least a minute).
      claim: async (worker, limit) => {
        const due = this.outboxRows.filter((row) => row.status === 'pending' && row.failedBy !== worker).slice(0, limit);
        due.forEach((row) => { row.status = 'processing'; row.attempts += 1; });
        return due.map((row) => ({ ...row }));
      },
      complete: async (id) => { this.outboxRows[id - 1].status = 'delivered'; return true; },
      fail: async (id, worker, _error, permanent) => {
        Object.assign(this.outboxRows[id - 1], { status: permanent ? 'failed' : 'pending', failedBy: worker });
        return this.outboxRows[id - 1].status;
      },
    };
  }
}

type FetchCall = { url: string; init?: RequestInit };

const RELAY_URL = 'https://relay.local.test/exec';
const RELAY_SECRET = 'local-test-relay-secret-0123456789abcdef0123456789abcdef';

function setup(options: { env?: Record<string, string>; meta?: (call: FetchCall) => Promise<Response>; siteverify?: (call: FetchCall) => Promise<Response>; noStore?: boolean; relay?: boolean } = {}) {
  // Relay tests start at the real time, because Code.gs checks signatures against the real clock.
  let now = options.relay ? Date.now() : Date.parse('2026-11-03T18:00:00Z');
  const clock = () => now;
  const store = new FakeStore(clock);
  const env: Record<string, string> = {
    SUPABASE_URL: 'http://localhost',
    SUPABASE_SERVICE_ROLE_KEY: 'local-only',
    META_PIXEL_ID: '1234567890',
    META_CAPI_ACCESS_TOKEN: 'test-meta-token',
    LEAD_ALLOWED_HOSTS: SITE,
    LEAD_ALLOWED_ORIGINS: ORIGIN,
    LEAD_ENVIRONMENT: 'production',
    ...(options.relay ? { SHEET_RELAY_URL: RELAY_URL, SHEET_RELAY_SECRET: RELAY_SECRET } : {}),
    ...options.env,
  };
  // The real Code.gs, so the relay's signature check sees what production would. The relay checks
  // timestamps against the real clock, so these tests sign with Date.now() (see `now` below).
  const sheet = createRelayRuntime({ RELAY_SECRET, SHEET_ID: 'local-sheet', ADMIN_EMAIL: 'admissions@example.test' });
  const metaCalls: FetchCall[] = [];
  const siteverifyCalls: FetchCall[] = [];
  const background: Promise<unknown>[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
    if (call.url.startsWith(`${RELAY_URL}?`)) {
      const query = Object.fromEntries(new URL(call.url).searchParams.entries());
      return new Response(JSON.stringify(sheet.doPost(query, String(init?.body))), { status: 200 });
    }
    if (call.url.startsWith('https://graph.facebook.com/')) {
      metaCalls.push(call);
      return options.meta ? options.meta(call) : new Response(JSON.stringify({ events_received: 1 }), { status: 200 });
    }
    if (call.url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      siteverifyCalls.push(call);
      return options.siteverify ? options.siteverify(call) : turnstileReply({ success: true, hostname: SITE, action: 'submit_lead' });
    }
    throw new Error(`unexpected fetch ${call.url}`);
  });
  const logs: Array<{ level: string; args: unknown[] }> = [];
  const logger = {
    info: (...args: unknown[]) => logs.push({ level: 'info', args }),
    warn: (...args: unknown[]) => logs.push({ level: 'warn', args }),
    error: (...args: unknown[]) => logs.push({ level: 'error', args }),
  };
  let requestCounter = 0;
  const handle = createSubmitLeadHandler({
    createStore: () => (options.noStore ? null : store),
    env: (name) => env[name],
    fetch: fetchMock as unknown as typeof fetch,
    now: clock,
    // Production request ids are UUIDs, which the relay requires; the other tests keep short ids.
    requestId: () => (options.relay ? `00000000-0000-4000-9000-${String(++requestCounter).padStart(12, '0')}` : `req-${++requestCounter}`),
    logger,
    idempotency: new IdempotencyCache(),
    background: (work) => { background.push(work); },
  });
  return {
    store,
    env,
    sheet,
    metaCalls,
    siteverifyCalls,
    logs,
    handle,
    settle: () => Promise.all(background.splice(0)),
    advance: (ms: number) => { now += ms; },
    logText: () => JSON.stringify(logs),
    logged: (event: string) => logs.filter((entry) => entry.args[0] === event).map((entry) => entry.args[1] as Record<string, unknown>),
  };
}

function turnstileReply(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request('http://localhost/functions/v1/submit-lead', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: ORIGIN,
      'User-Agent': 'Mozilla/5.0 (test)',
      'X-Forwarded-For': `${CLIENT_IP}, 10.0.0.1`,
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function call(handle: (req: Request) => Promise<Response>, req: Request) {
  const response = await handle(req);
  return { status: response.status, body: await response.json() as Record<string, unknown>, headers: response.headers };
}

const parentForm = (overrides: Partial<LandingBookingLeadData> = {}): LandingBookingLeadData => ({
  requestType: 'Free Trial',
  name: 'Amina Yusuf',
  whatsapp: '+20 100 123 4567',
  country: 'Egypt',
  age: '9',
  program: 'Quran Reading',
  programId: undefined,
  preferredTime: 'Weekday evenings',
  message: 'Prefers a female teacher.',
  source: 'Musliman Academy Website',
  ...overrides,
});

const trainingForm: LandingBookingLeadData = {
  requestType: 'Teacher Training',
  name: 'Omar Hassan',
  whatsapp: '+44 7700 900123',
  country: 'United Kingdom',
  experience: 'Three plus years',
  qualification: 'Ijazah',
  trainingGoal: 'Teach online',
  preferredTime: 'Weekends',
  message: 'Available from next month.',
  source: 'Musliman Academy Website',
};

const attribution = { utm_source: 'facebook', utm_campaign: 'quran-reading-nov', landing_page: `https://${SITE}/en?utm_source=facebook`, fbclid: 'IwAR0abc' };

let eventCounter = 0;
function freeTrial(overrides: Partial<LandingBookingLeadData> = {}, extra: Record<string, unknown> = {}) {
  eventCounter += 1;
  return {
    ...buildWebsiteLeadPayload(parentForm(overrides), false),
    ...attribution,
    meta_event_id: `6f1c2a5e-3b7d-4e8f-9a0b-${String(eventCounter).padStart(12, '0')}`,
    event_source_url: `https://${SITE}/en#book-trial`,
    fbp: 'fb.1.1730000000000.1234567890',
    fbc: 'fb.1.1730000000000.IwAR0abc',
    ...extra,
  };
}

const training = (extra: Record<string, unknown> = {}) => ({ ...buildWebsiteLeadPayload(trainingForm, true), ...attribution, ...extra });

afterEach(() => {
  vi.useRealTimers();
});

describe('successful submissions from the real booking forms', () => {
  it('creates a free-trial lead, logs its creation, sends one CAPI Lead and returns only success', async () => {
    const t = setup();
    const payload = freeTrial();
    const result = await call(t.handle, post(payload));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ success: true });
    expect(result.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(t.store.leads).toHaveLength(1);
    expect(t.store.leads[0]).toMatchObject({
      full_name: 'Amina Yusuf',
      whatsapp: '+20 100 123 4567',
      country: 'Egypt',
      student_age: '9',
      program_id: PROGRAM_ID,
      program_name: 'Quran Reading',
      preferred_time: 'Weekday evenings',
      message: 'Prefers a female teacher.',
      source: 'website',
      utm_source: 'facebook',
      utm_campaign: 'quran-reading-nov',
      utm_medium: null,
      landing_page: `https://${SITE}/en?utm_source=facebook`,
      fbclid: 'IwAR0abc',
      form_type: 'free_trial',
      lead_type: 'student',
      status: 'new',
      lead_priority: 'normal',
    });
    expect(t.store.activities).toEqual([{ lead_id: t.store.leads[0].id, action_type: 'created', description: 'Free trial lead submitted from public website form.', new_value: 'new' }]);

    expect(t.metaCalls).toHaveLength(1);
    const metaBody = JSON.parse(String(t.metaCalls[0].init?.body));
    expect(t.metaCalls[0].url).toBe('https://graph.facebook.com/v25.0/1234567890/events');
    expect(metaBody.data[0]).toEqual({
      event_name: 'Lead',
      event_time: Math.floor(Date.parse('2026-11-03T18:00:00Z') / 1000),
      event_id: payload.meta_event_id,
      event_source_url: `https://${SITE}/en#book-trial`,
      action_source: 'website',
      user_data: { client_ip_address: CLIENT_IP, client_user_agent: 'Mozilla/5.0 (test)', fbp: payload.fbp, fbc: payload.fbc },
    });
    expect(metaBody.test_event_code).toBeUndefined();
  });

  it('creates a teacher-training lead without any Meta call', async () => {
    const t = setup();
    const result = await call(t.handle, post(training()));
    expect(result).toMatchObject({ status: 200, body: { success: true } });
    expect(t.store.leads[0]).toMatchObject({ form_type: 'teacher_training', lead_type: 'teacher_training', program_name: 'Teacher Training', student_age: null });
    expect(t.store.leads[0].message).toContain('Experience: Three plus years');
    expect(t.store.activities[0].description).toBe('Teacher training application submitted from public website form.');
    expect(t.metaCalls).toHaveLength(0);
  });

  it('passes the Meta test event code through when configured', async () => {
    const t = setup({ env: { META_TEST_EVENT_CODE: 'TEST123' } });
    await call(t.handle, post(freeTrial()));
    expect(JSON.parse(String(t.metaCalls[0].init?.body)).test_event_code).toBe('TEST123');
  });

  it('resolves the program by id first and keeps the lead when the program is unknown', async () => {
    const t = setup();
    await call(t.handle, post(freeTrial({}, { program_id: PROGRAM_ID, program: 'Renamed Program' })));
    await call(t.handle, post(freeTrial({ program: 'Unknown Program', name: 'Second Parent', whatsapp: '+1 555 000 1111' })));
    expect(t.store.leads.map((lead) => lead.program_id)).toEqual([PROGRAM_ID, null]);
  });

  it('never returns the CRM record or database details', async () => {
    const t = setup();
    const result = await call(t.handle, post(freeTrial()));
    expect(Object.keys(result.body)).toEqual(['success']);
  });
});

describe('families and duplicates', () => {
  it('keeps every child a parent books with one WhatsApp number and reports the match', async () => {
    const t = setup();
    const first = await call(t.handle, post(freeTrial({ age: '7', program: 'Quran Reading' })));
    const second = await call(t.handle, post(freeTrial({ age: '11', program: 'Quran Reading' })));
    const third = await call(t.handle, post(freeTrial({ age: '11', program: 'Quran Reading', whatsapp: '+201001234567' })));

    expect([first.status, second.status, third.status]).toEqual([200, 200, 200]);
    expect(t.store.leads).toHaveLength(3);
    expect(t.metaCalls).toHaveLength(3);
    const reports = t.logged('submit_lead.possible_duplicate');
    expect(reports).toHaveLength(2);
    expect(reports[0]).toMatchObject({ same_contact_last_24h: 1, same_contact_name_age_program_last_24h: 0 });
    // The third differs from the second only in phone formatting: still stored, reported as identical.
    expect(reports[1]).toMatchObject({ same_contact_last_24h: 2, same_contact_name_age_program_last_24h: 1 });
  });

  it('stores twins submitted separately, even with identical details', async () => {
    const t = setup();
    await call(t.handle, post(freeTrial({ age: '8' })));
    await call(t.handle, post(freeTrial({ age: '8' })));
    expect(t.store.leads).toHaveLength(2);
  });

  it('treats an exact retry of the same submission (same Meta event id) as one lead', async () => {
    const t = setup();
    const payload = freeTrial();
    const first = await call(t.handle, post(payload));
    const retry = await call(t.handle, post(payload));
    expect(first.body).toEqual({ success: true });
    expect(retry.body).toEqual({ success: true });
    expect(t.store.leads).toHaveLength(1);
    expect(t.metaCalls).toHaveLength(1);
    expect(t.logged('submit_lead.replay')).toHaveLength(1);
  });

  it('collapses ten concurrent copies of one submission into one lead', async () => {
    const t = setup();
    t.store.insertDelayMs = 20;
    const payload = freeTrial();
    const results = await Promise.all(Array.from({ length: 10 }, () => call(t.handle, post(payload))));
    expect(results.every((result) => result.status === 200 && result.body.success === true)).toBe(true);
    expect(t.store.leads).toHaveLength(1);
    expect(t.metaCalls).toHaveLength(1);
  });

  it('keeps concurrent distinct submissions from one family', async () => {
    const t = setup();
    t.store.insertDelayMs = 20;
    await Promise.all([post(freeTrial({ age: '6' })), post(freeTrial({ age: '9' })), post(freeTrial({ age: '12' }))].map((req) => call(t.handle, req)));
    expect(t.store.leads.map((lead) => lead.student_age).sort()).toEqual(['12', '6', '9']);
  });

  it('honours a client submission id as the retry key', async () => {
    const t = setup();
    const submissionId = '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
    await call(t.handle, post(training({ submission_id: submissionId })));
    await call(t.handle, post(training({ submission_id: submissionId })));
    expect(t.store.leads).toHaveLength(1);
  });

  it('stores repeated teacher-training submissions, which carry no retry key yet, and reports them', async () => {
    const t = setup();
    await call(t.handle, post(training()));
    await call(t.handle, post(training()));
    expect(t.store.leads).toHaveLength(2);
    expect(t.logged('submit_lead.possible_duplicate')[0]).toMatchObject({ same_contact_name_age_program_last_24h: 1 });
  });

  it('lets a retry through after the first attempt failed', async () => {
    const t = setup();
    const payload = freeTrial();
    t.store.failInsert = true;
    expect((await call(t.handle, post(payload))).status).toBe(500);
    t.store.failInsert = false;
    expect((await call(t.handle, post(payload))).status).toBe(200);
    expect(t.store.leads).toHaveLength(1);
    expect(t.metaCalls).toHaveLength(1);
  });

  it('still recognizes an exact retry after the in-memory key expires, through the database', async () => {
    const t = setup();
    const payload = freeTrial();
    await call(t.handle, post(payload));
    t.advance(10 * 60 * 1000 + 1);
    const retry = await call(t.handle, post(payload));
    expect(retry).toMatchObject({ status: 200, body: { success: true } });
    expect(t.store.leads).toHaveLength(1);
    expect(t.metaCalls).toHaveLength(1);
    expect(t.logged('submit_lead.replay').at(-1)).toMatchObject({ source: 'database' });
  });

  it('recognizes an exact retry that reaches a different worker (no shared memory)', async () => {
    const t = setup();
    const payload = freeTrial();
    await call(t.handle, post(payload));
    const otherWorker = createSubmitLeadHandler({
      createStore: () => t.store,
      env: (name) => t.env[name],
      fetch: (async () => new Response('{}')) as unknown as typeof fetch,
      now: () => Date.now(),
      requestId: () => 'req-other',
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      idempotency: new IdempotencyCache(),
      background: () => undefined,
    });
    expect((await call(otherWorker, post(payload))).status).toBe(200);
    expect(t.store.leads).toHaveLength(1);
    expect(t.metaCalls).toHaveLength(1);
  });

  it('keeps the lead when the duplicate check itself fails', async () => {
    const t = setup();
    t.store.failRecent = true;
    expect((await call(t.handle, post(freeTrial()))).status).toBe(200);
    expect(t.store.leads).toHaveLength(1);
    expect(t.logged('submit_lead.duplicate_check_failed')).toHaveLength(1);
  });
});

describe('malformed and oversized requests', () => {
  it.each([
    ['GET', 405],
    ['PUT', 405],
  ])('rejects %s', async (method, status) => {
    const t = setup();
    const response = await t.handle(new Request('http://localhost/functions/v1/submit-lead', { method, headers: { Origin: ORIGIN } }));
    expect(response.status).toBe(status);
    expect(t.store.leads).toHaveLength(0);
  });

  it('answers the CORS preflight', async () => {
    const t = setup();
    const response = await t.handle(new Request('http://localhost/functions/v1/submit-lead', { method: 'OPTIONS', headers: { Origin: ORIGIN } }));
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-headers')).toBe('authorization, x-client-info, apikey, content-type');
  });

  it('requires a JSON content type', async () => {
    const t = setup();
    const result = await call(t.handle, post(freeTrial(), { 'Content-Type': 'text/plain' }));
    expect(result.status).toBe(415);
  });

  it.each([
    ['not JSON', '{"full_name": '],
    ['an array', '[]'],
    ['a string', '"lead"'],
    ['null', 'null'],
  ])('rejects %s with a generic message and a request id', async (_label, body) => {
    const t = setup();
    const result = await call(t.handle, post(body));
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ success: false, message: 'Invalid request.', request_id: 'req-1' });
    expect(t.store.leads).toHaveLength(0);
  });

  it('rejects a body over 16 KB', async () => {
    const t = setup();
    const result = await call(t.handle, post(freeTrial({ message: 'a'.repeat(17000) })));
    expect(result.status).toBe(413);
    expect(result.body.message).toBe('Request too large.');
  });

  it('rejects a declared length over 16 KB before reading the body', async () => {
    const t = setup();
    const result = await call(t.handle, post(freeTrial(), { 'Content-Length': '20000' }));
    expect(result.status).toBe(413);
    expect(t.store.leads).toHaveLength(0);
  });

  it('rejects an over-long streamed body without a declared length', async () => {
    const t = setup();
    const chunk = new TextEncoder().encode('a'.repeat(8 * 1024));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const req = new Request('http://localhost/functions/v1/submit-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect((await t.handle(req)).status).toBe(413);
  });

  it('rejects invalid UTF-8', async () => {
    const t = setup();
    const req = new Request('http://localhost/functions/v1/submit-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
    });
    expect((await t.handle(req)).status).toBe(400);
  });

  it('rejects invalid fields and logs only the field name and rule', async () => {
    const t = setup();
    const result = await call(t.handle, post(freeTrial({ whatsapp: 'not a phone' })));
    expect(result.status).toBe(400);
    expect(t.logged('submit_lead.rejected')[0]).toEqual({ request_id: 'req-1', reason: 'validation', field: 'whatsapp', rule: 'must be a phone number with 6 to 15 digits' });
    expect(t.logText()).not.toContain('not a phone');
  });

  it('accepts a body just under the limit', async () => {
    const t = setup();
    const result = await call(t.handle, post(freeTrial({ message: 'a'.repeat(4000) }, { utm_content: 'b'.repeat(1000), referrer: `https://${SITE}/${'c'.repeat(900)}` })));
    expect(result.status).toBe(200);
  });
});

describe('CRM and Meta failures', () => {
  it('returns a generic 500 with a request id and no database text when the insert fails', async () => {
    const t = setup();
    const result = await call(t.handle, post(freeTrial()));
    expect(result.status).toBe(200);
    t.store.failInsert = true;
    const failed = await call(t.handle, post(freeTrial({ name: 'Failing Parent', whatsapp: '+1 555 123 4567' })));
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({ success: false, message: 'Could not submit the request. Please try again.', request_id: 'req-2' });
    expect(JSON.stringify(failed.body)).not.toContain('constraint');
    expect(t.metaCalls).toHaveLength(1);
    expect(t.logged('submit_lead.insert_failed')[0]).toEqual({ request_id: 'req-2', error: { code: '23514', message: 'new row violates check constraint' } });
    expect(t.logText()).not.toContain('Failing Parent');
  });

  it('keeps the lead when the program lookup fails', async () => {
    const t = setup();
    t.store.failPrograms = true;
    const result = await call(t.handle, post(freeTrial()));
    expect(result.status).toBe(200);
    expect(t.store.leads[0].program_id).toBeNull();
    expect(t.logged('submit_lead.program_lookup_failed')).toHaveLength(1);
  });

  it('stores nothing (no half-written lead) when any part of the atomic write fails, and the retry succeeds', async () => {
    const t = setup();
    const payload = freeTrial();
    t.store.failActivity = true;
    expect((await call(t.handle, post(payload))).status).toBe(500);
    expect([t.store.leads.length, t.store.activities.length, t.store.outboxRows.length]).toEqual([0, 0, 0]);
    expect(t.metaCalls).toHaveLength(0);
    t.store.failActivity = false;
    expect((await call(t.handle, post(payload))).status).toBe(200);
    expect([t.store.leads.length, t.store.activities.length, t.store.outboxRows.length]).toEqual([1, 1, 1]);
  });

  it('returns 500 when the Supabase environment is missing', async () => {
    const t = setup({ noStore: true });
    expect((await call(t.handle, post(freeTrial()))).status).toBe(500);
  });

  it.each([
    ['an HTTP error', async () => new Response(JSON.stringify({ error: { message: 'Invalid OAuth access token.' } }), { status: 400 })],
    ['a network error', async () => { throw new TypeError('fetch failed'); }],
  ])('still saves the lead when Meta returns %s', async (_label, meta) => {
    const t = setup({ meta });
    const result = await call(t.handle, post(freeTrial()));
    expect(result).toMatchObject({ status: 200, body: { success: true } });
    expect(t.store.leads).toHaveLength(1);
    expect(t.logged('submit_lead.meta_failed')).toHaveLength(1);
  });

  it('gives up on a hanging Meta request after 4 seconds', async () => {
    vi.useFakeTimers();
    const t = setup({
      meta: (metaCall) => new Promise((_resolve, reject) => {
        metaCall.init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
    });
    const pending = call(t.handle, post(freeTrial()));
    await vi.advanceTimersByTimeAsync(4000);
    const result = await pending;
    expect(result.status).toBe(200);
    expect(t.logged('submit_lead.meta_failed')).toHaveLength(1);
  });

  it('skips Meta, but saves the lead, when Meta is not configured or the event id is invalid', async () => {
    const t = setup({ env: { META_PIXEL_ID: '' } });
    await call(t.handle, post(freeTrial()));
    expect(t.metaCalls).toHaveLength(0);
    expect(t.logged('submit_lead.meta_skipped')).toHaveLength(1);

    const u = setup();
    await call(u.handle, post(freeTrial({}, { meta_event_id: 'bad id' })));
    expect(u.store.leads).toHaveLength(1);
    expect(u.metaCalls).toHaveLength(0);
  });

  it('drops unverifiable Meta matching fields but keeps the event', async () => {
    const t = setup();
    await call(t.handle, post(freeTrial({}, { fbp: 'forged', fbc: 'forged' }), { 'X-Forwarded-For': 'not-an-ip', 'CF-Connecting-IP': '198.51.100.9' }));
    const event = JSON.parse(String(t.metaCalls[0].init?.body)).data[0];
    expect(event.event_source_url).toBe(`https://${SITE}/en#book-trial`);
    expect(event.user_data).toEqual({ client_ip_address: '198.51.100.9', client_user_agent: 'Mozilla/5.0 (test)' });
  });

  it('sends no Meta event when the page URL is not on the request origin, but keeps the lead', async () => {
    const t = setup();
    for (const url of ['https://evil.example/', 'http://' + SITE + '/en', 'not a url']) {
      const result = await call(t.handle, post(freeTrial({}, { event_source_url: url })));
      expect(result.status).toBe(200);
    }
    expect(t.store.leads).toHaveLength(3);
    expect(t.metaCalls).toHaveLength(0);
    expect(t.logged('submit_lead.meta_skipped').every((entry) => entry.reason === 'event_source_url is not on the request origin')).toBe(true);
  });
});

describe('bot check modes', () => {
  it('off (the default): no Turnstile call, even with a token, and a filled honeypot is stored', async () => {
    const t = setup();
    await call(t.handle, post(freeTrial({}, { turnstile_token: 'token', company_website: 'spam' })));
    expect(t.siteverifyCalls).toHaveLength(0);
    expect(t.store.leads).toHaveLength(1);
    expect(t.logged('submit_lead.bot_check')).toHaveLength(0);
  });

  it('monitor without a secret: logs not_configured and saves', async () => {
    const t = setup({ env: { LEAD_BOT_CHECK: 'monitor' } });
    await call(t.handle, post(freeTrial()));
    expect(t.siteverifyCalls).toHaveLength(0);
    expect(t.logged('submit_lead.bot_check')[0]).toMatchObject({ mode: 'monitor', turnstile: 'not_configured' });
    expect(t.store.leads).toHaveLength(1);
  });

  it('monitor: a missing token, a failed token or a filled honeypot is logged and the lead is still saved', async () => {
    const t = setup({
      env: { LEAD_BOT_CHECK: 'monitor', TURNSTILE_SECRET_KEY: 'test-secret' },
      siteverify: async () => turnstileReply({ success: false, 'error-codes': ['invalid-input-response'] }),
    });
    await call(t.handle, post(freeTrial()));
    await call(t.handle, post(freeTrial({ name: 'Bot' }, { turnstile_token: 'bad', company_website: 'spam' })));
    expect(t.store.leads).toHaveLength(2);
    expect(t.metaCalls).toHaveLength(2);
    expect(t.logged('submit_lead.bot_check').map((entry) => [entry.turnstile, entry.honeypot_filled])).toEqual([
      ['missing_token', false],
      ['rejected', true],
    ]);
  });

  it('enforce: a valid token for the right host and action is accepted', async () => {
    const t = setup({ env: { LEAD_BOT_CHECK: 'enforce', TURNSTILE_SECRET_KEY: 'test-secret' } });
    const result = await call(t.handle, post(freeTrial({}, { turnstile_token: 'good-token' })));
    expect(result.status).toBe(200);
    expect(t.store.leads).toHaveLength(1);
    const form = t.siteverifyCalls[0].init?.body as URLSearchParams;
    expect(form.get('secret')).toBe('test-secret');
    expect(form.get('response')).toBe('good-token');
    expect(form.get('idempotency_key')).toBe('req-1');
    // The client IP is not sent until the trusted proxy header is known.
    expect(form.has('remoteip')).toBe(false);
  });

  it.each([
    ['a missing token', {}, undefined],
    ['a rejected token', { turnstile_token: 'bad' }, async () => turnstileReply({ success: false, 'error-codes': ['timeout-or-duplicate'] })],
    ['another hostname', { turnstile_token: 'good' }, async () => turnstileReply({ success: true, hostname: 'preview.example', action: 'submit_lead' })],
    ['another action', { turnstile_token: 'good' }, async () => turnstileReply({ success: true, hostname: SITE, action: 'login' })],
    ['a Siteverify outage', { turnstile_token: 'good' }, async () => turnstileReply({}, 503)],
    ['a Siteverify network error', { turnstile_token: 'good' }, async () => { throw new TypeError('fetch failed'); }],
  ])('enforce: %s is refused with 403 and nothing stored or sent', async (_label, extra, siteverify) => {
    const t = setup({ env: { LEAD_BOT_CHECK: 'enforce', TURNSTILE_SECRET_KEY: 'test-secret' }, siteverify });
    const result = await call(t.handle, post(freeTrial({}, extra)));
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ success: false, message: 'Could not verify the request. Please try again.', request_id: 'req-1' });
    expect(t.store.leads).toHaveLength(0);
    expect(t.metaCalls).toHaveLength(0);
  });

  it('enforce without a secret fails closed; the host list falls back to the approved origins', async () => {
    const t = setup({ env: { LEAD_BOT_CHECK: 'enforce' } });
    expect((await call(t.handle, post(freeTrial({}, { turnstile_token: 'good' })))).status).toBe(403);
    // Without LEAD_ALLOWED_HOSTS the approved origins' hosts are used, so the host list is never empty:
    // a token solved on the approved site passes, a token from any other host does not.
    const u = setup({ env: { LEAD_BOT_CHECK: 'enforce', TURNSTILE_SECRET_KEY: 'test-secret', LEAD_ALLOWED_HOSTS: '' } });
    expect((await call(u.handle, post(freeTrial({}, { turnstile_token: 'good' })))).status).toBe(200);
    const v = setup({ env: { LEAD_BOT_CHECK: 'enforce', TURNSTILE_SECRET_KEY: 'test-secret', LEAD_ALLOWED_HOSTS: '' }, siteverify: async () => turnstileReply({ success: true, hostname: 'preview.vercel.app', action: 'submit_lead' }) });
    expect((await call(v.handle, post(freeTrial({}, { turnstile_token: 'good' })))).status).toBe(403);
    expect(v.store.leads).toHaveLength(0);
  });

  it('enforce: a filled honeypot gets a quiet success with nothing stored', async () => {
    const t = setup({ env: { LEAD_BOT_CHECK: 'enforce', TURNSTILE_SECRET_KEY: 'test-secret' } });
    const result = await call(t.handle, post(freeTrial({}, { turnstile_token: 'good', company_website: 'spam' })));
    expect(result.body).toEqual({ success: true });
    expect(t.store.leads).toHaveLength(0);
    expect(t.metaCalls).toHaveLength(0);
  });

  it('an unknown mode is treated as off and reported', async () => {
    const t = setup({ env: { LEAD_BOT_CHECK: 'enforced' } });
    await call(t.handle, post(freeTrial()));
    expect(t.store.leads).toHaveLength(1);
    expect(t.logged('submit_lead.config')).toHaveLength(1);
  });

  it('logs a keyed IP hash for rate-limit analysis, never the raw IP', async () => {
    const t = setup({ env: { LEAD_BOT_CHECK: 'monitor', LEAD_RATE_LIMIT_SALT: 'local-salt' } });
    await call(t.handle, post(freeTrial()));
    await call(t.handle, post(freeTrial({ age: '12' })));
    const entries = t.logged('submit_lead.bot_check');
    expect(entries[0]).toMatchObject({ xff_entries: 2, has_cf_connecting_ip: false, has_x_real_ip: false });
    expect(entries[0].ip_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(entries[1].ip_hash).toBe(entries[0].ip_hash);
    expect(t.logText()).not.toContain(CLIENT_IP);
  });
});

// A Siteverify double that behaves like Cloudflare: each issued token verifies once, then reports
// timeout-or-duplicate; expired tokens report timeout-or-duplicate; unknown tokens are invalid.
function siteverifyDouble(options: { hostname?: string; action?: string | null; testingKey?: boolean } = {}) {
  const used = new Set<string>();
  return async (fetchCall: FetchCall) => {
    const token = (fetchCall.init?.body as URLSearchParams).get('response') || '';
    if (token.startsWith('expired-') || used.has(token)) {
      return turnstileReply({ success: false, 'error-codes': ['timeout-or-duplicate'] });
    }
    if (!token.startsWith('issued-')) {
      return turnstileReply({ success: false, 'error-codes': ['invalid-input-response'] });
    }
    used.add(token);
    return turnstileReply({
      success: true,
      hostname: options.hostname ?? SITE,
      ...(options.action === null ? {} : { action: options.action ?? 'submit_lead' }),
      ...(options.testingKey ? { metadata: { result_with_testing_key: true } } : {}),
    });
  };
}

const PRODUCTION_HOSTS = 'muslimanacademy.com,www.muslimanacademy.com,musliman-academy-landing.vercel.app,musliman-academy-public.vercel.app';

describe('P2 Turnstile verification', () => {
  const enforce = { LEAD_BOT_CHECK: 'enforce', TURNSTILE_SECRET_KEY: 'test-secret' };

  it.each([
    ['valid', 'issued-1', 200, 'pass'],
    ['expired', 'expired-1', 403, 'rejected'],
    ['invalid', 'forged-token', 403, 'rejected'],
  ])('enforce: a %s token gives %i', async (_label, token, status, verdict) => {
    const t = setup({ env: enforce, siteverify: siteverifyDouble() });
    const result = await call(t.handle, post(freeTrial({}, { turnstile_token: token })));
    expect(result.status).toBe(status);
    expect(t.store.leads).toHaveLength(status === 200 ? 1 : 0);
    expect(t.logged('submit_lead.bot_check')[0].turnstile).toBe(verdict);
  });

  it('enforce: reports the Cloudflare error code for expired and invalid tokens', async () => {
    const t = setup({ env: enforce, siteverify: siteverifyDouble() });
    await call(t.handle, post(freeTrial({}, { turnstile_token: 'expired-1' })));
    await call(t.handle, post(freeTrial({}, { turnstile_token: 'forged' })));
    expect(t.logged('submit_lead.bot_check').map((entry) => entry.error_codes)).toEqual([['timeout-or-duplicate'], ['invalid-input-response']]);
  });

  it('enforce: a missing token is refused without calling Siteverify', async () => {
    const t = setup({ env: enforce, siteverify: siteverifyDouble() });
    expect((await call(t.handle, post(freeTrial()))).status).toBe(403);
    expect(t.siteverifyCalls).toHaveLength(0);
  });

  it('enforce: a token reused for a different submission is refused', async () => {
    const t = setup({ env: enforce, siteverify: siteverifyDouble() });
    expect((await call(t.handle, post(freeTrial({ age: '7' }, { turnstile_token: 'issued-1' })))).status).toBe(200);
    const reused = await call(t.handle, post(freeTrial({ age: '10' }, { turnstile_token: 'issued-1' })));
    expect(reused.status).toBe(403);
    expect(t.store.leads).toHaveLength(1);
    expect(t.logged('submit_lead.bot_check')[1]).toMatchObject({ turnstile: 'rejected', error_codes: ['timeout-or-duplicate'] });
  });

  it('enforce: an exact replay of a successful submission is answered before the (spent) token is checked again', async () => {
    const t = setup({ env: enforce, siteverify: siteverifyDouble() });
    const payload = freeTrial({}, { turnstile_token: 'issued-1' });
    expect((await call(t.handle, post(payload))).status).toBe(200);
    const replay = await call(t.handle, post(payload));
    expect(replay).toMatchObject({ status: 200, body: { success: true } });
    expect(t.siteverifyCalls).toHaveLength(1);
    expect(t.store.leads).toHaveLength(1);
    expect(t.metaCalls).toHaveLength(1);
  });

  it('monitor: expired, invalid, reused and missing tokens are logged and every lead is kept', async () => {
    const t = setup({ env: { LEAD_BOT_CHECK: 'monitor', TURNSTILE_SECRET_KEY: 'test-secret' }, siteverify: siteverifyDouble() });
    for (const [age, token] of [['5', 'issued-1'], ['6', 'issued-1'], ['7', 'expired-1'], ['8', 'forged'], ['9', undefined]] as const) {
      const result = await call(t.handle, post(freeTrial({ age }, token ? { turnstile_token: token } : {})));
      expect(result.status).toBe(200);
    }
    expect(t.store.leads).toHaveLength(5);
    expect(t.logged('submit_lead.bot_check').map((entry) => entry.turnstile)).toEqual(['pass', 'rejected', 'rejected', 'rejected', 'missing_token']);
  });

  it.each(PRODUCTION_HOSTS.split(','))('enforce: accepts a token solved on the production host %s', async (hostname) => {
    const t = setup({ env: { ...enforce, LEAD_ALLOWED_HOSTS: PRODUCTION_HOSTS }, siteverify: siteverifyDouble({ hostname }) });
    expect((await call(t.handle, post(freeTrial({}, { turnstile_token: 'issued-1', event_source_url: `https://${hostname}/en` })))).status).toBe(200);
  });

  it.each([
    'musliman-academy-landing-git-preview-abinragab.vercel.app',
    'staging.muslimanacademy.com',
    'muslimanacademy.com.evil.example',
    'example.com',
  ])('enforce: refuses a token solved on %s and logs the hostname', async (hostname) => {
    const t = setup({ env: { ...enforce, LEAD_ALLOWED_HOSTS: PRODUCTION_HOSTS }, siteverify: siteverifyDouble({ hostname }) });
    expect((await call(t.handle, post(freeTrial({}, { turnstile_token: 'issued-1' })))).status).toBe(403);
    expect(t.logged('submit_lead.bot_check')[0]).toMatchObject({ turnstile: 'hostname_mismatch', turnstile_hostname: hostname });
  });

  it('enforce: refuses a token issued for another action and logs it', async () => {
    const t = setup({ env: enforce, siteverify: siteverifyDouble({ action: 'login' }) });
    expect((await call(t.handle, post(freeTrial({}, { turnstile_token: 'issued-1' })))).status).toBe(403);
    expect(t.logged('submit_lead.bot_check')[0]).toMatchObject({ turnstile: 'action_mismatch', turnstile_action: 'login' });
  });

  it('refuses results from Cloudflare testing secrets unless explicitly allowed', async () => {
    const testing = siteverifyDouble({ hostname: 'example.com', action: null, testingKey: true });
    const t = setup({ env: { ...enforce, LEAD_ALLOWED_HOSTS: `example.com,${SITE}` }, siteverify: testing });
    expect((await call(t.handle, post(freeTrial({}, { turnstile_token: 'issued-1' })))).status).toBe(403);
    expect(t.logged('submit_lead.bot_check')[0].turnstile).toBe('testing_key_rejected');
  });

  it('accepts testing-secret results, without an action, only when allowed and only for listed hosts', async () => {
    const env = { ...enforce, LEAD_TURNSTILE_ALLOW_TESTING_KEYS: 'true' };
    const allowed = setup({ env: { ...env, LEAD_ALLOWED_HOSTS: `example.com,${SITE}` }, siteverify: siteverifyDouble({ hostname: 'example.com', action: null, testingKey: true }) });
    expect((await call(allowed.handle, post(freeTrial({}, { turnstile_token: 'issued-1' })))).status).toBe(200);
    const unlisted = setup({ env: { ...env, LEAD_ALLOWED_HOSTS: SITE }, siteverify: siteverifyDouble({ hostname: 'example.com', action: null, testingKey: true }) });
    expect((await call(unlisted.handle, post(freeTrial({}, { turnstile_token: 'issued-1' })))).status).toBe(403);
  });

  it('keeps Meta deduplication and attribution intact when a token is sent', async () => {
    const t = setup({ env: enforce, siteverify: siteverifyDouble() });
    const payload = freeTrial({}, { turnstile_token: 'issued-1' });
    await call(t.handle, post(payload));
    expect(JSON.parse(String(t.metaCalls[0].init?.body)).data[0].event_id).toBe(payload.meta_event_id);
    expect(t.store.leads[0]).toMatchObject({ utm_source: 'facebook', utm_campaign: 'quran-reading-nov', fbclid: 'IwAR0abc' });
    expect(JSON.stringify(t.store.leads[0])).not.toContain('issued-1');
    expect(t.logText()).not.toContain('issued-1');
  });

  it('teacher training is verified the same way', async () => {
    const t = setup({ env: enforce, siteverify: siteverifyDouble() });
    expect((await call(t.handle, post(training({ turnstile_token: 'issued-1' })))).status).toBe(200);
    expect((await call(t.handle, post(training()))).status).toBe(403);
    expect(t.store.leads).toHaveLength(1);
  });
});

describe('P2b: one atomic write, then Sheet delivery from the outbox', () => {
  it('delivers a free-trial lead to the Sheet after the response, with attribution, the Meta event id and one email', async () => {
    const t = setup({ relay: true });
    const payload = freeTrial();
    const result = await call(t.handle, post(payload));
    expect(result).toMatchObject({ status: 200, body: { success: true } });
    // The response does not wait for the Sheet.
    expect(t.store.outboxRows[0].status).not.toBe('delivered');
    await t.settle();
    expect(t.store.outboxRows[0].status).toBe('delivered');
    const [header, row] = t.sheet.rows();
    const cell = (name: string) => row[header.indexOf(name)];
    expect(cell('lead_id')).toBe(t.store.leads[0].id);
    expect(cell('request_id')).toBe('00000000-0000-4000-9000-000000000001');
    expect(cell('meta_event_id')).toBe(payload.meta_event_id);
    expect(cell('utm_campaign')).toBe('quran-reading-nov');
    expect(cell('form_type')).toBe('free_trial');
    expect(t.sheet.state.emails).toHaveLength(1);
  });

  it('delivers a teacher-training application the same way', async () => {
    const t = setup({ relay: true });
    await call(t.handle, post(training()));
    await t.settle();
    const [header, row] = t.sheet.rows();
    expect(row[header.indexOf('form_type')]).toBe('teacher_training');
    expect(row[header.indexOf('program')]).toBe('Teacher Training');
  });

  it('an exact retry adds no outbox row, no Sheet row and no email', async () => {
    const t = setup({ relay: true });
    const payload = freeTrial();
    await call(t.handle, post(payload));
    await t.settle();
    t.advance(11 * 60 * 1000);
    await call(t.handle, post(payload));
    await t.settle();
    expect(t.store.outboxRows).toHaveLength(1);
    expect(t.sheet.rows()).toHaveLength(2);
    expect(t.sheet.state.emails).toHaveLength(1);
  });

  it('a Sheet outage never fails the visitor: the lead is in the CRM and the outbox row waits for the worker', async () => {
    const t = setup({ relay: true });
    t.sheet.state.lockBusy = true;
    const result = await call(t.handle, post(freeTrial()));
    expect(result.status).toBe(200);
    await t.settle();
    expect(t.store.leads).toHaveLength(1);
    expect(t.store.outboxRows[0].status).toBe('pending');
    expect(t.logged('lead_sheet.delivery_failed')[0]).toMatchObject({ error: 'relay_busy', next_state: 'pending' });
  });

  it('without relay configuration the lead and outbox row are stored and nothing is sent', async () => {
    const t = setup();
    await call(t.handle, post(freeTrial()));
    await t.settle();
    expect(t.store.outboxRows[0].status).toBe('pending');
    expect(t.sheet.rows()).toHaveLength(0);
  });

  it('nothing reaches the outbox or the Sheet when the bot check refuses the request', async () => {
    const t = setup({ relay: true, env: { LEAD_BOT_CHECK: 'enforce', TURNSTILE_SECRET_KEY: 'test-secret' }, siteverify: async () => turnstileReply({ success: false, 'error-codes': ['invalid-input-response'] }) });
    expect((await call(t.handle, post(freeTrial({}, { turnstile_token: 'forged' })))).status).toBe(403);
    await t.settle();
    expect(t.store.outboxRows).toHaveLength(0);
    expect(t.sheet.rows()).toHaveLength(0);
  });
});

describe('logs carry no personal data', () => {
  it('never logs names, phone numbers or messages across success, duplicate and failure paths', async () => {
    const t = setup({ env: { LEAD_BOT_CHECK: 'monitor' } });
    await call(t.handle, post(freeTrial()));
    await call(t.handle, post(freeTrial({ age: '12' })));
    t.store.failInsert = true;
    await call(t.handle, post(freeTrial({ age: '13' })));
    const text = t.logText();
    for (const value of ['Amina', '100 123 4567', '201001234567', 'female teacher']) {
      expect(text).not.toContain(value);
    }
  });
});

describe('Phase 1B.2: approved origins and production-only integrations', () => {
  const REFUSED = { success: false, message: 'This form can only be submitted from the Musliman Academy website.' };
  const refusedOrigins: Array<[string, Record<string, string>]> = [
    ['a landing preview', { Origin: 'https://musliman-academy-landing-git-feature-x-abinragabs-projects.vercel.app' }],
    ['a public-site preview', { Origin: 'https://musliman-academy-public-git-feature-x-abinragabs-projects.vercel.app' }],
    ['a historical preview deployment', { Origin: 'https://musliman-academy-public-a1b2c3d4e-abinragabs-projects.vercel.app' }],
    ['a look-alike host', { Origin: `https://${SITE}.evil.test` }],
    ['plain http', { Origin: `http://${SITE}` }],
    ['an opaque origin', { Origin: 'null' }],
    ['a foreign Referer behind an approved Origin', { Referer: 'https://evil.example/book' }],
  ];

  it('accepts the approved origin: lead stored, one Meta event, CORS granted to that origin only', async () => {
    const t = setup();
    const result = await call(t.handle, post(freeTrial(), { Referer: `${ORIGIN}/en` }));
    expect(result.status).toBe(200);
    expect(result.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(result.headers.get('vary')).toBe('Origin');
    expect(t.store.leads).toHaveLength(1);
    expect(t.metaCalls).toHaveLength(1);
  });

  it.each(refusedOrigins)('refuses %s before anything is read, stored or sent', async (_label, headers) => {
    const t = setup({ env: { LEAD_BOT_CHECK: 'enforce', TURNSTILE_SECRET_KEY: 'test-secret' }, relay: true });
    const result = await call(t.handle, post(freeTrial({}, { turnstile_token: 'good' }), headers));
    await t.settle();
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject(REFUSED);
    expect(result.headers.get('access-control-allow-origin')).toBeNull();
    expect(t.store.leads).toHaveLength(0);
    expect(t.store.activities).toHaveLength(0);
    expect(t.store.outboxRows).toHaveLength(0);
    expect(t.metaCalls).toHaveLength(0);
    expect(t.siteverifyCalls).toHaveLength(0);
    expect(t.sheet.rows()).toHaveLength(0);
    expect(t.logged('submit_lead.rejected')).toEqual([expect.objectContaining({ reason: 'origin' })]);
    // The body was never parsed or validated.
    expect(t.logged('submit_lead.bot_check')).toHaveLength(0);
  });

  it('refuses a request with no Origin (non-browser callers have no path here)', async () => {
    const t = setup();
    const req = new Request('http://localhost/functions/v1/submit-lead', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(freeTrial()) });
    const result = await call(t.handle, req);
    expect(result.status).toBe(403);
    expect(t.logged('submit_lead.rejected')[0]).toMatchObject({ reason: 'origin', rule: 'missing_origin' });
    expect(t.store.leads).toHaveLength(0);
    expect(t.metaCalls).toHaveLength(0);
  });

  it('refuses an exact replay of an accepted submission when it comes from another origin', async () => {
    const t = setup();
    const payload = freeTrial();
    expect((await call(t.handle, post(payload))).status).toBe(200);
    const replay = await call(t.handle, post(payload, { Origin: 'https://musliman-academy-landing-git-x-abinragabs-projects.vercel.app' }));
    expect(replay.status).toBe(403);
    expect(t.store.leads).toHaveLength(1);
    expect(t.metaCalls).toHaveLength(1);
  });

  it('answers the preflight only for the approved origin', async () => {
    const t = setup();
    const preflight = (headers: Record<string, string>) => t.handle(new Request('http://localhost/functions/v1/submit-lead', { method: 'OPTIONS', headers }));
    const ok = await preflight({ Origin: ORIGIN, 'Access-Control-Request-Method': 'POST' });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    for (const headers of [{ Origin: 'https://musliman-academy-public-git-x-abinragabs-projects.vercel.app' }, { Origin: 'null' }, {}]) {
      const refused = await preflight(headers as Record<string, string>);
      expect(refused.status).toBe(403);
      expect(refused.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it('accepts every approved origin listed, and only those', async () => {
    const t = setup({ env: { LEAD_ALLOWED_ORIGINS: `${ORIGIN},https://muslimanacademy.test`, LEAD_ALLOWED_HOSTS: `${SITE},muslimanacademy.test` } });
    expect((await call(t.handle, post(freeTrial(), { Origin: 'https://muslimanacademy.test' }))).status).toBe(200);
    expect((await call(t.handle, post(freeTrial()))).status).toBe(200);
    expect((await call(t.handle, post(freeTrial(), { Origin: 'https://other.muslimanacademy.test' }))).status).toBe(403);
    expect(t.store.leads).toHaveLength(2);
  });

  it.each([
    ['unset', undefined],
    ['a wildcard', 'https://*.vercel.app'],
    ['an origin with a path', `${ORIGIN}/en`],
    ['plain http in production', `http://${SITE}`],
  ])('fails closed with a generic 500 when LEAD_ALLOWED_ORIGINS is %s', async (_label, value) => {
    const t = setup();
    if (value === undefined) delete t.env.LEAD_ALLOWED_ORIGINS;
    else t.env.LEAD_ALLOWED_ORIGINS = value;
    const result = await call(t.handle, post(freeTrial()));
    expect(result.status).toBe(500);
    expect(result.body).toEqual({ success: false, message: 'Could not submit the request. Please try again.', request_id: 'req-1' });
    expect(t.logged('submit_lead.config')).toHaveLength(1);
    expect(t.store.leads).toHaveLength(0);
    expect(t.metaCalls).toHaveLength(0);
  });

  it('staging: stores the lead in its own database but never calls Meta or the Sheet, even with production credentials present', async () => {
    const t = setup({ env: { LEAD_ENVIRONMENT: 'staging' }, relay: true });
    const result = await call(t.handle, post(freeTrial()));
    await t.settle();
    expect(result.status).toBe(200);
    expect(t.store.leads).toHaveLength(1);
    expect(t.metaCalls).toHaveLength(0);
    expect(t.sheet.rows()).toHaveLength(0);
    expect(t.store.outboxRows[0].status).toBe('pending');
    expect(t.logged('submit_lead.meta_skipped')[0]).toMatchObject({ reason: 'non-production environment' });
  });

  it('staging can use its own Sheet relay only when explicitly enabled, and still never Meta', async () => {
    const t = setup({ env: { LEAD_ENVIRONMENT: 'staging', LEAD_SHEET_RELAY_ALLOW_NON_PRODUCTION: 'true' }, relay: true });
    await call(t.handle, post(freeTrial()));
    await t.settle();
    expect(t.store.outboxRows[0].status).toBe('delivered');
    expect(t.metaCalls).toHaveLength(0);
  });

  it('an unset or unknown LEAD_ENVIRONMENT keeps production integrations off and is reported', async () => {
    for (const value of [undefined, 'prod']) {
      const t = setup({ relay: true });
      if (value === undefined) delete t.env.LEAD_ENVIRONMENT;
      else t.env.LEAD_ENVIRONMENT = value;
      const result = await call(t.handle, post(freeTrial()));
      await t.settle();
      expect(result.status).toBe(200);
      expect(t.metaCalls).toHaveLength(0);
      expect(t.sheet.rows()).toHaveLength(0);
      expect(t.logged('submit_lead.config')[0]?.problem).toMatch(/LEAD_ENVIRONMENT/);
    }
  });

  it('local: an http://localhost origin works outside production, without Meta', async () => {
    const t = setup({ env: { LEAD_ENVIRONMENT: 'local', LEAD_ALLOWED_ORIGINS: 'http://localhost:5173', LEAD_ALLOWED_HOSTS: 'localhost' } });
    const result = await call(t.handle, post(freeTrial({}, { event_source_url: undefined }), { Origin: 'http://localhost:5173' }));
    expect(result.status).toBe(200);
    expect(result.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(t.store.leads).toHaveLength(1);
    expect(t.metaCalls).toHaveLength(0);
  });

  it('teacher training from the approved origin is unchanged (stored, never sent to Meta)', async () => {
    const t = setup();
    expect((await call(t.handle, post(training()))).status).toBe(200);
    expect(t.store.leads[0].form_type).toBe('teacher_training');
    expect(t.metaCalls).toHaveLength(0);
  });

  it.each(['en', 'ar', 'es', 'de', 'it', 'ur', 'tr'])('the /%s booking form submits normally from the approved origin', async (lang) => {
    const t = setup();
    const names: Record<string, string> = { ar: 'آمنة يوسف', ur: 'آمنہ یوسف' };
    const payload = freeTrial({ name: names[lang] || 'Amina Yusuf' }, { event_source_url: `${ORIGIN}/${lang}#book-trial`, landing_page: `${ORIGIN}/${lang}?utm_source=facebook` });
    const result = await call(t.handle, post(payload, { Referer: `${ORIGIN}/${lang}` }));
    expect(result.status).toBe(200);
    expect(t.store.leads).toHaveLength(1);
    expect(t.store.leads[0].full_name).toBe(names[lang] || 'Amina Yusuf');
    expect(t.metaCalls).toHaveLength(1);
    expect(JSON.parse(String(t.metaCalls[0].init?.body)).data[0].event_source_url).toBe(`${ORIGIN}/${lang}#book-trial`);
  });
});
