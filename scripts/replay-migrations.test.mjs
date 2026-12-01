import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  academyTables,
  buildPlan,
  checksum,
  needsOwnSession,
  parseArgs,
  planFile,
  planProblems,
  preflightProblems,
  runSteps,
  targetProblems,
  verificationProblems,
  versionCollisions,
} from './replay-migrations.mjs';

const read = (file) => fs.readFileSync(file, 'utf8');
const list = () => fs.readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql'));
const committedPlan = () => JSON.parse(read(planFile));
const container = 'supabase_db_replay';
const validArgs = { container, 'confirm-disposable': container, manifest: '../outside/manifest.json' };

describe('the approved migration plan', () => {
  it('matches every migration in the repository, byte for byte', () => {
    expect(planProblems(committedPlan(), read, list)).toEqual([]);
  });

  it('is exactly what the tool would generate', () => {
    expect(committedPlan()).toEqual(buildPlan(read, list));
  });

  it('runs only the enum additions outside a transaction', () => {
    expect(committedPlan().steps.filter((step) => !step.transaction).map((step) => step.file)).toEqual([
      'supabase/migrations/20260823105000_class_status_live.sql',
      'supabase/migrations/20261201090000_academy_trial_status_cancelled.sql',
    ]);
  });

  it('refuses a changed file, a new file, a missing file and a reordered plan', () => {
    const plan = committedPlan();
    const changed = (file) => (file === plan.steps[5].file ? `${read(file)}\nselect 1;` : read(file));
    expect(planProblems(plan, changed, list)).toEqual([`Changed since it was approved: ${plan.steps[5].file}`]);
    expect(planProblems(plan, read, () => [...list(), '20991231000000_new.sql'])).toContain('Not in the plan: supabase/migrations/20991231000000_new.sql');
    const without = { ...plan, steps: plan.steps.filter((_, index) => index !== 5) };
    expect(planProblems(without, read, list)).toContain(`Not in the plan: ${plan.steps[5].file}`);
    const swapped = { ...plan, steps: [...plan.steps] };
    [swapped.steps[5], swapped.steps[6]] = [swapped.steps[6], swapped.steps[5]];
    expect(planProblems(swapped, read, list)).toContain('Migrations are not in file-name order.');
  });

  it('refuses a plan that skips the baseline', () => {
    const plan = committedPlan();
    expect(planProblems({ ...plan, steps: plan.steps.slice(1) }, read, list)).toContain('Step 1 must be supabase/tests/bootstrap/api_default_privileges.sql.');
  });

  it('gives the same checksum for a CRLF checkout', () => {
    const sql = 'select 1;\nselect 2;\n';
    expect(checksum(sql.replace(/\n/g, '\r\n'))).toBe(checksum(sql));
  });
});

describe('the migration collision', () => {
  it('names the versions Supabase tracking cannot hold', () => {
    expect(versionCollisions(list())).toEqual([
      { version: '20260724', files: ['20260724_leads_crm_pipeline.sql', '20260724_public_lead_types.sql'] },
      { version: '20260726', files: ['20260726_private_storage_uploads.sql', '20260726_z_homework_upload_rls_fix.sql'] },
      { version: '20260809', files: [
        '20260809_programs_read_policies.sql',
        '20260809_student_assignment_update_policy.sql',
        '20260809_teacher_assigned_class_updates.sql',
        '20260809_teacher_assignment_linking_fix.sql',
        '20260809_teacher_operational_ids.sql',
      ] },
    ]);
  });
});

describe('statements that need their own session', () => {
  it.each([
    ["alter type public.user_role add value if not exists 'trainee';", true],
    ['create index concurrently a on b (c);', true],
    ['drop index concurrently a;', true],
    ['vacuum;', true],
    ['alter table a add column b text;', false],
    ["-- alter type x add value 'y'\nselect 1;", false],
  ])('%s', (sql, expected) => {
    expect(needsOwnSession(sql)).toBe(expected);
  });
});

describe('the target', () => {
  it('accepts a named local container with its confirmation', () => {
    expect(targetProblems(validArgs, {}, 'E:/repo')).toEqual([]);
  });

  it.each([
    ['no container', { ...validArgs, container: undefined }, 'Set --container'],
    ['another kind of container', { ...validArgs, container: 'codemy-postgres', 'confirm-disposable': 'codemy-postgres' }, 'Set --container'],
    ['a connection string as the container', { ...validArgs, container: 'postgres://user@db.example.com/postgres' }, 'Set --container'],
    ['no confirmation', { ...validArgs, 'confirm-disposable': undefined }, 'Set --confirm-disposable'],
    ['a different confirmation', { ...validArgs, 'confirm-disposable': 'supabase_db_other' }, 'Set --confirm-disposable'],
    ['no manifest', { ...validArgs, manifest: undefined }, 'Set --manifest'],
    ['a manifest inside the repository', { ...validArgs, manifest: 'supabase/manifest.json' }, 'outside the repository'],
  ])('refuses %s', (_, args, message) => {
    expect(targetProblems(args, {}, 'E:/repo').join(' ')).toContain(message);
  });

  it('refuses a remote Docker daemon', () => {
    expect(targetProblems(validArgs, { DOCKER_HOST: 'tcp://10.0.0.5:2376' }, 'E:/repo')).toEqual(['DOCKER_HOST points at a remote daemon.']);
    expect(targetProblems(validArgs, { DOCKER_HOST: 'ssh://user@example.com' }, 'E:/repo')).toHaveLength(1);
    expect(targetProblems(validArgs, { DOCKER_HOST: 'npipe:////./pipe/docker' }, 'E:/repo')).toEqual([]);
  });

  it.each([['--db-url'], ['--project-ref'], ['--host'], ['--linked']])('has no %s option', (flag) => {
    expect(() => parseArgs([flag, 'value'])).toThrow(`Unknown option: ${flag}`);
  });

  it('refuses an option with no value', () => {
    expect(() => parseArgs(['--container', '--manifest', 'a.json'])).toThrow('--container needs a value.');
  });
});

describe('applying steps', () => {
  const steps = ['a', 'b', 'c', 'd'].map((file) => ({ file, phase: 'migration', sha256: file, transaction: file !== 'b' }));

  it('applies everything in order and records the mode', () => {
    const seen = [];
    const { results, ok } = runSteps(steps, (file) => file, (sql, transaction) => {
      seen.push([sql, transaction]);
      return { ok: true, output: '' };
    });
    expect(ok).toBe(true);
    expect(seen).toEqual([['a', true], ['b', false], ['c', true], ['d', true]]);
    expect(results.map((step) => step.mode)).toEqual(['single-transaction', 'own-session', 'single-transaction', 'single-transaction']);
  });

  it('stops at the first failure and lists the rest as not run', () => {
    const seen = [];
    const { results, ok } = runSteps(steps, (file) => file, (sql) => {
      seen.push(sql);
      return sql === 'b' ? { ok: false, output: 'ERROR: boom' } : { ok: true, output: '' };
    });
    expect(ok).toBe(false);
    expect(seen).toEqual(['a', 'b']);
    expect(results.map((step) => step.status)).toEqual(['applied', 'failed', 'not_run', 'not_run']);
    expect(results[1].error).toBe('ERROR: boom');
  });
});

describe('database checks', () => {
  const fresh = { publicTables: 0, authUsersTable: true, authUsers: 0, storageBuckets: true, trackedMigrations: false, extensionsMissing: [] };

  it('accepts a fresh database', () => {
    expect(preflightProblems(fresh)).toEqual([]);
  });

  it.each([
    ['existing tables', { publicTables: 3 }, 'not empty'],
    ['real accounts', { authUsers: 2 }, 'user accounts'],
    ['no storage schema', { storageBuckets: false }, 'storage schema'],
    ['Supabase migration history', { trackedMigrations: true }, 'already recorded'],
    ['a missing extension', { extensionsMissing: ['pg_cron'] }, 'pg_cron'],
  ])('refuses %s', (_, change, message) => {
    expect(preflightProblems({ ...fresh, ...change }).join(' ')).toContain(message);
  });

  const good = { academyTables: [...academyTables], academyTablesWithoutRls: [], academyDefinersWithoutSearchPath: 0, cancelledTrialStatus: true, profiles: 0, authUsers: 0 };

  it('accepts the expected result', () => {
    expect(verificationProblems(good)).toEqual([]);
  });

  it.each([
    ['a missing table', { academyTables: academyTables.slice(1) }, 'Missing academy tables'],
    ['a table without RLS', { academyTablesWithoutRls: ['guardians'] }, 'without RLS'],
    ['an unpinned definer', { academyDefinersWithoutSearchPath: 1 }, 'search_path'],
    ['a missing enum value', { cancelledTrialStatus: false }, 'cancelled trial status'],
    ['seeded accounts', { profiles: 1 }, 'user accounts'],
  ])('fails on %s', (_, change, message) => {
    expect(verificationProblems({ ...good, ...change }).join(' ')).toContain(message);
  });
});
