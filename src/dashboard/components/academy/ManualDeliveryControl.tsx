import { useState } from 'react';
import ActionButton from '../ActionButton';
import StatusBadge from '../StatusBadge';
import { markSessionSharedManually, toAcademyError, type ManualDeliveryStatus } from '../../services/academyOpsService';
import { formatInZone } from '../../services/sessionTime';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { formatDateTime } from '../../i18n/format';

const labels: Record<ManualDeliveryStatus, { text: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  not_shared: { text: 'WhatsApp: not recorded', tone: 'neutral' },
  shared_current: { text: 'WhatsApp: current time shared', tone: 'success' },
  needs_update: { text: 'WhatsApp: updated time not shared yet', tone: 'warning' },
  cancelled_after_share: { text: 'WhatsApp: tell the family it was cancelled', tone: 'danger' },
};

// Manual delivery is recorded by staff after they send the guest link
// themselves; the application never sends WhatsApp messages. It is shown
// separately from email delivery.
export default function ManualDeliveryControl({ classId, status, lastShared, upcoming, canRecord, onRecorded, notify }: {
  classId: string;
  status: ManualDeliveryStatus | null;
  lastShared: null | { recorded_at: string; recorded_by: string | null; shared_starts_at: string; shared_timezone: string };
  upcoming: boolean;
  canRecord: boolean;
  onRecorded: () => void;
  notify: (message: string, type?: 'success' | 'error' | 'info') => void;
}) {
  const { t } = useDashboardLanguage();
  const [saving, setSaving] = useState(false);
  const current = status || 'not_shared';
  const label = labels[current];

  async function record() {
    setSaving(true);
    try {
      const result = await markSessionSharedManually(classId);
      notify(t(result.created ? 'Recorded: invitation sent via WhatsApp for the current time.' : 'Already recorded for the current time.'), 'success');
      onRecorded();
    } catch (error) {
      notify(toAcademyError(error).message, 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="academy-manual-delivery">
      <StatusBadge label={t(label.text)} tone={label.tone} />
      {lastShared && (
        <small className="academy-muted">
          {t('Last shared {{when}} by {{name}} for {{time}}', {
            when: formatDateTime(lastShared.recorded_at),
            name: lastShared.recorded_by || t('staff'),
            time: formatInZone(lastShared.shared_starts_at, lastShared.shared_timezone).label,
          })}
        </small>
      )}
      {current === 'needs_update' && <p className="academy-warning">{t('The session time changed after the last WhatsApp message. Send the updated time, then record it.')}</p>}
      {canRecord && upcoming && current !== 'shared_current' && (
        <ActionButton variant="secondary" onClick={record} disabled={saving}>{t(saving ? 'Saving...' : 'Mark invitation sent via WhatsApp')}</ActionButton>
      )}
    </div>
  );
}
