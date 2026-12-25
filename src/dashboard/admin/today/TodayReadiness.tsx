import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import SectionCard from '../../components/SectionCard';
import { useAuth } from '../../auth/AuthProvider';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import {
  fetchReadinessSummary,
  STUDENT_MISSING,
  TEACHER_MISSING,
  type ReadinessSummary,
  type StudentMissingKey,
  type TeacherMissingKey,
} from '../../services/peopleReadinessService';

const ACADEMIC_ROLES = ['super_admin', 'admin', 'academic_manager'];
/** Students and Teachers readiness filters for each server item. */
const STUDENT_FILTER: Record<StudentMissingKey, string> = {
  program: 'no_program', teaching_language: 'no_language', learner_type: 'no_learner_type', teacher: 'no_teacher',
  timezone: 'no_timezone', schedule: 'no_schedule', guardian: 'no_guardian',
};
const TEACHER_FILTER: Record<TeacherMissingKey, string> = { account: 'no_account', programs: 'no_programs', availability: 'no_availability', timezone: 'no_timezone' };

/**
 * Phase 5B: exact readiness totals on Today (get_people_readiness_summary). Each count opens the matching filtered
 * list. Academic roles only; hidden where the database function is not available yet.
 */
export default function TodayReadiness({ refreshKey }: { refreshKey: number }) {
  const { role } = useAuth();
  const { t } = useDashboardLanguage();
  const allowed = Boolean(role && ACADEMIC_ROLES.includes(role));
  const [summary, setSummary] = useState<ReadinessSummary | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading');

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    fetchReadinessSummary()
      .then((result) => { if (cancelled) return; setSummary(result); setState(result ? 'ready' : 'unavailable'); })
      .catch(() => { if (!cancelled) setState('error'); });
    return () => { cancelled = true; };
  }, [allowed, refreshKey]);

  if (!allowed || state === 'unavailable') return null;
  return (
    <SectionCard title="Readiness" className="today-readiness" subtitle="Essential setup only. Each count opens the matching list.">
      {state === 'loading' && <p className="dashboard-loading" role="status">{t('Loading readiness…')}</p>}
      {state === 'error' && <p className="dashboard-inline-error" role="alert">{t('Readiness could not be loaded.')}</p>}
      {state === 'ready' && summary && (
        <div className="today-readiness__rows">
          <div>
            <Link to="/dashboard/admin/students?status=active&readiness=needs_setup" className="today-readiness__total">
              {t('{{count}} of {{total}} active students need setup', { count: summary.students.needs_setup, total: summary.students.active })}
            </Link>
            <ul className="today-readiness__items">
              {(Object.keys(STUDENT_MISSING) as StudentMissingKey[]).filter((key) => summary.students.missing[key]).map((key) => (
                <li key={key}><Link to={`/dashboard/admin/students?status=active&readiness=${STUDENT_FILTER[key]}`}>{t(STUDENT_MISSING[key].label)}: {summary.students.missing[key]}</Link></li>
              ))}
            </ul>
          </div>
          <div>
            <Link to="/dashboard/admin/teachers?status=active&readiness=needs_setup" className="today-readiness__total">
              {t('{{count}} of {{total}} active teachers are onboarding', { count: summary.teachers.onboarding, total: summary.teachers.active })}
            </Link>
            <ul className="today-readiness__items">
              {(Object.keys(TEACHER_MISSING) as TeacherMissingKey[]).filter((key) => summary.teachers.missing[key]).map((key) => (
                <li key={key}><Link to={`/dashboard/admin/teachers?status=active&readiness=${TEACHER_FILTER[key]}`}>{t(TEACHER_MISSING[key].label)}: {summary.teachers.missing[key]}</Link></li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </SectionCard>
  );
}
