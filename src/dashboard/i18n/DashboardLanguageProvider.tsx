import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { translate, type TranslateParams } from './translate';

export type DashboardLanguage = 'en' | 'ar';

const STORAGE_KEY = 'musliman-dashboard-language';

type DashboardLanguageContextValue = {
  language: DashboardLanguage;
  direction: 'ltr' | 'rtl';
  setLanguage: (language: DashboardLanguage) => void;
  t: (message: string, params?: TranslateParams) => string;
};

const defaultLanguageContext: DashboardLanguageContextValue = {
  language: 'en',
  direction: 'ltr',
  setLanguage: () => undefined,
  t(message, params) {
    let result = message;
    Object.entries(params || {}).forEach(([key, value]) => {
      result = result.split(`{{${key}}}`).join(String(value));
    });
    return result;
  },
};

const DashboardLanguageContext = createContext<DashboardLanguageContextValue>(defaultLanguageContext);

function getInitialLanguage(): DashboardLanguage {
  if (typeof window === 'undefined') return 'en';
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === 'en' || saved === 'ar') return saved;
  return document.documentElement.lang.startsWith('ar') ? 'ar' : 'en';
}

function applyDocumentLanguage(language: DashboardLanguage) {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  }
  return language;
}

export function DashboardLanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<DashboardLanguage>(() => applyDocumentLanguage(getInitialLanguage()));
  const direction = language === 'ar' ? 'rtl' : 'ltr';
  // Update <html lang> before the next render, so dates and numbers formatted during that render
  // (i18n/format.ts reads the document language) already use the new language.
  const setLanguage = useCallback((next: DashboardLanguage) => setLanguageState(applyDocumentLanguage(next)), []);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, language);
    document.documentElement.lang = language;
    document.documentElement.dir = direction;
  }, [direction, language]);

  const context = useMemo<DashboardLanguageContextValue>(
    () => ({
      language,
      direction,
      setLanguage,
      t(message, params) {
        return translate(language, message, params);
      },
    }),
    [direction, language, setLanguage],
  );

  return (
    <DashboardLanguageContext.Provider value={context}>
      <div className="dashboard-language-root" dir={direction} lang={language}>
        {children}
      </div>
    </DashboardLanguageContext.Provider>
  );
}

export function useDashboardLanguage() {
  return useContext(DashboardLanguageContext);
}

export function DashboardText({ children }: { children: string }) {
  const { t } = useDashboardLanguage();
  return <>{t(children)}</>;
}

export function DashboardLanguageSelect({ className = '' }: { className?: string }) {
  const { language, setLanguage, t } = useDashboardLanguage();

  return (
    <label className={`dashboard-language-select ${className}`.trim()}>
      <span className="dashboard-sr-only">{t('Language')}</span>
      <select
        aria-label={t('Language')}
        value={language}
        onChange={(event) => setLanguage(event.target.value as DashboardLanguage)}
      >
        <option value="en">English</option>
        <option value="ar">العربية</option>
      </select>
    </label>
  );
}
