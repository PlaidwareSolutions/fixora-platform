import { afterAll, describe, expect, test } from 'vitest';

import { scopedExternalImportRule } from './scoped-external-import.js';
import { scanWorkspace } from '../scan.js';
import { SCOPED_RUNTIME_PACKAGES } from '../scoped-external-imports.js';
import { packageJson, removeFixture } from '../test-support/fixture.js';
import { providerFixture } from '../test-support/provider-fixture.js';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeFixture(root);
});
const run = (files: Record<string, string> = {}) => {
  const root = providerFixture(files);
  roots.push(root);
  return scopedExternalImportRule(scanWorkspace(root));
};
describe('selected runtime external classification', () => {
  test.each(SCOPED_RUNTIME_PACKAGES)('unregistered SDK/library fails in selected %s', (dir) => {
    expect(
      run({
        [`${dir}/package.json`]: packageJson('@fixora/fixture-scope'),
        [`${dir}/src/unknown.ts`]: "import type { Unknown } from '@unregistered/sdk';",
      }),
    ).toMatchObject([{ code: 'ARCH_SCOPED_EXTERNAL_IMPORT', path: `${dir}/src/unknown.ts` }]);
  });
  test.each([
    'apps/api/src/x.test.ts',
    'apps/api/src/x.spec.ts',
    'apps/api/src/test-support/x.ts',
    'apps/api/vitest.config.ts',
    'platform/future/src/x.ts',
    'packages/shared/src/x.ts',
    'apps/web/src/x.ts',
  ])('test/tool/unselected unknown imports are outside this classifier: %s', (path) => {
    expect(
      run({
        [path]: "import '@unregistered/sdk';",
        'platform/future/package.json': packageJson('@fixora/future'),
      }),
    ).toEqual([]);
  });
  test('built-ins and published workspace entries are not external libraries', () => {
    expect(
      run({ 'apps/api/src/allowed.ts': "import 'fs'; import 'node:fs'; import '@fixora/shared';" }),
    ).toEqual([]);
  });
  test('reviewed non-provider entries grant exact literals only in named roots', () => {
    const root = providerFixture({
      'apps/api/src/library.ts': "import 'utility'; import 'utility/deep';",
    });
    roots.push(root);
    const result = scopedExternalImportRule(scanWorkspace(root), [
      {
        root: 'utility',
        specifiers: ['utility'],
        sourceRoots: ['apps/api/src'],
        requirement: 'FIX-PLAT-008',
        owner: 'fixture',
        reason: 'fixture',
      },
    ]);
    expect(result).toMatchObject([{ specifier: 'utility/deep' }]);
  });
  test('a shared testing/runtime module stays runtime and classified', () => {
    const result = run({
      'platform/audit/package.json': packageJson('@fixora/platform-audit', {
        exports: { '.': './dist/index.js', './testing': './dist/testing.js' },
      }),
      'platform/audit/src/index.ts': "export * from './shared.js';",
      'platform/audit/src/testing.ts':
        "export * from './shared.js'; export * from './exclusive.js';",
      'platform/audit/src/shared.ts': "import 'runtime-unknown';",
      'platform/audit/src/exclusive.ts': "import 'testing-unknown';",
    });
    expect(result).toMatchObject([
      { specifier: 'runtime-unknown', path: 'platform/audit/src/shared.ts' },
    ]);
  });
});
