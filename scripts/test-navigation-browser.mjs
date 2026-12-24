/* global console, process, document, window, URL */
// Browser test of the Phase 2 navigation (areas + area tabs) against the LOCAL stack and dev server:
// every pre-Phase-2 URL still opens directly (deep link) and highlights the right area and tab, each
// role sees only the areas it could open before, refresh and back/forward behave, Admissions keeps a
// direct link to Trials (which stay under Sessions), keyboard and Arabic work, and phones use the drawer.
//
//   LOCAL_SUPABASE_URL=... LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... \
//   DASHBOARD_URL=http://127.0.0.1:5199 node scripts/test-navigation-browser.mjs
import { chromium } from 'playwright-core';
import { localClients, must, password, seedTimetableFixtures } from './timetable-local-fixtures.mjs';

const base = process.env.DASHBOARD_URL || 'http://127.0.0.1:5199';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('DASHBOARD_URL must be a local dev server.');

let passed = 0;
function check(label, condition, details = '') {
  if (!condition) throw new Error(`FAIL: ${label}${details ? ` (${typeof details === 'string' ? details : JSON.stringify(details)})` : ''}`);
  passed += 1;
  console.log(`  PASS: ${label}`);
}

const env = localClients();
await seedTimetableFixtures(env);
const { service } = env;
// Synthetic accounts for the roles the timetable fixtures do not create.
for (const [email, fullName, role] of [
  ['fatima.finance@demo.test', 'Fatima Finance', 'finance'],
  ['victor.viewer@demo.test', 'Victor Viewer', 'viewer'],
  ['yasmin.student@demo.test', 'Yasmin Abdel-Fattah', 'student'],
]) {
  const { data: existing } = await service.from('profiles').select('id').eq('email', email).maybeSingle();
  if (existing) continue;
  const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error(`create ${email}: ${error.message}`);
  await must(service.from('profiles').insert({ id: data.user.id, full_name: fullName, email, role, status: 'active' }), `profile ${email}`);
}
const { data: anyStudent } = await service.from('students').select('id').limit(1).single();

const A = '/dashboard/admin';
const T = '/dashboard/teacher';
const S = '/dashboard/student';

// Expected sidebar per account: [area label, area link] and every page it could open before, with its area.
const accounts = {
  'ops.admin@demo.test': {
    areas: [['Overview', A], ['Admissions', `${A}/leads`], ['Students', `${A}/students`], ['Teachers', `${A}/teachers`],
      ['Sessions', `${A}/timetable`], ['Finance', `${A}/payments`], ['Reports', `${A}/reports`], ['Settings', `${A}/accounts`]],
    pages: [[A, 'Overview'], [`${A}/operations`, 'Overview'], [`${A}/leads`, 'Admissions'], [`${A}/students`, 'Students'], [`${A}/teachers`, 'Teachers'],
      [`${A}/timetable`, 'Sessions'], [`${A}/classes`, 'Sessions'], [`${A}/free-trials`, 'Sessions'], [`${A}/attendance`, 'Sessions'],
      [`${A}/payments`, 'Finance'], [`${A}/payroll`, 'Finance'], [`${A}/reports`, 'Reports'],
      [`${A}/accounts`, 'Settings'], [`${A}/compliance`, 'Settings'], [`${A}/settings`, 'Settings']],
  },
  'omar.manager@demo.test': {
    areas: [['Overview', A], ['Students', `${A}/students`], ['Teachers', `${A}/teachers`], ['Sessions', `${A}/timetable`], ['Reports', `${A}/reports`], ['Settings', `${A}/compliance`]],
    pages: [[A, 'Overview'], [`${A}/operations`, 'Overview'], [`${A}/students`, 'Students'], [`${A}/teachers`, 'Teachers'], [`${A}/timetable`, 'Sessions'],
      [`${A}/classes`, 'Sessions'], [`${A}/attendance`, 'Sessions'], [`${A}/reports`, 'Reports'], [`${A}/compliance`, 'Settings']],
  },
  'sara.admissions@demo.test': {
    areas: [['Overview', `${A}/operations`], ['Admissions', `${A}/leads`], ['Sessions', `${A}/timetable`]],
    pages: [[`${A}/operations`, 'Overview'], [`${A}/leads`, 'Admissions'], [`${A}/timetable`, 'Sessions'], [`${A}/free-trials`, 'Sessions']],
  },
  'fatima.finance@demo.test': {
    areas: [['Overview', `${A}/operations`], ['Sessions', `${A}/timetable`], ['Finance', `${A}/payments`], ['Reports', `${A}/reports`]],
    pages: [[`${A}/operations`, 'Overview'], [`${A}/timetable`, 'Sessions'], [`${A}/payments`, 'Finance'], [`${A}/payroll`, 'Finance'], [`${A}/reports`, 'Reports']],
  },
  'victor.viewer@demo.test': { areas: [['Reports', `${A}/reports`]], pages: [[`${A}/reports`, 'Reports']] },
  'amina.hassan@demo.test': {
    areas: [['Dashboard', T], ['Schedule', `${T}/sessions`], ['Attendance', `${T}/attendance`], ['Student Evaluations', `${T}/evaluations`],
      ['My Students', `${T}/students`], ['Free Trials', `${T}/free-trials`], ['Messages', `${T}/messages`], ['Reports', `${T}/reports`],
      ['Hours & Earnings', `${T}/earnings`], ['Account', `${T}/profile`]],
    pages: [[T, 'Dashboard'], [`${T}/sessions`, 'Schedule'], [`${T}/timetable`, 'Schedule'], [`${T}/schedule`, 'Schedule'], [`${T}/classes`, 'Schedule'],
      [`${T}/attendance`, 'Attendance'], [`${T}/evaluations`, 'Student Evaluations'], [`${T}/students`, 'My Students'], [`${T}/free-trials`, 'Free Trials'],
      [`${T}/messages`, 'Messages'], [`${T}/reports`, 'Reports'], [`${T}/earnings`, 'Hours & Earnings'], [`${T}/profile`, 'Account'], [`${T}/settings`, 'Account']],
  },
  'yasmin.student@demo.test': {
    areas: [['Dashboard', S], ['Schedule', `${S}/schedule`], ['Free Trial', `${S}/free-trial`], ['Attendance', `${S}/attendance`], ['Homework', `${S}/homework`],
      ['Progress', `${S}/progress`], ['Messages', `${S}/messages`], ['Payments', `${S}/payments`], ['Account', `${S}/profile`]],
    pages: [[S, 'Dashboard'], [`${S}/schedule`, 'Schedule'], [`${S}/timetable`, 'Schedule'], [`${S}/classes`, 'Schedule'], [`${S}/free-trial`, 'Free Trial'],
      [`${S}/attendance`, 'Attendance'], [`${S}/homework`, 'Homework'], [`${S}/progress`, 'Progress'], [`${S}/messages`, 'Messages'],
      [`${S}/payments`, 'Payments'], [`${S}/profile`, 'Account'], [`${S}/settings`, 'Account']],
  },
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function session(email, { language = 'en', width = 1280, height = 900 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, timezoneId: 'Africa/Cairo', hasTouch: width < 1024 });
  await context.addInitScript((lang) => window.localStorage.setItem('musliman-dashboard-language', lang), language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(`${base}/dashboard/login`);
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  await page.locator('.dashboard-main').waitFor();
  return { context, page };
}

const sidebarLinks = (page) => page.locator('.dashboard-sidebar__nav a').evaluateAll((links) => links.map((a) => [a.textContent.trim(), a.getAttribute('href')]));
const current = (page, selector) => page.locator(selector).evaluateAll((links) => links
  .filter((a) => a.hasAttribute('aria-current'))
  .map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href'), value: a.getAttribute('aria-current') })));
const tabsOf = (page) => page.locator('.dashboard-area-tabs a:not(.dashboard-area-tabs__link--related)').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
const open = async (page, path) => {
  await page.goto(`${base}${path}`);
  await page.locator('.dashboard-sidebar__nav a').first().waitFor({ state: 'attached' });
  await page.waitForLoadState('networkidle');
};

// ---------------------------------------------------------------------------
console.log('Roles: areas, deep links and the highlighted area and tab (English, 1280 px)');
for (const [email, expected] of Object.entries(accounts)) {
  const { context, page } = await session(email);
  const who = email.split('@')[0];
  check(`${who}: sidebar shows ${expected.areas.length} areas, in order, each opening a page it could open before`,
    JSON.stringify(await sidebarLinks(page)) === JSON.stringify(expected.areas), await sidebarLinks(page));
  check(`${who}: at most 10 top-level items`, expected.areas.length <= 10);
  for (const [path, area] of expected.pages) {
    await open(page, path);
    const url = new URL(page.url()).pathname;
    const marked = await current(page, '.dashboard-sidebar__nav a');
    const tabs = await tabsOf(page);
    const tabMarked = await current(page, '.dashboard-area-tabs a');
    const tabOk = tabs.length < 2 ? true : tabMarked.length === 1 && tabMarked[0].href === path && tabMarked[0].value === 'page';
    check(`${who}: ${path} opens directly and marks ${area}${tabs.length > 1 ? ` with ${tabs.length} tabs` : ''}`,
      url === path && marked.length === 1 && marked[0].text === area && tabOk, { url, marked, tabs, tabMarked });
  }
  await context.close();
}

// ---------------------------------------------------------------------------
console.log('Refresh, back/forward, detail pages and Admissions → Trials (admin)');
{
  const { context, page } = await session('ops.admin@demo.test');
  await open(page, `${A}/timetable`);
  check('Sessions shows Timetable · Classes · Trials · Attendance', JSON.stringify(await tabsOf(page)) === JSON.stringify([`${A}/timetable`, `${A}/classes`, `${A}/free-trials`, `${A}/attendance`]));
  await page.locator(`.dashboard-area-tabs a[href="${A}/classes"]`).click();
  await page.waitForURL((url) => url.pathname === `${A}/classes`);
  await page.locator(`.dashboard-area-tabs a[href="${A}/free-trials"]`).click();
  await page.waitForURL((url) => url.pathname === `${A}/free-trials`);
  await page.goBack();
  await page.waitForURL((url) => url.pathname === `${A}/classes`);
  const backMarked = await page.locator(`.dashboard-area-tabs a[aria-current="page"][href="${A}/classes"]`).waitFor({ timeout: 10000 }).then(() => true, () => false);
  check('Back returns to Classes and marks the Classes tab', backMarked, await current(page, '.dashboard-area-tabs a'));
  await page.goBack();
  await page.waitForURL((url) => url.pathname === `${A}/timetable`);
  await page.goForward();
  await page.waitForURL((url) => url.pathname === `${A}/classes`);
  check('Forward works across area tabs', new URL(page.url()).pathname === `${A}/classes`);

  await open(page, `${A}/free-trials`);
  await page.reload();
  await page.locator('.dashboard-area-tabs').waitFor();
  check('Refresh on Trials keeps Sessions and the Trials tab marked',
    (await current(page, '.dashboard-sidebar__nav a'))[0]?.text === 'Sessions' && (await current(page, '.dashboard-area-tabs a'))[0]?.href === `${A}/free-trials`);

  await open(page, `${A}/students/${anyStudent.id}`);
  const studentMarks = await current(page, '.dashboard-sidebar__nav a');
  check('a student record marks Students as the current area (aria-current="true")', studentMarks.length === 1 && studentMarks[0].text === 'Students' && studentMarks[0].value === 'true', studentMarks);

  await open(page, `${A}/operations`);
  const overview = await current(page, '.dashboard-sidebar__nav a');
  check('Operations marks Overview as the area, not as the current page', overview[0]?.text === 'Overview' && overview[0]?.value === 'true', overview);

  await open(page, `${A}/leads`);
  const related = page.locator('.dashboard-area-tabs a.dashboard-area-tabs__link--related');
  check('Admissions shows a direct Trials link', await related.count() === 1 && await related.getAttribute('href') === `${A}/free-trials` && !(await related.getAttribute('aria-current')));
  await related.click();
  await page.waitForURL((url) => url.pathname === `${A}/free-trials`);
  // Wait for the route change to render (React may commit just after the URL changes).
  await page.waitForFunction(() => document.querySelector('.dashboard-sidebar__nav a[aria-current]')?.textContent?.trim() === 'Sessions', null, { timeout: 5000 }).catch(() => {});
  check('the Trials link opens the Trials page inside Sessions', (await current(page, '.dashboard-sidebar__nav a'))[0]?.text === 'Sessions');

  await open(page, `${A}/timetable`);
  await page.locator(`.dashboard-area-tabs a[href="${A}/timetable"]`).focus();
  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => document.activeElement?.getAttribute('href'));
  await page.keyboard.press('Enter');
  await page.waitForURL((url) => url.pathname === `${A}/classes`);
  check('keyboard: Tab moves to the next area tab and Enter opens it', focused === `${A}/classes`);
  await context.close();
}

// ---------------------------------------------------------------------------
console.log('Access is unchanged: a viewer cannot open Leads by URL');
{
  const { context, page } = await session('victor.viewer@demo.test');
  await page.goto(`${base}${A}/leads`);
  await page.locator('.dashboard-main').waitFor();
  await page.waitForTimeout(500);
  const text = await page.locator('.dashboard-content').innerText();
  check('the viewer does not get the leads list', new URL(page.url()).pathname !== `${A}/leads` || !/Admissions Pipeline|Add Lead/.test(text), new URL(page.url()).pathname);
  await context.close();
}

// ---------------------------------------------------------------------------
console.log('Arabic: area names and tab labels translated, nothing left in English');
{
  const { context, page } = await session('ops.admin@demo.test', { language: 'ar' });
  await open(page, `${A}/timetable`);
  const labels = (await sidebarLinks(page)).map(([label]) => label);
  check('Arabic sidebar: 8 areas, Overview first, no English text', labels.length === 8 && labels[0] === 'نظرة عامة' && labels.every((label) => !/[A-Za-z]/.test(label)), labels);
  const tabLabels = await page.locator('.dashboard-area-tabs a').allInnerTexts();
  check('Arabic area tabs have no English text', tabLabels.length === 4 && tabLabels.every((label) => !/[A-Za-z]/.test(label)), tabLabels);
  const navLabel = await page.locator('.dashboard-area-tabs').getAttribute('aria-label');
  check('the area tabs are announced in Arabic', /^صفحات /.test(navLabel || ''), navLabel);
  await context.close();
}

// ---------------------------------------------------------------------------
console.log('Phones: the drawer lists the areas, tabs scroll inside the page');
for (const language of ['en', 'ar']) {
  const { context, page } = await session('ops.admin@demo.test', { language, width: 390, height: 800 });
  await open(page, `${A}/leads`);
  await page.locator('.dashboard-menu-toggle').click();
  await page.waitForTimeout(300);
  check(`${language} 390px: the drawer lists the 8 areas`, (await sidebarLinks(page)).length === 8);
  await page.locator(`.dashboard-sidebar a[href="${A}/timetable"]`).click();
  await page.waitForURL((url) => url.pathname === `${A}/timetable`);
  await page.waitForFunction(() => document.querySelectorAll('.dashboard-area-tabs a').length === 4 && !document.querySelector('.dashboard-sidebar.is-open'), null, { timeout: 5000 }).catch(() => {});
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  const tabHeights = await page.locator('.dashboard-area-tabs a').evaluateAll((links) => links.map((a) => Math.round(a.getBoundingClientRect().height)));
  check(`${language} 390px: Sessions tabs shown, at least 44 px tall, no sideways page scroll`,
    !overflow && tabHeights.length === 4 && tabHeights.every((h) => h >= 44) && !(await page.locator('.dashboard-sidebar').evaluate((el) => el.classList.contains('is-open'))), { overflow, tabHeights });
  await context.close();
}

await browser.close();
console.log(`\nNavigation browser checks passed: ${passed}.`);
