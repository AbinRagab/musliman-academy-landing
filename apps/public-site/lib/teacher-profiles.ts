import pages from './teacher-pages.json';
import { courses, teachers, text } from './catalog';
import type { Language } from './languages';
import { teacherPlaceholders, type LandingTeacher, type TeacherSpecialization } from '../../../src/landing/data/siteData';

type TeacherPageCopy = (typeof pages)['en'];
export type TeacherUi = TeacherPageCopy['ui'];

// Specializations that have their own course page; plain "Qur'an" has none.
const specializationCourses: Partial<Record<TeacherSpecialization, string>> = {
  quranReading: 'quranReading',
  islamicStudies: 'islamicStudies',
  arabicLanguage: 'arabicLanguage',
};

export const listSeparator = (lang: Language) => (lang === 'ar' || lang === 'ur' ? '، ' : ', ');

export function hasPortrait(teacher: LandingTeacher) {
  return Boolean(teacher.photo);
}

// Verified portraits are served as files so metadata and structured data can use
// absolute URLs; teachers without one show the neutral placeholder.
export function teacherPhotoPath(id: string) {
  const teacher = teachers.find(candidate => candidate.id === id);
  if (teacher && !hasPortrait(teacher)) return teacherPlaceholders[teacher.gender];
  return `/teacher-photos/${id}.jpg`;
}

export function fill(template: string, values: Record<string, string>) {
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
}

export function teacherSubjects(teacher: LandingTeacher) {
  return teacher.specializations
    .map(specialization => specializationCourses[specialization])
    .filter((key): key is string => Boolean(key))
    .map(key => courses.find(course => course.key === key)!);
}

export function teacherFacts(lang: Language, teacher: LandingTeacher) {
  const separator = listSeparator(lang);
  const name = text(lang, `teachers.items.${teacher.key}.name`, teacher.fullName);
  const experience = fill(text(lang, 'teachers.experienceYears'), { years: String(teacher.experienceYears) });
  const languageNames = teacher.languages.map(language => text(lang, `teachers.languages.${language}`, language));
  const specializationNames = teacher.specializations.map(key => text(lang, `teachers.specializations.${key}`, key));
  const education = text(lang, `teachers.items.${teacher.key}.education`);
  const certifications = teacher.certifications.map(key => text(lang, `teachers.certifications.${key}`, key));
  return {
    name,
    experience,
    languageNames,
    languages: languageNames.join(separator),
    specializationNames,
    specialization: specializationNames.join(separator),
    education,
    certification: certifications.join(separator),
  };
}

export function teacherProfile(lang: Language, id: string) {
  const teacher = teachers.find(candidate => candidate.id === id);
  if (!teacher) return undefined;
  const copy = pages[lang] as TeacherPageCopy;
  const facts = teacherFacts(lang, teacher);
  const values = { name: facts.name, experience: facts.experience, specialization: facts.specialization, languages: facts.languages };
  const ui = Object.fromEntries(Object.entries(copy.ui).map(([key, value]) => [key, fill(value, values)])) as TeacherUi;
  const personal = copy.teachers[teacher.key as keyof TeacherPageCopy['teachers']];
  return { teacher, ...facts, subjects: teacherSubjects(teacher), portrait: hasPortrait(teacher), ui, intro: personal.intro, about: personal.about };
}

export function teacherPageCopy(lang: Language) {
  return pages[lang] as TeacherPageCopy;
}
