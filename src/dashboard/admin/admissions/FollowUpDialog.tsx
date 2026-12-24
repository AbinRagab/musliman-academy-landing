import { useState, type FormEvent } from 'react';
import DashboardModal from '../../components/DashboardModal';
import { Button } from '../../components/ui';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import type { LeadRecord } from '../../services/leadsService';
import { fromCairoInput, isMeaningfulNextStep, suggestedFollowUpInput, toCairoInput } from './followUp';

/**
 * Schedule the next follow-up (owner decision D4): a date two days ahead in Cairo time is suggested and can
 * be changed; a meaningful next step is required. Scheduling is not a contact and changes no status.
 */
export default function FollowUpDialog({
  lead,
  onClose,
  onSave,
}: {
  lead: LeadRecord;
  onClose: () => void;
  onSave: (nextFollowUpAt: string, nextStep: string) => Promise<void>;
}) {
  const { t } = useDashboardLanguage();
  const [when, setWhen] = useState(() => {
    const current = toCairoInput(lead.next_follow_up_at);
    return current && fromCairoInput(current)! > new Date().toISOString() ? current : suggestedFollowUpInput();
  });
  const [step, setStep] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const iso = fromCairoInput(when);
    if (!iso) return setError(t('Choose the follow-up date and time.'));
    if (iso <= new Date().toISOString()) return setError(t('Choose a follow-up time in the future.'));
    if (!isMeaningfulNextStep(step)) return setError(t('Describe the next step, for example "Call the parent about a trial time".'));
    setSaving(true);
    setError(null);
    try {
      await onSave(iso, step.trim().replace(/\s+/g, ' '));
    } catch {
      setError(t('The follow-up could not be saved. Please try again.'));
      setSaving(false);
    }
  }

  return (
    <DashboardModal title="Schedule Follow-up" subtitle={lead.full_name} onClose={onClose}>
      <form className="dashboard-form" onSubmit={submit} noValidate>
        <label>
          <span>{t('Next follow-up (Cairo time)')}</span>
          <input type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} required aria-describedby="follow-up-hint" />
          <small id="follow-up-hint" className="dashboard-form__hint">{t('Suggested: two days from today at 10:00 Cairo time. You can change it.')}</small>
        </label>
        <label className="dashboard-form__wide">
          <span>{t('Next step (required)')}</span>
          <textarea rows={3} value={step} onChange={(event) => setStep(event.target.value)} placeholder={t('What will happen next, and who does it')} required />
        </label>
        <p className="dashboard-form__hint dashboard-form__wide">{t('Scheduling a follow-up does not record a contact and does not change the status.')}</p>
        {error && <p className="dashboard-form__error dashboard-form__wide" role="alert">{error}</p>}
        <div className="dashboard-form-actions">
          <Button type="submit" variant="copper" loading={saving}>{t('Save Follow-up')}</Button>
          <Button variant="secondary" onClick={onClose}>{t('Cancel')}</Button>
        </div>
      </form>
    </DashboardModal>
  );
}
