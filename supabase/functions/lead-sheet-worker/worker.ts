// Retry worker for the Google Sheet outbox, started every 5 minutes by the Apps Script scheduler
// (drainOutbox in integrations/google-apps-script/lead-sheet-relay/Code.gs). The function is deployed
// with Verify JWT on, so the gateway admits the scheduler with the public anon key; the worker itself
// then requires the dedicated LEAD_SHEET_WORKER_SECRET header and never accepts the service-role key.
// It answers at once with outbox health counts and delivers in the background, so the scheduler's
// Apps Script run stays short. No Deno imports, so it is tested under Vitest.
import { processLeadSheetOutbox, relayConfig, type OutboxHealth, type OutboxStore } from '../_shared/leadSheetRelay.ts';

export const WORKER_SECRET_HEADER = 'x-lead-sheet-worker-secret';
const MIN_SECRET_LENGTH = 32;
const BATCH_LIMIT = 20;
// Below the Edge Function wall-clock limit (150 seconds on the free plan), with margin.
const TIME_BUDGET_MS = 110_000;

type WorkerDeps = {
  env: (name: string) => string | undefined;
  createOutbox: () => (OutboxStore & { health(): Promise<OutboxHealth> }) | null;
  fetch: typeof fetch;
  now: () => number;
  logger: Pick<Console, 'info' | 'warn' | 'error'>;
  background: (work: Promise<unknown>) => void;
};

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function constantTimeEqual(a: string, b: string) {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return diff === 0;
}

// The trigger secret must not be a Supabase key, so a leaked scheduler secret grants nothing else.
export function workerSecret(env: WorkerDeps['env']): string | null {
  const secret = env('LEAD_SHEET_WORKER_SECRET') || '';
  if (secret.length < MIN_SECRET_LENGTH) return null;
  if (secret === env('SUPABASE_SERVICE_ROLE_KEY') || secret === env('SUPABASE_ANON_KEY')) return null;
  if (/^eyJ[\w-]*\.[\w-]+\.[\w-]+$/.test(secret) || /^sb_(secret|publishable)_/.test(secret)) return null;
  return secret;
}

export function createLeadSheetWorker(deps: WorkerDeps) {
  return async function handle(req: Request): Promise<Response> {
    if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

    const secret = workerSecret(deps.env);
    if (!secret) {
      deps.logger.error('lead_sheet.worker_not_configured', { reason: 'trigger_secret' });
      return json({ error: 'Not configured.' }, 503);
    }
    if (!constantTimeEqual(req.headers.get(WORKER_SECRET_HEADER) || '', secret)) {
      deps.logger.warn('lead_sheet.worker_unauthorized', {});
      return json({ error: 'Unauthorized.' }, 401);
    }

    const config = relayConfig(deps.env);
    const outbox = deps.createOutbox();
    if (!config || !outbox) {
      deps.logger.error('lead_sheet.worker_not_configured', { reason: 'relay' });
      return json({ error: 'Not configured.' }, 503);
    }

    let health: OutboxHealth | null = null;
    try {
      health = await outbox.health();
    } catch (error) {
      deps.logger.error('lead_sheet.health_failed', { error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
    }

    // Overlapping runs are safe: rows are leased one at a time, and the relay is idempotent.
    deps.background(processLeadSheetOutbox({
      store: outbox,
      config,
      workerId: `lead-sheet-worker:${crypto.randomUUID()}`,
      limit: BATCH_LIMIT,
      budgetMs: TIME_BUDGET_MS,
      fetch: deps.fetch,
      now: deps.now,
      nonce: () => crypto.randomUUID(),
      logger: deps.logger,
    }).then((summary) => deps.logger.info('lead_sheet.worker_run', summary)));

    return json({ accepted: true, health }, 202);
  };
}
