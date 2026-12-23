/* global console, process, document, window, getComputedStyle */
// Screenshot matrix of the dashboard for visual review (Phase 2 quality gate).
// LOCAL Supabase stack + local dev server, synthetic people only (@demo.test),
// installed Chrome through playwright-core. Writes PNGs to SCREENS_OUT:
//   <out>/<screen>__<lang>__<width>.png   plus <out>/manifest.json
//
//   LOCAL_SUPABASE_URL=... LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... \
//   DASHBOARD_URL=http://127.0.0.1:5199 SCREENS_OUT=/abs/dir node scripts/capture-dashboard-screens.mjs
// Optional: SCREENS_WIDTHS=360,390,768,1024,1280,1440  SCREENS_LANGS=en,ar  SCREENS_ONLY=leads-table,reports
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { localClients, must, password, seedTimetableFixtures } from './timetable-local-fixtures.mjs';

const base = process.env.DASHBOARD_URL || 'http://127.0.0.1:5199';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('DASHBOARD_URL must be a local dev server.');
const out = process.env.SCREENS_OUT;
if (!out || !path.isAbsolute(out)) throw new Error('Set SCREENS_OUT to an absolute directory.');
fs.mkdirSync(out, { recursive: true });
const widths = (process.env.SCREENS_WIDTHS || '360,390,768,1024,1280,1440').split(',').map(Number);
const languages = (process.env.SCREENS_LANGS || 'en,ar').split(',');
const only = process.env.SCREENS_ONLY ? new Set(process.env.SCREENS_ONLY.split(',')) : null;

const env = localClients();
const fixtures = await seedTimetableFixtures(env);
const extra = await seedScreenFixtures(env, fixtures);

// Each screen: who signs in, where to go, and an optional step before the picture.
const screens = [
  { id: 'overview-dashboard', user: 'ops.admin@demo.test', path: '/dashboard/admin' },
  { id: 'overview-operations', user: 'ops.admin@demo.test', path: '/dashboard/admin/operations' },
  { id: 'leads-table', user: 'ops.admin@demo.test', path: '/dashboard/admin/leads', ready: '[data-lead-signals~="shared-contact"]' },
  { id: 'leads-pipeline', user: 'ops.admin@demo.test', path: '/dashboard/admin/leads', step: async (page) => {
    await page.locator('.dashboard-view-toggle button').nth(1).click();
    await page.waitForTimeout(600);
  } },
  { id: 'lead-drawer', user: 'ops.admin@demo.test', path: `/dashboard/admin/leads?lead=${extra.drawerLeadId}`, step: async (page) => {
    await page.locator('[role="dialog"], .dashboard-drawer').first().waitFor({ state: 'visible' });
    await page.waitForTimeout(500);
  } },
  { id: 'students', user: 'ops.admin@demo.test', path: '/dashboard/admin/students', ready: '.dashboard-table tbody tr' },
  { id: 'teacher-profile', user: 'ops.admin@demo.test', path: `/dashboard/admin/teachers/${fixtures.teachers.amina.id}` },
  { id: 'sessions-timetable', user: 'ops.admin@demo.test', path: '/dashboard/admin/timetable' },
  { id: 'sessions-trials', user: 'ops.admin@demo.test', path: '/dashboard/admin/free-trials' },
  { id: 'finance-payments', user: 'ops.admin@demo.test', path: '/dashboard/admin/payments' },
  { id: 'payment-modal', user: 'ops.admin@demo.test', path: '/dashboard/admin/payments', step: async (page) => {
    await page.getByRole('button', { name: /record payment|تسجيل دفعة|سجل دفعة/i }).first().click();
    await page.locator('[role="dialog"]').first().waitFor({ state: 'visible' });
    await page.waitForTimeout(400);
  } },
  { id: 'reports', user: 'ops.admin@demo.test', path: '/dashboard/admin/reports' },
  { id: 'settings-accounts', user: 'ops.admin@demo.test', path: '/dashboard/admin/accounts' },
  { id: 'finance-role-home', user: 'fatima.finance@demo.test', path: '/dashboard/admin/operations' },
  { id: 'teacher-home', user: 'amina.hassan@demo.test', path: '/dashboard/teacher', ready: '.dashboard-action-menu, [aria-label="More actions"], [aria-label="المزيد من الإجراءات"]' },
  { id: 'student-home', user: extra.studentEmail, path: '/dashboard/student' },
].filter((screen) => !only || only.has(screen.id));

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const manifest = { capturedAt: new Date().toISOString(), base, widths, languages, screens: screens.map((s) => s.id), files: [], problems: [] };
const sessions = new Map();

async function signedIn(user, language) {
  const key = `${user}|${language}`;
  if (sessions.has(key)) return sessions.get(key);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Africa/Cairo', locale: language === 'ar' ? 'ar-EG' : 'en-GB' });
  await context.addInitScript((lang) => {
    window.localStorage.setItem('musliman-dashboard-language', lang);
  }, language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(`${base}/dashboard/login`);
  await page.locator('input[type="email"]').fill(user);
  await page.locator('input[type="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  const storage = await context.storageState();
  await context.close();
  sessions.set(key, storage);
  return storage;
}

const settle = async (page) => {
  await page.waitForLoadState('networkidle').catch(() => {});
  // Wait until nothing on the page is still loading (skeletons, busy regions, "Loading…" text).
  await page.waitForFunction(() => !document.querySelector('.dashboard-skeleton, .dashboard-stat__skeleton, [aria-busy="true"]')
    && !/Loading|جارٍ تحميل|جار تحميل|جارٍ التحميل/.test(document.querySelector('.dashboard-main')?.innerText || ''), null, { timeout: 15000 }).catch(() => {});
  // The dashboard scrolls inside .dashboard-main; let it grow so the screenshot shows the whole page.
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}'
    + '.dashboard-shell{height:auto!important;min-height:100vh!important;overflow:visible!important}.dashboard-main{height:auto!important;overflow:visible!important}' });
  // Unclip every ancestor of the page content so full-page screenshots include content below the first screen.
  await page.evaluate(() => {
    for (let el = document.querySelector('.dashboard-content'); el && el !== document.documentElement; el = el.parentElement) {
      const cs = getComputedStyle(el);
      if (cs.overflowY !== 'visible' || cs.height.endsWith('px')) {
        el.style.setProperty('height', 'auto', 'important');
        el.style.setProperty('max-height', 'none', 'important');
        el.style.setProperty('overflow', 'visible', 'important');
      }
    }
  });
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await page.waitForTimeout(350);
};

// Sign in once per person and language, then take the pictures in parallel.
const jobs = [];
for (const language of languages) for (const screen of screens) for (const width of widths) jobs.push({ language, screen, width });
for (const language of languages) for (const user of new Set(screens.map((s) => s.user))) await signedIn(user, language);
const concurrency = Number(process.env.SCREENS_CONCURRENCY || 4);
async function worker() {
  while (jobs.length) {
    const { language, screen, width } = jobs.shift();
    const storageState = await signedIn(screen.user, language);
      const context = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: 'Africa/Cairo', storageState,
        hasTouch: width < 1024, locale: language === 'ar' ? 'ar-EG' : 'en-GB' });
      await context.addInitScript((lang) => window.localStorage.setItem('musliman-dashboard-language', lang), language);
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      const file = `${screen.id}__${language}__${width}.png`;
      try {
        await page.goto(`${base}${screen.path}`);
        await page.locator('.dashboard-main').waitFor();
        // Some lists render their empty state before the data arrives: wait for the real content.
        if (screen.ready) await page.locator(screen.ready).first().waitFor({ state: 'attached', timeout: 15000 });
        await settle(page);
        if (screen.step) await screen.step(page);
        await settle(page);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
        // Action inventory: every control a person can reach on this screen (by accessible name),
        // so a design change that removes an action shows up in the comparison report.
        const actions = await page.evaluate(() => {
          const seen = new Set();
          for (const el of document.querySelectorAll('main button, main a[href], main select, main input:not([type=hidden]), main [role="button"], [role="dialog"] button, [role="dialog"] a[href], .dashboard-sidebar a[href], .dashboard-topbar button, .dashboard-topbar select')) {
            if (el.closest('[inert], [aria-hidden="true"]')) continue;
            const name = (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('name') || '').replace(/\s+/g, ' ').trim();
            if (name) seen.add(`${el.tagName.toLowerCase()}:${name.slice(0, 60)}`);
          }
          return [...seen].sort();
        });
        await page.screenshot({ path: path.join(out, file), fullPage: true });
        manifest.files.push({ file, screen: screen.id, language, width, pageOverflow: overflow, actions });
        console.log(`  ${file}${overflow ? '  (page scrolls sideways)' : ''}`);
      } catch (error) {
        manifest.problems.push({ file, error: String(error.message || error).slice(0, 300) });
        console.log(`  PROBLEM ${file}: ${String(error.message || error).slice(0, 160)}`);
      }
      await context.close();
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
manifest.files.sort((a, b) => a.file.localeCompare(b.file));
await browser.close();
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`${manifest.files.length} screenshots, ${manifest.problems.length} problems -> ${out}`);
if (manifest.problems.length) process.exitCode = 1;

// Realistic synthetic data for review: long and mixed-direction names, several
// statuses, two lead types and several currencies. Idempotent (marker: utm_campaign).
async function seedScreenFixtures({ service }, base) {
  const MARK = 'p2-screens';
  const extraAccount = async (email, fullName, role) => {
    const { data: existing } = await service.from('profiles').select('id').eq('email', email).maybeSingle();
    if (existing) return existing.id;
    const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw new Error(`create ${email}: ${error.message}`);
    await must(service.from('profiles').insert({ id: data.user.id, full_name: fullName, email, role, status: 'active' }), `profile ${email}`);
    return data.user.id;
  };
  await extraAccount('fatima.finance@demo.test', 'Fatima Finance', 'finance');
  await extraAccount('victor.viewer@demo.test', 'Victor Viewer', 'viewer');
  const studentEmail = 'yasmin.student@demo.test';
  const studentProfile = await extraAccount(studentEmail, 'Yasmin Abdel-Fattah (ياسمين عبد الفتاح)', 'student');

  const programs = await must(service.from('programs').select('id, slug, name'), 'programs');
  const program = (slug) => programs.find((row) => row.slug === slug);
  const day = 86400000;
  const now = Date.now();
  const names = [
    ['Abdul-Rahman Mohammed Al-Hashimi (عبد الرحمن محمد الهاشمي)', 'student', 'new', 'quran-memorization', 1],
    ['Maryam Elizabeth Thompson-Okafor', 'student', 'contacted', 'tajweed', 3],
    ['خديجة أحمد السيد', 'student', 'no_response', 'arabic-language', 9],
    ['Yusuf Ibrahim', 'student', 'trial_scheduled', 'quran-reading', 4],
    ['Sumayyah Al-Qahtani (سمية القحطاني)', 'student', 'follow_up_later', 'islamic-studies', 20],
    ['Omar Farouk Abdelaziz', 'student', 'enrolled', 'quran-reading', 35],
    ['Layla Haddad', 'student', 'lost', 'tarteel-qaidah', 41],
    ['Hamza Benali', 'student', 'new', 'islamic-values-children', 0],
    ['Aisha Noor Rahman', 'student', 'new', 'quran-tafseer', 2],
    ['Ibrahim Musa Sesay', 'student', 'contacted', 'quran-reading', 6],
    ['زينب علي حسن', 'student', 'new', 'quran-memorization', 1],
    ['Zakariya Ahmed (زكريا أحمد)', 'student', 'trial_completed', 'tajweed', 12],
    ['Ustadha Ruqayyah Bint Salim Al-Maliki', 'teacher_training', 'new', 'teacher-training', 2],
    ['Sheikh Abdullah Kareem', 'teacher_training', 'contacted', 'teacher-training', 8],
    ['محمد عبد الله الشريف', 'teacher_training', 'new', 'teacher-training', 15],
    ['Hafsa Mahmoud', 'teacher_training', 'no_response', 'teacher-training', 27],
  ];
  const { count } = await service.from('leads').select('id', { count: 'exact', head: true }).eq('utm_campaign', MARK);
  if ((count || 0) < names.length) {
    await must(service.from('leads').delete().eq('utm_campaign', MARK), 'reset screen leads');
    const rows = names.map(([full_name, lead_type, status, slug, daysAgo], index) => ({
      full_name, lead_type, status, utm_campaign: MARK, source: index % 3 ? 'website' : 'whatsapp',
      form_type: lead_type === 'teacher_training' ? 'teacher_training' : 'free_trial',
      whatsapp: `+2010000${String(41000 + index).padStart(5, '0')}`, email: `screens.lead${index}@demo.test`,
      country: ['Egypt', 'United Kingdom', 'Saudi Arabia', 'United States', 'Nigeria'][index % 5],
      student_age: lead_type === 'student' ? String(6 + (index % 30)) : null,
      program_id: program(slug)?.id ?? null, program_name: program(slug)?.name ?? null,
      teaching_language: index % 2 ? 'ar' : 'en', timezone: ['Africa/Cairo', 'Europe/London', 'Asia/Riyadh', 'America/New_York'][index % 4],
      created_at: new Date(now - daysAgo * day - index * 3600000).toISOString(),
      next_follow_up_at: status === 'contacted' || status === 'follow_up_later' ? new Date(now + (index % 2 ? -2 : 3) * day).toISOString() : null,
    }));
    await must(service.from('leads').insert(rows), 'screen leads');
  }
  const { data: drawerLead } = await service.from('leads').select('id').eq('utm_campaign', MARK).order('created_at', { ascending: false }).limit(1).single();

  let { data: student } = await service.from('students').select('id').eq('email', studentEmail).maybeSingle();
  if (!student) {
    student = await must(service.from('students').insert({ student_name: 'Yasmin Abdel-Fattah (ياسمين عبد الفتاح)', profile_id: studentProfile, email: studentEmail,
      parent_name: 'Khaled Abdel-Fattah', country: 'Egypt', status: 'active', program_id: program('quran-reading').id, assigned_teacher_id: base.teachers.amina.id,
      timezone: 'Africa/Cairo', teaching_language: 'ar', learner_type: 'child', age: 11 }).select('id').single(), 'screen student');
  }
  const { count: payCount } = await service.from('payments').select('id', { count: 'exact', head: true }).like('notes', 'screens:%');
  if (!payCount) {
    const iso = (offset) => new Date(now + offset * day).toISOString().slice(0, 10);
    const pays = [
      ['USD', 120, 'paid', -3, 27], ['EGP', 2400, 'paid', -10, 20], ['GBP', 95, 'pending', null, 5], ['SAR', 450, 'overdue', null, -4],
      ['USD', 240, 'paid', -32, -2], ['EUR', 110, 'refunded', -20, null], ['USD', 60, 'cancelled', null, null], ['EGP', 1800, 'pending', null, 12],
    ].map(([currency, amount, status, paidOffset, dueOffset], index) => ({
      student_id: index % 2 ? student.id : base.studentId, program_id: program('quran-reading').id, currency, amount, status,
      payment_method: ['card', 'bank_transfer', 'cash', 'paypal'][index % 4], payment_date: paidOffset === null ? null : iso(paidOffset),
      next_due_date: dueOffset === null ? null : iso(dueOffset), notes: `screens:${index}`, sessions_included: 8, sessions_remaining: 8 - index,
    }));
    await must(service.from('payments').insert(pays), 'screen payments');
  }
  return { drawerLeadId: drawerLead.id, studentEmail };
}
