import { useEffect, useMemo, useState, type FormEvent } from 'react';
import DashboardModal from '../../components/DashboardModal';
import ProgramSelect from '../../components/ProgramSelect';
import { Button, LtrText } from '../../components/ui';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../../i18n/catalogLabels';
import type { CreateLeadPayload, LeadRecord } from '../../services/leadsService';
import { timezoneOptions } from '../../services/sessionTime';
import { listTeachingLanguages, type TeachingLanguage } from '../../services/timetableService';
import { fromCairoInput } from './followUp';
import { digitsOnly } from './leadList';
import { QUEUES, STATUS_LABELS, type QueueId } from './queues';
import CountrySelect from './CountrySelect';
import type { OwnerOption } from './useAdmissionsData';

/** How the person reached the academy; codes match the existing source labels. */
const SOURCES = ['dashboard', 'whatsapp', 'referral', 'website', 'facebook', 'instagram', 'email'];

const phoneKey = (value: string | null | undefined) => {
  const digits = digitsOnly(value);
  return digits.length >= 7 ? digits.slice(-9) : '';
};

/**
 * Add Lead (Phase 4). The lead type starts from the current tab; student leads ask for learner details that
 * trial booking uses (age, time zone, teaching language). Records with the same WhatsApp number or email are
 * listed before saving, but never block it: a shared number can belong to a sibling or a parent.
 */
export default function AddLeadDialog({
  queue,
  leads,
  lookupMatches,
  owners,
  onClose,
  onCreate,
  onOpenLead,
}: {
  queue: QueueId;
  leads: LeadRecord[];
  /** Looks matches up on the server (by phone key and email) when the page does not hold every lead. */
  lookupMatches?: (phoneKey: string, email: string) => Promise<LeadRecord[]>;
  owners: OwnerOption[];
  onClose: () => void;
  onCreate: (payload: CreateLeadPayload) => Promise<void>;
  onOpenLead: (lead: LeadRecord) => void;
}) {
  const { t, language: pageLanguage } = useDashboardLanguage();
  const { sourceLabel } = useCatalogLabels();
  const [type, setType] = useState<QueueId>(queue);
  const [name, setName] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [email, setEmail] = useState('');
  const [followUp, setFollowUp] = useState('');
  const [languages, setLanguages] = useState<TeachingLanguage[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const zones = useMemo(() => timezoneOptions(), []);

  useEffect(() => { listTeachingLanguages().then(setLanguages).catch(() => setLanguages([])); }, []);

  const [found, setFound] = useState<LeadRecord[]>([]);
  useEffect(() => {
    const phone = phoneKey(whatsapp);
    const mail = email.trim().toLowerCase();
    if (!phone && !mail) { setFound([]); return; }
    // Server paging (4D-2): the list holds one page only, so matches are looked up across both queues.
    if (!lookupMatches) { setFound(leads); return; }
    let cancelled = false;
    const timer = setTimeout(() => {
      lookupMatches(phone, mail).then((rows) => { if (!cancelled) setFound(rows); }).catch(() => { if (!cancelled) setFound([]); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [email, leads, lookupMatches, whatsapp]);
  const matches = useMemo(() => {
    const phone = phoneKey(whatsapp);
    const mail = email.trim().toLowerCase();
    if (!phone && !mail) return [];
    return found.filter((lead) => (phone && phoneKey(lead.whatsapp) === phone) || (mail && (lead.email || '').trim().toLowerCase() === mail)).slice(0, 5);
  }, [email, found, whatsapp]);

  function validate(form: FormData) {
    const next: Record<string, string> = {};
    if (name.trim().length < 2) next.full_name = t('Enter the full name.');
    const phoneDigits = digitsOnly(whatsapp);
    if (!phoneDigits && !email.trim()) next.contact = t('Enter a WhatsApp number or an email address.');
    if (phoneDigits && (phoneDigits.length < 7 || phoneDigits.length > 15)) next.whatsapp = t('Enter a WhatsApp number with 7 to 15 digits, including the country code.');
    if (email.trim() && !/^\S+@\S+\.\S+$/.test(email.trim())) next.email = t('Enter a valid email address.');
    if (followUp) {
      const iso = fromCairoInput(followUp);
      if (!iso || iso <= new Date().toISOString()) next.follow_up = t('Choose a follow-up time in the future.');
    }
    const age = String(form.get('student_age') || '').trim();
    if (type === 'student' && age && !/^\d{1,2}$/.test(age)) next.student_age = t('Enter the age in years.');
    return next;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length) return;
    const value = (key: string) => String(form.get(key) || '').trim() || undefined;
    const isTraining = type === 'training';
    setSaving(true);
    setSaveError(null);
    try {
      await onCreate({
        full_name: name.trim().replace(/\s+/g, ' '),
        whatsapp: whatsapp.trim() || undefined,
        email: email.trim() || undefined,
        country: value('country'),
        program_id: value('program_id'),
        program_name: value('program_name'),
        preferred_time: value('preferred_time'),
        message: value('message'),
        source: value('source') || 'dashboard',
        form_type: isTraining ? 'teacher_training' : 'manual',
        lead_type: QUEUES[type].leadType,
        student_age: isTraining ? undefined : value('student_age'),
        timezone: value('timezone'),
        teaching_language: isTraining ? undefined : value('teaching_language'),
        assigned_to: value('assigned_to'),
        next_follow_up_at: followUp ? fromCairoInput(followUp) ?? undefined : undefined,
      });
    } catch {
      setSaveError(t('The lead could not be created. Nothing was saved. Please try again.'));
      setSaving(false);
    }
  }

  const fieldError = (key: string) => errors[key] && <small className="dashboard-form__error" id={`add-lead-${key}-error`}>{errors[key]}</small>;
  const described = (key: string) => (errors[key] ? `add-lead-${key}-error` : undefined);

  return (
    <DashboardModal title="Add Lead" subtitle="Create a manual admissions lead." onClose={onClose} wide>
      <form className="dashboard-form" onSubmit={submit} noValidate>
        <fieldset className="add-lead-type dashboard-form__wide">
          <legend>{t('Lead type')}</legend>
          {(['student', 'training'] as QueueId[]).map((id) => (
            <label key={id}>
              <input type="radio" name="lead_type" value={id} checked={type === id} onChange={() => setType(id)} />
              {t(id === 'student' ? 'Student (free trial)' : 'Teacher training application')}
            </label>
          ))}
        </fieldset>
        <label>
          <span>{t('Full name (required)')}</span>
          <input name="full_name" value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" aria-invalid={Boolean(errors.full_name)} aria-describedby={described('full_name')} />
          {fieldError('full_name')}
        </label>
        <label>
          <span>{t('WhatsApp number')}</span>
          <input name="whatsapp" dir="ltr" inputMode="tel" value={whatsapp} onChange={(event) => setWhatsapp(event.target.value)} placeholder="+20 100 000 0000" aria-invalid={Boolean(errors.whatsapp || errors.contact)} aria-describedby={described('whatsapp') ?? described('contact')} />
          {fieldError('whatsapp')}
        </label>
        <label>
          <span>{t('Email')}</span>
          <input name="email" type="email" dir="ltr" value={email} onChange={(event) => setEmail(event.target.value)} aria-invalid={Boolean(errors.email || errors.contact)} aria-describedby={described('email') ?? described('contact')} />
          {fieldError('email')}
        </label>
        {errors.contact && <p className="dashboard-form__error dashboard-form__wide" id="add-lead-contact-error" role="alert">{errors.contact}</p>}
        {matches.length > 0 && (
          <div className="add-lead-matches dashboard-form__wide" role="status">
            <strong>{t('Records with the same WhatsApp number or email')}</strong>
            <span>{t('A shared number can belong to a parent or a sibling. Open a record to check before adding a new one.')}</span>
            <ul>
              {matches.map((lead) => (
                <li key={lead.id}>
                  <button type="button" className="dashboard-link-button" onClick={() => onOpenLead(lead)}>
                    <bdi>{lead.full_name}</bdi>
                  </button>{' '}
                  · {t(lead.lead_type === 'teacher_training' ? 'Teacher Training' : 'Student')} · {t(STATUS_LABELS[lead.status])} · <LtrText>{lead.whatsapp || lead.email || ''}</LtrText>
                </li>
              ))}
            </ul>
          </div>
        )}
        <CountrySelect />
        <label>
          <span>{t('Time zone')}</span>
          <select name="timezone" defaultValue="">
            <option value="">{t('Not known yet')}</option>
            {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
          </select>
        </label>
        {type === 'student' && (
          <>
            <label>
              <span>{t('Learner age')}</span>
              <input name="student_age" inputMode="numeric" aria-invalid={Boolean(errors.student_age)} aria-describedby={described('student_age')} />
              {fieldError('student_age')}
            </label>
            <label>
              <span>{t('Teaching language')}</span>
              <select name="teaching_language" defaultValue="">
                <option value="">{t('Not chosen yet')}</option>
                {languages.map((language) => <option key={language.code} value={language.code}>{pageLanguage === 'ar' ? language.name_ar || language.name_en : language.name_en}</option>)}
              </select>
            </label>
          </>
        )}
        <ProgramSelect label={t('Program')} name="program_id" />
        <label>
          <span>{t('Program name fallback')}</span>
          <input name="program_name" placeholder={t('Used if no program is selected')} />
        </label>
        <label>
          <span>{t('How did they reach us?')}</span>
          <select name="source" defaultValue="dashboard">
            {SOURCES.map((code) => <option key={code} value={code}>{sourceLabel(code)}</option>)}
          </select>
        </label>
        <label>
          <span>{t(QUEUES[type].ownerLabel)}</span>
          <select name="assigned_to" defaultValue="">
            <option value="">{t('Unassigned')}</option>
            {owners.map((owner) => <option key={owner.id} value={owner.id}>{owner.full_name}</option>)}
          </select>
        </label>
        {type === 'student' && (
          <label>
            <span>{t('Preferred time')}</span>
            <input name="preferred_time" />
          </label>
        )}
        <label>
          <span>{t('First follow-up (Cairo time, optional)')}</span>
          <input type="datetime-local" value={followUp} onChange={(event) => setFollowUp(event.target.value)} aria-invalid={Boolean(errors.follow_up)} aria-describedby={described('follow_up')} />
          {fieldError('follow_up')}
        </label>
        <label className="dashboard-form__wide">
          <span>{t('Message')}</span>
          <textarea name="message" rows={3} />
        </label>
        {saveError && <p className="dashboard-form__error dashboard-form__wide" role="alert">{saveError}</p>}
        <div className="dashboard-form-actions">
          <Button type="submit" variant="copper" loading={saving}>{t('Create Lead')}</Button>
          <Button variant="secondary" onClick={onClose}>{t('Cancel')}</Button>
        </div>
      </form>
    </DashboardModal>
  );
}
