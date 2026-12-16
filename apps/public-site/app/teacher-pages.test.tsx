import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import en from '../../../src/i18n/locales/en.json';
import { direction, languageAlternates, languages, paths, siteUrl, teachers, text } from '../lib/catalog';
import { openGraphLocales } from '../lib/messages';
import copy from '../lib/teacher-pages.json';
import { teacherPhotoPath, teacherProfile } from '../lib/teacher-profiles';
import { socialImage } from '../lib/languages';
import sitemap from './sitemap';
import { metadata as layoutMetadata } from './[lang]/layout';
import Page, { generateMetadata } from './[lang]/[...segments]/page';
import { GET as photo, generateStaticParams as photoParams } from './teacher-photos/[file]/route';
import nextConfig from '../next.config';
import { retiredTeacherIds } from '../lib/retired-teachers';
import TeacherProfile from './teacher-profile';

vi.mock('../../../src/shared/services/programsService', () => ({
  usePrograms: () => ({ loading: false, error: null, programs: [], refetch: vi.fn() }),
}));

// Approved public facts, in display order; experience values are statements, not derived from dates.
const confirmed = [
  { id: 'mazin-yasser', key: 'mazinYasser', name: 'Mazin Yasser', gender: 'male', years: 3, languages: ['Arabic', 'English'], specializations: ['quran', 'islamicStudies', 'quranReading'], certifications: ['ijazah'], portrait: true, education: "Faculty of Commerce" },
  { id: 'fatimah-al-shazly', key: 'fatimahAlShazly', name: 'Fatimah Al-Shazly', gender: 'female', years: 8, languages: ['Arabic', 'English'], specializations: ['quran', 'quranReading'], certifications: ['ijazah'], portrait: true, education: "Faculty of Arts, English Department" },
  { id: 'hoda-abdullah', key: 'hodaAbdullah', name: 'Hoda Abdullah', gender: 'female', years: 10, languages: ['Arabic', 'Italian'], specializations: ['quran', 'quranReading'], certifications: [], portrait: false, education: "Bachelor of Arts" },
  { id: 'donia-badr', key: 'doniaBadr', name: 'Donia Badr', gender: 'female', years: 5, languages: ['Arabic', 'Italian'], specializations: ['quran', 'quranReading', 'arabicLanguage'], certifications: [], portrait: false, education: "Pre-Master's Studies in Italian" },
  { id: 'nesma-mohamed', key: 'nesmaMohamed', name: 'Nesma Mohamed', gender: 'female', years: 5, languages: ['Arabic', 'Italian'], specializations: ['quran', 'quranReading', 'arabicLanguage'], certifications: [], portrait: false, education: "Faculty of Al-Alsun, Ain Shams University, Italian Department" },
  { id: 'abdullah-abdelaziz', key: 'abdullahAbdelaziz', name: 'Abdullah Abdelaziz', gender: 'male', years: 3, languages: ['Arabic', 'German'], specializations: ['quran', 'islamicStudies', 'quranReading'], certifications: ['ijazah'], portrait: false, education: 'Graduate of Al-Azhar University, Islamic Studies in German' },
] as const;
const languageCodes = { Arabic: 'ar', English: 'en', Italian: 'it', German: 'de' } as const;
const courseSlugs: Record<string, string> = { quranReading: 'quran-reading', islamicStudies: 'islamic-studies', arabicLanguage: 'arabic-language' };
const expectedPhoto = (teacher: (typeof confirmed)[number]) => (teacher.portrait ? `/teacher-photos/${teacher.id}.jpg` : `/assets/teacher-placeholder-${teacher.gender}.svg`);
const combinations = languages.flatMap(lang => confirmed.map(teacher => ({ lang, ...teacher })));
const metadataFor = (lang: string, path: string) => generateMetadata({ params: Promise.resolve({ lang, segments: path.split('/') }) });
const placeholders = (value: string) => (value.match(/\{\{\s*\w+\s*\}\}/g) ?? []).sort();
type Copy = typeof copy.en;

describe('teacher records', () => {
  it('lists exactly the six approved teachers, in order, with their public facts only', () => {
    expect(teachers.map(teacher => teacher.id)).toEqual(confirmed.map(teacher => teacher.id));
    for (const expected of confirmed) {
      const teacher = teachers.find(candidate => candidate.id === expected.id)!;
      expect(teacher).toMatchObject({ key: expected.key, fullName: expected.name, gender: expected.gender, experienceYears: expected.years, languages: expected.languages, specializations: expected.specializations, certifications: expected.certifications });
      // Every listed teacher has at least three years of teaching experience.
      expect(teacher.experienceYears).toBeGreaterThanOrEqual(3);
      if (expected.portrait) expect(teacher.photo).toMatch(/^data:image\/jpeg;base64,/);
      else expect(teacher.photo).toBeUndefined();
      expect(Object.keys(teacher).sort()).toEqual(['certifications', 'experienceYears', 'fullName', 'gender', 'id', 'key', 'languages', ...(expected.portrait ? ['photo', 'photoPosition'] : []), 'specializations'].sort());
      expect(teacherPhotoPath(teacher.id)).toBe(expectedPhoto(expected));
      const item = en.teachers.items[expected.key as keyof typeof en.teachers.items];
      expect(item).toEqual({ name: expected.name, education: expected.education });
    }
    // The two retained portraits stay distinct; no portrait is reused.
    const photos = teachers.map(teacher => teacher.photo).filter(Boolean);
    expect(new Set(photos).size).toBe(2);
  });

  it('drops the retired teachers from public data and redirects their old profiles', async () => {
    const published = JSON.stringify({ teachers, en: en.teachers, copy });
    for (const [id, name] of [['ahmed-yasser', 'Ahmed Yasser'], ['gehad-ragab', 'Gehad Ragab'], ['yossef-abd-eltwab', 'Yossef Abd Eltwab']]) {
      expect(retiredTeacherIds).toContain(id);
      expect(published).not.toContain(name);
      expect(published).not.toContain(id);
      expect(paths).not.toContain(`teachers/${id}`);
    }
    const redirects = await nextConfig.redirects!();
    expect(redirects).toEqual([{ source: `/:lang(${languages.join('|')})/teachers/:slug(ahmed-yasser|gehad-ragab|yossef-abd-eltwab)`, destination: '/:lang/teachers', permanent: true }]);
    // No current profile is caught by the redirect.
    for (const { id } of confirmed) expect(retiredTeacherIds as readonly string[]).not.toContain(id);
  });

  it('serves each approved portrait as a static JPEG', async () => {
    expect(photoParams()).toEqual(confirmed.filter(teacher => teacher.portrait).map(teacher => ({ file: `${teacher.id}.jpg` })));
    for (const teacher of teachers.filter(candidate => candidate.photo)) {
      const response = await photo(new Request(`${siteUrl}${teacherPhotoPath(teacher.id)}`), { params: Promise.resolve({ file: `${teacher.id}.jpg` }) });
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('image/jpeg');
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(Buffer.from(bytes).toString('base64')).toBe(teacher.photo!.split(',')[1]);
    }
    for (const file of ['unknown.jpg', 'hoda-abdullah.jpg', 'ahmed-yasser.jpg']) {
      const missing = await photo(new Request(`${siteUrl}/teacher-photos/${file}`), { params: Promise.resolve({ file }) });
      expect(missing.status).toBe(404);
    }
  });
});

describe('localized teacher facts', () => {
  it.each(languages)('%s translates every language, specialization, certification and education', lang => {
    const used = {
      languages: [...new Set(teachers.flatMap(teacher => teacher.languages))],
      specializations: [...new Set(teachers.flatMap(teacher => teacher.specializations))],
      certifications: [...new Set(teachers.flatMap(teacher => teacher.certifications))],
    };
    for (const key of ['languagesLabel', 'experienceLabel', 'specializationLabel', 'educationLabel', 'certificationLabel', 'viewProfile', 'experienceYears']) {
      expect(text(lang, `teachers.${key}`).trim(), `${lang} teachers.${key}`).not.toBe('');
      if (lang !== 'en') expect(text(lang, `teachers.${key}`), `${lang} teachers.${key} is still English`).not.toBe(text('en', `teachers.${key}`));
    }
    expect(text(lang, 'teachers.experienceYears')).toContain('{{years}}');
    for (const [group, keys] of Object.entries(used)) {
      for (const key of keys) {
        const value = text(lang, `teachers.${group}.${key}`);
        expect(value.trim(), `${lang} teachers.${group}.${key}`).not.toBe('');
        if (lang !== 'en' && group !== 'certifications') expect(value, `${lang} teachers.${group}.${key} is still English`).not.toBe(text('en', `teachers.${group}.${key}`));
      }
    }
    for (const teacher of teachers) {
      expect(text(lang, `teachers.items.${teacher.key}.name`).trim()).not.toBe('');
      expect(text(lang, `teachers.items.${teacher.key}.education`).trim()).not.toBe('');
    }
    // Arabic and Urdu show names in their own script.
    if (lang === 'ar' || lang === 'ur') for (const teacher of teachers) expect(text(lang, `teachers.items.${teacher.key}.name`)).not.toMatch(/[A-Za-z]/);
  });
});

describe('localized teacher page copy', () => {
  it.each(languages)('%s has every field, placeholder and teacher', lang => {
    const english = copy.en as Copy;
    const localized = copy[lang] as Copy;
    expect(Object.keys(localized.ui).sort()).toEqual(Object.keys(english.ui).sort());
    for (const [key, value] of Object.entries(localized.ui)) {
      expect(typeof value, key).toBe('string');
      expect(value.trim(), key).not.toBe('');
      expect(placeholders(value), `${lang} ui.${key}`).toEqual(placeholders(english.ui[key as keyof Copy['ui']]));
      if (lang !== 'en') expect(value, `${lang} ui.${key} is still English`).not.toBe(english.ui[key as keyof Copy['ui']]);
    }
    expect(Object.keys(localized.teachers).sort()).toEqual(confirmed.map(teacher => teacher.key).sort());
    for (const teacher of confirmed) {
      const personal = localized.teachers[teacher.key as keyof Copy['teachers']];
      expect(Object.keys(personal).sort()).toEqual(['about', 'intro']);
      // Each introduction states that teacher's own experience figure.
      expect(personal.intro, `${lang} ${teacher.key}`).toMatch(new RegExp(`(^|\\D)${teacher.years}(\\D|$)`));
      if (lang !== 'en') {
        expect(personal.intro).not.toBe(english.teachers[teacher.key as keyof Copy['teachers']].intro);
        expect(personal.about).not.toBe(english.teachers[teacher.key as keyof Copy['teachers']].about);
      }
    }
    // Six distinct introductions rather than one repeated biography.
    const structures = confirmed.map(teacher => localized.teachers[teacher.key as keyof Copy['teachers']].intro
      .replace(teacherProfile(lang, teacher.id)!.name, '#').replace(/\d+/g, '#'));
    expect(new Set(structures).size).toBe(confirmed.length);
  });

  it('fills placeholders without leaving templates behind', () => {
    for (const { lang, id } of combinations) {
      const profile = teacherProfile(lang, id)!;
      for (const value of Object.values(profile.ui)) expect(value, `${lang} ${id}`).not.toMatch(/\{\{|\}\}/);
    }
  });
});

describe('teacher profile pages', () => {
  it.each(combinations)('$lang/teachers/$id renders the confirmed profile with localized SEO', async ({ lang, id }) => {
    const path = `teachers/${id}`;
    const url = `${siteUrl}/${lang}/${path}`;
    const profile = teacherProfile(lang, id)!;
    const localizedName = lang === 'en' ? confirmed.find(teacher => teacher.id === id)!.name : profile.name;
    expect(profile.name).toBe(localizedName);

    const metadata = await metadataFor(lang, path);
    expect(metadata.title).toBe(profile.ui.metaTitle);
    expect(metadata.description).toBe(profile.ui.metaDescription);
    expect(String(metadata.title)).toContain(profile.name);
    // The layout's title template adds the brand once.
    expect(String(metadata.title)).not.toContain('Musliman Academy');
    expect(String(metadata.description)).toContain(profile.experience);
    expect(metadata.alternates?.canonical).toBe(url);
    expect(metadata.alternates?.languages).toEqual(languageAlternates(path));
    const expected = confirmed.find(teacher => teacher.id === id)!;
    // A verified portrait is the social image; placeholders are never shared as one.
    const image = expected.portrait ? { url: `${siteUrl}/teacher-photos/${id}.jpg`, alt: profile.ui.imageAlt } : socialImage;
    expect(metadata.openGraph).toMatchObject({ url, title: profile.ui.metaTitle, description: profile.ui.metaDescription, locale: openGraphLocales[lang], images: [image] });
    expect(metadata.twitter).toMatchObject({ card: expected.portrait ? 'summary' : 'summary_large_image', title: profile.ui.metaTitle, description: profile.ui.metaDescription, images: [image] });
    expect(String(metadata.description)).toContain(profile.specialization);
    expect(String(metadata.description)).toContain(profile.languages);

    const { container } = render(<TeacherProfile lang={lang} id={id} />);
    const page = container.querySelector('.teacher-page')!;
    expect(page.getAttribute('lang')).toBe(lang);
    expect(page.getAttribute('dir')).toBe(direction(lang));
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(profile.name);
    const portrait = container.querySelector<HTMLImageElement>('.teacher-hero__portrait img')!;
    expect(portrait.getAttribute('src')).toBe(expectedPhoto(expected));
    expect(portrait.getAttribute('alt')).toBe(expected.portrait ? profile.ui.imageAlt : '');

    const facts = container.querySelector('.teacher-facts')!.textContent!;
    expect(facts).toContain(profile.experience);
    expect(facts).toContain(profile.specialization);
    for (const language of profile.languageNames) expect(facts).toContain(language);
    expect(profile.languageNames).toHaveLength(expected.languages.length);
    expect(profile.specializationNames).toHaveLength(expected.specializations.length);
    expect(profile.education.trim()).not.toBe('');
    expect(facts).toContain(profile.education);
    expect(container.querySelectorAll('.teacher-facts > div')).toHaveLength(expected.certifications.length ? 5 : 4);
    if (expected.certifications.length) expect(facts).toContain(profile.certification);
    expect(profile.experience).toContain(String(expected.years));
    if (lang === 'en') {
      expect(profile.experience).toBe(`${expected.years}+ Years`);
      expect(profile.education).toBe(expected.education);
      expect(profile.intro + profile.about).not.toMatch(/Tajweed/);
    }

    // The free trial is general: the form has no teacher field, so no teacher is passed.
    const cta = within(container.querySelector('.teacher-hero')! as HTMLElement).getByRole('link', { name: new RegExp(profile.ui.cta) });
    expect(cta.getAttribute('href')).toBe(`/${lang}#book-trial`);
    for (const link of Array.from(container.querySelectorAll<HTMLAnchorElement>('main a'))) {
      expect(link.getAttribute('href'), link.textContent ?? '').toMatch(new RegExp(`^/${lang}(/|#|$)`));
      expect(link.textContent?.trim()).toBeTruthy();
    }
    const subjectLinks = Array.from(container.querySelectorAll<HTMLAnchorElement>('.teacher-subject__link')).map(link => link.getAttribute('href'));
    expect(subjectLinks).toEqual(expected.specializations.filter(key => courseSlugs[key]).map(key => `/${lang}/programs/${courseSlugs[key]}`));
    for (const subject of subjectLinks) expect(paths).toContain(subject!.slice(lang.length + 2));
    const related = Array.from(container.querySelectorAll<HTMLAnchorElement>('.teacher-profile-card__link')).map(link => link.getAttribute('href'));
    expect(related).toEqual(confirmed.filter(teacher => teacher.id !== id).map(teacher => `/${lang}/teachers/${teacher.id}`));
    expect(container.querySelectorAll('.teacher-faq details')).toHaveLength(5);
    expect(container.querySelectorAll('.teacher-steps li')).toHaveLength(4);

    const structured = Array.from(container.querySelectorAll('script[type="application/ld+json"]')).map(script => JSON.parse(script.textContent || '{}'));
    expect(structured.find(data => data['@type'] === 'BreadcrumbList')?.itemListElement.map((item: { item: string }) => item.item))
      .toEqual([`${siteUrl}/${lang}`, `${siteUrl}/${lang}/teachers`, url]);
    const person = structured.find(data => data['@type'] === 'ProfilePage')?.mainEntity;
    expect(person).toMatchObject({ '@type': 'Person', name: profile.name, url, knowsLanguage: expected.languages.map(language => languageCodes[language]), knowsAbout: profile.specializationNames });
    if (expected.portrait) expect(person.image).toBe(`${siteUrl}/teacher-photos/${id}.jpg`);
    else expect(person).not.toHaveProperty('image');
    // Nothing beyond the visible, confirmed facts.
    for (const field of ['sameAs', 'award', 'alumniOf', 'hasCredential', 'aggregateRating', 'review']) expect(person).not.toHaveProperty(field);

    const text = page.textContent ?? '';
    expect(text).not.toMatch(/\{\{|\[object Object\]|teachers\.items\.|faq\.q\d|how\.steps/);
    if (lang !== 'en') {
      const english = teacherProfile('en', id)!;
      for (const value of [english.intro, english.about, english.ui.cta, english.ui.faqHeading, english.ui.howHeading, en.faq.q4.question, en.how.steps.freeTrial.title, 'View course', 'Experience']) {
        expect(text, `${lang} shows "${value}"`).not.toContain(value);
      }
    }
  });

  it('uses unique titles and descriptions for all 42 profiles', async () => {
    const all = await Promise.all(combinations.map(({ lang, id }) => metadataFor(lang, `teachers/${id}`)));
    expect(new Set(all.map(metadata => metadata.title)).size).toBe(combinations.length);
    expect(new Set(all.map(metadata => metadata.description)).size).toBe(combinations.length);

    // As rendered, through the layout's title template: the full name, the
    // brand exactly once, and short enough that search results rarely cut it.
    const template = (layoutMetadata.title as { template: string }).template;
    const rendered = all.map(metadata => template.replace('%s', String(metadata.title)));
    expect(new Set(rendered).size).toBe(combinations.length);
    rendered.forEach((title, index) => {
      const { lang, id } = combinations[index];
      expect(title).toContain(teacherProfile(lang, id)!.name);
      expect(title.split('Musliman Academy')).toHaveLength(2);
      expect(title.length).toBeLessThanOrEqual(70);
    });
  });

  it.each(languages)('/%s/teachers links every card to its localized profile', async lang => {
    const { container } = render(await Page({ params: Promise.resolve({ lang, segments: ['teachers'] }) }));
    const cards = Array.from(container.querySelectorAll('.teacher-directory .teacher-profile-card'));
    expect(cards).toHaveLength(confirmed.length);
    for (const [index, card] of cards.entries()) {
      const links = card.querySelectorAll('a');
      // One link per card, never wrapped around other controls.
      expect(links).toHaveLength(1);
      expect(links[0].getAttribute('href')).toBe(`/${lang}/teachers/${confirmed[index].id}`);
      expect(links[0].textContent).toBe(teacherProfile(lang, confirmed[index].id)!.name);
      expect(card.querySelector('img')?.getAttribute('src')).toBe(expectedPhoto(confirmed[index]));
    }
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('lists every teacher profile once in the sitemap with reciprocal alternates', () => {
    const entries = sitemap();
    for (const { lang, id } of combinations) {
      const matches = entries.filter(entry => entry.url === `${siteUrl}/${lang}/teachers/${id}`);
      expect(matches).toHaveLength(1);
      expect(matches[0].alternates?.languages).toEqual(languageAlternates(`teachers/${id}`));
    }
    expect(entries.some(entry => entry.url.includes('teacher-photos'))).toBe(false);
    expect(entries.filter(entry => entry.url.includes('/teachers/'))).toHaveLength(confirmed.length * languages.length);
    for (const id of retiredTeacherIds) expect(entries.some(entry => entry.url.includes(id))).toBe(false);
  });
});
