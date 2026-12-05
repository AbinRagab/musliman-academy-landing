import { FormEvent, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../ActionButton';
import WeeklyWindowsEditor from '../scheduling/WeeklyWindowsEditor';
import { QualificationLines, WeeklyHoursLines } from './TeacherSetupSummary';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../../i18n/catalogLabels';
import { usePrograms } from '../../../shared/services/programsService';
import { timezoneOptions } from '../../services/sessionTime';
import { WEEKDAY_KEYS } from '../../services/schedulingTime';
import {
  getSchedulingMode,
  getTeacherSchedulingProfile,
  listTeachingLanguages,
  saveTeacherSetup,
  type AttentionItem,
  type Qualification,
  type SchedulingMode,
  type SetupGap,
  type TeacherSchedulingProfile,
  type TeachingLanguage,
} from '../../services/timetableService';
import {
  createTeacherAccount,
  findExistingAccount,
  isDuplicateAccountError,
  type CreatedTeacher,
  type ExistingAccount,
} from '../../services/teacherOnboardingService';
import {
  draftMissing,
  languageLabel,
  onboardingGapLabels,
  programSeparator,
  programsWithoutLanguage,
  qualificationSummary,
  validateWindows,
  type TeacherSetupDraft,
  type WindowProblem,
} from './teacherSetupModel';

export type AccountDraft = { full_name: string; email: string; phone: string; password: string; status: 'active' | 'pending' };
type Step = 'account' | 'programs' | 'hours' | 'review';
export type TeacherSetupResult = { teacherId: string; missing: SetupGap[]; profile: TeacherSchedulingProfile; attention: AttentionItem[]; created: boolean };

const stepLabels: Record<Step, string> = {
  account: 'Account and profile',
  programs: 'Programs and teaching languages',
  hours: 'Weekly availability',
  review: 'Review',
};
const windowProblemLabels: Record<WindowProblem['code'], string> = {
  INVALID: 'Enter a start and an end time.',
  END_BEFORE_START: 'The end must be after the start.',
  OVERLAP: 'This window overlaps another window on the same day.',
};
const emptyAccount: AccountDraft = { full_name: '', email: '', phone: '', password: '', status: 'active' };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// One form for adding a teacher (account, then setup) and for completing or
// editing an existing teacher's programs, languages and weekly hours.
export default function TeacherSetupForm({ mode, teacherId, initialAccount, initialSetup, accountSummary, onSaved, onCancel }: {
  mode: 'create' | 'edit';
  teacherId?: string;
  initialAccount?: Partial<AccountDraft>;
  initialSetup?: TeacherSetupDraft;
  accountSummary?: { full_name: string; email?: string | null; status?: string | null };
  onSaved?: (result: TeacherSetupResult) => void;
  onCancel?: () => void;
}) {
  const { t, language } = useDashboardLanguage();
  const { labelledPrograms } = useCatalogLabels();
  const { programs } = usePrograms();
  const steps: Step[] = mode === 'create' ? ['account', 'programs', 'hours', 'review'] : ['programs', 'hours', 'review'];
  const [step, setStep] = useState<Step>(steps[0]);
  const [account, setAccount] = useState<AccountDraft>({ ...emptyAccount, ...initialAccount });
  const [draft, setDraft] = useState<TeacherSetupDraft>(initialSetup || { timezone: '', windows: [], qualifications: [] });
  const [selectedPrograms, setSelectedPrograms] = useState<string[]>(() => [...new Set((initialSetup?.qualifications || []).map((item) => item.program_id))]);
  const [languages, setLanguages] = useState<TeachingLanguage[]>([]);
  const [schedulingMode, setSchedulingMode] = useState<SchedulingMode | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [acknowledgeIncomplete, setAcknowledgeIncomplete] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  // Set once the account exists: from then on only the setup is saved, never a second account.
  const [created, setCreated] = useState<CreatedTeacher | null>(null);
  const [existing, setExisting] = useState<ExistingAccount | null>(null);
  const [partial, setPartial] = useState<{ message: string; saved: TeacherSchedulingProfile | null } | null>(null);

  useEffect(() => { listTeachingLanguages().then(setLanguages).catch(() => setLanguages([])); }, []);
  useEffect(() => { getSchedulingMode().then(setSchedulingMode).catch(() => setSchedulingMode(null)); }, []);

  const activeLanguages = languages.filter((item) => item.active);
  const windowProblems = useMemo(() => validateWindows(draft.windows), [draft.windows]);
  const unlanguaged = programsWithoutLanguage(selectedPrograms, draft.qualifications);
  const missing = draftMissing(draft);
  const summary = qualificationSummary(draft.qualifications, labelledPrograms, languages, language);
  const accountProblems = {
    full_name: !account.full_name.trim() ? 'Full name is required.' : '',
    email: !EMAIL.test(account.email.trim()) ? 'Enter a valid email address.' : '',
    password: account.password.length < 8 ? 'Temporary password must be at least 8 characters.' : '',
  };
  const stepValid: Record<Step, boolean> = {
    account: mode === 'edit' || Boolean(created) || !Object.values(accountProblems).some(Boolean),
    programs: unlanguaged.length === 0,
    hours: windowProblems.length === 0 && !(draft.windows.length > 0 && !draft.timezone),
    review: true,
  };
  const firstInvalid = steps.find((item) => !stepValid[item]);
  const accountLocked = mode === 'edit' || Boolean(created);

  function goTo(next: Step) {
    // Values stay as entered when going back; moving forward checks this step.
    if (steps.indexOf(next) > steps.indexOf(step) && !stepValid[step]) { setShowErrors(true); return; }
    setShowErrors(false);
    setError('');
    setStep(next);
  }

  function toggleProgram(programId: string) {
    if (selectedPrograms.includes(programId)) {
      setSelectedPrograms(selectedPrograms.filter((id) => id !== programId));
      setDraft({ ...draft, qualifications: draft.qualifications.filter((item) => item.program_id !== programId) });
    } else {
      setSelectedPrograms([...selectedPrograms, programId]);
    }
  }

  function toggleLanguage(programId: string, code: string) {
    const has = draft.qualifications.some((item) => item.program_id === programId && item.language_code === code);
    const qualifications: Qualification[] = has
      ? draft.qualifications.filter((item) => !(item.program_id === programId && item.language_code === code))
      : [...draft.qualifications, { program_id: programId, language_code: code }];
    if (!selectedPrograms.includes(programId)) setSelectedPrograms([...selectedPrograms, programId]);
    setDraft({ ...draft, qualifications });
  }

  async function saveSetup(teacher: string, wasCreated: boolean) {
    setBusy('setup');
    try {
      const result = await saveTeacherSetup(teacher, { timezone: draft.timezone || null, windows: draft.windows, qualifications: draft.qualifications });
      setPartial(null);
      onSaved?.({ teacherId: teacher, missing: result.missing, profile: result.profile, attention: result.attention, created: wasCreated });
    } catch (saveError) {
      const message = saveError instanceof Error ? saveError.message : String(saveError);
      if (mode === 'create') {
        // The account exists; show what is actually saved on it and let staff retry onto it.
        const saved = await getTeacherSchedulingProfile(teacher).catch(() => null);
        setPartial({ message, saved });
      } else {
        setError(message);
      }
    } finally {
      setBusy('');
    }
  }

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (firstInvalid) { setShowErrors(true); setStep(firstInvalid); return; }
    if (missing.length > 0 && !acknowledgeIncomplete) { setShowErrors(true); return; }
    setError('');
    if (mode === 'edit') {
      if (teacherId) await saveSetup(teacherId, false);
      return;
    }
    let teacher = created;
    if (!teacher) {
      setBusy('account');
      try {
        teacher = await createTeacherAccount({
          full_name: account.full_name.trim(), email: account.email.trim().toLowerCase(), password: account.password,
          phone: account.phone.trim() || undefined, status: account.status,
        });
        setCreated(teacher);
        setAccount((current) => ({ ...current, password: '' }));
      } catch (createError) {
        const message = createError instanceof Error ? createError.message : String(createError);
        if (isDuplicateAccountError(message)) {
          const found = await findExistingAccount(account.email).catch(() => null);
          setExisting(found);
          setError(found ? '' : message);
        } else {
          setError(message);
        }
        setBusy('');
        return;
      }
      setBusy('');
    }
    await saveSetup(teacher.teacherId, true);
  }

  function resumeExisting() {
    if (!existing?.teacherId) return;
    const resumed: CreatedTeacher = { profileId: existing.profileId, teacherId: existing.teacherId, fullName: existing.fullName, email: existing.email };
    setCreated(resumed);
    setExisting(null);
    setAccount((current) => ({ ...current, password: '' }));
    void saveSetup(resumed.teacherId, false);
  }

  const zoneChoices = timezoneOptions([draft.timezone]);
  const incompleteWording = schedulingMode === 'enforced'
    ? 'Until these are completed, this teacher cannot be booked.'
    : 'Until these are completed, this teacher is offered only as a labelled manual choice, never as a confirmed match.';

  return (
    <form className="teacher-setup dashboard-fields" onSubmit={submit} noValidate>
      <ol className="booking-steps" aria-label={t('Teacher setup steps')}>
        {steps.map((item, index) => (
          <li key={item} className={item === step ? 'is-current' : steps.indexOf(step) > index ? 'is-done' : ''} aria-current={item === step ? 'step' : undefined}>
            <button type="button" className="teacher-setup__step" onClick={() => goTo(item)}><span>{index + 1}</span> {t(stepLabels[item])}</button>
          </li>
        ))}
      </ol>

      {created && mode === 'create' && (
        <p className="academy-note" role="status">
          {t('Account created for {{name}} ({{email}}). Only the teaching setup is saved from now on; no second account is created.', { name: created.fullName, email: created.email })}
        </p>
      )}

      {step === 'account' && (
        <fieldset className="booking-step teacher-setup__section" disabled={accountLocked}>
          <legend>{t('Account and profile')}</legend>
          <p className="academy-muted">{t('The login, the profile and the teacher record are created together. The teacher signs in with this email and the temporary password.')}</p>
          <div className="convert-form-grid teacher-setup__grid">
            <label>
              <span>{t('Full Name')}</span>
              <input value={account.full_name} onChange={(event) => setAccount({ ...account, full_name: event.target.value })} autoComplete="off" required
                aria-invalid={showErrors && Boolean(accountProblems.full_name)} />
              {showErrors && accountProblems.full_name && <small className="dashboard-field-error">{t(accountProblems.full_name)}</small>}
            </label>
            <label>
              <span>{t('Email Address')}</span>
              <input type="email" value={account.email} onChange={(event) => setAccount({ ...account, email: event.target.value })} autoComplete="off" required
                aria-invalid={showErrors && Boolean(accountProblems.email)} />
              {showErrors && accountProblems.email && <small className="dashboard-field-error">{t(accountProblems.email)}</small>}
            </label>
            <label>
              <span>{t('Phone / WhatsApp')}</span>
              <input type="tel" value={account.phone} onChange={(event) => setAccount({ ...account, phone: event.target.value })} placeholder="+20..." />
            </label>
            {!created && (
              <label>
                <span>{t('Temporary Password')}</span>
                <input type="password" value={account.password} onChange={(event) => setAccount({ ...account, password: event.target.value })} autoComplete="new-password" placeholder={t('Minimum 8 characters')} required
                  aria-invalid={showErrors && Boolean(accountProblems.password)} />
                {showErrors && accountProblems.password && <small className="dashboard-field-error">{t(accountProblems.password)}</small>}
              </label>
            )}
            <label>
              <span>{t('Status')}</span>
              <select value={account.status} onChange={(event) => setAccount({ ...account, status: event.target.value as AccountDraft['status'] })}>
                <option value="active">{t('Active')}</option>
                <option value="pending">{t('Pending')}</option>
              </select>
            </label>
            <label>
              <span>{t('Role')}</span>
              <input value={t('Teacher')} readOnly />
            </label>
          </div>
        </fieldset>
      )}

      {step === 'programs' && (
        <fieldset className="booking-step teacher-setup__section">
          <legend>{t('Programs and teaching languages')}</legend>
          <p className="academy-muted">{t('Tick each program this teacher teaches, then the language or languages they teach that program in. Matching uses only these pairs; languages the teacher speaks do not qualify them for every program.')}</p>
          <ul className="teacher-programs">
            {labelledPrograms.map((program) => {
              const selected = selectedPrograms.includes(program.id);
              return (
                <li key={program.id} className={`teacher-programs__item${selected ? ' is-selected' : ''}`}>
                  <label className="teacher-programs__program">
                    <input type="checkbox" checked={selected} onChange={() => toggleProgram(program.id)} />
                    <strong>{program.name}</strong>
                  </label>
                  {selected && (
                    <div className="teacher-programs__languages" role="group" aria-label={t('Teaching languages for {{program}}', { program: program.name })}>
                      {activeLanguages.map((item) => {
                        const checked = draft.qualifications.some((q) => q.program_id === program.id && q.language_code === item.code);
                        return (
                          <label key={item.code} className={`teacher-language-chip${checked ? ' is-checked' : ''}`}>
                            <input type="checkbox" checked={checked} onChange={() => toggleLanguage(program.id, item.code)}
                              aria-label={t('{{program}} taught in {{language}}', { program: program.name, language: languageLabel(item.code, languages, language) })} />
                            <span>{languageLabel(item.code, languages, language)}</span>
                          </label>
                        );
                      })}
                      {unlanguaged.includes(program.id) && (
                        <small className="dashboard-field-error">{t('Choose at least one teaching language for this program, or untick it.')}</small>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="teacher-setup__summary" aria-live="polite">
            <strong>{t('Qualified to teach')}</strong>
            {summary.length === 0 ? <p className="academy-muted">{t('No program and language chosen yet.')}</p> : <ul>{summary.map((line) => <li key={line}><bdi>{line}</bdi></li>)}</ul>}
          </div>
        </fieldset>
      )}

      {step === 'hours' && (
        <fieldset className="booking-step teacher-setup__section">
          <legend>{t('Weekly availability')}</legend>
          <p className="academy-muted">{t('Hours are entered in the teacher\'s own time zone. Add several windows to a day for a split shift; a day without windows is a day off.')}</p>
          <label className="teacher-availability__zone">
            <span>{t('Teacher time zone')}</span>
            <select value={draft.timezone} onChange={(event) => setDraft({ ...draft, timezone: event.target.value })} required
              aria-invalid={showErrors && draft.windows.length > 0 && !draft.timezone}>
              <option value="" disabled={mode === 'edit' && Boolean(initialSetup?.timezone)}>{t('Choose a time zone')}</option>
              {zoneChoices.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
            </select>
            {showErrors && draft.windows.length > 0 && !draft.timezone && <small className="dashboard-field-error">{t('Choose the teacher\'s time zone before entering weekly hours.')}</small>}
          </label>
          <WeeklyWindowsEditor windows={draft.windows} onChange={(windows) => setDraft({ ...draft, windows })} idPrefix={`setup-${teacherId || 'new'}`}
            problems={Object.fromEntries(windowProblems.map((problem) => [problem.index, t(windowProblemLabels[problem.code])]))} />
          {windowProblems.length > 0 && (
            <p className="dashboard-field-error" role="alert">
              {t('Correct the highlighted windows: {{days}}.', { days: [...new Set(windowProblems.map((problem) => t(WEEKDAY_KEYS[problem.weekday])))].join(', ') })}
            </p>
          )}
          <p className="academy-muted">{t('Date-specific time off, shortened days and extra windows are added on the teacher profile after saving.')}</p>
        </fieldset>
      )}

      {step === 'review' && (
        <div className="booking-step teacher-setup__section">
          <h3>{t('Review')}</h3>
          <dl className="booking-facts teacher-setup__review">
            <dt>{t('Teacher')}</dt>
            <dd>{mode === 'edit' ? accountSummary?.full_name : account.full_name}</dd>
            <dt>{t('Email')}</dt>
            <dd><bdi>{mode === 'edit' ? accountSummary?.email || '-' : account.email}</bdi></dd>
            {mode === 'create' && <><dt>{t('Phone')}</dt><dd><bdi>{account.phone || '-'}</bdi></dd></>}
            <dt>{t('Account')}</dt>
            <dd>{t('Teacher')} · {t((mode === 'edit' ? accountSummary?.status : account.status) === 'pending' ? 'Pending' : (mode === 'edit' ? accountSummary?.status : account.status) === 'inactive' ? 'Inactive' : 'Active')}{created ? ` · ${t('created')}` : ''}</dd>
            <dt>{t('Programs and teaching languages')}</dt>
            <dd><QualificationLines qualifications={draft.qualifications} programs={programs} languages={languages} /></dd>
            <dt>{t('Time zone')}</dt>
            <dd>{draft.timezone || <span className="academy-warning-inline">{t('Not set')}</span>}</dd>
            <dt>{t('Weekly hours')}</dt>
            <dd><WeeklyHoursLines windows={draft.windows} />
            </dd>
          </dl>
          {missing.length === 0 && (
            <p className="academy-success" role="status">{t('Complete: this teacher will be offered as a confirmed match for the pairs above, inside these hours.')}</p>
          )}
          {missing.length > 0 && (
            <div className="unconfirmed-panel" role="alert">
              <strong>{t('Setup incomplete')}: {missing.map((gap) => t(onboardingGapLabels[gap])).join(' · ')}</strong>
              <p>{t(incompleteWording)}</p>
              <label className="unconfirmed-panel__ack">
                <input type="checkbox" checked={acknowledgeIncomplete} onChange={(event) => setAcknowledgeIncomplete(event.target.checked)} />
                <span>{t('I do not have these details yet. Save with incomplete setup.')}</span>
              </label>
              {showErrors && !acknowledgeIncomplete && <small className="dashboard-field-error">{t('Tick the box to save with incomplete setup, or complete the missing items.')}</small>}
            </div>
          )}
        </div>
      )}

      {existing && (
        <div className="unconfirmed-panel" role="alert">
          <strong>{t('An account with this email already exists.')}</strong>
          {existing.teacherId ? (
            <>
              <p>{t('{{name}} is already a teacher. If an earlier attempt created this account, save the setup onto it instead of creating another one. This replaces that teacher\'s programs and weekly hours with the values above.', { name: existing.fullName })}</p>
              <div className="dashboard-form-actions">
                <ActionButton type="button" variant="copper" onClick={resumeExisting} disabled={Boolean(busy)}>{t('Save setup onto this teacher')}</ActionButton>
                <Link className="dashboard-action dashboard-action--ghost" to={`/dashboard/admin/teachers/${existing.teacherId}`}>{t('Open teacher profile')}</Link>
              </div>
            </>
          ) : <p>{t('It belongs to an account with another role. Use a different email address.')}</p>}
        </div>
      )}

      {partial && created && (
        <div className="unconfirmed-panel" role="alert">
          <strong>{t('The account was created, but the teaching setup was not saved.')}</strong>
          <p>{partial.message}</p>
          <p>{t('Saved on {{name}} now', { name: created.fullName })}: {partial.saved
            ? `${partial.saved.timezone || t('no time zone')} · ${t('{{count}} weekly windows', { count: partial.saved.weekly.length })} · ${partial.saved.qualifications.length
              ? qualificationSummary(partial.saved.qualifications, labelledPrograms, languages, language).join(programSeparator(language)) : t('no qualifications')}`
            : t('could not be read')}</p>
          <div className="dashboard-form-actions">
            <ActionButton type="button" variant="copper" onClick={() => void saveSetup(created.teacherId, true)} disabled={Boolean(busy)}>{t('Retry saving setup')}</ActionButton>
            <Link className="dashboard-action dashboard-action--ghost" to={`/dashboard/admin/teachers/${created.teacherId}`}>{t('Open teacher profile')}</Link>
          </div>
        </div>
      )}

      {error && <div className="dashboard-inline-error" role="alert">{error}</div>}

      <div className="dashboard-form-actions teacher-setup__actions">
        {steps.indexOf(step) > 0 && <ActionButton type="button" variant="ghost" onClick={() => goTo(steps[steps.indexOf(step) - 1])}>{t('Back')}</ActionButton>}
        {step !== 'review' && <ActionButton type="button" variant="copper" onClick={() => goTo(steps[steps.indexOf(step) + 1])}>{t('Continue')}</ActionButton>}
        {step === 'review' && missing.length === 0 && (
          <ActionButton type="submit" variant="copper" disabled={Boolean(busy)}>
            {t(busy === 'account' ? 'Creating account...' : busy ? 'Saving...' : mode === 'create' ? (created ? 'Save teaching setup' : 'Create teacher and complete setup') : 'Save changes')}
          </ActionButton>
        )}
        {step === 'review' && missing.length > 0 && (
          <ActionButton type="submit" variant="secondary" disabled={Boolean(busy) || !acknowledgeIncomplete}>
            {t(busy === 'account' ? 'Creating account...' : busy ? 'Saving...' : 'Save with incomplete setup')}
          </ActionButton>
        )}
        {onCancel && <ActionButton type="button" variant="ghost" onClick={onCancel}>{t('Cancel')}</ActionButton>}
      </div>
      {step === 'review' && missing.length > 0 && (
        <p className="academy-muted">{t('To finish setup instead, go back and add: {{items}}.', { items: missing.map((gap) => t(onboardingGapLabels[gap])).join(', ') })}</p>
      )}
    </form>
  );
}
