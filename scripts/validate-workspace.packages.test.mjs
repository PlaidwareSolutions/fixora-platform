/**
 * FIX-REPO-003 validator tests: the workspace package contract. One positive run against the
 * repository, one against the fixture, and one deliberate violation per rule (AC-03).
 */
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { APPROVED_WORKSPACE_GLOBS, validateWorkspace } from './validate-workspace.mjs';
import { editJson, makeFixture, workspaceYaml, write } from './test-support/workspace-fixture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

const CANONICAL_PACKAGES = [
  'apps/ai-worker',
  'apps/api',
  'apps/contractor',
  'apps/homeowner',
  'apps/management',
  'apps/operations',
  'apps/technician',
  'apps/worker',
  'domains/commerce',
  'domains/customer-identity',
  'domains/diagnosis-ai',
  'domains/ecosystem',
  'domains/engagement',
  'domains/growth',
  'domains/home-intelligence',
  'domains/intelligence',
  'domains/marketplace-fulfillment',
  'domains/marketplace-supply',
  'domains/operations',
  'domains/service-execution',
  'domains/trust-risk',
  'packages/api-client',
  'packages/auth-client',
  'packages/design-system',
  'packages/eslint-config',
  'packages/event-types',
  'packages/money',
  'packages/observability',
  'packages/shared-types',
  'packages/staff-shell',
  'packages/test-utils',
  'packages/tsconfig',
  'packages/ui',
  'packages/validation',
  'platform/adapters',
  'platform/api-contract',
  'platform/audit',
  'platform/auth',
  'platform/auth-stytch',
  'platform/business-settings',
  'platform/config',
  'platform/database',
  'platform/errors',
  'platform/events',
  'platform/feature-flags',
  'platform/idempotency',
  'platform/integrations',
  'platform/notifications',
  'platform/observability',
  'platform/outbox',
  'platform/payments',
  // FIX-COM-006 Part 2 (ADR-0021): the Stripe Connect adapter of the payments ports
  'platform/payments-stripe',
  'platform/policy',
  'platform/queues',
  'platform/realtime',
  'platform/retention',
  'platform/scheduler',
  'platform/security',
  'platform/storage',
  'platform/webhooks',
  'tests/architecture',
  'tests/e2e',
];

const codes = (result) => result.findings.map((finding) => finding.code);
const messagesFor = (result, code) =>
  result.findings.filter((finding) => finding.code === code).map((finding) => finding.message);

describe('FIX-REPO-003 workspace package contract', () => {
  const fixtures = [];
  const fixture = (mutate) => {
    const root = makeFixture(mutate);
    fixtures.push(root);
    return root;
  };
  after(() => {
    for (const root of fixtures) rmSync(root, { recursive: true, force: true });
  });

  test('the repository passes and contains exactly the eight deployables, thirteen domains, thirteen shared packages (FIX-COM-001 added packages/money, ADR-0018 M-14; FIX-SEC-005 Part 2b added packages/staff-shell, OD-W8-28 A), the architecture test suite and the browser end-to-end suite (FIX-HO-001)', () => {
    const result = validateWorkspace(repoRoot);
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.packages, CANONICAL_PACKAGES);
  });

  test('a fully valid package passes', () => {
    const result = validateWorkspace(fixture());
    assert.deepEqual(result.findings, []);
    assert.ok(result.packages.includes('packages/example'));
  });

  test('a publishable (non-private) package is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'packages/example/package.json', (json) => {
          json.private = false;
        }),
      ),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_NOT_PRIVATE'));
  });

  test('a package that is not an ES module is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'packages/example/package.json', (json) => {
          delete json.type;
        }),
      ),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_TYPE_MODULE'));
  });

  test('a package without an exports map is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'packages/example/package.json', (json) => {
          delete json.exports;
          json.main = './dist/index.js';
        }),
      ),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_EXPORTS_MISSING'));
  });

  test('an internal dependency pinned by version instead of workspace:* is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'packages/example/package.json', (json) => {
          json.devDependencies['@fixora/tsconfig'] = '0.0.0';
          json.devDependencies['@fixora/eslint-config'] = 'workspace:^';
        }),
      ),
    );
    const messages = messagesFor(result, 'REPO_PACKAGE_INTERNAL_DEP_PROTOCOL');
    assert.equal(messages.length, 2);
    assert.ok(messages.some((message) => message.includes('@fixora/tsconfig')));
    assert.ok(messages.some((message) => message.includes('@fixora/eslint-config')));
  });

  test('an external dependency outside the pnpm catalog is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'packages/example/package.json', (json) => {
          json.devDependencies.eslint = '^10.0.0';
          json.dependencies = { zod: 'latest' };
        }),
      ),
    );
    const messages = messagesFor(result, 'REPO_PACKAGE_EXTERNAL_DEP_PROTOCOL');
    assert.equal(messages.length, 2);
    assert.ok(messages.some((message) => message.includes('dependencies.zod')));
  });

  test('test-utils or another tooling package as a runtime dependency is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'packages/example/package.json', (json) => {
          json.dependencies = { '@fixora/test-utils': 'workspace:*' };
          delete json.devDependencies['@fixora/test-utils'];
        }),
      ),
    );
    const messages = messagesFor(result, 'REPO_PACKAGE_TOOLING_DEP_NOT_DEV');
    assert.equal(messages.length, 1);
    assert.match(messages[0], /@fixora\/test-utils .* devDependencies/);
    assert.ok(
      !codes(result).includes('REPO_PACKAGE_INTERNAL_DEP_PROTOCOL'),
      'protocol itself was valid',
    );
  });

  test('a tsconfig that does not extend the shared presets is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(
          root,
          'packages/example/tsconfig.json',
          '{ "compilerOptions": { "strict": false } }\n',
        ),
      ),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_TSCONFIG_EXTENDS'));
  });

  test('an unparseable tsconfig is reported, not thrown', () => {
    const result = validateWorkspace(
      fixture((root) => write(root, 'packages/example/tsconfig.json', '{ extends: nope')),
    );
    assert.ok(codes(result).includes('REPO_PACKAGE_TSCONFIG_INVALID'));
  });

  test('a package with source but no build or typecheck script is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'packages/example/package.json', (json) => {
          delete json.scripts.build;
          delete json.scripts.typecheck;
        }),
      ),
    );
    const messages = messagesFor(result, 'REPO_PACKAGE_SCRIPT_MISSING');
    assert.deepEqual(messages.map((message) => /"([a-z:]+)"/.exec(message)[1]).sort(), [
      'build',
      'typecheck',
    ]);
  });

  test('a package with test files but no test script is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'packages/example/package.json', (json) => {
          delete json.scripts.test;
        }),
      ),
    );
    assert.ok(messagesFor(result, 'REPO_PACKAGE_SCRIPT_MISSING').some((m) => m.includes('"test"')));
  });

  test('a package without tests may omit the test script', () => {
    const result = validateWorkspace(
      fixture((root) => {
        rmSync(`${root}/packages/example/src/index.test.ts`);
        editJson(root, 'packages/example/package.json', (json) => {
          delete json.scripts.test;
        });
      }),
    );
    assert.deepEqual(result.findings, []);
  });

  test('a package without a lint script is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        editJson(root, 'packages/example/package.json', (json) => {
          delete json.scripts.lint;
        }),
      ),
    );
    assert.ok(messagesFor(result, 'REPO_PACKAGE_SCRIPT_MISSING').some((m) => m.includes('"lint"')));
  });

  test('a workspace file without strict catalog mode is rejected', () => {
    const result = validateWorkspace(
      fixture((root) =>
        write(
          root,
          'pnpm-workspace.yaml',
          workspaceYaml(APPROVED_WORKSPACE_GLOBS, 'engineStrict: true\nsaveExact: true\n'),
        ),
      ),
    );
    assert.ok(
      messagesFor(result, 'REPO_PNPM_SETTING').some((m) => m.includes('catalogMode: strict')),
    );
  });
});
