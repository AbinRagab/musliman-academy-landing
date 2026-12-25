import StatusBadge from '../../components/StatusBadge';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { READINESS_LABEL, type Readiness } from './readiness';

const TONE = { ready: 'success', needs_setup: 'warning', inactive: 'neutral' } as const;

/** Readiness badge plus one button per missing item that opens the place where it is fixed. */
export default function ReadinessCell<Fix extends string>({
  readiness,
  onFix,
  compact = false,
}: {
  readiness: Readiness<Fix>;
  onFix?: (fix: Fix) => void;
  compact?: boolean;
}) {
  const { t } = useDashboardLanguage();
  const missing = readiness.state === 'inactive' ? [] : readiness.missing;
  return (
    <div className="people-readiness">
      <StatusBadge label={READINESS_LABEL[readiness.state]} tone={TONE[readiness.state]} />
      {missing.length > 0 && (
        <ul className="people-readiness__missing" aria-label={t('Missing for readiness')}>
          {missing.map((item) => (
            <li key={item.key}>
              {onFix && !compact ? (
                <button type="button" className="people-readiness__fix" onClick={() => onFix(item.fix)} title={t(item.fixLabel)}>
                  {t('Missing: {{item}}', { item: t(item.label) })}
                </button>
              ) : (
                <span>{t('Missing: {{item}}', { item: t(item.label) })}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
