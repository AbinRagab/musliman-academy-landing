// Teacher drawers for the Phase 5A Teachers workspace: the profile summary (real programs and teaching
// languages, no placeholder rating or feedback) and the deactivate / reactivate confirmation (same RPC and
// reason rule as before).
import { useState, type FormEvent } from 'react';
import ActionButton from '../../components/ActionButton';
import DashboardDrawer from '../../components/DashboardDrawer';
import StatusBadge from '../../components/StatusBadge';
import LtrText from '../../components/ui/LtrText';
import { DashboardText, useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useCatalogLabels } from '../../i18n/catalogLabels';
import { ACCOUNT_REASON_MIN_LENGTH, isMeaningfulAccountReason } from '../../services/accountReason';
import type { TeacherDirectoryRow } from '../../services/teacherDirectoryService';
import ReadinessCell from '../people/ReadinessCell';
import type { TeacherFix } from '../people/readiness';
import { statusTone } from '../shared/adminRows';
import { FieldValue } from '../shared/adminUi';

export function TeachesList({ teacher, languageName }: { teacher: TeacherDirectoryRow; languageName: (code: string) => string }) {
  const { t, language } = useDashboardLanguage();
  const { programLabel } = useCatalogLabels();
  if (!teacher.teaches.length) return <span className="people-missing">{t('No programs or teaching languages set')}</span>;
  return (
    <ul className="people-teaches">
      {teacher.teaches.map((entry) => (
        <li key={entry.programId}>
          <strong>{programLabel(entry.programId, entry.programName)}</strong>
          <span>{entry.languages.map(languageName).join(language === 'ar' ? '، ' : ', ')}</span>
        </li>
      ))}
    </ul>
  );
}

export function TeacherProfileDrawer({
  teacher,
  languageName,
  onClose,
  onFix,
  onViewStudents,
  onOpenProfile,
}: {
  teacher: TeacherDirectoryRow;
  languageName: (code: string) => string;
  onClose: () => void;
  onFix: (fix: TeacherFix) => void;
  onViewStudents: () => void;
  onOpenProfile: () => void;
}) {
  const { t } = useDashboardLanguage();
  return (
    <DashboardDrawer
      title={teacher.name}
      subtitle="Programs and teaching languages, readiness and current load."
      size="md"
      onClose={onClose}
      footer={(
        <>
          <ActionButton variant="secondary" onClick={onViewStudents}><DashboardText>View students</DashboardText></ActionButton>
          <ActionButton variant="secondary" onClick={onOpenProfile}><DashboardText>Profile, Metrics and Pay</DashboardText></ActionButton>
          <ActionButton variant="copper" onClick={onClose}><DashboardText>Done</DashboardText></ActionButton>
        </>
      )}
    >
      <div className="admin-teacher-drawer">
        <section className="admin-teacher-drawer__hero">
          <div className="admin-teacher-drawer__avatar">{teacher.name.slice(0, 1).toUpperCase()}</div>
          <div>
            <span className="dashboard-eyebrow"><DashboardText>TEACHER PROFILE</DashboardText></span>
            <h3>{teacher.name}</h3>
            <p>{teacher.email ? <LtrText>{teacher.email}</LtrText> : <DashboardText>Email not set</DashboardText>}</p>
          </div>
          <StatusBadge label={teacher.status} tone={statusTone(teacher.status)} />
        </section>

        <section className="admin-teacher-drawer__section">
          <h3><DashboardText>Teaches</DashboardText></h3>
          <p className="academy-note"><DashboardText>From the teaching setup. This is what matching and booking use.</DashboardText></p>
          <TeachesList teacher={teacher} languageName={languageName} />
        </section>

        <section className="admin-teacher-drawer__section">
          <h3><DashboardText>Readiness</DashboardText></h3>
          <ReadinessCell readiness={teacher.readiness} onFix={onFix} />
        </section>

        <section className="admin-teacher-drawer__section">
          <h3><DashboardText>Setup and load</DashboardText></h3>
          <div className="lead-summary-grid">
            <FieldValue label="Time zone" value={teacher.timezone || t('Not set')} />
            <FieldValue label="Weekly availability windows" value={String(teacher.availabilityCount)} />
            <FieldValue label="Agreed weekly hours" value={teacher.agreedHoursPerWeek === null ? t('Not set') : String(teacher.agreedHoursPerWeek)} />
            <FieldValue label="Active students" value={String(teacher.activeStudents)} />
            <FieldValue label="Scheduled trials" value={String(teacher.scheduledTrials)} />
            <FieldValue label="Phone" value={teacher.phone ? <LtrText>{teacher.phone}</LtrText> : t('Phone not set')} />
          </div>
        </section>

        {(teacher.specializationNote || teacher.spokenLanguages.length > 0) && (
          <section className="admin-teacher-drawer__section">
            <h3><DashboardText>Profile notes</DashboardText></h3>
            <p className="academy-note"><DashboardText>Free text from the profile. Not used for matching.</DashboardText></p>
            <div className="lead-summary-grid">
              {teacher.specializationNote && <FieldValue label="Specialization" value={<bdi>{teacher.specializationNote}</bdi>} />}
              {teacher.spokenLanguages.length > 0 && <FieldValue label="Spoken languages" value={<bdi>{teacher.spokenLanguages.join(', ')}</bdi>} />}
            </div>
          </section>
        )}
      </div>
    </DashboardDrawer>
  );
}

export function TeacherStatusDrawer({
  teacher,
  mode,
  onClose,
  onConfirm,
}: {
  teacher: TeacherDirectoryRow;
  mode: 'deactivate' | 'reactivate';
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const { t } = useDashboardLanguage();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const formId = `teacher-${mode}-form`;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isMeaningfulAccountReason(reason)) {
      setError(t('Enter a reason of at least 10 characters that explains the change.'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onConfirm(reason);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : t('Unable to save. Please try again.'));
      setSaving(false);
    }
  }

  return (
    <DashboardDrawer
      title={mode === 'deactivate' ? 'Deactivate Teacher' : 'Reactivate Teacher'}
      subtitle={teacher.name}
      size="md"
      onClose={onClose}
      footer={(
        <>
          <ActionButton type="submit" form={formId} variant={mode === 'deactivate' ? 'danger' : 'copper'} disabled={saving}>{t(saving ? 'Saving' : mode === 'deactivate' ? 'Deactivate Teacher' : 'Reactivate Teacher')}</ActionButton>
          <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
        </>
      )}
    >
      <form id={formId} className="dashboard-form" onSubmit={submit} noValidate>
        <p><DashboardText>{mode === 'deactivate'
          ? 'The teacher is signed out and loses access. Recurring schedules are archived and future classes are cancelled. Records are kept.'
          : 'The teacher can sign in again. Archived schedules and cancelled classes are not restored.'}</DashboardText></p>
        <label>
          <span><DashboardText>Reason for this change</DashboardText></span>
          <textarea name="reason" rows={3} required minLength={ACCOUNT_REASON_MIN_LENGTH} value={reason} onChange={(event) => setReason(event.target.value)} aria-invalid={Boolean(error)} />
          <small><DashboardText>Required. Saved in the account security log with your name.</DashboardText></small>
        </label>
        {error && <p className="dashboard-inline-error" role="alert">{error}</p>}
      </form>
    </DashboardDrawer>
  );
}
