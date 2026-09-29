import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from './scan.js';
import {
  domainPackageJson,
  makeFixture,
  packageJson,
  removeFixture,
} from './test-support/fixture.js';
import { formatViolation } from './violation.js';

const roots: string[] = [];
const fixture = (...args: Parameters<typeof makeFixture>): string => {
  const root = makeFixture(...args);
  roots.push(root);
  return root;
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const failures = (root: string): string[] => scanWorkspace(root).failures.map(formatViolation);

describe('scanWorkspace', () => {
  test('the clean fixture scans without failure and resolves every import', () => {
    const scan = scanWorkspace(fixture());
    expect(scan.failures).toEqual([]);
    expect(scan.packages).toHaveLength(8);
    expect(scan.files).toHaveLength(18);
    expect(scan.edges).toHaveLength(15);
    expect(scan.edges.map((edge) => edge.target.kind).sort()).toEqual([
      ...Array<string>(2).fill('builtin'),
      ...Array<string>(6).fill('relative'),
      ...Array<string>(7).fill('workspace'),
    ]);
  });

  test('a workspace without a domain package fails closed', () => {
    const root = fixture(
      {},
      {
        'apps/api/package.json': packageJson('@fixora/api-fixture'),
        'apps/api/src/main.ts': 'export {};\n',
      },
    );
    expect(failures(root)).toEqual([
      'ARCH_SCAN_FAILED: no domain package found under domains/; there is nothing to enforce',
    ]);
  });

  test('a workspace without a source file fails closed', () => {
    const root = fixture({}, { 'domains/alpha/package.json': domainPackageJson('alpha') });
    expect(failures(root)).toEqual([
      'ARCH_SCAN_FAILED: no source file found in any workspace package; there is nothing to enforce',
    ]);
  });

  test('an unreadable manifest fails closed, and imports of that package become unresolvable', () => {
    expect(failures(fixture({ 'domains/beta/package.json': '{' }))).toEqual([
      expect.stringMatching(
        /^ARCH_SCAN_FAILED \[domains\/beta\/package\.json\]: package\.json cannot be read/,
      ),
      'ARCH_SCAN_FAILED [apps/api/src/main.ts:2] "@fixora/domain-beta/events": names a @fixora/ package that is not in the workspace',
    ]);
  });

  test('a syntax error and a specifier that is not a literal fail closed with their line', () => {
    const root = fixture({
      'domains/beta/src/domain/entities/broken.ts': "export const ok = 1;\nimport { from 'pkg';\n",
      'domains/gamma/src/domain/entities/dynamic.ts':
        "const name = 'x';\nexport const load = () => import(name);\n",
    });
    const result = failures(root);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatch(
      /^ARCH_SCAN_FAILED \[domains\/beta\/src\/domain\/entities\/broken\.ts:2\]: syntax error/,
    );
    expect(result[1]).toMatch(
      /^ARCH_SCAN_FAILED \[domains\/gamma\/src\/domain\/entities\/dynamic\.ts:2\]: dynamic-import has a module specifier that is not a string literal/,
    );
  });

  test('an import of a @fixora package that is not in the workspace fails closed', () => {
    const root = fixture({
      'apps/api/src/missing.ts':
        "import { x } from '@fixora/does-not-exist/deep';\nexport const y = x;\n",
    });
    expect(failures(root)).toEqual([
      'ARCH_SCAN_FAILED [apps/api/src/missing.ts:1] "@fixora/does-not-exist/deep": names a @fixora/ package that is not in the workspace',
    ]);
  });
});
