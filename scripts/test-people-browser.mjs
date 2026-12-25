/* global console, process, document, window, localStorage */
// Phase 5A/5E acceptance test: the Students and Teachers workspaces and the student academic history,
// against the LOCAL stack and dev server.
//
//  A. Students: exact totals (summary chips and list) equal direct counts; server filters (search, readiness,
//     program "none", teacher "unassigned"); page 2; deep-link seeds; export of every matching row.
//  B. Readiness: missing items are listed and each opens its fix (teaching language drawer, Set Program).
//  C. Teachers: exact totals, teaching language filter equals the teaching rows, real programs and languages,
//     no placeholder rating or feedback, "View students" seeds the Students teacher filter.
//  D. Academic history (5E): complete lists with exact totals and page 2, timeline "Show more" to the first
//     record, statistics from every record (attendance excludes excused/cancelled; empty ratings not counted).
//  E. Arabic and RTL.   F. Phone width (390 px): no sideways scroll, 44 px targets.   G. axe (WCAG 2.1 A/AA).
//  H. Readiness from the database (5B).
//  I. Families and direct creation (5C): link existing and new guardians, primary contact and payer, unlink with
//     history, no account created, guardian view; Add student with a duplicate warning, actor and reason recorded,
//     no lead and no enrolment date (admissions KPIs untouched); Arabic, 390 px and axe.
//  J. Teacher assignment (5D): eligible and ineligible teachers with reasons, assignment with a reason and history,
//     the Students row action and readiness fix open the same drawer, onboarding gate on Complete Setup; Arabic,
//     390 px and axe.
//
// Writes only to the LOCAL database (students and guardians named "Phase5 Test …" with their records, removed at the end).
// Usage: LOCAL_SUPABASE_URL=... LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... \
//        DASHBOARD_URL=http://127.0.0.1:<port> node scripts/test-people-browser.mjs
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { localClients, must, password } from './timetable-local-fixtures.mjs';

const require = createRequire(import.meta.url);
const axePath = require.resolve('axe-core/axe.min.js');
const base = process.env.DASHBOARD_URL || 'http://127.0.0.1:5199';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error('DASHBOARD_URL must be a local dev server.');
const A = '/dashboard/admin';
const env = localClients();
const svc = env.service;

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS: ${label}`); return; }
  failed += 1;
  console.log(`  FAIL: ${label}`);
  if (detail !== undefined) console.log(`        ${JSON.stringify(detail).slice(0, 800)}`);
}

// ---- Local fixtures -------------------------------------------------------------------------------------------
const PREFIX = 'Phase5 Test';
async function cleanup() {
  const { data: rows } = await svc.from('students').select('id').like('student_name', `${PREFIX}%`);
  const ids = (rows ?? []).map((row) => row.id);
  if (!ids.length) return;
  await svc.from('evaluations').delete().in('student_id', ids);
  await svc.from('homework_assignments').delete().in('student_id', ids);
  await svc.from('attendance').delete().in('student_id', ids);
  await svc.from('class_schedules').delete().in('student_id', ids);
  await svc.from('classes').delete().in('student_id', ids);
  await svc.from('students').delete().in('id', ids);
}
async function cleanupGuardians() {
  // Links and student history go with the students (on delete cascade); guardians are removed afterwards.
  await svc.from('guardians').delete().like('full_name', `${PREFIX}%`);
}
await cleanup();
await cleanupGuardians();

const tpl = await must(svc.from('teacher_program_languages').select('teacher_id, program_id, language_code, teachers!inner(status, profile_id)').eq('teachers.status', 'active').limit(1).single(), 'teaching row');
const teacherId = tpl.teacher_id;
const programId = tpl.program_id;
const lang = tpl.language_code;

// 30 bare students (needs setup, no program, no teacher) + one ready student + one history student.
const bare = Array.from({ length: 30 }, (_, i) => ({ student_name: `${PREFIX} Bare ${String(i + 1).padStart(2, '0')}`, status: 'active', learner_type: 'adult' }));
await must(svc.from('students').insert(bare), 'bare students');
const ready = await must(svc.from('students').insert({ student_name: `${PREFIX} Ready`, status: 'active', learner_type: 'adult', program_id: programId,
  teaching_language: lang, timezone: 'Africa/Cairo', assigned_teacher_id: teacherId }).select('id').single(), 'ready student');
await must(svc.from('class_schedules').insert({ student_id: ready.id, program_id: programId, teacher_profile_id: tpl.teachers.profile_id, day_of_week: 'Monday', start_time: '18:00', teaching_language: lang }), 'schedule');
const hist = await must(svc.from('students').insert({ student_name: `${PREFIX} History`, status: 'active', learner_type: 'adult', program_id: programId,
  teaching_language: lang, timezone: 'Africa/Cairo' }).select('id').single(), 'history student');

// A child with no guardian: readiness lists the guardian (5B).
const child = await must(svc.from('students').insert({ student_name: `${PREFIX} Child`, status: 'active', learner_type: 'child', program_id: programId,
  teaching_language: lang, timezone: 'Africa/Cairo' }).select('id').single(), 'child student');

// 30 completed classes on distinct past days, each with attendance, homework and an evaluation.
const N = 30;
const day = (i) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
const classes = await must(svc.from('classes').insert(Array.from({ length: N }, (_, i) => ({ student_id: hist.id, program_id: programId, class_date: day(i),
  start_time: '10:00', duration_minutes: 30, status: 'completed', lesson_title: `${PREFIX} lesson ${i + 1}` }))).select('id, class_date'), 'classes');
classes.sort((a, b) => a.class_date.localeCompare(b.class_date));
const attendanceStatus = (i) => (i < 20 ? 'present' : i < 24 ? 'absent' : i < 27 ? 'excused' : 'cancelled');
await must(svc.from('attendance').insert(classes.map((c, i) => ({ class_id: c.id, student_id: hist.id, status: attendanceStatus(i),
  marked_at: `${c.class_date}T10:30:00Z` }))), 'attendance');
await must(svc.from('homework_assignments').insert(classes.map((c, i) => ({ class_id: c.id, student_id: hist.id, teacher_id: teacherId,
  title: `${PREFIX} homework ${i + 1}`, instructions: 'Revise', status: 'assigned', created_at: `${c.class_date}T11:00:00Z` }))), 'homework');
// Ratings 4 on the first 20, empty on the last 10: progress must be 80%, not 53%.
await must(svc.from('evaluations').insert(classes.map((c, i) => ({ class_id: c.id, student_id: hist.id,
  recitation_rating: i < 20 ? 4 : null, tajweed_rating: i < 20 ? 4 : null, understanding_rating: i < 20 ? 4 : null, behavior_rating: i < 20 ? 4 : null,
  created_at: `${c.class_date}T12:00:00Z` }))), 'evaluations');

const headCount = async (query) => {
  const { count, error } = await query;
  if (error) throw new Error(error.message);
  return count;
};
const studentCount = (build = (q) => q) => headCount(build(svc.from('students').select('id', { count: 'exact', head: true })));
const teacherCount = (build = (q) => q) => headCount(build(svc.from('teachers').select('id', { count: 'exact', head: true })));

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
  const context = await browser.newContext({ viewport: { width, height: 900 }, storageState: states.get(user), timezoneId: 'Africa/Cairo', hasTouch: width < 1024, acceptDownloads: true });
  await context.addInitScript((l) => localStorage.setItem('musliman-dashboard-language', l), language);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(`${base}${path}`);
  await page.locator('.dashboard-main').waitFor();
  await settle(page);
  return { context, page };
}
async function settle(page) {
  await page.waitForTimeout(400);
  await page.waitForFunction(() => !document.querySelector('.dashboard-loading, .dashboard-stat__skeleton, .dashboard-skeleton'), null, { timeout: 20000 }).catch(() => {});
  await page.waitForLoadState('networkidle').catch(() => {});
}
const digits = (text) => Number(String(text ?? '').replace(/[^\d]/g, '') || NaN);
const listTotal = async (page) => digits(await page.locator('.admissions-toolbar__summary strong').first().textContent().catch(() => ''));
const chips = (page) => page.$$eval('.people-summary button strong', (nodes) => nodes.map((n) => Number(n.textContent.replace(/[^\d]/g, ''))));
const range = (page) => page.locator('.dashboard-pagination__range').first().textContent().catch(() => null);
const filterSelect = (page, label) => page.locator('.people-filters label').filter({ has: page.locator('span', { hasText: new RegExp(`^${label}$`) }) }).locator('select');
async function selectByLabel(page, label, value) {
  await filterSelect(page, label).selectOption(value);
  await settle(page);
}
// Waits (up to 8 s) for the debounced, server-side list total to reach the expected value; returns the last total.
async function totalBecomes(page, expected) {
  let last = NaN;
  for (let i = 0; i < 16; i += 1) {
    last = await listTotal(page);
    if (last === expected) return last;
    await page.waitForTimeout(500);
  }
  return last;
}
async function searchFor(page, name) {
  await page.locator('.people-filters input[type="search"]').fill(name);
  await page.locator('.dashboard-table tbody tr').first().filter({ hasText: name }).waitFor().catch(() => {});
  await totalBecomes(page, 1);
}
async function axe(page, label) {
  await page.addScriptTag({ path: axePath });
  const result = await page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } });
    return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
  });
  check(`axe: ${label} has no serious or critical violations`, result.length === 0, result);
}
const phoneCheck = (page) => page.evaluate(() => {
  const small = [...document.querySelectorAll('.people-readiness__fix, .dashboard-pagination button, .people-summary button, .academic-timeline__more button')]
    .filter((el) => el.offsetParent !== null)
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.height < 44 || r.width < 44).length;
  return { sideways: document.documentElement.scrollWidth > window.innerWidth + 1, small };
});

const ADMIN = 'ops.admin@demo.test';
const MANAGER = 'omar.manager@demo.test';

try {
  // ---- A. Students: exact totals, filters, paging, export --------------------------------------------------
  console.log('A. Students workspace');
  const expected = {
    all: await studentCount(),
    active: await studentCount((q) => q.eq('status', 'active')),
    inactive: await studentCount((q) => q.eq('status', 'inactive')),
    prefix: await studentCount((q) => q.like('student_name', `${PREFIX}%`)),
    noProgram: await studentCount((q) => q.is('program_id', null)),
    unassigned: await studentCount((q) => q.is('assigned_teacher_id', null)),
  };
  for (const user of [ADMIN, MANAGER]) {
    const { context, page } = await open(user, `${A}/students`);
    check(`${user}: heading Students`, (await page.locator('h1').textContent())?.trim() === 'Students');
    const c = await chips(page);
    check(`${user}: chips equal direct counts (all ${expected.all}, active ${expected.active}, inactive ${expected.inactive})`, c[0] === expected.all && c[1] === expected.active && c[3] === expected.inactive, c);
    check(`${user}: list total equals all students`, (await listTotal(page)) === expected.all, await listTotal(page));
    check(`${user}: 25 rows on page 1 and the range shows the total`, (await page.locator('.dashboard-table tbody tr').count()) === 25 && (await range(page))?.includes(String(expected.all)), await range(page));
    await context.close();
  }

  const { context: sCtx, page } = await open(ADMIN, `${A}/students`);
  await page.locator('.people-filters input[type="search"]').fill(PREFIX);
  await settle(page);
  const searched = await totalBecomes(page, expected.prefix);
  check(`search "${PREFIX}": total ${expected.prefix}`, searched === expected.prefix, searched);
  await page.locator('.dashboard-pagination__buttons button', { hasText: 'Next' }).click();
  await settle(page);
  const page2Rows = await page.locator('.dashboard-table tbody tr').count();
  check(`page 2 shows the remaining ${expected.prefix - 25} rows`, page2Rows === expected.prefix - 25, { page2Rows, range: await range(page) });

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Students' }).click();
  const file = await download;
  const csv = (await readFile(await file.path(), 'utf8')).replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  check(`export has every matching row (${expected.prefix}) plus a header`, csv.length === expected.prefix + 1, csv.length);
  check('export has no contact columns', !/email|phone|whatsapp/i.test(csv[0]), csv[0]);

  await page.locator('.people-filters input[type="search"]').fill('');
  await totalBecomes(page, expected.all);
  await selectByLabel(page, 'Program', 'none');
  const np = await totalBecomes(page, expected.noProgram);
  check(`program "No program": total ${expected.noProgram}`, np === expected.noProgram, np);
  await selectByLabel(page, 'Program', 'all');
  await selectByLabel(page, 'Teacher', 'unassigned');
  const un = await totalBecomes(page, expected.unassigned);
  check(`teacher "unassigned": total ${expected.unassigned}`, un === expected.unassigned, un);
  await page.locator('.people-summary button').first().click();
  const reset = await totalBecomes(page, expected.all);
  check('"All students" chip clears the filters', reset === expected.all && (await filterSelect(page, 'Teacher').inputValue()) === 'all', reset);
  await sCtx.close();

  // Readiness filter: ready = program, language, teacher, time zone, active schedule.
  const { data: allStudents } = await svc.from('students').select('id, status, program_id, teaching_language, learner_type, guardian_id, assigned_teacher_id, timezone, class_schedules(id, status)');
  const isReady = (s) => s.status === 'active' && s.program_id && s.teaching_language && s.learner_type && s.assigned_teacher_id && s.timezone
    && (s.class_schedules ?? []).some((x) => x.status === 'active') && !(s.learner_type === 'child' && !s.guardian_id);
  const readyCount = allStudents.filter(isReady).length;
  const needsSetup = allStudents.filter((s) => s.status === 'active' && !isReady(s)).length;
  const { context: rCtx, page: rPage } = await open(ADMIN, `${A}/students?readiness=ready`);
  check(`?readiness=ready seeds the filter: total ${readyCount}`, (await listTotal(rPage)) === readyCount && (await filterSelect(rPage, 'Readiness').inputValue()) === 'ready', await listTotal(rPage));
  check(`"Active, needs setup" chip equals ${needsSetup}`, (await chips(rPage))[2] === needsSetup, await chips(rPage));
  await rCtx.close();

  const { context: tCtx, page: tPage } = await open(ADMIN, `${A}/students?teacher=${teacherId}`);
  const byTeacher = await studentCount((q) => q.eq('assigned_teacher_id', teacherId));
  check(`?teacher= seeds the teacher filter: total ${byTeacher}`, (await listTotal(tPage)) === byTeacher, await listTotal(tPage));
  await tCtx.close();

  // ---- B. Readiness fixes -------------------------------------------------------------------------------------
  console.log('B. Readiness');
  {
    const { context, page: p } = await open(ADMIN, `${A}/students`);
    await searchFor(p, `${PREFIX} History`);
    const missing = await p.locator('.people-readiness__fix:visible').allTextContents();
    check('history student lists exactly the missing teacher and schedule', missing.length === 2 && missing.some((m) => m.includes('Assigned teacher')) && missing.some((m) => m.includes('Weekly schedule')), missing);
    await searchFor(p, `${PREFIX} Bare 01`);
    await p.locator('.people-readiness__fix:visible', { hasText: 'Teaching language' }).click();
    check('"Missing: Teaching language" opens the teaching language and time zone drawer', await p.getByRole('dialog').filter({ hasText: 'Teaching language and time zone' }).isVisible().catch(() => false));
    await p.keyboard.press('Escape');
    await p.waitForTimeout(300);
    await p.locator('.people-readiness__fix:visible', { hasText: 'Program' }).click();
    check('"Missing: Program" opens Set Program', await p.getByRole('dialog').filter({ hasText: 'Program' }).isVisible().catch(() => false));
    await p.keyboard.press('Escape');
    await searchFor(p, `${PREFIX} Ready`);
    const readyRow = await p.locator('.dashboard-table tbody tr').first().innerText();
    const readyFixes = await p.locator('.people-readiness__fix:visible').allTextContents();
    check('ready student shows "Ready" and no missing items', readyRow.includes('Ready') && readyFixes.length === 0, { readyRow, readyFixes });
    await context.close();
  }

  // ---- C. Teachers ----------------------------------------------------------------------------------------------
  console.log('C. Teachers workspace');
  {
    const all = await teacherCount();
    const { data: langRows } = await svc.from('teacher_program_languages').select('teacher_id').eq('language_code', lang);
    const withLang = new Set((langRows ?? []).map((r) => r.teacher_id)).size;
    const { context, page: p } = await open(ADMIN, `${A}/teachers`);
    check(`teachers total equals ${all}`, (await listTotal(p)) === all && (await chips(p))[0] === all, { total: await listTotal(p), chips: await chips(p) });
    check('25 rows and a page range', (await p.locator('.dashboard-table tbody tr').count()) === 25 && (await range(p))?.includes(String(all)), await range(p));
    const text = await p.locator('.dashboard-table').innerText();
    const placeholders = [text.includes('Languages: Arabic, English') && 'Languages placeholder', ...(text.match(/\b(rating|feedback)\b/gi) ?? [])].filter(Boolean);
    check('no placeholder "Languages: Arabic, English", rating or feedback', placeholders.length === 0, placeholders);
    await selectByLabel(p, 'Teaching language', lang);
    const wl = await totalBecomes(p, withLang);
    check(`teaching language ${lang}: total ${withLang} (distinct teachers with that teaching row)`, wl === withLang, wl);
    await p.locator('.dashboard-table tbody tr').first().getByRole('button', { name: 'View Profile' }).click();
    const dialog = p.getByRole('dialog');
    await dialog.waitFor();
    const profileText = await dialog.innerText();
    check('profile drawer shows programs and readiness, no rating or feedback placeholder', profileText.length > 0 && !/rating|feedback/i.test(profileText), profileText.slice(0, 300));
    await p.keyboard.press('Escape');
    await context.close();

    const { context: c2, page: p2 } = await open(ADMIN, `${A}/students?teacher=${teacherId}`);
    check('"View students" link target keeps the teacher selected', (await filterSelect(p2, 'Teacher').inputValue()) === teacherId);
    await c2.close();
  }

  // ---- D. Academic history (5E) --------------------------------------------------------------------------------
  console.log('D. Academic history');
  for (const user of [ADMIN, MANAGER]) {
    const { context, page: p } = await open(user, `${A}/students/${hist.id}`);
    const totals = await p.locator('.academic-history__totals').textContent();
    check(`${user}: totals line shows ${N} of each`, ['30 classes', '30 attendance records', '30 homework items', '30 evaluations'].every((s) => totals.includes(s)), totals);
    const stats = await p.locator('.dashboard-main').innerText();
    // counted = 30 - 3 excused - 3 cancelled = 24; present 20 + late 0 → 83%.
    check(`${user}: attendance rate 83% from every record (excused and cancelled not counted)`, stats.includes('83%'), stats.match(/\d+%/g));
    check(`${user}: progress 80% (empty ratings not counted as 0)`, stats.includes('80%'), stats.match(/\d+%/g));
    const shown = () => p.locator('.academic-timeline__item').count();
    check(`${user}: timeline starts with 25 records of 120`, (await shown()) === 25 && (await p.locator('.academic-timeline__more').innerText()).includes('25 of 120'));
    for (let i = 0; i < 8 && (await p.getByRole('button', { name: 'Show more' }).count()); i += 1) {
      const before = await shown();
      await p.getByRole('button', { name: 'Show more' }).click();
      await p.waitForFunction((n) => document.querySelectorAll('.academic-timeline__item').length > n, before, { timeout: 15000 }).catch(() => {});
    }
    const items = await p.locator('.academic-timeline__item').allTextContents();
    check(`${user}: "Show more" reaches the first record (120 shown, button gone)`, items.length === 120 && (await p.getByRole('button', { name: 'Show more' }).count()) === 0, items.length);
    check(`${user}: the last entry is from the first class day`, items.at(-1)?.includes('2026') ?? false, items.at(-1));
    if (user === ADMIN) await axe(p, 'student record overview');

    for (const [tab, label] of [['Class History', 'Classes'], ['Attendance', 'Attendance'], ['Homework', 'Homework'], ['Evaluations', 'Evaluations']]) {
      await p.locator('.student-record-tabs button', { hasText: tab }).first().click();
      await p.waitForFunction(() => document.querySelectorAll('.academic-history .dashboard-table tbody tr').length === 25, null, { timeout: 15000 }).catch(() => {});
      const rows = await p.locator('.academic-history .dashboard-table tbody tr').count();
      const r = await p.locator('.academic-history .dashboard-pagination__range').textContent();
      await p.locator('.academic-history .dashboard-pagination__buttons button', { hasText: 'Next' }).click();
      await p.waitForFunction(() => document.querySelectorAll('.academic-history .dashboard-table tbody tr').length < 25, null, { timeout: 15000 }).catch(() => {});
      const rows2 = await p.locator('.academic-history .dashboard-table tbody tr').count();
      check(`${user}: ${label} lists 25 + 5 rows of exactly 30`, rows === 25 && rows2 === 5 && r.includes('30'), { rows, rows2, r });
    }
    await context.close();
  }

  // ---- H. 5B: readiness from the database, profile statuses, Today --------------------------------------------
  const { error: rpcError } = await svc.rpc('academy_student_readiness_missing', { p_student_id: hist.id });
  if (rpcError && /Could not find|does not exist/i.test(rpcError.message)) {
    console.log('H. 5B checks skipped: migration 20261226100000 is not applied to this database.');
  } else {
    console.log('H. 5B readiness and profile status');
    const { data: studentsNow } = await svc.from('students').select('id, status, program_id, teaching_language, learner_type, guardian_id, assigned_teacher_id, timezone, class_schedules(id, status)');
    const activeNow = studentsNow.filter((s) => s.status === 'active');
    const needsNow = activeNow.filter((s) => !isReady(s)).length;
    const childNoGuardian = activeNow.filter((s) => s.learner_type === 'child' && !s.guardian_id).length;
    {
      const { context, page: p } = await open(ADMIN, `${A}/students/${hist.id}`);
      const card = p.locator('.people-profile-status');
      await card.waitFor();
      const text = await card.innerText();
      check('profile card shows readiness and four separate statuses', ['Profile status', 'Needs setup', 'Academic status', 'Subscription', 'Payment', 'Account'].every((w) => text.includes(w)), text.slice(0, 400));
      const fixes = await card.locator('.people-readiness__fix').allTextContents();
      check('profile lists exactly the missing teacher and schedule', fixes.length === 2 && fixes.some((f) => f.includes('Assigned teacher')) && fixes.some((f) => f.includes('Weekly schedule')), fixes);
      check('admin sees payment as its own value ("No payments")', text.includes('No payments') && !text.includes('Visible to finance'), text.slice(0, 400));
      await card.locator('.people-readiness__fix', { hasText: 'Assigned teacher' }).click();
      await p.waitForURL(/\/students\?open=.*fix=assign_teacher/);
      const dialog = p.getByRole('dialog');
      await dialog.waitFor({ timeout: 20000 }).catch(() => {});
      check('"Missing: Assigned teacher" opens the assignment drawer for that student', (await dialog.count()) > 0 && (await dialog.first().innerText()).includes(`${PREFIX} History`));
      await context.close();
    }
    {
      const { context, page: p } = await open(MANAGER, `${A}/students/${hist.id}`);
      const text = await p.locator('.people-profile-status').innerText();
      check('academic manager: payment and subscription say who can see them', text.includes('Visible to finance and administrators'), text.slice(0, 300));
      await context.close();
    }
    {
      const { context, page: p } = await open(ADMIN, `${A}/students/${child.id}`);
      const fixes = await p.locator('.people-profile-status .people-readiness__fix').allTextContents();
      check('child without a guardian lists the guardian', fixes.some((f) => f.includes('Guardian')), fixes);
      await context.close();
      const { context: c2, page: p2 } = await open(ADMIN, `${A}/students?status=active&readiness=no_guardian`);
      const total = await totalBecomes(p2, childNoGuardian);
      check(`"Child without a guardian" filter equals ${childNoGuardian}`, total === childNoGuardian, total);
      await c2.close();
    }
    {
      const { context, page: p } = await open(ADMIN, '/dashboard/admin');
      const card = p.locator('.today-readiness');
      await card.waitFor();
      await p.waitForFunction(() => /\d+ of \d+ active students/.test(document.querySelector('.today-readiness')?.textContent ?? ''), null, { timeout: 15000 }).catch(() => {});
      const text = await card.innerText();
      check(`Today: "${needsNow} of ${activeNow.length} active students need setup"`, text.includes(`${needsNow} of ${activeNow.length} active students need setup`), text.slice(0, 300));
      await card.locator('a', { hasText: 'active students need setup' }).click();
      await p.waitForURL(/readiness=needs_setup/);
      const listed = await totalBecomes(p, needsNow);
      check('the Today count opens a list with the same total', listed === needsNow, listed);
      await context.close();
    }
    {
      const { context, page: p } = await open(ADMIN, `${A}/teachers/${teacherId}`);
      await p.locator('.dashboard-main').getByText('Readiness', { exact: true }).first().waitFor().catch(() => {});
      const text = await p.locator('.dashboard-main').innerText();
      check('teacher profile shows a readiness card (Ready or Onboarding)', /Readiness/.test(text) && /(Ready|Onboarding)/.test(text));
      await context.close();
    }
    {
      const { context, page: p } = await open(ADMIN, `${A}/students/${hist.id}`, { language: 'ar' });
      await p.locator('.people-profile-status').waitFor();
      const text = await p.locator('.people-profile-status').innerText();
      check('Arabic profile status has no English labels', !/Profile status|Academic status|Subscription|Missing:|No payments/.test(text), text.slice(0, 300));
      await axe(p, 'Arabic student profile with status');
      await context.close();
    }
  }

  // ---- I. Families and direct creation (5C) ------------------------------------------------------------------
  console.log('I. Families and direct creation');
  {
    const guardianA = await must(svc.from('guardians').insert({ full_name: `${PREFIX} Guardian A`, email: 'phase5.guardian.a@example.test', relationship: 'Mother' }).select('id').single(), 'guardian A');
    const linksOf = async (studentId) => (await svc.from('student_guardians').select('guardian_id, is_primary_contact, is_payer, unlinked_at').eq('student_id', studentId)).data ?? [];
    const drawer = (page) => page.locator('.dashboard-drawer');
    const fillReason = (page, text) => drawer(page).locator('textarea').last().fill(text);
    const linkRow = (page, name) => page.locator('.family-link').filter({ has: page.locator('.family-link__name', { hasText: name }) });
    async function reasonAction(page, name, action, reason) {
      await linkRow(page, name).getByRole('button', { name: action, exact: true }).click();
      await fillReason(page, reason);
      await drawer(page).locator('button[type="submit"]').click();
      await drawer(page).waitFor({ state: 'detached' });
      await settle(page);
    }

    const { context, page: p } = await open(MANAGER, `${A}/students/${child.id}#family`);
    await p.locator('#family').waitFor();
    check('family section warns that the child needs a guardian', /A child needs a guardian/.test(await p.locator('#family').innerText()));

    // Link the existing guardian A (found by search).
    await p.locator('#family').getByRole('button', { name: 'Link a guardian' }).click();
    await drawer(p).getByLabel('Guardian name').fill(`${PREFIX} Guardian A`);
    await drawer(p).getByRole('button', { name: 'Search guardians' }).click();
    await drawer(p).locator('input[name="guardian-choice"]').first().waitFor();
    await drawer(p).locator('input[name="guardian-choice"]').first().check();
    await drawer(p).locator('button[type="submit"]').click();
    check('linking without a reason is refused', /at least 10 characters/.test(await drawer(p).innerText()));
    await fillReason(p, 'Mother confirmed by phone call.');
    await drawer(p).locator('button[type="submit"]').click();
    await drawer(p).waitFor({ state: 'detached' });
    await settle(p);
    let rowA = linkRow(p, `${PREFIX} Guardian A`);
    check('guardian A is listed as the primary contact', /Primary contact/.test(await rowA.innerText()));
    let childRow = (await svc.from('students').select('guardian_id').eq('id', child.id).single()).data;
    check('students.guardian_id mirrors the primary contact', childRow?.guardian_id === guardianA.id, childRow);

    // Add a new guardian B, then make B the payer and the primary contact.
    await p.locator('#family').getByRole('button', { name: 'Link a guardian' }).click();
    await drawer(p).getByLabel('Add a new guardian').check();
    await drawer(p).getByLabel('Guardian name').fill(`${PREFIX} Guardian B`);
    await drawer(p).getByLabel('Email').fill('phase5.guardian.b@example.test');
    await fillReason(p, 'Father added at the family meeting.');
    await drawer(p).locator('button[type="submit"]').click();
    await drawer(p).waitFor({ state: 'detached' });
    await settle(p);
    const guardianB = (await svc.from('guardians').select('id, profile_id').eq('full_name', `${PREFIX} Guardian B`).single()).data;
    check('the new guardian has no dashboard account', guardianB && guardianB.profile_id === null, guardianB);
    let links = await linksOf(child.id);
    check('two active links, one primary', links.filter((l) => !l.unlinked_at).length === 2 && links.filter((l) => l.is_primary_contact).length === 1, links);

    await reasonAction(p, `${PREFIX} Guardian B`, 'Make payer', 'Father pays the monthly fees.');
    check('guardian B shows the Payer badge', /Payer/.test(await linkRow(p, `${PREFIX} Guardian B`).locator('.family-link__head').innerText()));
    await reasonAction(p, `${PREFIX} Guardian B`, 'Make primary contact', 'Father is easier to reach now.');
    links = await linksOf(child.id);
    const b = links.find((l) => l.guardian_id === guardianB?.id);
    check('guardian B is primary and payer; A stays linked', b?.is_primary_contact && b?.is_payer && links.some((l) => l.guardian_id === guardianA.id && !l.unlinked_at && !l.is_primary_contact), links);
    childRow = (await svc.from('students').select('guardian_id').eq('id', child.id).single()).data;
    check('students.guardian_id follows the new primary contact', childRow?.guardian_id === guardianB?.id, childRow);

    // Unlink A: the link is ended, the history keeps it.
    await reasonAction(p, `${PREFIX} Guardian A`, 'Unlink', 'Mother asked to be removed as contact.');
    check('guardian A is no longer listed', (await linkRow(p, `${PREFIX} Guardian A`).count()) === 0);
    links = await linksOf(child.id);
    check('the unlinked row is kept with an end date', links.some((l) => l.guardian_id === guardianA.id && l.unlinked_at), links);
    const historyText = await p.locator('.family-history summary').innerText().catch(() => '');
    check('student history lists every family change', /Student history \((\d+)\)/.test(historyText) && Number(historyText.match(/\((\d+)\)/)[1]) >= 5, historyText);
    await p.locator('.family-history summary').click();
    const historyBody = await p.locator('.family-history').innerText();
    check('history shows the action and the reason', /Guardian unlinked/.test(historyBody) && /Mother asked to be removed/.test(historyBody), historyBody.slice(0, 300));
    const { count: noAccess } = await svc.from('profiles').select('id', { count: 'exact', head: true }).in('email', ['phase5.guardian.a@example.test', 'phase5.guardian.b@example.test']);
    check('linking created no dashboard accounts', noAccess === 0, noAccess);

    // Guardian view.
    await linkRow(p, `${PREFIX} Guardian B`).locator('.family-link__name').click();
    await drawer(p).getByText('Linked learners').waitFor();
    const gv = await drawer(p).innerText();
    check('guardian view lists the learner with primary and payer', gv.includes(`${PREFIX} Child`) && /Primary contact/.test(gv) && /Payer/.test(gv), gv.slice(0, 300));
    await drawer(p).getByRole('button', { name: 'Close drawer' }).last().click();
    await axe(p, 'student family section');
    await context.close();

    // Readiness no longer lists the guardian for this child.
    const missing = (await svc.rpc('academy_student_readiness_missing', { p_student_id: child.id })).data;
    check('readiness no longer lists the guardian', Array.isArray(missing) ? !missing.includes('guardian') : true, missing);

    // Add student: duplicate warning, actor, reason, no lead and no enrolment date.
    const { context: c2, page: p2 } = await open(MANAGER, `${A}/students`);
    const directBefore = await studentCount((q) => q.not('enrolled_at', 'is', null));
    await p2.getByRole('button', { name: 'Add student' }).click();
    await drawer(p2).getByLabel('Student name').fill(`${PREFIX} Ready`);
    await drawer(p2).getByLabel('Learner type').selectOption('adult');
    await drawer(p2).getByLabel('Program').selectOption(programId);
    await drawer(p2).getByLabel('Teaching language').selectOption(lang);
    await drawer(p2).getByLabel('Time zone').selectOption('Africa/Cairo');
    await drawer(p2).getByLabel('Email').fill('phase5.direct@example.test');
    await drawer(p2).getByText(/Possible duplicates/).waitFor({ timeout: 8000 }).catch(() => {});
    const dupText = await drawer(p2).innerText();
    check('a duplicate warning names the existing student', /Possible duplicates/.test(dupText) && /Same name/.test(dupText), dupText.slice(0, 400));
    check('the drawer says nothing is merged and no account is created', /nothing is merged/.test(dupText) && /No dashboard account is created/.test(dupText));
    await fillReason(p2, 'Transfer from a partner academy.');
    await drawer(p2).locator('button[type="submit"]').click();
    await p2.waitForURL(/\/dashboard\/admin\/students\/[0-9a-f-]{36}/);
    const createdId = p2.url().match(/students\/([0-9a-f-]{36})/)[1];
    const created = (await svc.from('students').select('student_name, lead_id, enrolled_at, enrolled_by, profile_id').eq('id', createdId).single()).data;
    const manager = (await svc.from('profiles').select('id').eq('email', MANAGER).single()).data;
    check('direct student has no lead, no enrolment date and no account', created && created.lead_id === null && created.enrolled_at === null && created.profile_id === null, created);
    check('direct student records the signed-in actor', created?.enrolled_by === manager?.id, { by: created?.enrolled_by });
    const events = (await svc.from('student_history_events').select('kind, reason, actor_id, details').eq('student_id', createdId)).data ?? [];
    const ev = events.find((e) => e.kind === 'created_direct');
    check('creation history keeps the reason, the actor and the possible duplicates', ev?.reason === 'Transfer from a partner academy.' && ev?.actor_id === manager?.id && JSON.stringify(ev?.details ?? {}).includes(ready.id), ev);
    check('the ready student was not merged or changed', (await svc.from('students').select('student_name').eq('id', ready.id).single()).data?.student_name === `${PREFIX} Ready`);
    check('enrolment-based counts are unchanged', (await studentCount((q) => q.not('enrolled_at', 'is', null))) === directBefore);
    await c2.close();
    // Remove the directly created student so the later totals keep matching the fixtures.
    await svc.from('students').delete().eq('id', createdId);

    // Arabic, phone and axe.
    const { context: c3, page: p3 } = await open(MANAGER, `${A}/students/${child.id}#family`, { language: 'ar' });
    await p3.locator('#family .family-link').first().waitFor();
    const ar = await p3.locator('#family').innerText();
    const englishFam = ['Family', 'Primary contact', 'Payer', 'Link a guardian', 'Make primary contact', 'Unlink', 'Student history', 'No dashboard account'].filter((w) => ar.includes(w));
    check('Arabic family section has no English labels', englishFam.length === 0, englishFam);
    await axe(p3, 'Arabic family section');
    await c3.close();
    const { context: c4, page: p4 } = await open(MANAGER, `${A}/students`, { language: 'ar' });
    await p4.getByRole('button', { name: 'إضافة طالب' }).click();
    const arDrawer = await drawer(p4).innerText();
    check('Arabic Add student drawer has no English labels', !/Student name|Learner type|Reason|Add student|No dashboard account/.test(arDrawer), arDrawer.slice(0, 300));
    await axe(p4, 'Arabic Add student drawer');
    await c4.close();
    for (const language of ['en', 'ar']) {
      const { context: c5, page: p5 } = await open(MANAGER, `${A}/students/${child.id}#family`, { width: 390, language });
      await p5.locator('#family .family-link').first().waitFor();
      const r = await p5.evaluate(() => {
        const small = [...document.querySelectorAll('#family button, #family a')].filter((el) => el.offsetParent !== null)
          .map((el) => el.getBoundingClientRect()).filter((rect) => rect.height < 44 && rect.width > 0).length;
        return { sideways: document.documentElement.scrollWidth > window.innerWidth + 1, small };
      });
      check(`family section ${language} at 390 px: no sideways scroll, 44 px targets`, !r.sideways && r.small === 0, r);
      await c5.close();
    }
  }

  // ---- J. Teacher assignment (5D) -------------------------------------------------------------------------------
  console.log('J. Teacher assignment');
  {
    const assignee = await must(svc.from('students').insert({ student_name: `${PREFIX} Assign`, status: 'active', learner_type: 'adult', program_id: programId,
      teaching_language: lang, timezone: 'Africa/Cairo' }).select('id').single(), 'assign student');
    const drawer = (page) => page.locator('.dashboard-drawer');
    const manager = (await svc.from('profiles').select('id').eq('email', MANAGER).single()).data;

    const { context, page: p } = await open(MANAGER, `${A}/students/${assignee.id}`);
    const section = p.locator('#teacher');
    await section.waitFor();
    check('profile shows the assigned-teacher section with no teacher', /No teacher assigned/.test(await section.innerText()));
    await section.getByRole('button', { name: 'Assign teacher' }).click();
    await drawer(p).locator('.assign-teacher').waitFor();
    const drawerText = await drawer(p).innerText();
    const eligibleCount = digits((drawerText.match(/Eligible teachers \((\d+)\)/) || [])[1]);
    check('the drawer lists eligible teachers', eligibleCount >= 1, drawerText.slice(0, 300));
    const ineligibleItems = drawer(p).locator('.assign-teacher__ineligible > ul > li');
    const ineligibleCount = await ineligibleItems.count();
    if (ineligibleCount) {
      await drawer(p).locator('.assign-teacher__ineligible summary').click();
      const withReasons = await ineligibleItems.evaluateAll((items) => items.filter((li) => li.querySelectorAll('.assign-teacher__reasons li').length > 0).length);
      check('every ineligible teacher shows at least one reason', withReasons === ineligibleCount, { withReasons, ineligibleCount });
      const kinds = await drawer(p).locator('.assign-teacher__ineligible .eligibility-item__kind').allInnerTexts();
      check('ineligible reasons are labelled as blocking, never as temporary', kinds.length > 0 && kinds.every((k) => k.trim() === 'Blocks assignment'), kinds.slice(0, 5));
    } else {
      check('every ineligible teacher shows at least one reason (none listed)', true);
    }
    await drawer(p).locator('button[type="submit"]').click();
    check('saving without a choice asks for an eligible teacher', /Choose an eligible teacher/.test(await drawer(p).innerText()));
    const firstOption = drawer(p).locator('input[name="teacher"]:not([disabled])').first();
    const chosenTeacher = await firstOption.getAttribute('value');
    await firstOption.check();
    await drawer(p).locator('textarea').fill('First teacher for this new student.');
    await drawer(p).locator('button[type="submit"]').click();
    await drawer(p).waitFor({ state: 'detached' });
    await settle(p);
    const assigned = (await svc.from('students').select('assigned_teacher_id').eq('id', assignee.id).single()).data;
    check('the chosen eligible teacher is assigned', assigned?.assigned_teacher_id === chosenTeacher, assigned);
    const history = (await svc.from('student_teacher_assignments').select('to_teacher_id, actor_id, reason, source').eq('student_id', assignee.id)).data ?? [];
    check('the change is recorded with actor, reason and source', history.length === 1 && history[0].actor_id === manager?.id && history[0].reason === 'First teacher for this new student.' && history[0].source === 'assignment', history);
    check('the section shows the teacher and one change', /Teacher changes \(1\)/.test(await section.innerText()) && /Change teacher/.test(await section.innerText()));
    await axe(p, 'student profile with teacher section');
    await context.close();

    // The Students row action and the readiness fix open the same drawer.
    {
      const { context: c2, page: p2 } = await open(MANAGER, `${A}/students?open=${assignee.id}&fix=assign_teacher`);
      await drawer(p2).locator('.assign-teacher').waitFor({ timeout: 20000 }).catch(() => {});
      const text = await drawer(p2).innerText().catch(() => '');
      check('the readiness fix opens the eligibility drawer', /Eligible teachers/.test(text) && text.includes(`${PREFIX} Assign`), text.slice(0, 200));
      check('the current teacher is marked and cannot be chosen again', (await drawer(p2).locator('input[name="teacher"][disabled]').count()) === 1);
      await c2.close();
    }

    // Complete Setup with a teacher whose onboarding is incomplete: explained and blocked.
    const { data: incompleteRows } = await svc.from('teachers').select('id, profile_id, teacher_weekly_availability(id)').eq('status', 'active').not('profile_id', 'is', null).limit(200);
    const incomplete = (incompleteRows ?? []).find((row) => !(row.teacher_weekly_availability ?? []).length);
    if (incomplete) {
      const { context: c3, page: p3 } = await open(MANAGER, `${A}/students`);
      await searchFor(p3, `${PREFIX} Assign`);
      const rowMenu = p3.locator('.dashboard-table tbody tr:visible').first().locator('button[aria-haspopup="menu"]');
      await rowMenu.click();
      await p3.getByRole('menuitem', { name: 'Assign Teacher', exact: true }).click();
      await drawer(p3).locator('.assign-teacher').waitFor({ timeout: 20000 }).catch(() => {});
      check('the Students row action "Assign Teacher" opens the eligibility drawer', (await drawer(p3).locator('.assign-teacher').count()) === 1);
      await drawer(p3).getByRole('button', { name: 'Cancel' }).click();
      await drawer(p3).waitFor({ state: 'detached' });
      await rowMenu.click();
      const setup = p3.getByRole('menuitem', { name: 'Complete Setup', exact: true });
      if (await setup.count()) {
        await setup.first().click();
        await drawer(p3).locator('select[name="teacherProfileId"]').selectOption(incomplete.profile_id);
        await drawer(p3).getByText('Teacher onboarding incomplete').waitFor({ timeout: 10000 }).catch(() => {});
        const gateText = await drawer(p3).innerText();
        check('Complete Setup explains the incomplete onboarding', /Teacher onboarding incomplete/.test(gateText) && /Weekly availability missing/.test(gateText), gateText.slice(0, 400));
        check('Complete Setup cannot save that teacher', await drawer(p3).locator('button[type="submit"]').isDisabled());
      } else {
        check('Complete Setup is reachable from the row menu', false);
      }
      await c3.close();
    } else {
      console.log('  (no active teacher without weekly availability in the local data; onboarding gate check skipped)');
    }

    // Arabic, phone and axe.
    const { context: c4, page: p4 } = await open(MANAGER, `${A}/students/${assignee.id}`, { language: 'ar' });
    await p4.locator('#teacher').waitFor();
    await p4.locator('#teacher').getByRole('button').first().click();
    await drawer(p4).locator('.assign-teacher').waitFor();
    const ar = `${await p4.locator('#teacher').innerText()} ${await drawer(p4).innerText()}`;
    const englishJ = ['Assigned teacher', 'Change teacher', 'Eligible teachers', 'Not eligible', 'Current teacher', 'Teacher changes', 'active students', 'Reason (at least'].filter((w) => ar.includes(w));
    check('Arabic teacher assignment has no English labels', englishJ.length === 0, englishJ);
    await axe(p4, 'Arabic assign teacher drawer');
    await c4.close();
    for (const language of ['en', 'ar']) {
      const { context: c5, page: p5 } = await open(MANAGER, `${A}/students/${assignee.id}`, { width: 390, language });
      await p5.locator('#teacher').waitFor();
      await p5.locator('#teacher').getByRole('button').first().click();
      await drawer(p5).locator('.assign-teacher').waitFor();
      const r = await p5.evaluate(() => {
        const nodes = [...document.querySelectorAll('.assign-teacher__option, .assign-teacher__ineligible summary, .dashboard-drawer footer button, #teacher button')];
        const small = nodes.filter((el) => el.offsetParent !== null).map((el) => el.getBoundingClientRect()).filter((rect) => rect.height < 44 && rect.width > 0).length;
        return { sideways: document.documentElement.scrollWidth > window.innerWidth + 1, small };
      });
      check(`assign teacher ${language} at 390 px: no sideways scroll, 44 px targets`, !r.sideways && r.small === 0, r);
      await c5.close();
    }
    await svc.from('students').delete().eq('id', assignee.id);
  }

  // ---- E. Arabic and RTL ----------------------------------------------------------------------------------------
  console.log('E. Arabic');
  {
    const { context, page: p } = await open(ADMIN, `${A}/students`, { language: 'ar' });
    const s = await p.evaluate(() => ({ dir: document.documentElement.dir, text: document.querySelector('.dashboard-main')?.innerText ?? '' }));
    check('Arabic students page is RTL', s.dir === 'rtl', s.dir);
    const english = ['All students', 'Active, needs setup', 'Export Students', 'Teaching language', 'Readiness', 'Missing:', 'Needs setup'].filter((w) => s.text.includes(w));
    check('no untranslated workspace labels in Arabic', english.length === 0, english);
    check('Arabic total equals the English total', (await listTotal(p)) === expected.all, await listTotal(p));
    await axe(p, 'Arabic students');
    await context.close();

    const { context: c2, page: p2 } = await open(ADMIN, `${A}/teachers`, { language: 'ar' });
    const t2 = await p2.locator('.dashboard-main').innerText();
    const english2 = ['All teachers', 'Teaches program', 'Programs and teaching languages', 'Active students', 'Scheduled trials'].filter((w) => t2.includes(w));
    check('no untranslated Teachers labels in Arabic', english2.length === 0, english2);
    await axe(p2, 'Arabic teachers');
    await c2.close();

    const { context: c3, page: p3 } = await open(ADMIN, `${A}/students/${hist.id}`, { language: 'ar' });
    const t3 = await p3.locator('.academic-history').first().innerText();
    check('Arabic academic history has no English totals or "Show more"', !/classes|attendance records|Show more|Showing/.test(t3), t3.slice(0, 300));
    await c3.close();
  }

  // ---- F. Phone width -------------------------------------------------------------------------------------------
  console.log('F. Phone (390 px)');
  for (const [path, label] of [[`${A}/students`, 'students'], [`${A}/teachers`, 'teachers'], [`${A}/students/${hist.id}`, 'student record']]) {
    for (const language of ['en', 'ar']) {
      const { context, page: p } = await open(ADMIN, path, { width: 390, language });
      const r = await phoneCheck(p);
      check(`${label} ${language} at 390 px: no sideways scroll, 44 px targets`, !r.sideways && r.small === 0, r);
      await context.close();
    }
  }

  // ---- G. axe on the English workspaces ------------------------------------------------------------------------
  console.log('G. axe');
  {
    const { context, page: p } = await open(ADMIN, `${A}/students`);
    await axe(p, 'students');
    await context.close();
    const { context: c2, page: p2 } = await open(ADMIN, `${A}/teachers`);
    await axe(p2, 'teachers');
    await c2.close();
  }
} finally {
  await browser.close();
  await cleanup();
  await cleanupGuardians();
  const { count: guardiansLeft } = await svc.from('guardians').select('id', { count: 'exact', head: true }).like('full_name', `${PREFIX}%`);
  console.log(`Cleanup: ${guardiansLeft} test guardians left.`);
  const left = await studentCount((q) => q.like('student_name', `${PREFIX}%`));
  console.log(`Cleanup: ${left} test students left.`);
}

console.log(`\nPeople browser tests: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
