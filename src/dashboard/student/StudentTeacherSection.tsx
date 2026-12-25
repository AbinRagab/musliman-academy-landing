import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../components/ActionButton';
import SectionCard from '../components/SectionCard';
import AssignTeacherDrawer from '../admin/students/AssignTeacherDrawer';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { formatDate } from '../i18n/format';
import {
  AssignmentUnavailable,
  getStudentTeacherOptions,
  SOURCE_LABEL,
  type StudentTeacherOptions,
} from '../services/teacherAssignmentService';

// Phase 5D: the assigned teacher, how to change it, and every change with who, when and why.
export default function StudentTeacherSection({ studentId, studentName, onChanged }: { studentId: string; studentName: string; onChanged?: () => void }) {
  const { t, language } = useDashboardLanguage();
  const [options, setOptions] = useState<StudentTeacherOptions | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error' | 'unavailable'>('loading');
  const [assigning, setAssigning] = useState(false);
  const [notice, setNotice] = useState('');

  const load = useCallback(() => {
    let cancelled = false;
    getStudentTeacherOptions(studentId)
      .then((value) => { if (!cancelled) { setOptions(value); setState('ready'); } })
      .catch((failure) => { if (!cancelled) setState(failure instanceof AssignmentUnavailable ? 'unavailable' : 'error'); });
    return () => { cancelled = true; };
  }, [studentId]);
  useEffect(load, [load]);

  if (state === 'unavailable') return null;
  const current = options?.teachers.find((teacher) => teacher.current) ?? null;
  const eligibleCount = options?.teachers.filter((teacher) => teacher.eligible && !teacher.current).length ?? 0;

  return (
    <section id="teacher" className="student-teacher-section" aria-label={t('Assigned teacher')}>
      <SectionCard
        title="Assigned teacher"
        subtitle="Changing the teacher does not move or cancel existing classes and sessions."
        action={state === 'ready' ? <ActionButton variant="secondary" onClick={() => { setNotice(''); setAssigning(true); }}>{t(current ? 'Change teacher' : 'Assign teacher')}</ActionButton> : undefined}
      >
        {state === 'loading' && <p className="academy-note">{t('Loading…')}</p>}
        {state === 'error' && <p className="dashboard-inline-error" role="alert">{t('Unable to load the teacher assignment.')}</p>}
        {notice && <p className="academy-note" role="status">{t(notice)}</p>}
        {options && (
          <>
            <p>
              {current
                ? <><Link to={`/dashboard/admin/teachers/${current.teacher_id}`}>{current.full_name}</Link>{!current.eligible && <> · {t('Not eligible for a new assignment now, but stays assigned until changed.')}</>}</>
                : t('No teacher assigned.')}
              {' · '}{t('{{count}} other eligible teachers', { count: eligibleCount })}
            </p>
            {options.history.length > 0 && (
              <details className="family-history">
                <summary>{t('Teacher changes ({{count}})', { count: options.history.length })}</summary>
                <ol>
                  {options.history.map((item, index) => (
                    <li key={`${item.at}-${index}`}>
                      <time>{formatDate(item.at, undefined, language)}</time>
                      {' · '}<strong>{item.from_teacher || t('No teacher')} → {item.to_teacher || t('No teacher')}</strong>
                      {' · '}{t(SOURCE_LABEL[item.source] || item.source)}
                      {item.actor && <> · {item.actor}</>}
                      {item.reason && <> · <bdi>{item.reason}</bdi></>}
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </>
        )}
      </SectionCard>
      {assigning && (
        <AssignTeacherDrawer
          studentId={studentId}
          studentName={studentName}
          onClose={() => setAssigning(false)}
          onAssigned={(warnings) => {
            setAssigning(false);
            setNotice(warnings.length ? 'Teacher assigned. Check the warning: the teacher has time off for one of the next classes.' : 'Teacher assigned.');
            load();
            onChanged?.();
          }}
        />
      )}
    </section>
  );
}
