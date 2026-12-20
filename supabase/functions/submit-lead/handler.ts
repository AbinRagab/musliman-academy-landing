// submit-lead request handling, independent of Deno and supabase-js so it can be tested under Vitest.
// index.ts wires it to the Supabase runtime.

import { leadEnvironment, metaAllowed } from '../_shared/leadEnvironment.ts';
import { processLeadSheetOutbox, relayConfig, type OutboxStore } from '../_shared/leadSheetRelay.ts';
import { checkRequestOrigin, parseOriginPolicy } from './origin.ts';
import {
  MAX_BODY_BYTES,
  isIpAddress,
  marketingAttributionFields,
  parseAllowedHosts,
  validateSubmission,
  whatsappDigits,
  type FormType,
  type MarketingAttributionField,
  type ValidatedSubmission,
} from './validation.ts';

export type LeadRow = {
  full_name: string;
  whatsapp: string;
  country: string;
  student_age: string | null;
  program_id: string | null;
  program_name: string | null;
  preferred_time: string | null;
  message: string | null;
  source: 'website';
  form_type: FormType;
  lead_type: 'student' | 'teacher_training';
  status: 'new';
  lead_priority: 'normal';
} & Record<MarketingAttributionField, string | null>;

export type RecentLead = {
  id: string;
  whatsapp: string | null;
  full_name: string | null;
  student_age: string | null;
  program_name: string | null;
};

export type SubmitLeadInput = {
  submissionKey: string;
  requestId: string;
  row: LeadRow;
  activityDescription: string;
  sheetPayload: Record<string, unknown>;
};

export interface LeadStore {
  findProgramById(id: string): Promise<string | null>;
  listPrograms(): Promise<Array<{ id: string; name: string | null; slug: string | null }>>;
  findRecentLeads(formType: FormType, sinceIso: string, limit: number): Promise<RecentLead[]>;
  // One transaction: lead, "created" activity and Sheet outbox row (public.submit_website_lead).
  // A second call with the same submission key returns the first lead with replayed = true.
  submitLead(input: SubmitLeadInput): Promise<{ leadId: string; replayed: boolean }>;
  outbox(): OutboxStore;
}

type Logger = Pick<Console, 'info' | 'warn' | 'error'>;

export type HandlerDeps = {
  // Null when the Supabase environment variables are missing.
  createStore: () => LeadStore | null;
  env: (name: string) => string | undefined;
  fetch: typeof fetch;
  now: () => number;
  requestId: () => string;
  logger: Logger;
  idempotency: IdempotencyCache;
  // Keeps work alive after the response (EdgeRuntime.waitUntil in Supabase).
  background: (work: Promise<unknown>) => void;
};

type Outcome = { status: number; body: Record<string, unknown> };

// CORS is granted only to an approved origin (echoed back, never "*"), so browsers on other sites
// cannot even send the POST after their preflight. CORS is not the protection itself: the server
// refuses unapproved origins before reading the body (see origin.ts).
function corsHeaders(origin?: string): Record<string, string> {
  if (!origin) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

const ORIGIN_REFUSED_MESSAGE = 'This form can only be submitted from the Musliman Academy website.';

const META_TIMEOUT_MS = 4000;
const TURNSTILE_TIMEOUT_MS = 5000;
const DUPLICATE_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const DUPLICATE_SCAN_LIMIT = 200;
const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

function respond(outcome: Outcome, origin?: string) {
  return new Response(JSON.stringify(outcome.body), {
    status: outcome.status,
    headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' },
  });
}

function failure(status: number, message: string, requestId: string): Outcome {
  return { status, body: { success: false, message, request_id: requestId } };
}

const success: Outcome = { status: 200, body: { success: true } };

// Best-effort replay protection for exact retries (the same submission id or Meta event id).
// It lives in one isolate only; database-backed idempotency needs a reviewed migration (plan P3).
export class IdempotencyCache {
  private entries = new Map<string, { expiresAt: number; outcome: Promise<Outcome> }>();

  constructor(private ttlMs = 10 * 60 * 1000, private maxEntries = 1000) {}

  get(key: string, now: number) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.outcome;
  }

  set(key: string, outcome: Promise<Outcome>, now: number) {
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { expiresAt: now + this.ttlMs, outcome });
  }

  delete(key: string) {
    this.entries.delete(key);
  }
}

type BotMode = 'off' | 'monitor' | 'enforce';

function botMode(deps: HandlerDeps): BotMode {
  const raw = (deps.env('LEAD_BOT_CHECK') || 'off').trim().toLowerCase();
  if (raw === 'off' || raw === 'monitor' || raw === 'enforce') return raw;
  deps.logger.error('submit_lead.config', { problem: 'LEAD_BOT_CHECK must be off, monitor or enforce; treating as off' });
  return 'off';
}

type TurnstileVerdict =
  | 'pass'
  | 'missing_token'
  | 'not_configured'
  | 'rejected'
  | 'hostname_mismatch'
  | 'action_mismatch'
  | 'testing_key_rejected'
  | 'unavailable';

type TurnstileResult = { verdict: TurnstileVerdict; errorCodes?: string[]; hostname?: string; action?: string };

async function verifyTurnstile(deps: HandlerDeps, token: string | undefined, allowedHosts: string[], requestId: string): Promise<TurnstileResult> {
  const secret = deps.env('TURNSTILE_SECRET_KEY');
  if (!secret || allowedHosts.length === 0) return { verdict: 'not_configured' };
  if (!token) return { verdict: 'missing_token' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TURNSTILE_TIMEOUT_MS);
  try {
    const body = new URLSearchParams({ secret, response: token, idempotency_key: requestId });
    const response = await deps.fetch(SITEVERIFY_URL, { method: 'POST', body, signal: controller.signal });
    if (!response.ok) return { verdict: 'unavailable' };
    const result = await response.json() as {
      success?: boolean;
      hostname?: string;
      action?: string;
      'error-codes'?: string[];
      metadata?: { result_with_testing_key?: boolean };
    };
    if (result.success !== true) return { verdict: 'rejected', errorCodes: result['error-codes'] };

    // Cloudflare's testing secrets accept any token, report hostname "example.com" and carry no action.
    // They are accepted only where explicitly allowed (local tests), never by default.
    const testingKey = result.metadata?.result_with_testing_key === true;
    if (testingKey && deps.env('LEAD_TURNSTILE_ALLOW_TESTING_KEYS') !== 'true') {
      return { verdict: 'testing_key_rejected' };
    }

    // Hostnames and actions are site configuration, not personal data, so they are logged on mismatch.
    const hostname = (result.hostname || '').toLowerCase();
    if (!hostname || !allowedHosts.includes(hostname)) return { verdict: 'hostname_mismatch', hostname };
    const expectedAction = deps.env('LEAD_TURNSTILE_ACTION') || 'submit_lead';
    if (!testingKey && result.action !== expectedAction) return { verdict: 'action_mismatch', action: result.action };
    return { verdict: 'pass' };
  } catch {
    return { verdict: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

// The client IP as before (first valid X-Forwarded-For entry, then CF-Connecting-IP). Which header the
// Supabase edge sets reliably is NOT VERIFIED, so it is used only for Meta matching, never for limits.
function clientIp(req: Request) {
  const forwarded = (req.headers.get('x-forwarded-for') || '').split(',').map((value) => value.trim()).find(isIpAddress);
  if (forwarded) return forwarded;
  const cloudflare = (req.headers.get('cf-connecting-ip') || '').trim();
  return isIpAddress(cloudflare) ? cloudflare : undefined;
}

async function hmacHex(secret: string, value: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature)).map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

// Rate-limit monitoring only: header shape and a keyed hash, never the raw IP.
async function trafficSignals(req: Request, deps: HandlerDeps) {
  const forwarded = (req.headers.get('x-forwarded-for') || '').split(',').map((value) => value.trim()).filter(Boolean);
  const salt = deps.env('LEAD_RATE_LIMIT_SALT');
  const ip = clientIp(req);
  return {
    xff_entries: forwarded.length,
    has_cf_connecting_ip: req.headers.has('cf-connecting-ip'),
    has_x_real_ip: req.headers.has('x-real-ip'),
    ip_hash: salt && ip ? await hmacHex(salt, ip) : undefined,
  };
}

async function readBody(req: Request): Promise<{ ok: true; text: string } | { ok: false; status: number }> {
  const declared = Number(req.headers.get('content-length') || '0');
  if (declared > MAX_BODY_BYTES) return { ok: false, status: 413 };
  if (!req.body) return { ok: true, text: '' };

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, status: 413 };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, status: 400 };
  }
}

function normalizeSlug(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

async function resolveProgramId(store: LeadStore, submission: ValidatedSubmission, deps: HandlerDeps, requestId: string) {
  const { programId, programInput } = submission.lead;
  try {
    if (programId) {
      const found = await store.findProgramById(programId);
      if (found) return found;
    }
    if (programInput) {
      const slug = normalizeSlug(programInput);
      const programs = await store.listPrograms();
      const match = programs.find((item) => item.slug === slug || (item.name || '').toLowerCase() === programInput.toLowerCase());
      return match?.id || null;
    }
  } catch (error) {
    // As before, a failed program lookup must not lose the lead.
    deps.logger.error('submit_lead.program_lookup_failed', { request_id: requestId, error: errorSummary(error) });
  }
  return null;
}

// Report likely duplicates without suppressing them: one parent may book several children with one number.
async function reportLikelyDuplicates(store: LeadStore, submission: ValidatedSubmission, leadId: string, deps: HandlerDeps, requestId: string) {
  try {
    const since = new Date(deps.now() - DUPLICATE_LOOKBACK_MS).toISOString();
    const recent = await store.findRecentLeads(submission.lead.formType, since, DUPLICATE_SCAN_LIMIT);
    const sameContact = recent.filter((row) => row.id !== leadId && whatsappDigits(row.whatsapp || '') === submission.lead.whatsappDigits);
    if (sameContact.length === 0) return;
    const { fullName, studentAge, programInput } = submission.lead;
    const identical = sameContact.filter((row) => (
      (row.full_name || '').trim().toLowerCase() === fullName.toLowerCase()
      && (row.student_age || null) === studentAge
      && (row.program_name || null) === programInput
    ));
    deps.logger.warn('submit_lead.possible_duplicate', {
      request_id: requestId,
      lead_id: leadId,
      form_type: submission.lead.formType,
      same_contact_last_24h: sameContact.length,
      same_contact_name_age_program_last_24h: identical.length,
      matching_lead_ids: sameContact.slice(0, 5).map((row) => row.id),
    });
  } catch (error) {
    deps.logger.error('submit_lead.duplicate_check_failed', { request_id: requestId, error: errorSummary(error) });
  }
}

function errorSummary(error: unknown) {
  // Database error details can echo submitted values, so only the code and a short message are logged.
  if (error && typeof error === 'object') {
    const record = error as { code?: unknown; message?: unknown };
    return { code: typeof record.code === 'string' ? record.code : undefined, message: typeof record.message === 'string' ? record.message.slice(0, 200) : undefined };
  }
  return { message: error instanceof Error ? error.message.slice(0, 200) : 'unknown error' };
}

async function sendMetaLeadEvent(req: Request, submission: ValidatedSubmission, deps: HandlerDeps, requestId: string, requestHost: string) {
  const metaPixelId = deps.env('META_PIXEL_ID');
  const metaAccessToken = deps.env('META_CAPI_ACCESS_TOKEN');
  const eventId = submission.meta.eventId;
  if (!eventId) return;
  // Production integrations run only where LEAD_ENVIRONMENT=production (staging and local never call Meta).
  if (!metaAllowed(deps.env)) {
    deps.logger.info('submit_lead.meta_skipped', { request_id: requestId, reason: 'non-production environment' });
    return;
  }
  // The conversion must describe the page the browser was on: its URL has to be on the request's own
  // approved origin, so no event is attributed to a page elsewhere.
  const sourceHost = (() => {
    try {
      return submission.meta.eventSourceUrl ? new URL(submission.meta.eventSourceUrl).hostname : '';
    } catch {
      return '';
    }
  })();
  if (sourceHost !== requestHost) {
    deps.logger.warn('submit_lead.meta_skipped', { request_id: requestId, reason: 'event_source_url is not on the request origin' });
    return;
  }
  if (!metaPixelId || !metaAccessToken) {
    deps.logger.error('submit_lead.meta_skipped', { request_id: requestId, reason: 'missing Meta Edge Function configuration' });
    return;
  }

  const userAgent = (req.headers.get('user-agent') || '').trim().slice(0, 512) || undefined;
  const event = {
    event_name: 'Lead',
    event_time: Math.floor(deps.now() / 1000),
    event_id: eventId,
    event_source_url: submission.meta.eventSourceUrl,
    action_source: 'website',
    user_data: {
      client_ip_address: clientIp(req),
      client_user_agent: userAgent,
      fbp: submission.meta.fbp,
      fbc: submission.meta.fbc,
    },
  };
  const testEventCode = (deps.env('META_TEST_EVENT_CODE') || '').trim();
  const body: Record<string, unknown> = { data: [event] };
  if (testEventCode) body.test_event_code = testEventCode;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), META_TIMEOUT_MS);
  try {
    const response = await deps.fetch(`https://graph.facebook.com/v25.0/${encodeURIComponent(metaPixelId)}/events`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${metaAccessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      let metaError = `HTTP ${response.status}`;
      try {
        const responseBody = await response.json();
        metaError = String(responseBody?.error?.message || metaError).slice(0, 200);
      } catch {
        // Keep the status-only message.
      }
      deps.logger.error('submit_lead.meta_failed', { request_id: requestId, event_id: eventId, status: response.status, error: metaError });
    }
  } catch (error) {
    deps.logger.error('submit_lead.meta_failed', { request_id: requestId, event_id: eventId, error: errorSummary(error).message });
  } finally {
    clearTimeout(timer);
  }
}

function leadRow(submission: ValidatedSubmission, programId: string | null): LeadRow {
  const { lead } = submission;
  const attribution = Object.fromEntries(
    marketingAttributionFields.map((field) => [field, lead.attribution[field] ?? null]),
  ) as Record<MarketingAttributionField, string | null>;

  return {
    full_name: lead.fullName,
    whatsapp: lead.whatsapp,
    country: lead.country,
    student_age: lead.studentAge,
    program_id: programId,
    program_name: lead.programInput,
    preferred_time: lead.preferredTime,
    message: lead.message,
    source: 'website',
    ...attribution,
    form_type: lead.formType,
    lead_type: lead.leadType,
    status: 'new',
    lead_priority: 'normal',
  };
}

// What the Sheet relay receives: the visitor's answers, attribution and the Meta event id. The lead id
// and request id are added inside submit_website_lead().
function sheetPayload(submission: ValidatedSubmission, submittedAt: string): Record<string, unknown> {
  const { lead, meta } = submission;
  return {
    form_type: lead.formType,
    full_name: lead.fullName,
    whatsapp: lead.whatsapp,
    country: lead.country,
    student_age: lead.studentAge ?? '',
    program: lead.programInput ?? '',
    preferred_time: lead.preferredTime ?? '',
    message: lead.message ?? '',
    ...Object.fromEntries(marketingAttributionFields.map((field) => [field, lead.attribution[field] ?? ''])),
    meta_event_id: meta.eventId ?? '',
    submitted_at: submittedAt,
  };
}

async function createLead(req: Request, store: LeadStore, submission: ValidatedSubmission, submissionKey: string, deps: HandlerDeps, requestId: string, requestHost: string): Promise<Outcome> {
  const programId = await resolveProgramId(store, submission, deps, requestId);

  let result: { leadId: string; replayed: boolean };
  try {
    result = await store.submitLead({
      submissionKey,
      requestId,
      row: leadRow(submission, programId),
      activityDescription: submission.lead.formType === 'teacher_training'
        ? 'Teacher training application submitted from public website form.'
        : 'Free trial lead submitted from public website form.',
      sheetPayload: sheetPayload(submission, new Date(deps.now()).toISOString()),
    });
  } catch (error) {
    deps.logger.error('submit_lead.insert_failed', { request_id: requestId, error: errorSummary(error) });
    return failure(500, 'Could not submit the request. Please try again.', requestId);
  }

  if (result.replayed) {
    // The same submission already reached another worker: same answer, nothing new stored or sent.
    deps.logger.info('submit_lead.replay', { request_id: requestId, lead_id: result.leadId, form_type: submission.lead.formType, source: 'database' });
    return success;
  }

  await reportLikelyDuplicates(store, submission, result.leadId, deps, requestId);

  // Only a newly created free-trial lead with a valid event id reaches Meta (bot-check failures returned earlier).
  if (submission.lead.formType === 'free_trial') {
    await sendMetaLeadEvent(req, submission, deps, requestId, requestHost);
  }

  // The lead and its outbox row are committed; Sheet delivery happens after the response, and the
  // scheduled worker retries anything this attempt does not finish.
  const relay = relayConfig(deps.env);
  if (relay) {
    deps.background(processLeadSheetOutbox({
      store: store.outbox(),
      config: relay,
      workerId: `submit-lead:${requestId}`,
      limit: 3,
      fetch: deps.fetch,
      now: deps.now,
      nonce: () => crypto.randomUUID(),
      logger: deps.logger,
    }));
  }

  deps.logger.info('submit_lead.created', { request_id: requestId, lead_id: result.leadId, form_type: submission.lead.formType, adjustments: submission.adjustments });
  return success;
}

export function createSubmitLeadHandler(deps: HandlerDeps) {
  return async function handle(req: Request): Promise<Response> {
    const environment = leadEnvironment(deps.env);
    const policy = parseOriginPolicy(deps.env('LEAD_ALLOWED_ORIGINS'), environment.value);

    if (req.method === 'OPTIONS') {
      // Preflight succeeds only for an approved origin; anything else gets no CORS grant, so the
      // browser never sends the POST.
      const check = policy.ok ? checkRequestOrigin(req, policy) : null;
      return new Response(null, { status: check?.ok ? 204 : 403, headers: corsHeaders(check?.ok ? check.origin : undefined) });
    }

    const requestId = deps.requestId();

    // Approved origins first: nothing is read, stored or sent for any other request.
    if (!policy.ok) {
      deps.logger.error('submit_lead.config', { request_id: requestId, problem: policy.problem });
      return respond(failure(500, 'Could not submit the request. Please try again.', requestId));
    }
    if (!environment.value) {
      deps.logger.error('submit_lead.config', {
        request_id: requestId,
        problem: environment.configured ? 'LEAD_ENVIRONMENT must be production, staging or local' : 'LEAD_ENVIRONMENT is not set; production integrations are off',
      });
    }
    const originCheck = checkRequestOrigin(req, policy);
    if (!originCheck.ok) {
      deps.logger.warn('submit_lead.rejected', { request_id: requestId, reason: 'origin', rule: originCheck.reason, origin_host: originCheck.originHost });
      return respond(failure(403, ORIGIN_REFUSED_MESSAGE, requestId));
    }
    const origin = originCheck.origin;

    if (req.method !== 'POST') {
      return respond(failure(405, 'Method not allowed.', requestId), origin);
    }

    if (!(req.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) {
      return respond(failure(415, 'Invalid request.', requestId), origin);
    }

    const body = await readBody(req);
    if (!body.ok) {
      deps.logger.warn('submit_lead.rejected', { request_id: requestId, reason: body.status === 413 ? 'body too large' : 'body not UTF-8' });
      return respond(failure(body.status, body.status === 413 ? 'Request too large.' : 'Invalid request.', requestId), origin);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(body.text);
    } catch {
      deps.logger.warn('submit_lead.rejected', { request_id: requestId, reason: 'invalid JSON' });
      return respond(failure(400, 'Invalid request.', requestId), origin);
    }

    // Hosts for event_source_url and Turnstile: LEAD_ALLOWED_HOSTS when set, otherwise the approved
    // origins' hosts. Never empty, so an unset list can no longer mean "any host".
    const configuredHosts = parseAllowedHosts(deps.env('LEAD_ALLOWED_HOSTS'));
    const allowedHosts = configuredHosts.length > 0 ? configuredHosts : policy.hosts;
    const validation = validateSubmission(payload, { allowedHosts });
    if (!validation.ok) {
      deps.logger.warn('submit_lead.rejected', { request_id: requestId, reason: 'validation', field: validation.error.field, rule: validation.error.reason });
      return respond(failure(400, 'Invalid request.', requestId), origin);
    }
    const submission = validation.value;

    const idempotencyKey = submission.submissionId
      ? `submission:${submission.submissionId}`
      : submission.meta.eventId ? `meta:${submission.lead.formType}:${submission.meta.eventId}` : undefined;

    // An exact replay of a submission that already succeeded gets the same answer before the bot check:
    // its Turnstile token is single-use and already spent, and nothing new would be stored anyway.
    const previous = idempotencyKey ? deps.idempotency.get(idempotencyKey, deps.now()) : undefined;
    if (previous) {
      const outcome = await previous;
      if (outcome.status === 200) {
        deps.logger.info('submit_lead.replay', { request_id: requestId, form_type: submission.lead.formType });
        return respond(outcome, origin);
      }
    }

    // Bot check. off: nothing. monitor: verify and log, never block. enforce: block on anything but a pass.
    const mode = botMode(deps);
    if (mode !== 'off') {
      const turnstile = await verifyTurnstile(deps, submission.turnstileToken, allowedHosts, requestId);
      deps.logger.info('submit_lead.bot_check', {
        request_id: requestId,
        mode,
        turnstile: turnstile.verdict,
        error_codes: turnstile.errorCodes,
        turnstile_hostname: turnstile.hostname,
        turnstile_action: turnstile.action,
        honeypot_filled: submission.honeypotFilled,
        ...(await trafficSignals(req, deps)),
      });
      if (mode === 'enforce') {
        if (submission.honeypotFilled) {
          // Answer as if accepted, so the bot learns nothing; nothing is stored and no Meta event is sent.
          return respond(success, origin);
        }
        if (turnstile.verdict !== 'pass') {
          return respond(failure(403, 'Could not verify the request. Please try again.', requestId), origin);
        }
      }
    }

    const store = deps.createStore();
    if (!store) {
      deps.logger.error('submit_lead.config', { request_id: requestId, problem: 'missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY' });
      return respond(failure(500, 'Could not submit the request. Please try again.', requestId), origin);
    }

    if (!idempotencyKey) {
      // No client retry key (teacher training today): the request id keeps each submission distinct.
      return respond(await createLead(req, store, submission, `request:${requestId}`, deps, requestId, originCheck.host), origin);
    }

    // A concurrent copy may have started after the check above; wait for it rather than insert twice.
    const concurrent = deps.idempotency.get(idempotencyKey, deps.now());
    if (concurrent) {
      const outcome = await concurrent;
      if (outcome.status === 200) {
        deps.logger.info('submit_lead.replay', { request_id: requestId, form_type: submission.lead.formType });
        return respond(outcome, origin);
      }
    }

    const pending = createLead(req, store, submission, idempotencyKey, deps, requestId, originCheck.host);
    deps.idempotency.set(idempotencyKey, pending, deps.now());
    const outcome = await pending;
    if (outcome.status !== 200) {
      // A failed attempt must stay retryable.
      deps.idempotency.delete(idempotencyKey);
    }
    return respond(outcome, origin);
  };
}
