import ActionButton from '../ActionButton';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { WEEKDAY_KEYS } from '../../services/schedulingTime';
import type { WeeklyWindow } from '../../services/timetableService';

// Several windows per day are allowed (e.g. Sunday 09:00-12:00 and 16:00-20:00).
// problems: an already translated message per window index, shown under that window.
export default function WeeklyWindowsEditor({ windows, onChange, disabled = false, idPrefix, problems = {} }: {
  windows: WeeklyWindow[];
  onChange: (windows: WeeklyWindow[]) => void;
  disabled?: boolean;
  idPrefix: string;
  problems?: Record<number, string>;
}) {
  const { t } = useDashboardLanguage();

  function setWindow(index: number, patch: Partial<WeeklyWindow>) {
    onChange(windows.map((item, position) => (position === index ? { ...item, ...patch } : item)));
  }

  return (
    <div className="weekly-windows dashboard-fields">
      {WEEKDAY_KEYS.map((dayName, weekday) => {
        const rows = windows.map((item, index) => ({ item, index })).filter(({ item }) => item.weekday === weekday);
        return (
          <div key={dayName} className="weekly-windows__day">
            <strong className="weekly-windows__label">{t(dayName)}</strong>
            <div className="weekly-windows__rows">
              {rows.length === 0 && <span className="academy-muted">{t('Not available')}</span>}
              {rows.map(({ item, index }) => (
                <div key={index} className={`weekly-windows__row${problems[index] ? ' is-invalid' : ''}`}>
                  <label>
                    <span className="dashboard-sr-only">{t('{{day}} from', { day: t(dayName) })}</span>
                    <input id={`${idPrefix}-${index}-start`} type="time" step={900} value={item.start_time} disabled={disabled}
                      onChange={(event) => setWindow(index, { start_time: event.target.value })} required
                      aria-invalid={Boolean(problems[index])} aria-describedby={problems[index] ? `${idPrefix}-${index}-problem` : undefined} />
                  </label>
                  <span aria-hidden="true">–</span>
                  <label>
                    <span className="dashboard-sr-only">{t('{{day}} until', { day: t(dayName) })}</span>
                    <input type="time" step={900} value={item.end_time === '24:00' ? '23:59' : item.end_time} disabled={disabled}
                      onChange={(event) => setWindow(index, { end_time: event.target.value === '23:59' ? '24:00' : event.target.value })} required
                      aria-invalid={Boolean(problems[index])} aria-describedby={problems[index] ? `${idPrefix}-${index}-problem` : undefined} />
                  </label>
                  {!disabled && (
                    <ActionButton type="button" variant="ghost" onClick={() => onChange(windows.filter((_, position) => position !== index))}
                      aria-label={t('Remove {{day}} window', { day: t(dayName) })}>
                      {t('Remove')}
                    </ActionButton>
                  )}
                  {problems[index] && <small id={`${idPrefix}-${index}-problem`} className="dashboard-field-error weekly-windows__problem">{problems[index]}</small>}
                </div>
              ))}
            </div>
            {!disabled && (
              <ActionButton type="button" variant="ghost" onClick={() => onChange([...windows, { weekday, start_time: '16:00', end_time: '20:00' }])}
                aria-label={t('Add a {{day}} window', { day: t(dayName) })}>
                {t('Add window')}
              </ActionButton>
            )}
          </div>
        );
      })}
      <p className="academy-note">{t('Choose 23:59 as the end to mean "until midnight".')}</p>
    </div>
  );
}
