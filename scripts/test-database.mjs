/* global console, process */
// Runs supabase/tests/*.sql against a disposable LOCAL Supabase Postgres
// container. It talks to the database only through `docker exec`, so it cannot
// reach a remote or production project.
//
//   TEST_DB_CONTAINER=supabase_db_<project> npm run test:db -- [--apply-migrations]
//
// --apply-migrations first builds the schema in that empty local database:
// the local API-privilege bootstrap, schema.sql, seed.sql, then every migration
// in file-name order.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const container = process.env.TEST_DB_CONTAINER || '';
const applyMigrations = process.argv.includes('--apply-migrations');

if (!/^supabase_db_[A-Za-z0-9_.-]+$/.test(container)) {
  console.error('Set TEST_DB_CONTAINER to a local Supabase database container (supabase_db_<project>). See DASHBOARD_SETUP.md.');
  process.exit(1);
}

// Test files share helpers through a "-- @include <path>" line, resolved
// relative to supabase/tests and inserted inside the test's transaction.
function sqlFor(file) {
  return fs
    .readFileSync(file, 'utf8')
    .replace(/^-- @include (\S+)$/gm, (_, include) => fs.readFileSync(path.join('supabase/tests', include), 'utf8'));
}

function psql(sql) {
  const result = spawnSync(
    'docker',
    ['exec', '-i', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return { ok: result.status === 0, output: `${result.stdout || ''}${result.stderr || ''}` };
}

function run(file) {
  const result = psql(sqlFor(file));
  if (!result.ok) {
    console.error(`FAILED ${file}\n${result.output.trim()}`);
    process.exit(1);
  }
  return result.output;
}

if (applyMigrations) {
  const migrations = fs.readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort();
  const files = [
    // Local-only: restore the API-role table defaults of hosted projects first.
    'supabase/tests/bootstrap/api_default_privileges.sql',
    'supabase/schema.sql',
    'supabase/seed.sql',
    ...migrations.map((name) => path.join('supabase/migrations', name)),
  ];
  for (const file of files) {
    run(file);
    console.log(`applied ${file}`);
  }
}

let passed = 0;
for (const file of fs.readdirSync('supabase/tests').filter((name) => name.endsWith('.sql')).sort()) {
  const testFile = path.join('supabase/tests', file);
  const output = run(testFile);
  const passes = output.split('\n').filter((line) => line.includes('PASS: '));
  passes.forEach((line) => console.log(`  ${line.slice(line.indexOf('PASS: '))}`));
  // Every check must report a pass; none may be skipped silently.
  const expected = (fs.readFileSync(testFile, 'utf8').match(/^select tests\.expect_\w+\(/gm) || []).length;
  if (passes.length !== expected) {
    console.error(`FAILED ${file}: ${passes.length} of ${expected} checks reported a pass.`);
    process.exit(1);
  }
  console.log(`${file}: ${passes.length} checks passed`);
  passed += passes.length;
}

console.log(`Database security tests passed: ${passed} checks.`);
