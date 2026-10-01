import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';

import {
  browserEntryReason,
  browserGraph,
  hasUseClientDirective,
  resolveRelativeModule,
  resolveWorkspaceEntry,
} from './browser-graph.js';
import { scanWorkspace } from './scan.js';
import type { SourceFile } from './source-files.js';
import { configPackageFiles, makeFixture, removeFixture } from './test-support/fixture.js';
import { discoverWorkspace } from './workspace.js';

const roots: string[] = [];
const fixture = (files: Parameters<typeof makeFixture>[0] = {}): string => {
  const root = makeFixture({ ...configPackageFiles(), ...files });
  roots.push(root);
  return root;
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const parse = (text: string): ts.SourceFile =>
  ts.createSourceFile('x.tsx', text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TSX);

describe('hasUseClientDirective', () => {
  test("recognises 'use client' in the directive prologue, with either quote", () => {
    expect(hasUseClientDirective(parse("'use client';\nexport const a = 1;\n"))).toBe(true);
    expect(hasUseClientDirective(parse('"use client";\nexport const a = 1;\n'))).toBe(true);
    expect(hasUseClientDirective(parse("// comment\n'use strict';\n'use client';\n"))).toBe(true);
  });

  test('ignores the string outside the prologue and other directives', () => {
    expect(hasUseClientDirective(parse("export const a = 1;\n'use client';\n"))).toBe(false);
    expect(hasUseClientDirective(parse("'use server';\nexport const a = 1;\n"))).toBe(false);
    expect(hasUseClientDirective(parse("const d = 'use client';\n"))).toBe(false);
    expect(hasUseClientDirective(parse(''))).toBe(false);
  });
});

describe('browserEntryReason', () => {
  const root = fixture();
  const { packages } = discoverWorkspace(root);
  const web = packages.find((pkg) => pkg.dir === 'apps/web');
  const file = (path: string): SourceFile => {
    if (web === undefined) throw new Error('fixture has no web client');
    return { path: `apps/web/${path}`, absolute: join(root, 'apps/web', path), pkg: web };
  };

  test('names the instrumentation-client entry at the root or under src', () => {
    expect(browserEntryReason(file('instrumentation-client.ts'))).toBe(
      'instrumentation-client entry',
    );
    expect(browserEntryReason(file('src/instrumentation-client.tsx'))).toBe(
      'instrumentation-client entry',
    );
    expect(browserEntryReason(file('src/lib/instrumentation-client.ts'))).toBeNull();
  });

  test('names every module under a pages directory', () => {
    expect(browserEntryReason(file('pages/index.tsx'))).toBe('pages directory');
    expect(browserEntryReason(file('src/pages/api/hello.ts'))).toBe('pages directory');
    expect(browserEntryReason(file('src/pages-helper.ts'))).toBeNull();
    expect(browserEntryReason(file('src/app/page.tsx'))).toBeNull();
  });
});

describe('resolveRelativeModule and resolveWorkspaceEntry', () => {
  const root = fixture({
    'apps/web/src/app/plain.js': 'export const plain = 1;\n',
    'apps/web/src/app/dir/index.ts': 'export const dir = 1;\n',
  });
  const scan = scanWorkspace(root);
  const files = new Map(scan.files.map((file) => [file.absolute, file] as const));
  const at = (path: string): string => join(root, path);

  test('a .js specifier stands for its TypeScript source, a bare one tries every extension and an index', () => {
    expect(resolveRelativeModule(at('apps/web/src/app/page.js'), files)).toMatchObject({
      kind: 'module',
      file: { path: 'apps/web/src/app/page.tsx' },
    });
    expect(resolveRelativeModule(at('apps/web/src/app/plain.js'), files)).toMatchObject({
      kind: 'module',
      file: { path: 'apps/web/src/app/plain.js' },
    });
    expect(resolveRelativeModule(at('apps/web/src/app/page'), files)).toMatchObject({
      kind: 'module',
      file: { path: 'apps/web/src/app/page.tsx' },
    });
    expect(resolveRelativeModule(at('apps/web/src/app/dir'), files)).toMatchObject({
      kind: 'module',
      file: { path: 'apps/web/src/app/dir/index.ts' },
    });
    expect(resolveRelativeModule(at('apps/web/src/app/page.tsx'), files)).toMatchObject({
      kind: 'module',
    });
  });

  test('an extension the scanner does not parse is an asset; a missing module is unresolved', () => {
    expect(resolveRelativeModule(at('apps/web/src/app/styles.css'), files)).toEqual({
      kind: 'asset',
    });
    expect(resolveRelativeModule(at('apps/web/src/app/data.json'), files)).toEqual({
      kind: 'asset',
    });
    expect(resolveRelativeModule(at('apps/web/src/app/missing.js'), files)).toMatchObject({
      kind: 'unresolved',
    });
  });

  test('a dist target maps to its src file; anything unreadable is unresolved with a reason', () => {
    const config = scan.packages.find((pkg) => pkg.dir === 'platform/config');
    const shared = scan.packages.find((pkg) => pkg.dir === 'packages/shared');
    if (config === undefined || shared === undefined) throw new Error('fixture packages missing');
    expect(resolveWorkspaceEntry(config, '', files)).toMatchObject({
      kind: 'module',
      file: { path: 'platform/config/src/index.ts' },
    });
    expect(resolveWorkspaceEntry(config, 'public', files)).toMatchObject({
      kind: 'module',
      file: { path: 'platform/config/src/public.ts' },
    });
    expect(resolveWorkspaceEntry(config, 'other', files)).toEqual({
      kind: 'unresolved',
      reason: '@fixora/platform-config has no readable exports target for "./other"',
    });
    expect(resolveWorkspaceEntry({ ...shared, exportsTargets: null }, '', files)).toEqual({
      kind: 'unresolved',
      reason: '@fixora/shared declares no exports map',
    });
    expect(
      resolveWorkspaceEntry(
        { ...shared, exportsTargets: new Map([['', './dist/nope.js']]) },
        '',
        files,
      ),
    ).toEqual({
      kind: 'unresolved',
      reason:
        'the exports target "./dist/nope.js" of @fixora/shared maps to no workspace source file',
    });
  });
});

describe('browserGraph', () => {
  test('collects roots, follows relative and workspace imports, skips type-only and server-only targets', () => {
    const root = fixture({
      'apps/web/src/app/widget.tsx':
        "'use client';\nimport { helper } from './helper.js';\nimport type { Thing } from './types.js';\nimport { shared } from '@fixora/shared';\nimport { audit } from '@fixora/platform-audit';\nexport const Widget = (t: Thing) => <p>{helper}{shared}{audit}{String(t)}</p>;\n",
      'apps/web/src/app/helper.ts': "export const helper = 'h';\n",
      'apps/web/src/app/types.ts': 'export type Thing = { readonly id: string };\n',
      'apps/web/src/instrumentation-client.ts': "export const boot = 'ok';\n",
    });
    const scan = scanWorkspace(root);
    const web = scan.packages.find((pkg) => pkg.dir === 'apps/web');
    if (web === undefined) throw new Error('fixture has no web client');
    const graph = browserGraph(scan, web);
    expect(graph.failures).toEqual([]);
    expect([...graph.modules.keys()].sort()).toEqual([
      'apps/web/src/app/helper.ts',
      'apps/web/src/app/widget.tsx',
      'apps/web/src/instrumentation-client.ts',
      'packages/shared/src/index.ts',
    ]);
    expect(graph.modules.get('apps/web/src/app/helper.ts')).toMatchObject({
      root: { path: 'apps/web/src/app/widget.tsx' },
      reason: "'use client' directive",
      via: { path: 'apps/web/src/app/widget.tsx' },
    });
    expect(graph.modules.get('apps/web/src/instrumentation-client.ts')).toMatchObject({
      reason: 'instrumentation-client entry',
      via: null,
    });
    expect(graph.edges.map((entry) => entry.edge.ref.specifier)).toEqual([
      './helper.js',
      '@fixora/shared',
      '@fixora/platform-audit',
    ]);
  });

  test('a web client without browser roots has an empty graph', () => {
    const scan = scanWorkspace(fixture());
    const web = scan.packages.find((pkg) => pkg.dir === 'apps/web');
    if (web === undefined) throw new Error('fixture has no web client');
    const graph = browserGraph(scan, web);
    expect(graph.modules.size).toBe(0);
    expect(graph.edges).toEqual([]);
    expect(graph.failures).toEqual([]);
  });
});
