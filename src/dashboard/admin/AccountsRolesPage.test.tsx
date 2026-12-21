import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardLanguageProvider } from '../i18n/DashboardLanguageProvider';
import * as accounts from '../services/accountsService';
import AccountsRolesPage from './AccountsRolesPage';

vi.mock('../../lib/supabaseClient', () => ({ supabase: null, isSupabaseConfigured: false, supabaseConfigMessage: '' }));
vi.mock('../auth/AuthProvider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/AuthProvider')>();
  return { ...actual, useAuth: () => ({ role: 'admin', profile: { id: 'me', status: 'active' } }) };
});
vi.mock('../services/accountsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/accountsService')>();
  return { ...actual, fetchProfiles: vi.fn(), updateUserStatus: vi.fn(), updateUserRole: vi.fn(), createUserAccount: vi.fn() };
});

const mocked = vi.mocked(accounts);
const teacher = { id: 'p-teacher', full_name: 'Synthetic Teacher', email: 'teacher@example.test', phone: null, role: 'teacher', status: 'active', avatar_url: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' };

function renderPage() {
  return render(
    <MemoryRouter>
      <DashboardLanguageProvider>
        <AccountsRolesPage />
      </DashboardLanguageProvider>
    </MemoryRouter>,
  );
}

async function openRowAction(actionName: RegExp) {
  await screen.findAllByText('Synthetic Teacher');
  const toggle = document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
  if (!toggle) throw new Error('row action menu not rendered');
  fireEvent.click(toggle);
  fireEvent.click(await screen.findByRole('menuitem', { name: actionName }));
}

describe('Accounts & Roles: reasons for role and status changes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mocked.fetchProfiles.mockResolvedValue([teacher] as never);
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('deactivation asks for a reason and does not save without a meaningful one', async () => {
    mocked.updateUserStatus.mockResolvedValue({ ...teacher, status: 'inactive' } as never);
    renderPage();
    await openRowAction(/^Deactivate$/);

    const dialog = await screen.findByRole('dialog', { name: 'Deactivate Synthetic Teacher' });
    fireEvent.change(within(dialog).getByLabelText('Reason for this change'), { target: { value: 'xxxxxxxxxx' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deactivate Account' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter a reason of at least 10 characters');
    expect(mocked.updateUserStatus).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Reason for this change'), { target: { value: 'Teacher on extended leave' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deactivate Account' }));
    await waitFor(() => expect(mocked.updateUserStatus).toHaveBeenCalledWith('p-teacher', 'inactive', 'Teacher on extended leave'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Deactivate Synthetic Teacher' })).not.toBeInTheDocument());
  });

  it('a refused change shows the database message and keeps the dialog open', async () => {
    mocked.updateUserStatus.mockRejectedValue(new Error('Account not found or not permitted.'));
    renderPage();
    await openRowAction(/^Deactivate$/);
    const dialog = await screen.findByRole('dialog', { name: 'Deactivate Synthetic Teacher' });
    fireEvent.change(within(dialog).getByLabelText('Reason for this change'), { target: { value: 'Teacher on extended leave' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deactivate Account' }));
    expect(await screen.findByText('Account not found or not permitted.')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Deactivate Synthetic Teacher' })).toBeInTheDocument();
  });

  it('role changes need a reason too', async () => {
    mocked.updateUserRole.mockResolvedValue({ ...teacher, role: 'admissions' } as never);
    renderPage();
    await openRowAction(/^Change Role$/);
    const dialog = await screen.findByRole('dialog', { name: 'Change role for Synthetic Teacher' });
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'admissions' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Role' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(mocked.updateUserRole).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('Reason for this change'), { target: { value: 'Moved to the admissions team' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Role' }));
    await waitFor(() => expect(mocked.updateUserRole).toHaveBeenCalledWith('p-teacher', 'admissions', 'Moved to the admissions team'));
  });

  it('the reason dialog is fully Arabic and accepts an Arabic reason', async () => {
    window.localStorage.setItem('musliman-dashboard-language', 'ar');
    mocked.updateUserStatus.mockResolvedValue({ ...teacher, status: 'inactive' } as never);
    renderPage();
    await openRowAction(/إيقاف|Deactivate/);
    const dialog = await screen.findByRole('dialog', { name: 'إيقاف Synthetic Teacher' });
    expect(within(dialog).getByRole('heading', { name: 'إيقاف الحساب' })).toBeInTheDocument();
    expect(within(dialog).getByText('مطلوب. يُحفظ في سجل أمان الحسابات مع اسمك.')).toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/Reason for this change|Required\. Saved|Deactivate Account|signed out/);
    fireEvent.change(within(dialog).getByLabelText('سبب هذا التغيير'), { target: { value: 'قصير' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'إيقاف الحساب' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('أدخل سببًا لا يقل عن 10 أحرف');
    fireEvent.change(within(dialog).getByLabelText('سبب هذا التغيير'), { target: { value: 'تم إيقاف الحساب مؤقتا' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'إيقاف الحساب' }));
    await waitFor(() => expect(mocked.updateUserStatus).toHaveBeenCalledWith('p-teacher', 'inactive', 'تم إيقاف الحساب مؤقتا'));
  });
});
