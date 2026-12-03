import { describe, expect, it } from 'vitest';
import {
  addDays,
  layoutLanes,
  perspectives,
  wallMinutes,
  weekDates,
  weekRange,
  weekStartInZone,
  zonedParts,
  zonedToInstant,
} from './schedulingTime';

describe('zonedToInstant', () => {
  it('keeps the teacher wall clock across the US daylight-saving change', () => {
    expect(zonedToInstant('2027-03-07', '09:00', 'America/New_York').toISOString()).toBe('2027-03-07T14:00:00.000Z');
    expect(zonedToInstant('2027-03-14', '09:00', 'America/New_York').toISOString()).toBe('2027-03-14T13:00:00.000Z');
  });

  it('handles the autumn change and 24:00', () => {
    expect(zonedToInstant('2027-11-07', '09:00', 'America/New_York').toISOString()).toBe('2027-11-07T14:00:00.000Z');
    expect(zonedToInstant('2026-12-06', '24:00', 'Africa/Cairo').toISOString()).toBe('2026-12-06T22:00:00.000Z');
  });

  it('round-trips with zonedParts', () => {
    const instant = zonedToInstant('2026-12-13', '17:30', 'Asia/Riyadh');
    expect(zonedParts(instant, 'Asia/Riyadh')).toMatchObject({ date: '2026-12-13', time: '17:30', weekday: 0 });
    expect(wallMinutes(instant, 'Africa/Cairo')).toBe(16 * 60 + 30);
  });
});

describe('weeks', () => {
  it('starts the academy week on Sunday in the academy zone', () => {
    // 2026-12-03 is a Thursday.
    expect(weekStartInZone(new Date('2026-12-03T10:00:00Z'), 'Africa/Cairo')).toBe('2026-11-29');
    // Late Saturday in UTC is already Sunday in Cairo: a new week.
    expect(weekStartInZone(new Date('2026-12-05T23:30:00Z'), 'Africa/Cairo')).toBe('2026-12-06');
    expect(weekDates('2026-11-29')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('gives a 167-hour week when the clocks go forward', () => {
    const [start, end] = weekRange('2027-03-14', 'America/New_York');
    expect((end.getTime() - start.getTime()) / 3600000).toBe(167);
  });
});

describe('perspectives', () => {
  it('flags a session that falls on a different calendar day for the learner', () => {
    const instant = zonedToInstant('2027-03-21', '21:00', 'America/Los_Angeles');
    const views = perspectives(instant, [{ key: 'teacher', zone: 'America/Los_Angeles' }, { key: 'learner', zone: 'Europe/London' }]);
    expect(views[0]).toMatchObject({ date: '2027-03-21', time: '21:00', differentDay: false });
    expect(views[1]).toMatchObject({ date: '2027-03-22', time: '04:00', differentDay: true });
  });
});

describe('layoutLanes', () => {
  it('puts simultaneous appointments side by side and keeps back-to-back ones in one lane', () => {
    const lanes = layoutLanes([
      { id: 'a', start: 1020, end: 1050 },
      { id: 'b', start: 1020, end: 1080 },
      { id: 'c', start: 1050, end: 1080 },
      { id: 'd', start: 1080, end: 1110 },
    ]);
    expect(lanes.get('a')).toEqual({ lane: 1, lanes: 2 });
    expect(lanes.get('b')).toEqual({ lane: 0, lanes: 2 });
    expect(lanes.get('c')).toEqual({ lane: 1, lanes: 2 });
    expect(lanes.get('d')).toEqual({ lane: 0, lanes: 1 });
  });
});
