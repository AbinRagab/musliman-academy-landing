import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import ActionButton from '../components/ActionButton';
import DashboardModal from '../components/DashboardModal';
import DashboardPageHeader from '../components/DashboardPageHeader';
import EmptyState from '../components/EmptyState';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import Toast, { type ToastMessage } from '../components/Toast';
import RescheduleSessionModal from '../components/academy/RescheduleSessionModal';
import BookingWizard from '../components/scheduling/BookingWizard';
import SessionOutcomeModal from '../components/academy/SessionOutcomeModal';
import ManualDeliveryControl from '../components/academy/ManualDeliveryControl';
import SessionTimeText from '../components/academy/SessionTimeText';
import TrialDecisionModal from '../components/academy/TrialDecisionModal';
import {
  cancelSession,
  getSessionDetail,
  getSessionGuestLink,
  listTrialTeacherOptions,
  queueSessionInvitation,
  reassignSessionTeacher,
  retryAcademyNotification,
  setSessionMeetingLink,
  toAcademyError,
  type SessionDetail,
  type TrialTeacherOption,
} from '../services/academyOpsService';
import { formatMoney, guestJoinUrl } from '../services/sessionTime';
import TeacherSetupStatus from '../components/scheduling/TeacherSetupStatus';
import SelectedValueHint from '../components/SelectedValueHint';
import { getClassTeachingLanguage } from '../services/timetableService';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../i18n/catalogLabels';
import { formatDateTime } from '../i18n/format';

type Panel = 'reschedule' | 'cancel' | 'reassign' | 'link' | 'outcome' | 'decision' | null;

const eventLabels: Record<string, string> = {
  'academy.trial_invitation': 'Trial invitation',
  'academy.session_reminder': 'Reminder',
  'academy.session_rescheduled': 'Change notice',
};

/** Session history event codes (academy_log_class_event) shown as plain labels. */
const historyLabels: Record<string, string> = {
  booked: 'Session booked',
  cancelled: 'Session cancelled',
  rescheduled: 'Session moved',
  outcome_recorded: 'Outcome recorded',
  teacher_reassigned: 'Teacher changed',
  link_changed: 'Meeting link changed',
  invitation_queued: 'Invitation prepared',
  shared_via_whatsapp: 'Shared through WhatsApp',
  email_retried: 'Email retried',
  email_dismissed: 'Email dismissed',
};

function historyLabel(eventType: string) {
  return historyLabels[eventType] || eventType.replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase());
}

function Fact({ label, value, tone }: { label: string; value: string; tone?: 'success' | 'warning' | 'danger' | 'info' | 'neutral' }) {
  const { t } = useDashboardLanguage();
  return (
    <div className="academy-fact">
      <span>{t(label)}</span>
      <StatusBadge label={value} tone={tone} />
    </div>
  );
}

export default function SessionDetailPage() {
  const { classId = '' } = useParams();
  const { programLabel } = useCatalogLabels();
  const { t } = useDashboardLanguage();
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [error, setError] = useState('');
  const [panel, setPanel] = useState<Panel>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [teachers, setTeachers] = useState<TrialTeacherOption[]>([]);
  const [form, setForm] = useState({ kind: 'academy', reason: '', teacherId: '', link: '' });
  const [saving, setSaving] = useState(false);
  // A teacher change is checked against the session's own teaching language.
  const [sessionLanguage, setSessionLanguage] = useState<string | null | undefined>(undefined);
  const [teacherBlocked, setTeacherBlocked] = useState(false);
  const teacherSelect = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (panel !== 'reassign' || !classId) return;
    getClassTeachingLanguage(classId).then(setSessionLanguage).catch(() => setSessionLanguage(null));
  }, [panel, classId]);

  const load = useCallback(() => {
    getSessionDetail(classId)
      .then((data) => {
        setDetail(data);
        setError('');
      })
      .catch((loadError) => setError(toAcademyError(loadError).message));
  }, [classId]);

  useEffect(load, [load]);

  function notify(message: string, type: ToastMessage['type'] = 'info') {
    setToast({ type, message });
  }

  async function run(action: () => Promise<unknown>, success: string) {
    setSaving(true);
    try {
      await action();
      notify(t(success), 'success');
      setPanel(null);
      load();
    } catch (actionError) {
      notify(toAcademyError(actionError).message, 'error');
    } finally {
      setSaving(false);
    }
  }

  if (error) return <EmptyState title="Session unavailable" description={error} />;
  if (!detail) return <div className="dashboard-loading" role="status">{t('Loading session')}</div>;

  const s = detail.session;
  const isTrial = s.session_type === 'trial';
  const upcoming = ['scheduled', 'rescheduled', 'live'].includes(s.status);
  const learnerJoins = detail.joins.filter((join) => join.role === 'learner');
  const teacherJoins = detail.joins.filter((join) => join.role === 'teacher');
  const title = `${s.program ? programLabel(s.program_id, s.program) : t('Session')} · ${s.learner_name || ''}`;

  function openPanel(next: Panel) {
    setForm({ kind: 'academy', reason: '', teacherId: s.teacher_id || '', link: s.meeting_link || '' });
    if (next === 'reassign' && !teachers.length) listTrialTeacherOptions().then(setTeachers).catch(() => setTeachers([]));
    setPanel(next);
  }

  async function copyGuestLink() {
    try {
      await navigator.clipboard.writeText(guestJoinUrl(await getSessionGuestLink(s.id)));
      notify(t('Guest invitation link copied. It opens a page with a Join button for this session only.'), 'success');
    } catch (copyError) {
      notify(toAcademyError(copyError).message, 'error');
    }
  }

  function submitPanel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (panel === 'cancel') run(() => cancelSession(s.id, form.kind, form.reason), 'Session cancelled. Pending reminders were stopped.');
    if (panel === 'reassign') run(() => reassignSessionTeacher(s.id, form.teacherId, form.reason), 'Teacher reassigned.');
    if (panel === 'link') run(() => setSessionMeetingLink(s.id, form.link), 'Meeting link saved.');
  }

  return (
    <div className="dashboard-page academy-page">
      <DashboardPageHeader
        eyebrow={isTrial ? 'TRIAL SESSION' : 'CLASS SESSION'}
        title={title}
        subtitle={t('Session {{id}} · version {{version}}', { id: s.id.slice(0, 8), version: s.version })}
        action={(
          <div className="academy-inline-actions">
            {s.lead_id && <Link className="dashboard-action dashboard-action--secondary" to={`/dashboard/admin/leads?lead=${s.lead_id}`}>{t('Open Lead')}</Link>}
            {s.student_id && <Link className="dashboard-action dashboard-action--secondary" to={`/dashboard/admin/students/${s.student_id}`}>{t('Open Student Record')}</Link>}
          </div>
        )}
      />

      {s.legacy && <p className="academy-warning">{t('This session is before the operations cut-over. Its attendance, package use and pay are not calculated automatically.')}</p>}

      <div className="dashboard-grid dashboard-grid-2">
        <SectionCard title="When and who">
          <div className="academy-detail-grid">
            <span>{t('Session time')}</span><SessionTimeText startsAt={s.starts_at} timezone={s.timezone} />
            {s.teacher_timezone && s.teacher_timezone !== s.timezone && (
              <><span>{t('Teacher time')}</span><SessionTimeText startsAt={s.starts_at} timezone={s.teacher_timezone} viewerTimezone={s.teacher_timezone} /></>
            )}
            <span>{t('Duration')}</span><strong>{t('{{count}} minutes', { count: s.duration_minutes })}</strong>
            <span>{t('Teacher')}</span><strong>{s.teacher_name || t('Not assigned')}</strong>
            <span>{t('Learner')}</span><strong>{s.learner_name || '-'}{!s.learner_email_on_file && <small className="academy-warning-inline"> · {t('no email on file')}</small>}</strong>
            <span>{t('Status')}</span><StatusBadge label={s.status} />
            <span>{t('Meeting link')}</span>
            <strong>
              {s.link_status === 'ready' && s.meeting_link ? <a href={s.meeting_link} target="_blank" rel="noreferrer noopener">{t('Open meeting (staff)')}</a> : null}
              {s.link_status !== 'ready' && <StatusBadge label={s.link_status === 'missing' ? 'link missing' : 'link needs review'} tone="danger" />}
            </strong>
            {s.reschedule_reason && <><span>{t('Last reschedule reason')}</span><strong>{s.reschedule_reason}</strong></>}
            {s.cancellation_reason && <><span>{t('Cancellation')}</span><strong>{t(s.cancellation_kind ? s.cancellation_kind.replace(/_/g, ' ') : 'cancelled')}: {s.cancellation_reason}</strong></>}
          </div>
          {detail.can.change && upcoming && (
            <div className="academy-inline-actions">
              <ActionButton variant="secondary" onClick={() => openPanel('reschedule')}>{t('Reschedule')}</ActionButton>
              <ActionButton variant="secondary" onClick={() => openPanel('reassign')}>{t('Reassign Teacher')}</ActionButton>
              <ActionButton variant="secondary" onClick={() => openPanel('link')}>{t(s.link_status === 'ready' ? 'Change Link' : 'Add Link')}</ActionButton>
              <ActionButton variant="ghost" onClick={copyGuestLink}>{t('Copy Guest Link')}</ActionButton>
              <ActionButton variant="danger" onClick={() => openPanel('cancel')}>{t('Cancel Session')}</ActionButton>
            </div>
          )}
        </SectionCard>

        <SectionCard title="What happened" subtitle="Each fact is recorded separately. A Join click is not attendance.">
          <div className="academy-facts">
            {isTrial && <Fact label="Email invitation" value={(detail.invitation_status || 'not queued').replace(/_/g, ' ')} tone={detail.invitation_status === 'sent' ? 'success' : detail.invitation_status === 'failed' || detail.invitation_status === 'no_email' ? 'danger' : 'warning'} />}
            <Fact label="Learner pressed Join" value={learnerJoins.length ? 'yes' : 'no'} tone={learnerJoins.length ? 'info' : 'neutral'} />
            <Fact label="Teacher pressed Join" value={teacherJoins.length ? 'yes' : 'no'} tone={teacherJoins.length ? 'info' : 'neutral'} />
            <Fact label="Attendance" value={detail.attendance[0]?.status || (isTrial ? (s.status === 'student_absent' ? 'no show' : s.status === 'completed' ? 'present' : 'not recorded') : 'not recorded')} />
            <Fact label="Session completed" value={s.status === 'completed' ? 'completed' : s.outcome_recorded_at ? s.status : 'not yet'} />
            <Fact label="Minutes taught" value={s.completed_minutes ? String(s.completed_minutes) : '-'} tone="neutral" />
            {detail.earning && <Fact label="Payable minutes" value={detail.earning.payable_minutes === null ? 'policy needed' : String(detail.earning.payable_minutes)} tone={detail.earning.flag ? 'danger' : 'success'} />}
            {!isTrial && <Fact label="Package" value={(s.package_status || 'pending').replace(/_/g, ' ')} tone={s.package_status === 'deducted' ? 'success' : s.package_status === 'no_package' || s.package_status === 'blocked' || s.package_status === 'review_required' ? 'danger' : 'neutral'} />}
            {!isTrial && <Fact label="Report" value={s.report_submitted_at ? 'submitted' : 'pending'} />}
          </div>
          {detail.can.correct_outcome && !s.legacy && new Date(s.starts_at) <= new Date() && (
            <div className="academy-inline-actions">
              <ActionButton variant="copper" onClick={() => openPanel('outcome')}>{t(s.outcome_recorded_at ? 'Correct Outcome' : 'Record Outcome')}</ActionButton>
              {isTrial && detail.trial && detail.trial.status !== 'converted' && !upcoming && <ActionButton variant="secondary" onClick={() => setPanel('decision')}>{t('Record Decision')}</ActionButton>}
            </div>
          )}
        </SectionCard>
      </div>

      {isTrial && detail.trial && (
        <SectionCard title="Trial report and decision">
          <div className="convert-readonly-grid">
            <span>{t('Preparation notes')} <strong>{detail.trial.preparation_notes || '-'}</strong></span>
            <span>{t('Reading / recitation level')} <strong>{detail.trial.recitation_level || '-'}</strong></span>
            <span>{t('Tajweed level')} <strong>{detail.trial.tajweed_level || '-'}</strong></span>
            <span>{t('Arabic level')} <strong>{detail.trial.arabic_level || '-'}</strong></span>
            <span>{t('Engagement')} <strong>{detail.trial.engagement || '-'}</strong></span>
            <span>{t('Recommended level')} <strong>{detail.trial.recommended_level || '-'}{detail.trial.recommended_program ? ` · ${detail.trial.recommended_program}` : ''}</strong></span>
            <span>{t('Teacher recommendation')} <strong>{t(detail.trial.recommendation ? detail.trial.recommendation.replace(/_/g, ' ') : 'Not submitted yet')}</strong></span>
            <span>{t('Session notes')} <strong>{detail.trial.session_notes || '-'}</strong></span>
            <span>{t('Family decision')} <strong>{t(detail.trial.family_decision ? detail.trial.family_decision.replace(/_/g, ' ') : 'Not recorded')}{detail.trial.decline_reason ? ` (${t(detail.trial.decline_reason.replace(/_/g, ' '))})` : ''}</strong></span>
            {detail.trial.decision_note && <span>{t('Decision note')} <strong>{detail.trial.decision_note}</strong></span>}
            {detail.trial.follow_up_at && <span>{t('Follow up')} <strong>{formatDateTime(detail.trial.follow_up_at)} · {detail.trial.follow_up_owner || '-'}</strong></span>}
          </div>
        </SectionCard>
      )}

      {!isTrial && (s.lesson_covered || s.student_summary || s.internal_note) && (
        <SectionCard title="Class report">
          <div className="convert-readonly-grid">
            <span>{t('Lesson covered')} <strong>{s.lesson_covered || '-'}</strong></span>
            <span>{t('Progress')} <strong>{s.progress_note || '-'}</strong></span>
            <span>{t('Homework')} <strong>{s.homework || '-'}</strong></span>
            <span>{t('Next session notes')} <strong>{s.next_lesson_plan || '-'}</strong></span>
            <span>{t('Summary for the student/family')} <strong>{s.student_summary || '-'}</strong></span>
            {s.internal_note && <span>{t('Internal note')} <strong>{s.internal_note}</strong></span>}
          </div>
        </SectionCard>
      )}

      <SectionCard title="Emails" subtitle="Invitations, reminders and change notices for this session. A reschedule stops reminders for the old time.">
        {detail.notifications.length === 0 ? <p className="academy-note">{t(isTrial && !s.learner_email_on_file ? 'No email on file: copy the guest link and send it manually.' : 'No emails queued.')}</p> : (
          <div className="academy-table-wrap">
            <table className="academy-table">
              <thead><tr><th>{t('Email')}</th><th>{t('To')}</th><th>{t('Status')}</th><th>{t('Scheduled')}</th><th>{t('Details')}</th><th /></tr></thead>
              <tbody>
                {detail.notifications.map((item) => (
                  <tr key={item.id}>
                    <td>{t(eventLabels[item.event_type] || item.event_type)}{item.offset_minutes ? ` (${t('{{count}} min before', { count: item.offset_minutes })})` : ''}</td>
                    <td>{t(item.recipient)}</td>
                    <td><StatusBadge label={item.status} tone={item.status === 'sent' ? 'success' : item.status === 'failed' ? 'danger' : item.status === 'cancelled' ? 'neutral' : 'warning'} /></td>
                    <td>{item.scheduled_for ? formatDateTime(item.scheduled_for) : '-'}</td>
                    <td className="academy-muted">{item.last_error || item.cancel_reason || (item.sent_at ? t('Sent {{time}}', { time: formatDateTime(item.sent_at) }) : t('Attempts {{count}}/{{max}}', { count: item.attempt_count, max: item.max_attempts }))}</td>
                    <td>{item.status === 'failed' && detail.can.change && <ActionButton variant="secondary" onClick={() => run(() => retryAcademyNotification(item.id), 'Email queued again.')}>{t('Retry')}</ActionButton>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {isTrial && upcoming && detail.can.change && detail.invitation_status === 'not_queued' && (
          <ActionButton variant="secondary" onClick={() => run(() => queueSessionInvitation(s.id), 'Invitation queued.')}>{t('Send Invitation')}</ActionButton>
        )}
      </SectionCard>

      <div className="dashboard-grid dashboard-grid-2">
        <SectionCard title="WhatsApp delivery" subtitle="Recorded by staff after sending the guest link themselves. Separate from email.">
          <ManualDeliveryControl
            classId={s.id}
            status={detail.manual_status}
            lastShared={detail.manual_deliveries.length ? detail.manual_deliveries[detail.manual_deliveries.length - 1] : null}
            upcoming={upcoming}
            canRecord={detail.can.change}
            onRecorded={load}
            notify={notify}
          />
          {detail.manual_deliveries.length > 0 && (
            <ul className="academy-history">
              {detail.manual_deliveries.map((item) => (
                <li key={item.id}>{t('Version {{version}}', { version: item.class_version })} · <SessionTimeText startsAt={item.shared_starts_at} timezone={item.shared_timezone} compact /> · {item.recorded_by || t('staff')} · {formatDateTime(item.recorded_at)}{item.note ? ` · ${item.note}` : ''}</li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard title="Join clicks" subtitle="Evidence that someone pressed Join in time. Not proof of attendance.">
          {detail.joins.length === 0 ? <p className="academy-note">{t('No Join clicks yet.')}</p> : (
            <ul className="academy-list">
              {detail.joins.map((join, index) => <li key={index}>{t(join.role)} · {t(join.via === 'guest_link' ? 'guest link' : 'dashboard')} · {formatDateTime(join.clicked_at)}</li>)}
            </ul>
          )}
          {detail.teacher_checkin && <p className="academy-note">{t('Teacher check-in')}: {detail.teacher_checkin.status}{detail.teacher_checkin.late_minutes ? ` · ${t('{{count}} min late', { count: detail.teacher_checkin.late_minutes })}` : ''}</p>}
        </SectionCard>

        {(detail.package_usage || detail.earning) && (
          <SectionCard title="Package and pay">
            {detail.package_usage && (detail.package_usage.length === 0 ? <p className="academy-note">{t('No package session used.')}</p> : (
              <ul className="academy-list">
                {detail.package_usage.map((usage, index) => (
                  <li key={index}>{t(usage.reversed_at ? 'Reversed' : 'Deducted')} · {usage.reason} · {formatDateTime(usage.reversed_at || usage.created_at)}{usage.reversal_reason ? ` · ${usage.reversal_reason}` : ''} · {t('{{count}} left', { count: usage.sessions_remaining ?? 0 })}</li>
                ))}
              </ul>
            ))}
            {detail.earning && (
              <p className="academy-note">
                {t('Teacher earning')}: {detail.earning.payable_minutes ?? '-'} {t('min')} × {formatMoney(detail.earning.hourly_rate, detail.earning.currency)}/{t('h')} = <strong>{formatMoney(detail.earning.amount, detail.earning.currency)}</strong>
                {detail.earning.flag && <> · <StatusBadge label={detail.earning.flag.replace(/_/g, ' ')} tone="danger" /></>}
                {detail.earning.approved_statement_id && <> · {t('approved amount')} {formatMoney(detail.earning.approved_amount, detail.earning.currency)}</>}
              </p>
            )}
          </SectionCard>
        )}
      </div>

      <SectionCard title="History" subtitle="Every change with who made it, when and why.">
        <ul className="academy-history">
          {detail.history.map((item, index) => (
            <li key={index}>
              <strong>{t(historyLabel(item.event_type))}</strong> · {formatDateTime(item.created_at)} · {item.actor || t('System')}
              {item.event_type === 'rescheduled' && item.old?.starts_at ? <div className="academy-muted">{t('From {{from}} to {{to}}', { from: `${formatDateTime(String(item.old.starts_at))} (${String(item.old.timezone || '')})`, to: `${formatDateTime(String(item.new?.starts_at))} (${String(item.new?.timezone || '')})` })}</div> : null}
              {item.reason && <div className="academy-muted">{t('Reason')}: {item.reason}</div>}
            </li>
          ))}
        </ul>
      </SectionCard>

      {panel === 'reschedule' && s.teacher_id && (
        <BookingWizard
          mode="reschedule"
          session={{
            id: s.id, version: s.version, starts_at: s.starts_at, timezone: s.timezone, duration_minutes: s.duration_minutes, session_type: s.session_type,
            teacher_id: s.teacher_id, teacher_name: s.teacher_name, teacher_timezone: s.teacher_timezone, program_id: s.program_id, program: s.program,
            student_id: s.student_id, lead_id: s.lead_id, learner_name: s.learner_name,
          }}
          onClose={() => { setPanel(null); load(); }}
          onDone={() => {
            setPanel(null);
            notify(t('Session rescheduled. Old reminders were stopped and new ones queued.'), 'success');
            load();
          }}
        />
      )}
      {/* Sessions without a teacher keep the plain form (no teacher hours to search). */}
      {panel === 'reschedule' && !s.teacher_id && (
        <RescheduleSessionModal
          session={{ id: s.id, starts_at: s.starts_at, timezone: s.timezone, duration_minutes: s.duration_minutes, version: s.version, title, teacherTimezone: s.teacher_timezone }}
          onClose={() => setPanel(null)}
          onSaved={() => {
            setPanel(null);
            notify(t('Session rescheduled. Old reminders were stopped and new ones queued.'), 'success');
            load();
          }}
        />
      )}
      {panel === 'outcome' && (
        <SessionOutcomeModal
          classId={s.id}
          title={title}
          sessionType={s.session_type}
          durationMinutes={s.duration_minutes}
          currentStatus={s.status}
          currentMinutes={s.completed_minutes}
          mode="admin"
          onClose={() => setPanel(null)}
          onSaved={() => {
            setPanel(null);
            notify(t('Outcome saved. Package use and teacher pay were updated once.'), 'success');
            load();
          }}
        />
      )}
      {panel === 'decision' && detail.trial && (
        <TrialDecisionModal trialId={detail.trial.id} learnerName={s.learner_name || ''} recommendation={detail.trial.recommendation}
          onClose={() => setPanel(null)} onSaved={() => { setPanel(null); notify(t('Decision saved.'), 'success'); load(); }} />
      )}
      {(panel === 'cancel' || panel === 'reassign' || panel === 'link') && (
        <DashboardModal title={panel === 'cancel' ? 'Cancel Session' : panel === 'reassign' ? 'Reassign Teacher' : 'Meeting Link'} subtitle={title} onClose={() => setPanel(null)}>
          <form className="dashboard-form" onSubmit={submitPanel}>
            {panel === 'cancel' && (
              <label>
                <span>{t('Who cancelled?')}</span>
                <select value={form.kind} onChange={(event) => setForm((current) => ({ ...current, kind: event.target.value }))}>
                  <option value="academy">{t('The academy')}</option>
                  <option value="teacher">{t('The teacher')}</option>
                  <option value="student_advance">{t('Student, in advance')}</option>
                  <option value="student_late">{t('Student, late cancellation')}</option>
                </select>
              </label>
            )}
            {panel === 'reassign' && (
              <label>
                <span>{t('New teacher')}</span>
                <select ref={teacherSelect} value={form.teacherId} onChange={(event) => setForm((current) => ({ ...current, teacherId: event.target.value }))} required aria-describedby="reassign-selected-teacher">
                  {!teachers.some((teacher) => teacher.id === form.teacherId) && <option value="">{t('Choose a teacher')}</option>}
                  {teachers.map((teacher) => (
                    <option key={teacher.id} value={teacher.id}>
                      {teacher.full_name}{teacher.specialization ? ` - ${teacher.specialization}` : ''}{teacher.id === s.teacher_id ? ` (${t('current teacher')})` : ''}
                    </option>
                  ))}
                </select>
                <SelectedValueHint selectRef={teacherSelect} text={teachers.find((teacher) => teacher.id === form.teacherId)?.full_name || ''} id="reassign-selected-teacher" />
                {form.teacherId === s.teacher_id && <small className="academy-muted">{t('This is the current teacher. Choose a different teacher to reassign the session.')}</small>}
              </label>
            )}
            {panel === 'reassign' && form.teacherId && form.teacherId !== s.teacher_id && sessionLanguage !== undefined && <TeacherSetupStatus teacherId={form.teacherId} programId={s.program_id} language={sessionLanguage} onBlockedChange={setTeacherBlocked} />}
            {panel === 'link' && (
              <label><span>{t('Meeting link')}</span><input type="url" value={form.link} onChange={(event) => setForm((current) => ({ ...current, link: event.target.value }))} placeholder="https://zoom.us/j/..." /></label>
            )}
            {panel !== 'link' && <label><span>{t('Reason')}</span><textarea rows={2} value={form.reason} onChange={(event) => setForm((current) => ({ ...current, reason: event.target.value }))} required /></label>}
            {panel === 'cancel' && form.kind === 'student_late' && <p className="academy-warning">{t('Late cancellations follow the academy policy for packages and teacher pay. If no policy is set, finance reviews it.')}</p>}
            <div className="dashboard-form-actions">
              <ActionButton type="submit" variant={panel === 'cancel' ? 'danger' : 'copper'} disabled={saving || (panel === 'reassign' && (teacherBlocked || !form.teacherId || form.teacherId === s.teacher_id))}>{t(saving ? 'Saving...' : 'Save')}</ActionButton>
              <ActionButton type="button" variant="secondary" onClick={() => setPanel(null)}>{t('Close')}</ActionButton>
            </div>
          </form>
        </DashboardModal>
      )}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}
