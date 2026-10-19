import { afterAll, describe, expect, test } from 'vitest';

import { testingEntryInRuntimeRule } from './testing-entry-in-runtime.js';
import { providerGraph } from '../provider-graph.js';
import { scanWorkspace } from '../scan.js';
import { packageJson, removeFixture } from '../test-support/fixture.js';
import { providerFixture } from '../test-support/provider-fixture.js';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeFixture(root);
});
const scan = (files: Record<string, string> = {}) => {
  const root = providerFixture({
    'packages/shared/package.json': packageJson('@fixora/shared', {
      exports: { '.': './dist/index.js', './testing': './dist/testing.js' },
    }),
    'packages/shared/src/testing.ts': "export * from './exclusive.js';",
    'packages/shared/src/exclusive.ts': 'export const fake = 1;',
    ...files,
  });
  roots.push(root);
  return scanWorkspace(root);
};

describe('testing entry isolation by resolved identity', () => {
  test('testing-exclusive closure is not a runtime seed', () => {
    const result = scan();
    expect(testingEntryInRuntimeRule(result)).toEqual([]);
    expect(providerGraph(result).testingOnly.has('packages/shared/src/exclusive.ts')).toBe(true);
  });
  test.each([
    "import '@fixora/shared/testing';",
    "import type { Fake } from '@fixora/shared/testing';",
    "export * from '@fixora/shared/testing';",
    "import('../../../packages/shared/src/testing.js');",
    "require('../../../packages/shared/src/testing.js');",
  ])('runtime cannot hide a testing entry spelling: %s', (source) => {
    expect(
      testingEntryInRuntimeRule(scan({ 'apps/api/src/illegal.ts': source })).some(
        (item) =>
          item.code === 'ARCH_TESTING_ENTRY_IN_RUNTIME' && item.message.includes('testing.ts'),
      ),
    ).toBe(true);
  });
  test.each(['x.test.ts', 'x.spec.ts', 'test-support/helper.ts'])(
    'runtime helper import remains forbidden: %s',
    (target) => {
      expect(
        testingEntryInRuntimeRule(
          scan({
            'apps/api/src/illegal.ts': `import './${target.replace(/\.ts$/, '.js')}';`,
            [`apps/api/src/${target}`]: 'export {};',
          }),
        ).length,
      ).toBeGreaterThan(0);
    },
  );
  test('self-import and cyclic barrels retain a root-to-target witness', () => {
    const result = testingEntryInRuntimeRule(
      scan({
        'packages/shared/src/index.ts': "export * from './a.js';",
        'packages/shared/src/a.ts': "export * from './b.js';",
        'packages/shared/src/b.ts':
          "export * from './a.js'; export * from '@fixora/shared/testing';",
      }),
    );
    expect(
      result.some(
        (item) =>
          item.message.includes('packages/shared/src/index.ts') &&
          item.message.includes('packages/shared/src/b.ts:1') &&
          item.message.includes('testing.ts'),
      ),
    ).toBe(true);
  });
  test('C intersection R remains runtime but direct entry stays forbidden', () => {
    const result = scan({
      'packages/shared/src/index.ts': "export * from './exclusive.js';",
      'packages/shared/src/exclusive.ts': "export * from './cycle.js';",
      'packages/shared/src/cycle.ts': "export * from './exclusive.js';",
    });
    expect(testingEntryInRuntimeRule(result)).toEqual([]);
    expect(providerGraph(result).testingOnly.has('packages/shared/src/exclusive.ts')).toBe(false);
    expect(providerGraph(result).runtime.has('packages/shared/src/cycle.ts')).toBe(true);
  });
});
