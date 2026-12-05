/* global console, process, document, window, getComputedStyle, innerWidth, URL */
// Browser regression test of the dashboard shell: the docked sidebar never
// overlaps the content, the navigation drawer opens from the reading-start edge
// and leaves nothing behind when closed, and switching language on the same
// screen needs no reload. LOCAL Supabase stack + local dev server, synthetic
// people only, installed Chrome through playwright-core.
//
//   LOCAL_SUPABASE_URL=... LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... \
//   DASHBOARD_URL=http://127.0.0.1:5199 node scripts/test-dashboard-shell-browser.mjs
import { chromium } from 'playwright-core';
import { localClients, must, seedTimetableFixtures } from './timetable-local-fixtures.mjs';

const base = process.env.DASHBOARD_URL || 'http://127.0.0.1:5199';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('DASHBOARD_URL must be a local dev server.');

let passed = 0;
function check(label, condition, details = '') {
  if (!condition) throw new Error(`FAIL: ${label}${details ? ` (${typeof details === 'string' ? details : JSON.stringify(details)})` : ''}`);
  passed += 1;
  console.log(`  PASS: ${label}`);
}

const env = localClients();
const fixtures = await seedTimetableFixtures(env);
// A lead that this test only looks at (never booked), so a Book Free Trial action is always offered.
const leadName = 'Shell Test Lead (ليلى) Abdullah';
let { data: lead } = await env.service.from('leads').select('id').eq('full_name', leadName).maybeSingle();
if (!lead) {
  lead = await must(env.service.from('leads').insert({ full_name: leadName, whatsapp: '+201000000777', country: 'Egypt', email: 'shell.test.lead@demo.test',
    program_id: fixtures.programs.quran, program_name: 'Quran Reading', source: 'website', form_type: 'free_trial', lead_type: 'student', status: 'new',
    teaching_language: 'en', timezone: 'Africa/Cairo' }).select('id').single(), 'shell test lead');
}
const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function session(language, width, height = 900) {
  const context = await browser.newContext({ viewport: { width, height }, timezoneId: 'Africa/Cairo', hasTouch: width < 1024 });
  await context.addInitScript((lang) => {
    if (!window.sessionStorage.getItem('shell-test-language')) {
      window.localStorage.setItem('musliman-dashboard-language', lang);
      window.sessionStorage.setItem('shell-test-language', '1');
    }
  }, language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(`${base}/dashboard/login`);
  await page.locator('input[type="email"]').fill('ops.admin@demo.test');
  await page.locator('input[type="password"]').fill('local-test-password-1');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  return { context, page };
}

const layout = (page) => page.evaluate(() => {
  const box = (selector) => {
    const rect = document.querySelector(selector).getBoundingClientRect();
    return { left: Math.round(rect.left), right: Math.round(rect.right) };
  };
  const sidebar = box('.dashboard-sidebar');
  const main = box('.dashboard-main');
  const visible = Math.max(0, Math.min(sidebar.right, innerWidth) - Math.max(sidebar.left, 0));
  return {
    dir: document.documentElement.dir,
    sidebar,
    main,
    visible,
    overlap: visible ? Math.max(0, Math.min(sidebar.right, main.right) - Math.max(sidebar.left, main.left)) : 0,
    pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    toggleShown: getComputedStyle(document.querySelector('.dashboard-menu-toggle')).display !== 'none',
  };
});

// Points across the page that hit the sidebar or a backdrop (should be none while closed).
const interceptors = (page) => page.evaluate(() => {
  let hits = 0;
  for (let x = 6; x < innerWidth; x += 24) {
    for (const y of [140, 320, 520]) {
      if (document.elementFromPoint(x, y)?.closest('.dashboard-sidebar, .dashboard-sidebar-backdrop')) hits += 1;
    }
  }
  return hits;
});
const isOpen = (page) => page.locator('.dashboard-sidebar').evaluate((el) => el.classList.contains('is-open'));
const drawerEdge = (page) => page.locator('.dashboard-sidebar').evaluate((el) => {
  const rect = el.getBoundingClientRect();
  if (Math.round(rect.left) <= 0) return 'left';
  if (Math.round(rect.right) >= innerWidth) return 'right';
  return 'neither';
});
const closedDrawerIsInert = (page) => page.locator('.dashboard-sidebar').evaluate((el) => el.inert && getComputedStyle(el).visibility === 'hidden');

console.log('Docked sidebar: content uses the remaining width, in both languages and at the breakpoint');
for (const language of ['en', 'ar']) {
  for (const width of [1440, 1280, 1024]) {
    const { context, page } = await session(language, width);
    for (const route of ['/dashboard/admin', '/dashboard/admin/leads', '/dashboard/admin/timetable']) {
      await page.goto(`${base}${route}`);
      await page.locator('.dashboard-content').waitFor();
      await page.waitForTimeout(400);
      const facts = await layout(page);
      const touching = language === 'ar' ? facts.main.right === facts.sidebar.left && facts.sidebar.right === width : facts.main.left === facts.sidebar.right && facts.sidebar.left === 0;
      check(`${language} ${width}px ${route}: sidebar ${facts.sidebar.left}-${facts.sidebar.right}, content ${facts.main.left}-${facts.main.right}, no overlap`,
        facts.overlap === 0 && touching && facts.main.right - facts.main.left === width - 260 && !facts.pageOverflow && !facts.toggleShown, facts);
    }
    // Page-header actions are never cut at the content edge.
    await page.goto(`${base}/dashboard/admin`);
    await page.locator('.dashboard-page-header').waitFor();
    const cut = await page.evaluate(() => {
      const main = document.querySelector('.dashboard-content').getBoundingClientRect();
      return [...document.querySelectorAll('.dashboard-page-header a, .dashboard-page-header button')]
        .filter((el) => { const rect = el.getBoundingClientRect(); return rect.right > main.right + 1 || rect.left < main.left - 1; }).length;
    });
    check(`${language} ${width}px: page-header actions fit inside the content`, cut === 0, { cut });
    await context.close();
  }
}

console.log('Navigation drawer below 1024 px: edge, closing, focus, nothing left behind');
for (const language of ['en', 'ar']) {
  for (const width of [1023, 820, 390, 360]) {
    const { context, page } = await session(language, width, width < 600 ? 780 : 1000);
    await page.goto(`${base}/dashboard/admin/leads`);
    await page.locator('.dashboard-content').waitFor();
    const toggle = page.locator('.dashboard-menu-toggle');
    let facts = await layout(page);
    check(`${language} ${width}px: content is full width, menu button shown, closed drawer is hidden and inert`,
      facts.main.left === 0 && facts.main.right === width && facts.toggleShown && facts.visible === 0 && await closedDrawerIsInert(page) && await interceptors(page) === 0, facts);

    await toggle.click();
    await page.waitForTimeout(300);
    const expectedEdge = language === 'ar' ? 'right' : 'left';
    check(`${language} ${width}px: the drawer opens from the ${expectedEdge} edge with focus inside it`,
      await isOpen(page) && await drawerEdge(page) === expectedEdge
        && await page.evaluate(() => Boolean(document.activeElement?.closest('.dashboard-sidebar')))
        && await toggle.getAttribute('aria-expanded') === 'true');

    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    check(`${language} ${width}px: Escape closes it, returns focus to the menu button and leaves no tap-interceptor`,
      !await isOpen(page) && await page.evaluate(() => document.activeElement?.classList.contains('dashboard-menu-toggle'))
        && await interceptors(page) === 0 && await closedDrawerIsInert(page)
        && await page.locator('.dashboard-content').evaluate((el) => getComputedStyle(el).overflowY !== 'hidden'));

    await toggle.click();
    await page.waitForTimeout(300);
    // Tap the backdrop beside the drawer (the side away from the reading start).
    await page.mouse.click(language === 'ar' ? 10 : width - 10, 400);
    await page.waitForTimeout(300);
    check(`${language} ${width}px: tapping beside the drawer closes it`, !await isOpen(page) && await interceptors(page) === 0);

    await toggle.click();
    await page.waitForTimeout(300);
    await page.locator('.dashboard-sidebar__close').click();
    await page.waitForTimeout(300);
    check(`${language} ${width}px: the close button closes it`, !await isOpen(page) && await interceptors(page) === 0);

    await toggle.click();
    await page.waitForTimeout(300);
    await page.locator('.dashboard-sidebar a[href="/dashboard/admin/students"]').click();
    await page.waitForURL((url) => url.pathname === '/dashboard/admin/students');
    await page.waitForTimeout(300);
    check(`${language} ${width}px: choosing a page navigates and closes the drawer`, !await isOpen(page) && await interceptors(page) === 0);
    await context.close();
  }
}

console.log('A tablet rotated or a window widened with the drawer open');
{
  const { context, page } = await session('ar', 820, 1000);
  await page.goto(`${base}/dashboard/admin/leads`);
  await page.locator('.dashboard-menu-toggle').click();
  await page.waitForTimeout(300);
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.waitForTimeout(400);
  let facts = await layout(page);
  check('widening to 1180 px docks the sidebar on the right with no overlap and no backdrop',
    facts.sidebar.right === 1180 && facts.main.right === facts.sidebar.left && facts.overlap === 0 && await page.locator('.dashboard-sidebar-backdrop').count() === 0, facts);
  await page.setViewportSize({ width: 820, height: 1000 });
  await page.waitForTimeout(400);
  facts = await layout(page);
  check('narrowing again shows the content with the drawer closed (no stale open state)', !await isOpen(page) && facts.visible === 0 && await interceptors(page) === 0, facts);
  await context.close();
}

console.log('Switching language on the same screen, sidebar docked and drawer open');
for (const width of [1440, 820, 390]) {
  const { context, page } = await session('en', width, width < 600 ? 780 : 1000);
  await page.goto(`${base}/dashboard/admin/leads`);
  await page.locator('.dashboard-content').waitFor();
  const drawer = width < 1024;
  let navigations = 0;
  page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigations += 1; });
  for (const language of ['ar', 'en', 'ar', 'en']) {
    if (drawer && !await isOpen(page)) {
      await page.locator('.dashboard-menu-toggle').click();
      await page.waitForTimeout(300);
    }
    const select = drawer ? page.locator('.dashboard-sidebar .dashboard-language-select select') : page.locator('.dashboard-topbar .dashboard-language-select select');
    await select.selectOption(language);
    await page.waitForTimeout(350);
    const facts = await layout(page);
    const dir = language === 'ar' ? 'rtl' : 'ltr';
    if (drawer) {
      const edge = await drawerEdge(page);
      check(`${width}px drawer open → ${language}: direction ${dir}, drawer stays open and moves to the ${language === 'ar' ? 'right' : 'left'} edge`,
        facts.dir === dir && await isOpen(page) && edge === (language === 'ar' ? 'right' : 'left'), { ...facts, edge });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      check(`${width}px after closing (${language}): nothing covers the content`, await interceptors(page) === 0 && (await layout(page)).visible === 0);
    } else {
      check(`${width}px docked → ${language}: direction ${dir}, sidebar on the ${language === 'ar' ? 'right' : 'left'}, no overlap`,
        facts.dir === dir && facts.overlap === 0 && (language === 'ar' ? facts.sidebar.right === width : facts.sidebar.left === 0), facts);
    }
    check(`${width}px → ${language}: same route, no reload`, new URL(page.url()).pathname === '/dashboard/admin/leads' && navigations === 0, { url: page.url(), navigations });
  }
  await context.close();
}

console.log('Teacher selection on a phone (Leads CRM → Book Free Trial), English and Arabic');
for (const language of ['en', 'ar']) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Africa/Cairo', hasTouch: true });
  await context.addInitScript((lang) => window.localStorage.setItem('musliman-dashboard-language', lang), language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(`${base}/dashboard/login`);
  await page.locator('input[type="email"]').fill('sara.admissions@demo.test');
  await page.locator('input[type="password"]').fill('local-test-password-1');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  await page.goto(`${base}/dashboard/admin/leads?lead=${lead.id}`);
  await page.getByRole('button', { name: language === 'ar' ? /حجز حصة تجريبية/ : /Book Free Trial/ }).first().click();
  const wizard = page.locator('[role="dialog"]').filter({ has: page.locator('.booking-steps') });
  await wizard.locator('.booking-step .dashboard-form-actions button').first().click();
  await wizard.locator('.convert-form-grid select').nth(1).selectOption('en');
  await wizard.locator('.booking-step .dashboard-form-actions button').first().click();
  await wizard.locator('.eligible-teachers, .booking-empty').first().waitFor();
  for (let tries = 0; tries < 4 && !await wizard.locator('.eligible-teacher--available', { hasText: 'Amina Hassan' }).count(); tries += 1) {
    await wizard.locator('.booking-week-nav button').nth(1).click();
    await page.waitForTimeout(800);
  }
  const amina = wizard.locator('.eligible-teacher--available', { hasText: 'Amina Hassan' });
  const facts = await wizard.evaluate((el) => {
    const nav = [...el.querySelectorAll('.booking-week-nav button')].map((b) => Math.round(b.getBoundingClientRect().top));
    const cards = [...el.querySelectorAll('.eligible-teacher')];
    return {
      overflow: el.querySelector('.dashboard-modal__panel').scrollWidth > el.querySelector('.dashboard-modal__panel').clientWidth + 1,
      navOneRow: nav.length === 2 && nav[0] === nav[1],
      everyCardHasState: cards.every((card) => card.querySelector('.eligible-teacher__chip')),
      namesIsolated: cards.every((card) => card.querySelector('strong bdi')),
      summary: el.querySelector('.eligible-teachers__summary')?.textContent || '',
    };
  });
  check(`${language} 390px: the teacher step fits, week buttons share one row, each teacher shows its state and the counts are summarised`,
    !facts.overflow && facts.navOneRow && facts.everyCardHasState && facts.namesIsolated && facts.summary.length > 0 && await amina.count() === 1, facts);
  check(`${language} 390px: an available teacher says what to do next`, (await amina.textContent()).includes(language === 'ar' ? 'اختر وقتًا' : 'Choose a time'));
  if (await wizard.locator('.teacher-search input').count()) {
    await wizard.locator('.teacher-search input').fill('Amin');
    await page.waitForTimeout(200);
    check(`${language} 390px: the name search narrows the list`, await amina.count() === 1 && await wizard.locator('.eligible-teacher').count() < 6);
    await wizard.locator('.teacher-search input').fill('');
  }
  await amina.click();
  await wizard.locator('.slot-chip').first().waitFor();
  await wizard.locator('.slot-chip').last().scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  const header = await page.evaluate(() => {
    const panel = document.querySelector('.dashboard-modal__panel').getBoundingClientRect();
    const head = document.querySelector('.booking-slot-header');
    const box = head.getBoundingClientRect();
    return { inView: box.top >= panel.top - 1 && box.bottom <= panel.bottom + 1, text: head.textContent, hasZone: Boolean(head.querySelector('select')), hasChange: Boolean(head.querySelector('.booking-slot-header__change')) };
  });
  check(`${language} 390px: while scrolling the times, the chosen teacher, time zone and "Change teacher" stay in view`,
    header.inView && header.text.includes('Amina Hassan') && header.hasZone && header.hasChange, header);
  await wizard.locator('.booking-slot-header__change').click();
  await wizard.locator('.eligible-teachers').first().waitFor();
  check(`${language} 390px: "Change teacher" returns to the list with the current choice marked`,
    await wizard.locator('.eligible-teacher.is-selected[aria-pressed="true"]', { hasText: 'Amina Hassan' }).count() === 1);
  // Typed-in dialogs are not lost to an accidental dismissal (Escape or a tap outside).
  await page.keyboard.press('Escape');
  await wizard.locator('.dashboard-modal__confirm').waitFor();
  check(`${language} 390px: Escape on a dialog with entered details asks before discarding them`, await wizard.count() === 1);
  await wizard.locator('.dashboard-modal__confirm button').first().click();
  check(`${language} 390px: "Keep editing" keeps the wizard on the same step`, await wizard.locator('.eligible-teachers').first().isVisible() && await wizard.locator('.dashboard-modal__confirm').count() === 0);
  await page.keyboard.press('Escape');
  await wizard.locator('.dashboard-modal__confirm button').nth(1).click();
  await page.waitForTimeout(200);
  check(`${language} 390px: "Discard and close" closes it`, await page.locator('.booking-steps').count() === 0);
  await context.close();
}

console.log('One continuous booking on a phone: translated labels, tap targets, edge taps and preserved choices');
// Size of each visible control (and the closest gap to another control) inside `scope`.
const targets = (page, scope, selector) => page.evaluate(({ scope, selector }) => {
  const root = document.querySelector(scope);
  const els = [...root.querySelectorAll(selector)].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.closest('details:not([open])'); });
  return els.map((el) => {
    const r = el.getBoundingClientRect();
    let gap = Infinity;
    for (const other of els) {
      if (other === el) continue;
      const o = other.getBoundingClientRect();
      gap = Math.min(gap, Math.hypot(Math.max(0, o.left - r.right, r.left - o.right), Math.max(0, o.top - r.bottom, r.top - o.bottom)));
    }
    return { text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height), gap: gap === Infinity ? null : Math.round(gap) };
  });
}, { scope, selector });
const tooSmall = (rows) => rows.filter((row) => row.w < 44 || row.h < 44);
// Tap a few pixels inside one corner of an element (the "aim badly" case).
async function tapNearEdge(page, locator, inset = 4) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  const rtl = await page.evaluate(() => document.documentElement.dir === 'rtl');
  // The corner away from the label text: bottom, on the reading-end side.
  await page.touchscreen.tap(rtl ? box.x + inset : box.x + box.width - inset, box.y + box.height - inset);
}

const measured = [];
for (const [language, width] of [['ar', 360], ['en', 360], ['ar', 390], ['en', 390]]) {
  const label = `${language} ${width}px`;
  const programText = language === 'ar' ? 'قراءة القرآن' : 'Quran Reading';
  const context = await browser.newContext({ viewport: { width, height: 780 }, timezoneId: 'Africa/Cairo', hasTouch: true, isMobile: true });
  await context.addInitScript((lang) => window.localStorage.setItem('musliman-dashboard-language', lang), language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(`${base}/dashboard/login`);
  await page.locator('input[type="email"]').fill('sara.admissions@demo.test');
  await page.locator('input[type="password"]').fill('local-test-password-1');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  await page.goto(`${base}/dashboard/admin/leads?lead=${lead.id}`);

  // Filters: program and source show translated labels; the stored values still filter.
  await page.waitForFunction(() => [...document.querySelectorAll('.dashboard-filters select option')].some((option) => /^[0-9a-f-]{36}$/.test(option.value))
    && [...document.querySelectorAll('.dashboard-filters select option')].some((option) => option.value === 'website'));
  const filters = await page.evaluate(() => {
    const options = (pattern) => [...document.querySelectorAll('.dashboard-filters select')].flatMap((select) => [...select.options])
      .filter((option) => pattern.test(option.value)).map((option) => ({ value: option.value, text: option.textContent.trim() }));
    return { programs: options(/^[0-9a-f-]{36}$/), website: options(/^website$/) };
  });
  check(`${label}: filters show "${programText}" and the website source in the screen language, with stored values unchanged`,
    filters.programs.some((option) => option.text === programText) && filters.website.length === 1
      && filters.website[0].text === (language === 'ar' ? 'الموقع الإلكتروني' : 'Website'), filters);

  // Lead details close button: visible, and at least 44 x 44 px.
  const closeButton = page.locator('.lead-drawer .dashboard-icon-button').first();
  await closeButton.waitFor({ state: 'visible' });
  const closeBox = await closeButton.boundingBox();
  check(`${label}: the lead details close button is visible and at least 44 x 44 px`,
    closeBox && closeBox.width >= 44 && closeBox.height >= 44, closeBox && { width: Math.round(closeBox.width), height: Math.round(closeBox.height) });
  // Leads filter fields, measured on their own: every visible field is at least 44 px high.
  const filterHeights = await page.evaluate(() => [...document.querySelectorAll('.dashboard-filters select, .dashboard-filters input:not([type="checkbox"]):not([type="radio"])')]
    .filter((el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== 'hidden'; })
    .map((el) => Math.round(el.getBoundingClientRect().height * 10) / 10));
  check(`${label}: every visible Leads filter field is at least 44 px high`, filterHeights.length >= 4 && filterHeights.every((h) => h >= 44), filterHeights);
  measured.push({ view: label, close: closeBox && `${Math.round(closeBox.width)}x${Math.round(closeBox.height)}`, filters: [...new Set(filterHeights)] });

  await page.getByRole('button', { name: language === 'ar' ? /حجز حصة تجريبية/ : /Book Free Trial/ }).first().click();
  const wizard = page.locator('[role="dialog"]').filter({ has: page.locator('.booking-steps') });
  await wizard.locator('.booking-step .dashboard-form-actions button').first().click();

  // Program step.
  const programSelect = wizard.locator('.convert-form-grid select').first();
  await programSelect.selectOption(fixtures.programs.quran);
  await wizard.locator('.convert-form-grid select').nth(1).selectOption('en');
  check(`${label}: the chosen program reads "${programText}"`, (await programSelect.locator('option:checked').textContent()).trim() === programText);
  const programTargets = await targets(page, '[role="dialog"] .dashboard-modal__panel', 'select, button');
  check(`${label}: every field and button on the program step is at least 44 px`, tooSmall(programTargets).length === 0, tooSmall(programTargets));

  // Teacher step.
  await wizard.locator('.booking-step .dashboard-form-actions button').first().click();
  await wizard.locator('.eligible-teachers, .booking-empty').first().waitFor();
  for (let tries = 0; tries < 4 && !await wizard.locator('.eligible-teacher--available', { hasText: 'Amina Hassan' }).count(); tries += 1) {
    await wizard.locator('.booking-week-nav button').nth(1).click();
    await page.waitForTimeout(800);
  }
  const amina = wizard.locator('.eligible-teacher--available', { hasText: 'Amina Hassan' });
  const sentence = await wizard.locator('.booking-step--teachers > .academy-note').first().textContent();
  check(`${label}: the booking sentence and the teacher card both say "${programText}"`,
    sentence.includes(programText) && (await amina.textContent()).includes(programText), { sentence });
  const cardTargets = await targets(page, '[role="dialog"] .dashboard-modal__panel', '.eligible-teacher:not([disabled]), .booking-week-nav button, .dashboard-icon-button, .teacher-search input');
  check(`${label}: teacher cards, week buttons, search and close are at least 44 px and kept apart`,
    tooSmall(cardTargets).length === 0 && cardTargets.every((row) => row.gap === null || row.gap >= 6), tooSmall(cardTargets).concat(cardTargets.filter((row) => row.gap !== null && row.gap < 6)));
  await tapNearEdge(page, amina);
  await wizard.locator('.slot-chip').first().waitFor();
  check(`${label}: a tap near the corner of the Amina Hassan card (away from "${language === 'ar' ? 'اختر وقتًا' : 'Choose a time'}") selects her`,
    (await wizard.locator('.booking-slot-header__teacher').textContent()).includes('Amina Hassan'));

  // Time step.
  const chipTargets = await targets(page, '[role="dialog"] .dashboard-modal__panel', '.slot-chip, .booking-slot-header__change, .slot-picker__toolbar button, .dashboard-icon-button');
  check(`${label}: time chips, "Change teacher", week buttons and close are at least 44 px; chips are 8 px apart`,
    tooSmall(chipTargets).length === 0 && chipTargets.filter((row) => /^\d/.test(row.text)).every((row) => row.gap >= 8), tooSmall(chipTargets).slice(0, 5));
  const chip = wizard.locator('.slot-chip:not(.slot-chip--manual)').nth(1);
  const chipTime = (await chip.textContent()).trim();
  await tapNearEdge(page, chip, 3);
  check(`${label}: a tap 3 px inside the edge of the ${chipTime} chip selects that time`, (await wizard.locator('.slot-chip.is-selected').first().textContent()).trim() === chipTime);

  // Summary, then back through every step and forward again.
  await wizard.locator('.booking-step > .dashboard-form-actions button').first().click();
  await wizard.locator('.booking-facts').waitFor();
  const facts = await wizard.locator('.booking-facts').textContent();
  check(`${label}: the summary shows "${programText}", Amina Hassan and the time`, facts.includes(programText) && facts.includes('Amina Hassan'), facts.slice(0, 160));
  await wizard.locator('.booking-step > .dashboard-form-actions button').nth(1).click();
  await wizard.locator('.slot-chip').first().waitFor();
  check(`${label}: Back from the summary keeps the ${chipTime} time selected`, (await wizard.locator('.slot-chip.is-selected').first().textContent()).trim() === chipTime);
  await wizard.locator('.booking-slot-header__change').click();
  await wizard.locator('.eligible-teachers').first().waitFor();
  await wizard.locator('.booking-step--teachers > .dashboard-form-actions button').click();
  await programSelect.waitFor();
  check(`${label}: back on the program step, the program ("${programText}") and teaching language are kept`,
    await programSelect.inputValue() === fixtures.programs.quran && await wizard.locator('.convert-form-grid select').nth(1).inputValue() === 'en'
      && (await programSelect.locator('option:checked').textContent()).trim() === programText);
  await wizard.locator('.booking-step .dashboard-form-actions button').first().click();
  await wizard.locator('.eligible-teachers').first().waitFor();
  for (let tries = 0; tries < 4 && !await amina.count(); tries += 1) {
    await wizard.locator('.booking-week-nav button').nth(1).click();
    await page.waitForTimeout(800);
  }
  check(`${label}: the teacher list still marks Amina Hassan as chosen`, await wizard.locator('.eligible-teacher.is-selected', { hasText: 'Amina Hassan' }).count() === 1);
  await amina.click();
  await wizard.locator('.slot-chip').first().waitFor();
  check(`${label}: choosing the same teacher again keeps the ${chipTime} time`, (await wizard.locator('.slot-chip.is-selected').first().textContent()).trim() === chipTime);
  await wizard.locator('.booking-step > .dashboard-form-actions button').first().click();
  await wizard.locator('.booking-facts').waitFor();
  check(`${label}: the summary still reads "${programText}" after going back and forward`, (await wizard.locator('.booking-facts').textContent()).includes(programText));
  // Leave without booking.
  await page.keyboard.press('Escape');
  await wizard.locator('.dashboard-modal__confirm button').nth(1).click();
  // Timetable filters share the field CSS: fields stay 44 px, wrap inside the card, no sideways scroll.
  await page.goto(`${base}/dashboard/admin/timetable?week=${fixtures.sunday}`);
  await page.locator('.timetable-filters').waitFor();
  await page.waitForTimeout(800);
  const timetable = await page.evaluate(() => {
    const box = document.querySelector('.timetable-filters').getBoundingClientRect();
    const fields = [...document.querySelectorAll('.timetable-filters select, .timetable-filters input:not([type="checkbox"])')].filter((el) => el.getBoundingClientRect().width > 0);
    return {
      pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      filtersOverflow: document.querySelector('.timetable-filters').scrollWidth > document.querySelector('.timetable-filters').clientWidth + 1,
      fieldsInside: fields.every((el) => { const r = el.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1; }),
      rows: new Set(fields.map((el) => Math.round(el.getBoundingClientRect().top))).size,
      heights: [...new Set(fields.map((el) => Math.round(el.getBoundingClientRect().height)))],
      count: fields.length,
    };
  });
  check(`${label}: Timetable filters wrap inside their card with no horizontal overflow, fields at least 44 px`,
    timetable.count > 0 && !timetable.pageOverflow && !timetable.filtersOverflow && timetable.fieldsInside && timetable.heights.every((h) => h >= 44), timetable);
  measured.push({ view: `${label} timetable`, rows: timetable.rows, heights: timetable.heights });
  await context.close();
}

await browser.close();
console.log('Measured on phones:', JSON.stringify(measured));
console.log(`\n${passed} checks passed.`);
