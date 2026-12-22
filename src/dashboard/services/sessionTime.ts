import { currentLanguage, localeFor } from '../i18n/format';

// Time-zone aware formatting for academy sessions. Every session is stored as a
// UTC instant (starts_at) plus the IANA zone it was booked in; screens show it
// in the session zone and, when different, in the viewer's own zone, always
// with an explicit zone label.

export type ZonedTime = { date: string; time: string; zone: string; offset: string; label: string };

export const commonTimezones = [
  'Africa/Cairo',
  'Asia/Riyadh',
  'Asia/Dubai',
  'Asia/Karachi',
  'Asia/Kuala_Lumpur',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Istanbul',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Australia/Sydney',
  'UTC',
];

export function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Cairo';
  } catch {
    return 'Africa/Cairo';
  }
}

export function isValidTimezone(zone: string) {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function timezoneOptions(extra: Array<string | null | undefined> = []) {
  return Array.from(new Set([...extra.filter((zone): zone is string => Boolean(zone && isValidTimezone(zone))), browserTimezone(), ...commonTimezones]));
}

export function formatInZone(startsAt: string | Date, zone: string, locale = 'en-GB'): ZonedTime {
  const date = startsAt instanceof Date ? startsAt : new Date(startsAt);
  const safeZone = isValidTimezone(zone) ? zone : 'UTC';
  const datePart = new Intl.DateTimeFormat(locale, { timeZone: safeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(date);
  const timePart = new Intl.DateTimeFormat(locale, { timeZone: safeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
  const offset = new Intl.DateTimeFormat('en-GB', { timeZone: safeZone, timeZoneName: 'shortOffset' })
    .formatToParts(date).find((part) => part.type === 'timeZoneName')?.value || '';
  return { date: datePart, time: timePart, zone: safeZone, offset, label: `${datePart} ${timePart} (${safeZone}${offset ? `, ${offset}` : ''})` };
}

// The local wall-clock date and time of an instant in a zone, for form defaults.
export function localPartsInZone(startsAt: string | Date, zone: string) {
  const date = startsAt instanceof Date ? startsAt : new Date(startsAt);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: isValidTimezone(zone) ? zone : 'UTC',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

export type JoinState = 'open' | 'not_open' | 'ended' | 'no_link' | 'link_needs_review' | 'cancelled';

export function joinState(input: {
  status: string;
  linkStatus: string;
  joinOpensAt: string | null;
  joinClosesAt: string | null;
  now?: Date;
}): JoinState {
  const now = input.now || new Date();
  if (input.status === 'cancelled') return 'cancelled';
  if (!['scheduled', 'rescheduled', 'live'].includes(input.status)) return 'ended';
  if (input.joinClosesAt && now > new Date(input.joinClosesAt)) return 'ended';
  if (input.linkStatus === 'missing') return 'no_link';
  if (input.linkStatus !== 'ready') return 'link_needs_review';
  if (input.joinOpensAt && now < new Date(input.joinOpensAt)) return 'not_open';
  return 'open';
}

export function guestJoinUrl(token: string, origin = typeof window === 'undefined' ? '' : window.location.origin) {
  return `${origin}/dashboard/join/${token}`;
}

export function monthStart(value: string | Date = new Date()) {
  const date = typeof value === 'string' ? new Date(`${value.slice(0, 7)}-01T00:00:00Z`) : value;
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}-01`;
}

export function shiftMonth(month: string, delta: number) {
  const [year, monthIndex] = month.split('-').map(Number);
  const next = new Date(Date.UTC(year, monthIndex - 1 + delta, 1));
  return monthStart(next);
}

export function minutesToHours(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  // Short units in the dashboard language: "1 h 30 min" / "1 س 30 د" (Latin digits in both).
  const [h, m] = currentLanguage() === 'ar' ? ['س', 'د'] : ['h', 'min'];
  return rest ? `${hours} ${h} ${rest} ${m}` : `${hours} ${h}`;
}

// Money comes from the database as exact decimals; display only, never compute.
export function formatMoney(amount: number | string | null | undefined, currency: string | null | undefined) {
  if (amount === null || amount === undefined || amount === '' || !currency) return '—';
  const value = typeof amount === 'string' ? Number(amount) : amount;
  try {
    // Language-aware, always Latin digits (Phase 2 decision): "$120.00" in English, "‏120.00 US$" in Arabic.
    return new Intl.NumberFormat(localeFor(currentLanguage()), { style: 'currency', currency, minimumFractionDigits: 2, numberingSystem: 'latn' } as Intl.NumberFormatOptions).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}
