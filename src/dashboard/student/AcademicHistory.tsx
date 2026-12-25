// Phase 5E: complete academic history on the student record. Each list is paged on the server with the exact
// total ("1–25 of 132"); the Overview tab shows every kind merged newest first with "Show more" until the
// first record. Read-only: editing workflows belong to Phase 6.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import DataTable, { type DataTableColumn } from '../components/DataTable';
import { Button, DataState, Pagination } from '../components/ui';
import { formatDate, formatDateTime } from '../i18n/format';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import {
  createTimeline,
  fetchAcademicPage,
  fetchAcademicSummary,
  type AcademicAttendance,
  type AcademicClass,
  type AcademicEvaluation,
  type AcademicHomework,
  type AcademicKind,
  type AcademicSummary,
  type TimelineEntry,
} from '../services/studentAcademicHistoryService';

export type AcademicView = 'timeline' | AcademicKind;
const PAGE_SIZE = 25;

const KIND_LABEL: Record<AcademicKind, string> = { classes: 'Classes', attendance: 'Attendance', homework: 'Homework', evaluations: 'Evaluations' };
const KIND_SUBJECT: Record<AcademicKind, string> = { classes: 'classes', attendance: 'attendance records', homework: 'homework', evaluations: 'evaluations' };
const KIND_EMPTY: Record<AcademicKind, string> = { classes: 'No classes yet', attendance: 'No attendance records yet', homework: 'No homework yet', evaluations: 'No evaluations yet' };
const KIND_PAGES: Record<AcademicKind, string> = { classes: 'Classes pages', attendance: 'Attendance pages', homework: 'Homework pages', evaluations: 'Evaluations pages' };

function ratingText(row: AcademicEvaluation) {
  return [row.recitation_rating, row.tajweed_rating, row.understanding_rating, row.behavior_rating].map((value) => (value ? String(value) : '–')).join(' / ');
}

function useDate() {
  const { language } = useDashboardLanguage();
  return {
    day: (value: string | null | undefined) => (value ? formatDate(value.length === 10 ? `${value}T12:00:00` : value, undefined, language) : '—'),
    moment: (value: string | null | undefined) => (value ? formatDateTime(value, undefined, language) : '—'),
  };
}

function KindList({ kind, studentId, total }: { kind: AcademicKind; studentId: string; total: number | null }) {
  const { t } = useDashboardLanguage();
  const date = useDate();
  const [page, setPage] = useState(1);
  const [state, setState] = useState<{ status: 'loading' | 'error' | 'ready'; total: number; rows: unknown[] }>({ status: 'loading', total: 0, rows: [] });
  const [retry, setRetry] = useState(0);
  const request = useRef(0);

  // A different list starts on page 1 with no rows from the previous list on screen.
  useEffect(() => { setPage(1); setState({ status: 'loading', total: 0, rows: [] }); }, [kind, studentId]);
  useEffect(() => {
    const id = ++request.current;
    setState((current) => ({ ...current, status: 'loading' }));
    fetchAcademicPage(kind, studentId, PAGE_SIZE, (page - 1) * PAGE_SIZE)
      .then((result) => { if (id === request.current) setState({ status: 'ready', total: result.total, rows: result.rows }); })
      .catch(() => { if (id === request.current) setState((current) => ({ ...current, status: 'error' })); });
  }, [kind, studentId, page, retry]);

  const columns = useMemo(() => {
    const status = (value: string | null) => <StatusBadge label={value || '-'} />;
    if (kind === 'classes') return [
      { header: 'Date', accessor: (row: AcademicClass) => <>{date.day(row.class_date)}{row.start_time ? ` · ${row.start_time.slice(0, 5)}` : ''}</> },
      { header: 'Type', accessor: (row: AcademicClass) => t(row.session_type === 'trial' ? 'Trial' : 'Class') },
      { header: 'Lesson', accessor: (row: AcademicClass) => <bdi>{row.lesson_title || row.lesson_covered || t('No lesson report yet')}</bdi> },
      { header: 'Status', accessor: (row: AcademicClass) => status(row.status) },
    ] as Array<DataTableColumn<AcademicClass>>;
    if (kind === 'attendance') return [
      { header: 'Class date', accessor: (row: AcademicAttendance) => date.day(row.classDate || row.marked_at) },
      { header: 'Marked', accessor: (row: AcademicAttendance) => date.moment(row.marked_at) },
      { header: 'Note', accessor: (row: AcademicAttendance) => <bdi>{row.notes || t('No note')}</bdi> },
      { header: 'Status', accessor: (row: AcademicAttendance) => status(row.status) },
    ] as Array<DataTableColumn<AcademicAttendance>>;
    if (kind === 'homework') return [
      { header: 'Assigned', accessor: (row: AcademicHomework) => date.day(row.created_at) },
      { header: 'Homework', accessor: (row: AcademicHomework) => <bdi>{row.title || t('Untitled homework')}</bdi> },
      { header: 'Due', accessor: (row: AcademicHomework) => date.moment(row.due_at) },
      { header: 'Status', accessor: (row: AcademicHomework) => status(row.status) },
    ] as Array<DataTableColumn<AcademicHomework>>;
    return [
      { header: 'Date', accessor: (row: AcademicEvaluation) => date.day(row.created_at) },
      { header: 'Recitation / Tajweed / Understanding / Behaviour', accessor: (row: AcademicEvaluation) => <span dir="ltr">{ratingText(row)}</span> },
      { header: 'Progress feedback', accessor: (row: AcademicEvaluation) => <bdi>{row.progress_feedback || t('No feedback recorded')}</bdi> },
    ] as Array<DataTableColumn<AcademicEvaluation>>;
  }, [kind, date, t]);

  const shownTotal = state.status === 'ready' ? state.total : total ?? 0;
  return (
    <DataState
      status={state.status === 'loading' && !state.rows.length ? 'loading' : state.status === 'error' && !state.rows.length ? 'error' : shownTotal === 0 ? 'empty' : 'ready'}
      subject={KIND_SUBJECT[kind]}
      onRetry={() => setRetry((value) => value + 1)}
      emptyTitle={KIND_EMPTY[kind]}
      skeletonRows={4}
    >
      {state.status === 'error' && <p className="dashboard-inline-error" role="alert">{t('This page could not be loaded. Showing the last loaded page.')}</p>}
      <DataTable columns={columns as Array<DataTableColumn<any>>} rows={state.rows} getRowKey={(row) => String((row as { id: string }).id)} />
      <Pagination page={page} pageSize={PAGE_SIZE} total={shownTotal} onPageChange={setPage} label={KIND_PAGES[kind]} />
    </DataState>
  );
}

function timelineText(entry: TimelineEntry, t: (text: string, params?: Record<string, string | number>) => string) {
  switch (entry.kind) {
    case 'classes': return { title: entry.row.session_type === 'trial' ? t('Trial') : t('Class'), detail: entry.row.lesson_title || entry.row.lesson_covered || '', status: entry.row.status };
    case 'attendance': return { title: t('Attendance'), detail: entry.row.notes || '', status: entry.row.status };
    case 'homework': return { title: t('Homework'), detail: entry.row.title || '', status: entry.row.status };
    default: return { title: t('Evaluation'), detail: entry.row.progress_feedback || ratingText(entry.row), status: null };
  }
}

function Timeline({ studentId }: { studentId: string }) {
  const { t } = useDashboardLanguage();
  const date = useDate();
  const timelineRef = useRef<ReturnType<typeof createTimeline> | null>(null);
  const [entries, setEntries] = useState<TimelineEntry[]>([]);
  const [progress, setProgress] = useState({ total: 0, done: false });
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');

  const load = useCallback((timeline: ReturnType<typeof createTimeline>) => {
    setStatus('loading');
    timeline.next(PAGE_SIZE)
      .then((next) => {
        if (timelineRef.current !== timeline) return;
        setEntries((current) => [...current, ...next]);
        setProgress({ total: timeline.total, done: timeline.done });
        setStatus('ready');
      })
      .catch(() => { if (timelineRef.current === timeline) setStatus('error'); });
  }, []);
  // Each mount (and each student) gets its own timeline, so a re-run effect never shows records twice.
  useEffect(() => {
    const timeline = createTimeline(studentId);
    timelineRef.current = timeline;
    setEntries([]);
    load(timeline);
    return () => { if (timelineRef.current === timeline) timelineRef.current = null; };
  }, [studentId, load]);
  const more = () => { if (timelineRef.current) load(timelineRef.current); };

  if (status === 'loading' && !entries.length) return <DataState status="loading" skeletonRows={4} />;
  if (status === 'error' && !entries.length) return <DataState status="error" subject="academic history" onRetry={more} />;
  if (!entries.length) return <DataState status="empty" emptyTitle="No academic records yet" emptyDescription="Classes, attendance, homework and evaluations will appear here." />;

  return (
    <>
      <ol className="academic-timeline">
        {entries.map((entry) => {
          const text = timelineText(entry, t);
          return (
            <li key={`${entry.kind}-${entry.row.id}`} className={`academic-timeline__item academic-timeline__item--${entry.kind}`}>
              <time>{entry.kind === 'classes' ? date.day((entry.row as AcademicClass).class_date) : date.moment(entry.at)}</time>
              <strong>{text.title}</strong>
              {text.detail && <bdi>{text.detail}</bdi>}
              {text.status && <StatusBadge label={text.status} />}
            </li>
          );
        })}
      </ol>
      <div className="academic-timeline__more">
        <span aria-live="polite">{t('Showing {{shown}} of {{total}} records', { shown: entries.length, total: progress.total })}</span>
        {!progress.done && <Button variant="secondary" size="sm" disabled={status === 'loading'} onClick={more}>{t(status === 'loading' ? 'Loading…' : 'Show more')}</Button>}
        {status === 'error' && <span className="dashboard-inline-error" role="alert">{t('More records could not be loaded.')} <Button variant="ghost" size="sm" onClick={more}>{t('Retry')}</Button></span>}
      </div>
    </>
  );
}

export default function AcademicHistory({ studentId, view }: { studentId: string; view: AcademicView }) {
  const { t } = useDashboardLanguage();
  const [summary, setSummary] = useState<AcademicSummary | null>(null);
  const [summaryError, setSummaryError] = useState(false);

  useEffect(() => {
    setSummary(null);
    setSummaryError(false);
    fetchAcademicSummary(studentId).then(setSummary).catch(() => setSummaryError(true));
  }, [studentId]);

  const totals = summary?.totals;
  return (
    <SectionCard
      className="academic-history"
      title={view === 'timeline' ? 'Academic history' : KIND_LABEL[view]}
      subtitle={view === 'timeline' ? 'Every class, attendance record, homework and evaluation, newest first.' : 'Complete history, newest first.'}
    >
      <p className="academic-history__totals" aria-live="polite">
        {totals
          ? [t('{{count}} classes', { count: totals.classes }), t('{{count}} attendance records', { count: totals.attendance }), t('{{count}} homework items', { count: totals.homework }), t('{{count}} evaluations', { count: totals.evaluations })].join(' · ')
          : summaryError ? t('Totals could not be loaded.') : t('Loading totals…')}
      </p>
      {view === 'timeline' ? <Timeline studentId={studentId} /> : <KindList kind={view} studentId={studentId} total={totals ? totals[view] : null} />}
    </SectionCard>
  );
}
