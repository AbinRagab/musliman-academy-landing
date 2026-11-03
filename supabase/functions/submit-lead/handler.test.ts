import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildWebsiteLeadPayload, type LandingBookingLeadData } from '../../../src/landing/services/leadPayload';
import { createSubmitLeadHandler, IdempotencyCache, type LeadRow, type LeadStore, type RecentLead } from './handler.ts';

const PROGRAM_ID = '11111111-2222-4333-8444-555555555555';
const SITE = 'www.muslimanacademy.test';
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

  async insertLead(row: LeadRow) {
    if (this.insertDelayMs) await new Promise((resolve) => setTimeout(resolve, this.insertDelayMs));
    if (this.failInsert) {
      throw { code: '23514', message: 'new row violates check constraint', details: `Failing row contains (${row.full_name}, ${row.whatsapp})` };
    }
    this.sequence += 1;
    const id = `00000000-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`;
    this.leads.push({ ...row, id, created_at: new Date(this.clock()).toISOString() });
    return { id };
  }

  async insertActivity(row: { lead_id: string; action_type: string; description: string; new_value: string }) {
    if (this.failActivity) throw { code: 'XX000', message: 'activity unavailable' };
    this.activities.push(row);
  }
}

type FetchCall = { url: string; init?: RequestInit };

function setup(options: { env?: Record<string, string>; meta?: (call: FetchCall) => Promise<Response>; siteverify?: (call: FetchCall) => Promise<Response>; noStore?: boolean } = {}) {
  let now = Date.parse('2026-11-03T18:00:00Z');
  const clock = () => now;
  const store = new FakeStore(clock);
  const env: Record<string, string> = {
    SUPABASE_URL: 'http://localhost',
    SUPABASE_SERVICE_ROLE_KEY: 'local-only',
    META_PIXEL_ID: '1234567890',
    META_CAPI_ACCESS_TOKEN: 'test-meta-token',
    LEAD_ALLOWED_HOSTS: SITE,
    ...options.env,
  };
  const metaCalls: FetchCall[] = [];
  const siteverifyCalls: FetchCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init };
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
    requestId: () => `req-${++requestCounter}`,
    logger,
    idempotency: new IdempotencyCache(),
  });
  return {
    store,
    env,
    metaCalls,
    siteverifyCalls,
    logs,
    handle,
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
    expect(result.headers.get('access-control-allow-origin')).toBe('*');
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

  it('forgets retry keys after ten minutes', async () => {
    const t = setup();
    const payload = freeTrial();
    await call(t.handle, post(payload));
    t.advance(10 * 60 * 1000 + 1);
    await call(t.handle, post(payload));
    expect(t.store.leads).toHaveLength(2);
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
    const response = await t.handle(new Request('http://localhost/functions/v1/submit-lead', { method }));
    expect(response.status).toBe(status);
    expect(t.store.leads).toHaveLength(0);
  });

  it('answers the CORS preflight', async () => {
    const t = setup();
    const response = await t.handle(new Request('http://localhost/functions/v1/submit-lead', { method: 'OPTIONS' }));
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
      headers: { 'Content-Type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    expect((await t.handle(req)).status).toBe(413);
  });

  it('rejects invalid UTF-8', async () => {
    const t = setup();
    const req = new Request('http://localhost/functions/v1/submit-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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

  it('keeps the lead when the activity log or program lookup fails', async () => {
    const t = setup();
    t.store.failActivity = true;
    t.store.failPrograms = true;
    const result = await call(t.handle, post(freeTrial()));
    expect(result.status).toBe(200);
    expect(t.store.leads[0].program_id).toBeNull();
    expect(t.logged('submit_lead.activity_failed')).toHaveLength(1);
    expect(t.logged('submit_lead.program_lookup_failed')).toHaveLength(1);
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
    await call(t.handle, post(freeTrial({}, { event_source_url: 'https://evil.example/', fbp: 'forged', fbc: 'forged' }), { 'X-Forwarded-For': 'not-an-ip', 'CF-Connecting-IP': '198.51.100.9' }));
    const event = JSON.parse(String(t.metaCalls[0].init?.body)).data[0];
    expect(event.event_source_url).toBeUndefined();
    expect(event.user_data).toEqual({ client_ip_address: '198.51.100.9', client_user_agent: 'Mozilla/5.0 (test)' });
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

  it('enforce without a secret or host list fails closed', async () => {
    const t = setup({ env: { LEAD_BOT_CHECK: 'enforce' } });
    expect((await call(t.handle, post(freeTrial({}, { turnstile_token: 'good' })))).status).toBe(403);
    const u = setup({ env: { LEAD_BOT_CHECK: 'enforce', TURNSTILE_SECRET_KEY: 'test-secret', LEAD_ALLOWED_HOSTS: '' } });
    expect((await call(u.handle, post(freeTrial({}, { turnstile_token: 'good' })))).status).toBe(403);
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
