import { describe, expect, it } from 'vitest';
import { formatInZone, formatMoney, guestJoinUrl, joinState, localPartsInZone, minutesToHours, monthStart, shiftMonth } from './sessionTime';

describe('session time helpers', () => {
  it('shows the same instant in the learner and teacher zones with explicit labels', () => {
    const instant = '2026-12-02T15:00:00Z';
    expect(formatInZone(instant, 'America/New_York').time).toBe('10:00');
    expect(formatInZone(instant, 'America/New_York').label).toContain('America/New_York, GMT-5');
    expect(formatInZone(instant, 'Asia/Riyadh').time).toBe('18:00');
  });

  it('keeps a recurring 10:00 wall-clock time across a daylight-saving change', () => {
    expect(localPartsInZone('2027-03-13T15:00:00Z', 'America/New_York')).toEqual({ date: '2027-03-13', time: '10:00' });
    expect(localPartsInZone('2027-03-15T14:00:00Z', 'America/New_York')).toEqual({ date: '2027-03-15', time: '10:00' });
  });

  it('never offers Join without a working link, before the window or after it', () => {
    const now = new Date('2026-12-02T15:00:00Z');
    const base = { status: 'scheduled', joinOpensAt: '2026-12-02T14:50:00Z', joinClosesAt: '2026-12-02T15:45:00Z', now };
    expect(joinState({ ...base, linkStatus: 'ready' })).toBe('open');
    expect(joinState({ ...base, linkStatus: 'missing' })).toBe('no_link');
    expect(joinState({ ...base, linkStatus: 'needs_review' })).toBe('link_needs_review');
    expect(joinState({ ...base, linkStatus: 'ready', now: new Date('2026-12-02T14:40:00Z') })).toBe('not_open');
    expect(joinState({ ...base, linkStatus: 'ready', now: new Date('2026-12-02T16:00:00Z') })).toBe('ended');
    expect(joinState({ ...base, linkStatus: 'ready', status: 'cancelled' })).toBe('cancelled');
    expect(joinState({ ...base, linkStatus: 'ready', status: 'completed' })).toBe('ended');
  });

  it('builds guest links under the noindexed dashboard path', () => {
    expect(guestJoinUrl('abc', 'https://www.muslimanacademy.com')).toBe('https://www.muslimanacademy.com/dashboard/join/abc');
  });

  it('handles months and hours for statements', () => {
    expect(monthStart('2026-11-30T23:00:00Z')).toBe('2026-11-01');
    expect(shiftMonth('2026-01-01', -1)).toBe('2025-12-01');
    expect(shiftMonth('2026-12-01', 1)).toBe('2027-01-01');
    expect(minutesToHours(660)).toBe('11 h');
    expect(minutesToHours(90)).toBe('1 h 30 min');
    expect(formatMoney(1100, 'EGP')).toContain('1,100.00');
    expect(formatMoney(null, 'EGP')).toBe('—');
  });
});
