import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import LeadKanbanBoard from './LeadKanbanBoard';
import LeadSignalBadges from './LeadSignalBadges';
import type { LeadSignal } from '../services/kpiService';
import type { LeadRecord } from '../services/leadsService';

function lead(id: string, overrides: Partial<LeadRecord> = {}): LeadRecord {
  return {
    id, full_name: `Learner ${id}`, whatsapp: null, country: null, student_age: null, program_id: null, program_name: null, preferred_time: null,
    message: null, source: null, utm_source: null, utm_medium: null, utm_campaign: null, utm_content: null, utm_term: null, campaign_id: null,
    adset_id: null, ad_id: null, campaign_name: null, adset_name: null, ad_name: null, landing_page: null, referrer: null, fbclid: null,
    form_type: null, lead_type: 'student', status: 'contacted', assigned_to: null, assigned_teacher_id: null, last_contact_at: null,
    next_follow_up_at: null, notes: null, lead_priority: null, lost_reason: null, converted_student_id: null, created_at: '2026-12-01T10:00:00Z',
    ...overrides,
  } as LeadRecord;
}

const signal = (overrides: Partial<LeadSignal>): LeadSignal => ({ sharedContactCount: 0, possibleDuplicateCount: 0, trialAwaitingOutcome: false, ...overrides });

const leads = [
  lead('internal', { is_internal: true, internal_reason: 'Staff test booking' }),
  lead('overdue', { next_follow_up_at: '2026-01-01T08:00:00Z' }),
  lead('duplicate', { status: 'new' }),
  lead('sibling', { status: 'trial_scheduled' }),
  lead('plain'),
];
const signals = new Map<string, LeadSignal>([
  ['duplicate', signal({ possibleDuplicateCount: 1, sharedContactCount: 1 })],
  ['sibling', signal({ sharedContactCount: 1, trialAwaitingOutcome: true })],
  ['plain', signal({})],
]);

function badgesOf(container: HTMLElement, name: string) {
  const card = within(container).getByRole('heading', { name }).closest('article') as HTMLElement;
  return card.querySelector('[data-lead-signals]')?.getAttribute('data-lead-signals') ?? '';
}

describe('lead indicators', () => {
  it('pipeline (Kanban) cards show the same indicators as the table', () => {
    const { container } = render(<LeadKanbanBoard statuses={['new', 'contacted', 'no_response', 'follow_up_later', 'trial_scheduled', 'trial_completed', 'enrolled', 'lost']} leads={leads} signals={signals} onOpenLead={() => undefined} onQuickStatus={() => undefined} />);
    expect(badgesOf(container, 'Learner internal')).toBe('internal');
    expect(badgesOf(container, 'Learner overdue')).toBe('follow-up-overdue');
    expect(badgesOf(container, 'Learner duplicate')).toBe('possible-duplicate');
    expect(badgesOf(container, 'Learner sibling')).toBe('trial-awaiting-outcome shared-contact');
    expect(badgesOf(container, 'Learner plain')).toBe('');
  });

  it('a possible duplicate is never also shown as a shared contact, and closed leads are not overdue', () => {
    const { container, rerender } = render(<LeadSignalBadges lead={leads[2]} signal={signals.get('duplicate')} />);
    expect(container.textContent?.toLowerCase()).toContain('possible duplicate');
    expect(container.textContent?.toLowerCase()).not.toContain('shared contact');
    rerender(<LeadSignalBadges lead={lead('closed', { status: 'enrolled', next_follow_up_at: '2026-01-01T08:00:00Z' })} />);
    expect(container.textContent).toBe('');
  });

  it('the internal badge explains why with the recorded reason', () => {
    render(<LeadSignalBadges lead={leads[0]} />);
    expect(screen.getByTitle('Staff test booking').textContent?.toLowerCase()).toContain('internal/test');
  });
});
