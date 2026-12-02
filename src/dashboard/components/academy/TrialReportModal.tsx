import { FormEvent, useState } from 'react';
import ActionButton from '../ActionButton';
import DashboardModal from '../DashboardModal';
import ProgramSelect from '../ProgramSelect';
import { submitTrialFeedback, toAcademyError } from '../../services/academyOpsService';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { recommendationOptions } from './academyOptions';


// The teacher's post-session assessment. Preparation notes stay separate and
// are shown read-only; submitting never overwrites them.
export default function TrialReportModal({ trialId, learnerName, preparationNotes, durationMinutes, initial, onClose, onSaved }: {
  trialId: string;
  learnerName: string;
  preparationNotes?: string | null;
  durationMinutes?: number | null;
  initial?: Partial<Record<'recitation_level' | 'tajweed_level' | 'arabic_level' | 'engagement' | 'recommended_level' | 'recommendation' | 'session_notes', string | null>>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useDashboardLanguage();
  const [held, setHeld] = useState<'held' | 'no_show'>('held');
  const [form, setForm] = useState({
    recitation_level: initial?.recitation_level || '',
    tajweed_level: initial?.tajweed_level || '',
    arabic_level: initial?.arabic_level || '',
    engagement: initial?.engagement || '',
    recommended_level: initial?.recommended_level || '',
    recommended_program_id: '',
    recommendation: initial?.recommendation || '',
    session_notes: initial?.session_notes || '',
    completed_minutes: String(durationMinutes || 30),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (key: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await submitTrialFeedback(trialId, held === 'no_show'
        ? { held, session_notes: form.session_notes }
        : { held, ...form, completed_minutes: Number(form.completed_minutes) || undefined, recommended_program_id: form.recommended_program_id || undefined });
      onSaved();
    } catch (saveError) {
      setError(toAcademyError(saveError).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <DashboardModal title="Trial Report" subtitle={learnerName} onClose={onClose} wide>
      <form className="dashboard-form" onSubmit={handleSubmit}>
        {preparationNotes && <p className="academy-note"><strong>{t('Preparation notes')}:</strong> {preparationNotes}</p>}
        <label>
          <span>{t('Did the trial take place?')}</span>
          <select value={held} onChange={(event) => setHeld(event.target.value as 'held' | 'no_show')}>
            <option value="held">{t('Yes, the trial took place')}</option>
            <option value="no_show">{t('No, the learner did not attend')}</option>
          </select>
        </label>
        {held === 'held' && (
          <div className="convert-form-grid">
            <label><span>{t('Reading / recitation level')}</span><input value={form.recitation_level} onChange={(event) => set('recitation_level')(event.target.value)} /></label>
            <label><span>{t('Tajweed level')}</span><input value={form.tajweed_level} onChange={(event) => set('tajweed_level')(event.target.value)} /></label>
            <label><span>{t('Arabic level')}</span><input value={form.arabic_level} onChange={(event) => set('arabic_level')(event.target.value)} /></label>
            <label><span>{t('Engagement')}</span><input value={form.engagement} onChange={(event) => set('engagement')(event.target.value)} /></label>
            <label><span>{t('Recommended level')}</span><input value={form.recommended_level} onChange={(event) => set('recommended_level')(event.target.value)} /></label>
            <ProgramSelect label={t('Recommended program (optional)')} value={form.recommended_program_id} onChange={set('recommended_program_id')} />
            <label>
              <span>{t('Recommendation')}</span>
              <select value={form.recommendation} onChange={(event) => set('recommendation')(event.target.value)} required>
                <option value="">{t('Choose')}</option>
                {recommendationOptions.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
              </select>
            </label>
            <label><span>{t('Minutes taught')}</span><input type="number" min={1} max={durationMinutes || 30} value={form.completed_minutes} onChange={(event) => set('completed_minutes')(event.target.value)} /></label>
          </div>
        )}
        <label><span>{t('Session notes')}</span><textarea rows={4} value={form.session_notes} onChange={(event) => set('session_notes')(event.target.value)} /></label>
        <p className="academy-note">{t("Your recommendation is recorded separately from the family's decision.")}</p>
        {error && <div className="dashboard-inline-error" role="alert">{error}</div>}
        <div className="dashboard-form-actions">
          <ActionButton type="submit" variant="copper" disabled={saving}>{t(saving ? 'Saving...' : 'Submit Report')}</ActionButton>
          <ActionButton type="button" variant="secondary" onClick={onClose}>{t('Cancel')}</ActionButton>
        </div>
      </form>
    </DashboardModal>
  );
}
