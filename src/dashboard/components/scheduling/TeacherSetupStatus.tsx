import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { getLearnerSchedulingProfile, getTeacherSetupStatus, type SchedulingMode, type SetupGap } from '../../services/timetableService';
import { setupGapLabels } from './schedulingLabels';

type Learner = { studentId?: string | null; leadId?: string | null };

// Under a plain teacher list (teacher change, enrollment, assignment): what this
// teacher's records do not confirm, and whether saving is refused. The rule is
// the server's (get_teacher_setup_status): a fully set-up teacher who is not set
// up for this program and teaching language cannot be chosen in either mode;
// an incompletely set-up teacher stays a labelled manual choice in preparation.
// When the caller does not know the learner's program or teaching language,
// pass the learner and they are read from the learner record.
// newAssignment (Phase 5D, enrolment): the choice makes this the student's teacher. With
// scheduling enforced, incomplete onboarding blocks, as the database does; in preparation
// mode the labelled manual choice above stays, exactly as before (safeguard 2).
export default function TeacherSetupStatus({ teacherId, programId, language, learner, onBlockedChange, newAssignment = false }: {
  teacherId: string;
  programId?: string | null;
  language?: string | null;
  learner?: Learner;
  onBlockedChange?: (blocked: boolean) => void;
  newAssignment?: boolean;
}) {
  const { t } = useDashboardLanguage();
  const [status, setStatus] = useState<{ mode: SchedulingMode; missing: SetupGap[]; not_qualified?: boolean } | null>(null);
  const studentId = learner?.studentId || null;
  const leadId = learner?.leadId || null;

  useEffect(() => {
    let cancelled = false;
    setStatus(null);
    onBlockedChange?.(false);
    if (!teacherId) return undefined;
    const context = (studentId || leadId) && (programId === undefined || language === undefined)
      ? getLearnerSchedulingProfile({ studentId, leadId }).then((profile) => ({
        program: programId === undefined ? profile.program_id : programId,
        language: language === undefined ? profile.teaching_language : language,
      })).catch(() => ({ program: programId ?? null, language: language ?? null }))
      : Promise.resolve({ program: programId ?? null, language: language ?? null });
    context
      .then(({ program, language: code }) => getTeacherSetupStatus(teacherId, program, code))
      .then((value) => { if (!cancelled) { setStatus(value); onBlockedChange?.(Boolean(value.not_qualified) || (newAssignment && value.mode !== 'prepare' && value.missing.length > 0)); } })
      .catch(() => { if (!cancelled) setStatus(null); });
    return () => { cancelled = true; };
    // onBlockedChange is a setter from the parent; re-running on its identity is not needed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teacherId, programId, language, studentId, leadId, newAssignment]);

  if (!status) return null;
  if (status.not_qualified) {
    return (
      <div className="dashboard-inline-error" role="alert">
        <strong>{t('Not qualified for this program and teaching language')}</strong>: {t('this teacher\'s records are complete, but they are not set up to teach this program in this language. Choose another teacher, or add the qualification on the teacher profile if it is confirmed.')}
        {' '}<Link to={`/dashboard/admin/teachers/${teacherId}#availability`}>{t('Open teacher profile')}</Link>
      </div>
    );
  }
  if (!status.missing.length) return null;
  const items = status.missing.map((gap) => t(setupGapLabels[gap])).join(' · ');
  if (newAssignment && status.mode !== 'prepare') {
    return (
      <div className="dashboard-inline-error" role="alert">
        <strong>{t('Teacher onboarding incomplete')}</strong>: {items}.
        {' '}{t('New assignments wait until onboarding is complete; this teacher\'s existing students and classes are not affected.')}
        {' '}<Link to={`/dashboard/admin/teachers/${teacherId}#availability`}>{t('Open teacher profile')}</Link>
      </div>
    );
  }
  // Enrolment in preparation mode (owner, 2026-12-25): still allowed, but warned clearly.
  if (newAssignment) {
    return (
      <div className="academy-warning teacher-setup-warning" role="alert">
        <strong>{t('Warning: teacher onboarding incomplete')}</strong>: {items}.
        {' '}{t('Preparation mode allows this enrolment, so this teacher will become the student\'s teacher. Once the scheduling rules are enforced, new assignments to this teacher are refused until onboarding is complete.')}
        {' '}<Link to={`/dashboard/admin/teachers/${teacherId}#availability`}>{t('Open teacher profile')}</Link>
      </div>
    );
  }
  return status.mode === 'prepare' ? (
    <div className="unconfirmed-panel" role="note">
      <strong>{t('Teacher setup incomplete')}</strong>: {t('Unconfirmed')}: {items}.
      {' '}{t('Allowed in preparation mode; double-booking is still refused.')}
    </div>
  ) : (
    <div className="academy-warning" role="status">
      {t('This teacher cannot be booked while the scheduling rules are enforced')}: {items}.
    </div>
  );
}
