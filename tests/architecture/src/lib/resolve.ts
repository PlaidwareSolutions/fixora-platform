import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, resolve, sep } from 'node:path';

import { WORKSPACE_SCOPE } from './constants.js';
import type { SourceFile } from './source-files.js';
import type { WorkspacePackage } from './workspace.js';

/** What a module specifier points at, as far as the rules need to know. */
export type Target =
  /** A path; `pkg` is the workspace package containing it, or `null` when it lies outside every package. */
  | { readonly kind: 'relative'; readonly absolute: string; readonly pkg: WorkspacePackage | null }
  | { readonly kind: 'builtin' }
  /** A `@fixora/*` package; `subpath` is `''` for its root entry point, else the subpath after the name. */
  | { readonly kind: 'workspace'; readonly pkg: WorkspacePackage; readonly subpath: string }
  /** A `@fixora/*` name that no workspace package carries. */
  | { readonly kind: 'unknown-workspace'; readonly name: string }
  /** A third-party module, identified by its package name. */
  | { readonly kind: 'external'; readonly name: string };

export function packageContaining(
  absolute: string,
  packages: readonly WorkspacePackage[],
): WorkspacePackage | null {
  return (
    packages.find((pkg) => absolute === pkg.absolute || absolute.startsWith(pkg.absolute + sep)) ??
    null
  );
}

function isPathSpecifier(specifier: string): boolean {
  return (
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    isAbsolute(specifier)
  );
}

/** The package part of a bare specifier: `@scope/name` or `name`. */
export function packageNameOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

export function resolveSpecifier(
  specifier: string,
  from: SourceFile,
  packages: readonly WorkspacePackage[],
): Target {
  if (isPathSpecifier(specifier)) {
    const absolute = resolve(dirname(from.absolute), specifier);
    return { kind: 'relative', absolute, pkg: packageContaining(absolute, packages) };
  }
  if (isBuiltin(specifier)) return { kind: 'builtin' };
  const name = packageNameOf(specifier);
  if (name.startsWith(WORKSPACE_SCOPE)) {
    const pkg = packages.find((candidate) => candidate.name === name);
    if (pkg === undefined) return { kind: 'unknown-workspace', name };
    return { kind: 'workspace', pkg, subpath: specifier.slice(name.length).replace(/^\//, '') };
  }
  return { kind: 'external', name };
}
