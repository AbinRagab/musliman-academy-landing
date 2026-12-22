import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import Button from './Button';

type PaginationProps = {
  /** 1-based page number. */
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (page: number) => void;
  /** Accessible name of the navigation, e.g. "Leads pages". */
  label?: string;
};

/** "1–25 of 37" with Previous / Next. Works for client or server paging (the caller owns the data). */
export default function Pagination({ page, pageSize, total, onPageChange, label = 'Pages' }: PaginationProps) {
  const { t } = useDashboardLanguage();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const from = total === 0 ? 0 : (current - 1) * pageSize + 1;
  const to = Math.min(total, current * pageSize);
  return (
    <nav className="dashboard-pagination" aria-label={t(label)}>
      <span className="dashboard-pagination__range" aria-live="polite">
        {t('{{from}}–{{to}} of {{total}}', { from, to, total })}
      </span>
      <div className="dashboard-pagination__buttons">
        <Button variant="secondary" size="sm" iconStart="chevronLeft" disabled={current <= 1} onClick={() => onPageChange(current - 1)} className="dashboard-pagination__prev">
          {t('Previous')}
        </Button>
        <Button variant="secondary" size="sm" iconEnd="chevronRight" disabled={current >= pages} onClick={() => onPageChange(current + 1)}>
          {t('Next')}
        </Button>
      </div>
    </nav>
  );
}
