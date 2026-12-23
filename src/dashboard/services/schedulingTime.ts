// Calendar arithmetic for the timetable and slot picker. Instants are Date
// objects (UTC); everything shown to staff is a wall-clock time in a named
// IANA zone, computed with Intl so daylight-saving changes come from the
// browser's time-zone database, never from a fixed offset.

export const ACADEMY_TIMEZONE = 'Africa/Cairo';

// 0 = Sunday ... 6 = Saturday, as stored in the database.
export const WEEKDAY_KEYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export type ZonedParts = { date: string; time: string; year: number; month: number; day: number; hour: number; minute: number; weekday: number };

function safeZone(zone: string | null | undefined) {
  if (!zone) return 'UTC';
  try {
    // machine-format: only checks that the zone name is valid.
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(new Date(0));
    return zone;
  } catch {
    return 'UTC';
  }
}

const weekdayIndex: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function zonedParts(instant: Date | string, zone: string): ZonedParts {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  // machine-format: en-US parts feed time-zone arithmetic, never shown to people.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeZone(zone), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value || '';
  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  return {
    year, month, day, hour, minute,
    weekday: weekdayIndex[get('weekday')] ?? 0,
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${String(hour).padStart(2, '0')}:${get('minute')}`,
  };
}

// The offset (minutes east of UTC) of a zone at an instant.
export function zoneOffsetMinutes(instant: Date, zone: string) {
  const p = zonedParts(instant, zone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return Math.round((asUtc - Math.floor(instant.getTime() / 60000) * 60000) / 60000);
}

// The instant at which the wall clock in `zone` shows `date` `time`. A time
// inside a spring-forward gap resolves to the first valid minute after it.
export function zonedToInstant(date: string, time: string, zone: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const wall = Date.UTC(year, month - 1, day, hour === 24 ? 0 : hour, minute) + (hour === 24 ? 86400000 : 0);
  let guess = new Date(wall - zoneOffsetMinutes(new Date(wall), zone) * 60000);
  // Two refinements settle every real-world transition.
  for (let i = 0; i < 2; i += 1) {
    const next = new Date(wall - zoneOffsetMinutes(guess, zone) * 60000);
    if (next.getTime() === guess.getTime()) break;
    guess = next;
  }
  return guess;
}

export function addDays(date: string, days: number) {
  const [year, month, day] = date.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

export function weekdayOf(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

// The Sunday that starts the week containing `instant` in `zone`.
export function weekStartInZone(instant: Date, zone: string) {
  const today = zonedParts(instant, zone).date;
  return addDays(today, -weekdayOf(today));
}

export function weekDates(weekStart: string) {
  return Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
}

// [start, end) instants of a local week in a zone.
export function weekRange(weekStart: string, zone: string): [Date, Date] {
  return [zonedToInstant(weekStart, '00:00', zone), zonedToInstant(addDays(weekStart, 7), '00:00', zone)];
}

export function dayRange(date: string, zone: string): [Date, Date] {
  return [zonedToInstant(date, '00:00', zone), zonedToInstant(addDays(date, 1), '00:00', zone)];
}

// Wall-clock minutes since local midnight (what the time axis shows).
export function wallMinutes(instant: Date | string, zone: string) {
  const p = zonedParts(instant, zone);
  return p.hour * 60 + p.minute;
}

export function formatTime(instant: Date | string, zone: string, locale = 'en-GB') {
  return new Intl.DateTimeFormat(locale, { timeZone: safeZone(zone), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(typeof instant === 'string' ? new Date(instant) : instant);
}

export function formatDateLong(instant: Date | string, zone: string, locale = 'en-GB') {
  return new Intl.DateTimeFormat(locale, { timeZone: safeZone(zone), weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(typeof instant === 'string' ? new Date(instant) : instant);
}

export function formatDayHeader(date: string, locale = 'en-GB') {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, day, 12));
  return {
    weekday: new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'long' }).format(value),
    short: new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'short' }).format(value),
    date: new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(value),
  };
}

export function offsetLabel(instant: Date, zone: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: safeZone(zone), timeZoneName: 'shortOffset' })
    .formatToParts(instant).find((part) => part.type === 'timeZoneName')?.value || '';
}

// One instant as the teacher, learner and academy each see it, flagging a
// different calendar day so nobody misreads the date.
export function perspectives(instant: Date | string, zones: Array<{ key: string; zone: string | null | undefined }>, locale = 'en-GB') {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  const reference = zones.find((item) => item.zone)?.zone || ACADEMY_TIMEZONE;
  const referenceDate = zonedParts(date, reference).date;
  return zones.filter((item) => item.zone).map((item) => {
    const zone = item.zone as string;
    const parts = zonedParts(date, zone);
    return {
      key: item.key,
      zone,
      offset: offsetLabel(date, zone),
      date: parts.date,
      time: parts.time,
      dateLabel: formatDateLong(date, zone, locale),
      differentDay: parts.date !== referenceDate,
    };
  });
}

// Side-by-side lanes for overlapping appointments in one day column, so no
// appointment hides another. Returns lane index and lane count per item.
export function layoutLanes<T extends { id: string; start: number; end: number }>(items: T[]) {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end || a.id.localeCompare(b.id));
  const result = new Map<string, { lane: number; lanes: number }>();
  let cluster: T[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = -Infinity;

  const flush = () => {
    cluster.forEach((item) => {
      const entry = result.get(item.id);
      if (entry) entry.lanes = laneEnds.length;
    });
    cluster = [];
    laneEnds = [];
  };

  sorted.forEach((item) => {
    if (item.start >= clusterEnd) {
      flush();
      clusterEnd = -Infinity;
    }
    let lane = laneEnds.findIndex((end) => end <= item.start);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(item.end);
    } else {
      laneEnds[lane] = item.end;
    }
    result.set(item.id, { lane, lanes: 1 });
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.end);
  });
  flush();
  return result;
}

export function minutesLabel(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
