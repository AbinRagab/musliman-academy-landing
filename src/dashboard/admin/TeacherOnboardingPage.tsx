import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import DashboardPageHeader from '../components/DashboardPageHeader';
import SectionCard from '../components/SectionCard';
import ActionButton from '../components/ActionButton';
import AccessDeniedPage from '../auth/pages/AccessDeniedPage';
import { useAuth } from '../auth/AuthProvider';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { usePrograms } from '../../shared/services/programsService';
import TeacherSetupForm, { type AccountDraft, type TeacherSetupResult } from '../components/teachers/TeacherSetupForm';
import { onboardingGapLabels, qualificationSummary, weeklySummary } from '../components/teachers/teacherSetupModel';
import { WEEKDAY_KEYS } from '../services/schedulingTime';
import { listTeachingLanguages, type TeachingLanguage } from '../services/timetableService';

// Accounts are created by create-user, which only Super Admins and Admins may call.
const teacherCreatorRoles = ['super_admin', 'admin'] as const;

export default function TeacherOnboardingPage() {
  const { t, language } = useDashboardLanguage();
  const { role } = useAuth();
  const { programs } = usePrograms();
  const location = useLocation();
  // Details carried over from Accounts & Roles (never the password).
  const prefill = (location.state as { account?: Partial<AccountDraft> } | null)?.account;
  const [result, setResult] = useState<TeacherSetupResult | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [languages, setLanguages] = useState<TeachingLanguage[]>([]);
  useEffect(() => { listTeachingLanguages().then(setLanguages).catch(() => setLanguages([])); }, []);

  if (!role || !(teacherCreatorRoles as readonly string[]).includes(role)) return <AccessDeniedPage />;

  return (
    <div className="dashboard-page academy-page">
      <DashboardPageHeader eyebrow="ACADEMIC TEAM" title="Add Teacher"
        subtitle="Create the teacher's account and enter the programs, teaching languages and weekly hours used to match them with learners."
        action={<Link className="dashboard-action dashboard-action--ghost" to="/dashboard/admin/teachers">{t('All teachers')}</Link>} />

      {!result ? (
        <SectionCard title="New teacher" subtitle="Values are kept when you go back to correct a section. Nothing is saved until the last step.">
          <TeacherSetupForm key={formKey} mode="create" initialAccount={prefill} onSaved={setResult} />
        </SectionCard>
      ) : (
        <SectionCard title={result.missing.length ? 'Teacher saved with incomplete setup' : 'Teacher created and ready for matching'}>
          <div className="teacher-setup__result" role="status">
            {result.missing.length === 0
              ? <p className="academy-success">{t('{{name}} is listed as ready in Timetable → Scheduling rules and is offered as a confirmed match for the pairs below.', { name: result.profile.full_name })}</p>
              : <p className="academy-warning">{t('Still missing')}: {result.missing.map((gap) => t(onboardingGapLabels[gap])).join(' · ')}. {t('The teacher appears under "Teachers who still need setup" in Timetable → Scheduling rules until this is completed.')}</p>}
            <dl className="booking-facts">
              <dt>{t('Teacher')}</dt><dd>{result.profile.full_name}</dd>
              <dt>{t('Programs and teaching languages')}</dt>
              <dd>{result.profile.qualifications.length ? <ul className="teacher-setup__list">{qualificationSummary(result.profile.qualifications, programs, languages, language).map((line) => <li key={line}><bdi>{line}</bdi></li>)}</ul> : t('None')}</dd>
              <dt>{t('Time zone')}</dt><dd>{result.profile.timezone || t('Not set')}</dd>
              <dt>{t('Weekly hours')}</dt>
              <dd>{result.profile.weekly.length ? <ul className="teacher-setup__list">{weeklySummary(result.profile.weekly).map(([weekday, ranges]) => <li key={weekday}>{t(WEEKDAY_KEYS[weekday])}: <bdi dir="ltr">{ranges.join(', ')}</bdi></li>)}</ul> : t('None')}</dd>
            </dl>
            <div className="dashboard-form-actions">
              <Link className="dashboard-action dashboard-action--copper" to={`/dashboard/admin/teachers/${result.teacherId}`}>{t('Open teacher profile')}</Link>
              <Link className="dashboard-action dashboard-action--secondary" to={`/dashboard/admin/teachers/${result.teacherId}#date-changes`}>{t('Add date-specific time off')}</Link>
              <ActionButton type="button" variant="ghost" onClick={() => { setResult(null); setFormKey((key) => key + 1); }}>{t('Add another teacher')}</ActionButton>
            </div>
          </div>
        </SectionCard>
      )}
    </div>
  );
}
