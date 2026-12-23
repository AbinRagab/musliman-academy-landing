import type { LeadRecord } from '../../services/leadsService';
import { marketingAttributionFieldKeys } from '../../services/leadAttribution';
import type { QueueId } from './queues';

function csvEscape(value: unknown) {
  const text = String(value ?? '').replace(/\r?\n/g, ' ');
  // A leading = + - @ would run as a formula in spreadsheet programs.
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** CSV of the filtered queue, in the order shown. Values are exported as stored (no translation). */
export function leadsCsv(rows: LeadRecord[]) {
  const keys: Array<keyof LeadRecord> = [
    'full_name', 'whatsapp', 'email', 'country', 'timezone', 'lead_type', 'programName', 'source', 'status',
    'assignedOwnerName', 'assignedTeacherName', 'next_follow_up_at', 'last_contact_at', 'created_at',
    ...marketingAttributionFieldKeys,
  ];
  return [keys.join(','), ...rows.map((row) => keys.map((key) => csvEscape(row[key])).join(','))].join('\n');
}

export function exportLeadRows(rows: LeadRecord[], queue: QueueId) {
  const blob = new Blob([`\uFEFF${leadsCsv(rows)}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `musliman-${queue === 'training' ? 'training-applications' : 'student-leads'}-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}
