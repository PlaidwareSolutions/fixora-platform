import {
  baseFixtureFiles,
  makeFixture,
  packageJson,
  tsconfigJson,
  NODE_PRESET,
  LIBRARY_PRESET,
} from './fixture.js';
import type { FixtureFiles } from './fixture.js';
import type { ProviderSdkRegistration } from '../provider-sdks.js';

export function providerFixture(files: FixtureFiles = {}): string {
  return makeFixture(files, {
    ...baseFixtureFiles(),
    'packages/tsconfig/package.json': packageJson('@fixora/tsconfig'),
    'packages/tsconfig/base.json': '{}',
    'packages/tsconfig/library.json': '{"extends":"./base.json"}',
    'packages/tsconfig/node.json': '{"extends":"./library.json"}',
    'packages/tsconfig/next.json': '{"extends":"./library.json"}',
  });
}
export const EXAMPLE_SDK: ProviderSdkRegistration = {
  root: '@example/sdk',
  specifiers: ['@example/sdk', '@example/sdk/client'],
  packageName: '@fixora/platform-example',
  packageDir: 'platform/example',
  runtimeFiles: ['platform/example/src/adapter.ts'],
  testFiles: ['platform/example/src/adapter.test.ts', 'platform/example/src/test-support/admin.ts'],
  secretConfigFiles: ['platform/example/src/config.ts'],
  requirement: 'FIX-PLAT-008',
  owner: 'test fixture only',
  reason: 'Prove dedicated server boundaries without choosing a vendor.',
  exposure: { tag: 'server', subpath: 'server' },
};
export function exampleProviderFiles(nodeOnly = true): Record<string, string> {
  return {
    'platform/example/package.json': packageJson('@fixora/platform-example', {
      exports: {
        '.': './dist/index.js',
        './server': {
          types: './dist/server.d.ts',
          node: { import: './dist/server.js', require: './dist/server.js' },
          default: './dist/server.js',
        },
        './testing': './dist/testing.js',
      },
    }),
    'platform/example/tsconfig.json': tsconfigJson(nodeOnly ? NODE_PRESET : LIBRARY_PRESET),
    'platform/example/src/index.ts': 'export interface Port { read(): Promise<number> }',
    'platform/example/src/server.ts':
      "export { adapter } from './adapter.js'; export { config } from './config.js';",
    'platform/example/src/adapter.ts':
      "import sdk from '@example/sdk'; export const adapter = sdk;",
    'platform/example/src/config.ts': 'export const config = 1;',
    'platform/example/src/testing.ts': 'export const fake = 1;',
    'platform/example/src/adapter.test.ts':
      "import sdk from '@example/sdk/client'; export const testSdk = sdk;",
    'platform/example/src/test-support/admin.ts':
      "import sdk from '@example/sdk'; export const admin = sdk;",
  };
}
