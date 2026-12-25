import { FormEvent, KeyboardEvent, MouseEvent, MouseEventHandler, TouchEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ImgHTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import { FaFacebookF, FaInstagram, FaLinkedinIn, FaTiktok, FaYoutube } from 'react-icons/fa6';
import type { IconType } from 'react-icons';
import Icon, { IconName } from '../components/Icon';
import LanguageSwitcher from '../components/LanguageSwitcher';
import Logo from '../components/Logo';
import { supportedLanguages, type SupportedLanguage } from '../i18n';
import { buildWebsiteLeadPayload, type LandingBookingLeadData } from './services/leadPayload';
import { trackGtmGenerateLead } from './services/googleTagManager';
import { captureMarketingAttribution, getMarketingAttribution } from './services/marketingAttribution';
import { getMetaLeadTrackingData, trackMetaEvent, trackWhatsAppContact } from './services/metaPixel';
import { getTurnstileSiteKey } from './services/turnstile';
import { submitWebsiteLeadToCrm } from './services/websiteLeadService';
import { GoogleSheetBackupDisabledError, sendGoogleSheetBackup } from './services/googleSheetBackup';
import TurnstileWidget, { type TurnstileHandle } from './TurnstileWidget';
import { applyPageSeo } from './seo';
import {
  bookingProgramOptions,
  contact,
  countryOptions,
  faqs,
  howSteps,
  landingTeachers,
  teacherImage,
  navLinks,
  pricingData,
  programs as sitePrograms,
  reasons,
  testimonials,
  trainingBadges,
  trainingIncludes,
  type PricingCurrency,
} from './data/siteData';

type Theme = 'light' | 'dark';
type BookingType = 'trial' | 'training';
type DecorationVariant = 'light' | 'dark';
type DecorationType = 'hero' | 'trial' | 'about' | 'programs' | 'pricing' | 'why' | 'testimonials' | 'steps' | 'training' | 'faq' | 'footer' | 'default';
type OptimizedImage = {
  webp: string;
  width: number;
  height: number;
};
type TestimonialItem = (typeof testimonials)[number] & {
  flag?: string;
  flagImage?: string;
  isDemo?: boolean;
  photo?: string;
  image?: string;
  rating?: number;
};

type DecorationItem =
  | { kind: 'icon'; icon: IconName; className: string }
  | { kind: 'arch'; className: string }
  | { kind: 'crescent'; className: string };
type BookingLeadData = LandingBookingLeadData;

// TODO: move this URL to an environment variable before production if needed.
const WHATSAPP_NUMBER = '+0201038331058';
let marketingAttributionCaptured = false;
const faqSocialLinks: Array<{ name: string; url: string; className: string; icon: IconType }> = [
  {
    name: 'Facebook',
    url: 'https://www.facebook.com/muslimanacademy',
    className: 'facebook',
    icon: FaFacebookF,
  },
  {
    name: 'Instagram',
    url: 'https://www.instagram.com/muslimanacademy/',
    className: 'instagram',
    icon: FaInstagram,
  },
  {
    name: 'LinkedIn',
    url: 'https://www.linkedin.com/company/musliman-academy/',
    className: 'linkedin',
    icon: FaLinkedinIn,
  },
  {
    name: 'TikTok',
    url: 'https://www.tiktok.com/@muslimanacademy',
    className: 'tiktok',
    icon: FaTiktok,
  },
  {
    name: 'YouTube',
    url: 'https://www.youtube.com/@muslimanacademy',
    className: 'youtube',
    icon: FaYoutube,
  },
];

const faqIcons: IconName[] = ['laptop', 'book', 'users', 'gift', 'clipboardCheck', 'user'];
const experienceOptions = ['none', 'lessThanOne', 'oneToTwo', 'threePlus'];
const qualificationOptions = ['quranTeacher', 'arabicTeacher', 'islamicStudiesTeacher', 'ijazahHolder', 'studentOfKnowledge', 'other'];
const trainingGoalOptions = ['teachNonArabic', 'onlineTeaching', 'lessonPlanning', 'studentFollowUp', 'joinAcademy', 'other'];
const preferredTimeOptions = ['morning', 'afternoon', 'evening', 'flexible'];
const heroLanguageTranslationKeys: Record<SupportedLanguage, string> = {
  en: 'language.english',
  ar: 'language.arabic',
  es: 'language.spanish',
  de: 'language.german',
  it: 'language.italian',
  ur: 'language.urdu',
  tr: 'language.turkish',
};
const pricingTrackTranslationKeys: Record<string, string> = {
  'Tarteel Qaidah': 'programs.items.tarteelQaidah.title',
  'Arabic Language': 'programs.items.arabicLanguage.title',
  'Islamic Values for Children': 'programs.items.islamicValues.title',
  'Quran Reading': 'programs.items.quranReading.title',
  Tajweed: 'programs.items.tajweed.title',
  'Islamic Studies': 'programs.items.islamicStudies.title',
  'Quran Memorization': 'programs.items.quranMemorization.title',
  'Quran Tafseer': 'programs.items.quranTafseer.title',
  'Teacher Training': 'footer.teacherTraining',
};
const countryCodeOverrides: Record<string, string> = {
  Bolivia: 'BO',
  Brunei: 'BN',
  'Cabo Verde': 'CV',
  Congo: 'CG',
  'Democratic Republic of the Congo': 'CD',
  'Ivory Coast': 'CI',
  Kosovo: 'XK',
  Laos: 'LA',
  Micronesia: 'FM',
  Moldova: 'MD',
  'North Korea': 'KP',
  Palestine: 'PS',
  Russia: 'RU',
  'South Korea': 'KR',
  Syria: 'SY',
  Taiwan: 'TW',
  Tanzania: 'TZ',
  Turkey: 'TR',
  'Vatican City': 'VA',
  Vietnam: 'VN',
};
const arabicCountryNameOverrides: Record<string, string> = {
  'Antigua and Barbuda': 'أنتيغوا وباربودا',
  'Bosnia and Herzegovina': 'البوسنة والهرسك',
  Myanmar: 'ميانمار',
  'Saint Kitts and Nevis': 'سانت كيتس ونيفيس',
  'Saint Lucia': 'سانت لوسيا',
  'Saint Vincent and the Grenadines': 'سانت فنسنت والغرينادين',
  'Sao Tome and Principe': 'ساو تومي وبرينسيبي',
  'Trinidad and Tobago': 'ترينيداد وتوباغو',
};
let countryCodeByEnglishName: Map<string, string> | null = null;

function getCountryCodeByEnglishName() {
  if (countryCodeByEnglishName) {
    return countryCodeByEnglishName;
  }

  const displayNames = new Intl.DisplayNames(['en'], { type: 'region' });
  const entries: Array<[string, string]> = [];

  for (let first = 65; first <= 90; first += 1) {
    for (let second = 65; second <= 90; second += 1) {
      const code = `${String.fromCharCode(first)}${String.fromCharCode(second)}`;
      const name = displayNames.of(code);

      if (name && name !== code) {
        entries.push([name, code]);
      }
    }
  }

  countryCodeByEnglishName = new Map(entries);
  return countryCodeByEnglishName;
}

function getLocalizedCountryName(country: string, language: string, otherLabel: string) {
  if (country === 'Other') {
    return otherLabel;
  }

  const normalizedLanguage = language.toLowerCase();

  // Keep the server-rendered English labels deterministic. Node and browsers can
  // ship different ICU region names (for example, Palestine vs Palestinian
  // Territories), which otherwise causes a hydration text mismatch.
  if (normalizedLanguage.startsWith('en')) {
    return country;
  }

  if (normalizedLanguage.startsWith('ar') && arabicCountryNameOverrides[country]) {
    return arabicCountryNameOverrides[country];
  }

  try {
    const countryCode = countryCodeOverrides[country] || getCountryCodeByEnglishName().get(country);
    return countryCode
      ? new Intl.DisplayNames([normalizedLanguage], { type: 'region' }).of(countryCode) || country
      : country;
  } catch {
    return country;
  }
}
const aboutBenefits: Array<{ key: string; icon: IconName }> = [
  { key: 'oneOnOne', icon: 'users' },
  { key: 'personalizedPlan', icon: 'route' },
  { key: 'realTimeFeedback', icon: 'messageCircle' },
  { key: 'flexibleSchedule', icon: 'clock' },
  { key: 'progressTracking', icon: 'progress' },
];
const aboutVideos = [{ id: 'hfY3wG7ddbQ', title: 'Musliman Academy introduction' }, { id: 'ICcrCVQXy8c', title: 'Musliman Academy video' }] as const;
const imageAssets: Record<string, OptimizedImage> = {
  '/assets/hero-bg.png': { webp: '/assets/optimized/hero-bg.webp', width: 1672, height: 941 },
  '/assets/about-visual.png': { webp: '/assets/optimized/about-visual.webp', width: 1086, height: 1448 },
  '/assets/why-choose-visual.png': { webp: '/assets/optimized/why-choose-visual.webp', width: 1120, height: 1094 },
  '/assets/teacher-training-visual.jpg': { webp: '/assets/optimized/teacher-training-visual.webp', width: 1122, height: 1402 },
  '/assets/programs/quran-reading.png': { webp: '/assets/optimized/programs/quran-reading.webp', width: 416, height: 520 },
  '/assets/programs/tarteel-qaidah.png': { webp: '/assets/optimized/programs/tarteel-qaidah.webp', width: 416, height: 520 },
  '/assets/programs/quran-memorization.png': { webp: '/assets/optimized/programs/quran-memorization.webp', width: 416, height: 520 },
  '/assets/programs/tajweed.png': { webp: '/assets/optimized/programs/tajweed.webp', width: 416, height: 520 },
  '/assets/programs/quran-tafseer.png': { webp: '/assets/optimized/programs/quran-tafseer.webp', width: 416, height: 520 },
  '/assets/programs/arabic-language.png': { webp: '/assets/optimized/programs/arabic-language.webp', width: 416, height: 520 },
  '/assets/programs/islamic-studies.png': { webp: '/assets/optimized/programs/islamic-studies.webp', width: 416, height: 520 },
  '/assets/programs/islamic-values-children.png': { webp: '/assets/optimized/programs/islamic-values-children.webp', width: 416, height: 520 },
};
type OptimizedPictureProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'width' | 'height'> & {
  src: string;
  alt: string;
};

export function OptimizedPicture({ src, alt, loading = 'lazy', decoding = 'async', ...imageProps }: OptimizedPictureProps) {
  const optimizedImage = imageAssets[src];

  return (
    <picture>
      {optimizedImage && <source srcSet={optimizedImage.webp} type="image/webp" />}
      <img
        src={src}
        alt={alt}
        width={optimizedImage?.width}
        height={optimizedImage?.height}
        loading={loading}
        decoding={decoding}
        {...imageProps}
      />
    </picture>
  );
}

export function SectionBadge({ icon, children, dark = false }: { icon?: IconName; children: string; dark?: boolean }) {
  return (
    <div className={`section-badge ${dark ? 'section-badge--dark' : ''}`}>
      {icon && <Icon name={icon} />}
      <span>{children}</span>
    </div>
  );
}

export function Button({ href, children, icon = 'calendar', className = '', onClick }: { href: string; children: string; icon?: IconName; className?: string; onClick?: MouseEventHandler<HTMLAnchorElement> }) {
  return (
    <a className={`btn btn-primary ${className}`} href={href} onClick={onClick}>
      <Icon name={icon} />
      <span>{children}</span>
    </a>
  );
}

function ThemeToggle({ theme, onToggle, className = '' }: { theme: Theme; onToggle: () => void; className?: string }) {
  const { t } = useTranslation();
  const nextTheme = theme === 'dark' ? 'light' : 'dark';

  return (
    <button
      className={`theme-toggle ${className}`}
      type="button"
      onClick={onToggle}
      aria-label={t('aria.switchToTheme', { theme: t(`theme.${nextTheme}`) })}
      aria-pressed={theme === 'dark'}
    >
      <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
      <span>{theme === 'dark' ? t('theme.light') : t('theme.dark')}</span>
    </button>
  );
}

export function Navbar({
  theme,
  onToggleTheme,
  onSelectBookingType,
  anchorPrefix = '',
  bookingHref = '#book-trial',
  logoHref = '#home',
  scrollToBooking = true,
  linkOverrides = {},
  languageHref,
  onMenuOpenChange,
}: {
  theme: Theme;
  onToggleTheme: () => void;
  onSelectBookingType?: (type: BookingType) => void;
  anchorPrefix?: string;
  bookingHref?: string;
  logoHref?: string;
  scrollToBooking?: boolean;
  linkOverrides?: Record<string, string>;
  languageHref?: (language: SupportedLanguage) => string;
  onMenuOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const logoVariant = theme === 'dark' ? 'light' : 'dark';
  const panelId = useId();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    onMenuOpenChange?.(open);
  }, [open, onMenuOpenChange]);

  useEffect(() => {
    if (!open) {
      return;
    }

    // The panel is still sliding in from off-screen, so focusing without
    // preventScroll would scroll the page sideways and back.
    panelRef.current?.querySelector<HTMLElement>('.mobile-panel__top .menu-button')?.focus({ preventScroll: true });

    function closeOnOutsidePointer(event: PointerEvent) {
      if (!panelRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    // The panel only exists in the compact layouts; widening the window closes it.
    function closeWhenMenuHidden() {
      if (menuButtonRef.current && getComputedStyle(menuButtonRef.current).display === 'none') {
        setOpen(false);
      }
    }

    document.addEventListener('pointerdown', closeOnOutsidePointer);
    window.addEventListener('resize', closeWhenMenuHidden);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      window.removeEventListener('resize', closeWhenMenuHidden);
    };
  }, [open]);

  function closeMenu() {
    setOpen(false);
    menuButtonRef.current?.focus();
  }

  // The open panel covers the page, so keyboard focus stays inside it until it closes.
  function handlePanelKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      return;
    }

    if (event.key !== 'Tab' || !panelRef.current) {
      return;
    }

    const focusable = Array.from(panelRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'))
      .filter((element) => !element.closest('[hidden]'));
    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  function getAnchorHref(href: string) {
    return linkOverrides[href] || (href.startsWith('#') ? `${anchorPrefix}${href}` : href);
  }

  function handleBookTrialClick(closeMenu = false): MouseEventHandler<HTMLAnchorElement> {
    return (event) => {
      onSelectBookingType?.('trial');

      if (closeMenu) {
        setOpen(false);
      }

      if (!scrollToBooking) {
        return;
      }

      event.preventDefault();
      document.getElementById('book-trial')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  }

  return (
    <header className="navbar">
      <div className="container navbar__inner">
        <Logo variant={logoVariant} href={logoHref} />
        <nav className="navbar__links" aria-label={t('aria.mainNavigation')}>
          {navLinks.map((link) => (
            <a key={link.href} href={getAnchorHref(link.href)}>{t(link.labelKey)}</a>
          ))}
        </nav>
        <div className="navbar__actions">
          <a className="whatsapp-circle" href={`https://wa.me/${contact.whatsappNumber}`} aria-label={t('aria.contactWhatsapp')} target="_blank" rel="noreferrer" onClick={trackWhatsAppContact}>
            <Icon name="whatsapp" />
          </a>
          <ThemeToggle theme={theme} onToggle={onToggleTheme} />
          <LanguageSwitcher getLanguageHref={languageHref} />
          <Button href={bookingHref} onClick={handleBookTrialClick()}>{t('nav.bookFreeTrial')}</Button>
          <button
            className="menu-button"
            type="button"
            ref={menuButtonRef}
            aria-label={t('aria.openMenu')}
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen(true)}
          >
            <Icon name="menu" />
          </button>
        </div>
      </div>
      <div
        className={`mobile-panel ${open ? 'is-open' : ''}`}
        id={panelId}
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('aria.mainNavigation')}
        inert={!open}
        onKeyDown={handlePanelKeyDown}
      >
        <div className="mobile-panel__top">
          <Logo variant={logoVariant} href={logoHref} />
          <button className="menu-button" type="button" aria-label={t('aria.closeMenu')} onClick={closeMenu}>
            <Icon name="x" />
          </button>
        </div>
        {navLinks.map((link) => (
          <a key={link.href} href={getAnchorHref(link.href)} onClick={() => setOpen(false)}>{t(link.labelKey)}</a>
        ))}
        <LanguageSwitcher className="language-switcher--mobile" getLanguageHref={languageHref} />
        <ThemeToggle theme={theme} onToggle={onToggleTheme} className="theme-toggle--mobile" />
        <Button
          href={bookingHref}
          className="mobile-panel__cta"
          onClick={handleBookTrialClick(true)}
        >
          {t('nav.bookFreeTrial')}
        </Button>
      </div>
    </header>
  );
}

function WhyChooseVisual() {
  const { t } = useTranslation();

  return (
    <div className="why-top__visual">
      <OptimizedPicture
        src="/assets/why-choose-visual.png"
        alt={t('whyChoose.visualAlt')}
        loading="lazy"
        decoding="async"
      />
    </div>
  );
}

function getWhyCardsPerPage() {
  if (typeof window === 'undefined') {
    return 4;
  }

  if (window.innerWidth <= 640) {
    return 1;
  }

  if (window.innerWidth <= 1024) {
    return 2;
  }

  return 4;
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const sectionDecorationItems: Record<DecorationType, DecorationItem[]> = {
  hero: [
    { kind: 'arch', className: 'decor-arch--hero' },
    { kind: 'crescent', className: 'decor-crescent--hero is-accent' },
    { kind: 'icon', icon: 'star', className: 'decor-icon--star decor-icon--sm decor-pos--hero-star-one' },
    { kind: 'icon', icon: 'star', className: 'decor-icon--star decor-icon--sm decor-pos--hero-star-two is-accent' },
  ],
  trial: [
    { kind: 'icon', icon: 'book', className: 'decor-icon--book decor-icon--md decor-pos--trial-book is-accent' },
    { kind: 'crescent', className: 'decor-crescent--trial' },
    { kind: 'icon', icon: 'star', className: 'decor-icon--star decor-icon--sm decor-pos--trial-star is-accent' },
  ],
  about: [
    { kind: 'icon', icon: 'bookMarked', className: 'decor-icon--about-mark decor-icon--xl decor-pos--about-mark is-accent' },
    { kind: 'icon', icon: 'globe', className: 'decor-icon--globe decor-icon--md decor-pos--about-globe' },
    { kind: 'crescent', className: 'decor-crescent--about is-accent' },
  ],
  programs: [
    { kind: 'icon', icon: 'book', className: 'decor-icon--book decor-icon--lg decor-pos--programs-book' },
    { kind: 'icon', icon: 'languages', className: 'decor-icon--arabic decor-icon--md decor-pos--programs-arabic is-accent' },
    { kind: 'icon', icon: 'star', className: 'decor-icon--star decor-icon--sm decor-pos--programs-star is-accent' },
  ],
  pricing: [
    { kind: 'icon', icon: 'calendar', className: 'decor-icon--calendar decor-icon--lg decor-pos--pricing-calendar is-accent' },
    { kind: 'icon', icon: 'award', className: 'decor-icon--award decor-icon--md decor-pos--pricing-award' },
    { kind: 'crescent', className: 'decor-crescent--pricing is-accent' },
  ],
  why: [
    { kind: 'arch', className: 'decor-arch--why' },
    { kind: 'icon', icon: 'shieldCheck', className: 'decor-icon--shield decor-icon--lg decor-pos--why-shield' },
    { kind: 'icon', icon: 'star', className: 'decor-icon--star decor-icon--sm decor-pos--why-star is-accent' },
  ],
  testimonials: [
    { kind: 'icon', icon: 'messageCircle', className: 'decor-icon--message decor-icon--lg decor-pos--testimonials-message is-accent' },
    { kind: 'icon', icon: 'star', className: 'decor-icon--star decor-icon--sm decor-pos--testimonials-star' },
    { kind: 'crescent', className: 'decor-crescent--testimonials is-accent' },
  ],
  steps: [
    { kind: 'icon', icon: 'calendar', className: 'decor-icon--calendar decor-icon--lg decor-pos--steps-calendar' },
    { kind: 'icon', icon: 'book', className: 'decor-icon--book decor-icon--md decor-pos--steps-book is-accent' },
    { kind: 'icon', icon: 'star', className: 'decor-icon--star decor-icon--sm decor-pos--steps-star is-accent' },
  ],
  training: [
    { kind: 'arch', className: 'decor-arch--training' },
    { kind: 'icon', icon: 'graduationCap', className: 'decor-icon--graduation decor-icon--lg decor-pos--training-teacher' },
    { kind: 'icon', icon: 'award', className: 'decor-icon--certificate decor-icon--md decor-pos--training-certificate is-accent' },
    { kind: 'icon', icon: 'book', className: 'decor-icon--book decor-icon--md decor-pos--training-book' },
  ],
  faq: [
    { kind: 'icon', icon: 'question', className: 'decor-icon--help decor-icon--lg decor-pos--faq-help' },
    { kind: 'crescent', className: 'decor-crescent--faq is-accent' },
    { kind: 'icon', icon: 'star', className: 'decor-icon--star decor-icon--sm decor-pos--faq-star is-accent' },
  ],
  footer: [
    { kind: 'arch', className: 'decor-arch--footer' },
    { kind: 'crescent', className: 'decor-crescent--footer is-accent' },
    { kind: 'icon', icon: 'book', className: 'decor-icon--book decor-icon--md decor-pos--footer-book' },
    { kind: 'icon', icon: 'star', className: 'decor-icon--star decor-icon--sm decor-pos--footer-star is-accent' },
  ],
  default: [
    { kind: 'icon', icon: 'book', className: 'decor-icon--book decor-icon--md decor-pos--default-book is-accent' },
    { kind: 'icon', icon: 'star', className: 'decor-icon--star decor-icon--sm decor-pos--default-star' },
  ],
};

function SectionDecorations({ variant = 'light', type = 'default' }: { variant?: DecorationVariant; type?: DecorationType }) {
  return (
    <div className={`section-decorations section-decorations--${variant} section-decorations--${type}`} aria-hidden="true">
      {sectionDecorationItems[type].map((item, index) => {
        if (item.kind === 'arch') {
          return <span className={`decor-arch ${item.className}`} key={`${item.kind}-${index}`} />;
        }

        if (item.kind === 'crescent') {
          return <span className={`decor-crescent ${item.className}`} key={`${item.kind}-${index}`} />;
        }

        return (
          <span className={`decor-icon ${item.className}`} key={`${item.icon}-${index}`}>
            <Icon name={item.icon} />
          </span>
        );
      })}
    </div>
  );
}

function HeroSection({ onSelectBookingType }: { onSelectBookingType: (type: BookingType) => void }) {
  const { t } = useTranslation();
  const eyebrow = [
    t('hero.eyebrow.live'),
    t('hero.eyebrow.personalized'),
    t('hero.eyebrow.trusted'),
  ].join(' · ');

  function handleBookTrialClick(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    onSelectBookingType('trial');
    document.getElementById('book-trial')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  return (
    <section className="hero section-dark" id="home">
      <div className="hero__overlay" />
      <div className="hero__pattern" />
      <div className="container hero__inner">
        <div className="hero__content">
          <div className="hero__eyebrow">{eyebrow}</div>
          <h1>
            {t('hero.headlineLine1')}
            <br />
            {t('hero.headlineLine2')} <span>{t('hero.headlineAccent')}</span>
          </h1>
          <p>{t('hero.description')}</p>
          <div className="hero__actions">
            <Button href="#book-trial" icon="calendar" className="hero__cta" onClick={handleBookTrialClick}>{t('hero.cta')}</Button>
            <a className="btn hero__cta-secondary" href="#programs">
              <Icon name="bookOpen" />
              <span>{t('hero.secondaryCta')}</span>
            </a>
          </div>
          <div className="hero-languages" aria-label={t('hero.languagesTitle')}>
            <span className="hero-languages__title">{t('hero.languagesTitle')}</span>
            <div className="hero-languages__list">
              {supportedLanguages.map((language) => (
                <span className="hero-languages__item" key={language}>{t(heroLanguageTranslationKeys[language])}</span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

export function SearchableCountryInput({ invalid }: { invalid: boolean }) {
  const { t, i18n } = useTranslation();
  const listId = useId();
  const [query, setQuery] = useState('');
  const options = countryOptions.map((value) => ({
    value,
    label: getLocalizedCountryName(value, i18n.resolvedLanguage || i18n.language, t('booking.options.country.other')),
  }));
  const normalize = (value: string) => value.trim().normalize('NFKC').toLocaleLowerCase();
  const selected = options.find((option) => normalize(option.label) === normalize(query) || normalize(option.value) === normalize(query));
  return <>
    <input type="text" list={listId} value={query} autoComplete="off" placeholder={t('booking.placeholders.country')}
      aria-invalid={invalid} onChange={(event) => setQuery(event.target.value)} />
    <datalist id={listId}>{options.map((option) => <option key={option.value} value={option.label} />)}</datalist>
    <input type="hidden" name="country" value={selected?.value || ''} />
  </>;
}

function BookingSection({ activeBookingType, onBookingTypeChange, requestedProgram }: { activeBookingType: BookingType; onBookingTypeChange: (type: BookingType) => void; requestedProgram?: string }) {
  const { t, i18n } = useTranslation();
  const preselectedProgram = bookingProgramOptions.some((program) => program.key === requestedProgram) ? requestedProgram : '';
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submittedLead, setSubmittedLead] = useState<BookingLeadData | null>(null);
  const [formResetKey, setFormResetKey] = useState(0);
  const [submitError, setSubmitError] = useState('');
  const [failedLead, setFailedLead] = useState<BookingLeadData | null>(null);
  const turnstileRef = useRef<TurnstileHandle>(null);
  const turnstileSiteKey = getTurnstileSiteKey();

  const isTraining = activeBookingType === 'training';
  const heading = isTraining ? t('booking.titleTraining') : t('booking.titleTrial');
  const description = isTraining ? t('booking.descTraining') : t('booking.descTrial');
  const successMessage = isTraining ? t('booking.successTraining') : t('booking.successTrial');

  useEffect(() => {
    setErrors({});
    setIsSubmitting(false);
    setSubmittedLead(null);
    setSubmitError('');
    setFailedLead(null);
    setFormResetKey((key) => key + 1);
  }, [activeBookingType]);

  function getFormValue(formData: FormData, field: string) {
    return String(formData.get(field) || '').trim();
  }

  function getFieldError(field: string) {
    return errors[field] ? <span className="field-error">{errors[field]}</span> : null;
  }

  function getOptionLabel(group: string, value: string) {
    return value ? t(`booking.options.${group}.${value}`, { defaultValue: value }) : '';
  }

  function getSelectedProgram(programKey: string) {
    return bookingProgramOptions.find((program) => program.key === programKey);
  }

  function buildWhatsAppUrl(leadData: BookingLeadData) {
    const message = leadData.requestType === 'Teacher Training'
      ? [
        t('booking.whatsapp.trainingIntro'),
        '',
        `${t('booking.whatsapp.requestType')}: ${t('booking.requestTypes.teacherTraining')}`,
        `${t('booking.whatsapp.name')}: ${leadData.name}`,
        `${t('booking.whatsapp.whatsapp')}: ${leadData.whatsapp}`,
        `${t('booking.whatsapp.country')}: ${leadData.country}`,
        `${t('booking.whatsapp.experience')}: ${leadData.experience}`,
        `${t('booking.whatsapp.qualification')}: ${leadData.qualification}`,
        `${t('booking.whatsapp.trainingGoal')}: ${leadData.trainingGoal}`,
        `${t('booking.whatsapp.preferredTime')}: ${leadData.preferredTime}`,
        `${t('booking.whatsapp.message')}: ${leadData.message}`,
      ].join('\n')
      : [
        t('booking.whatsapp.trialIntro'),
        '',
        `${t('booking.whatsapp.requestType')}: ${t('booking.requestTypes.freeTrial')}`,
        `${t('booking.whatsapp.name')}: ${leadData.name}`,
        `${t('booking.whatsapp.whatsapp')}: ${leadData.whatsapp}`,
        `${t('booking.whatsapp.country')}: ${leadData.country}`,
        `${t('booking.whatsapp.studentAge')}: ${leadData.age}`,
        `${t('booking.whatsapp.program')}: ${leadData.program}`,
        `${t('booking.whatsapp.preferredTime')}: ${leadData.preferredTime}`,
        `${t('booking.whatsapp.message')}: ${leadData.message}`,
      ].join('\n');

    return `https://wa.me/${WHATSAPP_NUMBER.replace(/[^0-9]/g, '')}?text=${encodeURIComponent(message)}`;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (isSubmitting) {
      return;
    }

    const formData = new FormData(event.currentTarget);
    const requiredFields = isTraining
      ? ['name', 'whatsapp', 'country', 'experience', 'qualification', 'trainingGoal', 'preferredTime']
      : ['name', 'whatsapp', 'country', 'age', 'program', 'preferredTime'];
    const nextErrors: Record<string, string> = {};

    requiredFields.forEach((field) => {
      if (!getFormValue(formData, field)) {
        nextErrors[field] = t('booking.validation.required');
      }
    });

    if (!isTraining) {
      const age = getFormValue(formData, 'age');
      const numericAge = Number(age);

      if (age && (!Number.isInteger(numericAge) || numericAge < 3 || numericAge > 100)) {
        nextErrors.age = t('booking.validation.ageRange');
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }

    setErrors({});
    setIsSubmitting(true);
    setSubmitError('');
    setFailedLead(null);

    const leadData: BookingLeadData = isTraining
      ? {
        requestType: 'Teacher Training',
        name: getFormValue(formData, 'name'),
        whatsapp: getFormValue(formData, 'whatsapp'),
        country: getFormValue(formData, 'country'),
        experience: getOptionLabel('experience', getFormValue(formData, 'experience')),
        qualification: getOptionLabel('qualification', getFormValue(formData, 'qualification')),
        trainingGoal: getOptionLabel('trainingGoal', getFormValue(formData, 'trainingGoal')),
        preferredTime: getOptionLabel('preferredTime', getFormValue(formData, 'preferredTime')),
        message: getFormValue(formData, 'message'),
        source: 'Musliman Academy Website',
      }
      : {
        requestType: 'Free Trial',
        name: getFormValue(formData, 'name'),
        whatsapp: getFormValue(formData, 'whatsapp'),
        country: getFormValue(formData, 'country'),
        age: getFormValue(formData, 'age'),
        program: getSelectedProgram(getFormValue(formData, 'program'))?.name || '',
        programId: undefined,
        preferredTime: getOptionLabel('preferredTime', getFormValue(formData, 'preferredTime')),
        message: getFormValue(formData, 'message'),
        source: 'Musliman Academy Website',
      };

    const metaLeadTrackingData = isTraining ? null : getMetaLeadTrackingData();
    const marketingAttribution = getMarketingAttribution();
    const turnstileToken = await turnstileRef.current?.getToken();
    const honeypot = getFormValue(formData, 'company_website');

    // submit-lead stores the lead in the CRM, the authoritative record; success is shown only when it
    // confirms the save. Until the server-side Sheet relay is activated, the legacy browser backup still
    // runs in parallel (www only, see googleSheetBackup.ts); it is retired at the relay cutover. A filled
    // honeypot means a bot, so the backup is skipped for it.
    const [crmResult, sheetResult] = await Promise.allSettled([
      submitWebsiteLeadToCrm({
        ...buildWebsiteLeadPayload(leadData, isTraining),
        ...marketingAttribution,
        ...(metaLeadTrackingData || {}),
        ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
        ...(honeypot ? { company_website: honeypot } : {}),
      }),
      honeypot ? Promise.reject(new GoogleSheetBackupDisabledError()) : sendGoogleSheetBackup(leadData),
    ]);

    if (import.meta.env.DEV && sheetResult.status === 'rejected' && !(sheetResult.reason instanceof GoogleSheetBackupDisabledError)) {
      console.warn('Google Sheet backup submission failed:', sheetResult.reason);
    }

    if (crmResult.status === 'rejected') {
      if (import.meta.env.DEV) {
        console.warn('Website lead submission failed:', crmResult.reason);
      }
      setSubmitError(t('booking.validation.submitError'));
      // Nothing was saved, so offer WhatsApp with the visitor's details instead of a false success.
      setFailedLead(leadData);
      setIsSubmitting(false);
      // The token was spent by this attempt; the next attempt needs a fresh one.
      turnstileRef.current?.reset();
      return;
    }

    trackGtmGenerateLead(isTraining ? 'teacher_training' : 'free_trial');

    if (metaLeadTrackingData) {
      trackMetaEvent('Lead', undefined, { eventID: metaLeadTrackingData.meta_event_id });
    }

    setSubmittedLead(leadData);
    setIsSubmitting(false);
  }

  function resetRequest() {
    setErrors({});
    setIsSubmitting(false);
    setSubmittedLead(null);
    setSubmitError('');
    setFailedLead(null);
    setFormResetKey((key) => key + 1);
  }

  return (
    <section id="book-trial" className="booking-section section-light">
      <SectionDecorations variant="light" type="trial" />
      <div className="container">
        <div className="booking-card">
          <div className="booking-heading">
            <SectionBadge icon={isTraining ? 'award' : 'calendar'}>{isTraining ? t('booking.badgeTraining') : t('booking.badgeTrial')}</SectionBadge>
            <h2>{heading}</h2>
            <p>{description}</p>
          </div>

          <div className="booking-toggle" role="tablist" aria-label={t('aria.bookingType')}>
            <button
              type="button"
              role="tab"
              aria-selected={!isTraining}
              className={`booking-toggle__btn ${activeBookingType === 'trial' ? 'is-active' : ''}`}
              onClick={() => onBookingTypeChange('trial')}
            >
              {t('booking.toggleTrial')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isTraining}
              className={`booking-toggle__btn ${activeBookingType === 'training' ? 'is-active' : ''}`}
              onClick={() => onBookingTypeChange('training')}
            >
              {t('booking.toggleTraining')}
            </button>
          </div>

          {submittedLead ? (
            <div className="booking-success">
              <Icon name="shieldCheck" />
              <h3>{t('booking.successTitle')}</h3>
              <p>{successMessage}</p>
              <div className="booking-success__actions">
                <a className="btn whatsapp-btn" href={buildWhatsAppUrl(submittedLead)} target="_blank" rel="noreferrer" onClick={trackWhatsAppContact}>
                  <Icon name="whatsapp" />
                  <span>{t('booking.continueWhatsapp')}</span>
                </a>
                <button className="btn btn-primary" type="button" onClick={resetRequest}>
                  <Icon name="send" />
                  <span>{t('booking.submitAnother')}</span>
                </button>
              </div>
            </div>
          ) : (
            <form className="booking-form" onSubmit={handleSubmit} noValidate key={`${activeBookingType}-${formResetKey}-${preselectedProgram}`}>
              <div className="form-grid">
                <label>
                  <span>{t('booking.fields.name')}</span>
                  <input type="text" name="name" placeholder={t('booking.placeholders.name')} aria-invalid={Boolean(errors.name)} />
                  {getFieldError('name')}
                </label>
                <label>
                  <span>{t('booking.fields.whatsapp')}</span>
                  <input type="tel" name="whatsapp" placeholder={t('booking.placeholders.whatsapp')} aria-invalid={Boolean(errors.whatsapp)} />
                  {getFieldError('whatsapp')}
                </label>
                <label>
                  <span>{t('booking.fields.country')}</span>
                  <SearchableCountryInput invalid={Boolean(errors.country)} />
                  {getFieldError('country')}
                </label>

                {isTraining ? (
                  <>
                    <label>
                      <span>{t('booking.fields.experience')}</span>
                      <select name="experience" defaultValue="" aria-invalid={Boolean(errors.experience)}>
                        <option value="" disabled>{t('booking.placeholders.experience')}</option>
                        {experienceOptions.map((option) => <option value={option} key={option}>{getOptionLabel('experience', option)}</option>)}
                      </select>
                      {getFieldError('experience')}
                    </label>
                    <label>
                      <span>{t('booking.fields.qualification')}</span>
                      <select name="qualification" defaultValue="" aria-invalid={Boolean(errors.qualification)}>
                        <option value="" disabled>{t('booking.placeholders.qualification')}</option>
                        {qualificationOptions.map((option) => <option value={option} key={option}>{getOptionLabel('qualification', option)}</option>)}
                      </select>
                      {getFieldError('qualification')}
                    </label>
                    <label>
                      <span>{t('booking.fields.trainingGoal')}</span>
                      <select name="trainingGoal" defaultValue="" aria-invalid={Boolean(errors.trainingGoal)}>
                        <option value="" disabled>{t('booking.placeholders.trainingGoal')}</option>
                        {trainingGoalOptions.map((option) => <option value={option} key={option}>{getOptionLabel('trainingGoal', option)}</option>)}
                      </select>
                      {getFieldError('trainingGoal')}
                    </label>
                  </>
                ) : (
                  <>
                    <label>
                      <span>{t('booking.fields.studentAge')}</span>
                      <input
                        type="number"
                        name="age"
                        min="3"
                        max="100"
                        step="1"
                        inputMode="numeric"
                        placeholder={t('booking.placeholders.studentAge')}
                        aria-invalid={Boolean(errors.age)}
                      />
                      {getFieldError('age')}
                    </label>
                    <label>
                      <span>{t('booking.fields.program')}</span>
                      <select name="program" defaultValue={preselectedProgram} aria-invalid={Boolean(errors.program)}>
                        <option value="" disabled>{t('booking.placeholders.program')}</option>
                        {bookingProgramOptions.map((program) => (
                          <option value={program.key} key={program.key}>
                            {t(`programs.items.${program.key}.title`)}
                          </option>
                        ))}
                      </select>
                      {getFieldError('program')}
                    </label>
                  </>
                )}

                <label>
                  <span>{isTraining ? t('booking.fields.preferredTrainingTime') : t('booking.fields.preferredClassTime')}</span>
                  <select name="preferredTime" defaultValue="" aria-invalid={Boolean(errors.preferredTime)}>
                    <option value="" disabled>{t('booking.placeholders.preferredTime')}</option>
                    {preferredTimeOptions.map((option) => <option value={option} key={option}>{getOptionLabel('preferredTime', option)}</option>)}
                  </select>
                  {getFieldError('preferredTime')}
                </label>
                <label className="form-grid__full">
                  <span>{t('booking.fields.message')}</span>
                  <textarea name="message" maxLength={300} placeholder={t('booking.placeholders.message')} />
                </label>
              </div>
              <div className="booking-form__hp" aria-hidden="true">
                <label>
                  Company website
                  <input type="text" name="company_website" tabIndex={-1} autoComplete="off" />
                </label>
              </div>
              <TurnstileWidget ref={turnstileRef} siteKey={turnstileSiteKey} className="booking-form__turnstile" />
              {submitError && (
                <div className="booking-form__error" role="alert">
                  <p>{submitError}</p>
                  {failedLead && (
                    <a className="btn whatsapp-btn" href={buildWhatsAppUrl(failedLead)} target="_blank" rel="noreferrer" onClick={trackWhatsAppContact}>
                      <Icon name="whatsapp" />
                      <span>{t('booking.continueWhatsapp')}</span>
                    </a>
                  )}
                </div>
              )}
              <button className="btn btn-primary booking-form__button" type="submit" disabled={isSubmitting}>
                <Icon name="send" />
                <span>{isSubmitting ? t('booking.submitting') : isTraining ? t('booking.submitTraining') : t('booking.submitTrial')}</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}

function AboutSection() {
  const { t } = useTranslation();
  const [activeVideoIndex, setActiveVideoIndex] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setActiveVideoIndex((current) => (current + 1) % aboutVideos.length);
    }, 8000);

    return () => window.clearInterval(timer);
  }, []);

  const activeVideo = aboutVideos[activeVideoIndex];

  return (
    <section className="about-section section-light" id="about">
      <SectionDecorations variant="light" type="about" />
      <div className="container about-container about-section__grid">
        <div className="about-visual">
          <iframe
            className="about-video"
            key={activeVideo.id}
            src={`https://www.youtube-nocookie.com/embed/${activeVideo.id}?rel=0`}
            title={activeVideo.title}
            loading="lazy"
            allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
          />
          <div className="about-video__controls" aria-label="Video carousel controls">
            <button
              type="button"
              onClick={() => setActiveVideoIndex((current) => (current + aboutVideos.length - 1) % aboutVideos.length)}
              aria-label="Previous video"
            >
              <Icon name="chevronLeft" />
            </button>
            <div className="about-video__dots">
              {aboutVideos.map((video, index) => (
                <button
                  type="button"
                  key={video.id}
                  className={index === activeVideoIndex ? 'is-active' : ''}
                  onClick={() => setActiveVideoIndex(index)}
                  aria-label={`Show video ${index + 1}`}
                  aria-current={index === activeVideoIndex ? 'true' : undefined}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={() => setActiveVideoIndex((current) => (current + 1) % aboutVideos.length)}
              aria-label="Next video"
            >
              <Icon name="chevronRight" />
            </button>
          </div>
        </div>
        <div className="about-content">
          <h2>{t('about.heading')}</h2>
          <p className="about-lead">{t('about.lead')}</p>
          <div className="about-benefits">
            {aboutBenefits.map((benefit) => (
              <div className="about-benefit" key={benefit.key}>
                <span className="about-benefit__icon">
                  <Icon name={benefit.icon} />
                </span>
                <span className="about-benefit__content">
                  <strong>{t(`about.benefits.${benefit.key}.title`)}</strong>
                  <span>{t(`about.benefits.${benefit.key}.text`)}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}


function ProgramsSection({ programPages = false }: { programPages?: boolean }) {
  const { t, i18n } = useTranslation();

  return (
    <section className="programs section-light" id="programs">
      <SectionDecorations variant="light" type="programs" />
      <div className="container">
        <div className="section-heading section-heading--center">
          <SectionBadge icon="star">{t('programs.badge')}</SectionBadge>
          <h2>{t('programs.heading')}</h2>
          <p>{t('programs.description')}</p>
        </div>
        <div className="program-grid">
          {sitePrograms.map((program) => (
            <article className="program-card" key={program.key}>
              <span className="program-card__number">{program.number}</span>
              <div className="program-card__visual">
                <OptimizedPicture
                  src={program.image}
                  alt={`${t(`programs.items.${program.key}.title`)} illustration`}
                  className="program-card__image"
                  loading="lazy"
                  decoding="async"
                />
              </div>
              <h3>{t(`programs.items.${program.key}.title`)}</h3>
              <p>{t(`programs.items.${program.key}.text`)}</p>
              <a href={programPages ? `/${i18n.resolvedLanguage || 'en'}/programs/${program.image.split('/').pop()?.replace('.png', '') === 'islamic-values-children' ? 'islamic-values-for-children' : program.image.split('/').pop()?.replace('.png', '')}` : '#book-trial'}>{t('programs.learnMore')} <span>-&gt;</span></a>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

function PricingSection() {
  const { t } = useTranslation();
  const [activeCurrency, setActiveCurrency] = useState<PricingCurrency>('USD');
  const currentPricing = pricingData[activeCurrency];
  const currencyEntries = Object.entries(pricingData) as Array<[PricingCurrency, (typeof pricingData)[PricingCurrency]]>;

  function localizePrice(price: string) {
    return price
      .replace(' / Hour', ` / ${t('pricing.units.hour')}`)
      .replace(' / Month', ` / ${t('pricing.units.month')}`);
  }

  return (
    <section className="pricing-section section-light" id="schedule-fee">
      <SectionDecorations variant="light" type="pricing" />
      <div className="container pricing-container">
        <div className="section-heading pricing-heading">
          <SectionBadge icon="calendar">{t('pricing.badge')}</SectionBadge>
          <h2>{t('pricing.heading')}</h2>
          <p>{t('pricing.subtitle')}</p>
        </div>

        <div className="pricing-tabs-wrap">
          <div className="pricing-tabs" role="tablist" aria-label={t('pricing.currencyAria')}>
            {currencyEntries.map(([key, currency]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activeCurrency === key}
                className={`pricing-tab ${activeCurrency === key ? 'is-active' : ''}`}
                onClick={() => setActiveCurrency(key)}
              >
                {t(`pricing.currencies.${key}`, { defaultValue: currency.label })}
              </button>
            ))}
          </div>
        </div>

        <p className="pricing-scroll-hint">{t('pricing.scrollHint')}</p>

        <div className="pricing-table-card">
          <div className="pricing-table-scroll">
            <table className="pricing-table">
              <thead>
                <tr>
                  <th scope="col">{t('pricing.columns.program')}</th>
                  <th scope="col">{t('pricing.columns.tier')}</th>
                  <th scope="col">{t('pricing.columns.oneOnOne')}</th>
                  <th scope="col">{t('pricing.columns.group')}</th>
                  <th scope="col">{t('pricing.columns.monthly')}</th>
                </tr>
              </thead>
              <tbody>
                {currentPricing.rows.map((row) => (
                  <tr key={row.track}>
                    <td>{t(pricingTrackTranslationKeys[row.track], { defaultValue: row.track })}</td>
                    <td>
                      <span className={`tier-badge tier-badge--${row.tier.toLowerCase()}`}>
                        {t(`pricing.tiers.${row.tier}`, { defaultValue: row.tier })}
                      </span>
                    </td>
                    <td>{localizePrice(row.oneOnOne)}</td>
                    <td>{localizePrice(row.group)}</td>
                    <td className="pricing-table__monthly">{localizePrice(row.monthly)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <p className="pricing-note">{t('pricing.note')}</p>

        <div className="pricing-cta">
          <p>{t('pricing.ctaText')}</p>
          <Button href="#book-trial" icon="calendar">{t('pricing.cta')}</Button>
        </div>
      </div>
    </section>
  );
}

function WhyChooseSection() {
  const { t } = useTranslation();
  // Matches the server render; the layout effect below sizes it to the viewport.
  const [cardsPerPage, setCardsPerPage] = useState(4);
  const [activePage, setActivePage] = useState(0);
  const [isSliderPaused, setIsSliderPaused] = useState(false);
  const totalPages = Math.ceil(reasons.length / cardsPerPage);

  const visibleCards = reasons.slice(
    activePage * cardsPerPage,
    activePage * cardsPerPage + cardsPerPage,
  );

  function goNext() {
    setActivePage((prev) => (prev + 1) % totalPages);
  }

  function goPrev() {
    setActivePage((prev) => (prev === 0 ? totalPages - 1 : prev - 1));
  }

  useEffect(() => {
    if (isSliderPaused || prefersReducedMotion()) {
      return undefined;
    }

    const interval = window.setInterval(() => {
      setActivePage((prev) => (prev + 1) % totalPages);
    }, 3000);

    return () => window.clearInterval(interval);
  }, [isSliderPaused, totalPages]);

  useLayoutEffect(() => {
    function handleResize() {
      setCardsPerPage(getWhyCardsPerPage());
    }

    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    setActivePage((prev) => Math.min(prev, Math.max(totalPages - 1, 0)));
  }, [totalPages]);

  return (
    <section className="why-section section-light" id="why-choose-us">
      <SectionDecorations variant="light" type="why" />
      <div className="container why-container">
        <div className="why-top">
          <div className="why-top__content">
            <SectionBadge icon="star">{t('whyChoose.badge')}</SectionBadge>
            <h2><span>{t('whyChoose.headingLine1')}</span><br /><span>{t('whyChoose.headingLine2')}</span></h2>
            <div className="why-intro-card">
              <p>{t('whyChoose.intro.paragraph1')}</p>
              <p>{t('whyChoose.intro.paragraph2')}</p>
            </div>
          </div>
          <WhyChooseVisual />
        </div>

        <div
          className="why-slider-area"
          onMouseEnter={() => setIsSliderPaused(true)}
          onMouseLeave={() => setIsSliderPaused(false)}
        >
          <div className="why-slider-header">
            <div className="why-slider-controls">
              <button type="button" className="why-slider-btn" onClick={goPrev} aria-label={t('aria.previousFeature')}>
                <span aria-hidden="true">&lt;</span>
              </button>
              <span className="why-slider-count">{activePage + 1} / {totalPages}</span>
              <button type="button" className="why-slider-btn" onClick={goNext} aria-label={t('aria.nextFeature')}>
                <span aria-hidden="true">&gt;</span>
              </button>
            </div>
          </div>

          <div className="why-cards-grid">
            {visibleCards.map((item, index) => (
              <article className="why-card" key={`${item.key}-${index}`}>
                <span className="why-card__number">{activePage * cardsPerPage + index + 1}</span>
                <div className="why-card__icon">
                  <Icon name={item.icon} />
                </div>
                <h3>{t(`whyChoose.items.${item.key}.title`)}</h3>
                <div className="why-card__line" />
                <p>{t(`whyChoose.items.${item.key}.description`)}</p>
              </article>
            ))}
          </div>

          <div className="why-slider-dots">
            {Array.from({ length: totalPages }).map((_, index) => (
              <button
                type="button"
                key={index}
                className={`why-dot ${index === activePage ? 'is-active' : ''}`}
                onClick={() => setActivePage(index)}
                aria-label={t('aria.showFeaturePage', { page: index + 1 })}
              />
            ))}
          </div>
        </div>

        <div className="why-stats why-stats-bar">
          <div className="why-stat"><Icon name="award" /><strong>10,000+</strong><span>{t('whyChoose.stats.students')}</span></div>
          <div className="why-stat"><Icon name="users" /><strong>50+</strong><span>{t('whyChoose.stats.teachers')}</span></div>
          <div className="why-stat"><Icon name="globe" /><strong>30+</strong><span>{t('whyChoose.stats.countries')}</span></div>
        </div>
      </div>
    </section>
  );
}

const testimonialAvatarFallback = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect width="160" height="160" fill="#f4ede3"/><circle cx="80" cy="59" r="27" fill="#17324f"/><path d="M30 144v-12a50 50 0 0 1 100 0v12" fill="#17324f"/></svg>');

function TestimonialsSection() {
  const { t } = useTranslation();
  const reviews = testimonials as TestimonialItem[];
  const [activeIndex, setActiveIndex] = useState(0);
  const touchStartX = useRef<number | null>(null);
  const active = reviews[activeIndex];
  if (!active) return null;
  const key = `testimonials.items.${active.key}`;
  const name = t(`${key}.name`, { defaultValue: active.name });
  const country = t(`${key}.country`, { defaultValue: active.country });
  const hasCountry = Boolean(active.country && active.country !== 'Country not provided');
  const move = (step: number) => setActiveIndex((current) => (current + step + reviews.length) % reviews.length);
  const selectors = [-2, -1, 0, 1, 2].map((offset) => ({
    offset,
    index: (activeIndex + offset + reviews.length) % reviews.length,
  }));
  return (
    <section className="testimonials-section section-light" id="testimonials">
      <SectionDecorations variant="light" type="testimonials" />
      <div className="container testimonials-container">
        <div className="section-heading testimonials-heading">
          <SectionBadge icon="star">{t('testimonials.badge')}</SectionBadge>
          <h2>{t('testimonials.heading')}</h2>
          <p>{t('testimonials.description')}</p>
        </div>
        <div className="stories-carousel" role="region" aria-roledescription="carousel" aria-label={t('testimonials.aria.region')}
          onTouchStart={(event) => { touchStartX.current = event.touches[0]?.clientX ?? null; }}
          onTouchEnd={(event) => {
            if (touchStartX.current === null) return;
            const distance = (event.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
            touchStartX.current = null;
            if (Math.abs(distance) >= 45) move(distance < 0 ? 1 : -1);
          }}>
          <div className="stories-quote-row">
            <button type="button" className="testimonial-btn" onClick={() => move(-1)} aria-label={t('testimonials.aria.previous')}><Icon name="chevronLeft" /></button>
            <div className="stories-copy" aria-live="polite" aria-atomic="true">
              <span className="stories-quote-mark" aria-hidden="true">“</span>
              <div className="stories-quote-stack">
                {reviews.map((review, index) => (
                  <blockquote key={review.key} className={index === activeIndex ? 'is-active' : ''} aria-hidden={index !== activeIndex}>
                    {t(`testimonials.items.${review.key}.quote`, { defaultValue: review.quote })}
                  </blockquote>
                ))}
              </div>
              <span className="stories-program">{t(`${key}.program`, { defaultValue: active.program })}</span>
            </div>
            <button type="button" className="testimonial-btn" onClick={() => move(1)} aria-label={t('testimonials.aria.next')}><Icon name="chevronRight" /></button>
          </div>
          <div className="stories-portraits">
            {selectors.map(({ offset, index }) => {
              const item = reviews[index];
              return <button type="button" key={item.key} className={`stories-portrait ${offset === 0 ? 'is-active' : ''} ${Math.abs(offset) === 2 ? 'is-outer' : ''}`}
                onClick={() => setActiveIndex(index)} aria-pressed={offset === 0}
                aria-label={t('testimonials.aria.show', { index: index + 1 })}>
                <img src={item.photo || item.image || testimonialAvatarFallback} alt="" loading="lazy" decoding="async"
                  onError={(event) => { if (event.currentTarget.src !== testimonialAvatarFallback) event.currentTarget.src = testimonialAvatarFallback; }} />
              </button>;
            })}
          </div>
          <div className="stories-profile" aria-live="polite">
            <h3>{name}</h3>
            {hasCountry && <span className="stories-country">{country}{active.flagImage ? <img src={active.flagImage} alt="" width={24} height={16} /> : active.flag ? <span aria-hidden="true">{active.flag}</span> : null}</span>}
          </div>
          <div className="testimonial-dots">
            {reviews.map((item, index) => <button type="button" key={item.key} className={`testimonial-dot ${index === activeIndex ? 'is-active' : ''}`}
              onClick={() => setActiveIndex(index)} aria-label={t('testimonials.aria.show', { index: index + 1 })} aria-pressed={index === activeIndex} />)}
          </div>
        </div>
      </div>
    </section>
  );
}

function HowItWorksSection() {
  const { t } = useTranslation();

  return (
    <section className="how section-warm section-light" id="how-it-works">
      <SectionDecorations variant="light" type="steps" />
      <div className="container">
        <div className="section-heading section-heading--center">
          <span className="eyebrow-line">{t('how.eyebrow')}</span>
          <h2>{t('how.heading')}</h2>
          <p>{t('how.description')}</p>
        </div>
        <div className="steps-grid">
          {howSteps.map((step) => (
            <article className="step-card" key={step.step}>
              <span className="step-card__badge">{step.step}</span>
              <div className="step-card__visual step-card__icon"><Icon name={step.icon} /></div>
              <h3>{t(`how.steps.${step.key}.title`)}</h3>
              <p>{t(`how.steps.${step.key}.text`)}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

function TeachersSection({ profileHref }: { profileHref?: (teacherId: string) => string }) {
  const { t, i18n } = useTranslation();
  const [activeIndex, setActiveIndex] = useState(0);
  const [cardsPerView, setCardsPerView] = useState(3);
  const touchStartX = useRef<number | null>(null);
  const publishedTeachers = landingTeachers.filter((teacher) => teacher.fullName.trim() && teacher.specializations.length > 0);
  const listSeparator = ['ar', 'ur'].includes(i18n.language) ? '، ' : ', ';
  const hasCarousel = publishedTeachers.length > cardsPerView;

  useEffect(() => {
    function updateCardsPerView() {
      if (window.innerWidth <= 640) {
        setCardsPerView(1);
      } else if (window.innerWidth <= 980) {
        setCardsPerView(2);
      } else {
        setCardsPerView(3);
      }
    }

    updateCardsPerView();
    window.addEventListener('resize', updateCardsPerView);
    return () => window.removeEventListener('resize', updateCardsPerView);
  }, []);

  useEffect(() => {
    setActiveIndex(0);
  }, [cardsPerView, publishedTeachers.length]);

  function goNext() {
    setActiveIndex((current) => (current + 1) % publishedTeachers.length);
  }

  function goPrev() {
    setActiveIndex((current) => (current === 0 ? publishedTeachers.length - 1 : current - 1));
  }

  function handleTouchStart(event: TouchEvent<HTMLDivElement>) {
    touchStartX.current = event.touches[0]?.clientX ?? null;
  }

  function handleTouchEnd(event: TouchEvent<HTMLDivElement>) {
    if (touchStartX.current === null || !hasCarousel) {
      touchStartX.current = null;
      return;
    }

    const distance = (event.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
    touchStartX.current = null;

    if (Math.abs(distance) < 45) {
      return;
    }

    if (distance < 0) {
      goNext();
    } else {
      goPrev();
    }
  }

  const visibleTeachers = hasCarousel
    ? Array.from({ length: cardsPerView }, (_, offset) => publishedTeachers[(activeIndex + offset) % publishedTeachers.length])
    : publishedTeachers;

  return (
    <section className="teachers-section section-light" id="teachers">
      <div className="container teachers-container">
        <div className="section-heading section-heading--center teachers-heading">
          <span className="eyebrow-line">{t('teachers.badge')}</span>
          <h2>{t('teachers.heading')}</h2>
          <p>{t('teachers.description')}</p>
        </div>

        {visibleTeachers.length > 0 ? (
          <div
            className="teachers-carousel"
            role="region"
            aria-roledescription="carousel"
            aria-label={t('teachers.aria.region')}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            {hasCarousel && (
              <div className="teachers-carousel__controls">
                <button type="button" onClick={goPrev} aria-label={t('teachers.aria.previous')}><Icon name="chevronLeft" /></button>
                <button type="button" onClick={goNext} aria-label={t('teachers.aria.next')}><Icon name="chevronRight" /></button>
              </div>
            )}

            <div className="teachers-grid" aria-live="polite">
              {visibleTeachers.map((teacher) => {
                const teacherKey = `teachers.items.${teacher.key}`;
                const fullName = t(`${teacherKey}.name`, { defaultValue: teacher.fullName });

                return (
                <article className="teacher-card" key={teacher.id}>
                  <div className="teacher-card__photo">
                    <img
                      src={teacherImage(teacher)}
                      alt={teacher.photo ? fullName : ''}
                      loading="lazy"
                      decoding="async"
                      style={{ objectPosition: teacher.photoPosition || 'center 22%' }}
                    />
                  </div>
                  <div className="teacher-card__content">
                    <h3>{fullName}</h3>
                    <span className="teacher-card__divider" aria-hidden="true" />
                    <div className="teacher-card__details">
                      {teacher.languages && teacher.languages.length > 0 && (
                        <p>
                          <Icon name="globe" />
                          <span><strong>{t('teachers.languagesLabel')}:</strong> {teacher.languages.map((language) => t(`teachers.languages.${language}`, { defaultValue: language })).join(listSeparator)}</span>
                        </p>
                      )}
                      <p><Icon name="clock" /><span><strong>{t('teachers.experienceLabel')}:</strong> {t('teachers.experienceYears', { years: teacher.experienceYears })}</span></p>
                      <p><Icon name="star" /><span><strong>{t('teachers.specializationLabel')}:</strong> {teacher.specializations.map((key) => t(`teachers.specializations.${key}`)).join(listSeparator)}</span></p>
                    </div>
                    {profileHref && (
                      <a className="teacher-card__profile" href={profileHref(teacher.id)} aria-label={`${t('teachers.viewProfile')}: ${fullName}`}>
                        {t('teachers.viewProfile')} <span className="teacher-card__profile-arrow" aria-hidden="true">→</span>
                      </a>
                    )}
                  </div>
                </article>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function TeacherTrainingSection({ onSelectBookingType }: { onSelectBookingType: (type: BookingType) => void }) {
  const { t } = useTranslation();

  return (
    <section className="teacher-training-section section-dark" id="teacher-training">
      <SectionDecorations variant="dark" type="training" />
      <div className="container teacher-training-container">
        <div className="teacher-training-content">
          <SectionBadge icon="award" dark>{t('training.badge')}</SectionBadge>
          <h2>{t('training.heading')}</h2>
          <p>{t('training.description')}</p>
          <div className="teacher-training-features">
            {trainingIncludes.map((item) => (
              <div className="teacher-training-feature" key={item.key}><Icon name={item.icon} /><span>{t(`training.includes.${item.key}`)}</span></div>
            ))}
          </div>
          <Button href="#book-trial" icon="award" className="training__cta" onClick={() => onSelectBookingType('training')}>{t('training.cta')}</Button>
        </div>
        <div className="teacher-training-visual">
          <OptimizedPicture
            src="/assets/teacher-training-visual.jpg"
            alt={t('training.imageAlt')}
            loading="lazy"
            decoding="async"
          />
        </div>
        <div className="training-badges">
          {trainingBadges.map((badge) => (
            <div key={badge.key}><Icon name={badge.icon} /><span>{t(`training.badges.${badge.key}`)}</span></div>
          ))}
        </div>
      </div>
    </section>
  );
}

function FAQSection() {
  const { t } = useTranslation();
  const [openIndex, setOpenIndex] = useState(0);
  const idPrefix = useId();

  return (
    <section className="faq section-light" id="faq">
      <SectionDecorations variant="light" type="faq" />
      <div className="container">
        <div className="section-heading section-heading--center">
          <span className="eyebrow-line">{t('faq.eyebrow')}</span>
          <h2>{t('faq.heading')}</h2>
          <p>{t('faq.description')}</p>
        </div>
        <div className="faq__grid">
          <div className="accordion-list">
            {faqs.map((faq, index) => {
              const isOpen = openIndex === index;
              const questionId = `${idPrefix}faq-${faq.key}-question`;
              const answerId = `${idPrefix}faq-${faq.key}-answer`;
              return (
                <div className={`accordion ${isOpen ? 'is-open' : ''}`} key={faq.key}>
                  <button
                    type="button"
                    id={questionId}
                    aria-expanded={isOpen}
                    aria-controls={answerId}
                    onClick={() => setOpenIndex(isOpen ? -1 : index)}
                  >
                    <span className="accordion__icon" aria-hidden="true">{isOpen ? '-' : '+'}</span>
                    <span className="accordion__number" aria-hidden="true">{index + 1}.</span>
                    <strong>{t(`faq.${faq.key}.question`)}</strong>
                    <span className="accordion__chevron" aria-hidden="true" />
                  </button>
                  {/* Collapsed answers stay in the DOM so aria-controls always resolves. */}
                  <div className="accordion__content" id={answerId} role="region" aria-labelledby={questionId} hidden={!isOpen}>
                    <Icon name={faqIcons[index] || 'question'} />
                    <p>{t(`faq.${faq.key}.answer`)}</p>
                  </div>
                </div>
              );
            })}
          </div>
          <aside className="faq-card">
            <div className="faq-card__icon faq-icon"><Icon name="phone" /></div>
            <h3>{t('faq.cardTitle')}</h3>
            <p>{t('faq.cardText')}</p>
            <a className="btn whatsapp-btn" href={`https://wa.me/${contact.whatsappNumber}`} target="_blank" rel="noreferrer" onClick={trackWhatsAppContact}>
              <Icon name="whatsapp" /> {t('faq.whatsappCta')}
            </a>
            <div className="faq-card__trust"><Icon name="shieldCheck" />{t('faq.trust')}</div>
            <div className="faq-social-block">
              <span className="faq-social-title">{t('faq.followSocial')}</span>
              <div className="faq-social-links" aria-label={t('faq.socialAria')}>
                {faqSocialLinks.map((item) => {
                  const SocialIcon = item.icon;

                  return (
                    <a
                      key={item.name}
                      href={item.url}
                      className={`faq-social-link faq-social-link--${item.className}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={t('faq.followPlatform', { platform: item.name })}
                    >
                      <SocialIcon aria-hidden="true" />
                    </a>
                  );
                })}
              </div>
            </div>
          </aside>
        </div>
      </div>
    </section>
  );
}

export function Footer({ anchorPrefix = '', logoHref = '#home', linkOverrides = {}, programLinks = {} }: { anchorPrefix?: string; logoHref?: string; linkOverrides?: Record<string, string>; programLinks?: Record<string, string> }) {
  const { t } = useTranslation();
  const quickLinks = navLinks;

  function getAnchorHref(href: string) {
    return linkOverrides[href] || (href.startsWith('#') ? `${anchorPrefix}${href}` : href);
  }

  return (
    <footer className="footer section-dark">
      <SectionDecorations variant="dark" type="footer" />
      <div className="container footer__grid">
        <div className="footer__brand">
          <Logo variant="light" href={logoHref} />
          <p>{t('footer.aboutText')}</p>
          <div className="subscribe-card">
            <Icon name="mail" />
            <strong>{t('footer.stayConnected')}</strong>
            <span>{t('footer.subscribeText')}</span>
            <label>
              <input type="email" placeholder={t('booking.placeholders.email')} />
              <button type="button"><Icon name="send" /></button>
            </label>
          </div>
        </div>
        <div>
          <h3>{t('footer.programs')}</h3>
          <ul>
            {sitePrograms.map((program) => <li key={program.key}><a href={programLinks[program.key] || getAnchorHref('#programs')}><Icon name={program.icon} />{t(`programs.items.${program.key}.title`)}</a></li>)}
            <li><a href={getAnchorHref('#teacher-training')}><Icon name="award" />{t('footer.teacherTraining')}</a></li>
          </ul>
        </div>
        <div>
          <h3>{t('footer.quickLinks')}</h3>
          <ul>
            {quickLinks.map((link) => <li key={link.href}><a href={getAnchorHref(link.href)}><Icon name="link" />{t(link.labelKey)}</a></li>)}
            <li><a href={getAnchorHref('#book-trial')}><Icon name="link" />{t('footer.bookFreeTrial')}</a></li>
          </ul>
        </div>
        <div className="footer__contact">
          <h3>{t('footer.contact')}</h3>
          <a href={`https://wa.me/${contact.whatsappNumber}`} target="_blank" rel="noreferrer" onClick={trackWhatsAppContact}><Icon name="whatsapp" /><span>{t('footer.whatsapp')}<br /><small>{contact.whatsappDisplay}</small></span></a>
          <a href={`mailto:${contact.email}`}><Icon name="mail" /><span>{t('footer.email')}<br /><small>{contact.email}</small></span></a>
          <a href={getAnchorHref('#home')}><Icon name="globe" /><span>{t('footer.website')}<br /><small>{contact.website}</small></span></a>
          <div className="social-links">
            {faqSocialLinks.map((item) => {
              const SocialIcon = item.icon;

              return (
                <a
                  key={item.name}
                  href={item.url}
                  className={`faq-social-link--${item.className}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Follow Musliman Academy on ${item.name}`}
                >
                  <SocialIcon aria-hidden="true" />
                </a>
              );
            })}
          </div>
        </div>
      </div>
      <div className="container footer__bottom">
        <span>{t('footer.copyright')}</span>
        <span><Icon name="shieldCheck" /> {t('footer.trusted')}</span>
      </div>
    </footer>
  );
}

const whatsappCourseMessages: Record<SupportedLanguage, string> = {
  "en": "Assalamu Alaikum! I'd like to know more about your courses, schedules, and fees.",
  "ar": "السلام عليكم! أود الاستفسار عن الكورسات المتاحة ومواعيد الحصص والأسعار.",
  "es": "¡Hola! Me gustaría saber más sobre sus cursos, horarios y precios.",
  "de": "Hallo! Ich möchte mehr über Ihre Kurse, Unterrichtszeiten und Gebühren erfahren.",
  "it": "Salve! Vorrei sapere di più sui vostri corsi, orari e prezzi.",
  "ur": "السلام علیکم! میں آپ کے کورسز، کلاسوں کے اوقات اور فیس کے بارے میں جاننا چاہتا ہوں۔",
  "tr": "Selamünaleyküm! Kurslarınız, ders saatleri ve ücretleriniz hakkında bilgi almak istiyorum."
};

export default function LandingPage({ manageSeo = true, programPages = false, requestedBookingType, requestedProgram, languageHref }: { manageSeo?: boolean; programPages?: boolean; requestedBookingType?: BookingType; requestedProgram?: string; languageHref?: (language: SupportedLanguage) => string }) {
  const { i18n, t } = useTranslation();
  const pageLanguage = (i18n.resolvedLanguage || i18n.language || 'en').split('-')[0];
  const pageLinks: Record<string, string> = programPages ? {
    '#programs': `/${pageLanguage}/programs`,
    '#teacher-training': `/${pageLanguage}/programs/teacher-training`,
  } : {};
  const footerProgramLinks = programPages ? Object.fromEntries(sitePrograms.map(program => [
    program.key,
    `/${pageLanguage}/programs/${program.key === 'islamicValues' ? 'islamic-values-for-children' : program.image.split('/').pop()?.replace('.png', '')}`,
  ])) : {};
  // Start from the server-rendered theme and apply the visitor's preference
  // before the first paint, so server and client markup match on hydration.
  const [theme, setTheme] = useState<Theme>('light');
  const [themeResolved, setThemeResolved] = useState(false);

  useLayoutEffect(() => {
    const savedTheme = window.localStorage.getItem('musliman-theme');
    if (savedTheme === 'light' || savedTheme === 'dark') {
      setTheme(savedTheme);
    } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
      setTheme('dark');
    }
    setThemeResolved(true);
  }, []);
  const [activeBookingType, setActiveBookingType] = useState<BookingType>('trial');
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (requestedBookingType) {
      setActiveBookingType(requestedBookingType);
    }
  }, [requestedBookingType]);

  useEffect(() => {
    if (marketingAttributionCaptured) {
      return;
    }

    captureMarketingAttribution();
    marketingAttributionCaptured = true;
  }, []);

  useEffect(() => {
    if (!themeResolved) {
      return;
    }

    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem('musliman-theme', theme);
  }, [theme, themeResolved]);

  useEffect(() => {
    if (!manageSeo) {
      return;
    }

    applyPageSeo({
      title: t('seo.title'),
      description: t('seo.description'),
      canonical: 'https://www.muslimanacademy.com/',
      robots: 'index, follow',
      ogImage: 'https://www.muslimanacademy.com/assets/hero-bg.png',
      ogImageAlt: 'Musliman Academy online Quran and Arabic learning',
      jsonLd: undefined,
    });
  }, [i18n.resolvedLanguage, manageSeo, t]);

  const whatsappLanguage = (i18n.resolvedLanguage || i18n.language || 'en').split('-')[0] as SupportedLanguage;
  const whatsappCourseMessage = whatsappCourseMessages[whatsappLanguage] || whatsappCourseMessages.en;
  const whatsappCourseHref = `https://wa.me/${contact.whatsappNumber}?text=${encodeURIComponent(whatsappCourseMessage)}`;

  function toggleTheme() {
    setTheme((currentTheme) => (currentTheme === 'dark' ? 'light' : 'dark'));
  }

  return (
    <div className="app-shell" data-theme={theme}>
      <Navbar theme={theme} onToggleTheme={toggleTheme} onSelectBookingType={setActiveBookingType} linkOverrides={pageLinks} languageHref={languageHref} onMenuOpenChange={setMenuOpen} />
      <main>
        <HeroSection onSelectBookingType={setActiveBookingType} />
        <AboutSection />
        <BookingSection activeBookingType={activeBookingType} onBookingTypeChange={setActiveBookingType} requestedProgram={requestedProgram} />
        <ProgramsSection programPages={programPages} />
        <PricingSection />
        <WhyChooseSection />
        <TestimonialsSection />
        <HowItWorksSection />
        <TeachersSection profileHref={programPages ? (teacherId) => `/${pageLanguage}/teachers/${teacherId}` : undefined} />
        <TeacherTrainingSection onSelectBookingType={setActiveBookingType} />
        <FAQSection />
      </main>
      <Footer linkOverrides={pageLinks} programLinks={footerProgramLinks} />
      <FloatingWhatsApp href={whatsappCourseHref} message={whatsappCourseMessage} menuOpen={menuOpen} />
    </div>
  );
}

const whatsappGreetingDismissedKey = 'musliman-whatsapp-greeting-dismissed';

function isFormControl(target: EventTarget | null) {
  return target instanceof HTMLElement && target.matches('input, select, textarea, [contenteditable="true"]');
}

function FloatingWhatsApp({ href, message, menuOpen }: { href: string; message: string; menuOpen: boolean }) {
  const { t } = useTranslation();
  // The greeting starts hidden on the server and is revealed after hydration,
  // once an earlier dismissal in this visit can be read.
  const [greetingAllowed, setGreetingAllowed] = useState(false);
  const [bookingInView, setBookingInView] = useState(false);
  const [buttonOverBooking, setButtonOverBooking] = useState(false);
  const [editing, setEditing] = useState(false);
  const buttonRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    try {
      setGreetingAllowed(window.sessionStorage.getItem(whatsappGreetingDismissedKey) !== 'true');
    } catch {
      setGreetingAllowed(true);
    }
  }, []);

  useEffect(() => {
    const booking = document.getElementById('book-trial');
    if (!booking || typeof IntersectionObserver === 'undefined') {
      return;
    }

    // Whether the button's column crosses the booking card, so it would cover fields.
    function measureOverlap() {
      const card = booking?.querySelector('.booking-card') ?? booking;
      const button = buttonRef.current;
      if (!card || !button) {
        return;
      }

      const cardBox = card.getBoundingClientRect();
      const buttonBox = button.getBoundingClientRect();
      setButtonOverBooking(buttonBox.left < cardBox.right && cardBox.left < buttonBox.right);
    }

    // Several changes can arrive together; the last entry is the current one.
    const observer = new IntersectionObserver((entries) => {
      setBookingInView(entries[entries.length - 1].isIntersecting);
      measureOverlap();
    });
    observer.observe(booking);
    window.addEventListener('resize', measureOverlap);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measureOverlap);
    };
  }, []);

  useEffect(() => {
    // Covers the on-screen keyboard, which leaves little room above the field.
    function handleFocusIn(event: FocusEvent) {
      setEditing(isFormControl(event.target));
    }

    function handleFocusOut(event: FocusEvent) {
      if (!isFormControl(event.relatedTarget)) {
        setEditing(false);
      }
    }

    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    return () => {
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
    };
  }, []);

  function dismissGreeting() {
    setGreetingAllowed(false);
    try {
      window.sessionStorage.setItem(whatsappGreetingDismissedKey, 'true');
    } catch {
      // Without storage the greeting stays closed until the next page load.
    }
    buttonRef.current?.focus();
  }

  // The open menu panel is modal, so both stay out of the way until it closes.
  const showGreeting = greetingAllowed && !menuOpen && !bookingInView && !editing;
  const showButton = !menuOpen && !editing && !(bookingInView && buttonOverBooking);

  return (
    <>
      <div className={`floating-whatsapp-greeting ${showGreeting ? 'is-visible' : ''}`} inert={!showGreeting}>
        <a className="floating-whatsapp-message" href={href} target="_blank" rel="noopener noreferrer" onClick={trackWhatsAppContact}>
          <span className="floating-whatsapp-message__brand">Musliman Academy</span>
          <span>{message}</span>
          <Icon name="send" />
        </a>
        <button className="floating-whatsapp-greeting__close" type="button" aria-label={t('aria.dismissWhatsappGreeting')} onClick={dismissGreeting}>
          <Icon name="x" />
        </button>
      </div>
      <a
        className={`floating-whatsapp ${showButton ? '' : 'is-tucked'}`}
        href={href}
        ref={buttonRef}
        target="_blank"
        rel="noreferrer"
        aria-label={t('aria.floatingWhatsapp')}
        inert={!showButton}
        onClick={trackWhatsAppContact}
      >
        <Icon name="whatsapp" />
      </a>
    </>
  );
}
