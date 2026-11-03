import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import {
  domainPackageJson,
  LIBRARY_PRESET,
  makeFixture,
  removeFixture,
  tsconfigJson,
} from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import {
  POLICY_VERSION_WRITE_IMPORTERS,
  policyVersionWriteImportRule,
} from './policy-version-write-import.js';

/** ARCH_POLICY_VERSION_WRITE_IMPORT (FIX-RISK-002 D16, AC-15; ADR-0010 PE-12). */
const SRC = 'domains/trust-risk/src';
const WRITE = `${SRC}/infrastructure/repositories/policy-version-repository.ts`;
const READ = `${SRC}/infrastructure/repositories/policy-version-read-repository.ts`;
const INTERFACE = `${SRC}/domain/aggregates/policy-version-repository.ts`;

/** A trust-risk package holding the write module, the read module and the same-named interface. */
const TRUST_RISK = {
  'domains/trust-risk/package.json': domainPackageJson('trust-risk'),
  'domains/trust-risk/tsconfig.json': tsconfigJson(LIBRARY_PRESET),
  [`${SRC}/contracts/public.ts`]: 'export const trustRisk = 1;\n',
  [`${SRC}/contracts/events.ts`]: "export const trustRiskEvent = 'X';\n",
  [INTERFACE]: 'export interface PolicyVersionRepository { readonly kind: string }\n',
  [READ]: 'export const readVersions = 1;\n',
  [WRITE]:
    "import { readVersions } from './policy-version-read-repository.js';\nexport const createPolicyVersionRepository = () => readVersions;\n",
};

const roots: string[] = [];
const run = (files: Record<string, string>): string[] => {
  const root = makeFixture({ ...TRUST_RISK, ...files });
  roots.push(root);
  return policyVersionWriteImportRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const FOUND = (path: string, line: number, specifier: string): string =>
  `ARCH_POLICY_VERSION_WRITE_IMPORT [${path}:${String(line)}] ${JSON.stringify(specifier)}: imports the policy-version write repository; only the five lifecycle command modules of domains/trust-risk/src/application/commands/ change a policy version (ADR-0010 PE-12), and reads use policy-version-read-repository`;

const IMPORT_WRITE = (from: string): string =>
  `import { createPolicyVersionRepository } from '${from}';\nexport const versions = createPolicyVersionRepository;\n`;

describe('ARCH_POLICY_VERSION_WRITE_IMPORT', () => {
  test('the five lifecycle command modules, the module itself, test files and the interface pass', () => {
    const files: Record<string, string> = {};
    for (const path of POLICY_VERSION_WRITE_IMPORTERS) {
      files[path] = IMPORT_WRITE('../../infrastructure/repositories/policy-version-repository.js');
    }
    expect(POLICY_VERSION_WRITE_IMPORTERS).toHaveLength(5);
    expect(
      run({
        ...files,
        [`${SRC}/application/commands/policy-commands.integration.test.ts`]: IMPORT_WRITE(
          '../../infrastructure/repositories/policy-version-repository.js',
        ),
        [`${SRC}/infrastructure/repositories/policy-fixtures.test-support.ts`]: IMPORT_WRITE(
          './policy-version-repository.js',
        ),
        [`${SRC}/application/queries/get-effective-policy.ts`]:
          "import type { PolicyVersionRepository } from '../../domain/aggregates/policy-version-repository.js';\nimport { readVersions } from '../../infrastructure/repositories/policy-version-read-repository.js';\nexport type R = PolicyVersionRepository;\nexport const reader = readVersions;\n",
      }),
    ).toEqual([]);
  });

  test('a query, a domain module, EvaluatePolicy and a composition entry importing it are each reported', () => {
    const query = `${SRC}/application/queries/list-policy-versions.ts`;
    const domain = `${SRC}/domain/state-machines/policy-resolution.ts`;
    const evaluate = `${SRC}/application/commands/evaluate-policy.ts`;
    const application = `${SRC}/contracts/application.ts`;
    expect(
      run({
        [query]: IMPORT_WRITE('../../infrastructure/repositories/policy-version-repository.js'),
        [domain]:
          "import type { createPolicyVersionRepository } from '../../infrastructure/repositories/policy-version-repository.js';\nexport type F = typeof createPolicyVersionRepository;\n",
        [evaluate]: IMPORT_WRITE('../../infrastructure/repositories/policy-version-repository'),
        [application]:
          "export { createPolicyVersionRepository } from '../infrastructure/repositories/policy-version-repository.js';\n",
      }),
    ).toEqual([
      FOUND(evaluate, 1, '../../infrastructure/repositories/policy-version-repository'),
      FOUND(query, 1, '../../infrastructure/repositories/policy-version-repository.js'),
      FOUND(application, 1, '../infrastructure/repositories/policy-version-repository.js'),
      FOUND(domain, 1, '../../infrastructure/repositories/policy-version-repository.js'),
    ]);
  });

  test('a *.spec.ts or another non-test name in the commands directory is not exempt', () => {
    const spec = `${SRC}/application/commands/create-policy-version.spec.ts`;
    const helper = `${SRC}/application/commands/command-support.ts`;
    expect(
      run({
        [spec]: IMPORT_WRITE('../../infrastructure/repositories/policy-version-repository.js'),
        [helper]: IMPORT_WRITE('../../infrastructure/repositories/policy-version-repository.js'),
      }),
    ).toEqual([
      FOUND(helper, 1, '../../infrastructure/repositories/policy-version-repository.js'),
      FOUND(spec, 1, '../../infrastructure/repositories/policy-version-repository.js'),
    ]);
  });
});
