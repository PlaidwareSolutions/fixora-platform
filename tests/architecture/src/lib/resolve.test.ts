import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

import { packageNameOf, resolveSpecifier } from './resolve.js';
import type { SourceFile } from './source-files.js';
import type { WorkspacePackage } from './workspace.js';

// resolve, like resolveSpecifier, so the fixture root carries the drive letter on Windows.
const root = resolve('/', 'repo');

function pkg(
  dir: string,
  kind: WorkspacePackage['kind'],
  name: string,
  subpaths: readonly string[],
): WorkspacePackage {
  return {
    dir,
    absolute: join(root, dir),
    kind,
    name,
    exportsSubpaths: new Set(subpaths),
    exportsTargets: null,
    tsconfigPreset: null,
    webClient: false,
    nodeOnly: false,
    dependencyNames: [],
  };
}

const alpha = pkg('domains/alpha', 'domain', '@fixora/domain-alpha', ['', 'events']);
const shared = pkg('packages/shared', 'package', '@fixora/shared', ['']);
const packages = [alpha, shared];
const from: SourceFile = {
  path: 'domains/alpha/src/domain/entities/thing.ts',
  absolute: join(root, 'domains/alpha/src/domain/entities/thing.ts'),
  pkg: alpha,
};

const resolveFrom = (specifier: string) => resolveSpecifier(specifier, from, packages);

describe('resolveSpecifier', () => {
  test('relative paths resolve against the importing file and name the containing package', () => {
    expect(resolveFrom('./value.js')).toEqual({
      kind: 'relative',
      absolute: join(root, 'domains/alpha/src/domain/entities/value.js'),
      pkg: alpha,
    });
    expect(resolveFrom('../../../../../packages/shared/src/index.js')).toMatchObject({
      kind: 'relative',
      pkg: shared,
    });
    expect(resolveFrom('../../../../../../scripts/tool.mjs')).toMatchObject({
      kind: 'relative',
      pkg: null,
    });
    expect(resolveFrom('..')).toMatchObject({ kind: 'relative', pkg: alpha });
  });

  test('Node.js built-ins are recognised with and without the node: prefix', () => {
    expect(resolveFrom('node:fs')).toEqual({ kind: 'builtin' });
    expect(resolveFrom('fs')).toEqual({ kind: 'builtin' });
    expect(resolveFrom('node:test')).toEqual({ kind: 'builtin' });
  });

  test('workspace packages resolve by name with their subpath', () => {
    expect(resolveFrom('@fixora/domain-alpha')).toEqual({
      kind: 'workspace',
      pkg: alpha,
      subpath: '',
    });
    expect(resolveFrom('@fixora/domain-alpha/events')).toEqual({
      kind: 'workspace',
      pkg: alpha,
      subpath: 'events',
    });
    expect(resolveFrom('@fixora/domain-alpha/src/domain/entities/thing.js')).toEqual({
      kind: 'workspace',
      pkg: alpha,
      subpath: 'src/domain/entities/thing.js',
    });
  });

  test('an unknown @fixora name is reported as such, never as an external module', () => {
    expect(resolveFrom('@fixora/nope')).toEqual({
      kind: 'unknown-workspace',
      name: '@fixora/nope',
    });
    expect(resolveFrom('@fixora/nope/deep')).toEqual({
      kind: 'unknown-workspace',
      name: '@fixora/nope',
    });
  });

  test('third-party modules are identified by their package name', () => {
    expect(resolveFrom('typescript')).toEqual({ kind: 'external', name: 'typescript' });
    expect(resolveFrom('lodash/fp')).toEqual({ kind: 'external', name: 'lodash' });
    expect(resolveFrom('@vendor/sdk/sub/path')).toEqual({ kind: 'external', name: '@vendor/sdk' });
  });

  test('packageNameOf keeps the scope', () => {
    expect(packageNameOf('react')).toBe('react');
    expect(packageNameOf('react/jsx-runtime')).toBe('react');
    expect(packageNameOf('@scope/name')).toBe('@scope/name');
    expect(packageNameOf('@scope/name/deep/file.js')).toBe('@scope/name');
  });
});
