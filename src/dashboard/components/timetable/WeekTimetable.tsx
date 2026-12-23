import { useMemo } from 'react';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../../i18n/catalogLabels';
import {
  formatDayHeader,
  formatTime,
  layoutLanes,
  minutesLabel,
  wallMinutes,
  weekDates,
  zonedParts,
} from '../../services/schedulingTime';
import type { TimetableAppointment } from '../../services/timetableService';

const PX_PER_MINUTE = 2.2;

export const statusLabels: Record<string, string> = {
  scheduled: 'Scheduled',
  rescheduled: 'Rescheduled',
  live: 'Live',
  completed: 'Completed',
  cancelled: 'Cancelled',
  student_absent: 'Learner absent',
  teacher_absent: 'Teacher absent',
  no_show: 'No-show',
  converted: 'Enrolled',
  not_converted: 'Not enrolled',
};

// Readable widths for the week grid: a day column, and one lane of overlapping sessions.
const MIN_DAY_WIDTH = 160;
const MIN_LANE_WIDTH = 116;

export function typeLabel(type: string) {
  return type === 'trial' ? 'Free trial' : 'Regular session';
}

type Placed = TimetableAppointment & { day: string; start: number; end: number };

// One appointment spanning midnight is drawn on each day it touches.
function place(appointments: TimetableAppointment[], days: string[], zone: string): Placed[] {
  const placed: Placed[] = [];
  appointments.forEach((item) => {
    const startParts = zonedParts(item.starts_at, zone);
    const endParts = zonedParts(item.ends_at, zone);
    days.forEach((day) => {
      if (day < startParts.date || day > endParts.date) return;
      const start = day === startParts.date ? wallMinutes(item.starts_at, zone) : 0;
      const end = day === endParts.date ? wallMinutes(item.ends_at, zone) : 24 * 60;
      if (end <= start && !(day === startParts.date && day !== endParts.date)) return;
      placed.push({ ...item, day, start, end: end <= start ? 24 * 60 : end });
    });
  });
  return placed;
}

export default function WeekTimetable({ appointments, weekStart, zone, onOpen, emptyLabel }: {
  appointments: TimetableAppointment[];
  weekStart: string;
  zone: string;
  onOpen: (appointment: TimetableAppointment) => void;
  emptyLabel?: string;
}) {
  const { t, language } = useDashboardLanguage();
  const { programLabel } = useCatalogLabels();
  const locale = language === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  const days = useMemo(() => weekDates(weekStart), [weekStart]);
  const today = zonedParts(new Date(), zone).date;
  const placed = useMemo(() => place(appointments, days, zone), [appointments, days, zone]);

  // Fit the axis to the week's appointments (one hour either side, at least
  // eight hours); an empty week shows 08:00-18:00.
  const earliest = placed.length ? Math.min(...placed.map((item) => Math.floor(item.start / 60))) : 9;
  const latest = placed.length ? Math.max(...placed.map((item) => Math.ceil(item.end / 60))) : 17;
  const firstHour = Math.max(0, earliest - 1);
  const lastHour = Math.min(24, Math.max(latest + 1, firstHour + 8));
  const axisStart = firstHour * 60;
  const height = (lastHour - firstHour) * 60 * PX_PER_MINUTE;

  const byDay = useMemo(() => {
    const map = new Map<string, Placed[]>();
    days.forEach((day) => map.set(day, []));
    placed.forEach((item) => map.get(item.day)?.push(item));
    return map;
  }, [days, placed]);

  function describe(item: TimetableAppointment) {
    return [
      `${formatTime(item.starts_at, zone, locale)}–${formatTime(item.ends_at, zone, locale)}`,
      t(typeLabel(item.session_type)),
      item.learner_name || t('Learner not recorded'),
      item.teacher_name || t('No teacher'),
      item.program_name ? programLabel(item.program_id, item.program_name) : t('No program'),
      t(statusLabels[item.status] || item.status),
    ].join(' · ');
  }

  function card(item: Placed, style?: React.CSSProperties) {
    return (
      <button
        key={`${item.appointment_id}:${item.day}`}
        type="button"
        className={`timetable-event timetable-event--${item.session_type} timetable-event--${item.active ? 'active' : 'inactive'} timetable-event--status-${item.status}`}
        style={style}
        onClick={() => onOpen(item)}
        title={describe(item)}
        aria-label={describe(item)}
      >
        <bdi className="timetable-event__time" dir="ltr">{formatTime(item.starts_at, zone, locale)}–{formatTime(item.ends_at, zone, locale)}</bdi>
        <span className="timetable-event__meta">
          <span className="timetable-event__type">{t(item.session_type === 'trial' ? 'Trial' : 'Regular')}</span> · {t(statusLabels[item.status] || item.status)}
        </span>
        <strong className="timetable-event__learner">{item.learner_name || t('Learner not recorded')}</strong>
        <span className="timetable-event__meta">{item.teacher_name || t('No teacher')} · {item.program_name ? programLabel(item.program_id, item.program_name) : t('No program')}</span>
      </button>
    );
  }

  // Lanes per day: a busy day gets a wider column (and the grid scrolls sideways)
  // instead of squeezing overlapping sessions into unreadable slivers.
  const lanesByDay = new Map(days.map((day) => [day, layoutLanes((byDay.get(day) || []).map((item) => ({ id: item.appointment_id, start: item.start, end: item.end })))]));
  const columns = days.map((day) => {
    const widest = Math.max(1, ...[...(lanesByDay.get(day)?.values() || [])].map((lane) => lane.lanes));
    return `minmax(${Math.max(MIN_DAY_WIDTH, widest * MIN_LANE_WIDTH)}px, 1fr)`;
  });

  return (
    <div className="timetable">
      <div className="timetable-grid" tabIndex={0} role="region" aria-label={t('Weekly timetable')} style={{ ['--timetable-height' as string]: `${height}px`, gridTemplateColumns: `56px ${columns.join(' ')}` }}>
        <div className="timetable-grid__corner" aria-hidden="true" />
        {days.map((day) => {
          const header = formatDayHeader(day, locale);
          return (
            <div key={day} className={`timetable-grid__day-header${day === today ? ' is-today' : ''}`}>
              <strong>{header.weekday}</strong>
              <span>{header.date}</span>
            </div>
          );
        })}
        <div className="timetable-grid__axis" style={{ height }} aria-hidden="true">
          {Array.from({ length: lastHour - firstHour + 1 }, (_, index) => (
            <span key={index} style={{ top: index * 60 * PX_PER_MINUTE }}>{minutesLabel((firstHour + index) * 60)}</span>
          ))}
        </div>
        {days.map((day) => {
          const items = byDay.get(day) || [];
          const lanes = lanesByDay.get(day) || new Map();
          return (
            <div key={day} className={`timetable-grid__column${day === today ? ' is-today' : ''}`} style={{ height }}>
              {Array.from({ length: lastHour - firstHour }, (_, index) => (
                <span key={index} className="timetable-grid__hour-line" style={{ top: index * 60 * PX_PER_MINUTE }} aria-hidden="true" />
              ))}
              {items.map((item) => {
                const lane = lanes.get(item.appointment_id) || { lane: 0, lanes: 1 };
                return card(item, {
                  top: (item.start - axisStart) * PX_PER_MINUTE,
                  height: Math.max((item.end - item.start) * PX_PER_MINUTE, 22),
                  insetInlineStart: `calc(${(lane.lane / lane.lanes) * 100}% + 2px)`,
                  width: `calc(${100 / lane.lanes}% - 4px)`,
                });
              })}
            </div>
          );
        })}
      </div>

      <div className="timetable-agenda">
        {days.map((day) => {
          const header = formatDayHeader(day, locale);
          const items = (byDay.get(day) || []).slice().sort((a, b) => a.start - b.start);
          return (
            <section key={day} className={`timetable-agenda__day${day === today ? ' is-today' : ''}`}>
              <h3>{header.weekday} <span>{header.date}</span></h3>
              {items.length ? items.map((item) => card(item)) : <p className="academy-muted">{emptyLabel || t('No appointments')}</p>}
            </section>
          );
        })}
      </div>
    </div>
  );
}
