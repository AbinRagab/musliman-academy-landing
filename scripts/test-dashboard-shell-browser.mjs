/* global console, process, document, window, getComputedStyle, innerWidth */
// Browser regression test of the dashboard shell: the docked sidebar never
// overlaps the content, the navigation drawer opens from the reading-start edge
// and leaves nothing behind when closed, and switching language on the same
// screen needs no reload. LOCAL Supabase stack + local dev server, synthetic
// people only, installed Chrome through playwright-core.
//
//   LOCAL_SUPABASE_URL=... LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... \
//   DASHBOARD_URL=http://127.0.0.1:5199 node scripts/test-dashboard-shell-browser.mjs
import { chromium } from 'playwright-core';
import { localClients, seedTimetableFixtures } from './timetable-local-fixtures.mjs';

const base = process.env.DASHBOARD_URL || 'http://127.0.0.1:5199';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('DASHBOARD_URL must be a local dev server.');

let passed = 0;
function check(label, condition, details = '') {
  if (!condition) throw new Error(`FAIL: ${label}${details ? ` (${typeof details === 'string' ? details : JSON.stringify(details)})` : ''}`);
  passed += 1;
  console.log(`  PASS: ${label}`);
}

await seedTimetableFixtures(localClients());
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

await browser.close();
console.log(`\n${passed} checks passed.`);
