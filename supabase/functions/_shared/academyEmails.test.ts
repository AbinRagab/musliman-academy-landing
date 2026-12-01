import { describe, expect, it, vi } from 'vitest';
import { formatSessionTime, renderAcademyEmail, type AcademyEmailContext } from './academyEmails.ts';
import { runAcademyNotificationBatch, type ClaimedAcademyEvent } from './academyWorker.ts';
import { ProviderError } from './trainingWorker.ts';

const settings = { dashboardOrigin: 'https://www.muslimanacademy.com', supportEmail: 'musliman.link@gmail.com' };
const token = 'a'.repeat(64);

function context(overrides: Partial<AcademyEmailContext> = {}): AcademyEmailContext {
  return {
    kind: 'academy.trial_invitation',
    recipient: { kind: 'learner', name: 'Yusuf Rahman', email: 'parent@example.test', timezone: 'America/New_York' },
    session: {
      class_id: '11111111-1111-4111-8111-111111111111',
      session_type: 'trial',
      learner_name: 'Yusuf Rahman',
      program: 'Quran Reading',
      teacher_name: 'Teacher Bilal',
      starts_at: '2026-12-02T15:00:00Z',
      timezone: 'America/New_York',
      duration_minutes: 30,
      has_link: true,
    },
    guest_token: token,
    offset_minutes: null,
    ...overrides,
  };
}

describe('academy session emails', () => {
  it('invitation shows learner, program, teacher, local date/time with zone, duration and the guest Join page', () => {
    const email = renderAcademyEmail(context(), settings);
    expect(email.subject).toBe('Your free trial class: Quran Reading, Wednesday, 2 December 2026 at 10:00');
    for (const part of ['Learner: Yusuf Rahman', 'Program: Quran Reading', 'Teacher: Teacher Bilal', 'Time: 10:00 (America/New_York, GMT-5)', 'Duration: 30 minutes']) {
      expect(email.text).toContain(part);
    }
    expect(email.ctaUrl).toBe(`https://www.muslimanacademy.com/dashboard/join/${token}`);
    expect(email.html).toContain(`href="https://www.muslimanacademy.com/dashboard/join/${token}"`);
  });

  it('never includes the meeting link itself', () => {
    const email = renderAcademyEmail(context(), settings);
    expect(email.html).not.toMatch(/zoom\.us|meet\.google/);
    expect(email.text).not.toMatch(/zoom\.us|meet\.google/);
  });

  it('escapes database values in HTML', () => {
    const email = renderAcademyEmail(context({ session: { ...context().session, learner_name: '<script>x</script>' } }), settings);
    expect(email.html).not.toContain('<script>x</script>');
    expect(email.html).toContain('&lt;script&gt;');
  });

  it('teacher reminders use the teacher time zone and dashboard, not the guest link', () => {
    const email = renderAcademyEmail(context({
      kind: 'academy.session_reminder',
      recipient: { kind: 'teacher', name: 'Teacher Bilal', email: 't@example.test', timezone: 'Asia/Riyadh' },
      offset_minutes: 60,
    }), settings);
    expect(email.subject).toBe('Reminder: free trial class with Yusuf Rahman in 1 hour');
    expect(email.text).toContain('Time: 18:00 (Asia/Riyadh, GMT+3)');
    expect(email.ctaUrl).toBe('https://www.muslimanacademy.com/dashboard/teacher');
  });

  it('handles daylight saving: the same UTC instant reads differently in summer and winter', () => {
    expect(formatSessionTime('2027-03-13T15:00:00Z', 'America/New_York').time).toBe('10:00');
    expect(formatSessionTime('2027-03-15T14:00:00Z', 'America/New_York').time).toBe('10:00');
    expect(formatSessionTime('2027-03-15T14:00:00Z', 'America/New_York').zoneLabel).toBe('America/New_York, GMT-4');
  });

  it('refuses to render a learner email without a valid guest token', () => {
    expect(() => renderAcademyEmail(context({ guest_token: null }), settings)).toThrow('Guest link is missing.');
    expect(() => renderAcademyEmail(context({ guest_token: 'short' }), settings)).toThrow('Guest link is missing.');
  });
});

describe('academy notification worker', () => {
  function deps(events: ClaimedAcademyEvent[], overrides: Partial<Parameters<typeof runAcademyNotificationBatch>[0]> = {}) {
    return {
      workerId: 'w1',
      settings,
      claim: vi.fn(async () => events),
      authorize: vi.fn(async () => 'send'),
      complete: vi.fn(async () => true),
      fail: vi.fn(async () => 'retry'),
      send: vi.fn(async () => ({ provider: 'email', providerMessageId: 'm1' })),
      ...overrides,
    };
  }
  const event: ClaimedAcademyEvent = { event_id: 'e1', event_type: 'academy.trial_invitation', dedupe_key: 'k', attempt_count: 1, context: context() };

  it('sends once with the event id as the provider idempotency key', async () => {
    const d = deps([event]);
    const result = await runAcademyNotificationBatch(d);
    expect(result).toMatchObject({ claimed: 1, sent: 1 });
    expect(d.send).toHaveBeenCalledTimes(1);
    expect(d.send.mock.calls[0][0]).toMatchObject({ to: 'parent@example.test', idempotencyKey: 'academy-notification/e1' });
  });

  it('does not call the provider when the database cancels at the final check (rescheduled or cancelled)', async () => {
    const d = deps([event], { authorize: vi.fn(async () => 'cancelled') });
    const result = await runAcademyNotificationBatch(d);
    expect(result.cancelled).toBe(1);
    expect(d.send).not.toHaveBeenCalled();
  });

  it('in staff test mode never sends to an address outside the allowlist', async () => {
    const d = deps([event, { ...event, event_id: 'e2', context: { ...context(), recipient: { ...context().recipient, email: 'Staff@Academy.test' } } }],
      { allowlist: ['staff@academy.test'] });
    const result = await runAcademyNotificationBatch(d);
    expect(result).toMatchObject({ claimed: 2, sent: 1, blocked: 1 });
    expect(d.send).toHaveBeenCalledTimes(1);
    expect(d.send.mock.calls[0][0].to).toBe('Staff@Academy.test');
    expect(d.authorize).toHaveBeenCalledTimes(1);
  });

  it('reports transient failures for retry and permanent ones as failed', async () => {
    const transient = deps([event], { send: vi.fn(async () => { throw new ProviderError('busy', 503); }) });
    expect((await runAcademyNotificationBatch(transient)).retrying).toBe(1);
    expect(transient.fail).toHaveBeenCalledWith('e1', 'w1', 'busy', false);

    const permanent = deps([event], { send: vi.fn(async () => { throw new ProviderError('bad address', 422); }), fail: vi.fn(async () => 'failed') });
    expect((await runAcademyNotificationBatch(permanent)).failed).toBe(1);
    expect(permanent.fail).toHaveBeenCalledWith('e1', 'w1', 'bad address', true);
  });
});
