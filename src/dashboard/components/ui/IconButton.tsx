import type { ButtonHTMLAttributes } from 'react';
import Icon from '../../../components/Icon';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> & {
  /** Required: the accessible name (translated). Icon-only controls must say what they do. */
  label: string;
  icon: string;
  size?: number;
  /** Mirror the icon in right-to-left layouts (arrows, chevrons). */
  directional?: boolean;
};

export default function IconButton({ label, icon, size = 18, directional = false, className = '', type = 'button', ...props }: IconButtonProps) {
  const { t } = useDashboardLanguage();
  return (
    <button {...props} type={type} className={`dashboard-icon-button ${className}`.trim()} aria-label={t(label)} title={props.title ?? t(label)}>
      <Icon name={icon} size={size} className={directional ? 'dashboard-icon--directional' : undefined} />
    </button>
  );
}
