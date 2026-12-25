import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import SectionCard from '../../components/SectionCard';
import StatusBadge from '../../components/StatusBadge';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { READINESS_LABEL } from '../people/readiness';
import { fetchTeacherReadinessMissing, TEACHER_MISSING, teacherFixHref, type TeacherMissingKey } from '../../services/peopleReadinessService';

/**
 * Phase 5B: teacher readiness on the teacher profile, from the database (essential requirements only). A teacher
 * who is not ready is "Onboarding": not offered for new assignments (5D) but nothing already assigned changes.
 */
export default function TeacherReadinessCard({ teacherId, status }: { teacherId: string; status: string | null }) {
  const { t } = useDashboardLanguage();
  const [missing, setMissing] = useState<TeacherMissingKey[] | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading');

  useEffect(() => {
    let cancelled = false;
    fetchTeacherReadinessMissing(teacherId)
      .then((result) => { if (cancelled) return; setMissing(result); setState(result ? 'ready' : 'unavailable'); })
      .catch(() => { if (!cancelled) setState('error'); });
    return () => { cancelled = true; };
  }, [teacherId]);

  if (state === 'unavailable') return null;
  const inactive = (status || 'active') !== 'active';
  const readiness = inactive ? 'inactive' : missing && missing.length ? 'needs_setup' : 'ready';
  return (
    <SectionCard title="Readiness" subtitle="Essentials for new assignments: an active dashboard account, programs with teaching languages, weekly availability and a time zone.">
      {state === 'error' && <p className="dashboard-inline-error" role="alert">{t('Readiness could not be loaded.')}</p>}
      {state === 'loading' && <p className="academy-note">{t('Loading readiness…')}</p>}
      {state === 'ready' && (
        <div className="people-profile-status__readiness">
          <StatusBadge label={readiness === 'needs_setup' ? 'Onboarding' : READINESS_LABEL[readiness]} tone={readiness === 'ready' ? 'success' : readiness === 'inactive' ? 'neutral' : 'warning'} />
          {readiness === 'needs_setup' && (
            <ul className="people-readiness__missing" aria-label={t('Missing for readiness')}>
              {(missing || []).map((key) => {
                const item = TEACHER_MISSING[key];
                if (!item) return null;
                return (
                  <li key={key}>
                    <Link className="people-readiness__fix" to={teacherFixHref(teacherId, item.fix, key)} title={t(item.fixLabel)}>
                      {t('Missing: {{item}}', { item: t(item.label) })}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {readiness === 'needs_setup' && <p className="academy-note">{t('Onboarding teachers are not offered for new assignments. Students and sessions already assigned stay as they are.')}</p>}
        </div>
      )}
    </SectionCard>
  );
}
