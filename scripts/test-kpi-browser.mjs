/* global console, process, document, window, setTimeout */
// Browser test of the Phase 1C KPI surfaces against the LOCAL stack and dev server:
// cards show the same numbers as dashboard_kpis(), loading / error / retry states work
// when requests are slow or fail, the Internal/Test classification needs a reason and
// confirmation and is audited, Reports default to the Cairo month and change period,
// money stays per currency, and estimated teacher cost / net revenue are gone.
//
//   LOCAL_SUPABASE_URL=... LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... \
//   DASHBOARD_URL=http://127.0.0.1:5199 node scripts/test-kpi-browser.mjs
import { chromium } from 'playwright-core';
import { localClients, must, seedTimetableFixtures, signIn } from './timetable-local-fixtures.mjs';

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
const admin = await signIn(env, 'ops.admin@demo.test');
const kpis = async (from = null, to = null) => must(admin.rpc('dashboard_kpis', { p_from: from, p_to: to }), 'dashboard_kpis');

// A lead this test classifies and restores.
const leadName = 'KPI Browser Test Lead';
let { data: lead } = await env.service.from('leads').select('id, is_internal').eq('full_name', leadName).maybeSingle();
if (!lead) {
  lead = await must(env.service.from('leads').insert({ full_name: leadName, whatsapp: '+201000000888', country: 'Egypt', source: 'website', form_type: 'free_trial',
    lead_type: 'student', status: 'new' }).select('id, is_internal').single(), 'kpi lead');
}
check('the test lead starts as a regular lead', lead.is_internal === false);

const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function session({ language = 'en', setup } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Africa/Cairo' });
  await context.addInitScript((lang) => window.localStorage.setItem('musliman-dashboard-language', lang), language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  if (setup) await setup(page);
  await page.goto(`${base}/dashboard/login`);
  await page.locator('input[type="email"]').fill('ops.admin@demo.test');
  await page.locator('input[type="password"]').fill('local-test-password-1');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  return { context, page };
}

const cardValue = (page, id) => page.locator(`[data-kpi="${id}"] strong`).first().innerText();
const waitReady = (page, count) => page.waitForFunction((n) => document.querySelectorAll('[data-kpi][data-state="ready"]').length >= n, count);

// ---------------------------------------------------------------------------
// 1. Dashboard: six cards, same numbers as the RPC, no hardcoded dates
// ---------------------------------------------------------------------------
{
  const { context, page } = await session();
  await page.goto(`${base}/dashboard/admin`);
  await waitReady(page, 6);
  const ids = await page.locator('[data-kpi]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-kpi')));
  check('Dashboard shows the six approved cards in order', JSON.stringify(ids) === JSON.stringify(['A2', 'A5', 'O1', 'O2', 'O3', 'F2']), ids);
  const data = await kpis();
  for (const [id, value] of [['A2', data.admissions.A2_awaiting_first_contact], ['A5', data.admissions.A5_trials_next_7_days],
    ['O1', data.operations.O1_sessions_today], ['O2', data.operations.O2_sessions_without_outcome], ['O3', data.operations.O3_reports_overdue]]) {
    check(`Dashboard ${id} matches dashboard_kpis (${value})`, (await cardValue(page, id)).replace(/[^\d]/g, '') === String(value));
  }
  const text = await page.locator('.dashboard-page').innerText();
  check('the hardcoded "Upcoming Focus" dates and health counters are gone', !/Upcoming Focus|Operational Health|Jul\s*29/.test(text));
  await context.close();
}

// ---------------------------------------------------------------------------
// 2. Failed and slow KPI requests: error with retry, loading skeleton, never "0"
// ---------------------------------------------------------------------------
{
  let fail = true;
  const { context, page } = await session({
    setup: (p) => p.route('**/rest/v1/rpc/dashboard_kpis*', (route) => (fail ? route.abort('failed') : route.continue())),
  });
  await page.goto(`${base}/dashboard/admin`);
  await page.waitForSelector('[data-kpi="A2"][data-state="error"]');
  check('a failed KPI request shows an error state on the card', (await page.locator('[data-kpi="A2"]').innerText()).includes("Couldn't load"));
  check('a failed KPI request never shows a misleading zero', (await cardValue(page, 'A2')) === '—');
  fail = false;
  await page.locator('[data-kpi="A2"] .dashboard-stat__retry').click();
  await page.waitForSelector('[data-kpi="A2"][data-state="ready"]');
  check('Retry recovers the cards', true);
  await context.close();

  const slow = await session({
    setup: (p) => p.route('**/rest/v1/rpc/dashboard_kpis*', async (route) => { await new Promise((resolve) => setTimeout(resolve, 2500)); await route.continue(); }),
  });
  await slow.page.goto(`${base}/dashboard/admin`);
  await slow.page.waitForSelector('[data-kpi="A2"][data-state="loading"] .dashboard-stat__skeleton');
  check('a slow KPI request shows a loading skeleton', true);
  await slow.page.waitForSelector('[data-kpi="A2"][data-state="ready"]');
  await slow.context.close();
}

// ---------------------------------------------------------------------------
// 3. Operations: exact counts from the RPC
// ---------------------------------------------------------------------------
{
  const { context, page } = await session();
  await page.goto(`${base}/dashboard/admin/operations`);
  await waitReady(page, 4);
  const data = await kpis();
  check('Operations A3 (unassigned) matches dashboard_kpis', (await cardValue(page, 'A3')).replace(/[^\d]/g, '') === String(data.admissions.A3_unassigned));
  check('Operations O1 matches dashboard_kpis', (await cardValue(page, 'O1')).replace(/[^\d]/g, '') === String(data.operations.O1_sessions_today));
  await context.close();
}

// ---------------------------------------------------------------------------
// 4. Admissions: KPI cards, failed lead load, Internal/Test classification
// ---------------------------------------------------------------------------
{
  const failing = await session({ setup: (p) => p.route('**/rest/v1/leads?*', (route) => route.abort('failed')) });
  await failing.page.goto(`${base}/dashboard/admin/leads`);
  await failing.page.waitForSelector('.dashboard-card--lead-workspace .dashboard-inline-error');
  const failingText = await failing.page.locator('.dashboard-card--lead-workspace').innerText();
  check('a failed lead load shows an error, not "No leads found"', failingText.includes('could not be loaded') && !failingText.includes('No leads found'));
  await failing.context.close();

  const { context, page } = await session();
  await page.goto(`${base}/dashboard/admin/leads`);
  await waitReady(page, 8);
  const ids = await page.locator('[data-kpi]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-kpi')));
  check('Admissions shows six student and two training KPIs', JSON.stringify(ids) === JSON.stringify(['A1', 'A2', 'A3', 'A4', 'A5', 'A8', 'T1', 'T2']), ids);
  const before = await kpis();
  check('Admissions A2 matches dashboard_kpis', (await cardValue(page, 'A2')).replace(/[^\d]/g, '') === String(before.admissions.A2_awaiting_first_contact));

  const { count: totalLeads } = await env.service.from('leads').select('id', { count: 'exact', head: true });
  await page.waitForSelector('.lead-table-operations strong');
  const listed = (await page.locator('.lead-table-operations strong').first().innerText()).replace(/[^\d]/g, '');
  check(`the lead list shows every lead (${totalLeads}), past the 1000-row response cap`, listed === String(totalLeads), [listed, totalLeads]);

  await page.locator('.lead-toolbar input[type="search"], .lead-toolbar input').first().fill(leadName);
  await page.getByRole('button', { name: `Actions for ${leadName}` }).click();
  await page.getByRole('menuitem', { name: 'Mark as Internal/Test' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark as Internal/Test' });
  const confirm = dialog.getByRole('button', { name: 'Confirm' });
  check('Confirm is disabled until a reason and the confirmation are given', await confirm.isDisabled());
  await dialog.locator('textarea').fill('Staff booking used to test the website form');
  check('a reason alone is not enough', await confirm.isDisabled());
  await dialog.locator('input[type="checkbox"]').check();
  await confirm.click();
  await page.waitForSelector('text=Lead marked as Internal/Test.');
  const { data: classified } = await env.service.from('leads').select('is_internal, internal_reason').eq('id', lead.id).single();
  check('the lead is classified with the reason', classified.is_internal === true && classified.internal_reason === 'Staff booking used to test the website form');
  const { count: events } = await env.service.from('lead_classification_events').select('id', { count: 'exact', head: true }).eq('lead_id', lead.id);
  check('the classification is audited', events >= 1);
  await page.waitForSelector(`text=Internal/Test`);
  const after = await kpis();
  check('the internal lead leaves A2 (awaiting first contact)', after.admissions.A2_awaiting_first_contact === before.admissions.A2_awaiting_first_contact - 1, [before.admissions.A2_awaiting_first_contact, after.admissions.A2_awaiting_first_contact]);

  await page.getByRole('button', { name: `Actions for ${leadName}` }).click();
  await page.getByRole('menuitem', { name: 'Mark as regular lead' }).click();
  const back = page.getByRole('dialog', { name: 'Mark as regular lead' });
  await back.locator('textarea').fill('Restoring after the browser test');
  await back.locator('input[type="checkbox"]').check();
  await back.getByRole('button', { name: 'Confirm' }).click();
  await page.waitForSelector('text=Lead marked as a regular lead.');
  const restored = await kpis();
  check('restoring counts the lead again', restored.admissions.A2_awaiting_first_contact === before.admissions.A2_awaiting_first_contact);
  await context.close();
}

// ---------------------------------------------------------------------------
// 5. Reports: Cairo month default, period change, per-currency money, no costs
// ---------------------------------------------------------------------------
{
  const requests = [];
  const { context, page } = await session({
    setup: (p) => p.on('request', (request) => { if (request.url().includes('/rpc/dashboard_kpis')) requests.push(request.postData() || ''); }),
  });
  await page.goto(`${base}/dashboard/admin/reports`);
  await page.waitForSelector('[data-kpi-value]');
  const cairoToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
  const monthStart = `${cairoToday.slice(0, 8)}01`;
  const fromValue = await page.locator('.kpi-report-period input[type="date"]').first().inputValue();
  check('Reports default to the current Cairo month', fromValue === monthStart, [fromValue, monthStart]);
  const data = await kpis(monthStart, await page.locator('.kpi-report-period input[type="date"]').nth(1).inputValue());
  const a1 = await page.locator('[data-kpi-value="A1"]').first().innerText();
  check('Reports A1 matches dashboard_kpis for the month', a1.replace(/[^\d]/g, '') === String(data.admissions.A1_new_student_leads));

  await page.getByRole('button', { name: 'Last month' }).click();
  await page.waitForFunction(() => document.querySelector('.dashboard-list-note')?.textContent?.includes('to'));
  await page.waitForTimeout(500);
  const last = JSON.parse(requests.at(-1) || '{}');
  check('changing the period asks the database for that period', last.p_from && last.p_from < monthStart, last);

  await page.getByRole('tab', { name: 'Finance' }).click();
  const financeText = await page.locator('.dashboard-page').innerText();
  check('Finance explains per-currency totals and the removed estimates', financeText.includes('never added together'));
  check('no estimated teacher cost or net revenue figures', !/Teacher cost|Net revenue|Gross revenue/i.test(financeText.replace('Estimated teacher cost and net revenue are not shown', '')));
  await context.close();
}

// ---------------------------------------------------------------------------
// 6. Payments form and Arabic labels
// ---------------------------------------------------------------------------
{
  const { context, page } = await session();
  await page.goto(`${base}/dashboard/admin/payments`);
  await waitReady(page, 3);
  await page.getByRole('button', { name: 'Record Payment' }).click();
  check('the payment form no longer asks for teacher cost or net revenue',
    (await page.locator('input[name="teacherCost"], input[name="netRevenue"]').count()) === 0);
  await context.close();

  const arabic = await session({ language: 'ar' });
  await arabic.page.goto(`${base}/dashboard/admin`);
  await waitReady(arabic.page, 6);
  check('KPI labels are translated in Arabic', (await arabic.page.locator('[data-kpi="A2"] span').first().innerText()).includes('بانتظار التواصل الأول'));
  await arabic.context.close();
}

await browser.close();
console.log(`KPI browser checks passed: ${passed}.`);
