import { describe, expect, it } from 'vitest';
import { activityText, activityTitle } from './activityText';
import { countryCode, countryLabel, countryOptions } from './countries';
import { translate } from './translate';

const ar = (message: string, params?: Record<string, string | number>) => translate('ar', message, params);
const en = (message: string, params?: Record<string, string | number>) => translate('en', message, params);

describe('countries (P3-F1)', () => {
  it('recognises stored English names, common short forms and Arabic names', () => {
    expect(countryCode('Egypt')).toBe('EG');
    expect(countryCode(' united kingdom ')).toBe('GB');
    expect(countryCode('UK')).toBe('GB');
    expect(countryCode('USA')).toBe('US');
    expect(countryCode('مصر')).toBe('EG');
  });

  it('shows the country in the page language and keeps unknown text as stored', () => {
    expect(countryLabel('Egypt', 'ar')).toBe('مصر');
    expect(countryLabel('Saudi Arabia', 'ar')).toBe('المملكة العربية السعودية');
    expect(countryLabel('مصر', 'en')).toBe('Egypt');
    expect(countryLabel('Egypt', 'en')).toBe('Egypt');
    expect(countryLabel('Somewhere-on-sea', 'ar')).toBe('Somewhere-on-sea');
    expect(countryLabel('', 'ar')).toBe('');
    expect(countryLabel(null, 'ar')).toBe('');
  });

  it('offers English values with labels in the page language', () => {
    const options = countryOptions('ar');
    expect(options.find((option) => option.value === 'Egypt')?.label).toBe('مصر');
    expect(options.length).toBeGreaterThan(200);
  });
});

describe('activity text (P2-F2)', () => {
  it('rebuilds booking sentences in Arabic without changing dates, times or zones', () => {
    const text = activityText('trial_scheduled', 'Free trial booked for 2026-12-27 11:00 (Africa/Cairo), 30 minutes.', ar);
    expect(text).toContain('2026-12-27');
    expect(text).toContain('11:00');
    expect(text).toContain('Africa/Cairo');
    expect(text).not.toContain('Free trial booked');
    expect(activityText('trial_rescheduled', 'Trial moved from 2026-12-27 15:30 to 2026-12-27 16:30 (Europe/London). Reason: Parent asked', ar)).toMatch(/Parent asked$/);
    expect(activityText('trial_cancelled', 'Trial cancelled: Family cancelled', ar)).toContain('Family cancelled');
  });

  it('translates statuses inside status changes', () => {
    expect(activityText('status_changed', 'Lead moved from new to contacted.', en)).toBe('Lead moved from New to Contacted.');
    expect(activityText('status_changed', 'Lead moved from new to contacted.', ar)).not.toContain('contacted');
  });

  it('keeps staff-written text and unknown sentences exactly as stored', () => {
    expect(activityText('note_added', 'Lead moved from new to contacted.', ar)).toBe('Lead moved from new to contacted.');
    expect(activityText('follow_up_added', 'Call the parent', ar)).toBe('Call the parent');
    expect(activityText('legacy', 'Imported from the old sheet', ar)).toBe('Imported from the old sheet');
    expect(activityText('created', null, en)).toBe('Lead activity recorded.');
  });

  it('names each activity type', () => {
    expect(activityTitle('trial_scheduled', en)).toBe('Trial booked');
    expect(activityTitle('something_new', en)).toBe('something new');
  });
});

describe('Phase 4B activity text', () => {
  it('rebuilds contact attempts and keeps the staff note as written', () => {
    expect(activityText('contact_attempt', 'Phone call contact: reached. Parent wants Sunday', en)).toBe('Phone call contact: Reached. Parent wants Sunday');
    const arabic = activityText('contact_attempt', 'WhatsApp contact: no answer.', ar);
    expect(arabic).not.toMatch(/contact|no answer/);
    expect(activityText('duplicate_linked', 'Linked as a duplicate: Same parent twice', ar)).toContain('Same parent twice');
    expect(activityTitle('contact_attempt', en)).toBe('Contact attempt');
  });
});
