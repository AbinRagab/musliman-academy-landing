// Pure request validation for submit-lead. No Deno or network APIs, so it runs under Vitest as well.

export const MAX_BODY_BYTES = 16 * 1024;
export const MAX_ATTRIBUTION_LENGTH = 1000;

export const marketingAttributionFields = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'campaign_id',
  'adset_id',
  'ad_id',
  'campaign_name',
  'adset_name',
  'ad_name',
  'landing_page',
  'referrer',
  'fbclid',
] as const;

export type MarketingAttributionField = (typeof marketingAttributionFields)[number];
export type FormType = 'free_trial' | 'teacher_training';

export type ValidatedLead = {
  fullName: string;
  whatsapp: string;
  whatsappDigits: string;
  country: string;
  studentAge: string | null;
  programId: string | null;
  programInput: string | null;
  preferredTime: string | null;
  message: string | null;
  formType: FormType;
  leadType: 'student' | 'teacher_training';
  attribution: Partial<Record<MarketingAttributionField, string>>;
};

export type ValidatedMeta = {
  eventId?: string;
  eventSourceUrl?: string;
  fbp?: string;
  fbc?: string;
};

export type ValidatedSubmission = {
  lead: ValidatedLead;
  meta: ValidatedMeta;
  honeypotFilled: boolean;
  turnstileToken?: string;
  submissionId?: string;
  // Fields that were present but dropped or shortened, for logs only (names, never values).
  adjustments: string[];
};

export type ValidationFailure = { field: string; reason: string };

export type ValidationResult =
  | { ok: true; value: ValidatedSubmission }
  | { ok: false; error: ValidationFailure };

// Generous limits: every value the booking form can produce is far below them.
const limits = {
  fullName: 120,
  whatsapp: 40,
  country: 100,
  program: 150,
  programId: 64,
  preferredTime: 150,
  message: 4000,
  turnstileToken: 2048,
  eventSourceUrl: 1000,
  fbCookie: 500,
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// crypto.randomUUID() ids and the `meta-<ms>-<base36>` fallback from src/landing/services/metaPixel.ts.
const metaEventIdPattern = /^[A-Za-z0-9._-]{8,100}$/;
const fbpPattern = /^fb\.\d\.\d{10,16}\.\d{1,30}$/;
const fbcPattern = /^fb\.\d\.\d{10,16}\.[A-Za-z0-9_-]{1,450}$/;
const whatsappPattern = /^[0-9+()\-./\s]+$/;
// C0 and C1 controls except tab, newline and carriage return, which a textarea can produce.
const controlCharacters = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripControls(value: string) {
  return value.replace(controlCharacters, '');
}

type TextResult = { ok: true; value?: string } | { ok: false; error: ValidationFailure };

// Absent or blank gives undefined; a non-string or an over-long value is an error.
function readText(payload: Record<string, unknown>, keys: string[], max: number, singleLine: boolean): TextResult {
  for (const key of keys) {
    const raw = payload[key];

    if (raw === undefined || raw === null) {
      continue;
    }

    if (typeof raw !== 'string') {
      return { ok: false, error: { field: key, reason: 'must be a string' } };
    }

    let value = stripControls(raw);
    if (singleLine) {
      value = value.replace(/[\r\n\t]+/g, ' ');
    }
    value = value.trim();

    if (!value) {
      continue;
    }

    if (value.length > max) {
      return { ok: false, error: { field: key, reason: `must be at most ${max} characters` } };
    }

    return { ok: true, value };
  }

  return { ok: true, value: undefined };
}

// Optional values that are never worth rejecting a lead for: invalid ones are dropped.
function readOptionalLoose(payload: Record<string, unknown>, key: string) {
  const raw = payload[key];
  if (typeof raw !== 'string') {
    return undefined;
  }
  const value = stripControls(raw).trim();
  return value || undefined;
}

export function normalizeFormType(raw: string): FormType | '' {
  const value = raw.trim().toLowerCase();

  if (value === 'teacher_training' || value === 'teacher training' || /training/i.test(value)) {
    return 'teacher_training';
  }

  if (value === 'free_trial' || value === 'free trial' || value === 'trial') {
    return 'free_trial';
  }

  return '';
}

export function whatsappDigits(value: string) {
  return value.replace(/\D/g, '');
}

function hostAllowed(hostname: string, allowedHosts: string[]) {
  return allowedHosts.length === 0 || allowedHosts.includes(hostname.toLowerCase());
}

export function parseAllowedHosts(value: string | undefined) {
  return (value || '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
}

export function validateSubmission(payload: unknown, options: { allowedHosts: string[] }): ValidationResult {
  if (!isPlainObject(payload)) {
    return { ok: false, error: { field: 'body', reason: 'must be a JSON object' } };
  }

  const adjustments: string[] = [];
  const fail = (error: ValidationFailure): ValidationResult => ({ ok: false, error });

  const fullName = readText(payload, ['full_name', 'name'], limits.fullName, true);
  if (!fullName.ok) return fail(fullName.error);
  const whatsapp = readText(payload, ['whatsapp'], limits.whatsapp, true);
  if (!whatsapp.ok) return fail(whatsapp.error);
  const country = readText(payload, ['country'], limits.country, true);
  if (!country.ok) return fail(country.error);
  const formTypeRaw = readText(payload, ['form_type'], 64, true);
  if (!formTypeRaw.ok) return fail(formTypeRaw.error);
  const leadTypeRaw = readText(payload, ['lead_type'], 64, true);
  if (!leadTypeRaw.ok) return fail(leadTypeRaw.error);

  for (const [field, result] of [['full_name', fullName], ['whatsapp', whatsapp], ['country', country], ['form_type', formTypeRaw], ['lead_type', leadTypeRaw]] as const) {
    if (!result.value) {
      return fail({ field, reason: 'is required' });
    }
  }

  const formType = normalizeFormType(formTypeRaw.value as string);
  if (!formType) {
    return fail({ field: 'form_type', reason: 'must be free_trial or teacher_training' });
  }

  // The stored lead type is derived from the form type, as before; the client value must still be one of the two.
  if (!['student', 'teacher_training'].includes(leadTypeRaw.value as string)) {
    return fail({ field: 'lead_type', reason: 'must be student or teacher_training' });
  }

  const whatsappValue = whatsapp.value as string;
  const digits = whatsappDigits(whatsappValue);
  if (!whatsappPattern.test(whatsappValue) || digits.length < 6 || digits.length > 15) {
    return fail({ field: 'whatsapp', reason: 'must be a phone number with 6 to 15 digits' });
  }

  const studentAge = readText(payload, ['student_age', 'studentAge'], 16, true);
  if (!studentAge.ok) return fail(studentAge.error);
  if (studentAge.value !== undefined) {
    const age = Number(studentAge.value);
    // The same rule as the booking form (LandingPage.tsx).
    if (!/^\d{1,3}$/.test(studentAge.value) || !Number.isInteger(age) || age < 3 || age > 100) {
      return fail({ field: 'student_age', reason: 'must be a whole number from 3 to 100' });
    }
  }

  const program = readText(payload, ['program'], limits.program, true);
  if (!program.ok) return fail(program.error);
  const preferredTime = readText(payload, ['preferred_time', 'preferredTime'], limits.preferredTime, true);
  if (!preferredTime.ok) return fail(preferredTime.error);
  const message = readText(payload, ['message'], limits.message, false);
  if (!message.ok) return fail(message.error);

  const programIdRaw = readText(payload, ['program_id', 'programId'], limits.programId, true);
  if (!programIdRaw.ok) return fail(programIdRaw.error);
  let programId: string | null = null;
  if (programIdRaw.value) {
    if (uuidPattern.test(programIdRaw.value)) {
      programId = programIdRaw.value.toLowerCase();
    } else {
      adjustments.push('program_id:dropped');
    }
  }

  const attribution: ValidatedLead['attribution'] = {};
  for (const field of marketingAttributionFields) {
    const raw = payload[field];
    if (raw === undefined || raw === null) {
      continue;
    }
    if (typeof raw !== 'string') {
      adjustments.push(`${field}:dropped`);
      continue;
    }
    const value = stripControls(raw).replace(/[\r\n\t]+/g, ' ').trim();
    if (!value) {
      continue;
    }
    // Attribution is never a reason to lose a lead: over-long values are shortened, as the site does.
    if (value.length > MAX_ATTRIBUTION_LENGTH) {
      adjustments.push(`${field}:truncated`);
    }
    attribution[field] = value.slice(0, MAX_ATTRIBUTION_LENGTH);
  }

  const meta: ValidatedMeta = {};
  if (formType === 'free_trial') {
    const eventId = readOptionalLoose(payload, 'meta_event_id');
    if (eventId) {
      if (metaEventIdPattern.test(eventId)) meta.eventId = eventId;
      else adjustments.push('meta_event_id:dropped');
    }

    const eventSourceUrl = readOptionalLoose(payload, 'event_source_url');
    if (eventSourceUrl) {
      let accepted = false;
      if (eventSourceUrl.length <= limits.eventSourceUrl) {
        try {
          const url = new URL(eventSourceUrl);
          accepted = url.protocol === 'https:' && hostAllowed(url.hostname, options.allowedHosts);
        } catch {
          accepted = false;
        }
      }
      if (accepted) meta.eventSourceUrl = eventSourceUrl;
      else adjustments.push('event_source_url:dropped');
    }

    const fbp = readOptionalLoose(payload, 'fbp');
    if (fbp) {
      if (fbp.length <= limits.fbCookie && fbpPattern.test(fbp)) meta.fbp = fbp;
      else adjustments.push('fbp:dropped');
    }

    const fbc = readOptionalLoose(payload, 'fbc');
    if (fbc) {
      if (fbc.length <= limits.fbCookie && fbcPattern.test(fbc)) meta.fbc = fbc;
      else adjustments.push('fbc:dropped');
    }
  }

  // Bot-check inputs. The current site sends neither; they are read only when present.
  const honeypotRaw = payload.company_website;
  const honeypotFilled = typeof honeypotRaw === 'string' ? honeypotRaw.trim() !== '' : honeypotRaw !== undefined && honeypotRaw !== null;

  let turnstileToken: string | undefined;
  const tokenRaw = payload.turnstile_token;
  if (typeof tokenRaw === 'string' && tokenRaw.trim()) {
    if (tokenRaw.length <= limits.turnstileToken) turnstileToken = tokenRaw.trim();
    else adjustments.push('turnstile_token:dropped');
  }

  let submissionId: string | undefined;
  const submissionRaw = readOptionalLoose(payload, 'submission_id');
  if (submissionRaw) {
    if (uuidPattern.test(submissionRaw)) submissionId = submissionRaw.toLowerCase();
    else adjustments.push('submission_id:dropped');
  }

  const programInput = formType === 'teacher_training' ? 'Teacher Training' : program.value || null;

  return {
    ok: true,
    value: {
      lead: {
        fullName: fullName.value as string,
        whatsapp: whatsappValue,
        whatsappDigits: digits,
        country: country.value as string,
        studentAge: studentAge.value ?? null,
        programId,
        programInput,
        preferredTime: preferredTime.value ?? null,
        message: message.value ?? null,
        formType,
        leadType: formType === 'teacher_training' ? 'teacher_training' : 'student',
        attribution,
      },
      meta,
      honeypotFilled,
      turnstileToken,
      submissionId,
      adjustments,
    },
  };
}

const ipv4Pattern = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function isIpAddress(value: string) {
  if (ipv4Pattern.test(value)) {
    return true;
  }
  if (!value.includes(':') || value.length > 45 || !/^[0-9a-f:.]+$/i.test(value)) {
    return false;
  }
  try {
    // The URL parser accepts only well-formed IPv6 literals.
    new URL(`http://[${value}]/`);
    return true;
  } catch {
    return false;
  }
}
