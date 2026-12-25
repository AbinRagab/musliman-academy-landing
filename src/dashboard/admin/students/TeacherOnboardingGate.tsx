import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { getStudentTeacherOptions, ONBOARDING_CODES, type EligibilityItem } from '../../services/teacherAssignmentService';
import { EligibilityText } from './AssignTeacherDrawer';

// Phase 5D, clarification 4: when another screen (Complete setup, Set schedule) would newly give a student a
// teacher whose onboarding is incomplete, explain why and block saving. Existing assignments are not affected,
// and booking rules and Preparation Mode stay as they are (this only reads the eligibility).
export default function TeacherOnboardingGate({ studentId, teacherId, onBlockedChange }: {
  studentId: string;
  teacherId: string;
  onBlockedChange: (blocked: boolean) => void;
}) {
  const { t } = useDashboardLanguage();
  const [gaps, setGaps] = useState<EligibilityItem[]>([]);

  useEffect(() => {
    let cancelled = false;
    setGaps([]);
    onBlockedChange(false);
    getStudentTeacherOptions(studentId)
      .then((options) => {
        if (cancelled) return;
        const teacher = options.teachers.find((item) => item.teacher_id === teacherId);
        const found = teacher ? teacher.reasons.filter((item) => ONBOARDING_CODES.includes(item.code)) : [];
        setGaps(found);
        onBlockedChange(found.length > 0);
      })
      .catch(() => { /* Not deployed or not allowed: the existing rules apply unchanged. */ });
    return () => { cancelled = true; };
    // onBlockedChange is a setter from the parent; re-running on its identity is not needed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studentId, teacherId]);

  if (!gaps.length) return null;
  return (
    <div className="dashboard-inline-error dashboard-form__wide" role="alert">
      <strong>{t('Teacher onboarding incomplete')}</strong>
      {': '}{gaps.map((gap, index) => <span key={index}>{index > 0 && ' · '}<EligibilityText item={gap} /></span>)}.
      {' '}{t('New assignments wait until onboarding is complete; this teacher\'s existing students and classes are not affected.')}
      {' '}<Link to={`/dashboard/admin/teachers/${teacherId}`}>{t('Open teacher profile')}</Link>
    </div>
  );
}
