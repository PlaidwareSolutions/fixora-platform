import { afterAll, describe, expect, test } from 'vitest';

import {
  permittedSdkImport,
  PROVIDER_SDKS,
  sdkFor,
  validateProviderRegistry,
} from './provider-sdks.js';
import type { ProviderSdkRegistration } from './provider-sdks.js';
import { scanWorkspace } from './scan.js';
import { removeFixture } from './test-support/fixture.js';
import {
  EXAMPLE_SDK,
  exampleProviderFiles,
  providerFixture,
} from './test-support/provider-fixture.js';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeFixture(root);
});
const fixture = (): ReturnType<typeof scanWorkspace> => {
  const root = providerFixture(exampleProviderFiles());
  roots.push(root);
  return scanWorkspace(root);
};
describe('governed SDK registry', () => {
  test('initial registry grants exactly pg and three named files, not a directory', () => {
    expect(PROVIDER_SDKS).toHaveLength(1);
    const pg = PROVIDER_SDKS[0];
    expect(pg).toBeDefined();
    if (pg === undefined) throw new Error('missing baseline');
    expect(pg.specifiers).toEqual(['pg']);
    expect(pg.runtimeFiles).toEqual(['platform/database/src/pg-driver.ts']);
    expect(pg.testFiles).toEqual([
      'platform/database/src/pg-driver.test.ts',
      'platform/database/src/test-support/pg-test-admin.ts',
    ]);
    expect(pg.secretConfigFiles).toEqual(['platform/database/src/config.ts']);
    expect(sdkFor('pg/sub')).toBe(pg);
    expect(permittedSdkImport(pg, 'platform/database/src/pg-driver.ts', 'pg')).toBe(true);
    expect(permittedSdkImport(pg, 'platform/database/src/pg-driver.ts', 'pg/sub')).toBe(false);
    expect(permittedSdkImport(pg, 'platform/database/src/test-support/sibling.ts', 'pg')).toBe(
      false,
    );
  });
  test('valid dedicated server registry has no scan failure', () => {
    expect(validateProviderRegistry(fixture(), [EXAMPLE_SDK])).toEqual([]);
  });
  test.each([
    { root: '*' },
    { specifiers: ['@example/sdk/*'] },
    { specifiers: [] },
    { runtimeFiles: [] },
    { runtimeFiles: ['platform/example/src/*.ts'] },
    { testFiles: ['platform/example/src/test-support/'] },
    { testFiles: ['apps/api/src/main.ts'] },
    { packageName: '@fixora/missing' },
    { owner: '' },
    { requirement: 'no' },
    { reason: '' },
    {
      exposure: {
        tag: 'legacy-database-root',
        baseline: '41b27493fedb4eb18d659a824d54c86a294e9d22',
      },
    },
    { exposure: { tag: 'server', subpath: 'other' } },
  ])('invalid record fails closed: %o', (patch) => {
    expect(
      validateProviderRegistry(fixture(), [{ ...EXAMPLE_SDK, ...patch } as ProviderSdkRegistration])
        .length,
    ).toBeGreaterThan(0);
  });
  test('duplicate SDKs and overlapping library classifications fail', () => {
    const scan = fixture();
    expect(validateProviderRegistry(scan, [EXAMPLE_SDK, EXAMPLE_SDK]).length).toBeGreaterThan(0);
    expect(
      validateProviderRegistry(
        scan,
        [EXAMPLE_SDK],
        [
          {
            root: EXAMPLE_SDK.root,
            specifiers: EXAMPLE_SDK.specifiers,
            sourceRoots: ['apps/api/src'],
            owner: 'fixture',
            reason: 'fixture',
            requirement: 'FIX-PLAT-008',
          },
        ],
      ).length,
    ).toBeGreaterThan(0);
  });
});
