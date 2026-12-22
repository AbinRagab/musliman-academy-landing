import { useRef, type ReactNode } from 'react';
import Icon from '../../components/Icon';
import ActionButton from './ActionButton';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { DismissConfirm } from './DashboardModal';
import { useModalBehaviour } from './useModalBehaviour';

export type DashboardDrawerAction = {
  label: string;
  icon?: string;
  variant?: 'primary' | 'secondary' | 'copper' | 'danger' | 'ghost';
  onClick: () => void;
  disabled?: boolean;
};

export type DashboardDrawerSection = {
  title: string;
  children: ReactNode;
};

export default function DashboardDrawer({
  open = true,
  eyebrow,
  title,
  subtitle,
  children,
  footer,
  sections = [],
  actions = [],
  onClose,
  width = 'standard',
  size,
  panelClassName = '',
}: {
  open?: boolean;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  children?: ReactNode;
  footer?: ReactNode;
  sections?: DashboardDrawerSection[];
  actions?: DashboardDrawerAction[];
  onClose: () => void;
  width?: 'standard' | 'wide';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  panelClassName?: string;
}) {
  if (!open) {
    return null;
  }

  return (
    <DrawerPanel eyebrow={eyebrow} title={title} subtitle={subtitle} footer={footer} sections={sections} actions={actions}
      onClose={onClose} width={width} size={size} panelClassName={panelClassName}>
      {children}
    </DrawerPanel>
  );
}

// Mounted only while open, so the shared dialog behaviour (Escape, focus in and back) runs per opening.
function DrawerPanel({
  eyebrow, title, subtitle, children, footer, sections, actions, onClose, width, size, panelClassName,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  children?: ReactNode;
  footer?: ReactNode;
  sections: DashboardDrawerSection[];
  actions: DashboardDrawerAction[];
  onClose: () => void;
  width: 'standard' | 'wide';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  panelClassName: string;
}) {
  const { t } = useDashboardLanguage();
  const panelRef = useRef<HTMLElement>(null);
  const { requestDismiss, confirmingDismiss, keepEditing } = useModalBehaviour(panelRef, onClose);
  const resolvedSize = size || (width === 'wide' ? 'lg' : 'md');

  return (
    <div className="dashboard-drawer" role="dialog" aria-modal="true" aria-label={t(title)}>
      <button type="button" className="dashboard-drawer__backdrop" aria-label={t('Close drawer')} onClick={requestDismiss} />
      <aside ref={panelRef} tabIndex={-1} className={`dashboard-drawer__panel dashboard-drawer__panel--${width} dashboard-drawer__panel--${resolvedSize} ${panelClassName}`.trim()}>
        <header className="dashboard-drawer__header">
          <div>
            {eyebrow && <span className="dashboard-eyebrow">{t(eyebrow)}</span>}
            <h2>{t(title)}</h2>
            {subtitle && <p>{t(subtitle)}</p>}
          </div>
          <button type="button" className="dashboard-icon-button" aria-label={t('Close drawer')} onClick={onClose}>
            <Icon name="x" size={17} />
          </button>
        </header>
        {confirmingDismiss && <DismissConfirm onKeep={keepEditing} onDiscard={onClose} />}

        {children && <div className="dashboard-drawer__body">{children}</div>}

        {sections.map((section) => (
          <section className="dashboard-drawer__section" key={section.title}>
            <h3>{t(section.title)}</h3>
            {section.children}
          </section>
        ))}

        {(footer || actions.length > 0) && (
          <footer className="dashboard-drawer__footer">
            {footer}
            {actions.map((action) => (
              <ActionButton
                key={action.label}
                variant={action.variant || 'secondary'}
                disabled={action.disabled}
                onClick={action.onClick}
              >
                {action.icon && <Icon name={action.icon} size={16} />}
                {t(action.label)}
              </ActionButton>
            ))}
          </footer>
        )}
      </aside>
    </div>
  );
}
