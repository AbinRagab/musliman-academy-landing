/* global console, process, document, window, getComputedStyle, NodeFilter */
// Phase 2F: accessibility and responsive checks on the reference screens, both languages.
// LOCAL Supabase stack + local dev server, synthetic people only (@demo.test).
//   A1 axe scan: no serious or critical violations        A3 one h1, named nav, aria-current
//   A2 keyboard: visible focus, Escape closes, focus returns   A4 reduced motion for drawer and toasts
//   R1 no page-level sideways scroll                       R2 touch targets >= 44 x 44 below 1024 px
//   R3 phone keyboard (short viewport): field and next action reachable in a modal
//   L2 Arabic pages: no English UI text (names, emails, programme codes and time zones excepted)
//
//   LOCAL_SUPABASE_URL=... LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... \
//   DASHBOARD_URL=http://127.0.0.1:5199 node scripts/test-accessibility-browser.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { localClients, must, password, seedTimetableFixtures } from './timetable-local-fixtures.mjs';

const require = createRequire(import.meta.url);
const axePath = require.resolve('axe-core/axe.min.js');
const base = process.env.DASHBOARD_URL || 'http://127.0.0.1:5199';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('DASHBOARD_URL must be a local dev server.');

const env = localClients();
const fixtures = await seedTimetableFixtures(env);
const [lead] = await must(env.service.from('leads').select('id').order('created_at', { ascending: false }).limit(1), 'lead');

const screens = [
  { id: 'overview-dashboard', user: 'ops.admin@demo.test', path: '/dashboard/admin' },
  { id: 'overview-operations', user: 'ops.admin@demo.test', path: '/dashboard/admin/operations' },
  { id: 'leads-table', user: 'ops.admin@demo.test', path: '/dashboard/admin/leads' },
  { id: 'leads-pipeline', user: 'ops.admin@demo.test', path: '/dashboard/admin/leads', step: async (page) => {
    await page.locator('.dashboard-view-toggle button').nth(1).click();
    await page.waitForTimeout(500);
  } },
  { id: 'lead-drawer', user: 'ops.admin@demo.test', path: `/dashboard/admin/leads?lead=${lead.id}`, step: async (page) => {
    await page.locator('[role="dialog"]').first().waitFor({ state: 'visible' });
  } },
  { id: 'students', user: 'ops.admin@demo.test', path: '/dashboard/admin/students' },
  { id: 'teacher-profile', user: 'ops.admin@demo.test', path: `/dashboard/admin/teachers/${fixtures.teachers.amina.id}` },
  { id: 'sessions-timetable', user: 'ops.admin@demo.test', path: '/dashboard/admin/timetable' },
  { id: 'finance-payments', user: 'ops.admin@demo.test', path: '/dashboard/admin/payments' },
  { id: 'payment-modal', user: 'ops.admin@demo.test', path: '/dashboard/admin/payments', step: async (page) => {
    await page.locator('.dashboard-page-actions').getByRole('button', { name: /record payment|تسجيل دفعة|سجل دفعة/i }).first().click();
    await page.locator('[role="dialog"]').first().waitFor({ state: 'visible' });
  } },
  { id: 'reports', user: 'ops.admin@demo.test', path: '/dashboard/admin/reports' },
  { id: 'settings-accounts', user: 'ops.admin@demo.test', path: '/dashboard/admin/accounts' },
  { id: 'teacher-home', user: 'amina.hassan@demo.test', path: '/dashboard/teacher' },
  { id: 'student-home', user: 'yasmin.student@demo.test', path: '/dashboard/student' },
];
const only = process.env.A11Y_ONLY ? new Set(process.env.A11Y_ONLY.split(',')) : null;
const widths = (process.env.A11Y_WIDTHS || '1440,390').split(',').map(Number);

let failures = 0;
let passes = 0;
const notes = [];
function check(label, ok, detail) {
  if (ok) { passes += 1; console.log(`  PASS: ${label}`); return; }
  failures += 1;
  console.log(`  FAIL: ${label}`);
  if (detail !== undefined) console.log(`        ${JSON.stringify(detail).slice(0, 1200)}`);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const sessions = new Map();
async function storageFor(user, language) {
  const key = `${user}|${language}`;
  if (sessions.has(key)) return sessions.get(key);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript((lang) => window.localStorage.setItem('musliman-dashboard-language', lang), language);
  const page = await context.newPage();
  await page.goto(`${base}/dashboard/login`);
  await page.locator('input[type="email"]').fill(user);
  await page.locator('input[type="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  const state = await context.storageState();
  await context.close();
  sessions.set(key, state);
  return state;
}

async function open(screen, language, width, { height = 900, reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({
    viewport: { width, height }, storageState: await storageFor(screen.user, language), hasTouch: width < 1024,
    timezoneId: 'Africa/Cairo', locale: language === 'ar' ? 'ar-EG' : 'en-GB', reducedMotion,
  });
  await context.addInitScript((lang) => window.localStorage.setItem('musliman-dashboard-language', lang), language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(`${base}${screen.path}`);
  await page.locator('.dashboard-main').waitFor();
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('.dashboard-skeleton, .dashboard-stat__skeleton, [aria-busy="true"]'), null, { timeout: 15000 }).catch(() => {});
  if (screen.step) await screen.step(page);
  await page.waitForTimeout(300);
  return { context, page };
}

// English UI copy: every string literal and JSX text in src/dashboard (tests and the Arabic dictionary
// excluded). On an Arabic page, visible text equal to one of these is untranslated UI text; names,
// emails and other data never appear as literals in the source, so they are not reported.
function englishCopy() {
  const copy = new Set();
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (!file.includes(`${path.sep}i18n${path.sep}ar`) && entry.name !== 'dev') walk(file); return; }
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return;
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/'((?:[^'\\\n]|\\.){3,})'|"([^"\\\n]{3,})"|>([^<>{}\n]{3,})</g)) {
      const text = (match[1] || match[2] || match[3] || '').replace(/\\'/g, "'").replace(/\s+/g, ' ').trim();
      if (/^[A-Z][a-z]/.test(text) && /[a-z]{2,}/.test(text) && !/[{}$<>=;]|=>/.test(text) && !/^[A-Z][a-z]+\/[A-Z][A-Za-z_]+$/.test(text)) copy.add(text);
    }
  });
  walk('src/dashboard');
  // Single capitalised words that are also brand or language names stay allowed.
  ['Musliman', 'English', 'WhatsApp', 'Zoom', 'Google Meet', 'Supabase'].forEach((word) => copy.delete(word));
  return [...copy];
}
const copyList = englishCopy();

async function englishOnArabicPage(page) {
  return page.evaluate((copy) => {
    const english = new Set(copy);
    const found = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent.replace(/\s+/g, ' ').trim();
      if (!english.has(text)) continue;
      const el = node.parentElement;
      if (!el || el.closest('script, style, option, [aria-hidden="true"], .dashboard-sr-only')) continue;
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(el).visibility === 'hidden') continue;
      found.add(`${el.tagName.toLowerCase()}.${(el.className || '').toString().split(' ')[0]}: ${text.slice(0, 80)}`);
    }
    // Accessible names count too: aria-label, placeholder and title.
    for (const el of document.querySelectorAll('[aria-label], [placeholder], [title]')) {
      for (const name of ['aria-label', 'placeholder', 'title']) {
        const value = (el.getAttribute(name) || '').trim();
        if (value && english.has(value) && !el.closest('[aria-hidden="true"]')) found.add(`${el.tagName.toLowerCase()}[${name}]: ${value.slice(0, 80)}`);
      }
    }
    return [...found];
  }, copyList);
}

async function tapTargets(page) {
  return page.evaluate(() => {
    const rows = [];
    for (const el of document.querySelectorAll('main button, main a[href], main select, main input:not([type=hidden]):not([type=checkbox]):not([type=radio]), main [role="button"], [role="dialog"] button, [role="dialog"] input:not([type=checkbox]):not([type=radio]), [role="dialog"] select, .dashboard-topbar button, .dashboard-topbar select')) {
      if (el.closest('[inert], [aria-hidden="true"]') || el.disabled) continue;
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(el).visibility === 'hidden') continue;
      // Links inside running text are exempt (WCAG 2.5.8 inline exception).
      if (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.closest('p, li, td')) continue;
      if (box.width < 44 || box.height < 44) rows.push(`${el.tagName.toLowerCase()}[${(el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || el.className).toString().replace(/\s+/g, ' ').trim().slice(0, 40)}] ${Math.round(box.width)}x${Math.round(box.height)}`);
    }
    return [...new Set(rows)];
  });
}

const report = { axe: [], english: [], taps: [] };
for (const language of ['en', 'ar']) {
  for (const screen of screens.filter((s) => !only || only.has(s.id))) {
    for (const width of widths) {
      const label = `${screen.id} ${language} ${width}`;
      const { context, page } = await open(screen, language, width);
      try {
        // A1: axe, WCAG 2.1 A/AA rules; serious and critical fail.
        await page.addScriptTag({ path: axePath });
        const axe = await page.evaluate(async () => {
          const result = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
          return result.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, sample: v.nodes.slice(0, 2).map((n) => n.target.join(' ')) }));
        });
        const serious = axe.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        check(`${label}: axe finds no serious or critical violations`, serious.length === 0, serious);
        axe.filter((v) => !serious.includes(v)).forEach((v) => report.axe.push(`${label}: ${v.impact} ${v.id} (${v.nodes})`));

        // A3: one h1, named navigation, the active area marked.
        const landmarks = await page.evaluate(() => ({
          h1: [...document.querySelectorAll('h1')].filter((h) => h.getBoundingClientRect().height > 0 || !h.closest('[hidden]')).length,
          namedNav: [...document.querySelectorAll('nav')].some((n) => n.getAttribute('aria-label') || n.getAttribute('aria-labelledby')),
          current: Boolean(document.querySelector('[aria-current="page"], [aria-current="true"]')),
          main: Boolean(document.querySelector('main')),
          lang: document.documentElement.lang, dir: document.documentElement.dir,
        }));
        check(`${label}: one h1, a named nav, a main landmark and aria-current`, landmarks.h1 === 1 && landmarks.namedNav && landmarks.current && landmarks.main, landmarks);
        check(`${label}: <html lang/dir> match the language`, landmarks.lang === language && landmarks.dir === (language === 'ar' ? 'rtl' : 'ltr'), landmarks);

        // R1: no page-level sideways scroll.
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        check(`${label}: no page-level horizontal scroll`, overflow <= 1, { overflow });

        if (width < 1024) {
          const small = await tapTargets(page);
          small.forEach((row) => report.taps.push(`${label}: ${row}`));
          check(`${label}: touch targets at least 44 x 44 px`, small.length === 0, small);
        }
        if (language === 'ar') {
          const english = await englishOnArabicPage(page);
          english.forEach((row) => report.english.push(`${screen.id}: ${row}`));
          check(`${label}: no English UI text on the Arabic page`, english.length === 0, english);
        }
      } catch (error) {
        check(`${label}: screen opened and was checked`, false, String(error.message || error));
      } finally {
        await context.close();
      }
    }
  }
}

// A2: keyboard. Visible focus, Escape closes the lead drawer and the phone menu, focus returns.
for (const language of ['en', 'ar']) {
  const screen = screens.find((s) => s.id === 'leads-table');
  const { context, page } = await open(screen, language, 1440);
  try {
    const unfocusedVisible = [];
    for (let i = 0; i < 25; i += 1) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        // The ring may be drawn on the control or on its wrapper through :focus-within (search box).
        const hasRing = (node) => {
          const cs = getComputedStyle(node);
          return (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== 'none');
        };
        const ring = hasRing(el) || Boolean(el.parentElement && el.parentElement.matches(':focus-within') && hasRing(el.parentElement));
        return { ring, name: (el.getAttribute('aria-label') || el.innerText || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 40) };
      });
      if (info && !info.ring) unfocusedVisible.push(info.name);
    }
    check(`keyboard ${language}: every focused control shows a visible focus ring (first 25 tab stops)`, unfocusedVisible.length === 0, unfocusedVisible);

    const trigger = page.locator('.dashboard-table tbody tr button, .dashboard-table tbody tr a, .lead-card').first();
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.locator('[role="dialog"]').first();
    const opened = await dialog.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
    check(`keyboard ${language}: Enter on a lead opens its details`, opened);
    if (opened) {
      const focusInside = await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
      check(`keyboard ${language}: focus moves into the details panel`, focusInside);
      await page.keyboard.press('Escape');
      const closed = await dialog.waitFor({ state: 'hidden', timeout: 5000 }).then(() => true).catch(() => false);
      check(`keyboard ${language}: Escape closes the details panel`, closed);
      const returned = await trigger.evaluate((el) => el === document.activeElement || el.contains(document.activeElement));
      check(`keyboard ${language}: focus returns to the control that opened it`, returned);
    }
  } finally {
    await context.close();
  }

  // Phone menu: Escape closes, focus returns to the menu button.
  const phone = await open(screens[0], language, 390);
  try {
    const menuButton = phone.page.locator('.dashboard-topbar button[aria-controls], .dashboard-topbar button[aria-expanded]').first();
    await menuButton.focus();
    await phone.page.keyboard.press('Enter');
    await phone.page.waitForTimeout(400);
    const expanded = await menuButton.getAttribute('aria-expanded');
    check(`keyboard ${language} 390: Enter on the menu button opens the menu`, expanded === 'true', { expanded });
    await phone.page.keyboard.press('Escape');
    await phone.page.waitForTimeout(400);
    check(`keyboard ${language} 390: Escape closes the menu`, (await menuButton.getAttribute('aria-expanded')) === 'false');
    check(`keyboard ${language} 390: focus returns to the menu button`, await menuButton.evaluate((el) => el === document.activeElement));
  } finally {
    await phone.context.close();
  }
}

// A4: reduced motion. Drawer, sidebar and toast animations are off.
for (const language of ['en', 'ar']) {
  const { context, page } = await open(screens.find((s) => s.id === 'lead-drawer'), language, 390, { reducedMotion: 'reduce' });
  try {
    const durations = await page.evaluate(() => {
      const longest = (el) => {
        if (!el) return 0;
        const cs = getComputedStyle(el);
        const parse = (value) => Math.max(...value.split(',').map((v) => parseFloat(v) * (v.trim().endsWith('ms') ? 1 : 1000)));
        return Math.max(parse(cs.transitionDuration), parse(cs.animationDuration));
      };
      return {
        drawer: longest(document.querySelector('[role="dialog"]')),
        sidebar: longest(document.querySelector('.dashboard-sidebar')),
      };
    });
    check(`reduced motion ${language}: drawer and menu animate for at most 10 ms`, durations.drawer <= 10 && durations.sidebar <= 10, durations);
  } finally {
    await context.close();
  }
}

// R3: phone keyboard emulated as a short viewport (390 x 450). In the payment form the focused field
// is visible, and the save button can be reached by scrolling inside the dialog.
for (const language of ['en', 'ar']) {
  const { context, page } = await open(screens.find((s) => s.id === 'payment-modal'), language, 390, { height: 450 });
  try {
    const dialog = page.locator('[role="dialog"]').first();
    const field = dialog.locator('input:not([type=hidden]), select, textarea').first();
    await field.focus();
    await page.waitForTimeout(200);
    const fieldBox = await field.boundingBox();
    check(`phone keyboard ${language}: the focused field is on screen`, fieldBox && fieldBox.y >= 0 && fieldBox.y + fieldBox.height <= 450, fieldBox);
    const fits = await dialog.evaluate((el) => {
      const box = el.getBoundingClientRect();
      let scroller = el;
      for (const node of el.querySelectorAll('*')) if (node.scrollHeight > node.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(node).overflowY)) { scroller = node; break; }
      return { top: box.top, bottom: box.bottom, scrollable: scroller.scrollHeight <= scroller.clientHeight + 2 || /(auto|scroll)/.test(getComputedStyle(scroller).overflowY) };
    });
    check(`phone keyboard ${language}: the form fits the short screen or scrolls inside`, fits.top >= -1 && fits.bottom <= 451 && fits.scrollable, fits);
    const submit = dialog.locator('button[type="submit"], .dashboard-modal__actions button').last();
    await submit.scrollIntoViewIfNeeded();
    const submitBox = await submit.boundingBox();
    check(`phone keyboard ${language}: the save button can be scrolled into view`, submitBox && submitBox.y >= 0 && submitBox.y + submitBox.height <= 450, submitBox);
  } finally {
    await context.close();
  }
}

// Language switch without reload: dates and times formatted by services follow the new language
// (pages reload their data when the language changes; open UI state is kept).
const englishDate = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b|\d\s?(AM|PM)\b/;
const arabicDate = /(يناير|فبراير|مارس|أبريل|مايو|يونيو|يوليو|أغسطس|سبتمبر|أكتوبر|نوفمبر|ديسمبر|\d\s?[صم]\b)/;
const switchScreens = [
  ...['overview-dashboard', 'teacher-home', 'student-home'].map((id) => screens.find((s) => s.id === id)),
  ...['schedule', 'classes', 'payments', 'attendance', 'homework', 'progress', 'messages'].map((section) => ({ id: `student-${section}`, user: 'yasmin.student@demo.test', path: `/dashboard/student/${section}` })),
  ...['schedule', 'students', 'trials'].map((section) => ({ id: `teacher-${section}`, user: 'amina.hassan@demo.test', path: `/dashboard/teacher/${section}` })),
];
for (const screen of switchScreens) {
  const id = screen.id;
  const { context, page } = await open(screen, 'en', 1440);
  try {
    const select = page.locator('.dashboard-language-select select').first();
    await select.selectOption('ar');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(1200);
    const arText = await page.locator('main').innerText();
    const strayEnglish = arText.match(englishDate);
    check(`language switch ${id}: after EN → AR no English month or AM/PM remains`, !strayEnglish, strayEnglish && arText.slice(Math.max(0, strayEnglish.index - 60), strayEnglish.index + 40));
    const englishCopyLeft = await englishOnArabicPage(page);
    check(`language switch ${id}: no English UI text after switching to Arabic`, englishCopyLeft.length === 0, englishCopyLeft);
    await select.selectOption('en');
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(1200);
    const enText = await page.locator('main').innerText();
    const strayArabic = enText.match(arabicDate);
    check(`language switch ${id}: after AR → EN no Arabic month or ص/م remains`, !strayArabic, strayArabic && enText.slice(Math.max(0, strayArabic.index - 60), strayArabic.index + 40));
  } finally {
    await context.close();
  }
}

// B-6.9f: an unknown section URL shows a not-found state with a working link home, in both languages.
for (const language of ['en', 'ar']) {
  const { context, page } = await open({ user: 'ops.admin@demo.test', path: '/dashboard/admin/no-such-section' }, language, 390);
  try {
    const text = await page.locator('.dashboard-empty').innerText();
    check(`not found ${language}: unknown section says the page was not found`, language === 'en' ? /Page not found/.test(text) : /الصفحة غير موجودة/.test(text), text.slice(0, 120));
    await page.locator('.dashboard-empty a').click();
    await page.waitForURL((url) => url.pathname === '/dashboard/admin');
    check(`not found ${language}: the link returns to the home page`, true);
  } finally {
    await context.close();
  }
}

await browser.close();
if (report.axe.length) notes.push(`Minor/moderate axe findings (not failing):\n  ${[...new Set(report.axe)].join('\n  ')}`);
notes.forEach((note) => console.log(note));
console.log(`\nAccessibility browser checks: ${passes} passed, ${failures} failed.`);
if (failures) process.exit(1);
