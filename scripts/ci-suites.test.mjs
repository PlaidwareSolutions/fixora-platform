/** CI speed (2026-12): each CI part runs its share of the suites, and together the parts run all. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  API_PACKAGE,
  E2E_PACKAGE,
  E2E_PARTS,
  E2E_PROJECTS,
  INTEGRATION_PARTS,
  OWN_PART_PACKAGES,
  STAFF_E2E_PACKAGES,
  UsageError,
  defaultRun,
  e2eAssignmentProblems,
  e2ePlan,
  expand,
  integrationPlan,
  main,
  withTaskDependents,
} from './ci-suites.mjs';

import { readFileSync } from 'node:fs';

const turboConfig = JSON.parse(readFileSync(new URL('../turbo.json', import.meta.url), 'utf8'));

const integrationPackages = [API_PACKAGE, '@fixora/domain-commerce', '@fixora/worker'];

describe('the integration parts', () => {
  test('full scope: Commerce and the API in a part each, every other package and the restore drill in rest', () => {
    const plans = Object.fromEntries(
      INTEGRATION_PARTS.map((part) => [
        part,
        integrationPlan({ part, scope: 'full', integrationPackages }),
      ]),
    );
    assert.deepEqual(plans.rest, [
      {
        kind: 'turbo',
        args: [
          'run',
          'test:integration',
          '--concurrency=4',
          '--filter=!@fixora/domain-commerce',
          '--filter=!@fixora/api',
        ],
      },
      { kind: 'pnpm', args: ['test:integration:recovery'] },
    ]);
    assert.deepEqual(plans.commerce, [
      { kind: 'turbo', args: ['run', 'test:integration', '--filter=@fixora/domain-commerce'] },
    ]);
    assert.deepEqual(plans.api, [
      { kind: 'turbo', args: ['run', 'test:integration', '--filter=@fixora/api'] },
    ]);
  });

  test('affected scope: only the affected packages with suites, never the restore drill', () => {
    const affected = new Set(['@fixora/worker', API_PACKAGE, '@fixora/homeowner-web']);
    const rest = integrationPlan({
      part: 'rest',
      scope: 'affected',
      affected,
      integrationPackages,
    });
    assert.deepEqual(rest, [
      {
        kind: 'turbo',
        args: ['run', 'test:integration', '--concurrency=4', '--filter=@fixora/worker'],
      },
    ]);
    assert.equal(
      integrationPlan({ part: 'api', scope: 'affected', affected, integrationPackages }).length,
      1,
    );
    const commerce = { part: 'commerce', scope: 'affected', integrationPackages };
    assert.deepEqual(integrationPlan({ ...commerce, affected }), []);
    assert.equal(
      integrationPlan({ ...commerce, affected: new Set(['@fixora/domain-commerce']) }).length,
      1,
    );
    // a web-app-only change: nothing with integration suites is affected
    const webOnly = new Set(['@fixora/homeowner-web']);
    for (const part of INTEGRATION_PARTS) {
      assert.deepEqual(
        integrationPlan({ part, scope: 'affected', affected: webOnly, integrationPackages }),
        [],
      );
    }
  });

  test('any scope but affected runs everything; unknown parts and a missing set are refused', () => {
    for (const scope of ['full', 'docs', undefined]) {
      assert.equal(integrationPlan({ part: 'rest', scope, integrationPackages }).length, 2);
    }
    assert.throws(() => integrationPlan({ part: 'api-1', scope: 'full' }), UsageError);
    assert.throws(() => integrationPlan({ part: undefined, scope: 'full' }), UsageError);
    assert.throws(() => integrationPlan({ part: 'rest', scope: 'affected' }), UsageError);
  });
});

describe('the affected set follows turbo.json task dependencies (review M1)', () => {
  test('a change that reaches only the worker still runs the API suites, which start the worker', () => {
    // @fixora/domain-ecosystem is a dependency of the worker, not of the API
    const widened = withTaskDependents(
      new Set(['@fixora/domain-ecosystem', '@fixora/worker']),
      turboConfig,
    );
    assert.ok(widened.has(API_PACKAGE));
    assert.equal(
      integrationPlan({ part: 'api', scope: 'affected', affected: widened, integrationPackages })
        .length,
      1,
    );
  });

  test('nothing the API suites need: the set is unchanged', () => {
    const web = new Set(['@fixora/homeowner-web']);
    assert.deepEqual([...withTaskDependents(web, turboConfig)], ['@fixora/homeowner-web']);
    assert.deepEqual([...withTaskDependents(web, {})], ['@fixora/homeowner-web']);
  });
});

describe('the browser parts', () => {
  test('two halves of chromium and pwa, two halves of the technician projects without deps', () => {
    const extras = Object.keys(E2E_PARTS).map((part) => e2ePlan({ part })[0].extra.join(' '));
    assert.deepEqual(extras, [
      '--project=chromium --project=pwa --shard=1/2',
      '--project=chromium --project=pwa --shard=2/2',
      '--project=technician --project=technician-pwa --no-deps --shard=1/2',
      '--project=technician --project=technician-pwa --no-deps --shard=2/2',
    ]);
    for (const part of Object.keys(E2E_PARTS)) {
      assert.equal(e2ePlan({ part })[0].pkg, E2E_PACKAGE);
    }
    // each staff suite once: the management suite whole, the operations suite in two halves
    const staff = Object.keys(E2E_PARTS).map((part) =>
      e2ePlan({ part })
        .slice(1)
        .map(({ pkg, extra }) => [pkg, ...extra].join(' ')),
    );
    assert.deepEqual(staff, [
      ['@fixora/operations-web --shard=1/2'],
      [],
      ['@fixora/management-web --shard=1/1'],
      ['@fixora/operations-web --shard=2/2'],
    ]);
    assert.throws(() => e2ePlan({ part: '5' }), UsageError);
  });

  test('the assignment covers exactly the config projects and the test:e2e packages', () => {
    const e2ePackages = [E2E_PACKAGE, ...STAFF_E2E_PACKAGES];
    assert.deepEqual(e2eAssignmentProblems({ configProjects: E2E_PROJECTS, e2ePackages }), []);
    // a staff suite in no part, in two parts, or with a half missing or doubled fails
    const ops = '@fixora/operations-web';
    const mgmt = { pkg: '@fixora/management-web', shard: '1/1' };
    for (const [staff, problem] of [
      [[], '@fixora/management-web does not run exactly once (shards: none)'],
      [[mgmt, mgmt], '@fixora/management-web does not run exactly once (shards: 1/1, 1/1)'],
      [
        [mgmt, { pkg: ops, shard: '2/2' }],
        `${ops} does not run exactly once (shards: 1/2, 2/2, 2/2)`,
      ],
      [[mgmt, { pkg: '@fixora/x', shard: '1/1' }], '"@fixora/x" is not a staff browser suite'],
    ]) {
      const parts = { ...E2E_PARTS, 3: { ...E2E_PARTS[3], staff } };
      assert.deepEqual(
        e2eAssignmentProblems({ configProjects: E2E_PROJECTS, e2ePackages, parts }),
        [problem],
      );
    }
    assert.deepEqual(
      e2eAssignmentProblems({
        configProjects: E2E_PROJECTS,
        e2ePackages,
        parts: { ...E2E_PARTS, 1: { ...E2E_PARTS[1], staff: [] } },
      }),
      [`${ops} does not run exactly once (shards: 2/2)`],
    );
    // a new project, or a new browser suite, fails until it is given a part
    assert.ok(
      e2eAssignmentProblems({
        configProjects: [...E2E_PROJECTS, 'mobile'],
        e2ePackages,
      })[0].includes('"mobile"'),
    );
    assert.equal(
      e2eAssignmentProblems({
        configProjects: E2E_PROJECTS,
        e2ePackages: [...e2ePackages, '@fixora/homeowner-web'],
      }).length,
      1,
    );
    // a project removed from the config while still assigned
    assert.equal(
      e2eAssignmentProblems({ configProjects: ['chromium', 'pwa', 'technician'], e2ePackages })
        .length,
      1,
    );
  });
});

describe('running a plan', () => {
  test('a sharded task runs its dependencies first, then itself alone with the shard', () => {
    const lists = expand(
      { kind: 'task', pkg: API_PACKAGE, name: 'test:integration', extra: ['--shard=1/2'] },
      () => ['@fixora/worker#build', '@fixora/domain-commerce#build'],
    );
    assert.deepEqual(lists, [
      ['exec', 'turbo', 'run', '@fixora/worker#build', '@fixora/domain-commerce#build'],
      [
        'exec',
        'turbo',
        'run',
        'test:integration',
        `--filter=${API_PACKAGE}`,
        '--only',
        '--',
        '--shard=1/2',
      ],
    ]);
  });

  test('a part of one package fails with the exit code of its run', () => {
    for (const [part, pkg] of Object.entries(OWN_PART_PACKAGES)) {
      const calls = [];
      const run = (cmd, args) => {
        calls.push(args.join(' '));
        return { status: 3, stdout: '' };
      };
      assert.equal(
        main(['integration'], { GITHUB_EVENT_NAME: 'push', CI_SUITE_PART: part }, run),
        3,
      );
      assert.deepEqual(calls, [`exec turbo run test:integration --filter=${pkg}`]);
    }
  });

  test('a failed command does not stop the next command of the part; the part still fails', () => {
    const calls = [];
    const run = (cmd, args) => {
      calls.push(args.join(' '));
      return { status: args.includes('test:integration') ? 5 : 0, stdout: '' };
    };
    assert.equal(
      main(['integration'], { GITHUB_EVENT_NAME: 'push', CI_SUITE_PART: 'rest' }, run),
      5,
    );
    assert.deepEqual(calls, [
      `exec turbo run test:integration --concurrency=4 --filter=!@fixora/domain-commerce --filter=!${API_PACKAGE}`,
      'test:integration:recovery',
    ]);
  });

  test('a missing or unknown part is a usage error, never a silent pass', () => {
    const run = () => ({ status: 0, stdout: '' });
    assert.equal(main(['integration'], { GITHUB_EVENT_NAME: 'push' }, run), 2);
    assert.equal(main(['integration'], { GITHUB_EVENT_NAME: 'push', CI_SUITE_PART: 'x' }, run), 2);
    assert.equal(main(['other'], {}, run), 2);
  });
});

describe('reading what a command prints', () => {
  test('a list far over 1 MiB (the browser tests) is read whole', () => {
    const size = 5 * 1024 * 1024;
    const result = defaultRun(
      process.execPath,
      ['-e', `process.stdout.write('x'.repeat(${String(size)}))`],
      { capture: true },
    );
    assert.equal(result.status, 0);
    assert.equal(result.stdout.length, size);
  });

  test('a command that fails, or cannot be started, is never read as success', () => {
    assert.equal(
      defaultRun(process.execPath, ['-e', 'process.exit(3)'], { capture: true }).status,
      3,
    );
    assert.notEqual(defaultRun('no-such-command-here', [], { capture: true }).status, 0);
    // cut off, and it ends with 0 all the same
    const stubborn = `process.on('SIGTERM', () => {});
      process.stdout.write('x'.repeat(5000), () => setTimeout(() => process.exit(0), 200));`;
    const cutOff = defaultRun(process.execPath, ['-e', stubborn], {
      capture: true,
      maxBuffer: 1000,
    });
    assert.notEqual(cutOff.status, 0);
  });
});
