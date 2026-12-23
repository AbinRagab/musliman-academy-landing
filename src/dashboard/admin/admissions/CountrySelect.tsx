import { useMemo } from 'react';
import { useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import { countryCode, countryLabel, countryOptions } from '../../i18n/countries';

/**
 * Country field (Phase 4C). Names show in the page language; the value saved is the English name, as existing
 * records store it. A stored value that is not exactly one of the listed names is kept as its own option.
 */
export default function CountrySelect({ name = 'country', defaultValue = '' }: { name?: string; defaultValue?: string | null }) {
  const { language, t } = useDashboardLanguage();
  const options = useMemo(() => countryOptions(language), [language]);
  const stored = (defaultValue ?? '').trim();
  // The stored text stays selected exactly as stored, so saving other edits never rewrites it.
  const listed = options.some((option) => option.value === stored);
  const storedLabel = stored && !listed ? `${stored}${countryCode(stored) ? ` (${countryLabel(stored, language)})` : ''}` : '';
  return (
    <label>
      <span>{t('Country')}</span>
      <select name={name} defaultValue={stored}>
        <option value="">{t('Not known yet')}</option>
        {storedLabel && <option value={stored}>{storedLabel}</option>}
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  );
}
