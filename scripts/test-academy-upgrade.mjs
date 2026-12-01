/* global console, process */
// Upgrade test for Academy Operations on a disposable LOCAL Supabase database:
// 1. build the schema as it is before the academy migrations (every step of
//    supabase/migration-plan.json that is not an academy migration),
// 2. load representative existing records (supabase/tests/upgrade/academy_legacy_data.sql),
// 3. apply only the academy migrations, as an upgrade would,
// 4. run supabase/tests/upgrade/academy_upgrade_checks.sql.
// Talks to the database only through `docker exec`, refuses containers not
// named supabase_db_*, and refuses a database that already has public tables.
//
//   TEST_DB_CONTAINER=supabase_db_<project> npm run test:academy-upgrade
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const container = process.env.TEST_DB_CONTAINER || '';
if (!/^supabase_db_[A-Za-z0-9_.-]+$/.test(container)) {
  console.error('Set TEST_DB_CONTAINER to a local Supabase database container (supabase_db_<project>).');
  process.exit(1);
}

function psql(sql, transaction) {
  const result = spawnSync('docker', ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
    ...(transaction ? ['--single-transaction'] : [])], { input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, output: `${result.stdout || ''}${result.stderr || ''}` };
}

function run(label, sql, transaction) {
  const result = psql(sql.replace(/\r\n/g, '\n'), transaction);
  if (!result.ok) {
    console.error(`FAILED ${label}\n${result.output.trim()}`);
    process.exit(1);
  }
  return result.output;
}

const fresh = psql("select count(*) from pg_tables where schemaname = 'public';", false);
if (!fresh.ok || !/^\s*0\s*$/m.test(fresh.output.replace(/count|-+/g, ''))) {
  console.error('The database must be fresh (no public tables). Reset the local stack first.');
  process.exit(1);
}

const plan = JSON.parse(fs.readFileSync('supabase/migration-plan.json', 'utf8'));
const isAcademy = (file) => /\/\d+_academy_[^/]+\.sql$/.test(file);
const before = plan.steps.filter((step) => !isAcademy(step.file));
const academy = plan.steps.filter((step) => isAcademy(step.file));
if (!academy.length) {
  console.error('No academy migrations found in the plan.');
  process.exit(1);
}

for (const step of before) {
  run(step.file, fs.readFileSync(step.file, 'utf8'), step.transaction);
  console.log(`applied (pre-academy) ${step.file}`);
}
run('legacy data', fs.readFileSync('supabase/tests/upgrade/academy_legacy_data.sql', 'utf8'), false);
console.log('loaded existing records');
for (const step of academy) {
  run(step.file, fs.readFileSync(step.file, 'utf8'), step.transaction);
  console.log(`upgraded with ${step.file}`);
}

const checksFile = 'supabase/tests/upgrade/academy_upgrade_checks.sql';
const checks = fs.readFileSync(checksFile, 'utf8').replace(/^-- @include (\S+)$/gm, (_, include) => fs.readFileSync(path.join('supabase/tests', include), 'utf8'));
const output = run(checksFile, checks, false);
const passes = output.split('\n').filter((line) => line.includes('PASS: '));
passes.forEach((line) => console.log(`  ${line.slice(line.indexOf('PASS: '))}`));
const expected = (fs.readFileSync(checksFile, 'utf8').match(/^select tests\.expect_\w+\(/gm) || []).length;
if (passes.length !== expected) {
  console.error(`FAILED: ${passes.length} of ${expected} upgrade checks reported a pass.`);
  process.exit(1);
}
console.log(`Academy upgrade checks passed: ${passes.length}.`);
