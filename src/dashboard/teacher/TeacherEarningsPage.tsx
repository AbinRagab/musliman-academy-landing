import { useEffect, useState } from 'react';
import ActionButton from '../components/ActionButton';
import DashboardPageHeader from '../components/DashboardPageHeader';
import EmptyState from '../components/EmptyState';
import SectionCard from '../components/SectionCard';
import { StatementView } from '../admin/PayrollPage';
import { TeacherMetricsPanel } from '../admin/TeacherProfilePage';
import { getCurrentTeacherId, getTeacherStatement, toAcademyError, type TeacherStatement } from '../services/academyOpsService';
import { monthStart, shiftMonth } from '../services/sessionTime';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';

// The teacher's own hours and pay: read-only, never another teacher's.
export default function TeacherEarningsPage() {
  const { t } = useDashboardLanguage();
  const [teacherId, setTeacherId] = useState<string | null | undefined>(undefined);
  const [month, setMonth] = useState(monthStart());
  const [statement, setStatement] = useState<TeacherStatement | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { getCurrentTeacherId().then(setTeacherId).catch(() => setTeacherId(null)); }, []);
  useEffect(() => {
    if (!teacherId) return;
    getTeacherStatement(teacherId, month).then((value) => { setStatement(value); setError(''); }).catch((loadError) => setError(toAcademyError(loadError).message));
  }, [teacherId, month]);

  if (teacherId === null) return <EmptyState title="Earnings unavailable" description="Your teacher account is not linked to a teacher record yet." />;

  return (
    <div className="dashboard-page academy-page">
      <DashboardPageHeader eyebrow="MY HOURS AND PAY" title="Hours and Earnings" subtitle="Your delivered sessions, payable hours and monthly statement." action={(
        <div className="academy-month-picker">
          <ActionButton variant="ghost" onClick={() => setMonth(shiftMonth(month, -1))}>{t('Previous month')}</ActionButton>
          <strong>{month.slice(0, 7)}</strong>
          <ActionButton variant="ghost" onClick={() => setMonth(shiftMonth(month, 1))}>{t('Next month')}</ActionButton>
        </div>
      )} />
      {teacherId && <SectionCard title="This month"><TeacherMetricsPanel teacherId={teacherId} month={month} /></SectionCard>}
      {error && <div className="dashboard-inline-error">{error}</div>}
      {statement && <SectionCard title="Statement"><StatementView statement={statement} canManage={false} /></SectionCard>}
      <p className="academy-note">{t('Questions about a row? Contact the academy office. Corrections appear as adjustments with a reason.')}</p>
    </div>
  );
}
