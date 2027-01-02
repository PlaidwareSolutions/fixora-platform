#!/usr/bin/env node
/**
 * CI speed (2026-12): which integration and browser suites one CI job runs, so the two longest jobs
 * run as parallel parts on their own runners. The workflow passes the part through `CI_SUITE_PART`
 * (a fixed matrix value); everything else is decided here, from the repository and the change set.
 *
 *   node scripts/ci-suites.mjs integration   CI_SUITE_PART = rest | commerce | api
 *   node scripts/ci-suites.mjs e2e           CI_SUITE_PART = 1 | 2 | 3 | 4
 *   node scripts/ci-suites.mjs <suite> --plan   prints the commands, runs nothing
 *
 * Integration: `rest` runs every package's suites but those of `@fixora/api` and
 * `@fixora/domain-commerce` (four packages at a time, each in its own database, as before) and then
 * the restore drill rehearsal; `commerce` and `api` run one of those two packages each. Every part
 * has its own runner, PostgreSQL and Redis. Until 2027-01-02 Commerce ran in `rest` and the API in
 * two halves: Commerce alone took 24 to 27 min of the 26 to 34 min of `rest`, and an API half took
 * 10, so the same three runners now carry more even parts. Under the `affected` scope (`scripts/ci-prepare.mjs`: a pull request that changes only
 * documentation, domain packages or web apps) the parts run only the changed packages and the
 * packages that depend on them (Turborepo's graph); the restore drill, which reads only the
 * database package and the recovery scripts (both `full`-scope paths), runs only in the full scope.
 * Every other scope runs everything: the scope fails toward the full gate.
 *
 * Browser: each part is a fresh runner with its own PostgreSQL, API composition and web servers, so
 * the parts share no state. Parts 1 and 2 run half each of the `chromium` and `pwa` projects; parts 3
 * and 4 half each of `technician` and `technician-pwa` with `--no-deps`. Those two projects depend
 * on `chromium` in the config only so that `chromium`'s fail-closed specs run before the technician
 * specs activate fixture policies on the ONE shared database; with sharding a dependency would run
 * in full in every part, and on a part's own database there is nothing to order. Part 3
 * also runs the management browser suite, and parts 1 and 4 half each of the operations suite
 * (2026-12-26: both suites sat in part 2, which hit the 30 min limit on a slow runner; the whole
 * operations suite in part 4 still took 22 min. 2026-12-29: part 2 with one half took 27 min and hit
 * the limit again, against 11 to 14 min of part 1, whose half of `chromium` is the shorter one).
 * Before anything runs, every part checks that the
 * config's projects and the packages with a `test:e2e` script are exactly the ones assigned here,
 * so a new project or suite fails CI until it is given a part, instead of silently not running.
 *
 * Turborepo passes `--` arguments to every task of a run, dependencies included, so each sharded
 * suite runs in two Turborepo calls: the task's own dependencies (read from `--dry=json`, so
 * turbo.json stays the one source), then the task alone (`--only`) with the shard arguments.
 *
 * Exit codes: the first failing command's code; 2 for a usage error or a broken assignment.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { changedPaths, suiteScope } from './ci-prepare.mjs';

export const API_PACKAGE = '@fixora/api';
export const COMMERCE_PACKAGE = '@fixora/domain-commerce';
export const INTEGRATION_CONCURRENCY = 4;
export const INTEGRATION_PARTS = Object.freeze(['rest', 'commerce', 'api']);
/** The packages that have a part of their own; `rest` runs every other one. */
export const OWN_PART_PACKAGES = Object.freeze({ commerce: COMMERCE_PACKAGE, api: API_PACKAGE });

export const E2E_PACKAGE = '@fixora/e2e-tests';
export const E2E_CONFIG = 'src/playwright.config.ts';
export const STAFF_E2E_PACKAGES = Object.freeze([
  '@fixora/operations-web',
  '@fixora/management-web',
]);
/** The browser parts: the projects of the main config each runs, its shard, and the staff suites. */
export const E2E_PARTS = Object.freeze({
  1: Object.freeze({
    projects: ['chromium', 'pwa'],
    shard: '1/2',
    noDeps: false,
    staff: [{ pkg: '@fixora/operations-web', shard: '1/2' }],
  }),
  2: Object.freeze({ projects: ['chromium', 'pwa'], shard: '2/2', noDeps: false, staff: [] }),
  3: Object.freeze({
    projects: ['technician', 'technician-pwa'],
    shard: '1/2',
    noDeps: true,
    staff: [{ pkg: '@fixora/management-web', shard: '1/1' }],
  }),
  4: Object.freeze({
    projects: ['technician', 'technician-pwa'],
    shard: '2/2',
    noDeps: true,
    staff: [{ pkg: '@fixora/operations-web', shard: '2/2' }],
  }),
});

/** Every project of the main config, each in exactly one project group above. */
export const E2E_PROJECTS = Object.freeze(['chromium', 'pwa', 'technician', 'technician-pwa']);

/**
 * One command of a plan: `turbo` runs Turborepo with `args`; `task` runs one package's task with
 * extra arguments for it alone (dependencies first, then the task with `--only`); `pnpm` runs a root
 * script.
 */
const turbo = (...args) => ({ kind: 'turbo', args });
const task = (pkg, name, extra) => ({ kind: 'task', pkg, name, extra });
const pnpm = (...args) => ({ kind: 'pnpm', args });

/**
 * The integration commands of a part. `affected` is the set of affected package names, used only
 * under the `affected` scope; `integrationPackages` the packages with a `test:integration` script.
 */
export function integrationPlan({ part, scope, affected, integrationPackages }) {
  if (!INTEGRATION_PARTS.includes(part)) {
    throw new UsageError(
      `unknown integration part "${String(part)}" (${INTEGRATION_PARTS.join(', ')})`,
    );
  }
  const narrow = scope === 'affected';
  if (narrow && !(affected instanceof Set))
    throw new UsageError('affected scope without a package set');
  const own = OWN_PART_PACKAGES[part];
  if (own !== undefined) {
    if (narrow && !affected.has(own)) return [];
    return [turbo('run', 'test:integration', `--filter=${own}`)];
  }
  const elsewhere = Object.values(OWN_PART_PACKAGES);
  const concurrency = `--concurrency=${String(INTEGRATION_CONCURRENCY)}`;
  if (!narrow) {
    return [
      turbo(
        'run',
        'test:integration',
        concurrency,
        ...elsewhere.map((name) => `--filter=!${name}`),
      ),
      pnpm('test:integration:recovery'),
    ];
  }
  const packages = [...integrationPackages]
    .filter((name) => !elsewhere.includes(name) && affected.has(name))
    .sort();
  if (packages.length === 0) return [];
  return [
    turbo('run', 'test:integration', concurrency, ...packages.map((name) => `--filter=${name}`)),
  ];
}

/**
 * The affected set widened by the task-level dependencies of `turbo.json`: a package whose
 * `test:integration` task depends on another package's task (`@fixora/api#test:integration` on
 * `@fixora/worker#build`: the API suites start the built worker) is affected when that package is,
 * although no `package.json` names the dependency. Repeated until nothing changes.
 */
export function withTaskDependents(affected, turboConfig) {
  const out = new Set(affected);
  const tasks = Object.entries(turboConfig?.tasks ?? {});
  let grown = true;
  while (grown) {
    grown = false;
    for (const [id, task] of tasks) {
      const own = /^(.+)#test:integration$/.exec(id)?.[1];
      if (own === undefined || out.has(own)) continue;
      const reaches = (task.dependsOn ?? []).some((dep) => {
        const other = /^([^#^]+)#/.exec(dep)?.[1];
        return other !== undefined && other !== own && out.has(other);
      });
      if (reaches) {
        out.add(own);
        grown = true;
      }
    }
  }
  return out;
}

/** The browser commands of a part. The browser suites always run in full (see the header). */
export function e2ePlan({ part }) {
  const spec = E2E_PARTS[part];
  if (spec === undefined) {
    throw new UsageError(
      `unknown browser part "${String(part)}" (${Object.keys(E2E_PARTS).join(', ')})`,
    );
  }
  const extra = [
    ...spec.projects.map((name) => `--project=${name}`),
    ...(spec.noDeps ? ['--no-deps'] : []),
    `--shard=${spec.shard}`,
  ];
  return [
    task(E2E_PACKAGE, 'test:e2e', extra),
    ...spec.staff.map(({ pkg, shard }) => task(pkg, 'test:e2e', [`--shard=${shard}`])),
  ];
}

/**
 * Findings for the browser assignment: every project of the config in exactly one project group,
 * each group sharded into parts that cover it once, and each staff suite's shards once each; the
 * packages with a `test:e2e` script exactly the main suite and the staff suites.
 */
export function e2eAssignmentProblems({ configProjects, e2ePackages, parts = E2E_PARTS }) {
  const problems = [];
  const assigned = new Set(Object.values(parts).flatMap((spec) => spec.projects));
  const config = new Set(configProjects);
  for (const name of config) {
    if (!assigned.has(name)) problems.push(`project "${name}" of ${E2E_CONFIG} is in no CI part`);
  }
  for (const name of assigned) {
    if (!config.has(name)) problems.push(`CI part project "${name}" is not in ${E2E_CONFIG}`);
  }
  const groups = new Map();
  for (const spec of Object.values(parts)) {
    const key = [...spec.projects].sort().join(',');
    const [index, total] = spec.shard.split('/').map(Number);
    const group = groups.get(key) ?? { total, seen: new Set() };
    if (group.total !== total || group.seen.has(index)) {
      problems.push(`project group ${key} has inconsistent shards`);
    }
    group.seen.add(index);
    groups.set(key, group);
  }
  for (const [key, group] of groups) {
    if (group.seen.size !== group.total) {
      problems.push(
        `project group ${key} runs ${String(group.seen.size)} of ${String(group.total)} shards`,
      );
    }
  }
  const allProjects = [...groups.keys()].flatMap((key) => key.split(','));
  if (new Set(allProjects).size !== allProjects.length) {
    problems.push('a project belongs to more than one project group');
  }
  const staff = Object.values(parts).flatMap((spec) => spec.staff);
  for (const name of STAFF_E2E_PACKAGES) {
    const shards = staff.filter(({ pkg }) => pkg === name).map(({ shard }) => shard);
    const all = shards.map((_, at) => `${String(at + 1)}/${String(shards.length)}`);
    if (shards.length === 0 || [...shards].sort().join(',') !== all.join(',')) {
      problems.push(`${name} does not run exactly once (shards: ${shards.join(', ') || 'none'})`);
    }
  }
  for (const { pkg } of staff) {
    if (!STAFF_E2E_PACKAGES.includes(pkg)) problems.push(`"${pkg}" is not a staff browser suite`);
  }
  const expected = [E2E_PACKAGE, ...STAFF_E2E_PACKAGES].sort();
  const found = [...e2ePackages].sort();
  if (found.join(',') !== expected.join(',')) {
    problems.push(
      `the packages with a test:e2e script are exactly ${expected.join(', ')} (found: ${found.join(', ') || 'none'})`,
    );
  }
  return problems;
}

export class UsageError extends Error {}

/** The workspace packages (`turbo ls`), optionally filtered, as `{ name, path }`. */
function workspacePackages(run, filter) {
  const args = ['exec', 'turbo', 'ls', '--output=json'];
  if (filter !== undefined) args.push(`--filter=${filter}`);
  const out = run('pnpm', args, { capture: true });
  if (out.status !== 0) throw new Error(`turbo ls failed (${String(out.status)})`);
  const parsed = JSON.parse(out.stdout.slice(out.stdout.indexOf('{')));
  return parsed.packages.items;
}

/** The names of the packages whose `package.json` has the script. */
function packagesWithScript(packages, script, root) {
  return packages
    .filter((item) => {
      const manifest = JSON.parse(readFileSync(join(root, item.path, 'package.json'), 'utf8'));
      return typeof manifest.scripts?.[script] === 'string';
    })
    .map((item) => item.name);
}

/** The direct dependency task ids of one task in Turborepo's graph (`--dry=json`). */
function taskDependencies(run, pkg, name) {
  const out = run('pnpm', ['exec', 'turbo', 'run', name, `--filter=${pkg}`, '--dry=json'], {
    capture: true,
  });
  if (out.status !== 0) throw new Error(`turbo --dry failed for ${pkg}#${name}`);
  const parsed = JSON.parse(out.stdout.slice(out.stdout.indexOf('{')));
  const own = parsed.tasks.find((entry) => entry.taskId === `${pkg}#${name}`);
  if (own === undefined) throw new Error(`${pkg}#${name} is not in Turborepo's graph`);
  return own.dependencies;
}

/** The argument lists one plan command expands to, in order. */
export function expand(command, dependenciesOf) {
  if (command.kind === 'turbo') return [['exec', 'turbo', ...command.args]];
  if (command.kind === 'pnpm') return [command.args];
  const deps = dependenciesOf(command.pkg, command.name);
  return [
    ...(deps.length > 0 ? [['exec', 'turbo', 'run', ...deps]] : []),
    [
      'exec',
      'turbo',
      'run',
      command.name,
      `--filter=${command.pkg}`,
      '--only',
      '--',
      ...command.extra,
    ],
  ];
}

/** Node stops a captured command at 1 MiB unless told otherwise; the list of browser tests is longer. */
const CAPTURE_MAX_BYTES = 64 * 1024 * 1024;

export function defaultRun(cmd, args, { capture = false, maxBuffer = CAPTURE_MAX_BYTES } = {}) {
  const result = spawnSync(cmd, args, {
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
    maxBuffer,
  });
  // a command cut off or never started: say why, and never pass on a 0 it may have ended with anyway
  if (result.error !== undefined) {
    console.error(`ci-suites ${cmd}: ${result.error.message}`);
    return { status: result.status || 1, stdout: result.stdout ?? '' };
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? '' };
}

export function main(argv, env = process.env, run = defaultRun, root = process.cwd()) {
  const [suite, flag] = argv;
  const planOnly = flag === '--plan';
  const part = env.CI_SUITE_PART;
  let plan;
  try {
    if (suite === 'integration') {
      const paths = changedPaths(env);
      const scope = suiteScope(paths) === 'affected' ? 'affected' : 'full';
      let affected;
      let integrationPackages = [];
      if (scope === 'affected') {
        const base = env.GITHUB_BASE_REF;
        affected = withTaskDependents(
          new Set(workspacePackages(run, `...[origin/${base}...HEAD]`).map((item) => item.name)),
          JSON.parse(readFileSync(join(root, 'turbo.json'), 'utf8')),
        );
        integrationPackages = packagesWithScript(workspacePackages(run), 'test:integration', root);
      }
      console.log(
        `ci-suites integration part=${String(part)} scope=${scope}${affected ? ` affected=${[...affected].sort().join(',') || 'none'}` : ''}`,
      );
      plan = integrationPlan({ part, scope, affected, integrationPackages });
    } else if (suite === 'e2e') {
      plan = e2ePlan({ part });
      const listed = run(
        'pnpm',
        [
          '--filter',
          E2E_PACKAGE,
          'exec',
          'playwright',
          'test',
          '--config',
          E2E_CONFIG,
          '--list',
          '--reporter=json',
        ],
        { capture: true },
      );
      if (listed.status !== 0) throw new Error('playwright --list failed');
      const report = JSON.parse(listed.stdout.slice(listed.stdout.indexOf('{')));
      const problems = e2eAssignmentProblems({
        configProjects: report.config.projects.map((project) => project.name),
        e2ePackages: packagesWithScript(workspacePackages(run), 'test:e2e', root),
      });
      if (problems.length > 0) {
        for (const problem of problems) console.error(`ci-suites FAIL ${problem}`);
        return 2;
      }
      console.log(`ci-suites e2e part=${String(part)} (every suite always runs in full)`);
    } else {
      throw new UsageError('usage: ci-suites.mjs integration|e2e [--plan]');
    }
  } catch (error) {
    console.error(`ci-suites ERROR ${error.message}`);
    return 2;
  }
  if (plan.length === 0) {
    console.log('ci-suites nothing to run: no affected package has suites in this part');
    return 0;
  }
  const dependenciesOf = (pkg, name) => taskDependencies(run, pkg, name);
  // each plan command runs even after an earlier one failed (so a failed shard does not hide the
  // staff suites' result); within a command, a failed dependency build stops it; the part fails
  // with the first failing code
  let failed = 0;
  for (const command of plan) {
    for (const args of expand(command, dependenciesOf)) {
      console.log(`ci-suites run: pnpm ${args.join(' ')}`);
      if (planOnly) continue;
      const result = run('pnpm', args);
      if (result.status !== 0) {
        if (failed === 0) failed = result.status;
        break;
      }
    }
  }
  return failed;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
