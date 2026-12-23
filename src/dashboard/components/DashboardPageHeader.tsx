import type { ReactNode } from 'react';
import PageHeader from './ui/PageHeader';

/** Kept for existing call sites; new code uses ui/PageHeader. Eyebrow and subtitle are optional. */
export default function DashboardPageHeader({
  eyebrow,
  title,
  subtitle,
  action,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return <PageHeader eyebrow={eyebrow} title={title} subtitle={subtitle} actions={action} />;
}
