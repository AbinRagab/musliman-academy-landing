import { describe, expect, it } from 'vitest';
import { buildWebsiteLeadPayload, type LandingBookingLeadData } from '../../../src/landing/services/leadPayload';
import { isIpAddress, normalizeFormType, parseAllowedHosts, validateSubmission } from './validation.ts';

const allowedHosts = ['www.muslimanacademy.test'];

const freeTrialForm: LandingBookingLeadData = {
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
};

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

const attribution = {
  utm_source: 'facebook',
  utm_medium: 'paid_social',
  utm_campaign: 'quran-reading-nov',
  utm_content: 'video-a',
  utm_term: 'quran classes',
  campaign_id: '120200000000001',
  adset_id: '120200000000002',
  ad_id: '120200000000003',
  campaign_name: 'Quran Reading Nov',
  adset_name: 'Parents UK',
  ad_name: 'Video A',
  landing_page: 'https://www.muslimanacademy.test/en?utm_source=facebook',
  referrer: 'https://l.facebook.com/',
  fbclid: 'IwAR0abcDEF123',
};

const metaTracking = {
  meta_event_id: '6f1c2a5e-3b7d-4e8f-9a0b-1c2d3e4f5a6b',
  event_source_url: 'https://www.muslimanacademy.test/en#book-trial',
  fbp: 'fb.1.1730000000000.1234567890',
  fbc: 'fb.1.1730000000000.IwAR0abcDEF123',
};

const freeTrialPayload = () => ({ ...buildWebsiteLeadPayload(freeTrialForm, false), ...attribution, ...metaTracking });
const trainingPayload = () => ({ ...buildWebsiteLeadPayload(trainingForm, true), ...attribution });

function expectOk(payload: unknown, hosts = allowedHosts) {
  const result = validateSubmission(payload, { allowedHosts: hosts });
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`);
  return result.value;
}

function expectRejected(payload: unknown, field: string) {
  const result = validateSubmission(payload, { allowedHosts });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.field).toBe(field);
}

describe('validateSubmission with the real booking-form payloads', () => {
  it('accepts the free-trial form payload, attribution and Meta tracking unchanged', () => {
    const value = expectOk(freeTrialPayload());
    expect(value.lead).toMatchObject({
      fullName: 'Amina Yusuf',
      whatsapp: '+20 100 123 4567',
      whatsappDigits: '201001234567',
      country: 'Egypt',
      studentAge: '9',
      programInput: 'Quran Reading',
      preferredTime: 'Weekday evenings',
      message: 'Prefers a female teacher.',
      formType: 'free_trial',
      leadType: 'student',
    });
    expect(value.lead.attribution).toEqual(attribution);
    expect(value.meta).toEqual({
      eventId: metaTracking.meta_event_id,
      eventSourceUrl: metaTracking.event_source_url,
      fbp: metaTracking.fbp,
      fbc: metaTracking.fbc,
    });
    expect(value.adjustments).toEqual([]);
    expect(value.honeypotFilled).toBe(false);
  });

  it('accepts the teacher-training form payload with its combined message and no Meta data', () => {
    const value = expectOk(trainingPayload());
    expect(value.lead.formType).toBe('teacher_training');
    expect(value.lead.leadType).toBe('teacher_training');
    expect(value.lead.programInput).toBe('Teacher Training');
    expect(value.lead.studentAge).toBeNull();
    expect(value.lead.message).toContain('Experience: Three plus years');
    expect(value.lead.message).toContain('\n');
    expect(value.meta).toEqual({});
  });

  it('keeps the legacy form-type spellings the function accepted before', () => {
    expect(normalizeFormType('Free Trial')).toBe('free_trial');
    expect(normalizeFormType('trial')).toBe('free_trial');
    expect(normalizeFormType('Teacher Training')).toBe('teacher_training');
    expect(normalizeFormType('newsletter')).toBe('');
  });

  it('derives the stored lead type from the form type, as before', () => {
    expect(expectOk({ ...freeTrialPayload(), lead_type: 'teacher_training' }).lead.leadType).toBe('student');
  });

  it('ignores unknown fields and drops a client-supplied source', () => {
    const value = expectOk({ ...freeTrialPayload(), source: 'partner-api', is_admin: true, status: 'won' });
    expect(value.lead).not.toHaveProperty('source');
    expect(JSON.stringify(value)).not.toContain('partner-api');
  });
});

describe('validateSubmission rejects malformed input', () => {
  it.each([null, [], 'text', 42, true])('rejects a non-object body (%j)', (payload) => {
    expectRejected(payload, 'body');
  });

  it.each(['full_name', 'whatsapp', 'country', 'form_type', 'lead_type'])('requires %s', (field) => {
    const payload: Record<string, unknown> = freeTrialPayload();
    delete payload[field];
    expectRejected(payload, field);
  });

  it('rejects blank required values', () => {
    expectRejected({ ...freeTrialPayload(), full_name: '   ' }, 'full_name');
  });

  it.each([
    ['full_name', 123],
    ['whatsapp', ['+201001234567']],
    ['country', { name: 'Egypt' }],
    ['message', {}],
    ['student_age', 9],
    ['preferred_time', false],
  ])('rejects a non-string %s', (field, value) => {
    expectRejected({ ...freeTrialPayload(), [field]: value }, field);
  });

  it('rejects unknown form and lead types', () => {
    expectRejected({ ...freeTrialPayload(), form_type: 'newsletter' }, 'form_type');
    expectRejected({ ...freeTrialPayload(), lead_type: 'admin' }, 'lead_type');
  });

  it.each([
    ['call me maybe', 'letters'],
    ['12345', 'too few digits'],
    ['+1234567890123456', 'too many digits'],
    ['+20 100 123 4567; drop table', 'punctuation'],
  ])('rejects the WhatsApp number %j (%s)', (whatsapp) => {
    expectRejected({ ...freeTrialPayload(), whatsapp }, 'whatsapp');
  });

  it.each(['+20 100 123 4567', '(555) 123-4567', '00447700900123', '0100.123.4567', '+971 50/123 4567'])('accepts the WhatsApp format %j', (whatsapp) => {
    expect(expectOk({ ...freeTrialPayload(), whatsapp }).lead.whatsapp).toBe(whatsapp);
  });

  it.each(['2', '101', 'abc', '7.5', '-4', '1e1'])('rejects the student age %j', (age) => {
    expectRejected({ ...freeTrialPayload(), student_age: age }, 'student_age');
  });

  it.each(['3', '9', '100'])('accepts the student age %j', (age) => {
    expect(expectOk({ ...freeTrialPayload(), student_age: age }).lead.studentAge).toBe(age);
  });

  it('rejects over-long free text but accepts the form maximums', () => {
    expectRejected({ ...freeTrialPayload(), full_name: 'a'.repeat(121) }, 'full_name');
    expectRejected({ ...freeTrialPayload(), message: 'a'.repeat(4001) }, 'message');
    expectRejected({ ...freeTrialPayload(), country: 'a'.repeat(101) }, 'country');
    expect(expectOk({ ...freeTrialPayload(), full_name: 'a'.repeat(120), message: 'a'.repeat(4000) }).lead.message).toHaveLength(4000);
  });
});

describe('validateSubmission normalizes optional fields', () => {
  it('strips control characters and folds line breaks in single-line fields', () => {
    const value = expectOk({ ...freeTrialPayload(), full_name: 'Amina\u0000 Yusuf\u0007', preferred_time: 'Mon\nWed', message: 'Line 1\nLine 2\u0008' });
    expect(value.lead.fullName).toBe('Amina Yusuf');
    expect(value.lead.preferredTime).toBe('Mon Wed');
    expect(value.lead.message).toBe('Line 1\nLine 2');
  });

  it('truncates over-long attribution instead of rejecting the lead', () => {
    const value = expectOk({ ...freeTrialPayload(), utm_campaign: 'x'.repeat(5000), landing_page: `https://www.muslimanacademy.test/${'p'.repeat(2000)}` });
    expect(value.lead.attribution.utm_campaign).toHaveLength(1000);
    expect(value.lead.attribution.landing_page).toHaveLength(1000);
    expect(value.adjustments).toEqual(expect.arrayContaining(['utm_campaign:truncated', 'landing_page:truncated']));
  });

  it('drops non-string attribution values and keeps the rest', () => {
    const value = expectOk({ ...freeTrialPayload(), utm_source: { evil: true }, utm_medium: 7 });
    expect(value.lead.attribution.utm_source).toBeUndefined();
    expect(value.lead.attribution.utm_medium).toBeUndefined();
    expect(value.lead.attribution.utm_campaign).toBe('quran-reading-nov');
    expect(value.adjustments).toEqual(expect.arrayContaining(['utm_source:dropped', 'utm_medium:dropped']));
  });

  it('keeps a valid program id and drops a malformed one', () => {
    expect(expectOk({ ...freeTrialPayload(), program_id: 'A1B2C3D4-E5F6-4A7B-8C9D-0E1F2A3B4C5D' }).lead.programId).toBe('a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d');
    const dropped = expectOk({ ...freeTrialPayload(), program_id: "1' or '1'='1" });
    expect(dropped.lead.programId).toBeNull();
    expect(dropped.adjustments).toContain('program_id:dropped');
  });
});

describe('validateSubmission validates Meta CAPI inputs without losing the lead', () => {
  it('accepts the fallback event id format from metaPixel.ts', () => {
    expect(expectOk({ ...freeTrialPayload(), meta_event_id: 'meta-1730000000000-k3j2h1g0' }).meta.eventId).toBe('meta-1730000000000-k3j2h1g0');
  });

  it.each(['short', 'has spaces in it', '<script>alert(1)</script>', 'x'.repeat(101)])('drops the event id %j', (id) => {
    const value = expectOk({ ...freeTrialPayload(), meta_event_id: id });
    expect(value.meta.eventId).toBeUndefined();
    expect(value.adjustments).toContain('meta_event_id:dropped');
  });

  it.each([
    'http://www.muslimanacademy.test/en',
    'https://evil.example/en',
    'javascript:alert(1)',
    'not a url',
  ])('drops the event source URL %j', (url) => {
    expect(expectOk({ ...freeTrialPayload(), event_source_url: url }).meta.eventSourceUrl).toBeUndefined();
  });

  it('accepts any https event source URL while no host list is configured', () => {
    expect(expectOk({ ...freeTrialPayload(), event_source_url: 'https://preview.example/en' }, []).meta.eventSourceUrl).toBe('https://preview.example/en');
  });

  it.each([
    ['fbp', 'fb.1.1730000000000'],
    ['fbp', 'fb.1.123.456'],
    ['fbc', 'fb.1.1730000000000.<x>'],
    ['fbc', `fb.1.1730000000000.${'a'.repeat(600)}`],
  ])('drops the malformed %s %j', (field, value) => {
    const result = expectOk({ ...freeTrialPayload(), [field]: value });
    expect(result.meta[field as 'fbp' | 'fbc']).toBeUndefined();
    expect(result.adjustments).toContain(`${field}:dropped`);
  });

  it('never carries Meta data for teacher training', () => {
    expect(expectOk({ ...trainingPayload(), ...metaTracking }).meta).toEqual({});
  });
});

describe('validateSubmission bot-check inputs', () => {
  it('flags a filled honeypot and reads a Turnstile token', () => {
    const value = expectOk({ ...freeTrialPayload(), company_website: 'https://spam.example', turnstile_token: 'token-value' });
    expect(value.honeypotFilled).toBe(true);
    expect(value.turnstileToken).toBe('token-value');
  });

  it('treats an empty honeypot as not filled and drops an over-long token', () => {
    const value = expectOk({ ...freeTrialPayload(), company_website: '  ', turnstile_token: 't'.repeat(2049) });
    expect(value.honeypotFilled).toBe(false);
    expect(value.turnstileToken).toBeUndefined();
  });

  it('accepts only UUID submission ids', () => {
    expect(expectOk({ ...freeTrialPayload(), submission_id: '0B1C2D3E-4F5A-4B6C-8D7E-9F0A1B2C3D4E' }).submissionId).toBe('0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e');
    expect(expectOk({ ...freeTrialPayload(), submission_id: 'retry-1' }).submissionId).toBeUndefined();
  });
});

describe('helpers', () => {
  it('parses the allowed host list', () => {
    expect(parseAllowedHosts(' WWW.Example.test, example.test ,,')).toEqual(['www.example.test', 'example.test']);
    expect(parseAllowedHosts(undefined)).toEqual([]);
  });

  it.each(['203.0.113.7', '2001:db8::1', '::1'])('recognizes the IP %j', (ip) => {
    expect(isIpAddress(ip)).toBe(true);
  });

  it.each(['', 'unknown', '999.1.1.1', '203.0.113', 'fe80::1%eth0', '1.2.3.4, 5.6.7.8'])('rejects the IP %j', (ip) => {
    expect(isIpAddress(ip)).toBe(false);
  });
});
