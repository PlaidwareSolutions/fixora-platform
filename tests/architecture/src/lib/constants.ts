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
 * The TypeScript preset of packages that run on Node.js only (FIX-REPO-003 `node.json`): their
 * code reaches for Node.js types and built-ins, so a browser bundle never carries it
 * (FIX-SEC-001). A package is server-only by this evidence, never by its name.
 */
export const NODE_PRESET = '@fixora/tsconfig/node.json';

/**
 * The database platform package (Repository & Workspace Specification section 2). Section 6 forbids
 * `client -> database`; the package itself is created by FIX-DATA-001.
 */
export const DATABASE_PLATFORM_DIR = 'platform/database';

/**
 * The configuration platform package (FIX-PLAT-001). Its root entry is server configuration; its
 * `public` subpath is the only configuration contract a browser may receive (FIX-SEC-001).
 */
export const CONFIG_PLATFORM_DIR = 'platform/config';
export const PUBLIC_CONFIG_SUBPATH = 'public';

/**
 * Basenames, without extension, of modules Next.js loads in the browser before hydration
 * (`instrumentation-client`), at the package root or under `src/` (FIX-SEC-001).
 */
export const BROWSER_ENTRY_BASENAMES: readonly string[] = Object.freeze(['instrumentation-client']);

/**
 * Directories whose modules Next.js bundles for the browser as well as the server (the Pages
 * Router). The five clients use the App Router; these are treated as browser roots conservatively.
 */
export const PAGES_DIRECTORIES: readonly string[] = Object.freeze(['pages', 'src/pages']);

/** The Next.js configuration module of a web client, whose `env` key inlines values at build time. */
export const NEXT_CONFIG_BASENAME = 'next.config';

/**
 * The Next.js build-time substitution prefix that web clients must not rely on: public values are
 * `PUBLIC_*` runtime configuration read by the server process (FIX-PLAT-001 decision S-1).
 */
export const BUILD_TIME_ENV_PREFIX = 'NEXT_PUBLIC_';
