import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import {
  NODE_PRESET,
  domainPackageJson,
  makeFixture,
  packageJson,
  removeFixture,
  tsconfigJson,
} from '../test-support/fixture.js';
import { deployableTestingImportRule } from './deployable-testing-import.js';

const roots: string[] = [];
const scanOf = (files: Record<string, string>) => {
  const root = makeFixture({
    'domains/alpha/package.json': domainPackageJson('alpha'),
    'platform/auth/package.json': packageJson('@fixora/platform-auth', {
      exports: { '.': './src/index.ts', './testing': './src/testing.ts' },
    }),
    'platform/auth/src/index.ts': 'export const a = 1;\n',
    'platform/auth/src/testing.ts': 'export const fake = 1;\n',
    'apps/svc/package.json': packageJson('@fixora/svc'),
    'apps/svc/tsconfig.json': tsconfigJson(NODE_PRESET),
    'apps/svc/src/test-support/double.ts': 'export const double = 1;\n',
    ...files,
  });
  roots.push(root);
  return scanWorkspace(root);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_DEPLOYABLE_TESTING_IMPORT (FIX-HO-001 AC-17)', () => {
  test('a shipped module that imports a /testing entry or its own test-support fails', () => {
    const scan = scanOf({
      'apps/svc/src/bootstrap.ts':
        "import { fake } from '@fixora/platform-auth/testing';\nexport const f = fake;\n",
      'apps/svc/src/composition.ts':
        "import { double } from './test-support/double.js';\nexport const d = double;\n",
    });
    expect(scan.failures).toEqual([]);
    const found = deployableTestingImportRule(scan);
    expect(found.map((v) => v.path).sort()).toEqual([
      'apps/svc/src/bootstrap.ts',
      'apps/svc/src/composition.ts',
    ]);
    expect(found.every((v) => v.code === 'ARCH_DEPLOYABLE_TESTING_IMPORT')).toBe(true);
  });

  test('test files and test-support modules may import both, and a non-testing entry is fine', () => {
    const scan = scanOf({
      'apps/svc/src/bootstrap.test.ts':
        "import { fake } from '@fixora/platform-auth/testing';\nexport const f = fake;\n",
      'apps/svc/src/test-support/compose.ts':
        "import { fake } from '@fixora/platform-auth/testing';\nimport { double } from './double.js';\nexport const c = [fake, double];\n",
      'apps/svc/src/main.ts': "import { a } from '@fixora/platform-auth';\nexport const m = a;\n",
    });
    expect(deployableTestingImportRule(scan)).toEqual([]);
  });
});
