// Phase 5C: family relationships and direct student creation (migration 20261226110000).
// Every write goes through a database function that checks the caller's role, requires a reason and records
// history. Linking a guardian never creates an account and never grants access to student records.
import { supabase } from '../../lib/supabaseClient';

export class FamilyUnavailable extends Error {}

export type FamilySibling = { student_id: string; name: string | null; status: string | null };
export type FamilyLink = {
  id: string; guardian_id: string; full_name: string; email: string | null; phone: string | null; relationship: string | null;
  primary: boolean; payer: boolean; has_account: boolean; linked_at: string; siblings: FamilySibling[];
};
export type StudentHistoryEvent = { kind: string; reason: string | null; details: Record<string, unknown>; at: string; actor: string | null };
export type StudentFamily = {
  student_id: string;
  learner_type: string | null;
  links: FamilyLink[];
  unconfirmed_guardian: { guardian_id: string; full_name: string; email: string | null; phone: string | null } | null;
  history: StudentHistoryEvent[];
};
export type GuardianFamily = {
  guardian_id: string; full_name: string; email: string | null; phone: string | null; relationship: string | null; has_account: boolean;
  learners: Array<{ link_id: string; student_id: string; name: string | null; status: string | null; relationship: string | null; primary: boolean; payer: boolean }>;
};
export type GuardianMatch = {
  guardian_id: string; full_name: string; email: string | null; phone: string | null;
  same_email: boolean; same_phone: boolean; same_name: boolean; learners: number;
};
export type StudentMatches = {
  students: Array<{ student_id: string; name: string | null; status: string | null; same_email: boolean; same_phone: boolean; same_name: boolean }>;
  leads: Array<{ lead_id: string; full_name: string | null; status: string | null; same_email: boolean; same_phone: boolean; same_name: boolean }>;
};
export type DirectStudentInput = {
  student_name: string; learner_type: 'adult' | 'child'; program_id: string; teaching_language: string; timezone: string;
  email?: string; phone?: string; status?: 'active' | 'pending_start'; start_date?: string;
  guardian?: { guardian_id?: string; new?: { full_name: string; email?: string; phone?: string; relationship?: string }; is_payer?: boolean };
};

const missingFunction = (error: { code?: string } | null) => Boolean(error && (error.code === 'PGRST202' || error.code === '42883'));

/** Readable messages for the database's coded errors (the Arabic wording is in the dictionary). */
export function familyErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? error ?? '');
  if (message.includes('REASON_REQUIRED')) return 'Give a reason of at least 10 characters.';
  if (message.includes('ALREADY_LINKED')) return 'This guardian is already linked to the student.';
  if (message.includes('PRIMARY_REQUIRED')) return 'Make another guardian the primary contact first.';
  if (message.includes('GUARDIAN_EXISTS')) return 'A guardian with this email already exists. Search for them and link the existing guardian instead.';
  if (message.includes('GUARDIAN_REQUIRED')) return 'A child needs a guardian.';
  if (message.includes('Not allowed')) return 'You do not have permission to change this family.';
  return message || 'Unable to save. Please try again.';
}

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new FamilyUnavailable('Supabase is not configured for this environment.');
  const { data, error } = await supabase.rpc(name, args);
  if (missingFunction(error)) throw new FamilyUnavailable(error!.message);
  if (error) throw Object.assign(new Error(error.message), { hint: (error as { hint?: string }).hint ?? null });
  return data as T;
}

export const getStudentFamily = (studentId: string) => rpc<StudentFamily>('get_student_family', { p_student_id: studentId });
export const getGuardianFamily = (guardianId: string) => rpc<GuardianFamily>('get_guardian_family', { p_guardian_id: guardianId });
export const findGuardianMatches = (fullName: string, email: string, phone: string) =>
  rpc<GuardianMatch[]>('find_guardian_matches', { p_full_name: fullName || null, p_email: email || null, p_phone: phone || null });
export const findStudentMatches = (name: string, email: string, phone: string) =>
  rpc<StudentMatches>('find_student_matches', { p_name: name || null, p_email: email || null, p_phone: phone || null });
export const createGuardian = (input: { full_name: string; email?: string; phone?: string; relationship?: string }) =>
  rpc<string>('create_guardian', { p_full_name: input.full_name, p_email: input.email || null, p_phone: input.phone || null, p_relationship: input.relationship || null });
export const linkGuardian = (studentId: string, guardianId: string, input: { relationship?: string; primary: boolean; payer: boolean; reason: string }) =>
  rpc<string>('link_student_guardian', {
    p_student_id: studentId, p_guardian_id: guardianId, p_relationship: input.relationship || null, p_primary: input.primary, p_payer: input.payer, p_reason: input.reason,
  });
export const unlinkGuardian = (linkId: string, reason: string) => rpc<null>('unlink_student_guardian', { p_link_id: linkId, p_reason: reason });
export const setGuardianRoles = (linkId: string, input: { primary: boolean | null; payer: boolean | null; reason: string }) =>
  rpc<null>('set_student_guardian_roles', { p_link_id: linkId, p_primary: input.primary, p_payer: input.payer, p_reason: input.reason });
export const createStudentDirect = (input: DirectStudentInput, reason: string) =>
  rpc<{ student_id: string; guardian_id: string | null; matches: StudentMatches }>('create_student_direct', { p_payload: input, p_reason: reason });

/** Which details matched, as English phrases (translated where shown). */
export function matchReasons(match: { same_email: boolean; same_phone: boolean; same_name: boolean }) {
  return [match.same_email && 'Same email', match.same_phone && 'Same phone number', match.same_name && 'Same name'].filter(Boolean) as string[];
}
