import { useEffect, useState, type FormEvent } from 'react';
import ActionButton from '../../components/ActionButton';
import DashboardDrawer from '../../components/DashboardDrawer';
import { DashboardText, useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../../i18n/catalogLabels';
import {
  createStudentDirect,
  familyErrorMessage,
  findGuardianMatches,
  findStudentMatches,
  matchReasons,
  type GuardianMatch,
  type StudentMatches,
} from '../../services/familyService';
import { timezoneOptions } from '../../services/sessionTime';
import type { TeachingLanguage } from '../../services/timetableService';

const REASON_MIN = 10;

/**
 * Phase 5C (D8): add a learner who did not come through Admissions (sibling, transfer, walk-in). The database records
 * who added the student and why; possible duplicates are shown as a warning and never block or merge. No login
 * account is created and nothing is sent. Admissions conversion figures are not affected.
 */
export default function AddStudentDrawer({ languages, onClose, onCreated }: {
  languages: TeachingLanguage[];
  onClose: () => void;
  onCreated: (studentId: string) => void;
}) {
  const { t, language } = useDashboardLanguage();
  const { labelledPrograms } = useCatalogLabels();
  const [form, setForm] = useState({ student_name: '', learner_type: '', program_id: '', teaching_language: '', timezone: '', email: '', phone: '', status: 'active' });
  const [guardianMode, setGuardianMode] = useState<'existing' | 'new'>('new');
  const [guardianNew, setGuardianNew] = useState({ full_name: '', email: '', phone: '', relationship: '' });
  const [guardianMatches, setGuardianMatches] = useState<GuardianMatch[] | null>(null);
  const [guardianChosen, setGuardianChosen] = useState<string>('');
  const [payer, setPayer] = useState(true);
  const [reason, setReason] = useState('');
  const [matches, setMatches] = useState<StudentMatches | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const formId = 'add-student-form';
  const set = (key: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));
  const child = form.learner_type === 'child';

  // Possible duplicates, checked while typing (a warning only).
  useEffect(() => {
    const name = form.student_name.trim();
    const email = form.email.trim();
    const phone = form.phone.trim();
    if (name.length < 3 && !email && phone.length < 7) { setMatches(null); return; }
    const timer = window.setTimeout(() => {
      findStudentMatches(name, email, phone).then(setMatches).catch(() => setMatches(null));
    }, 500);
    return () => window.clearTimeout(timer);
  }, [form.student_name, form.email, form.phone]);

  async function searchGuardians() {
    setError('');
    try {
      setGuardianMatches(await findGuardianMatches(guardianNew.full_name.trim(), guardianNew.email.trim(), guardianNew.phone.trim()));
    } catch (searchError) {
      setError(t(familyErrorMessage(searchError)));
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.student_name.trim() || !form.learner_type || !form.program_id || !form.teaching_language || !form.timezone) {
      setError(t('Fill in the name, learner type, program, teaching language and time zone.'));
      return;
    }
    if (!child && !form.email.trim() && !form.phone.trim()) { setError(t('An adult learner needs an email or phone.')); return; }
    if (child && guardianMode === 'existing' && !guardianChosen) { setError(t('Choose a guardian from the results, or add a new guardian.')); return; }
    if (child && guardianMode === 'new' && (!guardianNew.full_name.trim() || (!guardianNew.email.trim() && !guardianNew.phone.trim()))) {
      setError(t('A new guardian needs a name and an email or phone.'));
      return;
    }
    if (reason.trim().length < REASON_MIN) { setError(t('Give a reason of at least 10 characters.')); return; }
    setSaving(true);
    setError('');
    try {
      const result = await createStudentDirect({
        student_name: form.student_name.trim(),
        learner_type: form.learner_type as 'adult' | 'child',
        program_id: form.program_id,
        teaching_language: form.teaching_language,
        timezone: form.timezone,
        email: form.email.trim() || undefined,
        phone: form.phone.trim() || undefined,
        status: form.status as 'active' | 'pending_start',
        guardian: child
          ? guardianMode === 'existing'
            ? { guardian_id: guardianChosen, is_payer: payer }
            : { new: { full_name: guardianNew.full_name.trim(), email: guardianNew.email.trim() || undefined, phone: guardianNew.phone.trim() || undefined, relationship: guardianNew.relationship.trim() || undefined }, is_payer: payer }
          : undefined,
      }, reason.trim());
      onCreated(result.student_id);
    } catch (saveError) {
      setError(t(familyErrorMessage(saveError)));
      setSaving(false);
    }
  }

  const duplicateCount = (matches?.students.length ?? 0) + (matches?.leads.length ?? 0);

  return (
    <DashboardDrawer title="Add student" subtitle="For learners who did not come through Admissions" size="lg" onClose={onClose} footer={(
      <>
        <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
        <ActionButton type="submit" form={formId} variant="copper" disabled={saving}>{t(saving ? 'Saving...' : 'Add student')}</ActionButton>
      </>
    )}>
      <form id={formId} className="dashboard-form" onSubmit={submit} noValidate>
        <p className="dashboard-form__hint dashboard-form__wide">{t('No dashboard account is created and nothing is sent. Admissions conversion figures are not affected.')}</p>
        <label><span>{t('Student name')}</span><input value={form.student_name} onChange={(event) => set('student_name')(event.target.value)} required /></label>
        <label>
          <span>{t('Learner type')}</span>
          <select value={form.learner_type} onChange={(event) => set('learner_type')(event.target.value)} required>
            <option value="" disabled>{t('Choose the learner type')}</option>
            <option value="adult">{t('Adult learner')}</option>
            <option value="child">{t('Child learner')}</option>
          </select>
        </label>
        <label>
          <span>{t('Program')}</span>
          <select value={form.program_id} onChange={(event) => set('program_id')(event.target.value)} required>
            <option value="" disabled>{t('Choose a program')}</option>
            {labelledPrograms.map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}
          </select>
        </label>
        <label>
          <span>{t('Teaching language')}</span>
          <select value={form.teaching_language} onChange={(event) => set('teaching_language')(event.target.value)} required>
            <option value="" disabled>{t('Choose a language')}</option>
            {languages.map((entry) => <option key={entry.code} value={entry.code}>{language === 'ar' ? entry.name_ar : entry.name_en}</option>)}
          </select>
        </label>
        <label>
          <span>{t('Time zone')}</span>
          <select value={form.timezone} onChange={(event) => set('timezone')(event.target.value)} required>
            <option value="" disabled>{t('Choose a time zone')}</option>
            {timezoneOptions([]).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
          </select>
        </label>
        <label>
          <span>{t('Status')}</span>
          <select value={form.status} onChange={(event) => set('status')(event.target.value)}>
            <option value="active">{t('Active')}</option>
            <option value="pending_start">{t('Pending start')}</option>
          </select>
        </label>
        <label><span>{t(child ? 'Student email (optional)' : 'Email')}</span><input type="email" dir="ltr" value={form.email} onChange={(event) => set('email')(event.target.value)} /></label>
        <label><span>{t(child ? 'Student phone (optional)' : 'Phone')}</span><input type="tel" dir="ltr" value={form.phone} onChange={(event) => set('phone')(event.target.value)} /></label>

        {duplicateCount > 0 && matches && (
          <div className="dashboard-form__wide family-duplicates" role="status">
            <strong>{t('Possible duplicates ({{count}})', { count: duplicateCount })}</strong>
            <p>{t('Check these records first. Saving is still allowed and nothing is merged.')}</p>
            <ul>
              {matches.students.map((match) => (
                <li key={match.student_id}>{t('Student')}: <a href={`/dashboard/admin/students/${match.student_id}`} target="_blank" rel="noreferrer">{match.name || t('Student')}</a> · {matchReasons(match).map((item) => t(item)).join('، ')}</li>
              ))}
              {matches.leads.map((match) => (
                <li key={match.lead_id}>{t('Lead')}: {match.full_name || t('An enquiry in Admissions')} · {matchReasons(match).map((item) => t(item)).join('، ')}</li>
              ))}
            </ul>
          </div>
        )}

        {child && (
          <fieldset className="dashboard-form__wide family-guardian-fields">
            <legend>{t('Guardian (required for a child)')}</legend>
            <div className="family-mode" role="radiogroup" aria-label={t('Guardian')}>
              <label className="dashboard-check-filter"><input type="radio" name="add-guardian-mode" checked={guardianMode === 'new'} onChange={() => setGuardianMode('new')} />{t('Add a new guardian')}</label>
              <label className="dashboard-check-filter"><input type="radio" name="add-guardian-mode" checked={guardianMode === 'existing'} onChange={() => setGuardianMode('existing')} />{t('Find an existing guardian')}</label>
            </div>
            <label><span>{t('Guardian name')}</span><input value={guardianNew.full_name} onChange={(event) => setGuardianNew({ ...guardianNew, full_name: event.target.value })} /></label>
            <label><span>{t('Guardian email')}</span><input type="email" dir="ltr" value={guardianNew.email} onChange={(event) => setGuardianNew({ ...guardianNew, email: event.target.value })} /></label>
            <label><span>{t('Guardian phone')}</span><input type="tel" dir="ltr" value={guardianNew.phone} onChange={(event) => setGuardianNew({ ...guardianNew, phone: event.target.value })} /></label>
            {guardianMode === 'new' && <label><span>{t('Relationship')}</span><input value={guardianNew.relationship} onChange={(event) => setGuardianNew({ ...guardianNew, relationship: event.target.value })} /></label>}
            {guardianMode === 'existing' && (
              <div>
                <ActionButton variant="secondary" onClick={() => void searchGuardians()}>{t('Search guardians')}</ActionButton>
                {guardianMatches && guardianMatches.length === 0 && <p>{t('No guardian found. Add a new guardian instead.')}</p>}
                {guardianMatches && guardianMatches.length > 0 && (
                  <ul className="family-matches">
                    {guardianMatches.map((match) => (
                      <li key={match.guardian_id}>
                        <label className="dashboard-check-filter">
                          <input type="radio" name="add-guardian-choice" checked={guardianChosen === match.guardian_id} onChange={() => setGuardianChosen(match.guardian_id)} />
                          <span><strong>{match.full_name}</strong>{match.email && <> · <bdi dir="ltr">{match.email}</bdi></>}{match.phone && <> · <bdi dir="ltr">{match.phone}</bdi></>}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <label className="dashboard-check-filter"><input type="checkbox" checked={payer} onChange={(event) => setPayer(event.target.checked)} />{t('This guardian is the payer')}</label>
          </fieldset>
        )}

        <label className="dashboard-form__wide">
          <span>{t('Reason (at least 10 characters)')}</span>
          <textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t('For example: sibling of an enrolled learner, transfer from another academy')} required />
        </label>
        {error && <p className="dashboard-form__error dashboard-form__wide" role="alert">{error}</p>}
      </form>
    </DashboardDrawer>
  );
}
