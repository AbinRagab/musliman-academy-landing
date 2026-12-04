import { useEffect, useMemo, useState } from 'react';
import ActionButton from '../ActionButton';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import {
  addDays,
  formatDayHeader,
  formatTime,
  offsetLabel,
  weekDates,
  weekRange,
  zonedParts,
} from '../../services/schedulingTime';
import { findAvailableSlots, type SetupGap, type SlotSearchResult, type UnconfirmedCode } from '../../services/timetableService';
import ManualTimeEntry from './ManualTimeEntry';
import { gapsAsUnconfirmed, unconfirmedLabels } from './schedulingLabels';

// manual: typed in by staff, never offered as free; unconfirmed lists what
// could not be checked (teacher setup, learner availability).
export type PickedSlot = { startsAt: string; learnerConfirmed: boolean; manual?: boolean; unconfirmed?: UnconfirmedCode[] };

// The selected teacher's week: working hours, occupied times (never whose),
// and every start where the whole session fits for teacher and learner.
export default function SlotPicker({
  teacherId, studentId, leadId, durationMinutes, excludeClassId, weekStart, onWeekChange, zone, selected, onSelect, multiple = false, refreshKey = 0,
  onTeacherSetup, programId = null, language: teachingLanguage = null, teacherGaps = [],
}: {
  teacherId: string;
  studentId?: string | null;
  leadId?: string | null;
  durationMinutes: number;
  excludeClassId?: string | null;
  weekStart: string;
  onWeekChange: (weekStart: string) => void;
  zone: string;
  selected: PickedSlot[];
  onSelect: (slot: PickedSlot) => void;
  multiple?: boolean;
  refreshKey?: number;
  onTeacherSetup?: () => void;
  programId?: string | null;
  language?: string | null;
  teacherGaps?: SetupGap[];
}) {
  const { t, language } = useDashboardLanguage();
  const locale = language === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  const [result, setResult] = useState<SlotSearchResult | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const days = useMemo(() => weekDates(weekStart), [weekStart]);
  const [from, to] = useMemo(() => weekRange(weekStart, zone), [weekStart, zone]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    findAvailableSlots({ teacherId, from, to, durationMinutes, studentId, leadId, excludeClassId })
      .then((value) => { if (!cancelled) { setResult(value); setError(''); } })
      .catch((loadError) => { if (!cancelled) setError(loadError instanceof Error ? loadError.message : String(loadError)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [teacherId, from, to, durationMinutes, studentId, leadId, excludeClassId, refreshKey]);

  const byDay = (items: Array<{ start: string; end?: string }>) => {
    const map = new Map<string, typeof items>();
    days.forEach((day) => map.set(day, []));
    items.forEach((item) => map.get(zonedParts(item.start, zone).date)?.push(item));
    return map;
  };

  const slotsByDay = useMemo(() => {
    const map = new Map<string, SlotSearchResult['slots']>();
    days.forEach((day) => map.set(day, []));
    (result?.slots || []).forEach((slot) => map.get(zonedParts(slot.starts_at, zone).date)?.push(slot));
    return map;
  }, [result, days, zone]);
  const hoursByDay = useMemo(() => byDay((result?.available || []).map(([start, end]) => ({ start, end }))), [result, days, zone]); // eslint-disable-line react-hooks/exhaustive-deps
  const busyByDay = useMemo(() => {
    const map = new Map<string, SlotSearchResult['busy']>();
    days.forEach((day) => map.set(day, []));
    (result?.busy || []).forEach((item) => map.get(zonedParts(item.starts_at, zone).date)?.push(item));
    return map;
  }, [result, days, zone]);

  const isSelected = (startsAt: string) => selected.some((item) => new Date(item.startsAt).getTime() === new Date(startsAt).getTime());
  const prepare = result?.mode === 'prepare';
  // Gaps that apply to every time of this teacher (qualification is known only to the caller).
  const teacherUnconfirmed = gapsAsUnconfirmed([...new Set([...(result?.teacher_missing || []), ...teacherGaps])]);
  const pickSlot = (startsAt: string, learnerConfirmed: boolean) => onSelect({
    startsAt, learnerConfirmed,
    unconfirmed: [...teacherUnconfirmed, ...(learnerConfirmed ? [] : ['LEARNER_AVAILABILITY_UNKNOWN' as UnconfirmedCode])],
  });
  const manualEntry = (
    <ManualTimeEntry teacherId={teacherId} studentId={studentId} leadId={leadId} programId={programId} language={teachingLanguage} durationMinutes={durationMinutes}
      excludeClassId={excludeClassId} zone={zone} defaultDate={weekStart} onUse={(pick) => onSelect(pick)} />
  );
  const manualPicks = selected.filter((item) => item.manual);

  return (
    <div className="slot-picker">
      <div className="slot-picker__toolbar">
        <ActionButton type="button" variant="ghost" onClick={() => onWeekChange(addDays(weekStart, -7))}>{t('Previous week')}</ActionButton>
        <strong aria-live="polite">{formatDayHeader(weekStart, locale).date} – {formatDayHeader(addDays(weekStart, 6), locale).date}</strong>
        <ActionButton type="button" variant="ghost" onClick={() => onWeekChange(addDays(weekStart, 7))}>{t('Next week')}</ActionButton>
        <span className="timetable-zone-label">{t('Times in {{zone}} ({{offset}})', { zone, offset: offsetLabel(from, zone) })}</span>
      </div>

      {error && <div className="dashboard-inline-error" role="alert">{error}</div>}
      {loading && !result && <div className="dashboard-loading" role="status">{t('Finding available times')}</div>}

      {result && !result.teacher_configured && !prepare && (
        <div className="academy-warning" role="status">
          {t('Availability not configured')}. {t('This teacher has no teaching hours yet, so no time can be offered.')}
          {onTeacherSetup && <> <ActionButton type="button" variant="secondary" onClick={onTeacherSetup}>{t('Set up teaching hours')}</ActionButton></>}
        </div>
      )}
      {result && prepare && teacherUnconfirmed.length > 0 && (
        <div className="unconfirmed-panel" role="note">
          <strong>{t('Teacher availability unconfirmed')}</strong>
          <ul>{teacherUnconfirmed.map((code) => <li key={code}>{t(unconfirmedLabels[code])}</li>)}</ul>
          <p>{t('Preparation mode: you can still book by choosing a time yourself. Double-booking of the teacher or the learner is always refused.')}</p>
          {onTeacherSetup && !result.teacher_configured && <ActionButton type="button" variant="secondary" onClick={onTeacherSetup}>{t('Set up teaching hours')}</ActionButton>}
        </div>
      )}
      {result && !result.teacher_configured && prepare && (
        <>
          {result.busy.length > 0 && (
            <div className="slot-picker__known-busy">
              <p className="academy-muted">{t('Known bookings this week (these times cannot be used)')}:</p>
              <ul className="slot-picker__busy">
                {result.busy.map((item) => (
                  <li key={item.starts_at + item.ends_at}>
                    {formatDayHeader(zonedParts(item.starts_at, zone).date, locale).short} <bdi dir="ltr">{formatTime(item.starts_at, zone, locale)}–{formatTime(item.ends_at, zone, locale)}</bdi> · {t(item.teacher ? (item.learner ? 'Teacher and learner busy' : 'Teacher busy') : 'Learner busy')}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {manualEntry}
        </>
      )}
      {manualPicks.length > 0 && (
        <ul className="slot-picker__manual-picks" aria-label={t('Manually chosen times')}>
          {manualPicks.map((item) => (
            <li key={item.startsAt}>
              <span className="slot-chip slot-chip--manual is-selected">{t('Manual')} · {zonedParts(item.startsAt, zone).date} {formatTime(item.startsAt, zone, locale)}</span>
              {' '}<span className="academy-muted">{t('unconfirmed')}: {(item.unconfirmed || []).map((code) => t(unconfirmedLabels[code])).join(' · ') || t('nothing')}</span>
            </li>
          ))}
        </ul>
      )}
      {result && result.teacher_configured && !result.learner_known && (
        <p className="academy-warning-inline">{t('Learner availability unconfirmed')}: {t('times below fit the teacher and avoid the learner\'s existing bookings. Confirm with the family.')}</p>
      )}
      {result && result.teacher_configured && result.learner_known && (
        <p className="academy-note">{t('Only times inside both the teacher\'s hours and the learner\'s availability are offered.')}</p>
      )}

      {result && result.teacher_configured && (
        <div className="slot-picker__week">
          {days.map((day) => {
            const header = formatDayHeader(day, locale);
            const slots = slotsByDay.get(day) || [];
            const hours = hoursByDay.get(day) || [];
            const busy = busyByDay.get(day) || [];
            return (
              <section key={day} className="slot-picker__day" aria-label={`${header.weekday} ${header.date}`}>
                <h4>{header.weekday} <span>{header.date}</span></h4>
                <p className="slot-picker__hours">
                  {hours.length
                    ? hours.map((item, index) => (
                      <span key={item.start}>{index > 0 && ', '}<bdi dir="ltr">{formatTime(item.start, zone, locale)}–{formatTime(item.end as string, zone, locale)}</bdi></span>
                    ))
                    : t('Not working')}
                </p>
                {busy.length > 0 && (
                  <ul className="slot-picker__busy">
                    {busy.map((item) => (
                      <li key={item.starts_at + item.ends_at}>
                        <bdi dir="ltr">{formatTime(item.starts_at, zone, locale)}–{formatTime(item.ends_at, zone, locale)}</bdi> · {t(item.teacher ? (item.learner ? 'Teacher and learner busy' : 'Teacher busy') : 'Learner busy')}
                        {' '}({t(item.session_type === 'trial' ? 'Trial' : 'Regular')})
                      </li>
                    ))}
                  </ul>
                )}
                <div className="slot-picker__slots">
                  {slots.length === 0 && hours.length > 0 && <span className="academy-muted">{t('No free time')}</span>}
                  {slots.map((slot) => (
                    <button
                      key={slot.starts_at}
                      type="button"
                      className={`slot-chip${isSelected(slot.starts_at) ? ' is-selected' : ''}${slot.learner_confirmed ? '' : ' slot-chip--unconfirmed'}`}
                      aria-pressed={isSelected(slot.starts_at)}
                      onClick={() => pickSlot(slot.starts_at, slot.learner_confirmed)}
                      title={slot.learner_confirmed ? t('Inside the learner\'s availability') : t('Learner availability unconfirmed')}
                    >
                      {formatTime(slot.starts_at, zone, locale)}
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {result && result.teacher_configured && result.slots.length === 0 && (
        <p className="academy-warning" role="status">{t('No shared time this week. Try the next week, another teacher, or a shorter session.')}</p>
      )}
      {result && result.teacher_configured && prepare && (
        <details className="slot-picker__manual">
          <summary>{t('Choose a time that is not offered (manual, unconfirmed)')}</summary>
          {manualEntry}
        </details>
      )}
      {multiple && <p className="academy-note">{t('Select one time on each weekday the class should repeat.')}</p>}
    </div>
  );
}
