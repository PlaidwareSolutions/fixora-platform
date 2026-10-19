import { afterAll, describe, expect, test } from 'vitest';

import { exportTargets, providerGraph, strictSource } from './provider-graph.js';
import { scanWorkspace } from './scan.js';
import { packageJson, removeFixture } from './test-support/fixture.js';
import { providerFixture } from './test-support/provider-fixture.js';

const roots: string[] = [];
const fixture = (files: Record<string, string> = {}): string => {
  const root = providerFixture(files);
  roots.push(root);
  return root;
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});
const failures = (files: Record<string, string>): string[] =>
  providerGraph(scanWorkspace(fixture(files)), []).failures.map((failure) => failure.message);

describe('strict provider graph resolution', () => {
  test('native JavaScript-only tooling needs no invented tsconfig', () => {
    expect(
      failures({
        'packages/js-only/package.json': packageJson('@fixora/js-only', {
          exports: { '.': './src/index.js' },
        }),
        'packages/js-only/src/index.js': 'export const value = 1;',
        'packages/js-only/src/index.test.ts': 'export const test = 1;',
        'packages/js-only/test/fixtures/unsafe/src/unsafe.ts': 'export const fixture = 1;',
      }),
    ).toEqual([]);
  });
  test('nonstandard workspace names and self-imports resolve through actual manifest exports', () => {
    const graph = providerGraph(
      scanWorkspace(
        fixture({
          'packages/other/package.json': packageJson('local-package', {
            exports: { '.': './dist/index.js', './testing': './dist/testing.js' },
          }),
          'packages/other/tsconfig.json': '{}',
          'packages/other/src/index.ts': "export * from 'local-package/testing';",
          'packages/other/src/testing.ts': 'export const fake = 1;',
          'apps/api/src/local.ts': "import 'local-package';",
        }),
      ),
      [],
    );
    expect(graph.failures).toEqual([]);
    expect(graph.outgoing.get('packages/other/src/index.ts')?.[0]?.targets[0]?.path).toBe(
      'packages/other/src/testing.ts',
    );
  });
  test('clean graph, type branches and cycles terminate', () => {
    const graph = providerGraph(
      scanWorkspace(
        fixture({
          'packages/shared/src/index.ts': "export * from './cycle.js';",
          'packages/shared/src/cycle.ts': "export * from './index.js';",
        }),
      ),
      [],
    );
    expect(graph.failures).toEqual([]);
    expect(graph.runtime.has('packages/shared/src/cycle.ts')).toBe(true);
  });

  test('all recognized nested export branches are unioned and null branches grant nothing', () => {
    expect([
      ...exportTargets({
        '.': {
          types: './dist/a.d.ts',
          node: { import: './dist/a.js', require: './dist/b.cjs' },
          browser: null,
          default: './dist/c.js',
        },
      }),
    ]).toEqual([['', ['./dist/a.d.ts', './dist/a.js', './dist/b.cjs', './dist/c.js']]]);
    const graph = providerGraph(
      scanWorkspace(
        fixture({
          'packages/shared/package.json': packageJson('@fixora/shared', {
            exports: {
              '.': {
                types: './dist/index.d.ts',
                node: { import: './dist/index.js', require: './dist/alternate.cjs' },
                default: './dist/index.js',
              },
            },
          }),
          'packages/shared/src/alternate.cts': 'export const alternate = 1;',
        }),
      ),
      [],
    );
    expect(graph.failures).toEqual([]);
    expect(graph.runtime.has('packages/shared/src/alternate.cts')).toBe(true);
  });
  test.each([
    { './*': './dist/*.js' },
    { '.': ['./dist/a.js'] },
    { '.': { custom: './dist/a.js' } },
    { '.': './dist/../escape.js' },
    { '.': './dist/a.js', default: './dist/b.js' },
    { '.': './dist/a.js?x' },
    { '.': '../a.js' },
    { '.': {} },
  ])('unsupported exports fail closed: %o', (exports) => {
    expect(
      failures({ 'packages/shared/package.json': packageJson('@fixora/shared', { exports }) })
        .length,
    ).toBeGreaterThan(0);
  });

  test.each([
    ['./a.ts', 'a.ts'],
    ['./a.tsx', 'a.tsx'],
    ['./a.mts', 'a.mts'],
    ['./a.cts', 'a.cts'],
    ['./a.js', 'a.ts'],
    ['./a.js', 'a.tsx'],
    ['./a.js', 'a.js'],
    ['./a.js', 'a.jsx'],
    ['./a.jsx', 'a.tsx'],
    ['./a.jsx', 'a.jsx'],
    ['./a.mjs', 'a.mts'],
    ['./a.mjs', 'a.mjs'],
    ['./a.cjs', 'a.cts'],
    ['./a.cjs', 'a.cjs'],
    ['./a', 'a.ts'],
    ['./a', 'a/index.cts'],
  ])('maps %s to unique source %s', (specifier, target) => {
    const graph = providerGraph(
      scanWorkspace(
        fixture({
          'packages/shared/src/index.ts': `export * from '${specifier}';`,
          [`packages/shared/src/${target}`]: 'export const value = 1;',
        }),
      ),
      [],
    );
    expect(graph.failures).toEqual([]);
  });

  test.each(['./a.js', './a'])('ambiguity is not first-match resolution (%s)', (specifier) => {
    expect(
      failures({
        'packages/shared/src/index.ts': `export * from '${specifier}';`,
        'packages/shared/src/a.ts': 'export {};',
        'packages/shared/src/a.js': 'export {};',
      }),
    ).toContain('provider graph: ambiguous source targets');
  });
  test.each([
    './missing.js',
    './asset.json',
    './style.css',
    './image.png',
    './addon.node',
    './mod.wasm',
    './a.js?raw',
    '#private',
    'https://example.invalid/a.js',
    '../../../../outside.ts',
    '@fixora/shared/private',
  ])('unsupported/missing module fails: %s', (specifier) => {
    expect(
      failures({ 'packages/shared/src/index.ts': `import '${specifier}';` }).length,
    ).toBeGreaterThan(0);
  });
  test('self imports use the manifest exports, not guessed deep source paths', () => {
    expect(failures({ 'packages/shared/src/self.ts': "import '@fixora/shared';" })).toEqual([]);
    expect(
      failures({
        'packages/shared/src/index.ts': "import '@fixora/shared/src/self';",
        'packages/shared/src/self.ts': 'export {};',
      }),
    ).toContain('provider graph: unexported workspace subpath or no usable export target');
  });
  test('null-only imported export has no usable target', () => {
    expect(
      failures({
        'packages/shared/package.json': packageJson('@fixora/shared', { exports: { '.': null } }),
      }),
    ).toContain('provider graph: unexported workspace subpath or no usable export target');
  });

  test.each([
    "require.resolve('pg');",
    "module.require('pg');",
    "module['require']('pg');",
    "const load = require; load('pg');",
    "const { require: load } = module; load('pg');",
    "require['resolve']('pg');",
    "globalThis['require']('pg');",
    "loader['createRequire']('pg');",
    "import { createRequire as load } from 'node:module';",
    'const load = createRequire(import.meta.url);',
    "eval('anything');",
    "new Function('anything');",
    "Function('anything');",
  ])('unsupported visible loader is not silently skipped: %s', (source) => {
    expect(failures({ 'apps/api/src/loader.ts': source })).toContain(
      'provider graph: unsupported visible module loader or dynamic code execution',
    );
  });

  test.each([
    { 'apps/api/tsconfig.json': '{"compilerOptions":{"paths":{"x":["x"]}}}' },
    { 'packages/tsconfig/base.json': '{"compilerOptions":{"baseUrl":"."}}' },
    { 'packages/tsconfig/base.json': '{"compilerOptions":{"customConditions":["x"]}}' },
    { 'packages/tsconfig/base.json': '{"extends":"./node.json"}' },
    { 'apps/api/tsconfig.json': '{"extends":"./missing.json"}' },
    {
      'apps/api/package.json': packageJson('@fixora/api-fixture', {
        imports: { '#x': './src/main.ts' },
      }),
    },
    { 'apps/api/vite.config.ts': 'export default { resolve: { alias: { private: "/x" } } };' },
    {
      'apps/api/package.json': packageJson('@fixora/api-fixture', {
        scripts: { start: 'custom-run main.ts' },
      }),
    },
    {
      'apps/api/package.json': packageJson('@fixora/api-fixture', {
        exports: { '.': './main.js' },
      }),
      'apps/api/main.js': 'export {};',
    },
  ] as Record<string, string>[])(
    'configuration cannot silently change required resolution: %o',
    (files) => {
      expect(failures(files).length).toBeGreaterThan(0);
    },
  );
  test('approved dist runtime script is traced back to src', () => {
    expect(
      failures({
        'apps/api/package.json': packageJson('@fixora/api-fixture', {
          scripts: { start: 'node dist/main.js run' },
        }),
      }),
    ).toEqual([]);
  });
  test('missing/unsupported exact source lookup fails', () => {
    expect(() => strictSource('/missing.ts', new Map())).toThrow('missing');
    expect(() => strictSource('/asset.json', new Map())).toThrow('non-source');
  });
});
