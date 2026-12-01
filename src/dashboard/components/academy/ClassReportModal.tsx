import { FormEvent, useState } from 'react';
import ActionButton from '../ActionButton';
import DashboardModal from '../DashboardModal';
import { submitClassReport, toAcademyError } from '../../services/academyOpsService';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';

export default function ClassReportModal({ classId, title, initial, onClose, onSaved }: {
  classId: string;
  title: string;
  initial?: { lesson_covered?: string | null; progress_note?: string | null; homework?: string | null; next_lesson_plan?: string | null; student_summary?: string | null };
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useDashboardLanguage();
  const [form, setForm] = useState({
    lessonCovered: initial?.lesson_covered || '',
    progress: initial?.progress_note || '',
    homework: initial?.homework || '',
    nextSession: initial?.next_lesson_plan || '',
    studentSummary: initial?.student_summary || '',
    internalNote: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const set = (key: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await submitClassReport({ classId, ...form });
      onSaved();
    } catch (saveError) {
      setError(toAcademyError(saveError).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <DashboardModal title="Class Report" subtitle={title} onClose={onClose} wide>
      <form className="dashboard-form" onSubmit={handleSubmit}>
        <div className="convert-form-grid">
          <label className="convert-form-grid__wide"><span>{t('Lesson covered')}</span><textarea rows={2} value={form.lessonCovered} onChange={(event) => set('lessonCovered')(event.target.value)} /></label>
          <label><span>{t('Progress')}</span><textarea rows={2} value={form.progress} onChange={(event) => set('progress')(event.target.value)} /></label>
          <label><span>{t('Homework')}</span><textarea rows={2} value={form.homework} onChange={(event) => set('homework')(event.target.value)} /></label>
          <label><span>{t('Next session notes')}</span><textarea rows={2} value={form.nextSession} onChange={(event) => set('nextSession')(event.target.value)} /></label>
        </div>
        <fieldset className="academy-visibility">
          <legend>{t('Visible to the student and family')}</legend>
          <p className="academy-note">{t('Lesson covered, progress, homework and this summary appear in the student dashboard.')}</p>
          <label><span>{t('Summary for the student/family')}</span><textarea rows={2} value={form.studentSummary} onChange={(event) => set('studentSummary')(event.target.value)} /></label>
        </fieldset>
        <fieldset className="academy-visibility academy-visibility--internal">
          <legend>{t('Internal only')}</legend>
          <p className="academy-note">{t('Seen only by you and academic staff.')}</p>
          <label><span>{t('Internal note')}</span><textarea rows={2} value={form.internalNote} onChange={(event) => set('internalNote')(event.target.value)} /></label>
        </fieldset>
        {error && <div className="dashboard-inline-error" role="alert">{error}</div>}
        <div className="dashboard-form-actions">
          <ActionButton type="submit" variant="copper" disabled={saving}>{t(saving ? 'Saving...' : 'Submit Report')}</ActionButton>
          <ActionButton type="button" variant="secondary" onClick={onClose}>{t('Cancel')}</ActionButton>
        </div>
      </form>
    </DashboardModal>
  );
}
