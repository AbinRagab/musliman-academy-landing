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
if (lead.is_internal) {
  // An earlier run stopped after classifying the lead: restore it through the audited function.
  await must(admin.rpc('set_lead_classification', { p_lead_id: lead.id, p_internal: false, p_reason: 'Restoring after an interrupted browser test' }), 'restore lead');
  lead.is_internal = false;
}
check('the test lead starts as a regular lead', lead.is_internal === false);
// A sibling on the same family number: a shared contact, not a possible duplicate.
const siblingName = 'KPI Browser Test Sibling';
// A different learner (age 9, enquiry an hour earlier) on the same family number.
const { data: sibling } = await env.service.from('leads').select('id').eq('full_name', siblingName).maybeSingle();
if (sibling) {
  await must(env.service.from('leads').update({ student_age: '9', created_at: new Date(Date.now() - 3600000).toISOString() }).eq('id', sibling.id).select('id').single(), 'kpi sibling');
} else {
  await must(env.service.from('leads').insert({ full_name: siblingName, whatsapp: '+201000000888', country: 'Egypt', source: 'website', form_type: 'free_trial',
    lead_type: 'student', status: 'contacted', student_age: '9', created_at: new Date(Date.now() - 3600000).toISOString() }).select('id').single(), 'kpi sibling');
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function session({ language = 'en', setup, email = 'ops.admin@demo.test' } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Africa/Cairo' });
  await context.addInitScript((lang) => window.localStorage.setItem('musliman-dashboard-language', lang), language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  if (setup) await setup(page);
  await page.goto(`${base}/dashboard/login`);
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill('local-test-password-1');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  return { context, page };
}

const cardValue = (page, id) => page.locator(`[data-kpi="${id}"] strong`).first().innerText();
const waitReady = (page, count) => page.waitForFunction((n) => document.querySelectorAll('[data-kpi][data-state="ready"]').length >= n, count);

// ---------------------------------------------------------------------------
// 1. Today workspace (Phase 3): three figures, same numbers as the RPC, no hardcoded dates.
//    A2, A3, O2, O3, F4 and F5 are task-list counts on the same page, not cards.
// ---------------------------------------------------------------------------
{
  const { context, page } = await session();
  await page.goto(`${base}/dashboard/admin`);
  await waitReady(page, 3);
  const ids = await page.locator('[data-kpi]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-kpi')));
  check('Today shows the three approved figures in order', JSON.stringify(ids) === JSON.stringify(['O1', 'A5', 'F2']), ids);
  const data = await kpis();
  for (const [id, value] of [['A5', data.admissions.A5_trials_next_7_days], ['O1', data.operations.O1_sessions_today]]) {
    check(`Today ${id} matches dashboard_kpis (${value})`, (await cardValue(page, id)).replace(/[^\d]/g, '') === String(value));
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
  await page.waitForSelector('[data-kpi="A5"][data-state="error"]');
  check('a failed KPI request shows an error state on the card', (await page.locator('[data-kpi="A5"]').innerText()).includes("Couldn't load"));
  check('a failed KPI request never shows a misleading zero', (await cardValue(page, 'A5')) === '—');
  fail = false;
  await page.locator('[data-kpi="A5"] .dashboard-stat__retry').click();
  await page.waitForSelector('[data-kpi="A5"][data-state="ready"]');
  check('Retry recovers the cards', true);
  await context.close();

  const slow = await session({
    setup: (p) => p.route('**/rest/v1/rpc/dashboard_kpis*', async (route) => { await new Promise((resolve) => setTimeout(resolve, 2500)); await route.continue(); }),
  });
  await slow.page.goto(`${base}/dashboard/admin`);
  await slow.page.waitForSelector('[data-kpi="A5"][data-state="loading"] .dashboard-stat__skeleton');
  check('a slow KPI request shows a loading skeleton', true);
  await slow.page.waitForSelector('[data-kpi="A5"][data-state="ready"]');
  await slow.context.close();
}

// ---------------------------------------------------------------------------
// 3. The Operations URL opens the same Today workspace; figures follow each role's access.
// ---------------------------------------------------------------------------
{
  const { context, page } = await session();
  await page.goto(`${base}/dashboard/admin/operations`);
  await waitReady(page, 3);
  const adminIds = await page.locator('[data-kpi]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-kpi')));
  check('the Operations URL shows the same figures as Today for an admin', JSON.stringify(adminIds) === JSON.stringify(['O1', 'A5', 'F2']), adminIds);
  check('the Operations URL opens the Today workspace', (await page.locator('h1').innerText()).trim() === 'Today');
  await context.close();

  const data = await kpis();
  const admissions = await session({ email: 'sara.admissions@demo.test' });
  await admissions.page.goto(`${base}/dashboard/admin/operations`);
  await admissions.page.waitForSelector('[data-kpi="A5"][data-state="ready"]');
  const admissionsIds = await admissions.page.locator('[data-kpi]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-kpi')));
  check('admissions staff see only the admissions figure', JSON.stringify(admissionsIds) === JSON.stringify(['A5']), admissionsIds);
  check('Today A5 matches dashboard_kpis for admissions staff', (await cardValue(admissions.page, 'A5')).replace(/[^\d]/g, '') === String(data.admissions.A5_trials_next_7_days));
  await admissions.context.close();
}

// ---------------------------------------------------------------------------
// 4. Admissions: KPI cards, failed lead load, Internal/Test classification
// ---------------------------------------------------------------------------
{
  // Server paging (4D-2) reads through academy_leads_page(); the browser fallback reads /leads. Both fail here.
  const failing = await session({ setup: async (p) => {
    await p.route('**/rest/v1/leads?*', (route) => route.abort('failed'));
    await p.route('**/rest/v1/rpc/academy_leads_page', (route) => route.abort('failed'));
  } });
  await failing.page.goto(`${base}/dashboard/admin/leads`);
  await failing.page.waitForSelector('.dashboard-card--lead-workspace .dashboard-data-error');
  const failingText = await failing.page.locator('.dashboard-card--lead-workspace').innerText();
  check('a failed lead load shows an error, not "No leads found"', failingText.includes('could not be loaded') && !failingText.includes('No leads found'));
  await failing.context.close();

  const { context, page } = await session();
  await page.goto(`${base}/dashboard/admin/leads`);
  await waitReady(page, 6);
  const ids = await page.locator('[data-kpi]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-kpi')));
  check('Student Admissions shows the six student KPIs (Phase 4: training KPIs are on their own tab)', JSON.stringify(ids) === JSON.stringify(['A1', 'A2', 'A3', 'A4', 'A5', 'A8']), ids);
  const before = await kpis();
  check('Admissions A2 matches dashboard_kpis', (await cardValue(page, 'A2')).replace(/[^\d]/g, '') === String(before.admissions.A2_awaiting_first_contact));

  const { count: totalLeads } = await env.service.from('leads').select('id', { count: 'exact', head: true });
  const { count: trainingLeads } = await env.service.from('leads').select('id', { count: 'exact', head: true }).eq('lead_type', 'teacher_training');
  const listedOn = async (p) => { await p.waitForSelector('.admissions-toolbar__summary strong'); return Number((await p.locator('.admissions-toolbar__summary strong').first().innerText()).replace(/[^\d]/g, '')); };
  const listedStudents = await listedOn(page);
  const training = await session();
  await training.page.goto(`${base}/dashboard/admin/leads/training`);
  await waitReady(training.page, 2);
  const listedTraining = await listedOn(training.page);
  await training.context.close();
  check(`the two Admissions tabs together list every lead (${totalLeads}), past the 1000-row response cap`, listedStudents + listedTraining === totalLeads && listedTraining === trainingLeads, [listedStudents, listedTraining, totalLeads, trainingLeads]);

  await page.locator('.lead-toolbar input[type="search"], .lead-toolbar input').first().fill('KPI Browser Test');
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
  const leadRow = page.locator('tr:visible', { hasText: leadName }).first();
  await leadRow.locator('[data-lead-signals~="internal"]').waitFor();
  const tableBadges = await leadRow.locator('[data-lead-signals]').getAttribute('data-lead-signals');
  check('table view: Internal/Test and Shared contact badges', tableBadges === 'internal shared-contact', tableBadges);
  await page.getByRole('button', { name: 'Pipeline' }).click();
  const card = page.locator('.lead-kanban article', { hasText: leadName });
  await card.waitFor();
  check('Kanban view shows the same badges as the table', (await card.locator('[data-lead-signals]').getAttribute('data-lead-signals')) === tableBadges);
  const siblingCard = await page.locator('.lead-kanban article', { hasText: siblingName }).locator('[data-lead-signals]').getAttribute('data-lead-signals');
  check('Kanban view: the sibling is a shared contact, not a possible duplicate', siblingCard === 'shared-contact', siblingCard);
  await page.getByRole('button', { name: 'Table' }).click();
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
  check('the Payments page no longer mentions teacher cost or net revenue', !/teacher cost|net revenue/i.test(await page.locator('.dashboard-page').innerText()));
  await page.locator('.dashboard-page-actions').getByRole('button', { name: 'Record Payment' }).click();
  check('the payment form no longer asks for teacher cost or net revenue',
    (await page.locator('input[name="teacherCost"], input[name="netRevenue"]').count()) === 0);
  await context.close();
}

// ---------------------------------------------------------------------------
// 6b. Editing a payment and changing its status keep historical finance fields
// ---------------------------------------------------------------------------
{
  const student = await must(env.service.from('students').select('id').limit(1).single(), 'student');
  const note = 'KPI Browser Payment';
  await env.service.from('payments').delete().eq('notes', note);
  const payment = await must(env.service.from('payments').insert({ student_id: student.id, amount: 300, currency: 'EGP', status: 'pending',
    next_due_date: '2099-01-01', notes: note, teacher_cost: 123.45, net_revenue: 176.55 }).select('id').single(), 'payment');
  const { context, page } = await session();
  await page.goto(`${base}/dashboard/admin/payments`);
  const row = page.locator('tr:visible', { hasText: note }).first();
  await row.waitFor();
  const openMenu = async () => { await row.locator('.dashboard-action-menu__trigger').click(); };
  const primaryEdit = row.getByRole('button', { name: 'Edit Payment' });
  if (await primaryEdit.count()) await primaryEdit.click(); else { await openMenu(); await page.getByRole('menuitem', { name: 'Edit Payment' }).click(); }
  const form = page.getByRole('dialog');
  await form.locator('input[name="amount"]').fill('350');
  await form.getByRole('button', { name: 'Save' }).click();
  await page.waitForSelector('text=Payment saved.');
  await openMenu();
  await page.getByRole('menuitem', { name: 'Mark as Paid' }).click();
  let saved;
  for (let i = 0; i < 20; i += 1) {
    ({ data: saved } = await env.service.from('payments').select('amount, status, teacher_cost, net_revenue').eq('id', payment.id).single());
    if (saved.status === 'paid') break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  check('the UI edit and status change were saved', Number(saved.amount) === 350 && saved.status === 'paid', saved);
  check('historical teacher cost and net revenue are unchanged by the edit and the status change',
    Number(saved.teacher_cost) === 123.45 && Number(saved.net_revenue) === 176.55, saved);
  await context.close();
  await env.service.from('payments').delete().eq('id', payment.id);
}

{

  const arabic = await session({ language: 'ar' });
  await arabic.page.goto(`${base}/dashboard/admin`);
  await waitReady(arabic.page, 3);
  check('KPI labels are translated in Arabic', (await arabic.page.locator('[data-kpi="A5"] span').first().innerText()).includes('الحصص التجريبية خلال 7 أيام'));
  await arabic.context.close();
}

await browser.close();
console.log(`KPI browser checks passed: ${passed}.`);
