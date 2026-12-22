import { arabic, arabicPlurals } from './ar';
import { englishPlurals } from './pluralsEnglish';

export type TranslateParams = Record<string, string | number>;

function countOf(params?: TranslateParams): number | null {
  const value = params?.count;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  return null;
}

/**
 * Translates dashboard text. When `count` is passed, the plural form for that number is used
 * (`<text>|one`, `|two`, `|few`, ...) before falling back to the ordinary entry.
 */
export function translate(language: 'en' | 'ar', message: string, params?: TranslateParams): string {
  const count = countOf(params);
  let result: string | undefined;
  if (count !== null) {
    const rule = new Intl.PluralRules(language).select(count);
    result = (language === 'ar' ? arabicPlurals : englishPlurals)[`${message}|${rule}`];
  }
  if (result === undefined) result = language === 'ar' ? arabic[message] || message : message;
  Object.entries(params || {}).forEach(([key, value]) => {
    result = (result as string).split(`{{${key}}}`).join(String(value));
  });
  return result;
}
