import type { Qualification, SetupGap, TeachingLanguage, WeeklyWindow } from '../../services/timetableService';

// Everything the onboarding form collects about scheduling and matching.
export type TeacherSetupDraft = {
  timezone: string;
  windows: WeeklyWindow[];
  qualifications: Qualification[];
};

export type WindowProblem = { index: number; weekday: number; code: 'INVALID' | 'END_BEFORE_START' | 'OVERLAP' };

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const END = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;
const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));

// The same rules the server applies (save_teacher_weekly_availability), checked
// before saving so staff can correct them in place.
export function validateWindows(windows: WeeklyWindow[]): WindowProblem[] {
  const problems: WindowProblem[] = [];
  windows.forEach((item, index) => {
    if (!TIME.test(item.start_time || '') || !END.test(item.end_time || '') || item.weekday < 0 || item.weekday > 6) {
      problems.push({ index, weekday: item.weekday, code: 'INVALID' });
    } else if (minutes(item.end_time) <= minutes(item.start_time)) {
      problems.push({ index, weekday: item.weekday, code: 'END_BEFORE_START' });
    }
  });
  windows.forEach((a, i) => {
    if (problems.some((p) => p.index === i)) return;
    const clash = windows.some((b, j) => j !== i && b.weekday === a.weekday && !problems.some((p) => p.index === j && p.code !== 'OVERLAP')
      && minutes(a.start_time) < minutes(b.end_time) && minutes(b.start_time) < minutes(a.end_time));
    if (clash) problems.push({ index: i, weekday: a.weekday, code: 'OVERLAP' });
  });
  return problems.sort((a, b) => a.index - b.index);
}

// What a teacher would still lack after saving this draft (same items as
// academy_teacher_setup_missing on the server).
export function draftMissing(draft: TeacherSetupDraft): SetupGap[] {
  const missing: SetupGap[] = [];
  if (!draft.timezone) missing.push('timezone');
  if (draft.windows.length === 0) missing.push('hours');
  if (draft.qualifications.length === 0) missing.push('qualification');
  return missing;
}

// Programs ticked without any teaching language: never saved as a qualification.
export function programsWithoutLanguage(selectedPrograms: string[], qualifications: Qualification[]) {
  return selectedPrograms.filter((programId) => !qualifications.some((item) => item.program_id === programId));
}

export function languageLabel(code: string, languages: TeachingLanguage[], uiLanguage: string) {
  const found = languages.find((item) => item.code === code);
  if (!found) return code;
  return uiLanguage === 'ar' ? found.name_ar : found.name_en;
}

// "Quran Reading — Arabic, English", one line per program, in program order.
export function qualificationSummary(
  qualifications: Qualification[],
  programs: Array<{ id: string; name: string }>,
  languages: TeachingLanguage[],
  uiLanguage: string,
): string[] {
  const order = (code: string) => languages.find((item) => item.code === code)?.sort_order ?? 1000;
  const byProgram = new Map<string, string[]>();
  qualifications.forEach((item) => byProgram.set(item.program_id, [...(byProgram.get(item.program_id) || []), item.language_code]));
  const known = programs.filter((program) => byProgram.has(program.id)).map((program) => ({ id: program.id, name: program.name }));
  const unknown = [...byProgram.keys()].filter((id) => !programs.some((program) => program.id === id))
    .map((id) => ({ id, name: qualifications.find((item) => item.program_id === id)?.program_name || id }));
  return [...known, ...unknown].map(({ id, name }) => {
    const codes = [...new Set(byProgram.get(id) || [])].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
    return `${name} — ${codes.map((code) => languageLabel(code, languages, uiLanguage)).join(uiLanguage === 'ar' ? '، ' : ', ')}`;
  });
}

// Weekly hours grouped by day, in Sunday-first order: [[0, ['16:00–18:00', '19:00–21:00']], ...].
export function weeklySummary(windows: WeeklyWindow[]): Array<[number, string[]]> {
  const days = new Map<number, WeeklyWindow[]>();
  windows.forEach((item) => days.set(item.weekday, [...(days.get(item.weekday) || []), item]));
  return [...days.entries()].sort((a, b) => a[0] - b[0]).map(([weekday, items]) => [
    weekday,
    items.sort((a, b) => a.start_time.localeCompare(b.start_time)).map((item) => `${item.start_time}–${item.end_time}`),
  ]);
}

// Separator between programs when the summary is shown on one line.
export const programSeparator = (uiLanguage: string) => (uiLanguage === 'ar' ? '؛ ' : '; ');

export function sameQualifications(a: Qualification[], b: Qualification[]) {
  const key = (items: Qualification[]) => items.map((item) => `${item.program_id}:${item.language_code}`).sort().join('|');
  return key(a) === key(b);
}

// In onboarding a missing qualification means none at all (not one particular pair).
export const onboardingGapLabels: Record<SetupGap, string> = {
  timezone: 'No time zone recorded',
  hours: 'No teaching hours recorded',
  qualification: 'No program and teaching language recorded',
};
