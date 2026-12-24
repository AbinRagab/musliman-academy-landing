import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import AssignTeacherModal from '../../components/AssignTeacherModal';
import EnrollLearnerModal from '../../components/academy/EnrollLearnerModal';
import DashboardPageHeader from '../../components/DashboardPageHeader';
import KpiCard from '../../components/KpiCard';
import LeadDetailDrawer from '../../components/LeadDetailDrawer';
import LeadKanbanBoard from '../../components/LeadKanbanBoard';
import SectionCard from '../../components/SectionCard';
import Toast, { type ToastMessage } from '../../components/Toast';
import BookingWizard from '../../components/scheduling/BookingWizard';
import { Button, DataState, Pagination } from '../../components/ui';
import { useAuth } from '../../auth/AuthProvider';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { useDashboardKpis } from '../../kpi/useDashboardKpis';
import { fetchLeadSignals, setLeadClassification, type LeadSignal } from '../../services/kpiService';
import { toAcademyError } from '../../services/academyOpsService';
import {
  addLeadNote,
  assignLeadOwner,
  assignLeadTeacher,
  createLead,
  fetchAllLeadsPages,
  fetchLeadActivity,
  fetchLeadById,
  fetchLeadUniqueCounts,
  findContactMatches,
  markLeadDuplicate,
  recordLeadContact,
  unmarkLeadDuplicate,
  type DuplicateCandidate,
  type LeadUniqueCounts,
  scheduleLeadFollowUp,
  updateLead,
  updateLeadStatus,
  type LeadActivity,
  type LeadRecord,
  type LeadStatus,
  type UpdateLeadPayload,
} from '../../services/leadsService';
import AddLeadDialog from './AddLeadDialog';
import AdmissionsToolbar, { type ViewMode } from './AdmissionsToolbar';
import { LinkDuplicateDialog, RecordContactDialog, UnlinkDuplicateDialog } from './ContactDialogs';
import FollowUpDialog from './FollowUpDialog';
import LeadCrmSections from './LeadCrmSections';
import { AssignOwnerDialog, ClassifyDialog, MarkLostDialog } from './LeadDialogs';
import LeadsTable, { type LeadRowActions } from './LeadsTable';
import { exportLeadRows } from './leadExport';
import { EMPTY_FILTERS, filterLeads, pageOf, SORT_OPTIONS, sortLeads, type FollowUpFilter, type LeadListFilters, type SortKey } from './leadList';
import { manualStatusChange, QUEUES, queueOfLead, STATUS_LABELS, type QueueId } from './queues';
import { useAdmissionsData } from './useAdmissionsData';
import { useServerLeadsPage, useServerPipeline } from './useServerLeads';

const PAGE_SIZES = [25, 50, 100];
const VIEW_KEY = 'musliman-leads-view';

function initialFilters(params: URLSearchParams): LeadListFilters {
  const followUp = params.get('followUp');
  return { ...EMPTY_FILTERS, followUp: (['due', 'overdue', 'none'] as FollowUpFilter[]).includes(followUp as FollowUpFilter) ? (followUp as FollowUpFilter) : 'all' };
}

/** Admissions (Phase 4): one page per queue, Student Admissions and Teacher Training Applications (decision D1). */
export default function AdmissionsPage({ queueId }: { queueId: QueueId }) {
  const queue = QUEUES[queueId];
  const { t } = useDashboardLanguage();
  const { role } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // Phase 4D-2: the list is paged on the server when academy_leads_page() exists ('probe' finds out once);
  // otherwise every lead is loaded and paged in the browser as before ('client').
  const [paging, setPaging] = useState<'probe' | 'server' | 'client'>('probe');
  const [listKey, setListKey] = useState(0);
  const data = useAdmissionsData(paging === 'client');
  const { state: kpiState, reload: reloadKpis } = useDashboardKpis();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [filters, setFilters] = useState<LeadListFilters>(() => initialFilters(searchParams));
  const [sort, setSort] = useState<SortKey>('created_desc');
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  const [view, setView] = useState<ViewMode>(() => (typeof window !== 'undefined' && localStorage.getItem(VIEW_KEY) === 'pipeline' ? 'pipeline' : 'table'));
  const [selected, setSelected] = useState<LeadRecord | null>(null);
  const [drawerMode, setDrawerMode] = useState<'view' | 'edit'>('view');
  const [activities, setActivities] = useState<LeadActivity[]>([]);
  const [activitiesError, setActivitiesError] = useState(false);
  const [savingLead, setSavingLead] = useState(false);
  const [deepLinkError, setDeepLinkError] = useState(false);
  const [dialog, setDialog] = useState<null | { kind: 'followUp' | 'owner' | 'teacher' | 'lost' | 'classify' | 'trial' | 'enroll' | 'contact' | 'unlink'; lead: LeadRecord; trialId?: string | null }
    | { kind: 'link'; lead: LeadRecord; primary: DuplicateCandidate }>(null);
  const [crmRefreshKey, setCrmRefreshKey] = useState(0);
  // Phase 4B: unique-lead counts (raw A1/T1 stay as dashboard_kpis returns them). Missing before the migration.
  const [uniqueCounts, setUniqueCounts] = useState<LeadUniqueCounts | null>(null);
  const [selectedTeacherId, setSelectedTeacherId] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [opsRefreshKey, setOpsRefreshKey] = useState(0);
  const canManage = role === 'super_admin' || role === 'admin' || role === 'admissions';
  const canClassify = role === 'super_admin' || role === 'admin';

  useEffect(() => { localStorage.setItem(VIEW_KEY, view); }, [view]);
  useEffect(() => { setPage(1); }, [filters, sort, pageSize, queueId]);
  // Switching tabs starts the other queue with its own filters (statuses differ between queues).
  useEffect(() => { setFilters(initialFilters(searchParams)); setSelected(null); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [queueId]);

  const server = useServerLeadsPage(queueId, filters, sort, page, pageSize, listKey, paging !== 'client');
  const serverBoard = useServerPipeline(queueId, queue.pipeline, filters, listKey, paging === 'server' && view === 'pipeline');
  useEffect(() => {
    if (server.status === 'unavailable') setPaging('client');
    else if (server.status === 'ready' && paging === 'probe') setPaging('server');
  }, [server.status, paging]);
  const serverPage = server.status === 'ready' ? server.page : server.status === 'loading' ? server.previous : undefined;
  const onServer = paging !== 'client';

  // Browser paging (fallback before migration 20261224120000).
  const queueLeads = useMemo(() => data.leads.filter((lead) => queueOfLead(lead) === queueId), [data.leads, queueId]);
  const filtered = useMemo(() => filterLeads(queueLeads, filters, queue), [queueLeads, filters, queue]);
  const sorted = useMemo(() => sortLeads(filtered, sort, queue), [filtered, sort, queue]);
  const clientPage = pageOf(sorted, page, pageSize);

  const pageRows = useMemo(() => (onServer ? serverPage?.rows ?? [] : clientPage.rows), [onServer, serverPage, clientPage.rows]);
  const matchedTotal = onServer ? serverPage?.total ?? 0 : sorted.length;
  const queueTotal = onServer ? serverPage?.queueTotal ?? 0 : queueLeads.length;
  const sources = useMemo(
    () => (onServer ? serverPage?.sources ?? [] : Array.from(new Set(queueLeads.map((lead) => lead.source || 'website'))).sort()),
    [onServer, serverPage, queueLeads],
  );
  const nextSteps = useMemo(() => {
    const rows = onServer ? [...pageRows, ...(serverBoard.status === 'ready' ? serverBoard.leads : [])] : queueLeads;
    return new Map(rows.filter((lead) => lead.next_action).map((lead) => [lead.id, lead.next_action as string]));
  }, [onServer, pageRows, serverBoard, queueLeads]);
  const hiddenDuplicates = useMemo(() => {
    if (onServer) return serverPage?.hiddenDuplicates ?? 0;
    return filters.duplicates === 'hide' ? filterLeads(queueLeads, { ...filters, duplicates: 'show' }, queue).filter((lead) => lead.duplicate_of).length : 0;
  }, [onServer, serverPage, queueLeads, filters, queue]);

  // Contact signals for the leads on screen (server paging loads them per page and board).
  const [pageSignals, setPageSignals] = useState<Map<string, LeadSignal>>(new Map());
  const [pageSignalsError, setPageSignalsError] = useState(false);
  const signalIds = onServer ? [...pageRows, ...(serverBoard.status === 'ready' ? serverBoard.leads : [])].map((lead) => lead.id).sort().join(',') : '';
  useEffect(() => {
    if (!signalIds) { setPageSignals(new Map()); return; }
    let cancelled = false;
    fetchLeadSignals(signalIds.split(','))
      .then((map) => { if (!cancelled) { setPageSignals(map); setPageSignalsError(false); } })
      .catch(() => { if (!cancelled) { setPageSignals(new Map()); setPageSignalsError(true); } });
    return () => { cancelled = true; };
  }, [signalIds]);
  const signals = onServer ? pageSignals : data.signals;
  const signalsError = onServer ? pageSignalsError : data.signalsError;
  useEffect(() => {
    let cancelled = false;
    fetchLeadUniqueCounts().then((counts) => { if (!cancelled) setUniqueCounts(counts); }).catch(() => { if (!cancelled) setUniqueCounts(null); });
    return () => { cancelled = true; };
  }, [kpiState]);

  // ?lead=<id> opens a lead; a lead of the other queue moves to that queue's tab with the same link.
  const requestedLeadId = searchParams.get('lead');
  useEffect(() => {
    if (!requestedLeadId || selected?.id === requestedLeadId) return;
    let cancelled = false;
    setDeepLinkError(false);
    const known = (onServer ? pageRows : data.leads).find((lead) => lead.id === requestedLeadId);
    (known ? Promise.resolve(known) : fetchLeadById(requestedLeadId))
      .then((lead) => {
        if (cancelled) return;
        if (queueOfLead(lead) !== queueId) {
          navigate(`${QUEUES[queueOfLead(lead)].path}?lead=${lead.id}`, { replace: true });
          return;
        }
        void openLead(lead);
      })
      .catch(() => { if (!cancelled) setDeepLinkError(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedLeadId, queueId]);

  async function loadActivity(leadId: string) {
    try {
      setActivities(await fetchLeadActivity(leadId));
      setActivitiesError(false);
    } catch {
      setActivities([]);
      setActivitiesError(true);
    }
  }

  async function openLead(lead: LeadRecord, mode: 'view' | 'edit' = 'view') {
    setSelected(lead);
    setDrawerMode(mode);
    if (searchParams.get('lead') !== lead.id) {
      const next = new URLSearchParams(searchParams);
      next.set('lead', lead.id);
      setSearchParams(next, { replace: true });
    }
    await loadActivity(lead.id);
  }

  function closeLead() {
    setSelected(null);
    const next = new URLSearchParams(searchParams);
    next.delete('lead');
    setSearchParams(next, { replace: true });
  }

  /** After any change: refresh the list and KPIs, and the open lead with its history. */
  async function refresh(leadId?: string) {
    setListKey((key) => key + 1);
    await data.reload();
    reloadKpis();
    setCrmRefreshKey((key) => key + 1);
    if (leadId && selected?.id === leadId) {
      const fresh = await fetchLeadById(leadId).catch(() => null);
      if (fresh) setSelected(fresh);
      await loadActivity(leadId);
    }
  }

  const notify = (message: string, type: ToastMessage['type'] = 'success') => setToast({ type, message: t(message) });

  async function changeStatus(lead: LeadRecord, status: LeadStatus) {
    const allowed = manualStatusChange(lead, status);
    if (!allowed.ok) return notify(allowed.reason, 'error');
    if (status === 'lost') return setDialog({ kind: 'lost', lead });
    try {
      await updateLeadStatus(lead.id, status, lead.status);
      notify(t('Lead moved to {{status}}.', { status: t(STATUS_LABELS[status]) }));
      await refresh(lead.id);
    } catch {
      notify('Could not update lead status. Please try again.', 'error');
    }
  }

  async function saveLead(payload: UpdateLeadPayload) {
    if (!selected) return;
    setSavingLead(true);
    try {
      await updateLead(selected.id, payload);
      setDrawerMode('view');
      notify('Lead updated successfully.');
      if (payload.lead_type && queueOfLead({ lead_type: payload.lead_type }) !== queueId) {
        // The lead moved to the other queue: follow it there.
        navigate(`${QUEUES[queueOfLead({ lead_type: payload.lead_type })].path}?lead=${selected.id}`);
        return;
      }
      await refresh(selected.id);
    } catch {
      notify('Lead could not be updated.', 'error');
    } finally {
      setSavingLead(false);
    }
  }

  const rowActions: LeadRowActions = {
    open: (lead, mode) => void openLead(lead, mode),
    setStatus: (lead, status) => void changeStatus(lead, status),
    assignOwner: (lead) => setDialog({ kind: 'owner', lead }),
    assignTeacher: (lead) => { setSelectedTeacherId(lead.assigned_teacher_id || data.teachers[0]?.id || ''); setDialog({ kind: 'teacher', lead }); },
    bookTrial: (lead) => setDialog({ kind: 'trial', lead }),
    followUp: (lead) => setDialog({ kind: 'followUp', lead }),
    recordContact: canManage ? (lead) => setDialog({ kind: 'contact', lead }) : undefined,
    markLost: (lead) => setDialog({ kind: 'lost', lead }),
    enroll: (lead) => setDialog({ kind: 'enroll', lead }),
    classify: canClassify ? (lead) => setDialog({ kind: 'classify', lead }) : undefined,
  };

  const closeDialog = () => setDialog(null);
  // D2: A1/T1 stay raw submissions; when confirmed duplicates are linked, the card says how many it includes.
  const kpiPeriodLabel = (id: string) => {
    const linked = id === 'A1' ? uniqueCounts?.A1_linked_duplicates : id === 'T1' ? uniqueCounts?.T1_linked_duplicates : 0;
    return linked ? `${t('This month (Cairo)')} · ${t('Includes {{count}} linked duplicates', { count: linked })}` : t('This month (Cairo)');
  };
  const listLoading = onServer ? server.status === 'loading' && !serverPage : data.status === 'loading';
  const listError = data.status === 'error' || (onServer && server.status === 'error');
  const status = listError ? 'error' : listLoading || data.status === 'loading' ? 'loading' : matchedTotal === 0 ? 'empty' : 'ready';
  const filteredOut = queueTotal - matchedTotal;
  const [exporting, setExporting] = useState(false);
  async function exportList() {
    if (!onServer) return exportLeadRows(sorted, queue.id);
    setExporting(true);
    try {
      exportLeadRows(await fetchAllLeadsPages({ queue: queueId, filters: { ...filters }, sort }), queue.id);
    } catch {
      notify('Leads could not be exported. Please try again.', 'error');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="dashboard-page dashboard-page--leads">
      <Toast toast={toast} onClose={() => setToast(null)} />
      <DashboardPageHeader
        title={queue.label}
        subtitle={queue.id === 'training'
          ? 'Review teacher training applications, contact applicants and record the next step.'
          : 'Contact new families, book trials and enrol learners, with a clear next step for every open lead.'}
        action={
          <div className="dashboard-page-actions">
            {canManage && <Button variant="copper" iconStart="plus" onClick={() => setAddOpen(true)}>{t('Add Lead')}</Button>}
            <Button variant="secondary" iconStart="download" disabled={!matchedTotal || exporting} onClick={() => void exportList()}>{t('Export Leads')}</Button>
            <Button variant="secondary" iconStart="refresh" onClick={() => void refresh()}>{t('Refresh')}</Button>
          </div>
        }
      />

      <div className="dashboard-stats-grid dashboard-stats-grid--leads">
        {queue.kpis.map((id) => <KpiCard key={id} id={id} state={kpiState} onRetry={reloadKpis} periodLabel={kpiPeriodLabel(id)} />)}
      </div>

      {deepLinkError && (
        <div className="dashboard-data-error" role="alert">
          <strong>{t("Couldn't load this lead")}</strong>
          <p>{t('The link may be out of date, or you may not have access to this record.')}</p>
          <Button variant="secondary" size="sm" iconStart="refresh" onClick={() => { setDeepLinkError(false); const id = requestedLeadId; if (id) fetchLeadById(id).then((lead) => openLead(lead)).catch(() => setDeepLinkError(true)); }}>{t('Retry')}</Button>
        </div>
      )}

      <SectionCard className="dashboard-card--lead-workspace">
        <AdmissionsToolbar queue={queue} filters={filters} onChange={setFilters} sources={sources} owners={data.owners} teachers={data.teachers} view={view} onViewChange={setView} />
        {signalsError && <p className="dashboard-list-note" role="status">{t('Duplicate and trial indicators could not be loaded. The lead list is complete.')}</p>}
        <DataState
          status={status}
          subject="leads"
          error={t('Live leads could not be loaded. No lead records are displayed.')}
          onRetry={() => { setListKey((key) => key + 1); void data.reload(); }}
          emptyTitle={queueTotal ? 'No leads match these filters' : queue.id === 'training' ? 'No applications yet' : 'No leads yet'}
          emptyDescription={queueTotal ? t('{{count}} leads are hidden by the filters.', { count: filteredOut }) : 'New website form submissions and manually added leads will appear here.'}
          emptyAction={queueTotal ? <Button variant="secondary" size="sm" onClick={() => setFilters(EMPTY_FILTERS)}>{t('Clear filters')}</Button> : undefined}
          skeletonRows={7}
        >
          <div className="admissions-toolbar__row">
            <p className="admissions-toolbar__summary" aria-live="polite">
              <strong>{t('{{count}} leads', { count: matchedTotal })}</strong>
              {filteredOut - hiddenDuplicates > 0 && <span>{t('{{count}} more hidden by filters', { count: filteredOut - hiddenDuplicates })}</span>}
              {hiddenDuplicates > 0 && (
                <span>
                  {t('{{count}} linked duplicates hidden', { count: hiddenDuplicates })}{' '}
                  <Button variant="ghost" size="sm" onClick={() => setFilters({ ...filters, duplicates: 'show' })}>{t('Show linked duplicates')}</Button>
                </span>
              )}
              {onServer && server.status === 'loading' && serverPage && <span className="dashboard-loading" role="status">{t('Updating…')}</span>}
              {filters.duplicates === 'show' && <Button variant="ghost" size="sm" onClick={() => setFilters({ ...filters, duplicates: 'hide' })}>{t('Hide linked duplicates')}</Button>}
            </p>
            {view === 'table' && (
              <div className="admissions-list-controls">
                <label>
                  {t('Sort')}
                  <select value={sort} onChange={(event) => setSort(event.target.value as SortKey)}>
                    {SORT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{t(option.label)}</option>)}
                  </select>
                </label>
                <label>
                  {t('Rows')}
                  <select value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
                    {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
                  </select>
                </label>
              </div>
            )}
          </div>
          {view === 'pipeline' ? (
            onServer && serverBoard.status !== 'ready' ? (
              serverBoard.status === 'error'
                ? <div className="dashboard-data-error" role="alert"><strong>{t("Couldn't load the pipeline")}</strong><p>{t('No lead records are displayed.')}</p><Button variant="secondary" size="sm" iconStart="refresh" onClick={() => setListKey((key) => key + 1)}>{t('Retry')}</Button></div>
                : <p className="dashboard-list-note dashboard-loading" role="status">{t('Loading pipeline…')}</p>
            ) : (
            <LeadKanbanBoard
              statuses={queue.pipeline}
              leads={onServer && serverBoard.status === 'ready' ? serverBoard.leads : sorted}
              totals={onServer && serverBoard.status === 'ready' ? serverBoard.totals : undefined}
              signals={signals}
              canDrag={canManage}
              onMoveLead={(lead, next) => changeStatus(lead, next)}
              onOpenLead={(lead) => void openLead(lead)}
              onQuickStatus={(lead) => void changeStatus(lead, lead.status === 'new' ? 'contacted' : 'follow_up_later')}
            />
            )
          ) : (
            <>
              <LeadsTable queue={queue} rows={pageRows} signals={signals} nextSteps={nextSteps} actions={rowActions} />
              <Pagination page={onServer ? page : clientPage.page} pageSize={pageSize} total={matchedTotal} onPageChange={setPage} label="Leads pages" />
            </>
          )}
        </DataState>
      </SectionCard>

      {selected && (
        <LeadDetailDrawer
          lead={selected}
          activities={activities}
          activitiesError={activitiesError}
          mode={drawerMode}
          owners={data.owners}
          teachers={data.teachers}
          saving={savingLead}
          onClose={closeLead}
          onEdit={canManage ? () => setDrawerMode('edit') : undefined}
          onSave={saveLead}
          onAddFollowUp={() => setDialog({ kind: 'followUp', lead: selected })}
          onAssignOwner={() => setDialog({ kind: 'owner', lead: selected })}
          onAssignTeacher={() => rowActions.assignTeacher(selected)}
          onScheduleTrial={() => setDialog({ kind: 'trial', lead: selected })}
          onAddNote={async (note) => { await addLeadNote(selected.id, note); notify('Lead note added.'); await refresh(selected.id); }}
          onMarkLost={() => setDialog({ kind: 'lost', lead: selected })}
          onConvert={(trialId) => setDialog({ kind: 'enroll', lead: selected, trialId: trialId || null })}
          onRecordContact={canManage ? () => setDialog({ kind: 'contact', lead: selected }) : undefined}
          crmSections={(
            <LeadCrmSections
              lead={selected}
              refreshKey={crmRefreshKey}
              canManage={canManage}
              onLinkDuplicate={(primary) => setDialog({ kind: 'link', lead: selected, primary })}
              onUnlinkDuplicate={() => setDialog({ kind: 'unlink', lead: selected })}
              onOpenLead={(id) => { fetchLeadById(id).then((lead) => navigate(`${QUEUES[queueOfLead(lead)].path}?lead=${lead.id}`)).catch(() => notify("Couldn't load this lead", 'error')); }}
            />
          )}
          onStageChange={canManage ? async (next) => { await updateLeadStatus(selected.id, next, selected.status); notify(t('Lead moved to {{status}}.', { status: t(STATUS_LABELS[next]) })); await refresh(selected.id); } : undefined}
          opsRefreshKey={opsRefreshKey}
          onNotify={(message, type = 'info') => setToast({ type, message })}
        />
      )}

      {dialog?.kind === 'contact' && (
        <RecordContactDialog lead={dialog.lead} onClose={closeDialog} onSave={async (input) => {
          await recordLeadContact(input);
          closeDialog();
          notify('Contact recorded.');
          await refresh(dialog.lead.id);
        }} />
      )}
      {dialog?.kind === 'link' && (
        <LinkDuplicateDialog lead={dialog.lead} primary={dialog.primary} onClose={closeDialog} onSave={async (reason) => {
          await markLeadDuplicate(dialog.lead.id, dialog.primary.lead_id, reason);
          closeDialog();
          notify('Linked as a duplicate. Both records are kept.');
          await refresh(dialog.lead.id);
        }} />
      )}
      {dialog?.kind === 'unlink' && (
        <UnlinkDuplicateDialog lead={dialog.lead} onClose={closeDialog} onSave={async (reason) => {
          await unmarkLeadDuplicate(dialog.lead.id, reason);
          closeDialog();
          notify('Duplicate link removed.');
          await refresh(dialog.lead.id);
        }} />
      )}
      {dialog?.kind === 'followUp' && (
        <FollowUpDialog lead={dialog.lead} onClose={closeDialog} onSave={async (at, step) => {
          await scheduleLeadFollowUp(dialog.lead.id, at, step);
          closeDialog();
          notify('Follow-up scheduled.');
          await refresh(dialog.lead.id);
        }} />
      )}
      {dialog?.kind === 'owner' && (
        <AssignOwnerDialog lead={dialog.lead} owners={data.owners} onClose={closeDialog} onSave={async (ownerId) => {
          await assignLeadOwner(dialog.lead.id, ownerId);
          closeDialog();
          notify(queue.id === 'training' ? 'Reviewer assigned.' : 'Owner assigned.');
          await refresh(dialog.lead.id);
        }} />
      )}
      {dialog?.kind === 'teacher' && (
        <AssignTeacherModal
          lead={dialog.lead}
          teachers={data.teachers}
          selectedTeacherId={selectedTeacherId}
          onSelectTeacher={setSelectedTeacherId}
          onClose={closeDialog}
          onSave={async () => {
            await assignLeadTeacher(dialog.lead.id, selectedTeacherId);
            closeDialog();
            notify('Teacher assigned.');
            await refresh(dialog.lead.id);
          }}
        />
      )}
      {dialog?.kind === 'lost' && (
        <MarkLostDialog lead={dialog.lead} onClose={closeDialog} onSave={async (reason) => {
          await updateLead(dialog.lead.id, { status: 'lost', lost_reason: reason });
          closeDialog();
          notify('Lead marked lost.');
          await refresh(dialog.lead.id);
        }} />
      )}
      {dialog?.kind === 'classify' && (
        <ClassifyDialog lead={dialog.lead} onClose={closeDialog} onSave={async (reason) => {
          try {
            await setLeadClassification(dialog.lead.id, !dialog.lead.is_internal, reason);
          } catch (error) {
            throw new Error(toAcademyError(error).message);
          }
          closeDialog();
          notify(dialog.lead.is_internal ? 'Lead marked as a regular lead.' : 'Lead marked as Internal/Test.');
          await refresh(dialog.lead.id);
        }} />
      )}
      {dialog?.kind === 'trial' && (
        <BookingWizard
          mode="trial"
          leadId={dialog.lead.id}
          onClose={() => { closeDialog(); setOpsRefreshKey((key) => key + 1); void refresh(dialog.lead.id); }}
          onDone={async (result) => {
            closeDialog();
            notify(result.created ? 'Free trial booked.' : 'This booking already exists. Nothing was duplicated.');
            setOpsRefreshKey((key) => key + 1);
            await refresh(dialog.lead.id);
          }}
        />
      )}
      {dialog?.kind === 'enroll' && (
        <EnrollLearnerModal
          lead={dialog.lead}
          trialId={dialog.trialId ?? null}
          onClose={closeDialog}
          onEnrolled={async (result) => {
            notify(result.created ? 'Learner enrolled.' : 'This lead is already enrolled. No second student record was created.');
            setOpsRefreshKey((key) => key + 1);
            await refresh(dialog.lead.id);
          }}
        />
      )}
      {addOpen && (
        <AddLeadDialog
          queue={queueId}
          leads={data.leads}
          lookupMatches={onServer ? findContactMatches : undefined}
          owners={data.owners}
          onClose={() => setAddOpen(false)}
          onOpenLead={(lead) => { setAddOpen(false); navigate(`${QUEUES[queueOfLead(lead)].path}?lead=${lead.id}`); }}
          onCreate={async (payload) => {
            const created = await createLead(payload);
            setAddOpen(false);
            notify('Lead added successfully.');
            setListKey((key) => key + 1);
            await data.reload();
            reloadKpis();
            navigate(`${QUEUES[queueOfLead(created)].path}?lead=${created.id}`);
          }}
        />
      )}
    </div>
  );
}
