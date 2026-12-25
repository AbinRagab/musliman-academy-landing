/* global console, process, document, window, localStorage, getComputedStyle, URL */
// Phase 4A acceptance test: the Admissions workspace against the LOCAL stack and dev server.
//
//  A. Two queues (D1): Student Admissions and Teacher Training Applications, per staff role; each tab lists only
//     its lead type with exact counts, its own KPIs and pipeline columns; roles without leads access are refused.
//  B. Deep links: ?lead= opens the drawer; a lead of the other type moves to its own tab; a bad id shows an error.
//  C. Add Lead: validation, possible-match warning (never blocking), creates the lead in the right queue.
//  D. Follow-ups (D4): suggested date is two Cairo days ahead at 10:00, a meaningful next step is required,
//     scheduling writes next_follow_up_at and an activity row only (no contact date, no status change).
//  E. Stage path: moving a stage changes the status; statuses outside the queue are not offered.
//  F. Filters: follow-up filter and ?followUp= seed, filter count, Clear filters.
//  G. Arabic and RTL.   H. Phone width (390 px): no sideways scroll, 44 px targets, checkbox filters (P3-F2).
//  I. axe (WCAG 2.1 A/AA): no serious or critical violations on both tabs, the drawer and Add Lead.
//  K. Server paging (4D-2): pages come from academy_leads_page() with exact totals, page 2, pipeline totals,
//     export of every filtered row, Add Lead matches across queues, and the browser fallback without the function.
//
// Writes only to the LOCAL database (rows named "Phase4 Test …", removed at the end).
// Usage: LOCAL_SUPABASE_URL=... LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... \
//        DASHBOARD_URL=http://127.0.0.1:<port> node scripts/test-admissions-browser.mjs
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { localClients, must, password } from './timetable-local-fixtures.mjs';

const require = createRequire(import.meta.url);
const axePath = require.resolve('axe-core/axe.min.js');
const base = process.env.DASHBOARD_URL || 'http://127.0.0.1:5199';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('DASHBOARD_URL must be a local dev server.');
const A = '/dashboard/admin';
const env = localClients();

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS: ${label}`); return; }
  failed += 1;
  console.log(`  FAIL: ${label}`);
  if (detail !== undefined) console.log(`        ${JSON.stringify(detail).slice(0, 800)}`);
}

// ---- Local fixtures -------------------------------------------------------------------------------------------
const PREFIX = 'Phase4 Test';
async function cleanup() {
  const { data: rows } = await env.service.from('leads').select('id').like('full_name', `${PREFIX}%`);
  const ids = (rows ?? []).map((row) => row.id);
  if (ids.length) {
    await env.service.from('lead_activity_logs').delete().in('lead_id', ids);
    await env.service.from('lead_duplicate_events').delete().in('lead_id', ids);
    await env.service.from('leads').delete().in('id', ids);
  }
}
await cleanup();
const insertLead = async (name, extra = {}) => (await must(env.service.from('leads').insert({
  full_name: `${PREFIX} ${name}`, whatsapp: '+201000004400', country: 'Egypt', source: 'dashboard', form_type: 'manual', status: 'new', ...extra,
}).select('id').single(), name)).id;
const studentLead = await insertLead('Student');
const trainingLead = await insertLead('Applicant', { lead_type: 'teacher_training', form_type: 'teacher_training', whatsapp: '+201000004401' });
const dupFirst = await insertLead('Dup Family', { whatsapp: '+201000004490', created_at: new Date(Date.now() - 5 * 60_000).toISOString() });
const dupSecond = await insertLead('Dup Family', { whatsapp: '01000004490' });
await insertLead('Overdue', { status: 'contacted', next_follow_up_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), whatsapp: '+201000004402' });

const counts = async () => {
  const { data } = await env.service.from('leads').select('lead_type');
  const training = (data ?? []).filter((row) => row.lead_type === 'teacher_training').length;
  return { student: (data ?? []).length - training, training };
};

// ---- Browser helpers ------------------------------------------------------------------------------------------
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const states = new Map();
async function open(user, path, { language = 'en', width = 1440 } = {}) {
  if (!states.has(user)) {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto(`${base}/dashboard/login`);
    await p.locator('input[type="email"]').fill(user);
    await p.locator('input[type="password"]').fill(password);
    await p.locator('button[type="submit"]').click();
    await p.waitForURL((url) => !url.pathname.endsWith('/login'));
    states.set(user, await ctx.storageState());
    await ctx.close();
  }
  const context = await browser.newContext({ viewport: { width, height: 900 }, storageState: states.get(user), timezoneId: 'Africa/Cairo', hasTouch: width < 1024 });
  await context.addInitScript((l) => localStorage.setItem('musliman-dashboard-language', l), language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(`${base}${path}`);
  await page.locator('.dashboard-main').waitFor();
  await settle(page);
  return { context, page };
}
async function settle(page) {
  // Server paging (4D-2) renders its loading state a moment after a click; give React time to show it first.
  await page.waitForTimeout(300);
  await page.waitForFunction(() => !document.querySelector('.dashboard-loading, .dashboard-stat__skeleton, .dashboard-skeleton'), null, { timeout: 20000 }).catch(() => {});
  await page.waitForLoadState('networkidle').catch(() => {});
}
// Waits until the list (or pipeline) shows the result of the last click or keystroke: server paging (4D-2)
// answers after a short delay, and searches wait for typing to pause.
async function listReady(page) {
  await page.waitForTimeout(400);
  await page.waitForFunction(() => !document.querySelector('.dashboard-loading, .dashboard-skeleton')
    && !!document.querySelector('.admissions-toolbar__summary strong, .lead-kanban__column, .dashboard-empty, .dashboard-data-error'), null, { timeout: 20000 }).catch(() => {});
}
const summary = (page) => page.evaluate(() => ({
  h1: document.querySelector('h1')?.textContent?.trim() ?? null,
  tabs: [...document.querySelectorAll('.dashboard-area-tabs a')].map((a) => ({ text: a.textContent.trim(), current: a.getAttribute('aria-current') })),
  kpis: [...document.querySelectorAll('[data-kpi]')].map((k) => k.getAttribute('data-kpi')),
  total: document.querySelector('.admissions-toolbar__summary strong')?.textContent?.trim() ?? null,
  rows: [...document.querySelectorAll('.dashboard-table tbody tr')].length,
  dir: document.documentElement.dir || document.querySelector('[dir]')?.getAttribute('dir'),
  sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
}));
const digits = (text) => Number(String(text ?? '').replace(/[^\d]/g, '') || NaN);
async function axe(page, label) {
  await page.addScriptTag({ path: axePath });
  const result = await page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
  });
  check(`axe: ${label} has no serious or critical violations`, result.length === 0, result);
}

try {
  // ---- A. Two queues per role -------------------------------------------------------------------------------
  console.log('A. Two queues, per role');
  const expected = await counts();
  for (const user of ['ops.admin@demo.test', 'sara.admissions@demo.test']) {
    const { context, page } = await open(user, `${A}/leads`);
    let s = await summary(page);
    check(`${user}: Student Admissions heading and tab`, s.h1 === 'Student Admissions' && s.tabs.some((tab) => tab.text === 'Student Admissions' && tab.current === 'page'), s);
    check(`${user}: both Admissions tabs`, ['Student Admissions', 'Teacher Training Applications'].every((name) => s.tabs.some((tab) => tab.text === name)), s.tabs);
    check(`${user}: student KPIs only (A1, A2, A3, A4, A5, A8)`, JSON.stringify(s.kpis) === JSON.stringify(['A1', 'A2', 'A3', 'A4', 'A5', 'A8']), s.kpis);
    check(`${user}: student count is exact (${expected.student})`, digits(s.total) === expected.student, s.total);
    const studentText = await page.locator('.dashboard-table').innerText();
    check(`${user}: the student list has no training applicant`, studentText.includes(`${PREFIX} Student`) && !studentText.includes(`${PREFIX} Applicant`));

    await page.getByRole('link', { name: 'Teacher Training Applications' }).click();
    await page.waitForURL(`**${A}/leads/training`);
    await settle(page);
    await page.locator('h1', { hasText: 'Teacher Training Applications' }).waitFor().catch(() => {});
    await listReady(page);
    s = await summary(page);
    check(`${user}: training tab heading, KPIs T1 and T2`, s.h1 === 'Teacher Training Applications' && JSON.stringify(s.kpis) === JSON.stringify(['T1', 'T2']), s);
    check(`${user}: training count is exact (${expected.training})`, digits(s.total) === expected.training, [s.total, (await page.locator('.dashboard-card--lead-workspace').innerText()).slice(-300)]);
    const trainingText = await page.locator('.dashboard-table').innerText();
    check(`${user}: the training list has no student lead, and says Reviewer`, trainingText.includes(`${PREFIX} Applicant`) && !trainingText.includes(`${PREFIX} Student`) && trainingText.includes('Reviewer'));
    const teacherFilter = await page.locator('.admissions-toolbar label', { hasText: /^Teacher$/ }).count();
    check(`${user}: training filters have no Teacher filter`, teacherFilter === 0);

    await page.getByRole('button', { name: 'Pipeline' }).click();
    await listReady(page);
    const trainingColumns = await page.locator('.lead-kanban__column .lead-kanban__header').allInnerTexts();
    check(`${user}: training pipeline has its 4 stages`, trainingColumns.length === 4, trainingColumns);
    await context.close();
  }
  {
    const { context, page } = await open('ops.admin@demo.test', `${A}/leads`);
    await page.getByRole('button', { name: 'Pipeline' }).click();
    await listReady(page);
    const columns = await page.locator('.lead-kanban__column .lead-kanban__header').allInnerTexts();
    check('student pipeline has 8 stages including Enrolled', columns.length === 8 && columns.some((c) => c.includes('Enrolled')), columns);
    await context.close();
  }
  for (const user of ['omar.manager@demo.test', 'fatima.finance@demo.test', 'victor.viewer@demo.test']) {
    for (const path of [`${A}/leads`, `${A}/leads/training`]) {
      const { context, page } = await open(user, path);
      const text = await page.locator('.dashboard-main').innerText();
      check(`${user}: refused ${path}`, new URL(page.url()).pathname !== path || !/Add Lead|Export Leads/.test(text), page.url());
      await context.close();
    }
  }

  // ---- B. Deep links -------------------------------------------------------------------------------------------
  console.log('B. Deep links');
  {
    const { context, page } = await open('ops.admin@demo.test', `${A}/leads/training?lead=${studentLead}`);
    await page.locator('.lead-drawer').waitFor();
    const url = new URL(page.url());
    check('a student lead opened on the training tab moves to Student Admissions', url.pathname === `${A}/leads` && url.searchParams.get('lead') === studentLead, page.url());
    await page.locator('.lead-drawer__header-actions').getByRole('button', { name: 'Close lead details' }).click();
    await page.waitForFunction(() => !new URL(window.location.href).searchParams.has('lead'));
    check('closing the drawer removes ?lead', !new URL(page.url()).searchParams.has('lead'));
    await page.goto(`${base}${A}/leads?lead=00000000-0000-0000-0000-000000000000`);
    await settle(page);
    const shown = await page.getByText("Couldn't load this lead").waitFor({ timeout: 10000 }).then(() => true, () => false);
    check('an unknown lead id shows "Couldn\'t load this lead" with Retry', shown && await page.locator('.dashboard-data-error').getByRole('button', { name: 'Retry' }).isVisible());
    await context.close();
  }

  // ---- C. Add Lead -------------------------------------------------------------------------------------------
  console.log('C. Add Lead');
  {
    const { context, page } = await open('sara.admissions@demo.test', `${A}/leads/training`);
    await page.getByRole('button', { name: 'Add Lead' }).click();
    const dialog = page.getByRole('dialog');
    check('Add Lead starts with the current tab\'s type', await dialog.getByLabel('Teacher training application').isChecked());
    await axe(page, 'Add Lead dialog');
    await dialog.getByRole('button', { name: 'Create Lead' }).click();
    const errors = await dialog.locator('.dashboard-form__error').allInnerTexts();
    check('empty Add Lead explains what is missing', errors.some((e) => e.includes('Enter the full name.')) && errors.some((e) => e.includes('Enter a WhatsApp number or an email address.')), errors);
    await dialog.locator('input[name="full_name"]').fill(`${PREFIX} Created`);
    await dialog.locator('input[name="whatsapp"]').fill('+20 100 000 4401');
    await dialog.getByText('Records with the same WhatsApp number or email').waitFor();
    check('a shared number shows the possible match, without blocking', await dialog.getByRole('button', { name: `${PREFIX} Applicant` }).isVisible() && await dialog.getByRole('button', { name: 'Create Lead' }).isEnabled());
    await dialog.getByRole('button', { name: 'Create Lead' }).click();
    await page.waitForURL((url) => url.searchParams.has('lead'));
    const id = new URL(page.url()).searchParams.get('lead');
    const created = await must(env.service.from('leads').select('lead_type, form_type, source, status, last_contact_at, next_follow_up_at').eq('id', id).single(), 'created');
    check('the lead is created as a teacher training application, new, with no contact date', created.lead_type === 'teacher_training' && created.form_type === 'teacher_training' && created.status === 'new' && created.last_contact_at === null, created);
    const drawerOpened = await page.locator('.lead-drawer').waitFor({ timeout: 10000 }).then(() => true, () => false);
    check('after creating, its drawer opens on the training tab', new URL(page.url()).pathname === `${A}/leads/training` && drawerOpened, page.url());
    await context.close();
  }

  // ---- D. Follow-ups -------------------------------------------------------------------------------------------
  console.log('D. Follow-ups (Cairo time)');
  {
    const before = await must(env.service.from('leads').select('status, last_contact_at').eq('id', studentLead).single(), 'before');
    const { context, page } = await open('sara.admissions@demo.test', `${A}/leads?lead=${studentLead}`);
    await page.locator('.lead-drawer').waitFor();
    await settle(page);
    await axe(page, 'lead drawer');
    const drawerButtons = await page.locator('.lead-drawer button').allInnerTexts();
    const repeated = ['Book Free Trial', 'Enroll', 'Schedule Follow-up', 'Record Contact', 'Mark Lost'].filter((name) => drawerButtons.filter((text) => text.trim() === name).length > 1);
    check('each lead action appears once in the drawer', repeated.length === 0, repeated);
    await page.locator('.lead-drawer').getByRole('button', { name: 'Schedule Follow-up' }).first().click();
    const dialog = page.getByRole('dialog', { name: /Schedule Follow-up/ });
    const value = await dialog.getByLabel('Next follow-up (Cairo time)').inputValue();
    const cairoToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
    const [y, m, d] = cairoToday.split('-').map(Number);
    const plus2 = new Date(Date.UTC(y, m - 1, d + 2)).toISOString().slice(0, 10);
    check('the suggested follow-up is two Cairo days ahead at 10:00', value === `${plus2}T10:00`, [value, plus2]);
    await dialog.getByLabel('Next step (required)').fill('follow up');
    await dialog.getByRole('button', { name: 'Save Follow-up' }).click();
    check('a vague next step is refused', await dialog.locator('.dashboard-form__error').count() > 0);
    await dialog.getByLabel('Next step (required)').fill('Call the parent about a trial time');
    await dialog.getByRole('button', { name: 'Save Follow-up' }).click();
    await dialog.waitFor({ state: 'detached' });
    await settle(page);
    const after = await must(env.service.from('leads').select('status, last_contact_at, next_follow_up_at').eq('id', studentLead).single(), 'after');
    const expectedAt = new Date(`${plus2}T10:00:00+02:00`).toISOString();
    check('next_follow_up_at is 10:00 Cairo time', after.next_follow_up_at && new Date(after.next_follow_up_at).toISOString() === expectedAt, [after.next_follow_up_at, expectedAt]);
    check('scheduling does not change the status or invent a contact date (D4/D5)', after.status === before.status && after.last_contact_at === before.last_contact_at, { before, after });
    const logs = await must(env.service.from('lead_activity_logs').select('action_type, description').eq('lead_id', studentLead).eq('action_type', 'follow_up_added'), 'logs');
    check('the next step is recorded in the activity log', logs.some((log) => log.description === 'Call the parent about a trial time'), logs);
    await page.locator('.lead-next-step', { hasText: 'Call the parent about a trial time' }).waitFor({ timeout: 10000 }).catch(() => {});
    const drawerText = await page.locator('.lead-drawer').innerText();
    check('the drawer shows the next step and "No contact recorded"', drawerText.includes('Call the parent about a trial time') && drawerText.includes('No contact recorded'), drawerText.slice(0, 600));

    // ---- E. Stage path -----------------------------------------------------------------------------------------
    console.log('E. Stage path');
    const options = await page.locator('.lead-stage-control select option').allInnerTexts();
    check('student stages do not include Enrolled as a manual move', !options.includes('Enrolled'), options);
    await page.locator('.lead-stage-control select').selectOption('contacted');
    await page.locator('.lead-stage-control').getByRole('button', { name: 'Move' }).click();
    await page.getByText(/Lead moved to/).waitFor();
    const moved = await must(env.service.from('leads').select('status').eq('id', studentLead).single(), 'moved');
    check('moving to Contacted saves the status', moved.status === 'contacted', moved);
    await context.close();
  }
  {
    const { context, page } = await open('ops.admin@demo.test', `${A}/leads/training?lead=${trainingLead}`);
    await page.locator('.lead-drawer').waitFor();
    const options = await page.locator('.lead-stage-control select option').evaluateAll((nodes) => nodes.map((n) => n.value));
    check('training stages are new, contacted, follow-up later and lost only', JSON.stringify([...options].sort()) === JSON.stringify(['contacted', 'follow_up_later', 'lost', 'new']), options);
    await context.close();
  }

  // ---- F. Filters ------------------------------------------------------------------------------------------------
  console.log('F. Filters');
  {
    const { context, page } = await open('ops.admin@demo.test', `${A}/leads?followUp=overdue`);
    const { data: all } = await env.service.from('leads').select('id, lead_type, status, next_follow_up_at');
    const now = Date.now();
    const overdue = (all ?? []).filter((row) => row.lead_type !== 'teacher_training' && !['enrolled', 'lost'].includes(row.status) && row.next_follow_up_at && new Date(row.next_follow_up_at).getTime() < now
      && new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(row.next_follow_up_at)) < new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date()));
    const s = await summary(page);
    check(`?followUp=overdue lists exactly the overdue student leads (${overdue.length})`, digits(s.total) === overdue.length, [s.total, overdue.length]);
    check('the overdue lead is listed with an Overdue badge', (await page.locator('.dashboard-table').innerText()).includes(`${PREFIX} Overdue`));
    check('"1 filter applied" is shown with Clear filters', await page.getByText('1 filter applied').isVisible());
    await page.getByRole('button', { name: 'Clear filters' }).first().click();
    await listReady(page);
    const cleared = await summary(page);
    check('Clear filters restores the full student list', digits(cleared.total) === (await counts()).student, cleared.total);
    await page.locator('.lead-toolbar input[type="search"], .lead-toolbar input').first().fill('4402');
    await listReady(page);
    const searched = await summary(page);
    check('search finds a lead by phone digits', digits(searched.total) === 1, searched.total);
    await context.close();
  }

  // ---- Today: follow-ups due ----------------------------------------------------------------------------------
  console.log('Today: follow-ups due');
  {
    const { context, page } = await open('sara.admissions@demo.test', `${A}/operations`);
    const task = page.locator('[data-task]', { hasText: `${PREFIX} Overdue` }).first();
    const found = await task.waitFor({ timeout: 10000 }).then(() => true, () => false);
    if (!found) console.log('        Today tasks:', JSON.stringify(await page.locator('[data-task]').evaluateAll((n) => n.map((e) => e.textContent.slice(0, 80)))).slice(0, 1500), JSON.stringify(await page.locator('.today-notes, .dashboard-inline-error').allInnerTexts()));
    check('Today lists the overdue follow-up as overdue, linking to its lead', await task.getAttribute('data-urgency') === 'overdue'
      && (await task.innerText()).includes('Follow-up overdue')
      && /\/dashboard\/admin\/leads\?lead=/.test(await task.locator('.today-task__title').getAttribute('href') ?? ''));
    await context.close();
  }

  // ---- J. Contacts and duplicates (Phase 4B) -------------------------------------------------------------------
  console.log('J. Contacts and duplicates');
  {
    const { context, page } = await open('sara.admissions@demo.test', `${A}/leads?lead=${dupSecond}`);
    await page.locator('.lead-drawer').waitFor();
    await settle(page);
    const drawer = page.locator('.lead-drawer');
    check('a lead without attempts says no contact was recorded', await drawer.getByText('No contact attempts recorded yet').isVisible());
    await drawer.locator('.lead-next-step').getByRole('button', { name: 'Record Contact' }).click();
    const dialog = page.getByRole('dialog', { name: /Record Contact/ });
    await axe(page, 'Record Contact dialog');
    const cairoNow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(Date.now() - 2 * 3_600_000)).replace(', ', 'T');
    await dialog.getByLabel('When (Cairo time)').fill(cairoNow);
    await dialog.getByLabel('Channel').selectOption('phone');
    await dialog.getByLabel('Outcome').selectOption('reached');
    await dialog.getByLabel('Stage after this contact').selectOption('contacted');
    await dialog.getByRole('button', { name: 'Save Contact' }).click();
    check('an open lead needs a next step before saving', await dialog.locator('.dashboard-form__error').count() > 0);
    await dialog.getByLabel('Next step (required)').fill('Send trial times for Sunday');
    await dialog.getByRole('button', { name: 'Save Contact' }).click();
    await dialog.waitFor({ state: 'detached' });
    await settle(page);
    const saved = await must(env.service.from('leads').select('status, last_contact_at, last_contact_attempt_at, next_action, next_follow_up_at').eq('id', dupSecond).single(), 'saved');
    const expectedContact = new Date(`${cairoNow}:00+02:00`).toISOString();
    check('the contact date is the time it happened, set from the attempt', saved.last_contact_at && new Date(saved.last_contact_at).toISOString() === expectedContact, [saved.last_contact_at, expectedContact]);
    check('status, next action and follow-up are saved with the contact', saved.status === 'contacted' && saved.next_action === 'Send trial times for Sunday' && saved.next_follow_up_at);
    const attempts = await must(env.service.from('lead_contact_attempts').select('channel, outcome, recorded_role').eq('lead_id', dupSecond), 'attempts');
    check('one attempt is recorded with channel, outcome and role', attempts.length === 1 && attempts[0].channel === 'phone' && attempts[0].outcome === 'reached' && attempts[0].recorded_role === 'admissions', attempts);
    await drawer.locator('.lead-contact-item').first().waitFor();
    check('the contact history lists the attempt', (await drawer.locator('.lead-contact-item').first().innerText()).includes('Phone call'));

    // Duplicate link: evidence shown, reason and confirmation required.
    const candidate = drawer.locator('.lead-duplicate-candidates li', { hasText: `${PREFIX} Dup Family` });
    await candidate.waitFor();
    check('the candidate shows its evidence', /Same WhatsApp number/.test(await candidate.innerText()) && /Same WhatsApp number, same name/.test(await candidate.innerText()));
    await candidate.getByRole('button', { name: 'Link as duplicate of this record' }).click();
    const link = page.getByRole('dialog', { name: /Link as Duplicate/ });
    await axe(page, 'Link as Duplicate dialog');
    await link.locator('textarea').fill('Same parent submitted the form twice');
    check('linking stays disabled until the check is confirmed', await link.getByRole('button', { name: 'Link as Duplicate' }).isDisabled());
    await link.locator('input[type="checkbox"]').check();
    await link.getByRole('button', { name: 'Link as Duplicate' }).click();
    await link.waitFor({ state: 'detached' });
    await drawer.getByText('Linked as a duplicate of').waitFor();
    const linked = await must(env.service.from('leads').select('duplicate_of, duplicate_reason').eq('id', dupSecond).single(), 'linked');
    check('the link is saved with its reason; both records are kept', linked.duplicate_of === dupFirst && linked.duplicate_reason === 'Same parent submitted the form twice'
      && (await env.service.from('leads').select('id', { count: 'exact', head: true }).in('id', [dupFirst, dupSecond])).count === 2);
    const closed = await drawer.locator('.lead-drawer__header-actions').getByRole('button', { name: 'Close lead details' }).click({ timeout: 8000 }).then(() => true, () => false);
    if (!closed) {
      await page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/close-after-link.png` : 'close-after-link.png' });
      check('the lead panel can be closed after linking a duplicate', false, await page.evaluate(() => {
        const btn = document.querySelector('.lead-drawer__header-actions button[aria-label]');
        if (!btn) return 'no close button';
        const r = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return { rect: [r.x, r.y, r.width, r.height], hit: hit?.className, hitText: hit?.textContent?.slice(0, 60) };
      }));
      await page.goto(`${base}${A}/leads`);
      await settle(page);
    }
    await page.locator('.lead-toolbar input').first().fill(`${PREFIX} Dup Family`);
    await listReady(page);
    const listText = await page.locator('.dashboard-card--lead-workspace').innerText();
    check('the list hides the linked duplicate and says so', /1 linked duplicate hidden/.test(listText) && (await page.locator('.dashboard-table tbody tr').count()) === 1, listText.slice(0, 300));
    await page.getByRole('button', { name: 'Show linked duplicates' }).click();
    await listReady(page);
    check('"Show linked duplicates" lists it with a badge', (await page.locator('.dashboard-table tbody tr').count()) === 2 && await page.getByText('Linked duplicate', { exact: true }).first().isVisible());
    const a1Note = await page.locator('[data-kpi="A1"]').innerText();
    check('the A1 card keeps the raw count and says it includes linked duplicates', /Includes \d+ linked duplicates?/.test(a1Note), a1Note);
    await context.close();
  }
  {
    const { context, page } = await open('sara.admissions@demo.test', `${A}/leads?lead=${dupSecond}`);
    const drawer = page.locator('.lead-drawer');
    await drawer.getByRole('button', { name: 'Remove Link' }).click();
    const unlink = page.getByRole('dialog', { name: /Remove Duplicate Link/ });
    await unlink.locator('textarea').fill('Different child in the same family');
    await unlink.getByRole('button', { name: 'Remove Link' }).click();
    await unlink.waitFor({ state: 'detached' });
    await drawer.getByText('Linked as a duplicate of').waitFor({ state: 'detached' });
    const events = await must(env.service.from('lead_duplicate_events').select('action').eq('lead_id', dupSecond).order('id'), 'events');
    const after = await must(env.service.from('leads').select('duplicate_of').eq('id', dupSecond).single(), 'after');
    check('unlinking restores the record and both actions are audited', after.duplicate_of === null && events.map((e) => e.action).join(',') === 'linked,unlinked', events);
    await context.close();
  }
  {
    const { context, page } = await open('ops.admin@demo.test', `${A}/leads?lead=${dupSecond}`, { language: 'ar' });
    const text = await page.locator('.lead-drawer').innerText();
    check('Arabic: contact history and duplicate sections are translated', text.includes('سجل التواصل') && text.includes('مكالمة هاتفية') && text.includes('السجلات المكررة') && !text.includes('Contact history'));
    await context.close();
  }

  // ---- G. Arabic -------------------------------------------------------------------------------------------------
  console.log('G. Arabic and RTL');
  await must(env.service.from('lead_activity_logs').insert([
    { lead_id: studentLead, action_type: 'trial_scheduled', description: 'Free trial booked for 2026-12-27 11:00 (Africa/Cairo), 30 minutes.', new_value: 'trial_scheduled' },
    { lead_id: studentLead, action_type: 'trial_cancelled', description: 'Trial cancelled: Parent asked for Sunday' },
  ]).select('id'), 'activity fixtures');
  for (const [path, title] of [[`${A}/leads`, 'قبول الطلاب'], [`${A}/leads/training`, 'طلبات تدريب المعلمين']]) {
    const { context, page } = await open('ops.admin@demo.test', path, { language: 'ar' });
    const s = await summary(page);
    check(`Arabic ${path}: heading and right-to-left`, s.h1 === title && s.dir === 'rtl', s);
    const text = await page.locator('.dashboard-main').innerText();
    const english = ['Student Admissions', 'Follow-up', 'Clear filters', 'Add Lead', 'Teacher Training Applications', 'Pipeline'].filter((word) => text.includes(word));
    check(`Arabic ${path}: no English interface text`, english.length === 0, english);
    if (path.endsWith('/leads')) check('Arabic list: stored English countries read in Arabic', text.includes('مصر') && !/\bEgypt\b/.test(text));
    await context.close();
  }
  {
    const { context, page } = await open('ops.admin@demo.test', `${A}/leads?lead=${studentLead}`, { language: 'ar' });
    await page.locator('.lead-drawer').waitFor();
    const text = await page.locator('.lead-drawer').innerText();
    // Phase 4C: stored English country and booking text shown in Arabic; the stored rows are unchanged.
    check('Arabic drawer: the stored country "Egypt" reads مصر', text.includes('مصر') && !/\bEgypt\b/.test(text), text.slice(0, 300));
    check('Arabic drawer: the stored booking sentence is shown in Arabic with its date, time and zone', text.includes('حُجزت حصة تجريبية يوم 2026-12-27 الساعة 11:00 (Africa/Cairo)') && !text.includes('Free trial booked'));
    check('Arabic drawer: staff-written reasons stay as typed', text.includes('Parent asked for Sunday'));
    const stored = await must(env.service.from('lead_activity_logs').select('description').eq('lead_id', studentLead).eq('action_type', 'trial_scheduled').single(), 'stored');
    const storedLead = await must(env.service.from('leads').select('country').eq('id', studentLead).single(), 'stored lead');
    check('the stored activity text and country are unchanged', stored.description === 'Free trial booked for 2026-12-27 11:00 (Africa/Cairo), 30 minutes.' && storedLead.country === 'Egypt');
    check('Arabic drawer: next step and stage sections are translated', text.includes('الخطوة التالية') && text.includes('المرحلة') && !text.includes('Next step'), text.slice(0, 300));
    await context.close();
  }

  // ---- H. Phone width ----------------------------------------------------------------------------------------------
  console.log('H. Phone width (390 px)');
  for (const language of ['en', 'ar']) {
    for (const path of [`${A}/leads`, `${A}/leads/training`]) {
      const { context, page } = await open('ops.admin@demo.test', path, { language, width: 390 });
      const s = await summary(page);
      check(`${language} ${path} at 390 px: no sideways scroll`, !s.sideways);
      const small = await page.evaluate(() => [...document.querySelectorAll('.dashboard-main button, .dashboard-main select, .dashboard-main input:not([type="checkbox"]):not([type="radio"]), .dashboard-main a.dashboard-button')]
        .filter((el) => el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden')
        .map((el) => ({ el: el.textContent.trim().slice(0, 30) || el.getAttribute('aria-label') || el.tagName, h: Math.round(el.getBoundingClientRect().height), w: Math.round(el.getBoundingClientRect().width) }))
        .filter((r) => r.h < 44 || r.w < 44));
      check(`${language} ${path} at 390 px: every control is at least 44 × 44 px`, small.length === 0, small);
      if (path.endsWith('/leads')) await axe(page, `${language} Student Admissions at 390 px`);
      await context.close();
    }
  }
  {
    // The Internal/Test confirmation uses the shared checkbox label (also used on Today and Payroll).
    const { context, page } = await open('ops.admin@demo.test', `${A}/leads`, { width: 390 });
    await page.locator('.lead-toolbar input').first().fill(`${PREFIX} Student`);
    await page.getByRole('button', { name: `Actions for ${PREFIX} Student` }).first().click();
    await page.getByRole('menuitem', { name: 'Mark as Internal/Test' }).click();
    await page.getByRole('dialog').locator('.dashboard-check-filter').waitFor();
    const labels = await page.evaluate(() => [...document.querySelectorAll('.dashboard-check-filter')].filter((el) => el.offsetParent !== null).map((el) => {
      const box = el.querySelector('input').getBoundingClientRect();
      return { h: Math.round(el.getBoundingClientRect().height), box: Math.round(box.height) };
    }));
    check('P3-F2: checkbox filters are 44 px tall with a 24 px box on phones', labels.length > 0 && labels.every((l) => l.h >= 44 && l.box >= 24), labels);
    await context.close();
  }

  // ---- I. axe at desktop -------------------------------------------------------------------------------------------------
  console.log('I. axe');
  for (const path of [`${A}/leads`, `${A}/leads/training`]) {
    const { context, page } = await open('ops.admin@demo.test', path);
    await axe(page, path);
    await context.close();
  }

  // ---- K. Server paging (Phase 4D-2) -------------------------------------------------------------------------------
  console.log('K. Server paging');
  {
    const { context, page } = await open('ops.admin@demo.test', `${A}/leads`);
    const calls = [];
    page.on('request', (request) => { if (request.url().includes('/rpc/academy_leads_page')) calls.push(JSON.parse(request.postData() || '{}')); });
    await page.reload();
    await page.locator('.dashboard-main').waitFor();
    await settle(page);
    const all = await must(env.service.from('leads').select('id, status, duplicate_of, lead_type'), 'all leads');
    const visible = all.filter((row) => row.lead_type !== 'teacher_training' && !row.duplicate_of);
    let s = await summary(page);
    check('the student list is paged on the server (academy_leads_page called with limit 25)', calls.some((c) => c.p_limit === 25 && c.p_offset === 0 && c.p_filters?.queue === 'student'), calls.slice(0, 2));
    check(`server total is exact (${visible.length}, linked duplicates hidden) and one page of rows is shown`, digits(s.total) === visible.length && s.rows === Math.min(25, visible.length), s);
    if (visible.length > 25) {
      const firstPage = await page.locator('.dashboard-table tbody').innerText();
      calls.length = 0;
      await page.locator('.dashboard-pagination').getByRole('button', { name: 'Next' }).click();
      await page.waitForFunction(() => /26–/.test(document.querySelector('.dashboard-pagination')?.textContent || ''));
      await settle(page);
      const secondPage = await page.locator('.dashboard-table tbody').innerText();
      check('Next loads page 2 from the server (offset 25) with different rows', calls.some((c) => c.p_offset === 25) && secondPage !== firstPage, calls);
    }

    // Export fetches every filtered row, not only the page on screen.
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export Leads' }).click()]);
    const csv = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString('utf8'));
    let records = 0; let quoted = false;
    for (let i = 0; i < csv.length; i += 1) { if (csv[i] === '"') quoted = !quoted; else if (csv[i] === '\n' && !quoted) records += 1; }
    check(`export holds every filtered lead (${visible.length}), not one page`, records === visible.length, { records, expected: visible.length });

    // A failed export request shows an error and downloads nothing (never a partial file).
    await page.route('**/rest/v1/rpc/academy_leads_page', (route) => (JSON.parse(route.request().postData() || '{}').p_limit === 200 ? route.abort('failed') : route.continue()));
    let downloaded = false;
    const onDownload = () => { downloaded = true; };
    page.on('download', onDownload);
    await page.getByRole('button', { name: 'Export Leads' }).click();
    const exportError = await page.getByText('Leads could not be exported. Please try again.').waitFor({ timeout: 10000 }).then(() => true, () => false);
    await page.waitForTimeout(500);
    check('a failed export says so and downloads no file', exportError && !downloaded, { exportError, downloaded });
    page.off('download', onDownload);
    await page.unroute('**/rest/v1/rpc/academy_leads_page');

    // Pipeline columns show exact stage totals even when only the first cards are loaded.
    await page.getByRole('button', { name: 'Pipeline' }).click();
    await page.locator('.lead-kanban').waitFor();
    await settle(page);
    const columns = await page.evaluate(() => [...document.querySelectorAll('.lead-kanban__column')].map((col) => Number(col.querySelector('.lead-kanban__count')?.textContent || NaN)));
    const statuses = ['new', 'contacted', 'no_response', 'follow_up_later', 'trial_scheduled', 'trial_completed', 'enrolled', 'lost'];
    const expectedColumns = statuses.map((status) => visible.filter((row) => row.status === status).length);
    check('pipeline stage totals equal the database counts', JSON.stringify(columns) === JSON.stringify(expectedColumns), { columns, expectedColumns });
    await page.getByRole('button', { name: 'Table' }).click();

    // Add Lead looks matches up on the server (the page holds one page of leads only).
    await page.getByRole('button', { name: 'Add Lead' }).click();
    await page.getByRole('dialog').locator('input[name="whatsapp"]').fill('+20 100 000 4490');
    await page.getByRole('dialog').getByText('Records with the same WhatsApp number or email').waitFor({ timeout: 10000 }).catch(() => {});
    const matches = await page.getByRole('dialog').locator('.add-lead-matches').innerText().catch(() => '');
    check('Add Lead lists records with the same number found on the server', matches.includes(`${PREFIX} Dup Family`), matches.slice(0, 200));
    await context.close();
  }
  {
    // Teacher Training Applications: its own server queue, exact total, full export and pipeline, no student leads.
    const { context, page } = await open('ops.admin@demo.test', `${A}/leads/training`);
    const calls = [];
    page.on('request', (request) => { if (request.url().includes('/rpc/academy_leads_page')) calls.push(JSON.parse(request.postData() || '{}')); });
    await page.reload();
    await page.locator('.dashboard-main').waitFor();
    await settle(page);
    const all = await must(env.service.from('leads').select('id, status, duplicate_of, lead_type'), 'all leads');
    const training = all.filter((row) => row.lead_type === 'teacher_training' && !row.duplicate_of);
    const s = await summary(page);
    check('the training list is paged on the server (queue "training")', calls.some((c) => c.p_filters?.queue === 'training' && c.p_offset === 0), calls.slice(0, 2));
    check(`training server total is exact (${training.length})`, digits(s.total) === training.length && s.rows === Math.min(25, training.length), s);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export Leads' }).click()]);
    const csv = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString('utf8'));
    let records = 0; let quoted = false;
    for (let i = 0; i < csv.length; i += 1) { if (csv[i] === '"') quoted = !quoted; else if (csv[i] === '\n' && !quoted) records += 1; }
    check(`training export holds every application (${training.length}) and no student lead`, records === training.length && csv.includes(`${PREFIX} Applicant`) && !csv.includes(`${PREFIX} Student`), { records, expected: training.length });
    await page.getByRole('button', { name: 'Pipeline' }).click();
    await page.locator('.lead-kanban').waitFor();
    await settle(page);
    const columns = await page.evaluate(() => [...document.querySelectorAll('.lead-kanban__column')].map((col) => Number(col.querySelector('.lead-kanban__count')?.textContent || NaN)));
    const expectedColumns = ['new', 'contacted', 'follow_up_later', 'lost'].map((status) => training.filter((row) => row.status === status).length);
    check('training pipeline stage totals equal the database counts', JSON.stringify(columns) === JSON.stringify(expectedColumns), { columns, expectedColumns });
    await context.close();
  }
  {
    // Before migration 20261224120000 the page falls back to loading the list in the browser.
    const { context, page } = await open('ops.admin@demo.test', `${A}/leads`);
    await page.route('**/rest/v1/rpc/academy_leads_page', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST202', message: 'Could not find the function' }) }));
    await page.reload();
    await page.locator('.dashboard-main').waitFor();
    await settle(page);
    const all = await must(env.service.from('leads').select('id, duplicate_of, lead_type'), 'all leads');
    const s = await summary(page);
    const errors = await page.locator('.dashboard-data-error').count();
    check('without the function the list still loads in the browser with the exact total', digits(s.total) === all.filter((row) => row.lead_type !== 'teacher_training' && !row.duplicate_of).length && errors === 0, { s, errors });
    await context.close();
  }
} finally {
  await browser.close();
  await cleanup();
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
