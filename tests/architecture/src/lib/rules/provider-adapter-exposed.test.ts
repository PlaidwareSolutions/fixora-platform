import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, test } from 'vitest';

import { providerAdapterExposedRule } from './provider-adapter-exposed.js';
import { browserServerImportRule } from './browser-server-import.js';
import { providerSdkOutsideAdapterRule } from './provider-sdk-outside-adapter.js';
import { scanWorkspace } from '../scan.js';
import { packageJson, removeFixture } from '../test-support/fixture.js';
import {
  EXAMPLE_SDK,
  exampleProviderFiles,
  providerFixture,
} from '../test-support/provider-fixture.js';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeFixture(root);
});
const scan = (files: Record<string, string> = {}) => {
  const root = providerFixture(files);
  roots.push(root);
  return scanWorkspace(root);
};

describe('new concrete adapters require dedicated server exports', () => {
  test.each([true, false])(
    'safe root/testing and dedicated server pass (Node preset=%s)',
    (nodeOnly) => {
      expect(
        providerAdapterExposedRule(scan(exampleProviderFiles(nodeOnly)), [EXAMPLE_SDK]),
      ).toEqual([]);
    },
  );
  test.each(['index.ts', 'testing.ts'])(
    'nonserver entry %s cannot re-export a concrete adapter',
    (entry) => {
      expect(
        providerAdapterExposedRule(
          scan({
            ...exampleProviderFiles(),
            [`platform/example/src/${entry}`]: "export * from './adapter.js';",
          }),
          [EXAMPLE_SDK],
        ),
      ).toMatchObject([{ code: 'ARCH_PROVIDER_ADAPTER_EXPOSED' }]);
    },
  );
  test('Node preset does not exempt the root and missing server is not silently accepted', () => {
    const result = scan({
      ...exampleProviderFiles(),
      'platform/example/package.json': packageJson('@fixora/platform-example', {
        exports: { '.': './dist/adapter.js' },
      }),
    });
    expect(providerAdapterExposedRule(result, [EXAMPLE_SDK]).length).toBeGreaterThan(0);
    expect(
      providerSdkOutsideAdapterRule(result, [EXAMPLE_SDK]).some(
        (item) => item.code === 'ARCH_SCAN_FAILED',
      ),
    ).toBe(true);
  });
  test('cross-workspace cyclic barrels expose a registered secret config', () => {
    const result = scan({
      ...exampleProviderFiles(false),
      'platform/example/src/index.ts': "export * from '@fixora/shared';",
      'packages/shared/src/index.ts': "export * from './cycle.js';",
      'packages/shared/src/cycle.ts':
        "export * from './index.js'; export * from '../../../platform/example/src/config.js';",
    });
    expect(
      providerAdapterExposedRule(result, [EXAMPLE_SDK]).some(
        (item) => item.message.includes('config.ts') && item.message.includes('cycle.ts:1'),
      ),
    ).toBe(true);
  });
  test('alternate exports branches cannot conceal SDK exposure', () => {
    const result = scan({
      ...exampleProviderFiles(false),
      'platform/example/package.json': packageJson('@fixora/platform-example', {
        exports: {
          '.': { default: './dist/index.js', node: './dist/adapter.js' },
          './server': './dist/server.js',
        },
      }),
    });
    expect(
      providerAdapterExposedRule(result, [EXAMPLE_SDK]).some(
        (item) => item.code === 'ARCH_PROVIDER_ADAPTER_EXPOSED',
      ),
    ).toBe(true);
  });
  test.each([
    "import '@fixora/platform-example/server';",
    "import '../../../platform/example/src/server.js';",
    "import '../../../platform/example/src/config.js';",
  ])('browser cannot enter registered server identity by spelling: %s', (source) => {
    const result = scan({
      ...exampleProviderFiles(false),
      'apps/web/src/illegal.ts': `'use client'; ${source}`,
    });
    expect(
      browserServerImportRule(result, [EXAMPLE_SDK]).some(
        (item) => item.code === 'ARCH_BROWSER_SERVER_IMPORT',
      ),
    ).toBe(true);
  });
  test('browser type erasure remains distinct from provider exposure type edges', () => {
    const result = scan({
      ...exampleProviderFiles(false),
      'apps/web/src/illegal.ts':
        "'use client'; import type { Port } from '@fixora/platform-example/server';",
    });
    expect(browserServerImportRule(result, [EXAMPLE_SDK])).toEqual([]);
  });
});

const legacyRoot = readFileSync(
  new URL('../../../../../platform/database/src/index.ts', import.meta.url),
  'utf8',
);
function legacyFiles(): Record<string, string> {
  return {
    ...Object.fromEntries(
      [
        'config',
        'schemas',
        'verify',
        'errors',
        'migrations/errors',
        'transaction/transaction',
        'transaction/params',
        'transaction/errors',
      ].map((path) => [`platform/database/src/${path}.ts`, 'export const stub = 1;']),
    ),
    'platform/database/package.json': packageJson('@fixora/platform-database', {
      exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    }),
    'platform/database/src/index.ts': legacyRoot,
    'platform/database/src/database.ts':
      "import type { Config } from './config.js'; import { driver } from './pg-driver.js'; export const db = driver;",
    'platform/database/src/pg-driver.ts': "import pg from 'pg'; export const driver = pg;",
    'platform/database/src/pg-driver.test.ts': "import 'pg';",
    'platform/database/src/test-support/pg-test-admin.ts': "import 'pg';",
  };
}
describe('the legacy database exemption is an exact tuple, not a broad SDK/root exception', () => {
  test('unchanged public signature and seven-edge protected graph pass; comments/bodies may change', () => {
    const result = scan({
      ...legacyFiles(),
      'platform/database/src/index.ts': `// harmless comment\nconst harmless = 1; void harmless;\n${legacyRoot}`,
      'platform/database/src/schemas.ts': 'export const differentBody = 2;',
    });
    expect(providerSdkOutsideAdapterRule(result)).toEqual([]);
    expect(providerAdapterExposedRule(result)).toEqual([]);
  });
  test.each([
    { 'platform/database/src/index.ts': `${legacyRoot}\nexport { driver } from './pg-driver.js';` },
    {
      'platform/database/src/index.ts': `${legacyRoot}\nexport type { Extra } from './config.js';`,
    },
    {
      'platform/database/src/database.ts':
        "export * from './extra.js'; import type { Config } from './config.js'; import './pg-driver.js';",
      'platform/database/src/extra.ts': "import './pg-driver.js';",
    },
    { 'platform/database/src/database.ts': "import './config.js'; import './pg-driver.js';" },
    {
      'platform/database/package.json': packageJson('@fixora/platform-database', {
        exports: { '.': './dist/index.js' },
      }),
    },
    { 'platform/database/tsconfig.json': '{"extends":"@fixora/tsconfig/library.json"}' },
    {
      'platform/database/src/index.ts': legacyRoot.replace(
        "export { createDatabase } from './database.js';",
        '',
      ),
    },
  ] as Record<string, string>[])('signature/route/target/server-only drift fails: %o', (files) => {
    expect(
      providerAdapterExposedRule(scan({ ...legacyFiles(), ...files })).some(
        (item) => item.code === 'ARCH_PROVIDER_ADAPTER_EXPOSED',
      ),
    ).toBe(true);
  });
  test('another SDK importer, including a test sibling, is not grandfathered', () => {
    expect(
      providerSdkOutsideAdapterRule(
        scan({ ...legacyFiles(), 'platform/database/src/test-support/other.ts': "import 'pg';" }),
      ).some((item) => item.code === 'ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER'),
    ).toBe(true);
  });
  test('a new exported subpath is not another legacy root exemption', () => {
    const result = scan({
      ...legacyFiles(),
      'platform/database/package.json': packageJson('@fixora/platform-database', {
        exports: {
          '.': { types: './dist/index.d.ts', default: './dist/index.js' },
          './extra': './dist/pg-driver.js',
        },
      }),
    });
    expect(providerAdapterExposedRule(result).length).toBeGreaterThan(1);
  });
  test('existing browser/database prohibition still rejects legacy root', () => {
    expect(
      browserServerImportRule(
        scan({
          ...legacyFiles(),
          'apps/web/src/illegal.ts': "'use client'; import '@fixora/platform-database';",
        }),
      ).some((item) => item.code === 'ARCH_BROWSER_SERVER_IMPORT'),
    ).toBe(true);
  });
});
