/* global console, process, setTimeout */
// Concurrency test for "at least one active Super Admin" (migration 20261220100000) on a
// disposable LOCAL Supabase database. Two real database sessions race to remove the last two
// active Super Admins; exactly one may succeed, under READ COMMITTED (PostgREST's level),
// REPEATABLE READ, and for API and backend callers.
//
//   TEST_DB_CONTAINER=supabase_db_<project> node scripts/test-account-security-concurrency.mjs
//
// Talks to the database only through `docker exec`, refuses containers not named
// supabase_db_*, and refuses a database that already has an active Super Admin (the race
// must be between this script's two accounts only). It commits two fixture accounts
// (@race.test) and their audit rows; use a database you will reset afterwards.
import { spawn, spawnSync } from 'node:child_process';

const container = process.env.TEST_DB_CONTAINER || '';
if (!/^supabase_db_[A-Za-z0-9_.-]+$/.test(container)) {
  console.error('Set TEST_DB_CONTAINER to a local Supabase database container (supabase_db_<project>).');
  process.exit(2);
}

const psqlArgs = ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1'];
const R1 = 'd1000000-0000-4000-8000-000000000001';
const R2 = 'd1000000-0000-4000-8000-000000000002';

function sql(text) {
  const result = spawnSync('docker', psqlArgs, { input: text, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout);
  return result.stdout.trim();
}

function session(text, delayMs = 0) {
  return new Promise((resolve) => {
    setTimeout(() => {
      const started = Date.now();
      const child = spawn('docker', psqlArgs);
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('close', (code) => resolve({ ok: code === 0, stdout: stdout.trim(), error: stderr.replace(/^.*NOTICE:.*$/gm, '').trim(), ms: Date.now() - started }));
      child.stdin.end(text);
    }, delayMs);
  });
}

// API callers must give a reason for role and status changes (migration 20261221100000);
// set_account_access sets this itself, direct updates need it in the transaction.
const asUser = (id) => `select set_config('request.jwt.claims', '{"sub":"${id}","role":"authenticated"}', true);\nselect set_config('app.account_change_reason', 'Concurrency test with a reason', true);\nset local role authenticated;\n`;
const asService = `select set_config('request.jwt.claims', '{"role":"service_role"}', true);\nset local role service_role;\n`;
const activeSuperAdmins = () => Number(sql(`select count(*) from public.profiles where role = 'super_admin' and status = 'active';`));
const raceAuditRows = () => Number(sql(`select count(*) from public.account_security_events where target_profile_id in ('${R1}', '${R2}') and action <> 'account_created';`));
// Restores both accounts to active Super Admins (database context; never removes one).
const restore = () => sql(`update public.profiles set role = 'super_admin', status = 'active' where id in ('${R1}', '${R2}');`);

let failures = 0;
function check(label, condition, detail = '') {
  if (condition) console.log(`  PASS: ${label}`);
  else { failures += 1; console.log(`  FAIL: ${label}${detail ? ` (${detail})` : ''}`); }
}

const others = Number(sql(`select count(*) from public.profiles where role = 'super_admin' and status = 'active' and id not in ('${R1}', '${R2}');`));
if (others > 0) {
  console.error(`Refusing: the database already has ${others} other active Super Admin(s); the race needs exactly two.`);
  process.exit(2);
}
sql(`insert into auth.users (id, email) values ('${R1}', 'race1@race.test'), ('${R2}', 'race2@race.test') on conflict (id) do nothing;
insert into public.profiles (id, full_name, email, role, status) values
  ('${R1}', 'Race One', 'race1@race.test', 'super_admin', 'active'),
  ('${R2}', 'Race Two', 'race2@race.test', 'super_admin', 'active')
on conflict (id) do nothing;`);
restore();

async function race(label, first, second, { isolation = 'read committed', expectedLoser = /At least one active Super Admin must remain/ } = {}) {
  console.log(label);
  restore();
  const auditBefore = raceAuditRows();
  const [a, b] = await Promise.all([
    session(`begin;\n${first}select pg_sleep(2.5);\ncommit;\n`),
    session(`begin isolation level ${isolation};\nselect count(*) from public.profiles;\n${second}commit;\n`, 800),
  ]);
  const winners = [a, b].filter((r) => r.ok).length;
  check('exactly one transaction succeeds', winners === 1, `first=${a.ok ? 'ok' : a.error} second=${b.ok ? 'ok' : b.error}`);
  check('the first transaction (holding the lock) succeeds', a.ok, a.error);
  check('the second transaction is refused safely', !b.ok && expectedLoser.test(b.error), b.error || 'it succeeded');
  check('the second transaction waited for the first', b.ms >= 1200, `${b.ms} ms`);
  check('one active Super Admin remains', activeSuperAdmins() === 1, `found ${activeSuperAdmins()}`);
  check('only the committed change was audited', raceAuditRows() - auditBefore === 1, `${raceAuditRows() - auditBefore} new rows`);
}

await race('1. READ COMMITTED: two Super Admins demote each other at the same time',
  `${asUser(R1)}update public.profiles set role = 'admin' where id = '${R2}';\n`,
  `${asUser(R2)}update public.profiles set role = 'admin' where id = '${R1}';\n`);

await race('2. READ COMMITTED: both Super Admins suspend themselves at the same time',
  `${asUser(R1)}update public.profiles set status = 'suspended' where id = '${R1}';\n`,
  `${asUser(R2)}update public.profiles set status = 'suspended' where id = '${R2}';\n`);

await race('3. READ COMMITTED: set_account_access with reasons, at the same time',
  `${asUser(R1)}select public.set_account_access('${R1}', p_status => 'inactive', p_reason => 'race one leaves');\n`,
  `${asUser(R2)}select public.set_account_access('${R2}', p_status => 'inactive', p_reason => 'race two leaves');\n`);

await race('4. REPEATABLE READ: the second session holds an older snapshot',
  `${asUser(R1)}update public.profiles set status = 'suspended' where id = '${R1}';\n`,
  `${asUser(R2)}update public.profiles set status = 'suspended' where id = '${R2}';\n`,
  { isolation: 'repeatable read', expectedLoser: /could not serialize|At least one active Super Admin must remain/ });

await race('5. Backend: two service-role requests remove one Super Admin each',
  `${asService}update public.profiles set status = 'inactive' where id = '${R1}';\n`,
  `${asService}update public.profiles set status = 'inactive' where id = '${R2}';\n`);

restore();
console.log(failures ? `${failures} concurrency check(s) failed.` : 'All concurrency checks passed.');
process.exit(failures ? 1 : 0);
