import { useState, type FormEvent } from 'react';
import ActionButton from '../../components/ActionButton';
import DashboardDrawer from '../../components/DashboardDrawer';
import { DashboardText, useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { updateStudentLanguageAndTimezone, type StudentDirectoryRow } from '../../services/studentDirectoryService';
import { timezoneOptions } from '../../services/sessionTime';
import type { TeachingLanguage } from '../../services/timetableService';

/** Sets the readiness items that had no edit screen: learner type, teaching language and time zone. */
export default function StudentLanguageDrawer({
  student,
  languages,
  onClose,
  onSaved,
}: {
  student: StudentDirectoryRow;
  languages: TeachingLanguage[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, language } = useDashboardLanguage();
  const [teachingLanguage, setTeachingLanguage] = useState(student.teachingLanguage || '');
  const [timezone, setTimezone] = useState(student.timezone || '');
  const [learnerType, setLearnerType] = useState(student.learnerType || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const formId = 'student-language-form';
  const changed = teachingLanguage !== (student.teachingLanguage || '') || timezone !== (student.timezone || '') || learnerType !== (student.learnerType || '');

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!learnerType || !teachingLanguage || !timezone) {
      setError(t('Choose the learner type, a teaching language and a time zone.'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      await updateStudentLanguageAndTimezone(student.id, { teachingLanguage, timezone, learnerType });
      onSaved();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : t('Unable to save. Please try again.'));
      setSaving(false);
    }
  }

  return (
    <DashboardDrawer
      title="Learner type, teaching language and time zone"
      subtitle={student.name}
      size="md"
      onClose={onClose}
      footer={(
        <>
          <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
          <ActionButton type="submit" form={formId} variant="copper" disabled={saving || !changed}>{t(saving ? 'Saving...' : 'Save')}</ActionButton>
        </>
      )}
    >
      <form id={formId} className="dashboard-form" onSubmit={save} noValidate>
        <label>
          <span>{t('Learner type')}</span>
          <select value={learnerType} onChange={(event) => setLearnerType(event.target.value)} required aria-invalid={Boolean(error) && !learnerType}>
            <option value="" disabled>{t('Choose the learner type')}</option>
            <option value="adult">{t('Adult learner')}</option>
            <option value="child">{t('Child learner')}</option>
          </select>
        </label>
        {learnerType === 'child' && !student.guardianId && (
          <p className="academy-note"><DashboardText>A child needs a guardian before the student is ready. Link one in the Family section of the student profile.</DashboardText></p>
        )}
        <label>
          <span>{t('Teaching language')}</span>
          <select value={teachingLanguage} onChange={(event) => setTeachingLanguage(event.target.value)} required aria-invalid={Boolean(error) && !teachingLanguage}>
            <option value="" disabled>{t('Choose a language')}</option>
            {languages.map((entry) => <option key={entry.code} value={entry.code}>{language === 'ar' ? entry.name_ar : entry.name_en}</option>)}
          </select>
        </label>
        <label>
          <span>{t('Time zone')}</span>
          <select value={timezone} onChange={(event) => setTimezone(event.target.value)} required aria-invalid={Boolean(error) && !timezone}>
            <option value="" disabled>{t('Choose a time zone')}</option>
            {timezoneOptions([student.timezone]).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
          </select>
        </label>
        {student.assignedTeacherId && (
          <p className="academy-note"><DashboardText>Changing the language does not change the assigned teacher. Check that the teacher still teaches this program in the new language.</DashboardText></p>
        )}
        {error && <p className="dashboard-inline-error" role="alert">{error}</p>}
      </form>
    </DashboardDrawer>
  );
}
