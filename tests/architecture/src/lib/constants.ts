/**
 * Fixed facts the architecture suite relies on. Each is enforced by the workspace validator of
 * FIX-REPO-001 to FIX-REPO-004 (`scripts/validate-workspace.mjs`), which the suite invokes through
 * `ARCH_WORKSPACE_INVALID`, so a repository that drifts from these values is reported rather than
 * silently scanned around. Nothing here is policy; the rules live in `rules/`.
 */

/**
 * Workspace directories (Repository & Workspace Specification section 2, `pnpm-workspace.yaml`)
 * and the kind of package each one holds. Packages live exactly one level deep.
 */
export const WORKSPACE_DIRECTORIES = Object.freeze({
  apps: 'app',
  domains: 'domain',
  platform: 'platform',
  packages: 'package',
  contracts: 'contract',
  tests: 'test',
} as const);

export type PackageKind = (typeof WORKSPACE_DIRECTORIES)[keyof typeof WORKSPACE_DIRECTORIES];

/** Directories never scanned: dependencies, version control, generated and build output. */
export const IGNORED_DIRECTORIES: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  '.turbo',
  'dist',
  'build',
  'coverage',
  '.next',
]);

/** File extensions the scanner parses. */
export const SOURCE_EXTENSIONS: readonly string[] = Object.freeze([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);

/** The internal package scope (Repository & Workspace Specification section 4). */
export const WORKSPACE_SCOPE = '@fixora/';

/**
 * The TypeScript preset the five web clients extend (FIX-REPO-002, validator
 * `REPO_APP_TSCONFIG_PRESET`). It identifies the browser-facing deployables without repeating the
 * approved deployable table here.
 */
export const WEB_CLIENT_PRESET = '@fixora/tsconfig/next.json';

/**
 * The database platform package (Repository & Workspace Specification section 2). Section 6 forbids
 * `client -> database`; the package itself is created by FIX-DATA-001.
 */
export const DATABASE_PLATFORM_DIR = 'platform/database';
