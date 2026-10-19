import type { SourceFile } from './source-files.js';

/** Literal approved scope, NOT all platform packages or all external libraries. */
export const SCOPED_RUNTIME_PACKAGES: readonly string[] = Object.freeze([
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
export interface NonProviderRegistration {
  readonly root: string;
  readonly specifiers: readonly string[];
  readonly sourceRoots: readonly string[];
  readonly requirement: string;
  readonly owner: string;
  readonly reason: string;
}
/** Adding a library requires a human-reviewed introducing requirement; manifests grant nothing. */
export const NON_PROVIDER_LIBRARIES: readonly NonProviderRegistration[] = Object.freeze([]);

export function explicitTestFile(file: SourceFile): boolean {
  return (
    file.pkg.kind === 'test' ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file.path) ||
    file.path.startsWith(`${file.pkg.dir}/src/test-support/`) ||
    /(?:^|\/)(?:vitest|jest|playwright)\.config\.[cm]?[jt]s$/.test(file.path) ||
    /(?:^|\/)vitest\.[^.]+\.config\.[cm]?[jt]s$/.test(file.path)
  );
}
export function inScopedRuntime(file: SourceFile): boolean {
  return (
    SCOPED_RUNTIME_PACKAGES.includes(file.pkg.dir) &&
    file.path.startsWith(`${file.pkg.dir}/src/`) &&
    !explicitTestFile(file)
  );
}
