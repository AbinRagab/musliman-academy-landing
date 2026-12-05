/* global console, process, document, window */
// Browser test of teacher onboarding through the real dashboard, with synthetic
// people only: Add Teacher (account, programs and languages, weekly hours,
// review) -> teacher profile -> Scheduling rules -> matching from a learner ->
// booking -> editing the setup. Also the incomplete-setup path, a partial save
// with retry, a lost create-user response, other roles, and Arabic (RTL).
//
// LOCAL (default):
//   LOCAL_SUPABASE_URL=http://127.0.0.1:<port> LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... \
//   DASHBOARD_URL=http://127.0.0.1:5199 SCREENSHOT_DIR=../timetable-local/evidence/onboarding \
//   node scripts/test-teacher-onboarding-browser.mjs
// The dev server must use the same local stack, and `supabase functions serve` must run (create-user).
//
// The journey itself is exported (runOnboardingJourney) so a guarded staging
// runner can drive the same steps against a staging build with staging accounts.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { chromium } from 'playwright-core';
import { addDays, localClients, must, nextSunday, seedTimetableFixtures, signIn } from './timetable-local-fixtures.mjs';

// Arabic labels come from the dashboard's own dictionary.
export function arabicDictionary() {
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
  return (key) => {
    if (!arabic.has(key)) throw new Error(`No Arabic text for "${key}"`);
    return arabic.get(key);
  };
}

// ctx: { base, shots, browser, newPage(email, language) -> page, api: { asStaff(email) -> supabase client, countTeachersByEmail(email) },
//        staff: { admin, admissions, manager } emails, programs: { quran, islamic } ids and names, lead(name) -> id, sunday, stamp, check,
//        namePrefix?, emailDomain?, api.teacherIdByEmail(email); lead(name, { programId, programName, language }) }
export async function runOnboardingJourney(ctx) {
  const { base, shots, check } = ctx;
  const ar = arabicDictionary();
  const shot = (page, name, fullPage = true) => page.screenshot({ path: path.join(shots, `${name}.png`), fullPage });
  // Synthetic people only; staging runs mark them (e.g. "STG ", @example.com) so they can be locked afterwards.
  const prefix = ctx.namePrefix || '';
  const domain = ctx.emailDomain || 'demo.test';
  const person = (key) => ({ name: `${prefix}Teacher ${key.toUpperCase()} ${ctx.stamp}`, email: `${prefix ? 'stg-ob-' : ''}teacher.${key}.${ctx.stamp}@${domain}` });
  const teacherA = person('a');
  const teacherB = person('b');
  const teacherC = person('c');
  const teacherD = person('d');
  const learner = `${prefix}Learner Available ${ctx.stamp}`;
  const learner2 = `${prefix}Learner Open ${ctx.stamp}`;
  const leadId = await ctx.lead(learner);
  const lead2Id = await ctx.lead(learner2);
  const quranName = ctx.programs.quranName;
  const islamicName = ctx.programs.islamicName;
  const at = (time) => new Date(`${ctx.sunday}T${time}:00+02:00`).toISOString();
  const weeksAhead = (() => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    return Math.floor((Date.parse(`${ctx.sunday}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / (7 * 86400000));
  })();
  const toSundayWeek = async (scope, label = 'Next week') => { for (let i = 0; i < weeksAhead; i += 1) await scope.getByRole('button', { name: label }).first().click(); };
  const daySection = (scope, locale = 'en-GB') => {
    const [y, m, d] = ctx.sunday.split('-').map(Number);
    const noon = new Date(Date.UTC(y, m - 1, d, 12));
    const weekday = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'long' }).format(noon);
    const date = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(noon);
    return scope.locator(`.slot-picker__day[aria-label="${weekday} ${date}"]`);
  };
  const wizardOf = (page) => page.locator('.dashboard-modal').last();
  const sundayRow = (form) => form.locator('.weekly-windows__day').first();
  async function setWindow(form, index, from, until) {
    const row = sundayRow(form).locator('.weekly-windows__row').nth(index);
    await row.locator('input[type="time"]').nth(0).fill(from);
    await row.locator('input[type="time"]').nth(1).fill(until);
  }
  async function fillAccount(form, person, { password = 'Onboard-Temp-2026' } = {}) {
    await form.getByLabel('Full Name').fill(person.name);
    await form.getByLabel('Email Address').fill(person.email);
    await form.getByLabel('Phone / WhatsApp').fill('+201000000000');
    if (password) await form.getByLabel('Temporary Password').fill(password);
  }
  const lang = (form, program, language) => form.getByLabel(`${program} taught in ${language}`, { exact: true });
  async function openTrialWizard(page, lead) {
    await page.goto(`${base}/dashboard/admin/leads?lead=${lead}`);
    await page.getByRole('button', { name: 'Book Free Trial' }).click();
    const wizard = wizardOf(page);
    await wizard.locator('.booking-facts').first().waitFor();
    return wizard;
  }
  async function findTeachers(wizard, programName, languageCode) {
    await wizard.locator('label:has(> span:text-is("Program")) select').selectOption({ label: programName });
    await wizard.getByLabel('Teaching language').selectOption(languageCode);
    await wizard.getByRole('button', { name: 'Find teachers' }).click();
    await wizard.getByText(/Active teachers qualified for/).waitFor();
    await wizard.locator('.dashboard-loading').waitFor({ state: 'detached' }).catch(() => {});
    await wizard.locator('.eligible-teachers, .booking-empty').first().waitFor();
  }
  const confirmedNames = (wizard) => wizard.locator('.booking-step > ul.eligible-teachers .eligible-teacher strong').allTextContents();

  // -------------------------------------------------------------------------
  console.log('Add Teacher A through the normal account-creation screen (Accounts & Roles)');
  const page = await ctx.newPage(ctx.staff.admin, 'en');
  await page.goto(`${base}/dashboard/admin/accounts`);
  await page.getByRole('button', { name: 'Create Account' }).click();
  const drawer = page.locator('.account-drawer__panel');
  await drawer.getByLabel('Role').selectOption('teacher');
  check('choosing Teacher explains the full teacher setup and hides the password here',
    await drawer.getByText('Teachers also need programs, teaching languages and weekly hours').isVisible() && await drawer.getByLabel('Temporary Password').count() === 0);
  await drawer.getByLabel('Full Name').fill(teacherA.name);
  await drawer.getByLabel('Email Address').fill(teacherA.email);
  await drawer.getByLabel('Phone / WhatsApp').fill('+201000000001');
  await drawer.getByRole('button', { name: 'Continue to teacher setup' }).click();
  await page.waitForURL('**/dashboard/admin/teachers/new');
  const form = page.locator('form.teacher-setup');
  check('the onboarding form opens with the account details carried over',
    await form.getByLabel('Full Name').inputValue() === teacherA.name && await form.getByLabel('Email Address').inputValue() === teacherA.email);
  await form.getByRole('button', { name: 'Continue' }).click();
  check('the account step requires the temporary password before moving on (field marked invalid)', await form.getByText('Temporary password must be at least 8 characters.').isVisible()
    && await form.getByLabel('Temporary Password').getAttribute('aria-invalid') === 'true');
  await form.getByLabel('Temporary Password').fill('Onboard-Temp-2026');
  await form.getByRole('button', { name: 'Continue' }).click();

  await form.getByRole('checkbox', { name: quranName, exact: true }).check();
  await form.getByRole('button', { name: 'Continue' }).click();
  check('a program without a teaching language cannot be saved', await form.getByText('Choose at least one teaching language for this program, or untick it.').isVisible()
    && await form.getByRole('group', { name: `Teaching languages for ${quranName}` }).isVisible());
  await lang(form, quranName, 'Arabic').check();
  await lang(form, quranName, 'English').check();
  await form.getByRole('checkbox', { name: islamicName, exact: true }).check();
  await lang(form, islamicName, 'Arabic').check();
  const summaryLines = await form.locator('.teacher-setup__summary li').allTextContents();
  check('the summary reads per program: "Quran Reading — Arabic, English" and "Islamic Studies — Arabic"',
    summaryLines.includes(`${quranName} — Arabic, English`) && summaryLines.includes(`${islamicName} — Arabic`) && summaryLines.length === 2, summaryLines);
  await shot(page, '01-add-teacher-programs');
  await form.getByRole('button', { name: 'Continue' }).click();

  await form.getByLabel('Teacher time zone').selectOption('Africa/Cairo');
  await form.getByRole('button', { name: 'Add a Sunday window' }).click();
  await form.getByRole('button', { name: 'Add a Sunday window' }).click();
  await setWindow(form, 0, '16:00', '18:00');
  await setWindow(form, 1, '17:30', '19:00');
  check('overlapping windows are flagged before saving, beside the window, with its times marked invalid',
    await form.getByText('This window overlaps another window on the same day.').first().isVisible()
    && await form.locator('.weekly-windows__row.is-invalid .weekly-windows__problem').count() === 2
    && await form.locator('.weekly-windows__row.is-invalid input[aria-invalid="true"]').count() === 4);
  await form.getByRole('button', { name: 'Continue' }).click();
  check('overlapping windows block moving to review', await form.getByLabel('Teacher time zone').isVisible());
  await setWindow(form, 1, '21:00', '19:00');
  check('a window ending before it starts is flagged', await form.getByText('The end must be after the start.').isVisible());
  await setWindow(form, 1, '19:00', '21:00');
  check('valid split shift: no problems shown', await form.locator('.weekly-windows__problem').count() === 0 && await form.locator('[aria-invalid="true"]').count() === 0);
  await shot(page, '02-add-teacher-hours');
  await form.getByRole('button', { name: 'Continue' }).click();

  const review = await form.locator('.teacher-setup__review').textContent();
  check('review shows account, pairs, time zone and weekly hours together',
    review.includes(teacherA.name) && review.includes(teacherA.email) && review.includes(`${quranName} — Arabic, English`) && review.includes(`${islamicName} — Arabic`)
    && review.includes('Africa/Cairo') && review.includes('Sunday: 16:00–18:00, 19:00–21:00'), review);
  await form.getByRole('button', { name: /Programs and teaching languages/ }).click();
  check('going back keeps the entered values', await lang(form, quranName, 'English').isChecked() && await lang(form, islamicName, 'Arabic').isChecked()
    && !(await lang(form, islamicName, 'English').isChecked()));
  await form.getByRole('button', { name: /Review/ }).click();
  check('the normal outcome is "Create teacher and complete setup"', await form.getByRole('button', { name: 'Create teacher and complete setup' }).isEnabled());
  await shot(page, '03-add-teacher-review');
  await form.getByRole('button', { name: 'Create teacher and complete setup' }).click();
  await page.getByText('Teacher created and ready for matching').waitFor({ timeout: 30000 });
  check('Teacher A exists once (one account, one teacher record)', await ctx.api.countTeachersByEmail(teacherA.email) === 1);
  await page.getByRole('link', { name: 'Open teacher profile' }).first().click();
  await page.waitForURL(/\/dashboard\/admin\/teachers\/[0-9a-f-]{36}$/);
  const teacherAId = page.url().split('/').pop();
  const setupCard = page.locator('#availability');
  await setupCard.getByText('Ready for matching').waitFor();
  const card = await setupCard.locator('.teacher-setup__review').first().textContent();
  check('the saved profile shows the pairs, time zone and both Sunday windows',
    card.includes(`${quranName} — Arabic, English`) && card.includes(`${islamicName} — Arabic`) && card.includes('Africa/Cairo') && card.includes('16:00–18:00, 19:00–21:00'), card);
  await page.locator('.teacher-availability').screenshot({ path: path.join(shots, '04-teacher-profile-setup.png') });

  await page.goto(`${base}/dashboard/admin/timetable`);
  const readiness = page.locator('.scheduling-mode');
  await readiness.waitFor();
  const needSetup = await readiness.locator('details').first().textContent();
  check('Scheduling rules does not list Teacher A as needing setup (no second step)', !needSetup.includes(teacherA.name), needSetup);

  // -------------------------------------------------------------------------
  console.log('Matching from a learner');
  let wizard = await openTrialWizard(page, leadId);
  await wizard.getByRole('button', { name: 'Record availability' }).click();
  await wizard.getByLabel('Learner time zone').first().selectOption('Africa/Cairo');
  await wizard.getByRole('button', { name: 'Add a Sunday window' }).click();
  await setWindow(wizard, 0, '17:00', '19:00');
  await wizard.getByRole('button', { name: 'Save availability' }).click();
  await wizard.getByText('Learner availability saved.').waitFor();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await findTeachers(wizard, quranName, 'en');
  let names = await confirmedNames(wizard);
  check('Quran Reading in English: Teacher A is a confirmed match', names.includes(teacherA.name), names);
  await shot(page, '05-match-quran-english', false);
  await wizard.getByRole('button', { name: 'Back' }).last().click();
  await findTeachers(wizard, islamicName, 'en');
  names = await confirmedNames(wizard);
  const other = wizard.locator('.eligible-teachers--other');
  check('Islamic Studies in English: Teacher A is absent from confirmed matches', !names.includes(teacherA.name), names);
  check('...and is shown separately as not qualified, with what they do teach',
    (await other.textContent()).includes(teacherA.name) && (await other.textContent()).includes(`${islamicName} — Arabic`)
    && await other.locator('button').count() === 0);
  check('...and is not offered in the manual (incomplete setup) list', !((await wizard.locator('.eligible-teachers--manual').textContent().catch(() => '')) || '').includes(teacherA.name));
  await shot(page, '06-match-islamic-english', false);
  await wizard.getByRole('button', { name: 'Back' }).last().click();
  await findTeachers(wizard, quranName, 'en');
  await toSundayWeek(wizard);
  await wizard.locator('.eligible-teacher', { hasText: teacherA.name }).click();
  await wizard.locator('.slot-picker__week').waitFor();
  const starts = await daySection(wizard).locator('.slot-chip').allTextContents();
  check('every offered 30-minute start fits fully inside 17:00-18:00 Cairo', JSON.stringify(starts) === JSON.stringify(['17:00', '17:15', '17:30']), starts);
  await shot(page, '07-slots-learner-overlap', false);
  await daySection(wizard).getByRole('button', { name: '17:15' }).click();
  await wizard.getByRole('button', { name: 'Review booking' }).click();
  await wizard.getByRole('button', { name: 'Confirm booking' }).click();
  await wizard.getByText('Booking confirmed.').waitFor();
  const classId = (await wizard.getByRole('link', { name: 'Open session details' }).getAttribute('href')).split('/').pop();

  wizard = await openTrialWizard(page, lead2Id);
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await findTeachers(wizard, quranName, 'en');
  await toSundayWeek(wizard);
  await wizard.locator('.eligible-teacher', { hasText: teacherA.name }).click();
  await wizard.locator('.slot-picker__week').waitFor();
  const after = await daySection(wizard).locator('.slot-chip').allTextContents();
  check('the booked 17:15-17:45 interval disappears for the next learner',
    JSON.stringify(after) === JSON.stringify(['16:00', '16:15', '16:30', '16:45', '19:00', '19:15', '19:30', '19:45', '20:00', '20:15', '20:30']), after);
  await page.keyboard.press('Escape');
  await page.goto(`${base}/dashboard/admin/timetable?week=${ctx.sunday}&teacher=${teacherAId}`);
  await page.locator('.timetable-grid .timetable-event--active', { hasText: learner }).first().waitFor();
  check('the session appears once on the timetable', await page.locator('.timetable-grid .timetable-event--active', { hasText: learner }).count() === 1);

  // -------------------------------------------------------------------------
  console.log('Edit hours and one qualification from the teacher profile');
  await page.goto(`${base}/dashboard/admin/teachers/${teacherAId}`);
  await page.getByRole('button', { name: 'Edit teaching setup' }).click();
  const edit = page.locator('#availability form.teacher-setup');
  await lang(edit, quranName, 'English').uncheck();
  await edit.getByRole('button', { name: 'Continue' }).click();
  await sundayRow(edit).locator('.weekly-windows__row').nth(1).getByRole('button', { name: 'Remove Sunday window' }).click();
  await edit.getByRole('button', { name: 'Continue' }).click();
  const editReview = await edit.locator('.teacher-setup__review').textContent();
  check('the edit review shows the changed pair and hours', editReview.includes(`${quranName} — Arabic`) && !editReview.includes(`${quranName} — Arabic, English`)
    && editReview.includes('Sunday: 16:00–18:00') && !editReview.includes('19:00'), editReview);
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Teaching setup saved. Existing bookings were kept.').waitFor();
  wizard = await openTrialWizard(page, lead2Id);
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await findTeachers(wizard, quranName, 'en');
  names = await confirmedNames(wizard);
  check('after the edit, Quran Reading in English no longer offers Teacher A', !names.includes(teacherA.name), names);
  await wizard.getByRole('button', { name: 'Back' }).last().click();
  await findTeachers(wizard, quranName, 'ar');
  await toSundayWeek(wizard);
  await wizard.locator('.eligible-teacher', { hasText: teacherA.name }).click();
  await wizard.locator('.slot-picker__week').waitFor();
  const edited = await daySection(wizard).locator('.slot-chip').allTextContents();
  check('after the edit, the evening window is gone from a new search', JSON.stringify(edited) === JSON.stringify(['16:00', '16:15', '16:30', '16:45']), edited);
  await page.keyboard.press('Escape');
  const staffClient = await ctx.api.asStaff(ctx.staff.admin);
  const booked = await must(staffClient.from('classes').select('status, starts_at, teacher_id').eq('id', classId).single(), 'booked class');
  check('the existing appointment is intact after the edit', booked.status === 'scheduled' && booked.teacher_id === teacherAId && new Date(booked.starts_at).toISOString() === at('17:15'), booked);

  // -------------------------------------------------------------------------
  console.log('Explicit incomplete setup');
  await page.goto(`${base}/dashboard/admin/teachers/new`);
  let add = page.locator('form.teacher-setup');
  await fillAccount(add, teacherB);
  await add.getByRole('button', { name: 'Continue' }).click();
  await add.getByRole('checkbox', { name: quranName, exact: true }).check();
  await lang(add, quranName, 'Arabic').check();
  await add.getByRole('button', { name: 'Continue' }).click();
  await add.getByRole('button', { name: 'Continue' }).click();
  const incomplete = add.locator('.unconfirmed-panel');
  check('review names exactly what is missing', (await incomplete.textContent()).includes('No time zone recorded · No teaching hours recorded')
    && !(await incomplete.textContent()).includes('No program and teaching language recorded'));
  check('"Create teacher and complete setup" is not offered; saving needs the explicit choice',
    await add.getByRole('button', { name: 'Create teacher and complete setup' }).count() === 0 && await add.getByRole('button', { name: 'Save with incomplete setup' }).isDisabled());
  await incomplete.getByRole('checkbox').check();
  await shot(page, '08-incomplete-setup-review');
  await add.getByRole('button', { name: 'Save with incomplete setup' }).click();
  await page.getByText('Teacher saved with incomplete setup').waitFor({ timeout: 30000 });
  check('the result lists the missing items', (await page.locator('.teacher-setup__result').textContent()).includes('No time zone recorded · No teaching hours recorded'));
  await page.goto(`${base}/dashboard/admin/timetable`);
  await page.locator('.scheduling-mode').waitFor();
  check('Scheduling rules lists Teacher B as needing setup', (await page.locator('.scheduling-mode details').first().textContent()).includes(teacherB.name));

  // -------------------------------------------------------------------------
  console.log('Partial save, then retry onto the same teacher');
  await page.goto(`${base}/dashboard/admin/teachers/new`);
  add = page.locator('form.teacher-setup');
  await fillAccount(add, teacherC);
  await add.getByRole('button', { name: 'Continue' }).click();
  await add.getByRole('checkbox', { name: quranName, exact: true }).check();
  await lang(add, quranName, 'English').check();
  await add.getByRole('button', { name: 'Continue' }).click();
  await add.getByLabel('Teacher time zone').selectOption('Africa/Cairo');
  await add.getByRole('button', { name: 'Add a Monday window' }).click();
  await add.getByRole('button', { name: 'Continue' }).click();
  let failNext = true;
  await page.route('**/rest/v1/rpc/save_teacher_setup', (route) => (failNext ? (failNext = false, route.abort('failed')) : route.continue()));
  await add.getByRole('button', { name: 'Create teacher and complete setup' }).click();
  await page.getByText('The account was created, but the teaching setup was not saved.').waitFor({ timeout: 30000 });
  const partial = await page.locator('.unconfirmed-panel', { hasText: 'was not saved' }).textContent();
  check('after a failed setup save, the actual saved state is shown (account only)', partial.includes('no time zone') && partial.includes('no qualifications'), partial);
  await shot(page, '09-partial-save');
  await add.getByRole('button', { name: 'Retry saving setup' }).click();
  await page.getByText('Teacher created and ready for matching').waitFor({ timeout: 30000 });
  await page.unroute('**/rest/v1/rpc/save_teacher_setup');
  check('the retry saved onto the same teacher: one account and one teacher record', await ctx.api.countTeachersByEmail(teacherC.email) === 1);

  console.log('Lost create-user response, then retry');
  await page.goto(`${base}/dashboard/admin/teachers/new`);
  add = page.locator('form.teacher-setup');
  await fillAccount(add, teacherD);
  await add.getByRole('button', { name: 'Continue' }).click();
  await add.getByRole('checkbox', { name: quranName, exact: true }).check();
  await lang(add, quranName, 'Arabic').check();
  await add.getByRole('button', { name: 'Continue' }).click();
  await add.getByLabel('Teacher time zone').selectOption('Asia/Riyadh');
  await add.getByRole('button', { name: 'Add a Tuesday window' }).click();
  await add.getByRole('button', { name: 'Continue' }).click();
  let loseNext = true;
  await page.route('**/functions/v1/create-user', async (route) => {
    if (!loseNext || route.request().method() !== 'POST') return route.continue();
    loseNext = false;
    await route.fetch(); // the account IS created; the browser never sees the answer
    return route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'Bad gateway (test)' }) });
  });
  await add.getByRole('button', { name: 'Create teacher and complete setup' }).click();
  await page.getByText('Bad gateway (test)').waitFor({ timeout: 30000 });
  await add.getByRole('button', { name: 'Create teacher and complete setup' }).click();
  await page.getByText('An account with this email already exists.').waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Save setup onto this teacher' }).click();
  await page.getByText('Teacher created and ready for matching').waitFor({ timeout: 30000 });
  await page.unroute('**/functions/v1/create-user');
  check('a retry after a lost response does not create a second account or teacher', await ctx.api.countTeachersByEmail(teacherD.email) === 1);

  // -------------------------------------------------------------------------
  console.log('Other roles keep the existing account flow');
  const adminEmail = `${prefix ? 'stg-ob-' : ''}admissions.${ctx.stamp}@${domain}`;
  await page.goto(`${base}/dashboard/admin/accounts`);
  await page.getByRole('button', { name: 'Create Account' }).click();
  await drawer.getByLabel('Role').selectOption('admissions');
  await drawer.getByLabel('Full Name').fill(`${prefix}Admissions ${ctx.stamp}`);
  await drawer.getByLabel('Email Address').fill(adminEmail);
  await drawer.getByLabel('Temporary Password').fill('Onboard-Temp-2026');
  await drawer.getByRole('button', { name: 'Create Account', exact: true }).click();
  await page.getByText('Account created successfully').waitFor({ timeout: 30000 });
  const created = await must(staffClient.from('profiles').select('id, role').eq('email', adminEmail).single(), 'admissions profile');
  const teacherRows = await must(staffClient.from('teachers').select('id').eq('profile_id', created.id), 'no teacher row');
  check('a non-teacher account is still created directly, with no teacher record', created.role === 'admissions' && teacherRows.length === 0 && page.url().endsWith('/dashboard/admin/accounts'));

  const managerPage = await ctx.newPage(ctx.staff.manager, 'en');
  await managerPage.goto(`${base}/dashboard/admin/teachers/new`);
  await managerPage.waitForTimeout(1500);
  check('an academic manager cannot create accounts', await managerPage.locator('form.teacher-setup').count() === 0);
  await managerPage.goto(`${base}/dashboard/admin/teachers/${teacherAId}`);
  check('an academic manager can edit an existing teacher\'s teaching setup', await managerPage.getByRole('button', { name: 'Edit teaching setup' }).waitFor().then(() => true, () => false));
  const admissionsPage = await ctx.newPage(ctx.staff.admissions, 'en');
  await admissionsPage.goto(`${base}/dashboard/admin/teachers/${teacherAId}`);
  await admissionsPage.waitForTimeout(1500);
  check('admissions cannot open teacher setup', await admissionsPage.getByRole('button', { name: 'Edit teaching setup' }).count() === 0);

  // -------------------------------------------------------------------------
  console.log('One matching rule: the other teacher pickers and the API');
  // A: Quran Reading + Islamic Studies in Arabic only (after the edit). B: incomplete (no time zone or hours).
  // C: fully set up for Quran Reading in English only.
  const admissions = await ctx.api.asStaff(ctx.staff.admissions);
  const teacherBId = await ctx.api.teacherIdByEmail(teacherB.email);
  const teacherCId = await ctx.api.teacherIdByEmail(teacherC.email);
  const islamicLearner = `${prefix}Learner Islamic ${ctx.stamp}`;
  const leadIslamic = await ctx.lead(islamicLearner, { programId: ctx.programs.islamic, programName: islamicName, language: 'en' });
  const leadArabic = await ctx.lead(`${prefix}Learner Arabic ${ctx.stamp}`, { programId: ctx.programs.quran, programName: quranName, language: 'ar' });
  const arabicManual = `${prefix}Learner Manual ${ctx.stamp}`;
  const leadManual = await ctx.lead(arabicManual, { programId: ctx.programs.quran, programName: quranName, language: 'ar' });
  const bookTrial = (lead, teacher, program, time, key, language) => admissions.rpc('book_trial_session', {
    p_lead_id: lead, p_teacher_id: teacher, p_program_id: program, p_class_date: ctx.sunday, p_start_time: time, p_timezone: 'Africa/Cairo',
    p_duration_minutes: 30, p_meeting_link: null, p_preparation_notes: null, p_booking_key: `${key}-${ctx.stamp}`, p_teaching_language: language,
  });

  await page.goto(`${base}/dashboard/admin/leads?lead=${leadIslamic}`);
  // The lead drawer's Assignment card: Teacher.
  await page.getByRole('button', { name: 'Teacher', exact: true }).last().click();
  const assignModal = page.locator('.dashboard-modal').last();
  await assignModal.locator('.teacher-picker-card', { hasText: teacherA.name }).locator('input[type="radio"]').check();
  await assignModal.getByText('Not qualified for this program and teaching language').waitFor();
  check('dashboard: assigning a configured teacher with the wrong pair is refused before saving',
    await assignModal.getByRole('button', { name: 'Save Teacher' }).isDisabled());
  await shot(page, '13-wrong-pair-refused', false);
  await assignModal.getByRole('button', { name: 'Cancel' }).click();
  const leadAfter = await must(staffClient.from('leads').select('assigned_teacher_id').eq('id', leadIslamic).single(), 'lead');
  check('...and nothing was saved on the lead', leadAfter.assigned_teacher_id === null);

  const refused = await bookTrial(leadIslamic, teacherAId, ctx.programs.islamic, '16:00', 'api-wrong-pair', 'en');
  const savedAfterRefusal = await must(staffClient.from('classes').select('id').eq('booking_key', `api-wrong-pair-${ctx.stamp}`), 'classes');
  const trialsAfterRefusal = await must(staffClient.from('free_trials').select('id').eq('lead_id', leadIslamic), 'trials');
  check('API: booking a configured teacher with the wrong program–language pair is refused, nothing saved',
    /TEACHER_NOT_QUALIFIED/.test(refused.error?.message || '') && savedAfterRefusal.length === 0 && trialsAfterRefusal.length === 0, refused.error?.message || 'allowed');
  const matched = await bookTrial(leadArabic, teacherAId, ctx.programs.quran, '16:00', 'api-match', 'ar');
  check('API: a configured teacher with the matching pair is booked', !matched.error && Boolean(matched.data?.class_id), matched.error?.message);
  const incompleteApi = await bookTrial(leadIslamic, teacherBId, ctx.programs.islamic, '12:00', 'api-incomplete', 'en');
  check('API: an incompletely set-up teacher is still booked in preparation mode', !incompleteApi.error && Boolean(incompleteApi.data?.class_id), incompleteApi.error?.message);

  wizard = await openTrialWizard(page, leadManual);
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await findTeachers(wizard, quranName, 'ar');
  const manualCard = wizard.locator('.eligible-teacher--manual', { hasText: teacherB.name });
  check('dashboard: the incomplete teacher is offered only as a labelled manual choice', await manualCard.count() === 1
    && !(await confirmedNames(wizard)).includes(teacherB.name));
  await manualCard.click();
  await wizard.getByText('Teacher availability unconfirmed').waitFor();
  await wizard.getByLabel('Date (Africa/Cairo)').fill(ctx.sunday);
  await wizard.getByLabel('Start time (Africa/Cairo)').fill('11:00');
  await wizard.getByRole('button', { name: 'Check this time' }).click();
  await wizard.getByText('Not a confirmed free slot.').waitFor();
  await wizard.getByRole('button', { name: 'Use this time (unconfirmed)' }).click();
  await wizard.getByRole('button', { name: 'Review booking' }).click();
  await wizard.getByLabel('I have confirmed this time with the teacher.').check();
  await wizard.getByRole('button', { name: 'Confirm booking' }).click();
  await wizard.getByText('Booking confirmed.').waitFor();
  const manualClassId = (await wizard.getByRole('link', { name: 'Open session details' }).getAttribute('href')).split('/').pop();
  check('dashboard: the incomplete teacher was booked through the preparation workflow', /^[0-9a-f-]{36}$/.test(manualClassId));

  await page.goto(`${base}/dashboard/admin/sessions/${manualClassId}`);
  await page.getByRole('button', { name: 'Reassign Teacher' }).click();
  const reassign = page.locator('.dashboard-modal').last();
  await reassign.getByLabel('New teacher').selectOption(teacherCId);
  await reassign.getByText('Not qualified for this program and teaching language').waitFor();
  check('dashboard: changing the session to a configured teacher with the wrong pair is refused before saving',
    await reassign.getByRole('button', { name: 'Save' }).isDisabled());
  await reassign.getByRole('button', { name: 'Close', exact: true }).last().click();
  const reassignApi = await admissions.rpc('reassign_session_teacher', { p_class_id: manualClassId, p_teacher_id: teacherCId, p_reason: 'test' });
  const kept = await must(staffClient.from('classes').select('teacher_id').eq('id', manualClassId).single(), 'class');
  check('API: the same teacher change is refused and the session keeps its teacher',
    /TEACHER_NOT_QUALIFIED/.test(reassignApi.error?.message || '') && kept.teacher_id === teacherBId, reassignApi.error?.message || 'allowed');

  const search = await must(admissions.rpc('find_eligible_teachers', {
    p_program_id: ctx.programs.quran, p_language: 'en', p_from: `${ctx.sunday}T00:00:00+02:00`, p_to: `${addDays(ctx.sunday, 7)}T00:00:00+02:00`, p_duration_minutes: 30,
  }), 'search');
  const confirmedIds = search.teachers.map((item) => item.id);
  const otherA = search.unqualified.find((item) => item.id === teacherAId);
  check('API: after the qualification edit, Quran Reading in English no longer matches Teacher A (now listed as not qualified)',
    !confirmedIds.includes(teacherAId) && confirmedIds.includes(teacherCId) && otherA && otherA.setup_missing.length === 0);
  const stillBooked = await must(staffClient.from('classes').select('status, teacher_id').eq('id', classId).single(), 'class');
  check('API: the appointment booked before the edit is intact', stillBooked.status === 'scheduled' && stillBooked.teacher_id === teacherAId);

  // -------------------------------------------------------------------------
  console.log('Arabic (RTL): the teacher form and the matching journey');
  const arPage = await ctx.newPage(ctx.staff.admin, 'ar');
  await arPage.goto(`${base}/dashboard/admin/teachers/new`);
  await arPage.getByRole('heading', { name: ar('Add Teacher') }).waitFor();
  check('Arabic: the page is right-to-left', await arPage.evaluate(() => document.documentElement.dir) === 'rtl');
  const arForm = arPage.locator('form.teacher-setup');
  const teacherE = person('e');
  await arForm.getByLabel(ar('Full Name')).fill(teacherE.name);
  await arForm.getByLabel(ar('Email Address')).fill(teacherE.email);
  await arForm.getByLabel(ar('Temporary Password')).fill('Onboard-Temp-2026');
  await arForm.getByRole('button', { name: ar('Continue') }).click();
  // Program names are shown in the screen language (catalogue labels); the stored name stays English.
  const quranNameAr = ar(quranName);
  await arForm.getByRole('checkbox', { name: quranNameAr, exact: true }).check();
  await arForm.getByRole('checkbox', { name: ar('{{program}} taught in {{language}}').replace('{{program}}', quranNameAr).replace('{{language}}', 'العربية') }).check();
  check('Arabic: the summary uses Arabic language names', (await arForm.locator('.teacher-setup__summary li').allTextContents()).includes(`${quranNameAr} — العربية`));
  await arForm.getByRole('button', { name: ar('Continue') }).click();
  await arForm.getByLabel(ar('Teacher time zone')).selectOption('Africa/Cairo');
  await arForm.getByRole('button', { name: ar('Add a {{day}} window').replace('{{day}}', ar('Sunday')) }).click();
  await shot(arPage, '10-ar-add-teacher-hours');
  await arForm.getByRole('button', { name: ar('Continue') }).click();
  check('Arabic: the review step is translated', await arForm.getByRole('heading', { name: ar('Review') }).isVisible() && (await arForm.locator('.teacher-setup__review').textContent()).includes(ar('Sunday')));
  await shot(arPage, '11-ar-add-teacher-review');
  await arForm.getByRole('button', { name: ar('Create teacher and complete setup') }).click();
  await arPage.getByText(ar('Teacher created and ready for matching')).waitFor({ timeout: 30000 });
  check('Arabic: Teacher E created once', await ctx.api.countTeachersByEmail(teacherE.email) === 1);
  await arPage.goto(`${base}/dashboard/admin/leads?lead=${lead2Id}`);
  await arPage.getByRole('button', { name: ar('Book Free Trial') }).click();
  const arWizard = wizardOf(arPage);
  await arWizard.locator('.booking-facts').first().waitFor();
  await arWizard.getByRole('button', { name: ar('Continue') }).click();
  await arWizard.locator(`label:has(> span:text-is("${ar('Program')}")) select`).selectOption({ label: ar(islamicName) });
  await arWizard.getByLabel(ar('Teaching language')).selectOption('en');
  await arWizard.getByRole('button', { name: ar('Find teachers') }).click();
  await arWizard.locator('.eligible-teachers--other').waitFor();
  check('Arabic: a not-qualified teacher is labelled in Arabic, separate from confirmed matches',
    (await arWizard.locator('.eligible-teachers--other').textContent()).includes(teacherA.name)
    && (await arWizard.locator('.eligible-teachers--other h4').textContent()).startsWith(ar('Not qualified for {{program}} in {{language}}').split('{{program}}')[0]));
  await shot(arPage, '12-ar-matching', false);
  return { teacherAId, classId };
}

// ---------------------------------------------------------------------------
// Local runner
// ---------------------------------------------------------------------------
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve('scripts/test-teacher-onboarding-browser.mjs')) {
  const base = process.env.DASHBOARD_URL || 'http://127.0.0.1:5199';
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('DASHBOARD_URL must be a local dev server.');
  const shots = path.resolve(process.env.SCREENSHOT_DIR || '../timetable-local/evidence/onboarding');
  fs.mkdirSync(shots, { recursive: true });
  const env = localClients();
  const fixtures = await seedTimetableFixtures(env);
  // The acceptance scenario runs in preparation mode (as production and staging are).
  await must((await signIn(env, 'ops.admin@demo.test')).rpc('set_scheduling_mode', { p_mode: 'prepare', p_note: 'Onboarding browser test', p_acknowledge_open_items: false }), 'prepare');
  const programs = await must(env.service.from('programs').select('id, name').in('id', [fixtures.programs.quran, fixtures.programs.islamic]), 'programs');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let passed = 0;
  const check = (label, condition, details = '') => {
    if (!condition) throw new Error(`FAIL: ${label}${details ? ` (${typeof details === 'string' ? details : JSON.stringify(details)})` : ''}`);
    passed += 1;
    console.log(`  PASS: ${label}`);
  };
  const pages = [];
  async function newPage(email, language) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: language === 'ar' ? 'ar-EG' : 'en-GB', timezoneId: 'Africa/Cairo' });
    await context.addInitScript((lang) => window.localStorage.setItem('musliman-dashboard-language', lang), language);
    const page = await context.newPage();
    pages.push(page);
    page.setDefaultTimeout(20000);
    await page.goto(`${base}/dashboard/login`);
    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill('local-test-password-1');
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((url) => !url.pathname.endsWith('/login'));
    return page;
  }
  try {
    await runOnboardingJourney({
      base, shots, check, newPage,
      stamp: Date.now().toString(36),
      sunday: fixtures.sunday || nextSunday(),
      staff: { admin: 'ops.admin@demo.test', admissions: 'sara.admissions@demo.test', manager: 'omar.manager@demo.test' },
      programs: { quran: fixtures.programs.quran, islamic: fixtures.programs.islamic,
        quranName: programs.find((row) => row.id === fixtures.programs.quran).name, islamicName: programs.find((row) => row.id === fixtures.programs.islamic).name },
      lead: async (name, { programId = fixtures.programs.quran, programName = 'Quran Reading', language = 'en' } = {}) => (await must(env.service.from('leads').insert({
        full_name: name, whatsapp: '+201000000123', country: 'Egypt', program_id: programId, program_name: programName, source: 'website', form_type: 'free_trial',
        lead_type: 'student', status: 'new', email: `${name.replace(/[^a-z0-9]+/gi, '.').toLowerCase()}@demo.test`, teaching_language: language, timezone: 'Africa/Cairo',
      }).select('id').single(), `lead ${name}`)).id,
      api: {
        asStaff: (email) => signIn(env, email),
        teacherIdByEmail: async (email) => {
          const profile = await must(env.service.from('profiles').select('id').eq('email', email).single(), 'profile');
          return (await must(env.service.from('teachers').select('id').eq('profile_id', profile.id).single(), 'teacher')).id;
        },
        countTeachersByEmail: async (email) => {
          const profiles = await must(env.service.from('profiles').select('id').eq('email', email), 'profiles');
          if (profiles.length !== 1) return profiles.length === 0 ? 0 : -profiles.length;
          return (await must(env.service.from('teachers').select('id').eq('profile_id', profiles[0].id), 'teachers')).length;
        },
      },
    });
    console.log(`\nTeacher onboarding browser checks passed: ${passed}. Screenshots: ${shots}`);
  } catch (error) {
    for (const [index, page] of pages.entries()) await page.screenshot({ path: path.join(shots, `failure-${index}.png`), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    void addDays;
  }
}
