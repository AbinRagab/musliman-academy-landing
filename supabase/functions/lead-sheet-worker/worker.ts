// Scheduled retry worker for the Google Sheet outbox. Server-only: the caller must present the
// service-role key itself as its bearer token. No Deno imports, so it is tested under Vitest.
import { processLeadSheetOutbox, relayConfig, type OutboxStore } from '../_shared/leadSheetRelay.ts';

type WorkerDeps = {
  env: (name: string) => string | undefined;
  createOutbox: () => OutboxStore | null;
  fetch: typeof fetch;
  now: () => number;
  logger: Pick<Console, 'info' | 'warn' | 'error'>;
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

export function createLeadSheetWorker(deps: WorkerDeps) {
  return async function handle(req: Request): Promise<Response> {
    if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

    const serviceKey = deps.env('SUPABASE_SERVICE_ROLE_KEY') || '';
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!serviceKey || !token || !constantTimeEqual(token, serviceKey)) {
      return json({ error: 'Unauthorized.' }, 401);
    }

    const config = relayConfig(deps.env);
    const outbox = deps.createOutbox();
    if (!config || !outbox) {
      deps.logger.error('lead_sheet.worker_not_configured', {});
      return json({ error: 'Not configured.' }, 500);
    }

    const summary = await processLeadSheetOutbox({
      store: outbox,
      config,
      workerId: `lead-sheet-worker:${crypto.randomUUID()}`,
      limit: 20,
      fetch: deps.fetch,
      now: deps.now,
      nonce: () => crypto.randomUUID(),
      logger: deps.logger,
    });
    return json({ success: true, ...summary });
  };
}
