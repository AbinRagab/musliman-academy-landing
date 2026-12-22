import type { ButtonHTMLAttributes, MouseEvent, ReactNode } from 'react';
import Icon from '../../../components/Icon';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';

/** Arrows and chevrons point the reading direction, so they mirror in Arabic. */
const directionalIcon = (name: string) => /^(chevron|arrow)(Left|Right)/.test(name);
const iconClass = (name: string) => (directionalIcon(name) ? 'dashboard-icon--directional' : undefined);

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'copper';
export type ButtonSize = 'sm' | 'md';

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  children: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner, sets aria-busy and ignores further clicks until it is false again. */
  loading?: boolean;
  /** Icon before the label (after it in RTL reading order, automatically). */
  iconStart?: string;
  iconEnd?: string;
};

/**
 * The dashboard button. One primary button per region; secondary and ghost for the rest;
 * danger only for destructive actions. String children are translated.
 */
export default function Button({
  children,
  variant = 'primary',
  size = 'md',
  loading = false,
  iconStart,
  iconEnd,
  className = '',
  type = 'button',
  disabled,
  onClick,
  ...props
}: ButtonProps) {
  const { t } = useDashboardLanguage();
  const label = typeof children === 'string' ? t(children) : children;
  const classes = ['dashboard-action', `dashboard-action--${variant}`, size === 'sm' ? 'dashboard-action--sm' : '', loading ? 'is-loading' : '', className]
    .filter(Boolean)
    .join(' ');

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (loading) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };

  return (
    <button
      {...props}
      type={type}
      className={classes}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={handleClick}
    >
      {loading ? <span className="dashboard-action__spinner" aria-hidden="true" /> : iconStart && <Icon name={iconStart} size={16} className={iconClass(iconStart)} />}
      {label}
      {!loading && iconEnd && <Icon name={iconEnd} size={16} className={iconClass(iconEnd)} />}
    </button>
  );
}
