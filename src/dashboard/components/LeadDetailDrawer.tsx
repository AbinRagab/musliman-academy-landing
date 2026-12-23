import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Icon from '../../components/Icon';
import ActionButton from './ActionButton';
import LeadStatusBadge from './LeadStatusBadge';
import LeadTypeBadge from './LeadTypeBadge';
import LeadTimeline from './LeadTimeline';
import LeadOperationsPanel from './academy/LeadOperationsPanel';
import NotesBox from './NotesBox';
import ProgramSelect from './ProgramSelect';
import { DismissConfirm } from './DashboardModal';
import { useModalBehaviour } from './useModalBehaviour';
import { Badge, Button } from './ui';
import { DashboardText, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { ProgramName, SourceName } from '../i18n/CatalogText';
import { formatDateTime } from '../i18n/format';
import type { LeadActivity, LeadRecord, LeadStatus, LeadType, TeacherOption, UpdateLeadPayload } from '../services/leadsService';
import { getMarketingAttributionDisplayItems, hasMarketingAttribution } from '../services/leadAttribution';
import { followUpState, fromCairoInput, toCairoInput } from '../admin/admissions/followUp';
import { isOpenStatus, manualStatusChange, QUEUES, queueOfLead, STATUS_LABELS } from '../admin/admissions/queues';
import { timezoneOptions } from '../services/sessionTime';
import { countryLabel } from '../i18n/countries';
import CountrySelect from '../admin/admissions/CountrySelect';
import LtrText from './ui/LtrText';

type ProgramOption = { id: string; name: string };
type OwnerOption = { id: string; full_name: string; role?: string };

const cairo = (value: string | null | undefined) =>
  value ? formatDateTime(value, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Cairo' }) : '-';

function emptyToNull(value: FormDataEntryValue | null) {
  const text = String(value || '').trim();
  return text || null;
}

/** Stage path shown at the top of the details: where the lead is in its queue's workflow. */
const STUDENT_PATH: LeadStatus[] = ['new', 'contacted', 'trial_scheduled', 'trial_completed', 'enrolled'];
const TRAINING_PATH: LeadStatus[] = ['new', 'contacted', 'follow_up_later'];
const STAGE_RANK: Partial<Record<LeadStatus, LeadStatus>> = { no_response: 'contacted', follow_up_later: 'contacted' };

/** The latest next step written when a follow-up was scheduled (activity "follow_up_added"). */
function latestNextStep(activities: LeadActivity[]) {
  const latest = [...activities].filter((activity) => activity.action_type === 'follow_up_added' && activity.description)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  return latest?.description ?? null;
}

export default function LeadDetailDrawer({
  lead,
  activities,
  activitiesError = false,
  mode = 'view',
  owners = [],
  teachers = [],
  saving = false,
  onClose,
  onEdit,
  onSave,
  onAddFollowUp,
  onAssignOwner,
  onAssignTeacher,
  onScheduleTrial,
  onAddNote,
  onMarkLost,
  onConvert,
  onStageChange,
  onRecordContact,
  crmSections,
  opsRefreshKey = 0,
  onNotify,
}: {
  lead: LeadRecord;
  activities: LeadActivity[];
  activitiesError?: boolean;
  mode?: 'view' | 'edit';
  programs?: ProgramOption[];
  owners?: OwnerOption[];
  teachers?: TeacherOption[];
  saving?: boolean;
  onClose: () => void;
  onEdit?: () => void;
  onSave?: (payload: UpdateLeadPayload) => Promise<void> | void;
  onAddFollowUp: () => void;
  onAssignOwner: () => void;
  onAssignTeacher: () => void;
  onScheduleTrial: () => void;
  onAddNote: (note: string) => Promise<void>;
  onMarkLost: () => void;
  onConvert: (trialId?: string | null) => void;
  onStageChange?: (status: LeadStatus) => Promise<void>;
  /** Phase 4B: record a real contact attempt, and the contact history and duplicate sections. */
  onRecordContact?: () => void;
  crmSections?: ReactNode;
  opsRefreshKey?: number;
  onNotify?: (message: string, type?: 'success' | 'error' | 'info') => void;
}) {
  const { language, t } = useDashboardLanguage();
  const panelRef = useRef<HTMLElement>(null);
  const { requestDismiss, confirmingDismiss, keepEditing } = useModalBehaviour(panelRef, onClose);
  const [editLeadType, setEditLeadType] = useState<LeadType>(lead.lead_type || 'student');
  const [stage, setStage] = useState<LeadStatus>(lead.status);
  const [stageError, setStageError] = useState<string | null>(null);
  const [stageSaving, setStageSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const queue = QUEUES[queueOfLead(mode === 'edit' ? { lead_type: editLeadType } : lead)];
  const isTeacherTraining = queue.id === 'training';
  const open = isOpenStatus(lead.status);
  const followUp = followUpState(lead);
  const nextStep = lead.next_action || latestNextStep(activities);
  const marketingAttributionItems = getMarketingAttributionDisplayItems(lead);
  const path = isTeacherTraining ? TRAINING_PATH : STUDENT_PATH;
  const currentStep = path.indexOf(STAGE_RANK[lead.status] ?? lead.status);
  const editStatuses = Array.from(new Set([...queue.statuses, lead.status]));

  useEffect(() => {
    setEditLeadType(lead.lead_type || 'student');
    setStage(lead.status);
    setStageError(null);
  }, [lead.id, lead.lead_type, lead.status]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onSave) return;
    const formData = new FormData(event.currentTarget);
    const status = String(formData.get('status') || lead.status) as LeadStatus;
    if (status !== lead.status) {
      const allowed = manualStatusChange({ ...lead, lead_type: editLeadType }, status);
      if (!allowed.ok) return setEditError(t(allowed.reason));
    }
    const followUpInput = String(formData.get('next_follow_up_at') || '');
    if (followUpInput && !fromCairoInput(followUpInput)) return setEditError(t('Choose the follow-up date and time.'));
    setEditError(null);
    await onSave({
      full_name: String(formData.get('full_name') || '').trim(),
      whatsapp: emptyToNull(formData.get('whatsapp')),
      email: emptyToNull(formData.get('email')),
      country: emptyToNull(formData.get('country')),
      timezone: emptyToNull(formData.get('timezone')),
      student_age: editLeadType === 'teacher_training' ? lead.student_age : emptyToNull(formData.get('student_age')),
      program_id: emptyToNull(formData.get('program_id')),
      program_name: emptyToNull(formData.get('program_name')),
      lead_type: editLeadType,
      source: emptyToNull(formData.get('source')),
      status,
      assigned_to: emptyToNull(formData.get('assigned_to')),
      assigned_teacher_id: editLeadType === 'teacher_training' ? null : emptyToNull(formData.get('assigned_teacher_id')),
      next_follow_up_at: followUpInput ? fromCairoInput(followUpInput) : null,
      notes: emptyToNull(formData.get('notes')),
    });
  }

  async function moveStage() {
    if (!onStageChange || stage === lead.status) return;
    if (stage === 'lost') return onMarkLost();
    const allowed = manualStatusChange(lead, stage);
    if (!allowed.ok) return setStageError(t(allowed.reason));
    setStageSaving(true);
    setStageError(null);
    try {
      await onStageChange(stage);
    } catch {
      setStageError(t('Could not update lead status. Please try again.'));
    } finally {
      setStageSaving(false);
    }
  }


  return (
    <div className="lead-drawer" role="dialog" aria-modal="true" aria-label={`${t(mode === 'edit' ? 'Edit' : 'Lead details for')} ${lead.full_name}`}>
      <button className="lead-drawer__backdrop" type="button" aria-label={t('Close lead details')} onClick={requestDismiss} />
      <aside ref={panelRef} tabIndex={-1} className="lead-drawer__panel">
        {confirmingDismiss && <DismissConfirm onKeep={keepEditing} onDiscard={onClose} />}
        <div className="lead-drawer__header">
          <div>
            <span className="dashboard-eyebrow">{t(isTeacherTraining ? 'Teacher Training Applications' : 'Student Admissions')}</span>
            <h2><bdi>{lead.full_name}</bdi></h2>
            <p><ProgramName id={lead.program_id} name={lead.programName} /> · {lead.country ? countryLabel(lead.country, language) : t('Country not set')}</p>
            <p className="lead-drawer__badges"><LeadTypeBadge type={lead.lead_type} /> <LeadStatusBadge status={lead.status} /></p>
          </div>
          <div className="lead-drawer__header-actions">
            {mode === 'view' && onEdit && <ActionButton variant="secondary" onClick={onEdit}><DashboardText>Edit Lead</DashboardText></ActionButton>}
            <button className="dashboard-icon-button" type="button" aria-label={t('Close lead details')} onClick={onClose}>
              <Icon name="x" />
            </button>
          </div>
        </div>

        {mode === 'edit' ? (
          <form className="dashboard-form lead-edit-form" onSubmit={handleSubmit}>
            <label><span>{t('Full Name')}</span><input name="full_name" defaultValue={lead.full_name} required /></label>
            <label><span><DashboardText>WhatsApp</DashboardText></span><input name="whatsapp" dir="ltr" defaultValue={lead.whatsapp || ''} /></label>
            <label><span>{t('Email')}</span><input name="email" type="email" dir="ltr" defaultValue={lead.email || ''} /></label>
            <CountrySelect defaultValue={lead.country} />
            <label>
              <span>{t('Time zone')}</span>
              <select name="timezone" defaultValue={lead.timezone || ''}>
                <option value="">{t('Not known yet')}</option>
                {timezoneOptions([lead.timezone]).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
              </select>
            </label>
            {!isTeacherTraining && <label><span>{t('Learner age')}</span><input name="student_age" defaultValue={lead.student_age || ''} /></label>}
            <label>
              <span>{t('Program')}</span>
              <ProgramSelect name="program_id" value={lead.program_id || ''} placeholder={t('Select program')} />
            </label>
            <label><span>{t('Program name')}</span><input name="program_name" defaultValue={lead.program_name || lead.programName || ''} /></label>
            <label>
              <span>{t('Lead Type')}</span>
              <select name="lead_type" value={editLeadType} onChange={(event) => setEditLeadType(event.target.value as LeadType)}>
                <option value="student">{t('Student Lead')}</option>
                <option value="teacher_training">{t('Teacher Training')}</option>
              </select>
            </label>
            <label><span>{t('Source')}</span><input name="source" defaultValue={lead.source || 'website'} /></label>
            <label>
              <span>{t('Status')}</span>
              <select name="status" defaultValue={lead.status}>
                {editStatuses.map((status) => <option key={status} value={status}>{t(STATUS_LABELS[status])}</option>)}
              </select>
            </label>
            <label>
              <span>{t(queue.ownerLabel)}</span>
              <select name="assigned_to" defaultValue={lead.assigned_to || ''}>
                <option value="">{t('Unassigned')}</option>
                {owners.map((owner) => <option key={owner.id} value={owner.id}>{owner.full_name}</option>)}
              </select>
            </label>
            <label>
              <span>{t('Teacher')}</span>
              <select name="assigned_teacher_id" defaultValue={lead.assigned_teacher_id || ''} disabled={isTeacherTraining}>
                <option value="">{t(isTeacherTraining ? 'Not applicable' : 'Unassigned')}</option>
                {teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.full_name}</option>)}
              </select>
            </label>
            <label><span>{t('Next follow-up (Cairo time)')}</span><input name="next_follow_up_at" type="datetime-local" defaultValue={toCairoInput(lead.next_follow_up_at)} /></label>
            <label className="dashboard-form__wide"><span>{t('Notes')}</span><textarea name="notes" rows={5} defaultValue={lead.notes || ''} /></label>
            {editError && <p className="dashboard-form__error dashboard-form__wide" role="alert">{editError}</p>}
            <div className="lead-drawer__footer lead-drawer__footer--sticky">
              <ActionButton variant="secondary" type="button" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
              <ActionButton variant="copper" type="submit" disabled={saving}>{t(saving ? 'Saving…' : 'Save Changes')}</ActionButton>
            </div>
          </form>
        ) : (
          <>
            <section className="lead-drawer__section lead-next-step" aria-labelledby="lead-next-step-title">
              <div className="lead-next-step__head">
                <h3 id="lead-next-step-title">{t('Next step')}</h3>
                {followUp === 'overdue' && <Badge tone="danger">{t('Follow-up overdue')}</Badge>}
                {followUp === 'today' && <Badge tone="warning">{t('Follow-up due today')}</Badge>}
              </div>
              {open ? (
                <>
                  <p>
                    {lead.next_follow_up_at
                      ? t('Follow up on {{date}} (Cairo time).', { date: cairo(lead.next_follow_up_at) })
                      : t('No follow-up is scheduled for this open lead.')}
                  </p>
                  {nextStep && <p><strong>{t('Next step:')}</strong> {nextStep}</p>}
                  <div className="lead-next-step__actions">
                    {/* Trial booking and enrolment stay in "Trial and Enrollment" below, so each action appears once. */}
                    {onRecordContact && <Button variant="copper" size="sm" onClick={onRecordContact}>{t('Record Contact')}</Button>}
                    <Button variant={isTeacherTraining && !onRecordContact ? 'copper' : 'secondary'} size="sm" onClick={onAddFollowUp}>{t('Schedule Follow-up')}</Button>
                  </div>
                </>
              ) : (
                <p>{lead.status === 'enrolled' ? t('This lead is enrolled. Follow the learner from the student record.') : t('This lead is closed: {{reason}}', { reason: lead.lost_reason || t('no reason recorded') })}</p>
              )}
            </section>

            <section className="lead-drawer__section" aria-labelledby="lead-stage-title">
              <div className="lead-drawer__section-header"><h3 id="lead-stage-title">{t('Stage')}</h3></div>
              <ol className="lead-stage-path" aria-label={t('Stage')}>
                {path.map((step, index) => (
                  <li key={step} className={index < currentStep ? 'is-done' : index === currentStep ? 'is-current' : ''} aria-current={index === currentStep ? 'step' : undefined}>
                    {t(STATUS_LABELS[step])}
                  </li>
                ))}
              </ol>
              {onStageChange && open && (
                <div className="lead-stage-control">
                  <label>
                    <span>{t('Move to stage')}</span>
                    <select value={stage} onChange={(event) => { setStage(event.target.value as LeadStatus); setStageError(null); }}>
                      {Array.from(new Set([lead.status, ...queue.statuses])).map((status) => <option key={status} value={status}>{t(STATUS_LABELS[status])}</option>)}
                    </select>
                  </label>
                  <Button variant="secondary" size="sm" disabled={stage === lead.status} loading={stageSaving} onClick={moveStage}>{t('Move')}</Button>
                </div>
              )}
              {stageError && <p className="dashboard-form__error" role="alert">{stageError}</p>}
            </section>

            <section className="lead-drawer__section" aria-labelledby="lead-contact-title">
              <div className="lead-drawer__section-header"><h3 id="lead-contact-title">{t('Contact details')}</h3></div>
              <div className="lead-summary-grid">
                <span><DashboardText>WhatsApp</DashboardText> <strong><LtrText>{lead.whatsapp || '-'}</LtrText></strong></span>
                <span>{t('Email')} <strong><LtrText>{lead.email || '-'}</LtrText></strong></span>
                {!isTeacherTraining && <span>{t('Age')} <strong>{lead.student_age || '-'}</strong></span>}
                <span>{t('Time zone')} <strong><LtrText>{lead.timezone || '-'}</LtrText></strong></span>
                {!isTeacherTraining && <span>{t('Preferred Time')} <strong>{lead.preferred_time || '-'}</strong></span>}
                <span>{t('Source')} <strong><SourceName code={lead.source} /></strong></span>
                <span>{t('Created')} <strong>{cairo(lead.created_at)}</strong></span>
                <span>
                  {t('Last contact')}{' '}
                  <strong>{lead.last_contact_at ? cairo(lead.last_contact_at) : t('No contact recorded')}</strong>
                  {lead.last_contact_at && !lead.last_contact_attempt_at && <small className="dashboard-form__hint"> {t('(recorded before contact logging; not verified)')}</small>}
                </span>
              </div>
            </section>

            {crmSections}

            <section className="lead-drawer__section" aria-labelledby="lead-assignment-title">
              <div className="lead-drawer__section-header">
                <h3 id="lead-assignment-title">{t('Assignment')}</h3>
                <div>
                  <ActionButton variant="ghost" onClick={onAssignOwner}>{t(isTeacherTraining ? 'Assign Reviewer' : 'Assign Owner')}</ActionButton>
                  {!isTeacherTraining && open && <ActionButton variant="ghost" onClick={onAssignTeacher}>{t('Assign Teacher')}</ActionButton>}
                </div>
              </div>
              <div className="lead-summary-grid">
                <span>{t(queue.ownerLabel)} <strong>{t(lead.assignedOwnerName || 'Unassigned')}</strong></span>
                {!isTeacherTraining && <span>{t('Assigned teacher')} <strong>{t(lead.assignedTeacherName || 'Unassigned')}</strong></span>}
              </div>
            </section>

            {isTeacherTraining ? (
              <section className="lead-drawer__section" aria-labelledby="lead-review-title">
                <div className="lead-drawer__section-header"><h3 id="lead-review-title">{t('Application Review')}</h3></div>
                <p>{t('Review the application details, assign a reviewer, and contact the applicant for the next step.')}</p>
                {lead.message && <blockquote className="lead-drawer__message">{lead.message}</blockquote>}
              </section>
            ) : (
              <LeadOperationsPanel
                leadId={lead.id}
                learnerName={lead.full_name}
                refreshKey={opsRefreshKey}
                onBookTrial={onScheduleTrial}
                onEnroll={(trialId) => onConvert(trialId)}
                notify={(message, type) => onNotify?.(message, type)}
              />
            )}

            {hasMarketingAttribution(lead) && (
              <section className="lead-drawer__section" aria-labelledby="lead-attribution-title">
                <div className="lead-drawer__section-header"><h3 id="lead-attribution-title">{t('Marketing Attribution')}</h3></div>
                <div className="lead-summary-grid lead-summary-grid--attribution">
                  {marketingAttributionItems.map((item) => (
                    <span key={`${item.label}-${item.value}`}>{t(item.label)} <strong>{item.value}</strong></span>
                  ))}
                </div>
              </section>
            )}

            <section className="lead-drawer__section" aria-labelledby="lead-notes-title">
              <h3 id="lead-notes-title">{t('Notes')}</h3>
              <NotesBox notes={lead.notes} onAddNote={onAddNote} />
            </section>

            <section className="lead-drawer__section" aria-labelledby="lead-history-title">
              <div className="lead-drawer__section-header"><h3 id="lead-history-title">{t('Activity Timeline')}</h3></div>
              {activitiesError
                ? <p className="dashboard-form__error" role="alert">{t("Couldn't load the activity history. The lead details above are complete.")}</p>
                : <LeadTimeline activities={activities} />}
            </section>

            {open && (
              <div className="lead-drawer__footer">
                <ActionButton variant="danger" onClick={onMarkLost}><DashboardText>Mark Lost</DashboardText></ActionButton>
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
}
