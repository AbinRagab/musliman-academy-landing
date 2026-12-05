import { useCallback, useMemo } from 'react';
import { usePrograms, type ProgramRecord } from '../../shared/services/programsService';
import { useDashboardLanguage } from './DashboardLanguageProvider';

// Display labels for catalogue values. Stored values (program ids and names, lead
// source codes) never change: these maps only decide what text a person sees.
// The English value is also the key into the dashboard dictionary, which holds the
// Arabic wording (the same wording the public site uses).

// Program slug -> the canonical English name of that program.
export const PROGRAM_LABEL_KEYS: Readonly<Record<string, string>> = {
  'quran-reading': 'Quran Reading',
  'tarteel-qaidah': 'Tarteel Qaidah',
  'quran-memorization': 'Quran Memorization',
  tajweed: 'Tajweed',
  'quran-tafseer': 'Quran Tafseer',
  'arabic-language': 'Arabic Language',
  'islamic-studies': 'Islamic Studies',
  'islamic-values-children': 'Islamic Values for Children',
  'islamic-values-for-children': 'Islamic Values for Children',
  'teacher-training': 'Teacher Training',
};

// Lead source code (as stored in leads.source or utm_source, compared without case)
// -> its display label.
export const LEAD_SOURCE_LABEL_KEYS: Readonly<Record<string, string>> = {
  website: 'Website',
  'musliman academy website': 'Website',
  dashboard: 'Added in dashboard',
  whatsapp: 'WhatsApp',
  facebook: 'Facebook',
  fb: 'Facebook',
  instagram: 'Instagram',
  ig: 'Instagram',
  google: 'Google',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  referral: 'Referral',
  email: 'Email',
};

// Fallback texts the services put in place of a missing program.
const PROGRAM_PLACEHOLDERS = new Set(['Program not assigned', 'No program assigned', 'No program']);

const normalize = (value: string) => value.trim().toLowerCase();

// The English label key for a program, or null when the program is unknown or has a
// custom name. A program counts as known when its slug is in the map and its stored
// name is still the canonical one; a renamed program keeps the name staff gave it.
export function programLabelKey(
  catalog: ReadonlyArray<Pick<ProgramRecord, 'id' | 'name' | 'slug'>>,
  programId: string | null | undefined,
  storedName: string | null | undefined,
): string | null {
  const name = (storedName || '').trim();
  const program = (programId && catalog.find((item) => item.id === programId))
    || (name ? catalog.find((item) => normalize(item.name) === normalize(name)) : undefined);
  if (!program?.slug) return null;
  const key = PROGRAM_LABEL_KEYS[program.slug];
  if (!key) return null;
  if (normalize(program.name) !== normalize(key)) return null;
  if (name && normalize(name) !== normalize(key)) return null;
  return key;
}

export function sourceLabelKey(code: string | null | undefined): string | null {
  if (!code) return null;
  return LEAD_SOURCE_LABEL_KEYS[normalize(code)] || null;
}

// Localised labels for program names and lead sources. Unknown values come back
// exactly as stored.
export function useCatalogLabels() {
  const { t } = useDashboardLanguage();
  const { programs } = usePrograms();

  const programLabel = useCallback(
    (programId: string | null | undefined, storedName?: string | null) => {
      const key = programLabelKey(programs, programId, storedName);
      if (key) return t(key);
      if (storedName && PROGRAM_PLACEHOLDERS.has(storedName)) return t(storedName);
      if (storedName) return storedName;
      const program = programId ? programs.find((item) => item.id === programId) : undefined;
      return program?.name || '';
    },
    [programs, t],
  );

  const sourceLabel = useCallback(
    (code: string | null | undefined) => {
      const key = sourceLabelKey(code);
      return key ? t(key) : code || '';
    },
    [t],
  );

  // The active programs with their display names, for lists and summaries. Ids
  // (what is stored and matched on) are unchanged.
  const labelledPrograms = useMemo(
    () => programs.map((program) => ({ ...program, name: programLabel(program.id, program.name) })),
    [programs, programLabel],
  );

  return { programLabel, sourceLabel, labelledPrograms };
}
