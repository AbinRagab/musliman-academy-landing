// Teacher onboarding: the account is created by the deployed create-user Edge
// Function (login, profile and the linked teachers row, all or nothing); the
// scheduling setup is then saved onto that same teacher with save_teacher_setup.
// A retry never creates a second account: it finds the teacher created earlier.
import { supabase } from '../../lib/supabaseClient';
import { createUserAccount, type CreateAccountPayload } from './accountsService';

function client() {
  if (!supabase) throw new Error('Supabase is not configured for this environment.');
  return supabase;
}

export type CreatedTeacher = { profileId: string; teacherId: string; fullName: string; email: string };
export type ExistingAccount = { profileId: string; fullName: string; email: string; role: string; teacherId: string | null };

export async function findTeacherIdForProfile(profileId: string): Promise<string | null> {
  const { data, error } = await client().from('teachers').select('id').eq('profile_id', profileId).maybeSingle();
  if (error) throw error;
  return (data?.id as string | undefined) || null;
}

export async function findExistingAccount(email: string): Promise<ExistingAccount | null> {
  const { data, error } = await client().from('profiles').select('id, full_name, email, role').eq('email', email.trim().toLowerCase()).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    profileId: data.id as string,
    fullName: data.full_name as string,
    email: data.email as string,
    role: data.role as string,
    teacherId: data.role === 'teacher' ? await findTeacherIdForProfile(data.id as string) : null,
  };
}

export const isDuplicateAccountError = (message: string) => /already exists/i.test(message);

// Creates the login, profile and teacher record once. The teacher row is written
// by create-user in the same request; it is looked up by the new profile id.
export async function createTeacherAccount(account: Omit<CreateAccountPayload, 'role'>): Promise<CreatedTeacher> {
  const profile = await createUserAccount({ ...account, role: 'teacher' });
  let teacherId: string | null = null;
  for (let attempt = 0; attempt < 3 && !teacherId; attempt += 1) {
    teacherId = await findTeacherIdForProfile(profile.id);
    if (!teacherId) await new Promise((resolve) => setTimeout(resolve, 400));
  }
  if (!teacherId) throw new Error('The account was created, but its teacher record could not be found. Open Teachers to continue.');
  return { profileId: profile.id, teacherId, fullName: profile.full_name, email: profile.email };
}
