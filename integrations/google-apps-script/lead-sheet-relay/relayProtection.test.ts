// Sheet protection (dedicated tab, exact header, spreadsheet identity) and the drainOutbox scheduler,
// against the real Code.gs in the Apps Script harness.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { createRelayRuntime, fakeJwt, signRelay } from './appsScriptHarness';

const SECRET = 'local-test-relay-secret-0123456789abcdef0123456789abcdef';
const props = { RELAY_SECRET: SECRET, SHEET_ID: 'local-sheet', ADMIN_EMAIL: 'admissions@example.test' };
const HEADER = [
  'received_at', 'request_id', 'lead_id', 'form_type', 'full_name', 'whatsapp', 'country', 'student_age',
  'program', 'preferred_time', 'message', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'campaign_id', 'adset_id', 'ad_id', 'campaign_name', 'adset_name', 'ad_name', 'landing_page', 'referrer', 'fbclid',
  'meta_event_id', 'submitted_at', 'email_status',
];

function lead(overrides: Record<string, unknown> = {}) {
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

let relay: ReturnType<typeof createRelayRuntime>;
beforeEach(() => {
  relay = createRelayRuntime(props);
});

function post(payload: Record<string, unknown> = lead()) {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID();
  return relay.doPost({ ts, nonce, sig: signRelay(SECRET, ts, nonce, body) }, body);
}

// The two tabs the current (Version 2) script writes, in its column order, with sample rows.
function seedLegacyTabs() {
  const freeTrial = [
    ['Timestamp', 'Type', 'Name', 'WhatsApp', 'Country', 'Age', 'Program', 'Preferred time', 'Message', 'Source', 'Status'],
    ['2026-10-01T09:00:00.000Z', 'Free Trial', 'Existing Parent', '+20 100 000 0001', 'Egypt', '8', 'Quran Reading', 'Evening', 'hello', 'Musliman Academy Website', 'Contacted'],
  ];
  const teacherTraining = [
    ['Timestamp', 'Type', 'Name', 'WhatsApp', 'Country', 'Experience', 'Qualification', 'Goal', 'Preferred time', 'Message', 'Source', 'Status'],
    ['2026-10-02T09:00:00.000Z', 'Teacher Training', 'Existing Teacher', '+20 100 000 0002', 'Egypt', '3 years', 'Ijazah', 'Teach online', 'Weekends', '', 'Musliman Academy Website', 'New'],
  ];
  relay.state.sheets.set('Free Trial Leads', freeTrial);
  relay.state.sheets.set('Teacher Training Leads', teacherTraining);
  return JSON.stringify([freeTrial, teacherTraining]);
}
const legacySnapshot = () => JSON.stringify([relay.rows('Free Trial Leads'), relay.rows('Teacher Training Leads')]);

describe('Sheet protection: dedicated tab and exact header', () => {
  it('writes only to "Website Leads"; both original tabs and their rows stay unchanged', () => {
    const before = seedLegacyTabs();
    const payload = lead();
    post(payload);
    post(payload);
    post(lead({ form_type: 'teacher_training', student_age: '', meta_event_id: '' }));
    relay.state.mailFails = true;
    post();
    expect(legacySnapshot()).toBe(before);
    expect([...relay.state.sheets.keys()].sort()).toEqual(['Free Trial Leads', 'Teacher Training Leads', 'Website Leads']);
    expect(relay.rows()).toHaveLength(4);
  });

  it('ignores a SHEET_NAME property: configuration can never select a legacy tab', () => {
    relay = createRelayRuntime({ ...props, SHEET_NAME: 'Free Trial Leads' });
    const before = seedLegacyTabs();
    expect(post()).toMatchObject({ ok: true, result: 'appended' });
    expect(legacySnapshot()).toBe(before);
    expect(relay.rows()).toHaveLength(2);
  });

  it('creates the tab with the exact header on first use, then accepts it', () => {
    post();
    expect(relay.rows()[0]).toEqual(HEADER);
    expect(post()).toMatchObject({ ok: true, result: 'appended' });
  });

  it('accepts an existing tab whose header is exactly the expected one', () => {
    relay.state.sheets.set('Website Leads', [[...HEADER]]);
    expect(post()).toMatchObject({ ok: true, result: 'appended' });
  });

  const mismatches: Array<[string, () => string[][]]> = [
    ['a renamed column', () => [HEADER.map((name) => (name === 'whatsapp' ? 'phone' : name))]],
    ['a missing column', () => [HEADER.slice(0, -1)]],
    ['an extra column', () => [[...HEADER, 'notes']]],
    ['two columns swapped', () => [[HEADER[1], HEADER[0], ...HEADER.slice(2)]]],
    ['different letter case', () => [HEADER.map((name, index) => (index === 0 ? 'Received_at' : name))]],
    ['no header at all (empty tab)', () => []],
    ['the legacy layout', () => [['Timestamp', 'Type', 'Name', 'WhatsApp', 'Country', 'Age', 'Program', 'Preferred time', 'Message', 'Source', 'Status']]],
    ['data to the right of the header', () => [[...HEADER], [...HEADER.map(() => 'x'), 'stray']]],
  ];
  it.each(mismatches)('refuses to write when the existing tab has %s: no row, no email, tab unchanged', (_label, make) => {
    const tab = make();
    relay.state.sheets.set('Website Leads', tab);
    const before = JSON.stringify(tab);
    expect(post()).toEqual({ ok: false, code: 'sheet_schema_mismatch' });
    expect(JSON.stringify(relay.rows())).toBe(before);
    expect(relay.state.emails).toHaveLength(0);
    expect(relay.state.logs.join(' ')).toContain('header does not match');
  });

  it('a retry after the header is repaired is delivered once, with one email', () => {
    relay.state.sheets.set('Website Leads', [HEADER.slice(0, -1)]);
    const payload = lead();
    expect(post(payload)).toEqual({ ok: false, code: 'sheet_schema_mismatch' });
    relay.state.sheets.set('Website Leads', [[...HEADER]]);
    expect(post(payload)).toMatchObject({ result: 'appended', email: 'sent' });
    expect(post(payload)).toMatchObject({ result: 'duplicate', email: 'sent' });
    expect(relay.rows()).toHaveLength(2);
    expect(relay.state.emails).toHaveLength(1);
  });
});

describe('Sheet protection: spreadsheet identity', () => {
  it('needs SHEET_ID: without it nothing is written', () => {
    relay = createRelayRuntime({ RELAY_SECRET: SECRET });
    expect(post()).toEqual({ ok: false, code: 'not_configured' });
    expect(relay.state.sheets.size).toBe(0);
  });

  it('falls back to the attached spreadsheet only when its id is the expected SHEET_ID', () => {
    relay.state.openByIdFails = true;
    relay.state.attachedSpreadsheetId = 'local-sheet';
    expect(post()).toMatchObject({ ok: true, result: 'appended' });
    expect(relay.rows()).toHaveLength(2);
  });

  it.each([
    ['a different attached spreadsheet', 'another-sheet'],
    ['no attached spreadsheet', null],
  ])('refuses with %s when the configured one cannot be opened', (_label, attached) => {
    relay.state.openByIdFails = true;
    relay.state.attachedSpreadsheetId = attached;
    expect(post()).toEqual({ ok: false, code: 'sheet_unavailable' });
    expect(relay.state.sheets.size).toBe(0);
    expect(relay.state.emails).toHaveLength(0);
  });

  it('uses the configured spreadsheet, never a different attached one', () => {
    relay.state.attachedSpreadsheetId = 'another-sheet';
    expect(post()).toMatchObject({ ok: true, result: 'appended' });
    expect([...relay.state.sheets.keys()]).toEqual(['Website Leads']);
  });
});

describe('scheduler: drainOutbox', () => {
  const TRIGGER_SECRET = 'local-test-worker-trigger-secret-0123456789abcdef0123456789';
  const WORKER_URL = 'https://project.supabase.test/functions/v1/lead-sheet-worker';
  const ANON = fakeJwt('anon');
  const schedulerProps = { ...props, WORKER_URL, WORKER_TRIGGER_SECRET: TRIGGER_SECRET, SUPABASE_ANON_KEY: ANON };
  const healthy = { pending: 0, due: 0, processing: 0, failed: 0, oldest_pending_seconds: 0, email_failed_24h: 0, email_unknown: 0, delivered_24h: 4 };
  const accepted = (health: Record<string, number> | null = healthy) => () => ({ code: 202, body: JSON.stringify({ accepted: true, health }) });

  beforeEach(() => {
    relay = createRelayRuntime(schedulerProps);
    relay.state.urlFetch = accepted();
  });

  it('calls the worker with the anon key for the gateway and the dedicated trigger secret; no alert when healthy', () => {
    expect(relay.drainOutbox()).toEqual({ ok: true, health: healthy, alerted: false });
    expect(relay.state.fetches).toHaveLength(1);
    const [request] = relay.state.fetches;
    expect(request).toMatchObject({ url: WORKER_URL, method: 'post', payload: '{}' });
    expect(request.headers).toEqual({ Authorization: `Bearer ${ANON}`, apikey: ANON, 'x-lead-sheet-worker-secret': TRIGGER_SECRET });
    expect(relay.state.emails).toHaveLength(0);
    expect(relay.state.cache.has('drain:inflight')).toBe(false);
  });

  it.each([
    ['no worker URL', { WORKER_URL: '' }],
    ['a plain-http public URL', { WORKER_URL: 'http://project.supabase.test/functions/v1/lead-sheet-worker' }],
    ['a short trigger secret', { WORKER_TRIGGER_SECRET: 'short' }],
    ['the relay secret reused as the trigger secret', { WORKER_TRIGGER_SECRET: SECRET }],
    ['a JWT (such as the service-role key) as the trigger secret', { WORKER_TRIGGER_SECRET: fakeJwt('service_role') }],
    ['a Supabase secret key as the trigger secret', { WORKER_TRIGGER_SECRET: `sb_secret_${'x'.repeat(40)}` }],
    ['no anon key', { SUPABASE_ANON_KEY: '' }],
    ['the service-role key in place of the anon key', { SUPABASE_ANON_KEY: fakeJwt('service_role') }],
    ['an anon key that is not a JWT', { SUPABASE_ANON_KEY: 'not-a-jwt' }],
  ])('does nothing with %s', (_label, override) => {
    relay = createRelayRuntime({ ...schedulerProps, ...override });
    relay.state.urlFetch = accepted();
    expect(relay.drainOutbox()).toEqual({ ok: false, code: 'not_configured' });
    expect(relay.state.fetches).toHaveLength(0);
  });

  it('skips a run while another is in flight, and never needs the script lock the relay uses', () => {
    relay.state.cache.set('drain:inflight', '1');
    expect(relay.drainOutbox()).toEqual({ ok: false, code: 'overlap' });
    expect(relay.state.fetches).toHaveLength(0);
    relay.state.cache.delete('drain:inflight');
    relay.state.lockBusy = true;
    expect(relay.drainOutbox()).toMatchObject({ ok: true });
  });

  it.each([
    ['a refused trigger secret', () => ({ code: 401, body: '{"error":"Unauthorized."}' }), 'http_401'],
    ['a gateway JWT rejection', () => ({ code: 401, body: '{"msg":"Invalid JWT"}' }), 'http_401'],
    ['a worker that is not configured', () => ({ code: 503, body: '{}' }), 'http_503'],
    ['a rate limit', () => ({ code: 429, body: '' }), 'http_429'],
    ['an HTML page', () => ({ code: 202, body: '<html></html>' }), 'unexpected_response'],
    ['a 200 instead of 202', () => ({ code: 200, body: '{"accepted":true}' }), 'http_200'],
    ['a network error or an exhausted UrlFetch quota', () => { throw new Error('Service invoked too many times for one day: urlfetch.'); }, 'fetch_failed'],
  ])('survives %s without throwing, and clears the in-flight marker', (_label, response, code) => {
    relay.state.urlFetch = response as () => { code: number; body: string };
    expect(relay.drainOutbox()).toEqual({ ok: false, code, alerted: false });
    expect(relay.state.cache.has('drain:inflight')).toBe(false);
  });

  it('alerts after 3 failed runs in a row, at most once per 6 hours, and resets after a success', () => {
    relay.state.urlFetch = () => ({ code: 401, body: '' });
    expect(relay.drainOutbox()).toMatchObject({ alerted: false });
    expect(relay.drainOutbox()).toMatchObject({ alerted: false });
    expect(relay.drainOutbox()).toMatchObject({ alerted: true });
    expect(relay.drainOutbox()).toMatchObject({ alerted: false });
    expect(relay.state.emails).toHaveLength(1);
    expect(relay.state.emails[0]).toMatchObject({ to: 'admissions@example.test', subject: 'Website lead delivery needs attention' });
    expect(relay.state.emails[0].body).toContain('3 times in a row');
    relay.state.urlFetch = accepted();
    relay.drainOutbox();
    expect(relay.state.cache.has('drain:failures')).toBe(false);
  });

  it.each([
    ['failed rows', { failed: 2 }, '2 lead(s) could not be copied'],
    ['a lead waiting longer than 30 minutes', { pending: 1, oldest_pending_seconds: 31 * 60 }, 'waited 31 minutes'],
    ['failed notification emails', { email_failed_24h: 1 }, 'notification email(s) failed'],
    ['an unknown email state', { email_unknown: 1 }, 'unknown email state'],
  ])('alerts on %s, with counts only and as plain text, once per 6 hours', (_label, counts, text) => {
    relay.state.urlFetch = accepted({ ...healthy, ...counts });
    expect(relay.drainOutbox()).toMatchObject({ ok: true, alerted: true });
    expect(relay.state.emails).toHaveLength(1);
    expect(relay.state.emails[0].body).toContain(text);
    expect(relay.state.emails[0].htmlBody).toBeUndefined();
    relay.drainOutbox();
    expect(relay.state.emails).toHaveLength(1);
  });

  it('does not alert on a short backlog, and honours ALERT_PENDING_MINUTES and ALERT_EMAIL', () => {
    relay.state.urlFetch = accepted({ ...healthy, pending: 3, oldest_pending_seconds: 10 * 60 });
    expect(relay.drainOutbox()).toMatchObject({ alerted: false });
    relay = createRelayRuntime({ ...schedulerProps, ALERT_PENDING_MINUTES: '5', ALERT_EMAIL: 'ops@example.test' });
    relay.state.urlFetch = accepted({ ...healthy, pending: 3, oldest_pending_seconds: 10 * 60 });
    expect(relay.drainOutbox()).toMatchObject({ alerted: true });
    expect(relay.state.emails[0].to).toBe('ops@example.test');
  });

  it('alerts when the worker cannot report health', () => {
    relay.state.urlFetch = accepted(null);
    expect(relay.drainOutbox()).toMatchObject({ ok: true, health: null, alerted: true });
  });

  it('a failing alert email or a missing recipient never breaks the run', () => {
    relay.state.urlFetch = accepted({ ...healthy, failed: 1 });
    relay.state.mailFails = true;
    expect(relay.drainOutbox()).toMatchObject({ ok: true, alerted: false });
    relay = createRelayRuntime({ RELAY_SECRET: SECRET, SHEET_ID: 'local-sheet', WORKER_URL, WORKER_TRIGGER_SECRET: TRIGGER_SECRET, SUPABASE_ANON_KEY: ANON });
    relay.state.urlFetch = accepted({ ...healthy, failed: 1 });
    expect(relay.drainOutbox()).toMatchObject({ ok: true, alerted: false });
    expect(relay.state.logs.join(' ')).toContain('alert not sent');
  });

  it('never touches the Sheet itself', () => {
    seedLegacyTabs();
    const before = legacySnapshot();
    relay.state.urlFetch = accepted({ ...healthy, failed: 1 });
    relay.drainOutbox();
    expect(legacySnapshot()).toBe(before);
    expect(relay.state.sheets.has('Website Leads')).toBe(false);
  });
});

describe('configuration stays out of the source', () => {
  const source = readFileSync(join(__dirname, 'Code.gs'), 'utf8');
  it.each([
    ['a Supabase project URL', /https:\/\/[a-z0-9]{20}\.supabase\.co/],
    ['a JWT or a Supabase key', /eyJ[\w-]{10,}|sb_(secret|publishable)_\w+/],
    ['an Apps Script deployment URL', /script\.google\.com\/macros/],
    ['an email address', /[\w.+-]+@[\w-]+\.[a-z]{2,}/i],
    ['a spreadsheet or deployment id', /[\w-]{40,}/],
  ])('Code.gs contains no %s', (_label, pattern) => {
    expect(source).not.toMatch(pattern);
  });
});
