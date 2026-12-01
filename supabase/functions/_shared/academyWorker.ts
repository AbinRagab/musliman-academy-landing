// The academy email worker. Database and provider calls are injected, so the
// logic is tested without Deno, Supabase or a real email provider.
//
// The database decides what is due and still valid: claim_academy_notifications
// revalidates every event (status, version, recipient) under a lease, and
// authorize_academy_notification_send checks again immediately before the
// provider call. Delivery is at-least-once: if the provider accepts a message
// but the worker dies before recording it, the lease expires and the event is
// sent again, so the provider idempotency key is the event id.

import { renderAcademyEmail, type AcademyEmailContext, type AcademyEmailSettings } from './academyEmails.ts';
import { isPermanentFailure, safeErrorMessage, type OutgoingEmail } from './trainingWorker.ts';

export type ClaimedAcademyEvent = {
  event_id: string;
  event_type: string;
  dedupe_key: string | null;
  attempt_count: number;
  context: AcademyEmailContext;
};

export type AcademyWorkerDeps = {
  workerId: string;
  settings: AcademyEmailSettings;
  claim: (workerId: string, limit: number, leaseSeconds: number) => Promise<ClaimedAcademyEvent[]>;
  complete: (eventId: string, workerId: string, provider: string, providerMessageId: string | null) => Promise<boolean>;
  fail: (eventId: string, workerId: string, error: string, permanent: boolean) => Promise<string>;
  authorize: (eventId: string, workerId: string) => Promise<string>;
  send: (email: OutgoingEmail) => Promise<{ provider: string; providerMessageId: string | null }>;
  // Staff-only test mode: never send to any other address, whatever was claimed.
  allowlist?: string[] | null;
  batchSize?: number;
  concurrency?: number;
  leaseSeconds?: number;
};

export type AcademyWorkerResult = {
  claimed: number;
  sent: number;
  retrying: number;
  failed: number;
  cancelled: number;
  requeued: number;
  lostLease: number;
  // Claimed but not sent because the recipient is outside the allowlist.
  blocked: number;
};

async function deliver(event: ClaimedAcademyEvent, deps: AcademyWorkerDeps): Promise<keyof Omit<AcademyWorkerResult, 'claimed'>> {
  let email: OutgoingEmail;
  try {
    const rendered = renderAcademyEmail({ ...event.context, kind: event.event_type as AcademyEmailContext['kind'] }, deps.settings);
    email = {
      to: event.context.recipient.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      replyTo: deps.settings.supportEmail,
      idempotencyKey: `academy-notification/${event.event_id}`,
    };
  } catch (error) {
    await deps.fail(event.event_id, deps.workerId, `Render failed: ${safeErrorMessage(error)}`, true);
    return 'failed';
  }

  if (deps.allowlist && !deps.allowlist.includes(email.to.trim().toLowerCase())) {
    // Left processing: the lease expires and full delivery picks it up later.
    return 'blocked';
  }

  const decision = await deps.authorize(event.event_id, deps.workerId);
  if (decision === 'cancelled') return 'cancelled';
  if (decision === 'requeued') return 'requeued';
  if (decision !== 'send') return 'lostLease';

  let result: { provider: string; providerMessageId: string | null };
  try {
    result = await deps.send(email);
  } catch (error) {
    const outcome = await deps.fail(event.event_id, deps.workerId, safeErrorMessage(error), isPermanentFailure(error));
    if (outcome === 'not_owner') return 'lostLease';
    return outcome === 'retry' ? 'retrying' : 'failed';
  }

  const recorded = await deps.complete(event.event_id, deps.workerId, result.provider, result.providerMessageId);
  return recorded ? 'sent' : 'lostLease';
}

export async function runAcademyNotificationBatch(deps: AcademyWorkerDeps): Promise<AcademyWorkerResult> {
  const batchSize = Math.max(1, Math.min(deps.batchSize ?? 20, 100));
  const concurrency = Math.max(1, Math.min(deps.concurrency ?? 3, 10));
  const leaseSeconds = Math.max(30, Math.min(deps.leaseSeconds ?? 300, 3600));
  const events = await deps.claim(deps.workerId, batchSize, leaseSeconds);
  const result: AcademyWorkerResult = { claimed: events.length, sent: 0, retrying: 0, failed: 0, cancelled: 0, requeued: 0, lostLease: 0, blocked: 0 };

  let next = 0;
  async function lane() {
    while (next < events.length) {
      const event = events[next];
      next += 1;
      try {
        result[await deliver(event, deps)] += 1;
      } catch {
        result.lostLease += 1;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, events.length) }, lane));
  return result;
}
