/* global console, process, document, window, localStorage */
// Phase 3 acceptance test: the Today workspace (Overview & Operations) against the LOCAL stack and dev server.
//
//  A. Real local data, every staff role: both URLs, route guards unchanged, figures and sections per role,
//     links only to pages the role may open, one task per record, urgent/overdue first, group order.
//  B. A fixed task list served to the page (network interception, nothing written to the database):
//     de-duplication, grouped issues with every action (Retry), priority order, collapsed groups,
//     list-limit notes, "Show all", English and Arabic.
//  C. Section error state with Retry.   D. Not-found page heading.   E. Phone width.
//  F. Phase 3B: exact enrollment total and "Load more" (needs migration 20261223100000 on the local DB).
//
// Usage: DASHBOARD_URL=http://127.0.0.1:<port> node scripts/test-today-browser.mjs
import { chromium } from 'playwright-core';
import { password } from './timetable-local-fixtures.mjs';

const base = process.env.DASHBOARD_URL || 'http://127.0.0.1:5199';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('DASHBOARD_URL must be a local dev server.');
const A = '/dashboard/admin';

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS: ${label}`); return; }
  failed += 1;
  console.log(`  FAIL: ${label}`);
  if (detail !== undefined) console.log(`        ${JSON.stringify(detail).slice(0, 800)}`);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const states = new Map();
async function open(user, path, { language = 'en', width = 1440, setup } = {}) {
  const key = `${user}|${language}`;
  if (!states.has(key)) {
    const ctx = await browser.newContext();
    await ctx.addInitScript((l) => localStorage.setItem('musliman-dashboard-language', l), language);
    const p = await ctx.newPage();
    await p.goto(`${base}/dashboard/login`);
    await p.locator('input[type="email"]').fill(user);
    await p.locator('input[type="password"]').fill(password);
    await p.locator('button[type="submit"]').click();
    await p.waitForURL((url) => !url.pathname.endsWith('/login'));
    states.set(key, await ctx.storageState());
    await ctx.close();
  }
  const context = await browser.newContext({ viewport: { width, height: 900 }, storageState: states.get(key), timezoneId: 'Africa/Cairo', hasTouch: width < 1024 });
  await context.addInitScript((l) => localStorage.setItem('musliman-dashboard-language', l), language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  if (setup) await setup(page);
  await page.goto(`${base}${path}`);
  await page.locator('.dashboard-main').waitFor();
  await page.waitForFunction(() => !document.querySelector('.dashboard-loading, .dashboard-stat__skeleton'), null, { timeout: 20000 }).catch(() => {});
  await page.waitForLoadState('networkidle').catch(() => {});
  return { context, page };
}

// Phase 4: the follow-ups-due list comes from the leads table; fixed-list sections serve it empty.
const noFollowUps = (p) => p.route('**/rest/v1/leads?*next_follow_up_at*', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '*/0' }, body: '[]' }));

// Reads the rendered workspace: sections in order, tasks with their urgency and title link.
const snapshot = (page) => page.evaluate(() => {
  const cards = [...document.querySelectorAll('.today-group')].map((card) => ({
    title: card.querySelector('h2')?.textContent?.trim(),
    priority: card.classList.contains('today-group--priority'),
    tasks: [...card.querySelectorAll('[data-task]')].map((task) => ({
      id: task.getAttribute('data-task'),
      urgency: task.getAttribute('data-urgency'),
      href: task.querySelector('.today-task__title')?.getAttribute('href') ?? null,
      issues: [...task.querySelectorAll('.today-issue__label')].map((el) => el.textContent.trim()),
      buttons: [...task.querySelectorAll('button')].map((el) => el.textContent.trim()),
    })),
  }));
  return {
    h1: [...document.querySelectorAll('h1')].map((h) => h.textContent.trim()),
    kpis: [...document.querySelectorAll('[data-kpi]')].map((k) => k.getAttribute('data-kpi')),
    cards,
    headings: [...document.querySelectorAll('.dashboard-card h2')].map((h) => h.textContent.trim()),
    clear: document.querySelector('.today-clear-groups')?.textContent?.trim() ?? null,
    notes: [...document.querySelectorAll('.today-notes li')].map((li) => li.textContent.trim()),
    tabs: [...document.querySelectorAll('.dashboard-area-tabs a')].map((a) => a.textContent.trim()),
    sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
});

const GROUPS = ['Admissions', 'Sessions', 'Students', 'Finance', 'Communications'];
// Pages each role may open (mirrors accessControl.ts; used to check every link on the page).
const may = {
  admin: () => true,
  academic_manager: (href) => !/\/leads|\/payroll|\/payments|\/students\/[^/]+\/payments/.test(href),
  admissions: (href) => /\/leads|\/sessions\/|\/free-trials/.test(href),
  finance: (href) => /\/students\/[^/]+\/payments|\/payroll|\/payments|\/sessions\//.test(href),
};

// ---------------------------------------------------------------------------
console.log('A. Real local data, per role');
const roles = [
  { user: 'ops.admin@demo.test', role: 'admin', paths: [A, `${A}/operations`], schedule: true, kpis: ['O1', 'A5', 'F2'] },
  { user: 'omar.manager@demo.test', role: 'academic_manager', paths: [A, `${A}/operations`], schedule: true, groups: ['Sessions', 'Students'] },
  { user: 'sara.admissions@demo.test', role: 'admissions', paths: [`${A}/operations`], denied: [A], schedule: false, kpis: ['A5'], groups: ['Admissions', 'Sessions', 'Communications'] },
  { user: 'fatima.finance@demo.test', role: 'finance', paths: [`${A}/operations`], denied: [A], schedule: false, kpis: ['F2'], groups: ['Finance'] },
];
for (const spec of roles) {
  for (const path of spec.paths) {
    const { context, page } = await open(spec.user, path);
    const view = await snapshot(page);
    const who = `${spec.role} ${path}`;
    check(`${who}: opens the Today workspace with one h1`, view.h1.length === 1 && view.h1[0] === 'Today', view.h1);
    check(`${who}: Overview shows no separate Dashboard/Operations tabs`, !view.tabs.includes('Dashboard') && !view.tabs.includes('Operations'), view.tabs);
    if (spec.kpis) check(`${who}: figures ${spec.kpis.join(', ')}`, JSON.stringify(view.kpis) === JSON.stringify(spec.kpis), view.kpis);
    check(`${who}: no redundant cards (A2, A3, O2, O3, F4, F5)`, !view.kpis.some((id) => ['A2', 'A3', 'O2', 'O3', 'F4', 'F5'].includes(id)), view.kpis);
    check(`${who}: Today's sessions and Recent Activity ${spec.schedule ? 'shown' : 'not shown'} (as before)`,
      view.headings.includes("Today's sessions") === spec.schedule && view.headings.includes('Recent Activity') === spec.schedule, view.headings);
    const groupTitles = view.cards.filter((c) => !c.priority).map((c) => c.title);
    check(`${who}: groups follow the default order`, JSON.stringify(groupTitles) === JSON.stringify(GROUPS.filter((g) => groupTitles.includes(g))), groupTitles);
    if (spec.groups) check(`${who}: only the groups this role receives`, groupTitles.every((g) => spec.groups.includes(g)), groupTitles);
    if (view.cards[0]?.priority === false) check(`${who}: no urgent or overdue task waits in a group`, view.cards.every((c) => c.tasks.every((t) => t.urgency !== 'overdue' && t.urgency !== 'urgent')));
    else check(`${who}: urgent and overdue come first`, view.cards[0].tasks.every((t) => t.urgency === 'overdue' || t.urgency === 'urgent') && view.cards.slice(1).every((c) => c.tasks.every((t) => t.urgency === 'due' || t.urgency === 'open')));
    const tasks = view.cards.flatMap((c) => c.tasks);
    const ids = tasks.map((t) => t.id);
    check(`${who}: each record appears once (${ids.length} tasks)`, new Set(ids).size === ids.length);
    const linked = tasks.map((t) => t.href).filter(Boolean);
    check(`${who}: titles link only to pages the role may open`, linked.every((href) => may[spec.role](href)), linked.filter((href) => !may[spec.role](href)).slice(0, 3));
    const allLinks = await page.locator('main a[href^="/dashboard/admin"]').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    check(`${who}: every link on the page is one the role may open`, allLinks.every((href) => may[spec.role](href) || /\/dashboard\/admin\/(attendance|classes|students|teachers\/new|free-trials)$/.test(href)), allLinks.filter((href) => !may[spec.role](href)).slice(0, 3));
    check(`${who}: no sideways scrolling`, !view.sideways);
    await context.close();
  }
  for (const path of spec.denied ?? []) {
    const { context, page } = await open(spec.user, path);
    const h1 = await page.locator('h1').allInnerTexts();
    check(`${spec.role} ${path}: still not allowed (route guard unchanged)`, !h1.includes('Today'), h1);
    await context.close();
  }
}
{
  const { context, page } = await open('victor.viewer@demo.test', `${A}/operations`);
  check('viewer: the Operations URL stays closed', !(await page.locator('h1').allInnerTexts()).includes('Today'));
  await context.close();
}

// ---------------------------------------------------------------------------
console.log('B. Fixed task list (served to the page; nothing written)');
const iso = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
const fixed = {
  new_leads: Array.from({ length: 25 }, (_, i) => ({ lead_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, full_name: `Fixed Lead ${i + 1}`, program: 'Quran Memorization', country: 'Egypt', owner: null, created_at: iso(-i - 1) })),
  unassigned_leads: 25,
  upcoming_trials: [
    { class_id: 'c0000000-0000-4000-8000-000000000001', lead_id: 'l0000000-0000-4000-8000-000000000001', learner: 'Fixed Trial Soon', starts_at: iso(2), timezone: 'Africa/Cairo', teacher: 'Teacher F', link_status: 'missing', invitation_status: 'failed', manual_status: 'not_shared' },
    { class_id: 'c0000000-0000-4000-8000-000000000002', lead_id: 'l0000000-0000-4000-8000-000000000002', learner: 'Fixed Trial Ready', starts_at: iso(30), timezone: 'Africa/Cairo', teacher: 'Teacher F', link_status: 'ready', invitation_status: 'sent', manual_status: 'not_shared' },
  ],
  failed_invitations: [{ event_id: 'e0000000-0000-4000-8000-000000000001', class_id: 'c0000000-0000-4000-8000-000000000001', learner: 'Fixed Trial Soon', last_error: 'mailbox unavailable', failed_at: iso(-1) }],
  trials_missing_email: [], whatsapp_updates_needed: [], awaiting_feedback: [], awaiting_decision: [], no_shows_to_rebook: [],
  enrollment_incomplete: [],
  sessions_today: 0,
  outcomes_missing: [{ class_id: 'c0000000-0000-4000-8000-000000000003', starts_at: iso(-30), timezone: 'Africa/Cairo', teacher: 'Teacher F', learner: 'Fixed Past Session' }],
  reports_overdue: [],
  links_missing: [{ class_id: 'c0000000-0000-4000-8000-000000000001', starts_at: iso(2), timezone: 'Africa/Cairo', learner: 'Fixed Trial Soon', link_status: 'missing' }],
  payments_due: [], low_balances: [], sessions_without_package: [], missing_rates: [], hours_awaiting_review: [], statements_awaiting: [], policy_required_rows: 0,
};
let retried = null;
const serveFixed = async (page) => {
  await noFollowUps(page);
  await page.route('**/rest/v1/rpc/academy_ops_overview*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixed) }));
  // Totals that match the fixed lists, except new leads: 40 exist, 25 are listed.
  await page.route('**/rest/v1/rpc/dashboard_kpis*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const data = Array.isArray(body) ? body[0] : body;
    if (data?.admissions) data.admissions.list_totals = { new_leads: 40, upcoming_trials: 2 };
    if (data?.operations) data.operations.list_totals = { outcomes_missing: 1, reports_overdue: 0, links_missing: 1 };
    if (data?.finance) data.finance.list_totals = { payments_due: 0, statements_awaiting: 0 };
    await route.fulfill({ response, json: body });
  });
  await page.route('**/rest/v1/rpc/retry_academy_notification*', (route) => { retried = JSON.parse(route.request().postData() || '{}'); return route.fulfill({ status: 200, contentType: 'application/json', body: '"queued"' }); });
};
for (const language of ['en', 'ar']) {
  const { context, page } = await open('ops.admin@demo.test', A, { language, setup: serveFixed });
  const view = await snapshot(page);
  const tasks = view.cards.flatMap((c) => c.tasks);
  const soon = tasks.filter((t) => t.id === 'class:c0000000-0000-4000-8000-000000000001');
  check(`${language}: the trial reported by three lists is one task`, soon.length === 1, tasks.map((t) => t.id));
  check(`${language}: its issues are grouped (no link + failed email), each once`, soon[0]?.issues.length === 2, soon[0]?.issues);
  check(`${language}: the Retry action is kept on the grouped task`, soon[0]?.buttons.length === 1, soon[0]?.buttons);
  check(`${language}: overdue first, then urgent`, JSON.stringify(view.cards[0].tasks.map((t) => t.urgency)) === JSON.stringify(['overdue', 'urgent']), view.cards[0].tasks);
  check(`${language}: a healthy trial is in the schedule, not a task`, !tasks.some((t) => t.id.endsWith('000000000002')) && (await page.locator('.today-schedule li').count()) === 1);
  check(`${language}: groups with nothing waiting collapse to one line`, Boolean(view.clear), view.clear);
  check(`${language}: a list cut at its row limit gives the exact total`, view.notes.length === 1 && /25/.test(view.notes[0]) && /40/.test(view.notes[0]), view.notes);
  const admissions = page.locator('.today-group').filter({ has: page.locator('[data-task^="lead:"]') });
  check(`${language}: long groups show 6 tasks, then "Show all"`, (await admissions.locator('[data-task]').count()) === 6);
  await admissions.locator('.today-more').click();
  check(`${language}: "Show all" lists all 25`, (await admissions.locator('[data-task]').count()) === 25);
  if (language === 'en') {
    check('en: issue labels in English', soon[0]?.issues.includes('No working meeting link') && soon[0]?.issues.includes('Invitation email failed'), soon[0]?.issues);
    await page.locator('[data-task="class:c0000000-0000-4000-8000-000000000001"] button').click();
    await page.getByText('Email queued again.').waitFor();
    check('en: Retry calls the existing retry function for that email', retried?.p_event_id === 'e0000000-0000-4000-8000-000000000001', retried);
  } else {
    check('ar: page is right-to-left with Arabic headings', (await page.evaluate(() => document.documentElement.dir)) === 'rtl' && view.h1[0] === 'اليوم', view.h1);
    check('ar: issue labels translated', soon[0]?.issues.includes('لا يوجد رابط اجتماع صالح') && soon[0]?.issues.includes('فشل إرسال بريد الدعوة'), soon[0]?.issues);
    const latin = tasks.flatMap((t) => t.issues).filter((label) => /[A-Za-z]{3,}/.test(label));
    check('ar: no English issue labels', latin.length === 0, latin);
    check('ar: digits are 0-9', !/[\u0660-\u0669]/.test(await page.locator('main').innerText()));
  }
  await context.close();
}

// ---------------------------------------------------------------------------
console.log('C. Section error state');
{
  let fail = true;
  const { context, page } = await open('ops.admin@demo.test', A, {
    setup: (p) => p.route('**/rest/v1/rpc/academy_ops_overview*', (route) => (fail ? route.abort('failed') : route.continue())),
  });
  await page.locator('.dashboard-inline-error').first().waitFor();
  const text = await page.locator('main').innerText();
  check('a failed task load shows an error, not "Nothing needs your attention"', text.includes("Couldn't load tasks.") && !text.includes('Nothing needs your attention'));
  check("the other sections still load (Today's sessions)", (await page.locator('.dashboard-card h2').allInnerTexts()).includes("Today's sessions"));
  fail = false;
  await page.locator('.dashboard-inline-error .dashboard-stat__retry').first().click();
  await page.locator('.today-group, .today-all-clear').first().waitFor();
  check('Retry loads the tasks', true);
  await context.close();
}

// ---------------------------------------------------------------------------
console.log('D. Not-found page');
for (const language of ['en', 'ar']) {
  const { context, page } = await open('ops.admin@demo.test', `${A}/not-a-page`, { language });
  const h1 = await page.locator('h1').allInnerTexts();
  check(`${language}: not-found page has exactly one h1`, h1.length === 1 && h1[0] === (language === 'ar' ? 'الصفحة غير موجودة' : 'Page not found'), h1);
  await context.close();
}

// ---------------------------------------------------------------------------
console.log('E. Phone width');
for (const language of ['en', 'ar']) {
  const { context, page } = await open('ops.admin@demo.test', A, { language, width: 390, setup: serveFixed });
  check(`${language} 390: no sideways scrolling`, !(await snapshot(page)).sideways);
  const small = await page.locator('.today-more, .today-issue__action, .today-task__title, main .dashboard-action').evaluateAll((els) => els
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && el.tagName !== 'A' && (r.height < 43.5 || r.width < 43.5); })
    .map((el) => el.textContent.trim().slice(0, 30)));
  check(`${language} 390: buttons are at least 44px`, small.length === 0, small);
  await context.close();
}

// ---------------------------------------------------------------------------
console.log('F. Enrollment list: exact total and Load more');
{
  // Real local data: the overview now returns the exact total next to the first 100 rows.
  let body = null;
  const { context } = await open('ops.admin@demo.test', A, { setup: (p) => p.on('response', async (r) => {
    if (r.url().includes('/rpc/academy_ops_overview') && r.ok()) body = await r.json().catch(() => null);
  }) });
  const rows = body?.enrollment_incomplete;
  check('real overview returns an exact enrollment_incomplete_total with at most 100 rows',
    Array.isArray(rows) && typeof body.enrollment_incomplete_total === 'number' && rows.length <= 100 && body.enrollment_incomplete_total >= rows.length,
    body && { rows: rows?.length, total: body.enrollment_incomplete_total });
  await context.close();
}
for (const language of ['en', 'ar']) {
  const first = Array.from({ length: 100 }, (_, i) => ({ student_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, student_name: `Setup Student ${i}`, missing: ['teacher'] }));
  const rest = Array.from({ length: 57 }, (_, i) => ({ student_id: `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}`, student_name: `Setup Student ${100 + i}`, missing: ['schedule'] }));
  let asked = null;
  let failMore = false;
  const { context, page } = await open('ops.admin@demo.test', A, { language, setup: async (p) => {
    await noFollowUps(p);
    await p.route('**/rest/v1/rpc/academy_ops_overview*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enrollment_incomplete: first, enrollment_incomplete_total: 157 }) }));
    await p.route('**/rest/v1/rpc/academy_enrollment_incomplete*', (route) => {
      asked = JSON.parse(route.request().postData() || '{}');
      if (failMore) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST202', message: 'not found' }) });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ total: 157, limit: 100, offset: 100, rows: rest }) });
    });
  } });
  const ar = language === 'ar';
  const notes = (await snapshot(page)).notes;
  check(`${language}: the note shows the exact total (100 of 157)`, notes.length === 1 && notes[0].includes('100') && notes[0].includes('157'), notes);
  const more = page.locator('.today-notes button.today-more');
  check(`${language}: the note offers Load more`, (await more.innerText()).trim() === (ar ? 'تحميل المزيد' : 'Load more'));

  failMore = true;
  await more.click();
  await page.locator('.today-notes [role="alert"]').waitFor();
  check(`${language}: a failed load says so and keeps the 100 rows`, (await page.locator('.today-notes [role="alert"]').innerText()).trim() === (ar ? 'تعذّر تحميل المزيد.' : "Couldn't load more.")
    && (await snapshot(page)).notes[0].includes('157'));

  failMore = false;
  await more.click();
  await page.locator('.today-notes').waitFor({ state: 'detached' });
  check(`${language}: Load more asks for the next page (offset 100, 100 rows)`, asked && asked.p_offset === 100 && asked.p_limit === 100, asked);
  const toggle = page.locator('.today-group .today-more');
  check(`${language}: all 157 students are listed after loading`, (await toggle.innerText()).includes('157'), await toggle.innerText());
  await toggle.click();
  const ids = await page.locator('[data-task]').evaluateAll((els) => els.map((el) => el.getAttribute('data-task')));
  check(`${language}: each student appears once`, ids.length === 157 && new Set(ids).size === 157, ids.length);
  await context.close();
}

// ---------------------------------------------------------------------------
console.log('G. No task in two sections; every count is labelled');
for (const [user, language] of [['ops.admin@demo.test', 'en'], ['ops.admin@demo.test', 'ar'], ['sara.admissions@demo.test', 'en'], ['fatima.finance@demo.test', 'en'], ['omar.manager@demo.test', 'en']]) {
  const { context, page } = await open(user, `${A}/operations`, { language });
  const cards = await page.locator('.today-group').evaluateAll((els) => els.map((card) => ({
    priority: card.classList.contains('today-group--priority'),
    badge: card.querySelector(':scope > .dashboard-card__header > .dashboard-status')?.textContent.trim(),
    more: card.querySelector('.today-more')?.textContent.trim() ?? null,
    ids: [...card.querySelectorAll('[data-task]')].map((el) => el.getAttribute('data-task')),
    grouped: [...card.querySelectorAll('[data-task]')].every((el) => el.querySelector('.today-task__group')),
    ungrouped: [...card.querySelectorAll('[data-task]')].every((el) => !el.querySelector('.today-task__group')),
  })));
  const label = `${user.split('@')[0]} ${language}`;
  const all = cards.flatMap((card) => card.ids);
  check(`${label}: no task appears in two sections`, all.length === new Set(all).size, all.length);
  const word = language === 'ar' ? /^(مهمة واحدة|مهمتان|\d+ (مهام|مهمة))$/ : /^\d+ tasks?$/;
  const counts = cards.map((card) => {
    const n = card.badge?.match(/\d+/) ? Number(card.badge.match(/\d+/)[0]) : (/واحدة/.test(card.badge) ? 1 : /مهمتان/.test(card.badge) ? 2 : NaN);
    const shown = card.more && /\d/.test(card.more) ? Number(card.more.match(/\d+/)[0]) : card.ids.length;
    return { badge: card.badge, ok: word.test(card.badge || '') && n === shown };
  });
  check(`${label}: each section count says what it counts and matches its tasks`, counts.every((c) => c.ok), counts);
  check(`${label}: urgent tasks name their group; group tasks do not`, cards.every((card) => (card.priority ? card.grouped : card.ungrouped)));
  await context.close();
}

await browser.close();
console.log(`\nToday browser checks: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
