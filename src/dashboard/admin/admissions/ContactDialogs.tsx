import { useState, type FormEvent } from 'react';
import DashboardModal from '../../components/DashboardModal';
import { Button } from '../../components/ui';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import type { ContactChannel, ContactOutcome, DuplicateCandidate, LeadRecord, LeadStatus, RecordContactInput } from '../../services/leadsService';
import { fromCairoInput, isMeaningfulNextStep, nowCairoInput, suggestedFollowUpInput } from './followUp';
import { isOpenStatus, queueOfLead, STATUS_LABELS } from './queues';

export const CHANNEL_LABELS: Record<ContactChannel, string> = {
  whatsapp: 'WhatsApp', phone: 'Phone call', email: 'Email', in_person: 'In person', other: 'Other channel',
};
export const OUTCOME_LABELS: Record<ContactOutcome, string> = {
  reached: 'Reached', no_answer: 'No answer', left_message: 'Left a message', wrong_number: 'Wrong number', other: 'Other outcome',
};

// Stages a contact can move a lead to; trials and enrolment have their own actions.
const CONTACT_STAGES: Record<'student' | 'training', LeadStatus[]> = {
  student: ['new', 'contacted', 'no_response', 'follow_up_later', 'lost'],
  training: ['new', 'contacted', 'follow_up_later', 'lost'],
};

const describe = (id: string) => `${id}-error`;

/**
 * Record Contact (Phase 4B, D4/D5): what actually happened, when, how and with what outcome. The contact date
 * is the time of the attempt, never the time it is recorded; only "Reached" counts as a contact. An open lead
 * needs a next action and a follow-up (suggested two Cairo days ahead at 10:00, adjustable).
 */
export function RecordContactDialog({
  lead,
  onClose,
  onSave,
}: {
  lead: LeadRecord;
  onClose: () => void;
  onSave: (input: RecordContactInput) => Promise<void>;
}) {
  const { t } = useDashboardLanguage();
  const queue = queueOfLead(lead);
  const closed = !isOpenStatus(lead.status);
  const [when, setWhen] = useState(nowCairoInput);
  const [channel, setChannel] = useState<ContactChannel>('whatsapp');
  const [outcome, setOutcome] = useState<ContactOutcome>('no_answer');
  const [note, setNote] = useState('');
  const [status, setStatus] = useState<LeadStatus>(() => (lead.status === 'new' ? 'contacted' : lead.status));
  const [nextAction, setNextAction] = useState('');
  const [followUp, setFollowUp] = useState(suggestedFollowUpInput);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const stays = !closed && isOpenStatus(status);
  const stages = CONTACT_STAGES[queue].includes(lead.status) ? CONTACT_STAGES[queue] : [lead.status, ...CONTACT_STAGES[queue]];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next: Record<string, string> = {};
    const attemptedAt = fromCairoInput(when);
    const followUpAt = fromCairoInput(followUp);
    if (!attemptedAt) next.when = t('Enter when the contact attempt happened.');
    else if (new Date(attemptedAt).getTime() > Date.now() + 5 * 60_000) next.when = t('A contact attempt cannot be in the future.');
    if (stays) {
      if (!isMeaningfulNextStep(nextAction)) next.nextAction = t('Describe the next step, for example "Call the parent about a trial time".');
      if (!followUpAt) next.followUp = t('Choose the follow-up date and time.');
      else if (followUpAt <= new Date().toISOString()) next.followUp = t('Choose a follow-up time in the future.');
    }
    if (!closed && status === 'lost' && lead.status !== 'lost' && note.trim().length < 3) next.note = t('Add the reason this lead is lost.');
    setErrors(next);
    if (Object.keys(next).length) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave({
        leadId: lead.id,
        attemptedAt: attemptedAt!,
        channel,
        outcome,
        note: note.trim() || null,
        status: closed || status === lead.status ? null : status,
        nextAction: stays ? nextAction.trim().replace(/\s+/g, ' ') : null,
        nextFollowUpAt: stays ? followUpAt : null,
      });
    } catch (error) {
      setSaveError((error as { message?: string })?.message ? t((error as { message: string }).message) : t('The contact could not be saved. Nothing was recorded. Please try again.'));
    } finally {
      setSaving(false);
    }
  }

  const fieldError = (id: string) => errors[id] && <span className="dashboard-form__error" id={describe(id)} role="alert">{errors[id]}</span>;

  return (
    <DashboardModal title="Record Contact" subtitle={lead.full_name} onClose={onClose} wide>
      <form className="dashboard-form" onSubmit={submit} noValidate>
        <p className="dashboard-form__hint dashboard-form__wide">{t('Record what actually happened. Only "Reached" counts as a contact; the contact date is when it happened, not when you record it.')}</p>
        <label>
          <span>{t('When (Cairo time)')}</span>
          <input type="datetime-local" value={when} max={nowCairoInput()} onChange={(event) => setWhen(event.target.value)} aria-invalid={Boolean(errors.when)} aria-describedby={errors.when ? describe('when') : undefined} />
          {fieldError('when')}
        </label>
        <label>
          <span>{t('Channel')}</span>
          <select value={channel} onChange={(event) => setChannel(event.target.value as ContactChannel)}>
            {(Object.keys(CHANNEL_LABELS) as ContactChannel[]).map((id) => <option key={id} value={id}>{t(CHANNEL_LABELS[id])}</option>)}
          </select>
        </label>
        <label>
          <span>{t('Outcome')}</span>
          <select value={outcome} onChange={(event) => setOutcome(event.target.value as ContactOutcome)}>
            {(Object.keys(OUTCOME_LABELS) as ContactOutcome[]).map((id) => <option key={id} value={id}>{t(OUTCOME_LABELS[id])}</option>)}
          </select>
        </label>
        {!closed && (
          <label>
            <span>{t('Stage after this contact')}</span>
            <select value={status} onChange={(event) => setStatus(event.target.value as LeadStatus)}>
              {stages.map((id) => <option key={id} value={id}>{t(STATUS_LABELS[id])}</option>)}
            </select>
          </label>
        )}
        <label className="dashboard-form__wide">
          <span>{t(status === 'lost' && !closed ? 'Lost reason (required)' : 'What happened (optional)')}</span>
          <textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} aria-invalid={Boolean(errors.note)} aria-describedby={errors.note ? describe('note') : undefined} />
          {fieldError('note')}
        </label>
        {stays && (
          <>
            <label className="dashboard-form__wide">
              <span>{t('Next step (required)')}</span>
              <input value={nextAction} onChange={(event) => setNextAction(event.target.value)} placeholder={t('What will happen next, and who does it')} aria-invalid={Boolean(errors.nextAction)} aria-describedby={errors.nextAction ? describe('nextAction') : undefined} />
              {fieldError('nextAction')}
            </label>
            <label>
              <span>{t('Next follow-up (Cairo time)')}</span>
              <input type="datetime-local" value={followUp} onChange={(event) => setFollowUp(event.target.value)} aria-invalid={Boolean(errors.followUp)} aria-describedby={errors.followUp ? describe('followUp') : 'record-contact-followup-hint'} />
              <span className="dashboard-form__hint" id="record-contact-followup-hint">{t('Suggested: two days from today at 10:00 Cairo time. You can change it.')}</span>
              {fieldError('followUp')}
            </label>
          </>
        )}
        {saveError && <p className="dashboard-form__error dashboard-form__wide" role="alert">{saveError}</p>}
        <div className="dashboard-form-actions">
          <Button type="submit" variant="copper" loading={saving}>{t('Save Contact')}</Button>
          <Button variant="secondary" onClick={onClose}>{t('Cancel')}</Button>
        </div>
      </form>
    </DashboardModal>
  );
}

/** Link as duplicate (D2): reason and explicit confirmation; nothing is merged or deleted, and it can be undone. */
export function LinkDuplicateDialog({
  lead,
  primary,
  onClose,
  onSave,
}: {
  lead: LeadRecord;
  primary: DuplicateCandidate;
  onClose: () => void;
  onSave: (reason: string) => Promise<void>;
}) {
  const { t } = useDashboardLanguage();
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = reason.trim().length >= 10 && confirmed;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(reason.trim());
    } catch (saveError) {
      setError((saveError as { message?: string })?.message ? t((saveError as { message: string }).message) : t('The link could not be saved. Nothing was changed. Please try again.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <DashboardModal title="Link as Duplicate" subtitle={lead.full_name} onClose={onClose}>
      <form className="dashboard-form" onSubmit={submit}>
        <p className="dashboard-form__wide">
          {t('This record will be linked to {{name}} as the same enquiry. Both records and their history are kept, and the link can be removed later.', { name: primary.full_name })}
        </p>
        <p className="dashboard-form__hint dashboard-form__wide">{t('A shared phone number alone does not prove a duplicate: families often use one number for several learners.')}</p>
        <label className="dashboard-form__wide">
          <span>{t('Reason (at least 10 characters)')}</span>
          <textarea rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t('For example: the same parent submitted the form twice for one child')} />
        </label>
        <label className="dashboard-check-filter dashboard-form__wide">
          <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          {t('I checked both records and they are the same enquiry.')}
        </label>
        {error && <p className="dashboard-form__error dashboard-form__wide" role="alert">{error}</p>}
        <div className="dashboard-form-actions">
          <Button type="submit" variant="copper" loading={saving} disabled={!ready}>{t('Link as Duplicate')}</Button>
          <Button variant="secondary" onClick={onClose}>{t('Cancel')}</Button>
        </div>
      </form>
    </DashboardModal>
  );
}

/** Remove a duplicate link, with a reason; the record becomes independent again. */
export function UnlinkDuplicateDialog({ lead, onClose, onSave }: { lead: LeadRecord; onClose: () => void; onSave: (reason: string) => Promise<void> }) {
  const { t } = useDashboardLanguage();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reason.trim().length < 10) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(reason.trim());
    } catch (saveError) {
      setError((saveError as { message?: string })?.message ? t((saveError as { message: string }).message) : t('The link could not be removed. Please try again.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <DashboardModal title="Remove Duplicate Link" subtitle={lead.full_name} onClose={onClose}>
      <form className="dashboard-form" onSubmit={submit}>
        <label className="dashboard-form__wide">
          <span>{t('Reason (at least 10 characters)')}</span>
          <textarea rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t('For example: a different learner in the same family')} />
        </label>
        {error && <p className="dashboard-form__error dashboard-form__wide" role="alert">{error}</p>}
        <div className="dashboard-form-actions">
          <Button type="submit" variant="copper" loading={saving} disabled={reason.trim().length < 10}>{t('Remove Link')}</Button>
          <Button variant="secondary" onClick={onClose}>{t('Cancel')}</Button>
        </div>
      </form>
    </DashboardModal>
  );
}
