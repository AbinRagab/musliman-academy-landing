import { FormEvent, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../ActionButton';
import DashboardModal from '../DashboardModal';
import ProgramSelect from '../ProgramSelect';
import SectionCard from '../SectionCard';
import {
  enrollLearner,
  getLeadOperations,
  listTrialTeacherOptions,
  toAcademyError,
  type EnrollmentPayload,
  type LeadTrial,
  type TrialTeacherOption,
} from '../../services/academyOpsService';
import { timezoneOptions } from '../../services/sessionTime';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import TeacherSetupStatus from '../scheduling/TeacherSetupStatus';
import { ineligibleMessage } from '../../services/teacherAssignmentService';

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type ScheduleRow = { dayOfWeek: string; startTime: string; durationMinutes: number };

export type EnrollLead = {
  id: string;
  full_name: string;
  whatsapp: string | null;
  country: string | null;
  student_age: string | null;
  program_id: string | null;
  programName?: string;
  email?: string | null;
};

// One enrollment form for the CRM and the Free Trials page. The database
// operation is the same for both and returns the existing student on a retry.
export default function EnrollLearnerModal({ lead, trialId, onClose, onEnrolled }: {
  lead: EnrollLead;
  trialId?: string | null;
  onClose: () => void;
  onEnrolled: (result: { studentId: string; created: boolean }) => void;
}) {
  const { t } = useDashboardLanguage();
  const [teachers, setTeachers] = useState<TrialTeacherOption[]>([]);
  const [trial, setTrial] = useState<LeadTrial | null>(null);
  const [learnerType, setLearnerType] = useState<'adult' | 'child'>(Number(lead.student_age) >= 18 ? 'adult' : 'child');
  const [form, setForm] = useState({
    student_name: lead.full_name,
    student_email: lead.email || '',
    student_phone: lead.whatsapp || '',
    whatsapp: lead.whatsapp || '',
    country: lead.country || '',
    age: lead.student_age || '',
    timezone: timezoneOptions()[0],
    guardian_name: '',
    guardian_email: lead.email || '',
    guardian_phone: lead.whatsapp || '',
    guardian_relationship: '',
    program_id: lead.program_id || '',
    level: '',
    start_date: '',
    status: 'active' as 'active' | 'pending_start',
    teacher_id: '',
    meeting_link: '',
    notes: '',
    package_name: '',
    package_sessions: '8',
    package_amount: '',
    package_currency: 'USD',
    payment_status: 'pending' as 'pending' | 'paid' | 'overdue',
    payment_date: '',
    next_due_date: '',
  });
  const [schedule, setSchedule] = useState<ScheduleRow[]>([{ dayOfWeek: 'Monday', startTime: '', durationMinutes: 30 }]);
  const [saving, setSaving] = useState(false);
  const [teacherBlocked, setTeacherBlocked] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ studentId: string; created: boolean } | null>(null);
  const set = (key: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));

  useEffect(() => {
    listTrialTeacherOptions().then(setTeachers).catch(() => setTeachers([]));
    getLeadOperations(lead.id)
      .then((operations) => {
        const chosen = operations.trials.find((row) => row.trial_id === trialId)
          || operations.trials.find((row) => ['awaiting_decision', 'follow_up', 'feedback_due'].includes(row.stage))
          || operations.trials[0] || null;
        setTrial(chosen);
        if (chosen?.teacher_id) setForm((current) => ({ ...current, teacher_id: current.teacher_id || chosen.teacher_id || '' }));
        if (chosen?.recommended_level) setForm((current) => ({ ...current, level: current.level || chosen.recommended_level || '' }));
        if (operations.email) setForm((current) => ({ ...current, student_email: current.student_email || operations.email || '', guardian_email: current.guardian_email || operations.email || '' }));
        if (operations.converted_student_id) setResult({ studentId: operations.converted_student_id, created: false });
      })
      .catch(() => setTrial(null));
  }, [lead.id, trialId]);

  // The trial teacher is offered as its own explicit choice (never applied silently).
  const trialTeacher = trial?.teacher_id
    ? teachers.find((teacher) => teacher.id === trial.teacher_id) || { id: trial.teacher_id, full_name: trial.teacher_name || t('Trial teacher') }
    : null;

  const missing = useMemo(() => {
    const list: string[] = [];
    if (!form.student_name.trim()) list.push('Student name');
    if (!form.program_id) list.push('Program');
    if (!form.level.trim()) list.push('Approved level');
    if (!form.start_date) list.push('Start date');
    if (learnerType === 'child' && !form.guardian_name.trim()) list.push('Guardian name');
    if (learnerType === 'child' && !form.guardian_email.trim() && !form.guardian_phone.trim()) list.push('Guardian email or phone');
    if (learnerType === 'adult' && !form.student_email.trim() && !form.student_phone.trim()) list.push('Student email or phone');
    // "Assign later" never falls back to the trial teacher, so weekly classes need a teacher chosen here.
    if (!form.teacher_id && schedule.some((row) => row.startTime)) list.push('Permanent teacher (needed for weekly classes)');
    return list;
  }, [form, learnerType, schedule]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || missing.length) return;
    setSaving(true);
    setError('');
    const rows = schedule.filter((row) => row.startTime);
    const payload: EnrollmentPayload = {
      student_name: form.student_name.trim(),
      learner_type: learnerType,
      student_email: learnerType === 'adult' ? form.student_email.trim() : undefined,
      student_phone: form.student_phone.trim() || undefined,
      whatsapp: form.whatsapp.trim() || undefined,
      country: form.country.trim() || undefined,
      age: form.age.trim() || undefined,
      timezone: form.timezone,
      guardian: learnerType === 'child'
        ? { full_name: form.guardian_name.trim(), email: form.guardian_email.trim() || undefined, phone: form.guardian_phone.trim() || undefined, relationship: form.guardian_relationship.trim() || undefined }
        : undefined,
      program_id: form.program_id,
      level: form.level.trim(),
      start_date: form.start_date,
      status: form.status,
      teacher_id: form.teacher_id || null,
      schedule: rows,
      meeting_link: form.meeting_link.trim() || undefined,
      notes: form.notes.trim() || undefined,
      package: form.package_amount !== ''
        ? {
          name: form.package_name.trim() || undefined,
          sessions: form.package_sessions ? Number(form.package_sessions) : null,
          amount: Number(form.package_amount),
          currency: form.package_currency.trim().toUpperCase(),
          payment_status: form.payment_status,
          payment_date: form.payment_date || undefined,
          next_due_date: form.next_due_date || undefined,
        }
        : undefined,
    };
    try {
      const response = await enrollLearner(lead.id, trial?.trial_id || trialId || null, payload);
      const next = { studentId: response.student_id, created: response.created };
      setResult(next);
      onEnrolled(next);
    } catch (enrollError) {
      setError(ineligibleMessage(enrollError, t) || toAcademyError(enrollError).message);
    } finally {
      setSaving(false);
    }
  }

  if (result) {
    return (
      <DashboardModal title="Enrollment" subtitle={lead.full_name} onClose={onClose}>
        <p>{t(result.created ? 'The student record was created with its schedule and package.' : 'This lead is already enrolled. No second student record was created.')}</p>
        <div className="dashboard-form-actions">
          <Link className="dashboard-action dashboard-action--copper" to={`/dashboard/admin/students/${result.studentId}`}>{t('Open Student Record')}</Link>
          <ActionButton type="button" variant="secondary" onClick={onClose}>{t('Close')}</ActionButton>
        </div>
      </DashboardModal>
    );
  }

  return (
    <DashboardModal title="Enroll Learner" subtitle={lead.full_name} onClose={onClose} wide>
      <form className="dashboard-form convert-student-form" onSubmit={handleSubmit}>
        <SectionCard title="Trial and teacher recommendation">
          {trial ? (
            <div className="convert-readonly-grid">
              <span>{t('Trial teacher')} <strong>{trial.teacher_name || '-'}</strong></span>
              <span>{t('Recommendation')} <strong>{t(trial.recommendation ? trial.recommendation.replace(/_/g, ' ') : 'Not submitted yet')}</strong></span>
              <span>{t('Recommended level')} <strong>{trial.recommended_level || '-'}</strong></span>
            </div>
          ) : <p className="academy-note">{t('No trial on record for this lead.')}</p>}
        </SectionCard>

        <SectionCard title="Learner">
          <div className="convert-form-grid">
            <label>
              <span>{t('Learner type')}</span>
              <select value={learnerType} onChange={(event) => setLearnerType(event.target.value as 'adult' | 'child')}>
                <option value="child">{t('Child (with guardian)')}</option>
                <option value="adult">{t('Adult (own details)')}</option>
              </select>
            </label>
            <label><span>{t('Student name')}</span><input value={form.student_name} onChange={(event) => set('student_name')(event.target.value)} required /></label>
            {learnerType === 'adult' && <label><span>{t('Student email')}</span><input type="email" value={form.student_email} onChange={(event) => set('student_email')(event.target.value)} /></label>}
            <label><span>{t('Student phone')}</span><input value={form.student_phone} onChange={(event) => set('student_phone')(event.target.value)} /></label>
            <label><span>{t('Country')}</span><input value={form.country} onChange={(event) => set('country')(event.target.value)} /></label>
            <label><span>{t('Age')}</span><input value={form.age} onChange={(event) => set('age')(event.target.value)} /></label>
            <label>
              <span>{t('Learner time zone')}</span>
              <select value={form.timezone} onChange={(event) => set('timezone')(event.target.value)}>
                {timezoneOptions().map((zone) => <option key={zone} value={zone}>{zone}</option>)}
              </select>
            </label>
          </div>
        </SectionCard>

        {learnerType === 'child' && (
          <SectionCard title="Guardian" subtitle="Siblings with the same guardian email share one guardian and one dashboard account.">
            <div className="convert-form-grid">
              <label><span>{t('Guardian name')}</span><input value={form.guardian_name} onChange={(event) => set('guardian_name')(event.target.value)} required /></label>
              <label><span>{t('Guardian email')}</span><input type="email" value={form.guardian_email} onChange={(event) => set('guardian_email')(event.target.value)} /></label>
              <label><span>{t('Guardian phone')}</span><input value={form.guardian_phone} onChange={(event) => set('guardian_phone')(event.target.value)} /></label>
              <label><span>{t('Relationship')}</span><input value={form.guardian_relationship} onChange={(event) => set('guardian_relationship')(event.target.value)} /></label>
            </div>
          </SectionCard>
        )}

        <SectionCard title="Program and schedule">
          <div className="convert-form-grid">
            <ProgramSelect label={t('Program')} value={form.program_id} onChange={set('program_id')} required />
            <label><span>{t('Approved level')}</span><input value={form.level} onChange={(event) => set('level')(event.target.value)} required /></label>
            <label><span>{t('Start date')}</span><input type="date" value={form.start_date} onChange={(event) => set('start_date')(event.target.value)} required /></label>
            <label>
              <span>{t('Enrollment status')}</span>
              <select value={form.status} onChange={(event) => set('status')(event.target.value)}>
                <option value="active">{t('Active')}</option>
                <option value="pending_start">{t('Pending start')}</option>
              </select>
            </label>
            <label>
              <span>{t('Permanent teacher')}</span>
              <select value={form.teacher_id} onChange={(event) => set('teacher_id')(event.target.value)}>
                <option value="">{t('Assign later (no teacher yet)')}</option>
                {trialTeacher && <option value={trialTeacher.id}>{t('Trial teacher')}: {trialTeacher.full_name}</option>}
                {teachers.filter((teacher) => teacher.id !== trialTeacher?.id).map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.full_name}</option>)}
              </select>
            </label>
            {!form.teacher_id && <p className="dashboard-form__hint convert-form-grid__wide" role="note">{t(trialTeacher ? 'No permanent teacher will be assigned now. The trial teacher is used only if you select them.' : 'No permanent teacher will be assigned now.')}</p>}
            {form.teacher_id && <div className="convert-form-grid__wide"><TeacherSetupStatus teacherId={form.teacher_id} programId={form.program_id || null} learner={{ leadId: lead.id }} onBlockedChange={setTeacherBlocked} newAssignment /></div>}
            <label><span>{t('Meeting link')}</span><input type="url" value={form.meeting_link} onChange={(event) => set('meeting_link')(event.target.value)} placeholder="https://zoom.us/j/..." /></label>
          </div>
          <div className="academy-schedule-rows">
            {schedule.map((row, index) => (
              <div className="academy-schedule-row" key={index}>
                <select aria-label={t('Day')} value={row.dayOfWeek} onChange={(event) => setSchedule((rows) => rows.map((item, i) => i === index ? { ...item, dayOfWeek: event.target.value } : item))}>
                  {weekdays.map((day) => <option key={day} value={day}>{t(day)}</option>)}
                </select>
                <input aria-label={t('Local start time')} type="time" value={row.startTime} onChange={(event) => setSchedule((rows) => rows.map((item, i) => i === index ? { ...item, startTime: event.target.value } : item))} />
                <select aria-label={t('Duration')} value={row.durationMinutes} onChange={(event) => setSchedule((rows) => rows.map((item, i) => i === index ? { ...item, durationMinutes: Number(event.target.value) } : item))}>
                  {[20, 30, 45, 60].map((minutes) => <option key={minutes} value={minutes}>{t('{{count}} minutes', { count: minutes })}</option>)}
                </select>
                {schedule.length > 1 && <ActionButton type="button" variant="ghost" onClick={() => setSchedule((rows) => rows.filter((_, i) => i !== index))}>{t('Remove')}</ActionButton>}
              </div>
            ))}
            <ActionButton type="button" variant="secondary" onClick={() => setSchedule((rows) => [...rows, { dayOfWeek: 'Wednesday', startTime: '', durationMinutes: 30 }])}>{t('Add class day')}</ActionButton>
            <p className="academy-note">{t('Times are in the learner time zone above. Classes are created for the next 8 weeks and keep rolling.')}</p>
          </div>
        </SectionCard>

        <SectionCard title="Package and payment" subtitle="Optional now; finance can complete it from Payments.">
          <div className="convert-form-grid">
            <label><span>{t('Package')}</span><input value={form.package_name} onChange={(event) => set('package_name')(event.target.value)} placeholder={t('e.g. 8 sessions / month')} /></label>
            <label><span>{t('Sessions in package')}</span><input type="number" min={1} value={form.package_sessions} onChange={(event) => set('package_sessions')(event.target.value)} /></label>
            <label><span>{t('Agreed amount')}</span><input type="number" min={0} step="0.01" value={form.package_amount} onChange={(event) => set('package_amount')(event.target.value)} /></label>
            <label><span>{t('Currency')}</span><input value={form.package_currency} maxLength={3} onChange={(event) => set('package_currency')(event.target.value.toUpperCase())} /></label>
            <label>
              <span>{t('Payment status')}</span>
              <select value={form.payment_status} onChange={(event) => set('payment_status')(event.target.value)}>
                <option value="pending">{t('Pending')}</option>
                <option value="paid">{t('Paid')}</option>
                <option value="overdue">{t('Overdue')}</option>
              </select>
            </label>
            {form.payment_status === 'paid' && <label><span>{t('Payment date')}</span><input type="date" value={form.payment_date} onChange={(event) => set('payment_date')(event.target.value)} /></label>}
            <label><span>{t('Next due date')}</span><input type="date" value={form.next_due_date} onChange={(event) => set('next_due_date')(event.target.value)} /></label>
          </div>
        </SectionCard>

        {missing.length > 0 && <div className="academy-warning">{t('Still needed')}: {missing.map((item) => t(item)).join(', ')}</div>}
        {error && <div className="dashboard-inline-error" role="alert">{error}</div>}
        <div className="dashboard-form-actions">
          <ActionButton type="submit" variant="copper" disabled={saving || missing.length > 0 || (Boolean(form.teacher_id) && teacherBlocked)}>{t(saving ? 'Enrolling...' : 'Enroll')}</ActionButton>
          <ActionButton type="button" variant="secondary" onClick={onClose}>{t('Cancel')}</ActionButton>
        </div>
      </form>
    </DashboardModal>
  );
}
