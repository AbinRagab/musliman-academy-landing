/* global console, process, document, localStorage, sessionStorage, setTimeout */
// Browser test of account and teacher access changes (migration 20261221100000): the
// Accounts & Roles dialog and the Teachers drawer ask for a reason, refuse placeholder
// reasons, and save the change with its reason in the account security log, in English
// and Arabic. LOCAL Supabase stack + local dev server, synthetic people only, installed
// Chrome through playwright-core.
//
//   LOCAL_SUPABASE_URL=... LOCAL_SUPABASE_ANON_KEY=... LOCAL_SUPABASE_SERVICE_ROLE_KEY=... \
//   DASHBOARD_URL=http://127.0.0.1:5199 SCREENSHOT_DIR=<folder> node scripts/test-account-access-browser.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { localClients, must, seedTimetableFixtures } from './timetable-local-fixtures.mjs';

const base = process.env.DASHBOARD_URL;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base || '')) throw new Error('DASHBOARD_URL must be a local dev server.');
const shots = process.env.SCREENSHOT_DIR || path.resolve('test-results/account-access');
fs.mkdirSync(shots, { recursive: true });
let passed = 0;
const check = (label, ok, d = '') => { if (!ok) throw new Error(`FAIL: ${label} ${d}`); passed += 1; console.log(`  PASS: ${label}`); };
const env = localClients();
await seedTimetableFixtures(env);
const { service } = env;
const tag = crypto.randomBytes(3).toString('hex');
const name = `Reason Check Teacher ${tag}`;
const email = `reason-check-${tag}@demo.test`;
const { data: u, error } = await service.auth.admin.createUser({ email, password: crypto.randomBytes(18).toString('base64url'), email_confirm: true });
if (error) throw error;
await must(service.from('profiles').insert({ id: u.user.id, full_name: name, email, role: 'teacher', status: 'active' }), 'profile');
const teacher = await must(service.from('teachers').insert({ profile_id: u.user.id, full_name: name, status: 'active' }).select('id').single(), 'teacher');

const browser = await chromium.launch({ channel: 'chrome', headless: true });
async function session(lang) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'Africa/Cairo' });
  await context.addInitScript((l) => { if (!sessionStorage.getItem('rc')) { localStorage.setItem('musliman-dashboard-language', l); sessionStorage.setItem('rc', '1'); } }, lang);
  const page = await context.newPage(); page.setDefaultTimeout(20000);
  await page.goto(`${base}/dashboard/login`);
  await page.locator('input[type="email"]').fill('ops.admin@demo.test');
  await page.locator('input[type="password"]').fill('local-test-password-1');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  return { context, page };
}
async function rowMenu(page, item) {
  const row = page.locator('tr, .dashboard-mobile-card, article').filter({ hasText: name }).first();
  await row.waitFor();
  await row.locator('button[aria-haspopup="menu"]').click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}
const profileStatus = async () => (await service.from('profiles').select('status').eq('id', u.user.id).single()).data.status;
const lastReason = async () => (await service.from('account_security_events').select('reason').eq('target_profile_id', u.user.id).eq('action', 'status_changed').order('id', { ascending: false }).limit(1)).data?.[0]?.reason;

console.log('English: Accounts & Roles');
const en = await session('en');
await en.page.goto(`${base}/dashboard/admin/accounts`);
await rowMenu(en.page, 'Deactivate');
let dlg = en.page.getByRole('dialog', { name: `Deactivate ${name}` });
await dlg.waitFor();
check('deactivation opens a dialog instead of acting immediately', await profileStatus() === 'active');
await dlg.getByLabel('Reason for this change').fill('xxxxxxxxxx');
await dlg.getByRole('button', { name: 'Deactivate Account' }).click();
check('a placeholder reason is refused in the browser', (await dlg.getByRole('alert').textContent()).includes('at least 10 characters') && await profileStatus() === 'active');
await dlg.getByLabel('Reason for this change').fill('Teacher on extended leave');
await en.page.screenshot({ path: path.join(shots, 'reason-01-en-deactivate.png') });
await dlg.getByRole('button', { name: 'Deactivate Account' }).click();
await dlg.waitFor({ state: 'hidden' });
check('the account is deactivated with the reason saved in the audit log', await profileStatus() === 'inactive' && await lastReason() === 'Teacher on extended leave');

console.log('Arabic: reactivate with an Arabic reason');
const ar = await session('ar');
await ar.page.goto(`${base}/dashboard/admin/accounts`);
await ar.page.waitForFunction(() => document.documentElement.dir === 'rtl');
await rowMenu(ar.page, 'تفعيل');
dlg = ar.page.getByRole('dialog', { name: `تفعيل ${name}` });
await dlg.waitFor();
const arText = await dlg.textContent();
check('the Arabic dialog has no English left', !/Reason for this change|Required\. Saved|Activate Account|sign in again/.test(arText), arText.slice(0, 200));
await dlg.getByLabel('سبب هذا التغيير').fill('عاد المعلم من الإجازة');
await ar.page.screenshot({ path: path.join(shots, 'reason-02-ar-activate.png') });
await dlg.getByRole('button', { name: 'تفعيل الحساب' }).click();
await dlg.waitFor({ state: 'hidden' });
check('the account is reactivated with the Arabic reason audited', await profileStatus() === 'active' && await lastReason() === 'عاد المعلم من الإجازة');

console.log('English: Teachers list deactivation (set_teacher_access)');
await en.page.goto(`${base}/dashboard/admin/teachers`);
await rowMenu(en.page, 'Deactivate Teacher');
const drawer = en.page.locator('.dashboard-drawer, [role="dialog"]').filter({ hasText: 'Deactivate Teacher' }).last();
await drawer.waitFor();
await drawer.locator('textarea[name="reason"]').fill('Contract ended in December');
await en.page.screenshot({ path: path.join(shots, 'reason-03-en-teacher-drawer.png') });
await drawer.getByRole('button', { name: 'Deactivate Teacher', exact: true }).click();
for (let i = 0; i < 40 && (await profileStatus()) !== 'inactive'; i += 1) await new Promise((r) => setTimeout(r, 250));
const t = (await service.from('teachers').select('status').eq('id', teacher.id).single()).data.status;
check('teacher record and account are deactivated together with the reason', t === 'inactive' && await profileStatus() === 'inactive' && await lastReason() === 'Contract ended in December', `${t}`);


console.log('Arabic: Teachers list reactivation');
await ar.page.goto(`${base}/dashboard/admin/teachers`);
await rowMenu(ar.page, 'إعادة تفعيل المعلم');
const arDrawer = ar.page.locator('.dashboard-drawer, [role="dialog"]').filter({ hasText: 'إعادة تفعيل المعلم' }).last();
await arDrawer.waitFor();
await arDrawer.locator('textarea[name="reason"]').fill('قصير');
await arDrawer.getByRole('button', { name: 'إعادة تفعيل المعلم', exact: true }).click();
await new Promise((r) => setTimeout(r, 1500));
check('a short Arabic reason is refused in the drawer', (await service.from('teachers').select('status').eq('id', teacher.id).single()).data.status === 'inactive');
await arDrawer.locator('textarea[name="reason"]').fill('انتهت الإجازة وعاد المعلم');
await ar.page.screenshot({ path: path.join(shots, 'reason-04-ar-teacher-drawer.png') });
await arDrawer.getByRole('button', { name: 'إعادة تفعيل المعلم', exact: true }).click();
for (let i = 0; i < 40 && (await profileStatus()) !== 'active'; i += 1) await new Promise((r) => setTimeout(r, 250));
check('teacher reactivated from the Arabic drawer with the reason audited', (await service.from('teachers').select('status').eq('id', teacher.id).single()).data.status === 'active' && await profileStatus() === 'active' && await lastReason() === 'انتهت الإجازة وعاد المعلم');
await browser.close();
console.log(`Account reason browser checks passed: ${passed}.`);
