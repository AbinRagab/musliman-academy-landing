// Row types and helpers shared by the admin list pages (no React components here).

export type GenericRow = Record<string, string | number | boolean | null | undefined>;
export type AdminActionType =
  | 'view_record'
  | 'complete_setup'
  | 'set_program'
  | 'assign_teacher'
  | 'set_schedule'
  | 'update_level'
  | 'view_attendance'
  | 'view_payments'
  | 'deactivate_student'
  | 'view_details'
  | 'edit_profile'
  | 'update_availability'
  | 'view_assigned_students'
  | 'view_trials'
  | 'record_payment'
  | 'mark_paid'
  | 'mark_overdue'
  | 'mark_pending'
  | 'mark_refunded'
  | 'mark_cancelled'
  | 'set_homework'
  | 'reschedule'
  | 'cancel'
  | 'request_correction'
  | 'contact_parent'
  | 'save_setting'
  | 'edit_program'
  | 'deactivate_teacher'
  | 'reactivate_teacher';

export function statusTone(value: string) {
  const normalized = value.toLowerCase();

  if (['active', 'paid', 'present', 'completed', 'enabled', 'submitted', 'yes'].includes(normalized)) {
    return 'success' as const;
  }

  if (['pending', 'scheduled', 'late', 'warning', 'rescheduled'].includes(normalized)) {
    return 'warning' as const;
  }

  if (['inactive', 'cancelled', 'absent', 'overdue', 'disabled', 'no'].includes(normalized)) {
    return 'danger' as const;
  }

  return 'neutral' as const;
}

export function isUuid(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/** CSV cell: one line, quoted when needed, and a leading = + - @ neutralised so spreadsheets never run it as a formula. */
export function csvCell(value: unknown) {
  const text = String(value ?? '').replace(/\r?\n/g, ' ');
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Downloads rows as a UTF-8 CSV (with BOM so spreadsheet programs keep Arabic text). */
export function downloadCsv(fileStem: string, header: string[], rows: unknown[][]) {
  const csv = [header.map(csvCell).join(','), ...rows.map((row) => row.map(csvCell).join(','))].join('\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `musliman-${fileStem}-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}
