import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../../components/ActionButton';
import DashboardDrawer from '../../components/DashboardDrawer';
import StatusBadge from '../../components/StatusBadge';
import { DashboardText, useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { formatDateTime } from '../../i18n/format';
import {
  assignTeacher,
  assignmentErrorMessage,
  getStudentTeacherOptions,
  REASON_LABEL,
  type EligibilityItem,
  type StudentTeacherOptions,
} from '../../services/teacherAssignmentService';

const REASON_MIN = 10;
const UNASSIGN = '__none__';

/**
 * One reason or warning. Blocking reasons and temporary time-off warnings are labelled differently, so a short
 * absence is never mistaken for a clash. Class-time items show the first affected class in the schedule's own time
 * zone and how many of the next two weeks' classes are affected.
 */
export function EligibilityText({ item }: { item: EligibilityItem }) {
  const { t, language } = useDashboardLanguage();
  const temporary = item.severity === 'temporary' || item.code === 'time_off';
  const label = t(REASON_LABEL[item.code] || item.code);
  const when = item.starts_at
    ? formatDateTime(item.starts_at, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: item.timezone || undefined }, language)
    : null;
  return (
    <span className={temporary ? 'eligibility-item eligibility-item--temporary' : 'eligibility-item eligibility-item--blocking'}>
      <strong className="eligibility-item__kind">{t(temporary ? 'Temporary' : 'Blocks assignment')}</strong>{': '}{label}
      {when && <> ({t('first: {{when}}', { when })}{item.timezone ? <>, <bdi dir="ltr">{item.timezone}</bdi></> : null}
        {item.occurrences ? <>; {t('{{count}} of the next two weeks\' classes', { count: item.occurrences })}</> : null})</>}
      {temporary && <> · {t('Not a conflict: the regular hours fit, and this does not block the assignment.')}</>}
    </span>
  );
}

// Phase 5D: assign a teacher from the eligible list; ineligible teachers are listed with the reasons.
// Only the student's assigned teacher changes: existing classes, schedules and sessions are not touched.
export default function AssignTeacherDrawer({ studentId, studentName, onClose, onAssigned }: {
  studentId: string;
  studentName: string;
  onClose: () => void;
  onAssigned: (warnings: EligibilityItem[]) => void;
}) {
  const { t } = useDashboardLanguage();
  const [options, setOptions] = useState<StudentTeacherOptions | null>(null);
  const [loadError, setLoadError] = useState('');
  const [choice, setChoice] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const formId = 'assign-teacher-form';

  useEffect(() => {
    let cancelled = false;
    getStudentTeacherOptions(studentId)
      .then((value) => { if (!cancelled) setOptions(value); })
      .catch((failure) => { if (!cancelled) setLoadError(assignmentErrorMessage(failure)); });
    return () => { cancelled = true; };
  }, [studentId]);

  const eligible = options?.teachers.filter((teacher) => teacher.eligible) ?? [];
  const ineligible = options?.teachers.filter((teacher) => !teacher.eligible) ?? [];
  const current = options?.teachers.find((teacher) => teacher.current) ?? null;
  const contextMissing = Boolean(options?.missing_context.length);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!choice) { setError(t('Choose an eligible teacher.')); return; }
    if (reason.trim().length < REASON_MIN) { setError(t('Give a reason of at least 10 characters.')); return; }
    setSaving(true);
    setError('');
    try {
      const result = await assignTeacher(studentId, choice === UNASSIGN ? null : choice, reason.trim());
      onAssigned(result.warnings ?? []);
    } catch (failure) {
      setError(t(assignmentErrorMessage(failure)));
      setSaving(false);
    }
  }

  return (
    <DashboardDrawer title="Assign teacher" subtitle={studentName} size="md" onClose={onClose} footer={(
      <>
        <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
        <ActionButton type="submit" form={formId} variant="copper" disabled={saving || !options || contextMissing}>{t(saving ? 'Saving...' : 'Save')}</ActionButton>
      </>
    )}>
      {loadError && <p className="dashboard-inline-error" role="alert">{t(loadError)}</p>}
      {!options && !loadError && <p className="academy-note">{t('Loading…')}</p>}
      {options && (
        <form id={formId} className="dashboard-form assign-teacher" onSubmit={submit} noValidate>
          <p className="dashboard-form__hint dashboard-form__wide">
            {t('Only eligible teachers can be newly assigned: active account, set up for this program and teaching language, time zone and weekly availability, and free at this student\'s class times. Existing classes and sessions are not changed.')}
          </p>
          <p className="dashboard-form__hint dashboard-form__wide">
            {t('"Blocks assignment" reasons make a teacher ineligible. "Temporary" notes (time off) are shown for information and never block.')}
          </p>
          {current && (
            <p className="dashboard-form__wide">
              <strong>{t('Current teacher')}</strong>{': '}{current.full_name}
              {!current.eligible && <> · <span className="assign-teacher__note">{t('Not eligible for a new assignment now, but stays assigned until changed.')}</span></>}
            </p>
          )}
          {contextMissing && (
            <p className="academy-warning dashboard-form__wide" role="status">
              {t('Set the student\'s program and teaching language first')}{' '}
              <Link to={`/dashboard/admin/students?open=${studentId}&fix=set_language`}>{t('Open the fix')}</Link>
            </p>
          )}
          {!contextMissing && (
            <fieldset className="assign-teacher__group dashboard-form__wide">
              <legend>{t('Eligible teachers ({{count}})', { count: eligible.length })}</legend>
              {eligible.length === 0 && <p>{t('No teacher is eligible for this student right now. The reasons are listed below.')}</p>}
              <ul className="assign-teacher__list">
                {eligible.map((teacher) => (
                  <li key={teacher.teacher_id}>
                    <label className="assign-teacher__option">
                      <input type="radio" name="teacher" value={teacher.teacher_id} checked={choice === teacher.teacher_id} disabled={teacher.current} onChange={() => setChoice(teacher.teacher_id)} />
                      <span>
                        <strong>{teacher.full_name}</strong>
                        {teacher.current && <> <StatusBadge label="Current teacher" tone="info" /></>}
                        <span className="assign-teacher__meta">{t('{{count}} active students', { count: teacher.active_students })}</span>
                        {teacher.warnings.map((warning, index) => (
                          <span key={index} className="assign-teacher__warning"><EligibilityText item={warning} /></span>
                        ))}
                      </span>
                    </label>
                  </li>
                ))}
                {current && (
                  <li>
                    <label className="assign-teacher__option">
                      <input type="radio" name="teacher" value={UNASSIGN} checked={choice === UNASSIGN} onChange={() => setChoice(UNASSIGN)} />
                      <span><strong>{t('Remove the current teacher')}</strong><span className="assign-teacher__meta">{t('The student will have no assigned teacher. Existing classes keep their teacher.')}</span></span>
                    </label>
                  </li>
                )}
              </ul>
            </fieldset>
          )}
          {!contextMissing && ineligible.length > 0 && (
            <details className="assign-teacher__ineligible dashboard-form__wide" open={eligible.length === 0}>
              <summary>{t('Not eligible ({{count}})', { count: ineligible.length })}</summary>
              <ul>
                {ineligible.map((teacher) => (
                  <li key={teacher.teacher_id}>
                    <Link to={`/dashboard/admin/teachers/${teacher.teacher_id}`}>{teacher.full_name}</Link>
                    {teacher.current && <> <StatusBadge label="Current teacher" tone="info" /></>}
                    <ul className="assign-teacher__reasons">
                      {teacher.reasons.map((item, index) => <li key={index}><EligibilityText item={item} /></li>)}
                    </ul>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <label className="dashboard-form__wide">
            <span>{t('Reason (at least 10 characters)')}</span>
            <textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} required aria-invalid={Boolean(error)} />
          </label>
          {error && <p className="dashboard-form__error dashboard-form__wide" role="alert">{error}</p>}
        </form>
      )}
    </DashboardDrawer>
  );
}
