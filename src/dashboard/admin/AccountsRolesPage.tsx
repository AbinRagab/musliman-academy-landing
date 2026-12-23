import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '../../components/Icon';
import { supabase } from '../../lib/supabaseClient';
import { accountsRoles, type AuthRole } from '../auth/AuthProvider';
import { useAuth } from '../auth/AuthProvider';
import AccessDeniedPage from '../auth/pages/AccessDeniedPage';
import ActionButton from '../components/ActionButton';
import DashboardActionMenu from '../components/DashboardActionMenu';
import DashboardSkeleton from '../components/DashboardSkeleton';
import DataTable, { type DataTableColumn } from '../components/DataTable';
import EmptyState from '../components/EmptyState';
import RoleBadge from '../components/RoleBadge';
import SectionCard from '../components/SectionCard';
import StatCard from '../components/StatCard';
import StatusBadge from '../components/StatusBadge';
import Toast, { type ToastMessage } from '../components/Toast';
import { DashboardText, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import {
  createUserAccount,
  fetchProfiles,
  updateUserRole,
  updateUserStatus,
  type AccountStatus,
  type CreateAccountPayload,
  type ProfileRow,
} from '../services/accountsService';
import { ACCOUNT_REASON_MIN_LENGTH, isMeaningfulAccountReason } from '../services/accountReason';
import LtrText from '../components/ui/LtrText';

type PermissionRow = {
  permission: string;
  superAdmin: boolean;
  admin: boolean;
  teacher: boolean;
  student: boolean;
};
type FormState = {
  full_name: string;
  email: string;
  phone: string;
  password: string;
  role: CreateAccountPayload['role'];
  status: CreateAccountPayload['status'];
};

const createRoleOptions: Array<{ value: CreateAccountPayload['role']; label: string }> = [
  { value: 'admin', label: 'Admin' },
  { value: 'admissions', label: 'Admissions' },
  { value: 'academic_manager', label: 'Academic Manager' },
  { value: 'teacher', label: 'Teacher' },
  { value: 'student', label: 'Student' },
  { value: 'finance', label: 'Finance' },
  { value: 'viewer', label: 'Viewer' },
];

const filterRoleOptions: Array<{ value: AuthRole | 'all'; label: string }> = [
  { value: 'all', label: 'All roles' },
  { value: 'super_admin', label: 'Super Admin' },
  ...createRoleOptions,
];

const permissionsMatrix: PermissionRow[] = [];
const permissionToggles: string[] = [];

const initialFormState: FormState = {
  full_name: '',
  email: '',
  phone: '',
  password: '',
  role: 'teacher',
  status: 'active',
};

function PermissionMark({ enabled }: { enabled: boolean }) {
  const { t } = useDashboardLanguage();
  return <span className={`dashboard-permission-mark ${enabled ? 'is-enabled' : ''}`}>{t(enabled ? 'Yes' : 'No')}</span>;
}

function getStatusTone(status: string) {
  if (status === 'active') {
    return 'success' as const;
  }

  if (status === 'pending') {
    return 'warning' as const;
  }

  if (status === 'inactive') {
    return 'neutral' as const;
  }

  return 'danger' as const;
}

function formatRole(role: string) {
  return role
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function formatDate(value: string | undefined, locale: string) {
  if (!value) {
    return '-';
  }

  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(value));
}

function AccountCell({ primary, secondary, ltr }: { primary: string; secondary?: string | null; ltr?: 'primary' | 'secondary' }) {
  return (
    <div className="account-table-cell">
      <strong>{ltr === 'primary' ? <LtrText>{primary}</LtrText> : primary}</strong>
      {secondary && <span title={secondary}>{ltr === 'secondary' ? <LtrText>{secondary}</LtrText> : secondary}</span>}
    </div>
  );
}

function getPermissionSummary(role: AuthRole) {
  if (role === 'super_admin') {
    return 'All Access';
  }

  if (role === 'admin') {
    return 'Admin Access';
  }

  if (role === 'teacher') {
    return '4 permissions';
  }

  if (role === 'student') {
    return 'Student Portal';
  }

  if (role === 'finance') {
    return 'Payments + reports';
  }

  if (role === 'viewer') {
    return 'Read only';
  }

  return 'Limited';
}

function AccountActionsMenu({
  profile,
  onView,
  onChangeRole,
  onToggleStatus,
  onResetPassword,
}: {
  profile: ProfileRow;
  onView: () => void;
  onChangeRole: () => void;
  onToggleStatus: () => void;
  onResetPassword: () => void;
}) {
  const { t } = useDashboardLanguage();

  return (
    <DashboardActionMenu
      label={t('Actions for {{name}}', { name: profile.full_name })}
      primaryAction={{ label: 'View Profile', onClick: onView }}
      actions={[
        { label: 'Change Role', onClick: onChangeRole, disabled: profile.role === 'super_admin' },
        { label: profile.status === 'active' ? 'Deactivate' : 'Activate', onClick: onToggleStatus },
        { label: 'Reset Password', onClick: onResetPassword },
      ]}
    />
  );
}

const permissionColumns: Array<DataTableColumn<PermissionRow>> = [
  { header: 'Permissions', accessor: 'permission' },
  { header: 'Super Admin', accessor: (row) => <PermissionMark enabled={row.superAdmin} /> },
  { header: 'Admin', accessor: (row) => <PermissionMark enabled={row.admin} /> },
  { header: 'Teacher', accessor: (row) => <PermissionMark enabled={row.teacher} /> },
  { header: 'Student', accessor: (row) => <PermissionMark enabled={row.student} /> },
];

export default function AccountsRolesPage() {
  const { role: currentRole } = useAuth();
  const { language, t } = useDashboardLanguage();
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState<FormState>(initialFormState);
  const navigate = useNavigate();
  // Teachers need programs, teaching languages and hours as well: same onboarding flow as Add Teacher.
  const isTeacher = form.role === 'teacher';
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof FormState, string>>>({});
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<AuthRole | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<AccountStatus | 'all'>('all');
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [viewProfile, setViewProfile] = useState<ProfileRow | null>(null);
  const [roleProfile, setRoleProfile] = useState<ProfileRow | null>(null);
  const [selectedRole, setSelectedRole] = useState<CreateAccountPayload['role']>('teacher');
  // Role and status changes need a reason, recorded in the account security log.
  const [statusProfile, setStatusProfile] = useState<ProfileRow | null>(null);
  const [changeReason, setChangeReason] = useState('');
  const [reasonError, setReasonError] = useState('');
  const [savingAccess, setSavingAccess] = useState(false);
  const [createDrawerOpen, setCreateDrawerOpen] = useState(false);

  async function loadProfiles() {
    setLoading(true);
    setError('');

    try {
      const rows = await fetchProfiles();
      setProfiles(rows);
    } catch (profilesError) {
      setError(profilesError instanceof Error ? profilesError.message : t('Unable to load profiles.'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadProfiles();
  }, []);

  const filteredProfiles = useMemo(() => {
    const query = search.trim().toLowerCase();

    return profiles.filter((profile) => {
      const matchesSearch = !query
        || profile.full_name.toLowerCase().includes(query)
        || profile.email.toLowerCase().includes(query);
      const matchesRole = roleFilter === 'all' || profile.role === roleFilter;
      const matchesStatus = statusFilter === 'all' || profile.status === statusFilter;

      return matchesSearch && matchesRole && matchesStatus;
    });
  }, [profiles, roleFilter, search, statusFilter]);

  const stats = useMemo(() => [
    { label: 'Total Accounts', value: profiles.length, trend: 'Profiles table', icon: 'users' },
    { label: 'Admins', value: profiles.filter((profile) => ['super_admin', 'admin'].includes(profile.role)).length, trend: 'Account control', icon: 'shieldCheck' },
    { label: 'Teachers', value: profiles.filter((profile) => profile.role === 'teacher').length, trend: 'Teaching team', icon: 'teacher' },
    { label: 'Students', value: profiles.filter((profile) => profile.role === 'student').length, trend: 'Learner accounts', icon: 'student' },
  ], [profiles]);

  const userColumns: Array<DataTableColumn<ProfileRow>> = [
    { header: 'User', accessor: (row) => <AccountCell primary={row.full_name} secondary={row.email} ltr="secondary" /> },
    { header: 'Contact', accessor: (row) => <AccountCell ltr="primary" primary={row.phone || '-'} secondary={t('Created {{date}}', { date: formatDate(row.created_at, language) })} /> },
    { header: 'Role', accessor: (row) => <RoleBadge role={row.role} /> },
    { header: 'Status', accessor: (row) => <StatusBadge label={row.status} tone={getStatusTone(row.status)} /> },
    { header: 'Permissions', accessor: (row) => <span className="account-permission-summary">{t(getPermissionSummary(row.role))}</span> },
    {
      header: 'Actions',
      accessor: (row) => (
        <AccountActionsMenu
          profile={row}
          onView={() => setViewProfile(row)}
          onChangeRole={() => {
              setRoleProfile(row);
              setSelectedRole(row.role === 'super_admin' ? 'admin' : row.role as CreateAccountPayload['role']);
              setChangeReason('');
              setReasonError('');
          }}
          onToggleStatus={() => {
            setStatusProfile(row);
            setChangeReason('');
            setReasonError('');
          }}
          onResetPassword={() => handleResetPassword(row)}
        />
      ),
    },
  ];

  if (!currentRole || !accountsRoles.includes(currentRole)) {
    return <AccessDeniedPage />;
  }

  function validateForm() {
    const nextErrors: Partial<Record<keyof FormState, string>> = {};
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!form.full_name.trim()) {
      nextErrors.full_name = t('Full name is required.');
    }

    if (!emailPattern.test(form.email.trim())) {
      nextErrors.email = t('Enter a valid email address.');
    }

    if (!isTeacher && form.password.length < 8) {
      nextErrors.password = t('Temporary password must be at least 8 characters.');
    }

    setFieldErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!validateForm()) {
      return;
    }

    if (isTeacher) {
      // The password is set in the teacher form; it is never carried in navigation state.
      navigate('/dashboard/admin/teachers/new', {
        state: { account: { full_name: form.full_name.trim(), email: form.email.trim().toLowerCase(), phone: form.phone.trim(), status: form.status } },
      });
      return;
    }

    setSubmitting(true);
    setError('');

    try {
      await createUserAccount({
        full_name: form.full_name.trim(),
        email: form.email.trim().toLowerCase(),
        password: form.password,
        phone: form.phone.trim() || undefined,
        role: form.role,
        status: form.status,
      });
      setToast({ type: 'success', message: t('Account created successfully') });
      setForm(initialFormState);
      setFieldErrors({});
      setCreateDrawerOpen(false);
      await loadProfiles();
    } catch (createError) {
      const message = createError instanceof Error ? createError.message : t('Unable to create account.');
      setToast({ type: 'error', message });
    } finally {
      setSubmitting(false);
    }
  }

  function reasonIsValid() {
    if (isMeaningfulAccountReason(changeReason)) {
      setReasonError('');
      return true;
    }
    setReasonError(t('Enter a reason of at least {{count}} characters that explains the change.', { count: ACCOUNT_REASON_MIN_LENGTH }));
    return false;
  }

  async function handleStatusChange() {
    if (!statusProfile || savingAccess || !reasonIsValid()) {
      return;
    }
    const nextStatus: AccountStatus = statusProfile.status === 'active' ? 'inactive' : 'active';
    setSavingAccess(true);

    try {
      const updatedProfile = await updateUserStatus(statusProfile.id, nextStatus, changeReason);
      setProfiles((current) => current.map((row) => (row.id === updatedProfile.id ? updatedProfile : row)));
      setStatusProfile(null);
      setToast({ type: 'success', message: t(nextStatus === 'active' ? 'Account activated successfully.' : 'Account deactivated successfully.') });
    } catch (statusError) {
      setToast({ type: 'error', message: statusError instanceof Error ? statusError.message : t('Unable to update status.') });
    } finally {
      setSavingAccess(false);
    }
  }

  async function handleRoleChange() {
    if (!roleProfile || savingAccess || !reasonIsValid()) {
      return;
    }
    setSavingAccess(true);

    try {
      const updatedProfile = await updateUserRole(roleProfile.id, selectedRole, changeReason);
      setProfiles((current) => current.map((row) => (row.id === updatedProfile.id ? updatedProfile : row)));
      setRoleProfile(null);
      setToast({ type: 'success', message: t('Role updated successfully.') });
    } catch (roleError) {
      setToast({ type: 'error', message: roleError instanceof Error ? roleError.message : t('Unable to update role.') });
    } finally {
      setSavingAccess(false);
    }
  }

  const reasonField = (
    <label>
      <span id="account-change-reason-label">{t('Reason for this change')}</span>
      <textarea
        aria-labelledby="account-change-reason-label"
        value={changeReason}
        rows={3}
        required
        minLength={ACCOUNT_REASON_MIN_LENGTH}
        aria-invalid={Boolean(reasonError)}
        aria-describedby="account-change-reason-help"
        onChange={(event) => setChangeReason(event.target.value)}
      />
      <small id="account-change-reason-help">{t('Required. Saved in the account security log with your name.')}</small>
      {reasonError && <span className="dashboard-inline-error" role="alert">{reasonError}</span>}
    </label>
  );

  async function handleResetPassword(profile: ProfileRow) {
    if (!supabase) {
      setToast({ type: 'error', message: t('Supabase is not configured for password reset emails.') });
      return;
    }

    try {
      const redirectTo = `${window.location.origin}/dashboard/login`;
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(profile.email, { redirectTo });

      if (resetError) {
        throw resetError;
      }

      setToast({ type: 'success', message: t('Password reset email sent to {{email}}.', { email: profile.email }) });
    } catch (resetError) {
      setToast({ type: 'error', message: resetError instanceof Error ? resetError.message : t('Unable to send password reset email.') });
    }
  }

  function closeCreateDrawer() {
    setCreateDrawerOpen(false);
    setFieldErrors({});
    setForm(initialFormState);
  }

  return (
    <div className="dashboard-page dashboard-page--accounts">
      <Toast toast={toast} onClose={() => setToast(null)} />

      <div className="dashboard-page-header dashboard-page-header--accounts">
        <div>
          <span className="dashboard-eyebrow">{t('ADMIN AREA')}</span>
          <h1>{t('Admin Control Center')}</h1>
          <p>{t('Manage users, roles, permissions and academy operations')}</p>
        </div>
        <ActionButton variant="secondary" onClick={loadProfiles}>
          <Icon name="shieldCheck" size={18} />
          {t('Refresh Accounts')}
        </ActionButton>
      </div>

      <div className="dashboard-stats-grid dashboard-stats-grid--accounts">
        {stats.map((stat) => (
          <StatCard key={stat.label} {...stat} />
        ))}
      </div>

      <SectionCard
        className="dashboard-card--accounts-table"
        title="User Management"
        subtitle="Live profiles from Supabase"
        action={(
          <ActionButton variant="copper" onClick={() => setCreateDrawerOpen(true)}>
            <Icon name="plus" size={17} />
            {t('Create Account')}
          </ActionButton>
        )}
      >
        <div className="dashboard-filters dashboard-filters--accounts">
          <label>
            <span>{t('Search')}</span>
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('Search name or email')} />
          </label>
          <label>
            <span>{t('Role')}</span>
            <select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value as AuthRole | 'all')}>
              {filterRoleOptions.map((option) => (
                <option key={option.value} value={option.value}>{t(option.label)}</option>
              ))}
            </select>
          </label>
          <label>
            <span>{t('Status')}</span>
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as AccountStatus | 'all')}>
              <option value="all">{t('All statuses')}</option>
              <option value="active">{t('Active')}</option>
              <option value="pending">{t('Pending')}</option>
              <option value="inactive">{t('Inactive')}</option>
              <option value="suspended">{t('Suspended')}</option>
            </select>
          </label>
        </div>

        {loading && <DashboardSkeleton cards={4} rows={6} label={t('Loading academy accounts')} />}
        {error && <div className="dashboard-inline-error">{error}</div>}
        {!loading && !error && filteredProfiles.length === 0 && (
          <EmptyState title="No accounts found" description="Create a dashboard account or adjust your filters." />
        )}
        {!loading && !error && filteredProfiles.length > 0 && (
          <DataTable className="accounts-table-wrap" tableClassName="accounts-table" columns={userColumns} rows={filteredProfiles} getRowKey={(row) => row.id} />
        )}
      </SectionCard>

      <SectionCard className="dashboard-card--permissions" title="Permissions Matrix" subtitle="Role defaults for the academy dashboard">
        <DataTable columns={permissionColumns} rows={permissionsMatrix} getRowKey={(row) => row.permission} />
      </SectionCard>

      {createDrawerOpen && (
        <div className="account-drawer" role="dialog" aria-modal="true" aria-label={t('Create New Account')}>
          <button type="button" className="account-drawer__backdrop" aria-label={t('Close create account drawer')} onClick={closeCreateDrawer} />
          <aside className="account-drawer__panel">
            <form className="dashboard-form account-drawer__form" onSubmit={handleSubmit}>
              <div className="account-drawer__header">
                <div>
                  <span className="dashboard-eyebrow">{t('ACCOUNTS')}</span>
                  <h2>{t('Create New Account')}</h2>
                  <p>{t('Create secure Supabase Auth users through the server-side Edge Function.')}</p>
                </div>
                <button type="button" className="dashboard-icon-button" aria-label={t('Close create account drawer')} onClick={closeCreateDrawer}>
                  <Icon name="x" />
                </button>
              </div>

              <div className="account-drawer__body">
                <label>
                  <span>{t('Full Name')}</span>
                  <input
                    type="text"
                    value={form.full_name}
                    onChange={(event) => setForm((current) => ({ ...current, full_name: event.target.value }))}
                    placeholder={t('Enter full name')}
                  />
                  {fieldErrors.full_name && <small className="dashboard-field-error">{fieldErrors.full_name}</small>}
                </label>
                <label>
                  <span>{t('Email Address')}</span>
                  <input
                    type="email"
                    value={form.email}
                    onChange={(event) => setForm((current) => ({ ...current, email: event.target.value }))}
                    placeholder="name@example.com"
                  />
                  {fieldErrors.email && <small className="dashboard-field-error">{fieldErrors.email}</small>}
                </label>
                <label>
                  <span>{t('Phone / WhatsApp')}</span>
                  <input
                    type="tel"
                    value={form.phone}
                    onChange={(event) => setForm((current) => ({ ...current, phone: event.target.value }))}
                    placeholder="+20..."
                  />
                </label>
                {!isTeacher && <label>
                  <span>{t('Temporary Password')}</span>
                  <input
                    type="password"
                    value={form.password}
                    onChange={(event) => setForm((current) => ({ ...current, password: event.target.value }))}
                    placeholder={t('Minimum 8 characters')}
                    autoComplete="new-password"
                  />
                  {fieldErrors.password && <small className="dashboard-field-error">{fieldErrors.password}</small>}
                </label>}
                <label>
                  <span>{t('Role')}</span>
                  <select value={form.role} onChange={(event) => setForm((current) => ({ ...current, role: event.target.value as CreateAccountPayload['role'] }))}>
                    {createRoleOptions.map((option) => (
                      <option key={option.value} value={option.value}>{t(option.label)}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>{t('Status')}</span>
                  <select value={form.status} onChange={(event) => setForm((current) => ({ ...current, status: event.target.value as CreateAccountPayload['status'] }))}>
                    <option value="active">{t('Active')}</option>
                    <option value="pending">{t('Pending')}</option>
                  </select>
                </label>
                {isTeacher && (
                  <p className="academy-note" role="note">
                    {t('Teachers also need programs, teaching languages and weekly hours for matching. Continue to the teacher form to set the temporary password and complete setup in one save.')}
                  </p>
                )}
                <details className="dashboard-advanced-permissions">
                  <summary>
                    <span>{t('Advanced Permissions')}</span>
                    <Icon name="chevronRight" size={17} />
                  </summary>
                  <div className="dashboard-toggle-group">
                    {permissionToggles.map((permission) => (
                      <label className="dashboard-toggle" key={permission}>
                        <span>{t(permission)}</span>
                        <input type="checkbox" defaultChecked={['Manage Students', 'View Reports', 'Manage Classes'].includes(permission)} disabled />
                      </label>
                    ))}
                    <small>{t('Permission editing is not available yet. Role assignment is saved now.')}</small>
                  </div>
                </details>
              </div>

              <div className="account-drawer__footer">
                <ActionButton type="submit" variant="copper" disabled={submitting}>{t(isTeacher ? 'Continue to teacher setup' : submitting ? 'Creating Account' : 'Create Account')}</ActionButton>
                <ActionButton type="button" variant="secondary" onClick={closeCreateDrawer}><DashboardText>Cancel</DashboardText></ActionButton>
              </div>
            </form>
          </aside>
        </div>
      )}

      {viewProfile && (
        <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={t('Profile for {{name}}', { name: viewProfile.full_name })}>
          <div className="dashboard-modal__panel">
            <div className="dashboard-card__header">
              <div>
                <h2>{viewProfile.full_name}</h2>
                <p>{t('Read-only account profile')}</p>
              </div>
              <button type="button" className="dashboard-icon-button" aria-label={t('Close profile')} onClick={() => setViewProfile(null)}>
                <Icon name="x" />
              </button>
            </div>
            <div className="dashboard-profile-details">
              <span>{t('Email')} <strong><LtrText>{viewProfile.email}</LtrText></strong></span>
              <span>{t('Phone')} <strong><LtrText>{viewProfile.phone || '-'}</LtrText></strong></span>
              <span>{t('Role')} <RoleBadge role={viewProfile.role} /></span>
              <span>{t('Status')} <StatusBadge label={viewProfile.status} tone={getStatusTone(viewProfile.status)} /></span>
              <span>{t('Created')} <strong>{formatDate(viewProfile.created_at, language)}</strong></span>
            </div>
          </div>
        </div>
      )}

      {roleProfile && (
        <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={t('Change role for {{name}}', { name: roleProfile.full_name })}>
          <div className="dashboard-modal__panel dashboard-modal__panel--small">
            <div className="dashboard-card__header">
              <div>
                <h2>{t('Change Role')}</h2>
                <p>{roleProfile.full_name}</p>
              </div>
              <button type="button" className="dashboard-icon-button" aria-label={t('Close role editor')} onClick={() => setRoleProfile(null)}>
                <Icon name="x" />
              </button>
            </div>
            <div className="dashboard-form">
              <label>
                <span>{t('New Role')}</span>
                <select value={selectedRole} onChange={(event) => setSelectedRole(event.target.value as CreateAccountPayload['role'])}>
                  {createRoleOptions.map((option) => (
                    <option key={option.value} value={option.value}>{t(option.label)}</option>
                  ))}
                </select>
              </label>
              {reasonField}
              <div className="dashboard-form-actions">
                <ActionButton onClick={handleRoleChange} disabled={savingAccess}><DashboardText>Save Role</DashboardText></ActionButton>
                <ActionButton variant="secondary" onClick={() => setRoleProfile(null)}><DashboardText>Cancel</DashboardText></ActionButton>
              </div>
            </div>
          </div>
        </div>
      )}

      {statusProfile && (
        <div className="dashboard-modal" role="dialog" aria-modal="true"
          aria-label={t(statusProfile.status === 'active' ? 'Deactivate {{name}}' : 'Activate {{name}}', { name: statusProfile.full_name })}>
          <div className="dashboard-modal__panel dashboard-modal__panel--small">
            <div className="dashboard-card__header">
              <div>
                <h2>{t(statusProfile.status === 'active' ? 'Deactivate Account' : 'Activate Account')}</h2>
                <p>{statusProfile.full_name}</p>
              </div>
              <button type="button" className="dashboard-icon-button" aria-label={t('Close')} onClick={() => setStatusProfile(null)}>
                <Icon name="x" />
              </button>
            </div>
            <div className="dashboard-form">
              <p>{t(statusProfile.status === 'active'
                ? 'The account is signed out and loses access immediately. Records are kept.'
                : 'The account can sign in again with its current role.')}</p>
              {reasonField}
              <div className="dashboard-form-actions">
                <ActionButton variant={statusProfile.status === 'active' ? 'danger' : 'copper'} onClick={handleStatusChange} disabled={savingAccess}>
                  {t(statusProfile.status === 'active' ? 'Deactivate Account' : 'Activate Account')}
                </ActionButton>
                <ActionButton variant="secondary" onClick={() => setStatusProfile(null)}><DashboardText>Cancel</DashboardText></ActionButton>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
