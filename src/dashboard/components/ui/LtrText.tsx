import type { ReactNode } from 'react';

/**
 * Phone numbers, email addresses, codes and URLs read left to right in both languages.
 * <bdi dir="ltr"> isolates them, so "+20 100 000 0000" does not become "0000 000 100 20+" in Arabic.
 */
export default function LtrText({ children }: { children: ReactNode }) {
  return <bdi dir="ltr" className="dashboard-ltr">{children}</bdi>;
}
