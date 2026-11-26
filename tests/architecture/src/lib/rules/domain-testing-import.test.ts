import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import {
  domainPackageJson,
  makeFixture,
  packageJson,
  removeFixture,
} from '../test-support/fixture.js';
import { domainTestingImportRule } from './domain-testing-import.js';

const roots: string[] = [];
const scanOf = (files: Record<string, string>) => {
  const root = makeFixture({
    'domains/alpha/package.json': domainPackageJson('alpha'),
    'platform/payments/package.json': packageJson('@fixora/platform-payments', {
      exports: { '.': './src/index.ts', './testing': './src/testing.ts' },
    }),
    'platform/payments/src/index.ts': 'export const a = 1;\n',
    'platform/payments/src/testing.ts': 'export const fake = 1;\n',
    'domains/alpha/src/rules/fixtures.test-support.ts':
      "import { fake } from '@fixora/platform-payments/testing';\nexport const fixture = fake;\n",
    ...files,
  });
  roots.push(root);
  return scanWorkspace(root);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_DOMAIN_TESTING_IMPORT (FIX-COM-006 second review Maj3)', () => {
  test('a shipped domain module that imports a /testing entry or a *.test-support module fails', () => {
    const scan = scanOf({
      'domains/alpha/src/rules/a.ts':
        "import { fake } from '@fixora/platform-payments/testing';\nexport const f = fake;\n",
      'domains/alpha/src/rules/b.ts':
        "import { fixture } from './fixtures.test-support.js';\nexport const g = fixture;\n",
      // third review minor 6: a re-export, a dynamic import, another package's testing entry
      'domains/alpha/src/rules/c.ts': "export { fixture } from './fixtures.test-support.js';\n",
      'domains/alpha/src/rules/d.ts':
        "export const lazy = () => import('@fixora/platform-payments/testing');\n",
      'domains/alpha/src/rules/e.ts':
        "import type { X } from '@vendor/thing/testing';\nexport type Y = X;\n",
    });
    expect(scan.failures).toEqual([]);
    const found = domainTestingImportRule(scan);
    expect(found.map((v) => v.path).sort()).toEqual([
      'domains/alpha/src/rules/a.ts',
      'domains/alpha/src/rules/b.ts',
      'domains/alpha/src/rules/c.ts',
      'domains/alpha/src/rules/d.ts',
      'domains/alpha/src/rules/e.ts',
    ]);
    expect(found[0]?.code).toBe('ARCH_DOMAIN_TESTING_IMPORT');
  });

  test('test files and test-support modules may import both; the root entry is not this rule', () => {
    const scan = scanOf({
      'domains/alpha/src/rules/a.test.ts':
        "import { fixture } from './fixtures.test-support.js';\nimport { fake } from '@fixora/platform-payments/testing';\nexport const f = [fixture, fake];\n",
      'domains/alpha/src/rules/c.ts':
        "import { a } from '@fixora/platform-payments';\nexport const c = a;\n",
    });
    expect(domainTestingImportRule(scan)).toEqual([]);
  });

  test('a relative *.test-support import is refused even when it does not resolve', () => {
    const scan = scanOf({
      'domains/alpha/src/rules/f.ts':
        "import { gone } from './missing.test-support.js';\nexport const h = gone;\n",
    });
    expect(domainTestingImportRule(scan).map((v) => v.path)).toContain(
      'domains/alpha/src/rules/f.ts',
    );
  });
});
