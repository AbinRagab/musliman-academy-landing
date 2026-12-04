import { useRef, type ReactNode } from 'react';
import Icon from '../../components/Icon';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { useModalBehaviour } from './useModalBehaviour';

export function DismissConfirm({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const { t } = useDashboardLanguage();
  return (
    <div className="dashboard-modal__confirm" role="alertdialog" aria-live="assertive" aria-label={t('Close without saving?')}>
      <p><strong>{t('Close without saving?')}</strong> {t('What you entered in this window will be lost.')}</p>
      <div>
        <button type="button" className="dashboard-action dashboard-action--secondary" onClick={onKeep} autoFocus>{t('Keep editing')}</button>
        <button type="button" className="dashboard-action dashboard-action--ghost" onClick={onDiscard}>{t('Discard and close')}</button>
      </div>
    </div>
  );
}

export default function DashboardModal({
  title,
  subtitle,
  children,
  footer,
  onClose,
  wide = false,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const { t } = useDashboardLanguage();
  const panelRef = useRef<HTMLElement>(null);
  const { requestDismiss, confirmingDismiss, keepEditing } = useModalBehaviour(panelRef, onClose);

  return (
    <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={t(title)}>
      <button className="dashboard-modal__backdrop" type="button" tabIndex={-1} aria-hidden="true" onClick={requestDismiss} />
      <section ref={panelRef} tabIndex={-1} className={`dashboard-modal__panel ${wide ? 'dashboard-modal__panel--wide' : ''}`}>
        <div className="dashboard-modal__header">
          <div>
            <h2>{t(title)}</h2>
            {subtitle && <p><bdi>{t(subtitle)}</bdi></p>}
          </div>
          <button type="button" className="dashboard-icon-button" aria-label={t('Close modal')} onClick={onClose}>
            <Icon name="x" size={17} />
          </button>
        </div>
        {confirmingDismiss && <DismissConfirm onKeep={keepEditing} onDiscard={onClose} />}
        <div className="dashboard-modal__body">{children}</div>
        {footer && <div className="dashboard-modal__footer">{footer}</div>}
      </section>
    </div>
  );
}
