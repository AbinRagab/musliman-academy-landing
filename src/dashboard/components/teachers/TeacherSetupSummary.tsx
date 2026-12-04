import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { WEEKDAY_KEYS } from '../../services/schedulingTime';
import type { Qualification, TeachingLanguage, WeeklyWindow } from '../../services/timetableService';
import { qualificationSummary, weeklySummary } from './teacherSetupModel';

// Saved values shown as plain text (review step, teacher profile, result page):
// one line per program with its languages, one line per day with its windows.
export function QualificationLines({ qualifications, programs, languages }: {
  qualifications: Qualification[];
  programs: Array<{ id: string; name: string }>;
  languages: TeachingLanguage[];
}) {
  const { t, language } = useDashboardLanguage();
  const lines = qualificationSummary(qualifications, programs, languages, language);
  if (!lines.length) return <span className="academy-warning-inline">{t('None')}</span>;
  return (
    <ul className="teacher-setup__pairs">
      {lines.map((line) => {
        const [program, codes] = line.split(' — ');
        return <li key={line}><strong>{program}</strong><span className="dashboard-sr-only"> — </span><span>{codes}</span></li>;
      })}
    </ul>
  );
}

export function WeeklyHoursLines({ windows }: { windows: WeeklyWindow[] }) {
  const { t } = useDashboardLanguage();
  if (!windows.length) return <span className="academy-warning-inline">{t('None')}</span>;
  return (
    <ul className="teacher-setup__hours">
      {weeklySummary(windows).map(([weekday, ranges]) => (
        <li key={weekday}>
          <span className="teacher-setup__day">{t(WEEKDAY_KEYS[weekday])}</span><span className="dashboard-sr-only">: </span>
          <bdi className="teacher-setup__ranges" dir="ltr">{ranges.join(', ')}</bdi>
        </li>
      ))}
    </ul>
  );
}
