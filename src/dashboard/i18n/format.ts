/**
 * Language-aware formatting for the dashboard (Phase 2, decision 6):
 * - English keeps its existing en-US formats;
 * - Arabic uses Arabic month/day names and ص/م, always with Latin digits (0–9);
 * - time zones are explicit when a value belongs to a specific zone.
 */
export type DashboardLang = 'en' | 'ar';

export const localeFor = (language: DashboardLang) => (language === 'ar' ? 'ar-EG-u-nu-latn' : 'en-US');

/** The language currently on the page (set by DashboardLanguageProvider on <html lang>). */
export function currentLanguage(): DashboardLang {
  if (typeof document === 'undefined') return 'en';
  return document.documentElement.lang?.startsWith('ar') ? 'ar' : 'en';
}

type DateInput = string | number | Date | null | undefined;
const toDate = (value: DateInput) => {
  if (value === null || value === undefined || value === '') return null;
  // A bare calendar date (YYYY-MM-DD) is a day, not an instant: read it as local noon so no zone shifts it.
  const date = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export function formatDate(value: DateInput, options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' }, language: DashboardLang = currentLanguage(), fallback = '—') {
  const date = toDate(value);
  return date ? new Intl.DateTimeFormat(localeFor(language), { numberingSystem: 'latn', ...options }).format(date) : fallback;
}

export function formatTime(value: DateInput, options: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }, language: DashboardLang = currentLanguage(), fallback = '—') {
  return formatDate(value, options, language, fallback);
}

export function formatDateTime(value: DateInput, options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, language: DashboardLang = currentLanguage(), fallback = '—') {
  return formatDate(value, options, language, fallback);
}

export function formatNumber(value: number | null | undefined, options: Intl.NumberFormatOptions = {}, language: DashboardLang = currentLanguage(), fallback = '—') {
  if (value === null || value === undefined || Number.isNaN(value)) return fallback;
  return new Intl.NumberFormat(localeFor(language), { numberingSystem: 'latn', ...options } as Intl.NumberFormatOptions).format(value);
}

/** Money in one currency. Never add amounts of different currencies together before calling this. */
export function formatMoney(amount: number | null | undefined, currency: string | null | undefined, language: DashboardLang = currentLanguage(), options: Intl.NumberFormatOptions = {}) {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—';
  const code = currency && /^[A-Z]{3}$/.test(currency) ? currency : null;
  if (!code) return `${formatNumber(amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 }, language)} (${language === 'ar' ? 'بدون عملة' : 'no currency'})`;
  return new Intl.NumberFormat(localeFor(language), { style: 'currency', currency: code, numberingSystem: 'latn', ...options } as Intl.NumberFormatOptions).format(amount);
}

export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

/**
 * Picks the grammatical form for a count. Forms may contain {{count}}.
 * English uses one/other; Arabic uses zero/one/two/few/many/other.
 */
export function plural(count: number, forms: PluralForms, language: DashboardLang = currentLanguage()) {
  const rule = new Intl.PluralRules(language === 'ar' ? 'ar' : 'en').select(count);
  const form = forms[rule] ?? forms.other;
  return form.split('{{count}}').join(formatNumber(count, {}, language));
}
