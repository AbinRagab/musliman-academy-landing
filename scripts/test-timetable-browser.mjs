/* global console, process, document, window */
// Browser test of the timetable and booking workflow through the real
// dashboard, against a LOCAL Supabase stack and a local dev server, with
// synthetic people only. Drives installed Chrome with playwright-core.
//
//   LOCAL_SUPABASE_URL=http://127.0.0.1:<port> LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... \
//   DASHBOARD_URL=http://127.0.0.1:5199 SCREENSHOT_DIR=../timetable-local/evidence/screens \
//   node scripts/test-timetable-browser.mjs
//
// Start the dev server with VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY set to the same local stack.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { chromium } from 'playwright-core';
import { addDays, localClients, must, seedTimetableFixtures, signIn } from './timetable-local-fixtures.mjs';

const base = process.env.DASHBOARD_URL || 'http://127.0.0.1:5199';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('DASHBOARD_URL must be a local dev server.');
const shots = path.resolve(process.env.SCREENSHOT_DIR || '../timetable-local/evidence/screens');
fs.mkdirSync(shots, { recursive: true });

// Arabic labels come from the dashboard's own dictionary.
const providerFile = 'src/dashboard/i18n/DashboardLanguageProvider.tsx';
const source = ts.createSourceFile(providerFile, fs.readFileSync(providerFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const arabic = new Map();
(function collect(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'arabic' && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
    node.initializer.properties.forEach((property) => {
      if (ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer)) arabic.set(property.name.text, property.initializer.text);
    });
  }
  ts.forEachChild(node, collect);
})(source);
const ar = (key) => {
  if (!arabic.has(key)) throw new Error(`No Arabic text for "${key}"`);
  return arabic.get(key);
};

const env = localClients();
let passed = 0;
function check(label, condition, details = '') {
  if (!condition) throw new Error(`FAIL: ${label}${details ? ` (${typeof details === 'string' ? details : JSON.stringify(details)})` : ''}`);
  passed += 1;
  console.log(`  PASS: ${label}`);
}

const fixtures = await seedTimetableFixtures(env);
const admin = await signIn(env, 'ops.admin@demo.test');

// Reruns: release earlier bookings for the two walkthrough leads.
for (const leadId of [fixtures.leads.maryam, fixtures.leads.fatima, fixtures.leads.noor]) {
  const open = await must(env.service.from('classes').select('id').eq('lead_id', leadId).in('status', ['scheduled', 'rescheduled']), 'open trials');
  for (const row of open) await must(admin.rpc('cancel_session', { p_class_id: row.id, p_kind: 'academy', p_reason: 'Reset for the browser test' }), 'reset');
  await env.service.from('learner_availability').delete().eq('lead_id', leadId);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function session(email, { language = 'en', viewport = { width: 1440, height: 1000 } } = {}) {
  const context = await browser.newContext({ viewport, locale: language === 'ar' ? 'ar-EG' : 'en-GB', timezoneId: 'Europe/London' });
  await context.addInitScript((lang) => window.localStorage.setItem('musliman-dashboard-language', lang), language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(`${base}/dashboard/login`);
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill('local-test-password-1');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  return { context, page };
}

const shot = (page, name, fullPage = false) => page.screenshot({ path: path.join(shots, `${name}.png`), fullPage });
const dialog = (page) => page.locator('.dashboard-modal').last();
// Booking shows seven days from today: how many 'Next week' clicks reach the demo Sunday.
const weeksAhead = (() => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return Math.floor((Date.parse(`${fixtures.sunday}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / (7 * 86400000));
})();
async function toDemoWeek(scope, nextLabel = 'Next week') {
  for (let i = 0; i < weeksAhead; i += 1) await scope.getByRole('button', { name: nextLabel }).first().click();
}
const daySection = (scope, locale = 'en-GB') => {
  const [y, m, d] = fixtures.sunday.split('-').map(Number);
  const noon = new Date(Date.UTC(y, m - 1, d, 12));
  const weekday = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'long' }).format(noon);
  const date = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(noon);
  return scope.locator(`.slot-picker__day[aria-label="${weekday} ${date}"]`);
};
// Active (upcoming or live) appointments; cancelled ones stay on the timetable too.
const gridEvents = (page, text) => page.locator('.timetable-grid .timetable-event--active', { hasText: text });
const cancelledEvents = (page, text) => page.locator('.timetable-grid .timetable-event--status-cancelled', { hasText: text });
const weekParam = `week=${fixtures.sunday}`;

// ---------------------------------------------------------------------------
console.log('English: CRM intake -> qualified teacher -> slot -> confirm');
const { page } = await session('sara.admissions@demo.test');
await page.goto(`${base}/dashboard/admin/leads?lead=${fixtures.leads.maryam}`);
await page.getByRole('button', { name: 'Book Free Trial' }).click();
const wizard = dialog(page);
await wizard.getByText('Maryam Siddiqui').first().waitFor();

// Learner availability recorded during intake (London, Sundays 15:00-19:00).
await wizard.getByRole('button', { name: 'Record availability' }).click();
await wizard.getByLabel('Learner time zone').selectOption('Europe/London');
await wizard.getByRole('button', { name: 'Add a Sunday window' }).click();
const sundayRow = wizard.locator('.weekly-windows__day').first();
await sundayRow.locator('input[type="time"]').nth(0).fill('15:00');
await sundayRow.locator('input[type="time"]').nth(1).fill('19:00');
await wizard.getByRole('button', { name: 'Save availability' }).click();
await wizard.getByText('Learner availability saved.').waitFor();
await wizard.getByRole('button', { name: 'Continue' }).click();

await wizard.getByRole('button', { name: 'Find teachers' }).click();
await wizard.locator('.eligible-teachers li').first().waitFor();
// Confirmed matches only (teachers set up for other programs or languages are listed separately).
const offered = await wizard.locator('.booking-step > ul.eligible-teachers .eligible-teacher strong').allTextContents();
check('Quran Reading in English: only qualified active teachers are offered', ['Amina Hassan', 'Hana Ali', 'Yusuf Karim'].every((name) => offered.includes(name))
  && !offered.includes('Bilal Saeed') && !offered.includes('Zaid Former'), offered);
check('a teacher without hours is shown as "Availability not configured" and cannot be chosen',
  await wizard.locator('.eligible-teacher', { hasText: 'Hana Ali' }).isDisabled()
  && await wizard.locator('.eligible-teacher', { hasText: 'Hana Ali' }).getByText('Availability not configured').isVisible());
await toDemoWeek(wizard);
await wizard.getByText('Next available:').first().waitFor();
await shot(page, '02-teacher-selection');

await wizard.locator('.eligible-teacher', { hasText: 'Amina Hassan' }).click();
await wizard.locator('.slot-picker__week').waitFor();
const sunday = daySection(wizard);
const sundaySlots = await sunday.locator('.slot-chip').allTextContents();
check('slots are inside teacher hours and learner availability, outside both bookings (London time)',
  JSON.stringify(sundaySlots) === JSON.stringify(['15:30', '16:30', '16:45', '17:00', '17:15', '17:30']), sundaySlots);
check('occupied times are shown without other learners\' names', (await sunday.locator('.slot-picker__busy').textContent()).includes('Teacher busy')
  && !(await sunday.locator('.slot-picker__busy').textContent()).includes('Khadija'));
await shot(page, '03-slot-picker');

await sunday.getByRole('button', { name: '15:30' }).click();
await wizard.getByRole('button', { name: 'Review booking' }).click();
const summary = await wizard.locator('.booking-times').textContent();
check('the summary shows teacher, learner and academy local times', /Teacher time.*17:30 \(Africa\/Cairo/.test(summary) && /Learner time.*15:30 \(Europe\/London/.test(summary), summary);
await shot(page, '04-booking-summary');
await wizard.getByRole('button', { name: 'Confirm booking' }).click();
await wizard.getByText('Booking confirmed.').waitFor();
const detailsHref = await wizard.getByRole('link', { name: 'Open session details' }).getAttribute('href');
const classId = detailsHref.split('/').pop();
check('the confirmation links to the existing session details', /^[0-9a-f-]{36}$/.test(classId));
await wizard.getByRole('link', { name: 'View on timetable' }).click();
await gridEvents(page, 'Maryam Siddiqui').first().waitFor();
check('lead timetable: the new trial appears once', await gridEvents(page, 'Maryam Siddiqui').count() === 1);

await page.goto(`${base}/dashboard/admin/timetable?${weekParam}`);
await gridEvents(page, 'Maryam Siddiqui').first().waitFor();
check('academy timetable: the new trial appears once', await gridEvents(page, 'Maryam Siddiqui').count() === 1);
check('it is labelled as a trial in text, with its time', (await gridEvents(page, 'Maryam Siddiqui').textContent()).includes('Trial')
  && (await gridEvents(page, 'Maryam Siddiqui').textContent()).includes('17:30–18:00'));
const sameTime = gridEvents(page, '17:00–17:30');
check('two teachers at the same time are both visible, side by side', await sameTime.count() === 2
  && (await sameTime.nth(0).boundingBox()).x !== (await sameTime.nth(1).boundingBox()).x);
await page.getByText('Times shown in Africa/Cairo').waitFor();
await page.locator('.timetable-page .dashboard-card').first().screenshot({ path: path.join(shots, '01-weekly-timetable.png') });

await page.goto(`${base}/dashboard/admin/timetable?${weekParam}&teacher=${fixtures.teachers.amina.id}`);
await gridEvents(page, 'Maryam Siddiqui').first().waitFor();
check('teacher timetable: the new trial appears once', await gridEvents(page, 'Maryam Siddiqui').count() === 1);

// ---------------------------------------------------------------------------
console.log('Reschedule with the same slot picker, then cancel');
await gridEvents(page, 'Maryam Siddiqui').click();
await page.waitForURL(`**/dashboard/admin/sessions/${classId}`);
await page.getByRole('button', { name: 'Reschedule', exact: true }).click();
const move = dialog(page);
await move.locator('.slot-picker__week').waitFor();
const moveSlots = await daySection(move).locator('.slot-chip').allTextContents();
check('the session being moved does not block itself; its own time is offered again', moveSlots.includes('15:30') && moveSlots.includes('16:30'), moveSlots);
await daySection(move).getByRole('button', { name: '16:30' }).click();
await move.getByRole('button', { name: 'Review booking' }).click();
await move.getByLabel('Reason').fill('Family asked for later');
await move.getByRole('button', { name: 'Confirm booking' }).click();
await move.getByText('Session moved. The old time is free again.').waitFor();
await move.getByRole('button', { name: 'Close', exact: true }).click();

for (const [label, query] of [['academy', ''], ['teacher', `&teacher=${fixtures.teachers.amina.id}`], ['lead', `&lead=${fixtures.leads.maryam}`]]) {
  await page.goto(`${base}/dashboard/admin/timetable?${weekParam}${query}`);
  await gridEvents(page, 'Maryam Siddiqui').first().waitFor();
  const events = gridEvents(page, 'Maryam Siddiqui');
  check(`${label} view shows the moved trial once, at 18:30 Cairo`, await events.count() === 1 && (await events.textContent()).includes('18:30–19:00'));
}
const staff = await signIn(env, 'sara.admissions@demo.test');
const free = async () => (await must(staff.rpc('find_available_slots', {
  p_teacher_id: fixtures.teachers.amina.id, p_from: `${fixtures.sunday}T00:00:00+02:00`, p_to: `${addDays(fixtures.sunday, 1)}T00:00:00+02:00`,
  p_duration_minutes: 30, p_lead_id: fixtures.leads.idris,
}), 'slots')).slots.map((slot) => new Date(slot.starts_at).toISOString());
const at = (time) => new Date(`${fixtures.sunday}T${time}:00+02:00`).toISOString();
let freeNow = await free();
check('after the move the old slot is free and the new one occupied', freeNow.includes(at('17:30')) && !freeNow.includes(at('18:30')));

await page.goto(`${base}/dashboard/admin/sessions/${classId}`);
await page.getByRole('button', { name: 'Cancel Session' }).click();
await dialog(page).getByLabel('Reason').fill('Family cancelled');
await dialog(page).getByRole('button', { name: 'Save' }).click();
await page.getByText('Session cancelled').first().waitFor();
freeNow = await free();
check('cancelling releases the slot', freeNow.includes(at('18:30')));
await page.goto(`${base}/dashboard/admin/timetable?${weekParam}&lead=${fixtures.leads.maryam}`);
await cancelledEvents(page, 'Maryam Siddiqui').first().waitFor();
check('the cancelled trial stays visible, marked cancelled, and nothing active remains', await gridEvents(page, 'Maryam Siddiqui').count() === 0
  && (await cancelledEvents(page, 'Maryam Siddiqui').first().textContent()).includes('Cancelled'));

// Book Maryam again so the final timetable screenshots show a confirmed trial.
await page.goto(`${base}/dashboard/admin/leads?lead=${fixtures.leads.maryam}`);
await page.getByRole('button', { name: 'Book Free Trial' }).click();
await dialog(page).getByRole('button', { name: 'Continue' }).click();
await dialog(page).getByRole('button', { name: 'Find teachers' }).click();
await toDemoWeek(dialog(page));
await dialog(page).locator('.eligible-teacher', { hasText: 'Amina Hassan' }).click();
await daySection(dialog(page)).getByRole('button', { name: '15:30' }).click();
await dialog(page).getByRole('button', { name: 'Review booking' }).click();
await dialog(page).getByRole('button', { name: 'Confirm booking' }).click();
await dialog(page).getByText('Booking confirmed.').waitFor();
check('the lead can be booked again after the cancellation', true);

// ---------------------------------------------------------------------------
console.log('Small screens: agenda by day');
const mobile = await session('sara.admissions@demo.test', { viewport: { width: 390, height: 844 } });
await mobile.page.goto(`${base}/dashboard/admin/timetable?${weekParam}`);
await mobile.page.locator('.timetable-agenda .timetable-event').first().waitFor();
check('the agenda is shown instead of the grid', await mobile.page.locator('.timetable-agenda').isVisible() && !(await mobile.page.locator('.timetable-grid').isVisible()));
check('no horizontal page scroll at phone width', await mobile.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
await shot(mobile.page, '06-mobile-agenda', true);

// ---------------------------------------------------------------------------
console.log('Arabic (RTL): the same flow');
const arabicSession = await session('sara.admissions@demo.test', { language: 'ar' });
const pa = arabicSession.page;
await pa.goto(`${base}/dashboard/admin/leads?lead=${fixtures.leads.fatima}`);
await pa.getByRole('button', { name: ar('Book Free Trial') }).waitFor();
check('the dashboard is right-to-left', await pa.waitForFunction(() => document.documentElement.dir === 'rtl', null, { timeout: 5000 }).then(() => true, () => false));
await pa.getByRole('button', { name: ar('Book Free Trial') }).click();
const aw = dialog(pa);
await aw.getByRole('button', { name: ar('Continue') }).click();
await aw.getByRole('button', { name: ar('Find teachers') }).click();
await toDemoWeek(aw, ar('Next week'));
await aw.locator('.eligible-teacher', { hasText: 'Yusuf Karim' }).click();
await aw.locator('.slot-picker__week').waitFor();
check('without learner availability the times are labelled unconfirmed', await aw.getByText(ar('Learner availability unconfirmed'), { exact: false }).first().isVisible());
await shot(pa, '07-arabic-slot-picker');
// Pick on the fixture Sunday: the first free time can fall before it (a run early in the
// week), and the timetable below shows the fixture week only.
await daySection(aw, 'ar-EG-u-nu-latn').locator('.slot-chip--unconfirmed').first().click();
await aw.getByRole('button', { name: ar('Review booking') }).click();
await aw.getByRole('button', { name: ar('Confirm booking') }).click();
await aw.getByText(ar('Booking confirmed.')).waitFor();
check('a trial is booked end to end in Arabic', true);
await pa.goto(`${base}/dashboard/admin/timetable?${weekParam}`);
await gridEvents(pa, 'Fatima Zahra').first().waitFor();
check('Arabic timetable shows the booking once with an Arabic type label', await gridEvents(pa, 'Fatima Zahra').count() === 1
  && (await gridEvents(pa, 'Fatima Zahra').textContent()).includes(ar('Trial')));
await pa.locator('.timetable-page .dashboard-card').first().screenshot({ path: path.join(shots, '08-arabic-timetable.png') });

// ---------------------------------------------------------------------------
console.log('Teacher record: hours, date changes and qualifications');
const manager = await session('omar.manager@demo.test');
await manager.page.goto(`${base}/dashboard/admin/teachers/${fixtures.teachers.amina.id}#availability`);
await manager.page.getByText('Ready for matching').first().waitFor();
const setupSummary = await manager.page.locator('#availability .teacher-setup__review').first().textContent();
check('the teacher record summarizes the program/language pairs, zone and weekly pattern', setupSummary.includes('Quran Reading — Arabic, English')
  && setupSummary.includes('Islamic Studies — Arabic') && setupSummary.includes('Africa/Cairo') && setupSummary.includes('Sunday: 09:00–12:00, 16:00–20:00'), setupSummary);
await manager.page.getByRole('button', { name: 'Edit teaching setup' }).click();
const setupForm = manager.page.locator('#availability form.teacher-setup');
const pairsChecked = await setupForm.locator('.teacher-language-chip input:checked').count();
await setupForm.getByRole('button', { name: 'Continue' }).click();
check('editing opens the same form with the saved pairs and weekly windows', pairsChecked === 3 && await setupForm.locator('.weekly-windows__row').count() === 6);
await manager.page.locator('#availability').screenshot({ path: path.join(shots, '05-teacher-availability.png') });
await setupForm.getByRole('button', { name: 'Cancel' }).click();

console.log('Teacher view');
const teacher = await session('amina.hassan@demo.test');
await teacher.page.goto(`${base}/dashboard/teacher/timetable?${weekParam}`);
await teacher.page.locator('.timetable-grid .timetable-event').first().waitFor();
const teacherRows = await teacher.page.locator('.timetable-grid .timetable-event').allTextContents();
check('a teacher\'s timetable shows only their own sessions', teacherRows.every((text) => text.includes('Amina Hassan')), teacherRows);

// ---------------------------------------------------------------------------
console.log('Prepare mode: readiness, manual choice for incomplete teacher data, back to enforced');
const owner = await session('ops.admin@demo.test');
await owner.page.goto(`${base}/dashboard/admin/timetable?${weekParam}`);
await owner.page.getByText('Scheduling rules: enforced').waitFor();
await owner.page.getByRole('button', { name: 'Switch back to preparation…' }).click();
await dialog(owner.page).getByRole('button', { name: 'Switch to preparation' }).click();
await owner.page.getByText('Back in preparation mode. Teacher setup, appointments and guest links are unchanged.').waitFor();
await owner.page.getByText('Teachers who still need setup').click();
const readinessText = await owner.page.locator('.scheduling-mode').textContent();
check('an administrator switches to preparation from the dashboard; readiness names the incomplete teacher and what is missing',
  readinessText.includes('Hana Ali') && readinessText.includes('No teaching hours recorded'), readinessText.slice(0, 400));
await owner.page.locator('.timetable-page .dashboard-card').first().screenshot({ path: path.join(shots, '09-scheduling-readiness.png') });

const prep = await session('sara.admissions@demo.test');
check('staff without the administrator role see no mode switch', await (async () => {
  await prep.page.goto(`${base}/dashboard/admin/timetable?${weekParam}`);
  await prep.page.getByText('Scheduling rules: preparation mode').waitFor();
  return await prep.page.getByRole('button', { name: 'Enforce the rules…' }).count() === 0;
})());
await prep.page.goto(`${base}/dashboard/admin/leads?lead=${fixtures.leads.noor}`);
await prep.page.getByRole('button', { name: 'Book Free Trial' }).click();
const pw = dialog(prep.page);
await pw.getByText('Preparation mode').first().waitFor();
await pw.getByRole('button', { name: 'Continue' }).click();
await pw.getByRole('button', { name: 'Find teachers' }).click();
await toDemoWeek(pw);
await pw.getByText('Confirmed matches').waitFor();
const manualCard = pw.locator('.eligible-teacher--manual', { hasText: 'Hana Ali' });
check('confirmed matches come first; the incomplete teacher is a labelled manual choice with what is missing',
  await pw.locator('.eligible-teachers').first().locator('.eligible-teacher', { hasText: 'Amina Hassan' }).count() === 1
  && (await manualCard.textContent()).includes('No teaching hours recorded'));
await manualCard.click();
await pw.getByText('Teacher availability unconfirmed').waitFor();
check('no time is offered as free for a teacher without hours', await pw.locator('.slot-picker__week .slot-chip').count() === 0);
await pw.getByLabel('Date (Europe/London)').fill(fixtures.sunday);
await pw.getByLabel('Start time (Europe/London)').fill('15:00');
await pw.getByRole('button', { name: 'Check this time' }).click();
await pw.getByText('Not a confirmed free slot.').waitFor();
const manualText = await pw.locator('.manual-time__result').textContent();
check('the manual time lists exactly what is unconfirmed', manualText.includes('Teacher hours not recorded') && manualText.includes('Learner availability not recorded'), manualText);
await prep.page.screenshot({ path: path.join(shots, '10-unconfirmed-availability.png') });
await pw.getByRole('button', { name: 'Use this time (unconfirmed)' }).click();
await pw.getByRole('button', { name: 'Review booking' }).click();
await pw.getByText('Booking with unconfirmed details').waitFor();
check('confirming needs an explicit acknowledgement', await pw.getByRole('button', { name: 'Confirm booking' }).isDisabled());
await prep.page.screenshot({ path: path.join(shots, '11-unconfirmed-summary.png') });
await pw.getByLabel('I have confirmed this time with the teacher.').check();
await pw.getByRole('button', { name: 'Confirm booking' }).click();
await pw.getByText('Booking confirmed.').waitFor();
check('a trial with a teacher whose hours are not recorded is booked in preparation mode', true);

await owner.page.reload();
await owner.page.getByRole('button', { name: 'Enforce the rules…' }).click();
const enforce = dialog(owner.page);
check('enforcing with open items needs the acknowledgement', await enforce.getByRole('button', { name: 'Enforce now' }).isDisabled());
await enforce.getByLabel('I understand: incomplete teachers cannot be booked until their records are complete.').check();
await enforce.getByRole('button', { name: 'Enforce now' }).click();
await owner.page.getByText('The scheduling rules are now enforced.').waitFor();
check('the administrator enforces the rules from the dashboard', true);

await browser.close();
console.log(`Browser checks passed: ${passed}. Screenshots: ${shots}`);
