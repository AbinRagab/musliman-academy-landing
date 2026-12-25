import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../components/ActionButton';
import DashboardDrawer from '../components/DashboardDrawer';
import StatusBadge from '../components/StatusBadge';
import { DashboardText, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import {
  createGuardian,
  familyErrorMessage,
  findGuardianMatches,
  getGuardianFamily,
  linkGuardian,
  matchReasons,
  type GuardianFamily,
  type GuardianMatch,
} from '../services/familyService';

const REASON_MIN = 10;

/** A short confirmation with a required reason (unlink, change primary contact or payer). */
export function ReasonDrawer({ title, subtitle, description, confirmLabel, onClose, onConfirm }: {
  title: string; subtitle?: string; description: string; confirmLabel: string;
  onClose: () => void; onConfirm: (reason: string) => Promise<void>;
}) {
  const { t } = useDashboardLanguage();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const formId = 'family-reason-form';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reason.trim().length < REASON_MIN) { setError(t('Give a reason of at least 10 characters.')); return; }
    setSaving(true);
    setError('');
    try {
      await onConfirm(reason.trim());
    } catch (saveError) {
      setError(t(familyErrorMessage(saveError)));
      setSaving(false);
    }
  }

  return (
    <DashboardDrawer title={title} subtitle={subtitle} size="md" onClose={onClose} footer={(
      <>
        <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
        <ActionButton type="submit" form={formId} variant="copper" disabled={saving}>{t(saving ? 'Saving...' : confirmLabel)}</ActionButton>
      </>
    )}>
      <form id={formId} className="dashboard-form" onSubmit={submit} noValidate>
        <p className="dashboard-form__wide">{t(description)}</p>
        <label className="dashboard-form__wide">
          <span>{t('Reason (at least 10 characters)')}</span>
          <textarea rows={3} value={reason} onChange={(event) => setReason(event.target.value)} required aria-invalid={Boolean(error)} />
        </label>
        {error && <p className="dashboard-form__error dashboard-form__wide" role="alert">{error}</p>}
      </form>
    </DashboardDrawer>
  );
}

/** Link an existing guardian (searched by email, phone or name) or a new one. Never creates an account. */
export function LinkGuardianDrawer({ studentId, studentName, prefill, onClose, onLinked }: {
  studentId: string; studentName: string;
  prefill?: { guardian_id: string; full_name: string } | null;
  onClose: () => void; onLinked: () => void;
}) {
  const { t } = useDashboardLanguage();
  const [query, setQuery] = useState({ full_name: '', email: '', phone: '' });
  const [matches, setMatches] = useState<GuardianMatch[] | null>(null);
  const [chosen, setChosen] = useState<{ guardian_id: string; full_name: string } | null>(prefill ?? null);
  const [mode, setMode] = useState<'existing' | 'new'>(prefill ? 'existing' : 'existing');
  const [relationship, setRelationship] = useState('');
  const [primary, setPrimary] = useState(false);
  const [payer, setPayer] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const formId = 'link-guardian-form';

  async function search() {
    setError('');
    if (!query.full_name.trim() && !query.email.trim() && !query.phone.trim()) { setError(t('Enter a name, email or phone to search.')); return; }
    try {
      setMatches(await findGuardianMatches(query.full_name.trim(), query.email.trim(), query.phone.trim()));
    } catch (searchError) {
      setError(t(familyErrorMessage(searchError)));
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reason.trim().length < REASON_MIN) { setError(t('Give a reason of at least 10 characters.')); return; }
    if (mode === 'existing' && !chosen) { setError(t('Choose a guardian from the results, or add a new guardian.')); return; }
    if (mode === 'new' && (!query.full_name.trim() || (!query.email.trim() && !query.phone.trim()))) { setError(t('A new guardian needs a name and an email or phone.')); return; }
    setSaving(true);
    setError('');
    try {
      const guardianId = mode === 'existing' && chosen
        ? chosen.guardian_id
        : await createGuardian({ full_name: query.full_name.trim(), email: query.email.trim(), phone: query.phone.trim(), relationship: relationship.trim() });
      await linkGuardian(studentId, guardianId, { relationship: relationship.trim(), primary, payer, reason: reason.trim() });
      onLinked();
    } catch (saveError) {
      setError(t(familyErrorMessage(saveError)));
      setSaving(false);
    }
  }

  return (
    <DashboardDrawer title="Link a guardian" subtitle={studentName} size="md" onClose={onClose} footer={(
      <>
        <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
        <ActionButton type="submit" form={formId} variant="copper" disabled={saving}>{t(saving ? 'Saving...' : 'Link guardian')}</ActionButton>
      </>
    )}>
      <form id={formId} className="dashboard-form" onSubmit={submit} noValidate>
        <p className="dashboard-form__hint dashboard-form__wide">{t('Linking a guardian does not create a dashboard account and does not give access to the student record.')}</p>
        {!prefill && (
          <div className="family-mode dashboard-form__wide" role="radiogroup" aria-label={t('Guardian')}>
            <label className="dashboard-check-filter"><input type="radio" name="guardian-mode" checked={mode === 'existing'} onChange={() => setMode('existing')} />{t('Find an existing guardian')}</label>
            <label className="dashboard-check-filter"><input type="radio" name="guardian-mode" checked={mode === 'new'} onChange={() => { setMode('new'); setChosen(null); }} />{t('Add a new guardian')}</label>
          </div>
        )}
        {prefill ? (
          <p className="dashboard-form__wide"><strong>{prefill.full_name}</strong></p>
        ) : (
          <>
            <label><span>{t('Guardian name')}</span><input value={query.full_name} onChange={(event) => setQuery({ ...query, full_name: event.target.value })} /></label>
            <label><span>{t('Email')}</span><input type="email" dir="ltr" value={query.email} onChange={(event) => setQuery({ ...query, email: event.target.value })} /></label>
            <label><span>{t('Phone')}</span><input type="tel" dir="ltr" value={query.phone} onChange={(event) => setQuery({ ...query, phone: event.target.value })} /></label>
            {mode === 'existing' && (
              <div className="dashboard-form__wide">
                <ActionButton variant="secondary" onClick={() => void search()}>{t('Search guardians')}</ActionButton>
              </div>
            )}
          </>
        )}
        {!prefill && mode === 'existing' && matches && (
          <div className="dashboard-form__wide family-matches" aria-live="polite">
            {matches.length === 0 && <p>{t('No guardian found. Add a new guardian instead.')}</p>}
            {matches.length > 0 && (
              <ul>
                {matches.map((match) => (
                  <li key={match.guardian_id}>
                    <label className="dashboard-check-filter">
                      <input type="radio" name="guardian-choice" checked={chosen?.guardian_id === match.guardian_id} onChange={() => setChosen({ guardian_id: match.guardian_id, full_name: match.full_name })} />
                      <span>
                        <strong>{match.full_name}</strong>
                        {match.email && <> · <bdi dir="ltr">{match.email}</bdi></>}
                        {match.phone && <> · <bdi dir="ltr">{match.phone}</bdi></>}
                        {' · '}{matchReasons(match).map((item) => t(item)).join('، ')}
                        {' · '}{t('{{count}} linked learners', { count: match.learners })}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <label><span>{t('Relationship')}</span><input value={relationship} onChange={(event) => setRelationship(event.target.value)} placeholder={t('For example: mother, father, grandmother')} /></label>
        <label className="dashboard-check-filter"><input type="checkbox" checked={primary} onChange={(event) => setPrimary(event.target.checked)} />{t('Primary contact')}</label>
        <label className="dashboard-check-filter"><input type="checkbox" checked={payer} onChange={(event) => setPayer(event.target.checked)} />{t('Payer')}</label>
        <p className="dashboard-form__hint dashboard-form__wide">{t('The first guardian linked is the primary contact. A student has one primary contact and at most one payer.')}</p>
        <label className="dashboard-form__wide">
          <span>{t('Reason (at least 10 characters)')}</span>
          <textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} required />
        </label>
        {error && <p className="dashboard-form__error dashboard-form__wide" role="alert">{error}</p>}
      </form>
    </DashboardDrawer>
  );
}

/** One guardian with every learner linked to them (siblings), as far as the caller may see. */
export function GuardianFamilyDrawer({ guardianId, onClose }: { guardianId: string; onClose: () => void }) {
  const { t } = useDashboardLanguage();
  const [family, setFamily] = useState<GuardianFamily | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    getGuardianFamily(guardianId).then(setFamily).catch((loadError) => setError(t(familyErrorMessage(loadError))));
  }, [guardianId, t]);

  return (
    <DashboardDrawer title={family?.full_name || t('Guardian')} subtitle={family?.relationship || undefined} size="md" onClose={onClose}>
      {error && <p className="dashboard-inline-error" role="alert">{error}</p>}
      {!family && !error && <p className="academy-note">{t('Loading…')}</p>}
      {family && (
        <div className="family-guardian">
          <p>
            {family.email && <bdi dir="ltr">{family.email}</bdi>}
            {family.email && family.phone && ' · '}
            {family.phone && <bdi dir="ltr">{family.phone}</bdi>}
          </p>
          <p className="academy-note">{t(family.has_account ? 'Has a dashboard account. Linking does not give it access to these learners.' : 'No dashboard account.')}</p>
          <h3>{t('Linked learners')}</h3>
          <ul className="family-learners">
            {family.learners.map((learner) => (
              <li key={learner.link_id}>
                <Link to={`/dashboard/admin/students/${learner.student_id}`}>{learner.name || t('Student')}</Link>
                {learner.relationship && <span> · {learner.relationship}</span>}
                {learner.primary && <StatusBadge label="Primary contact" tone="info" />}
                {learner.payer && <StatusBadge label="Payer" tone="success" />}
              </li>
            ))}
            {family.learners.length === 0 && <li>{t('No linked learners you can see.')}</li>}
          </ul>
        </div>
      )}
    </DashboardDrawer>
  );
}
