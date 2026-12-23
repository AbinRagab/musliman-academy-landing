// Follow-up dates are chosen in Cairo time (owner decision D4), whatever the time zone of the computer.
import { getAcademyTodayDate } from '../../services/dateUtils';

export const CAIRO = 'Africa/Cairo';
/** Suggested follow-up: two days ahead (Cairo calendar), at 10:00 Cairo time. */
export const FOLLOW_UP_DAYS = 2;
export const FOLLOW_UP_TIME = '10:00';

function cairoParts(instant: Date) {
  // machine-format: en-CA parts feed time-zone arithmetic, never shown to people.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: CAIRO, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '00';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}`, second: Number(get('second')) };
}

function offsetMs(instant: number) {
  const { date, time, second } = cairoParts(new Date(instant));
  return Date.parse(`${date}T${time}:00Z`) + second * 1000 - Math.floor(instant / 1000) * 1000;
}

/** The instant at which Cairo clocks show `date` `time` (two refinements settle a clock change). */
export function cairoInstant(date: string, time: string): Date {
  const wall = Date.parse(`${date}T${time}:00Z`);
  let guess = wall - offsetMs(wall);
  for (let i = 0; i < 2; i += 1) guess = wall - offsetMs(guess);
  return new Date(guess);
}

export function addDays(isoDate: string, days: number) {
  const [year, month, day] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Value for <input type="datetime-local"> showing the instant in Cairo time ("YYYY-MM-DDTHH:mm"). */
export function toCairoInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return '';
  const { date, time } = cairoParts(instant);
  return `${date}T${time}`;
}

/** ISO instant from a datetime-local value read as Cairo time; null when empty or invalid. */
export function fromCairoInput(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(value.trim());
  if (!match) return null;
  return cairoInstant(match[1], match[2]).toISOString();
}

/** The suggested follow-up as a datetime-local value in Cairo time. */
export function suggestedFollowUpInput(now = new Date()) {
  return `${addDays(getAcademyTodayDate(CAIRO, now), FOLLOW_UP_DAYS)}T${FOLLOW_UP_TIME}`;
}

/** The current Cairo time as a datetime-local value (default "when" of a contact). */
export function nowCairoInput(now = new Date()) {
  return toCairoInput(now.toISOString());
}

export type FollowUpState = 'none' | 'overdue' | 'today' | 'upcoming';

/** Same day rules as KPI A4: due = on or before today's Cairo date; overdue = before today. Closed leads have none. */
export function followUpState(lead: { next_follow_up_at: string | null; status: string }, now = new Date()): FollowUpState {
  if (!lead.next_follow_up_at || lead.status === 'enrolled' || lead.status === 'lost') return 'none';
  const day = cairoParts(new Date(lead.next_follow_up_at)).date;
  const today = getAcademyTodayDate(CAIRO, now);
  if (day < today) return 'overdue';
  if (day === today) return 'today';
  return 'upcoming';
}

/** A next step is meaningful when it says what will happen, not just "follow up". */
export function isMeaningfulNextStep(text: string) {
  const value = text.trim().replace(/\s+/g, ' ');
  if (value.length < 5) return false;
  return !/^(follow[ -]?up|todo|tbd|n\/a|na|-+|\.+|call|متابعة)$/i.test(value);
}
