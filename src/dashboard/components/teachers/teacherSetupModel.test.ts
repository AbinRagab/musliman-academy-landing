import { describe, expect, it } from 'vitest';
import { draftMissing, programsWithoutLanguage, qualificationSummary, validateWindows, weeklySummary } from './teacherSetupModel';

const languages = [
  { code: 'ar', name_en: 'Arabic', name_ar: 'العربية', sort_order: 10, active: true },
  { code: 'en', name_en: 'English', name_ar: 'الإنجليزية', sort_order: 20, active: true },
];
const programs = [
  { id: 'quran', name: 'Quran Reading' },
  { id: 'islamic', name: 'Islamic Studies' },
];

describe('teacher setup model', () => {
  it('accepts split shifts and days off', () => {
    expect(validateWindows([
      { weekday: 0, start_time: '16:00', end_time: '18:00' },
      { weekday: 0, start_time: '19:00', end_time: '21:00' },
      { weekday: 2, start_time: '09:00', end_time: '24:00' },
    ])).toEqual([]);
  });

  it('flags a window that ends before it starts', () => {
    expect(validateWindows([{ weekday: 1, start_time: '18:00', end_time: '16:00' }])).toEqual([{ index: 0, weekday: 1, code: 'END_BEFORE_START' }]);
  });

  it('flags overlapping windows on the same day only', () => {
    const problems = validateWindows([
      { weekday: 0, start_time: '16:00', end_time: '18:00' },
      { weekday: 0, start_time: '17:30', end_time: '19:00' },
      { weekday: 1, start_time: '17:30', end_time: '19:00' },
    ]);
    expect(problems.map((item) => `${item.index}:${item.code}`)).toEqual(['0:OVERLAP', '1:OVERLAP']);
  });

  it('treats touching windows as valid', () => {
    expect(validateWindows([
      { weekday: 0, start_time: '16:00', end_time: '18:00' },
      { weekday: 0, start_time: '18:00', end_time: '19:00' },
    ])).toEqual([]);
  });

  it('flags malformed times', () => {
    expect(validateWindows([{ weekday: 3, start_time: '', end_time: '10:00' }])[0].code).toBe('INVALID');
  });

  it('lists exactly what is missing', () => {
    expect(draftMissing({ timezone: '', windows: [], qualifications: [] })).toEqual(['timezone', 'hours', 'qualification']);
    expect(draftMissing({ timezone: 'Africa/Cairo', windows: [{ weekday: 0, start_time: '16:00', end_time: '18:00' }], qualifications: [] })).toEqual(['qualification']);
  });

  it('summarizes each program with its own teaching languages', () => {
    const summary = qualificationSummary([
      { program_id: 'islamic', language_code: 'ar' },
      { program_id: 'quran', language_code: 'en' },
      { program_id: 'quran', language_code: 'ar' },
    ], programs, languages, 'en');
    expect(summary).toEqual(['Quran Reading — Arabic, English', 'Islamic Studies — Arabic']);
    expect(qualificationSummary([{ program_id: 'quran', language_code: 'en' }], programs, languages, 'ar')).toEqual(['Quran Reading — الإنجليزية']);
  });

  it('finds programs ticked without a language', () => {
    expect(programsWithoutLanguage(['quran', 'islamic'], [{ program_id: 'quran', language_code: 'ar' }])).toEqual(['islamic']);
  });

  it('groups weekly hours by day in order', () => {
    expect(weeklySummary([
      { weekday: 3, start_time: '09:00', end_time: '10:00' },
      { weekday: 0, start_time: '19:00', end_time: '21:00' },
      { weekday: 0, start_time: '16:00', end_time: '18:00' },
    ])).toEqual([[0, ['16:00–18:00', '19:00–21:00']], [3, ['09:00–10:00']]]);
  });
});
