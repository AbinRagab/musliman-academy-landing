import type { ReactNode } from 'react';
import type { StatusTone } from '../../types';

/**
 * Status colours have one meaning each:
 * danger = overdue or failed, warning = needs action soon, success = done,
 * info = a neutral state in progress, neutral = everything else.
 */
export type BadgeTone = StatusTone | 'brand';

export default function Badge({ tone = 'neutral', children, className = '' }: { tone?: BadgeTone; children: ReactNode; className?: string }) {
  return <span className={`dashboard-status dashboard-status--${tone} ${className}`.trim()}>{children}</span>;
}
