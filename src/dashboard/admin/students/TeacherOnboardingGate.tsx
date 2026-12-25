import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { getStudentTeacherOptions, ONBOARDING_CODES, type EligibilityItem } from '../../services/teacherAssignmentService';
import { EligibilityText } from './AssignTeacherDrawer';

// Phase 5D, safeguard 1: when Complete Setup would newly give a student a teacher, show the same eligibility reasons
// the database applies on save, and block saving. Existing assignments are not affected; booking rules and Preparation
// Mode stay as they are (this only reads the eligibility). Set Schedule keeps the booking rules (TeacherSetupStatus).
// classTimes=false limits the reasons to the teacher's own setup (for callers whose class times are being replaced).
export default function TeacherOnboardingGate({ studentId, teacherId, classTimes = true, onBlockedChange }: {
  studentId: string;
  teacherId: string;
  classTimes?: boolean;
  onBlockedChange: (blocked: boolean) => void;
}) {
  const { t } = useDashboardLanguage();
  const [reasons, setReasons] = useState<EligibilityItem[]>([]);
  const [warnings, setWarnings] = useState<EligibilityItem[]>([]);

  useEffect(() => {
    let cancelled = false;
    setReasons([]);
    setWarnings([]);
    onBlockedChange(false);
    getStudentTeacherOptions(studentId)
      .then((options) => {
        if (cancelled) return;
        const teacher = options.teachers.find((item) => item.teacher_id === teacherId);
        const found = (teacher?.reasons ?? []).filter((item) => classTimes || ONBOARDING_CODES.includes(item.code) || item.code === 'not_qualified');
        setReasons(found);
        setWarnings(classTimes ? teacher?.warnings ?? [] : []);
        onBlockedChange(found.length > 0);
      })
      .catch(() => { /* Not deployed or not allowed: the database still applies its rule on save. */ });
    return () => { cancelled = true; };
    // onBlockedChange is a setter from the parent; re-running on its identity is not needed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studentId, teacherId, classTimes]);

  const onboarding = reasons.some((item) => ONBOARDING_CODES.includes(item.code));
  return (
    <>
      {reasons.length > 0 && (
        <div className="dashboard-inline-error dashboard-form__wide" role="alert">
          <strong>{t(onboarding ? 'Teacher onboarding incomplete' : 'This teacher cannot be newly assigned to this student')}</strong>
          <ul className="assign-teacher__reasons">
            {reasons.map((item, index) => <li key={index}><EligibilityText item={item} /></li>)}
          </ul>
          {t('New assignments wait until onboarding is complete; this teacher\'s existing students and classes are not affected.')}
          {' '}<Link to={`/dashboard/admin/teachers/${teacherId}`}>{t('Open teacher profile')}</Link>
        </div>
      )}
      {warnings.length > 0 && (
        <div className="unconfirmed-panel dashboard-form__wide" role="note">
          {warnings.map((item, index) => <p key={index}><EligibilityText item={item} /></p>)}
        </div>
      )}
    </>
  );
}
