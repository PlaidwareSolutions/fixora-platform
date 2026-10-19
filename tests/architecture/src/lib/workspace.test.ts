import { afterAll, describe, expect, test } from 'vitest';

import { makeFixture, packageJson, removeFixture } from './test-support/fixture.js';
import { discoverWorkspace, exportsSubpathsOf, exportsTargetsOf } from './workspace.js';

const roots: string[] = [];
const fixture = (...args: Parameters<typeof makeFixture>): string => {
  const root = makeFixture(...args);
  roots.push(root);
  return root;
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('discoverWorkspace', () => {
  test('retains the full exports conditions and runtime metadata without collapsing branches', () => {
    const exports = {
      '.': {
        types: './dist/index.d.ts',
        default: './dist/index.js',
        node: { require: './dist/node.cjs' },
      },
    };
    const imports = { '#private': './src/private.ts' };
    const scripts = { start: 'node dist/index.js' };
    const root = fixture({
      'packages/shared/package.json': packageJson('@fixora/shared', {
        exports,
        imports,
        scripts,
        bin: './dist/cli.js',
      }),
    });
    const pkg = discoverWorkspace(root).packages.find(
      (candidate) => candidate.dir === 'packages/shared',
    );
    expect(pkg).toMatchObject({
      rawExports: exports,
      manifestImports: imports,
      scripts,
      bin: './dist/cli.js',
    });
  });
  test('finds every package one level below the workspace directories, in a fixed order', () => {
    const { packages, problems } = discoverWorkspace(fixture());
    expect(problems).toEqual([]);
    expect(packages.map((pkg) => [pkg.dir, pkg.kind, pkg.name])).toEqual([
      ['apps/api', 'app', '@fixora/api-fixture'],
      ['apps/web', 'app', '@fixora/web-client'],
      ['domains/alpha', 'domain', '@fixora/domain-alpha'],
      ['domains/beta', 'domain', '@fixora/domain-beta'],
      ['domains/gamma', 'domain', '@fixora/domain-gamma'],
      ['platform/audit', 'platform', '@fixora/platform-audit'],
      ['platform/database', 'platform', '@fixora/platform-database'],
      ['packages/shared', 'package', '@fixora/shared'],
    ]);
  });

  test('web clients are the deployables that extend the Next.js preset', () => {
    const { packages } = discoverWorkspace(fixture());
    const web = packages.find((pkg) => pkg.dir === 'apps/web');
    const api = packages.find((pkg) => pkg.dir === 'apps/api');
    expect(web?.webClient).toBe(true);
    expect(api?.webClient).toBe(false);
  });

  test('the Node.js preset marks a package as server-only, by its tsconfig and nothing else', () => {
    const { packages } = discoverWorkspace(fixture());
    const by = (dir: string) => packages.find((pkg) => pkg.dir === dir);
    expect(by('platform/audit')?.nodeOnly).toBe(true);
    expect(by('platform/database')?.nodeOnly).toBe(true);
    expect(by('apps/api')?.nodeOnly).toBe(true);
    expect(by('apps/web')?.nodeOnly).toBe(false);
    expect(by('packages/shared')?.nodeOnly).toBe(false);
    expect(by('domains/alpha')?.nodeOnly).toBe(false);
    expect(by('packages/shared')?.tsconfigPreset).toBe('@fixora/tsconfig/library.json');
  });

  test('exports targets are read per subpath for the browser graph', () => {
    const { packages } = discoverWorkspace(fixture());
    const alpha = packages.find((pkg) => pkg.dir === 'domains/alpha');
    expect([...(alpha?.exportsTargets ?? [])]).toEqual([
      ['', './dist/contracts/public.js'],
      ['events', './dist/contracts/events.js'],
    ]);
    const shared = packages.find((pkg) => pkg.dir === 'packages/shared');
    expect([...(shared?.exportsTargets ?? [])]).toEqual([['', './dist/index.js']]);
  });

  test('exports maps and dependency fields are read from the manifest', () => {
    const root = fixture({
      'packages/shared/package.json': packageJson('@fixora/shared', {
        exports: { '.': './dist/index.js', './extra': './dist/extra.js' },
        dependencies: { typescript: 'catalog:' },
        devDependencies: { '@fixora/tsconfig': 'workspace:*' },
        peerDependencies: { react: 'catalog:' },
        optionalDependencies: { fsevents: 'catalog:' },
      }),
    });
    const shared = discoverWorkspace(root).packages.find((pkg) => pkg.dir === 'packages/shared');
    expect([...(shared?.exportsSubpaths ?? [])]).toEqual(['', 'extra']);
    expect(shared?.dependencyNames).toEqual([
      'typescript',
      '@fixora/tsconfig',
      'react',
      'fsevents',
    ]);
    const alpha = discoverWorkspace(root).packages.find((pkg) => pkg.dir === 'domains/alpha');
    expect([...(alpha?.exportsSubpaths ?? [])]).toEqual(['', 'events']);
  });

  test('directories without a manifest and ignored directories are skipped', () => {
    const root = fixture({
      'domains/README.md': '# domains\n',
      'domains/node_modules/junk/package.json': packageJson('@fixora/junk'),
      'packages/dist/package.json': packageJson('@fixora/built'),
    });
    const { packages, problems } = discoverWorkspace(root);
    expect(problems).toEqual([]);
    expect(packages.map((pkg) => pkg.name)).not.toContain('@fixora/junk');
    expect(packages.map((pkg) => pkg.name)).not.toContain('@fixora/built');
  });

  test('an unreadable or nameless manifest is a problem, not a silently skipped package', () => {
    const root = fixture({
      'domains/alpha/package.json': '{ not json',
      'packages/shared/package.json': JSON.stringify({ private: true }),
      'apps/api/tsconfig.json': '{ broken',
    });
    const { packages, problems } = discoverWorkspace(root);
    expect(problems.map((problem) => problem.path)).toEqual([
      'apps/api/tsconfig.json',
      'domains/alpha/package.json',
      'packages/shared/package.json',
    ]);
    expect(packages.map((pkg) => pkg.dir)).toEqual([
      'apps/web',
      'domains/beta',
      'domains/gamma',
      'platform/audit',
      'platform/database',
    ]);
  });
});

describe('exportsTargetsOf', () => {
  test('reads the exports shapes this repository uses and omits what it cannot read', () => {
    expect(exportsTargetsOf(undefined)).toBeNull();
    expect(exportsTargetsOf(null)).toBeNull();
    expect(exportsTargetsOf(['./a.js'])).toBeNull();
    expect([...(exportsTargetsOf('./index.js') ?? [])]).toEqual([['', './index.js']]);
    expect([...(exportsTargetsOf({}) ?? [])]).toEqual([]);
    expect([
      ...(exportsTargetsOf({
        '.': { types: './dist/index.d.ts', default: './dist/index.js' },
        './public': './dist/public.js',
        './odd': { types: './dist/odd.d.ts' },
        './wrong': 7,
      }) ?? []),
    ]).toEqual([
      ['', './dist/index.js'],
      ['public', './dist/public.js'],
    ]);
    expect([...(exportsTargetsOf({ import: './a.js', default: './b.js' }) ?? [])]).toEqual([
      ['', './b.js'],
    ]);
    expect([...(exportsTargetsOf({ import: './a.js' }) ?? [])]).toEqual([['', './a.js']]);
  });
});

describe('exportsSubpathsOf', () => {
  test('normalises every exports shape', () => {
    expect(exportsSubpathsOf(undefined)).toBeNull();
    expect(exportsSubpathsOf(null)).toBeNull();
    expect(exportsSubpathsOf('./index.js')).toEqual(new Set(['']));
    expect(exportsSubpathsOf({})).toEqual(new Set());
    expect(exportsSubpathsOf({ '.': './a.js', './events': './b.js' })).toEqual(
      new Set(['', 'events']),
    );
    expect(exportsSubpathsOf({ import: './a.js', default: './b.js' })).toEqual(new Set(['']));
    expect(exportsSubpathsOf(['./a.js'])).toBeNull();
  });
});
