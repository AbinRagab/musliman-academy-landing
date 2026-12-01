/* global console, process */
// Replays the approved schema and migrations onto a fresh, disposable LOCAL Supabase
// Postgres container, in the order fixed by supabase/migration-plan.json, and writes a
// manifest of what ran. `supabase db push` cannot do this: twelve legacy files have
// 8-digit prefixes, some of them shared, and the version is a primary key.
//
//   node scripts/replay-migrations.mjs --check
//   node scripts/replay-migrations.mjs --print-plan
//   node scripts/replay-migrations.mjs --container supabase_db_<project> \
//     --confirm-disposable supabase_db_<project> --manifest <path outside the repository>
//
// It talks to the database only through `docker exec` on a local Docker daemon. There is
// deliberately no connection string, host or project option: using this on a hosted
// database needs its own reviewed change. See DASHBOARD_SETUP.md.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const planFile = 'supabase/migration-plan.json';
const migrationsDir = 'supabase/migrations';
const fixedSteps = [
  { file: 'supabase/tests/bootstrap/api_default_privileges.sql', phase: 'local-bootstrap' },
  { file: 'supabase/schema.sql', phase: 'baseline' },
  { file: 'supabase/seed.sql', phase: 'seed' },
];
// Tables the Academy Operations migrations must leave in place, each with RLS.
export const academyTables = [
  'guardians', 'class_occurrence_events', 'class_internal_notes', 'session_guest_links', 'session_join_events',
  'session_manual_deliveries', 'teacher_pay_rates', 'teacher_earning_entries', 'teacher_pay_statements', 'teacher_pay_adjustments',
];

// A checkout may have CRLF line endings; the committed files do not. Checksums and the
// applied SQL must not depend on which machine ran this.
export const normalizeSql = (text) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n/g, '\n');
export const checksum = (text) => createHash('sha256').update(normalizeSql(text), 'utf8').digest('hex');

// These cannot share a transaction with statements that use their result, or at all.
export function needsOwnSession(sql) {
  const code = normalizeSql(sql).replace(/--.*$/gm, '');
  return /\balter\s+type\b[^;]*\badd\s+value\b|\b(create|drop)\s+(unique\s+)?index\s+concurrently\b|\breindex\b[^;]*\bconcurrently\b|^\s*vacuum\b|\bcreate\s+database\b|\balter\s+system\b/im.test(code);
}

export function versionCollisions(files) {
  const groups = new Map();
  for (const file of files) {
    const version = file.split('_')[0];
    groups.set(version, [...(groups.get(version) || []), file]);
  }
  return [...groups].filter(([, names]) => names.length > 1).map(([version, names]) => ({ version, files: names }));
}

export function buildPlan(read, listMigrations) {
  const migrations = [...listMigrations()].sort().map((name) => ({ file: `${migrationsDir}/${name}`, phase: 'migration' }));
  return {
    version: 1,
    steps: [...fixedSteps, ...migrations].map((step) => {
      const sql = read(step.file);
      return { ...step, sha256: checksum(sql), transaction: !needsOwnSession(sql) };
    }),
  };
}

// Everything that would make a replay mean something other than what was reviewed.
export function planProblems(plan, read, listMigrations) {
  const steps = plan?.steps;
  if (plan?.version !== 1 || !Array.isArray(steps) || !steps.length) return ['The plan has no steps.'];
  const problems = [];
  const names = steps.map((step) => step.file);
  if (new Set(names).size !== names.length) problems.push('The plan lists a file twice.');
  fixedSteps.forEach((fixed, index) => {
    if (steps[index]?.file !== fixed.file || steps[index]?.phase !== fixed.phase) problems.push(`Step ${index + 1} must be ${fixed.file}.`);
  });
  const planned = steps.slice(fixedSteps.length).map((step) => step.file);
  const onDisk = [...listMigrations()].sort().map((name) => `${migrationsDir}/${name}`);
  for (const file of onDisk) if (!planned.includes(file)) problems.push(`Not in the plan: ${file}`);
  for (const file of planned) if (!onDisk.includes(file)) problems.push(`In the plan but missing: ${file}`);
  if (planned.join('\n') !== [...planned].sort().join('\n')) problems.push('Migrations are not in file-name order.');
  for (const step of steps) {
    let sql;
    try {
      sql = read(step.file);
    } catch {
      if (!onDisk.includes(step.file) && !planned.includes(step.file)) problems.push(`Cannot read: ${step.file}`);
      continue;
    }
    if (checksum(sql) !== step.sha256) problems.push(`Changed since it was approved: ${step.file}`);
    if (step.transaction === needsOwnSession(sql)) problems.push(`Wrong transaction mode: ${step.file}`);
  }
  return problems;
}

const valueFlags = new Set(['--container', '--confirm-disposable', '--manifest']);
const switchFlags = new Set(['--check', '--print-plan']);

// Unknown flags are refused, so a connection string cannot be passed by mistake and ignored.
export function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (switchFlags.has(flag)) args[flag.slice(2)] = true;
    else if (valueFlags.has(flag)) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${flag} needs a value.`);
      args[flag.slice(2)] = value;
      index += 1;
    } else throw new Error(`Unknown option: ${flag}`);
  }
  return args;
}

export function targetProblems(args, env = {}, repoRoot = process.cwd()) {
  const problems = [];
  if (!/^supabase_db_[A-Za-z0-9_.-]+$/.test(args.container || '')) problems.push('Set --container to a local Supabase database container (supabase_db_<project>).');
  if (!args['confirm-disposable'] || args['confirm-disposable'] !== args.container) problems.push('Set --confirm-disposable to the same container name.');
  if (!args.manifest || !args.manifest.endsWith('.json')) problems.push('Set --manifest to a new .json path.');
  else {
    const relative = path.relative(repoRoot, path.resolve(repoRoot, args.manifest));
    if (!relative.startsWith('..') && !path.isAbsolute(relative)) problems.push('Keep --manifest outside the repository.');
  }
  // Only a daemon on this machine is disposable by definition.
  if (env.DOCKER_HOST && !/^(unix|npipe):/.test(env.DOCKER_HOST)) problems.push('DOCKER_HOST points at a remote daemon.');
  return problems;
}

// Applies steps in order and stops at the first failure. Later steps stay listed as
// not_run, so a manifest can never read as complete when it is not.
export function runSteps(steps, read, execute, clock = Date.now) {
  const results = [];
  let failed = false;
  steps.forEach((step, index) => {
    const entry = { order: index + 1, file: step.file, phase: step.phase, sha256: step.sha256, mode: step.transaction ? 'single-transaction' : 'own-session' };
    if (failed) {
      results.push({ ...entry, status: 'not_run' });
      return;
    }
    const started = clock();
    const outcome = execute(normalizeSql(read(step.file)), step.transaction);
    const durationMs = clock() - started;
    if (outcome.ok) results.push({ ...entry, status: 'applied', durationMs });
    else {
      failed = true;
      results.push({ ...entry, status: 'failed', durationMs, error: outcome.output.trim().split('\n').slice(-6).join('\n').slice(0, 1200) });
    }
  });
  return { results, ok: !failed };
}

export const preflightSql = `select json_build_object(
  'server', current_setting('server_version'),
  'database', current_database(),
  'publicTables', (select count(*) from pg_tables where schemaname = 'public'),
  'authUsersTable', to_regclass('auth.users') is not null,
  'authUsers', (select coalesce((xpath('/row/c/text()', query_to_xml('select count(*) as c from auth.users', false, true, '')))[1]::text::int, -1) where to_regclass('auth.users') is not null),
  'storageBuckets', to_regclass('storage.buckets') is not null,
  'trackedMigrations', to_regclass('supabase_migrations.schema_migrations') is not null,
  'extensionsInstalled', (select json_object_agg(name, installed_version is not null) from pg_available_extensions where name in ('pgcrypto', 'pg_cron')),
  'extensionsMissing', (select coalesce(json_agg(wanted), '[]'::json) from unnest(array['pgcrypto', 'pg_cron']) wanted where wanted not in (select name from pg_available_extensions))
);`;

export const verifySql = `select json_build_object(
  'academyTables', (select coalesce(json_agg(c.relname order by c.relname), '[]'::json) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname = any(array['${academyTables.join("','")}'])),
  'academyTablesWithoutRls', (select coalesce(json_agg(c.relname), '[]'::json) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relname = any(array['${academyTables.join("','")}']) and not c.relrowsecurity),
  'academyDefinersWithoutSearchPath', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosecdef and p.proname ~ '(academy|session|trial|enroll|statement|pay_|guest|learner)' and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) setting where setting like 'search\\_path=%')),
  'cancelledTrialStatus', exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = 'trial_status' and e.enumlabel = 'cancelled'),
  'profiles', (select count(*) from public.profiles),
  'authUsers', (select count(*) from auth.users),
  'cronJobs', case when to_regclass('cron.job') is null then '[]'::json else (select coalesce(json_agg(jobname order by jobname), '[]'::json) from (select (xpath('/row/jobname/text()', x))[1]::text as jobname from unnest(xpath('/table/row', query_to_xml('select jobname from cron.job', false, false, ''))) x) jobs) end,
  'cliTrackedMigrations', to_regclass('supabase_migrations.schema_migrations') is not null
);`;

export function verificationProblems(found) {
  const problems = [];
  const missing = academyTables.filter((table) => !found.academyTables.includes(table));
  if (missing.length) problems.push(`Missing academy tables: ${missing.join(', ')}.`);
  if (found.academyTablesWithoutRls.length) problems.push(`Academy tables without RLS: ${found.academyTablesWithoutRls.join(', ')}.`);
  if (found.academyDefinersWithoutSearchPath !== 0) problems.push('An academy security definer function has no fixed search_path.');
  if (!found.cancelledTrialStatus) problems.push('The cancelled trial status is missing.');
  if (found.profiles !== 0 || found.authUsers !== 0) problems.push('The replay created user accounts.');
  return problems;
}

export function preflightProblems(found) {
  const problems = [];
  if (found.publicTables !== 0) problems.push(`The database is not empty: ${found.publicTables} public tables. Replays need a fresh database.`);
  if (!found.authUsersTable) problems.push('The auth schema is missing.');
  if (found.authUsers !== 0) problems.push('The database already has user accounts.');
  if (!found.storageBuckets) problems.push('The storage schema is missing: start the stack with storage-api enabled.');
  if (found.trackedMigrations) problems.push('The Supabase CLI has already recorded migrations here.');
  if (found.extensionsMissing.length) problems.push(`Extensions unavailable: ${found.extensionsMissing.join(', ')}.`);
  return problems;
}

function docker(args, input) {
  const result = spawnSync('docker', args, { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, output: `${result.stdout || ''}${result.stderr || ''}`, stdout: result.stdout || '' };
}

function dockerProblems(container) {
  const context = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (!context.ok || !/^(unix|npipe):/.test(context.stdout.trim())) return ['The Docker context is not a local daemon.'];
  const inspected = docker(['inspect', '--format', '{{.State.Running}}|{{.Config.Image}}', container]);
  if (!inspected.ok) return [`Container not found: ${container}`];
  const [running, image] = inspected.stdout.trim().split('|');
  if (running !== 'true') return [`Container is not running: ${container}`];
  if (!/(^|\/)supabase\/postgres:/.test(image)) return [`Not a Supabase Postgres image: ${image}`];
  return [];
}

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

function fail(messages) {
  messages.forEach((message) => console.error(message));
  process.exitCode = 1;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    fail([error.message]);
    return;
  }
  const read = (file) => fs.readFileSync(file, 'utf8');
  const list = () => fs.readdirSync(migrationsDir).filter((name) => name.endsWith('.sql'));

  if (args['print-plan']) {
    console.log(JSON.stringify(buildPlan(read, list), null, 2));
    return;
  }

  const plan = JSON.parse(read(planFile));
  const problems = planProblems(plan, read, list);
  if (problems.length) {
    fail(problems);
    return;
  }
  if (args.check) {
    console.log(`${planFile}: ${plan.steps.length} steps match the repository.`);
    return;
  }

  const refused = targetProblems(args, process.env);
  if (!refused.length) refused.push(...dockerProblems(args.container));
  if (fs.existsSync(args.manifest || '')) refused.push('The manifest already exists; choose a new path.');
  if (refused.length) {
    fail(refused);
    return;
  }

  const psql = (sql, flags = []) => docker(['exec', '-i', args.container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...flags], sql);
  const queryJson = (sql) => {
    const result = psql(sql, ['-At']);
    if (!result.ok) throw new Error(result.output.trim().slice(0, 800));
    return JSON.parse(result.stdout.trim().split('\n').pop());
  };

  const preflight = queryJson(preflightSql);
  const notFresh = preflightProblems(preflight);
  if (notFresh.length) {
    fail(notFresh);
    return;
  }

  const startedAt = new Date().toISOString();
  const { results, ok } = runSteps(plan.steps, read, (sql, transaction) => psql(sql, transaction ? ['--single-transaction'] : []));
  const verification = ok ? queryJson(verifySql) : null;
  const verificationFailures = verification ? verificationProblems(verification) : [];
  const success = ok && !verificationFailures.length;

  fs.mkdirSync(path.dirname(path.resolve(args.manifest)), { recursive: true });
  fs.writeFileSync(args.manifest, `${JSON.stringify({
    tool: 'scripts/replay-migrations.mjs',
    gitHead: git(['rev-parse', 'HEAD']),
    gitDirty: Boolean(git(['status', '--porcelain'])),
    target: { container: args.container, kind: 'local-disposable', server: preflight.server, extensionsInstalledBefore: preflight.extensionsInstalled },
    startedAt,
    finishedAt: new Date().toISOString(),
    result: success ? 'success' : 'failed',
    collisions: versionCollisions(list()),
    steps: results,
    verification,
    verificationFailures,
  }, null, 2)}\n`);

  const applied = results.filter((step) => step.status === 'applied').length;
  console.log(`Applied ${applied} of ${results.length} steps. Manifest: ${args.manifest}`);
  if (!success) {
    const failedStep = results.find((step) => step.status === 'failed');
    fail([...(failedStep ? [`FAILED ${failedStep.file}\n${failedStep.error}`] : []), ...verificationFailures]);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
