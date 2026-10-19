import { afterAll, describe, expect, test } from 'vitest';

import { providerSdkOutsideAdapterRule } from './provider-sdk-outside-adapter.js';
import { scanWorkspace } from '../scan.js';
import { removeFixture } from '../test-support/fixture.js';
import {
  EXAMPLE_SDK,
  exampleProviderFiles,
  providerFixture,
} from '../test-support/provider-fixture.js';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeFixture(root);
});
const run = (files: Record<string, string> = {}) => {
  const root = providerFixture({ ...exampleProviderFiles(), ...files });
  roots.push(root);
  return providerSdkOutsideAdapterRule(scanWorkspace(root), [EXAMPLE_SDK]);
};

describe('exact SDK ownership', () => {
  test('only registered runtime/test/helper files may import approved literals', () => {
    expect(run()).toEqual([]);
  });
  const forms = [
    "import sdk from '@example/sdk';",
    "import type { Type } from '@example/sdk';",
    "export * from '@example/sdk';",
    "export type { Type } from '@example/sdk';",
    "import sdk = require('@example/sdk');",
    "type Type = import('@example/sdk').Type;",
    "if (false) import('@example/sdk');",
    "function unused() { require('@example/sdk'); }",
  ];
  test.each(forms)('all import forms count, including types/conditional loaders: %s', (source) => {
    const results = run({ 'apps/api/src/illegal.ts': source });
    expect(
      results.filter((item) => item.code === 'ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER'),
    ).toMatchObject([{ path: 'apps/api/src/illegal.ts', line: 1, specifier: '@example/sdk' }]);
  });
  test.each([
    'platform/example/src/second.ts',
    'platform/example/src/unlisted.test.ts',
    'platform/example/src/test-support/sibling.ts',
    'platform/example/vitest.config.ts',
    'domains/alpha/src/illegal.ts',
    'apps/web/src/illegal.ts',
    'packages/shared/src/illegal.ts',
  ])('no filename/directory exemption: %s', (path) => {
    expect(
      run({ [path]: "import '@example/sdk';" }).some(
        (item) => item.code === 'ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER' && item.path === path,
      ),
    ).toBe(true);
  });
  test('an unlisted SDK subpath fails even inside the approved adapter', () => {
    expect(
      run({ 'platform/example/src/adapter.ts': "import '@example/sdk/unlisted';" }).some(
        (item) => item.code === 'ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER',
      ),
    ).toBe(true);
  });
});
