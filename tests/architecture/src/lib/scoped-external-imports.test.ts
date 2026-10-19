import { expect, test } from 'vitest';

import {
  SCOPED_RUNTIME_PACKAGES,
  NON_PROVIDER_LIBRARIES,
  explicitTestFile,
} from './scoped-external-imports.js';
import { scanWorkspace } from './scan.js';
import { removeFixture } from './test-support/fixture.js';
import { providerFixture } from './test-support/provider-fixture.js';

test('scope is exactly three backends, eight named platforms and the new helper, not platform/*', () => {
  expect(SCOPED_RUNTIME_PACKAGES).toEqual([
    'apps/api',
    'apps/worker',
    'apps/ai-worker',
    'platform/audit',
    'platform/auth',
    'platform/config',
    'platform/database',
    'platform/errors',
    'platform/feature-flags',
    'platform/observability',
    'platform/policy',
    'platform/adapters',
  ]);
  expect(NON_PROVIDER_LIBRARIES).toEqual([]);
});
test('conventional source tests/helpers and tool configurations are explicit test contexts', () => {
  const root = providerFixture({
    'apps/api/src/a.test.ts': 'export {};',
    'apps/api/src/a.spec.mts': 'export {};',
    'apps/api/src/test-support/a.ts': 'export {};',
    'apps/api/vitest.integration.config.ts': 'export {};',
  });
  try {
    const scan = scanWorkspace(root);
    for (const file of scan.files.filter((item) =>
      /(?:a\.test|a\.spec|test-support|vitest\.integration)/.test(item.path),
    ))
      expect(explicitTestFile(file)).toBe(true);
    expect(
      scan.files
        .filter((item) => item.path === 'apps/api/src/main.ts')
        .every((file) => !explicitTestFile(file)),
    ).toBe(true);
  } finally {
    removeFixture(root);
  }
});
