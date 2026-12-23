import { useState } from 'react';
import DashboardModal from '../../components/DashboardModal';
import { Button } from '../../components/ui';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import type { LeadRecord } from '../../services/leadsService';
import { QUEUES, queueOfLead } from './queues';
import type { OwnerOption } from './useAdmissionsData';

/** Runs a save, keeping the dialog open with a message when it fails. */
function useSave() {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(action: () => Promise<void>, failure: string) {
    setSaving(true);
    setError(null);
    try {
      await action();
    } catch {
      setError(failure);
      setSaving(false);
    }
  }
  return { saving, error, run };
}

export function AssignOwnerDialog({ lead, owners, onClose, onSave }: {
  lead: LeadRecord;
  owners: OwnerOption[];
  onClose: () => void;
  onSave: (ownerId: string | null) => Promise<void>;
}) {
  const { t } = useDashboardLanguage();
  const queue = QUEUES[queueOfLead(lead)];
  const [ownerId, setOwnerId] = useState(lead.assigned_to || '');
  const { saving, error, run } = useSave();
  return (
    <DashboardModal title={queue.id === 'training' ? 'Assign Reviewer' : 'Assign Owner'} subtitle={lead.full_name} onClose={onClose}>
      <div className="dashboard-form">
        <label>
          <span>{t(queue.ownerLabel)}</span>
          <select value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>
            <option value="">{t('Unassigned')}</option>
            {owners.map((owner) => <option key={owner.id} value={owner.id}>{owner.full_name}</option>)}
          </select>
        </label>
        {error && <p className="dashboard-form__error" role="alert">{error}</p>}
        <div className="dashboard-form-actions">
          <Button variant="copper" loading={saving} onClick={() => run(() => onSave(ownerId || null), t('The assignment could not be saved. Please try again.'))}>
            {t('Save')}
          </Button>
          <Button variant="secondary" onClick={onClose}>{t('Cancel')}</Button>
        </div>
      </div>
    </DashboardModal>
  );
}

export function MarkLostDialog({ lead, onClose, onSave }: {
  lead: LeadRecord;
  onClose: () => void;
  onSave: (reason: string) => Promise<void>;
}) {
  const { t } = useDashboardLanguage();
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const { saving, error, run } = useSave();
  return (
    <DashboardModal title="Mark Lost" subtitle={lead.full_name} onClose={onClose}>
      <div className="dashboard-form">
        <p className="dashboard-form__wide">{t('This closes the lead without enrollment.')}</p>
        <label className="dashboard-form__wide">
          <span>{t('Lost reason (required)')}</span>
          <textarea rows={3} value={reason} onChange={(event) => { setReason(event.target.value); setMissing(false); }} placeholder={t('Budget, timing, no response, chose another academy...')} aria-invalid={missing} />
        </label>
        {missing && <p className="dashboard-form__error" role="alert">{t('Add a lost reason before closing the lead.')}</p>}
        {error && <p className="dashboard-form__error" role="alert">{error}</p>}
        <div className="dashboard-form-actions">
          <Button variant="danger" loading={saving} onClick={() => (reason.trim().length < 3 ? setMissing(true) : run(() => onSave(reason.trim()), t('The lead could not be updated. Please try again.')))}>
            {t('Confirm Mark Lost')}
          </Button>
          <Button variant="secondary" onClick={onClose}>{t('Cancel')}</Button>
        </div>
      </div>
    </DashboardModal>
  );
}

/** Phase 1C Internal/Test classification, unchanged in behaviour (admins only, reason and confirmation). */
export function ClassifyDialog({ lead, onClose, onSave }: {
  lead: LeadRecord;
  onClose: () => void;
  onSave: (reason: string) => Promise<void>;
}) {
  const { t } = useDashboardLanguage();
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const { saving, error, run } = useSave();
  const title = lead.is_internal ? 'Mark as regular lead' : 'Mark as Internal/Test';
  return (
    <DashboardModal title={title} subtitle={lead.full_name} onClose={onClose}>
      <div className="dashboard-form">
        <p className="dashboard-form__wide">
          {lead.is_internal
            ? t('This lead will count again in admissions and conversion KPIs.')
            : t('This lead and its trials will be left out of admissions and conversion KPIs. The record, its history and any payments stay unchanged. Other leads with the same contact are not affected.')}
        </p>
        <label className="dashboard-form__wide">
          <span>{t('Reason (required)')}</span>
          <textarea rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t('For example: staff booking used to test the website form')} />
        </label>
        <label className="dashboard-check-filter dashboard-form__wide">
          <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          {t('I confirm this change for {{name}}', { name: lead.full_name })}
        </label>
        {error && <p className="dashboard-form__error" role="alert">{error}</p>}
        <div className="dashboard-form-actions">
          <Button variant="copper" loading={saving} disabled={!confirmed || reason.trim().length < 10} onClick={() => run(() => onSave(reason.trim()), t('The change could not be saved. Please try again.'))}>
            {t('Confirm')}
          </Button>
          <Button variant="secondary" onClick={onClose}>{t('Cancel')}</Button>
        </div>
      </div>
    </DashboardModal>
  );
}
