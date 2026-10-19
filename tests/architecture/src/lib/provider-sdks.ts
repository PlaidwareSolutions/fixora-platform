import { packageNameOf } from './resolve.js';
import type { ScanResult } from './scan.js';
import { NON_PROVIDER_LIBRARIES, SCOPED_RUNTIME_PACKAGES } from './scoped-external-imports.js';
import { violation } from './violation.js';
import type { Violation } from './violation.js';

export interface ProviderSdkRegistration {
  readonly root: string;
  readonly specifiers: readonly string[];
  readonly packageName: string;
  readonly packageDir: string;
  readonly runtimeFiles: readonly string[];
  readonly testFiles: readonly string[];
  readonly secretConfigFiles: readonly string[];
  readonly requirement: string;
  readonly owner: string;
  readonly reason: string;
  readonly exposure:
    | { readonly tag: 'server'; readonly subpath: 'server' }
    | {
        readonly tag: 'legacy-database-root';
        readonly baseline: '41b27493fedb4eb18d659a824d54c86a294e9d22';
      };
}
export const PROVIDER_SDKS: readonly ProviderSdkRegistration[] = Object.freeze([
  Object.freeze({
    root: 'pg',
    specifiers: Object.freeze(['pg']),
    packageName: '@fixora/platform-database',
    packageDir: 'platform/database',
    runtimeFiles: Object.freeze(['platform/database/src/pg-driver.ts']),
    testFiles: Object.freeze([
      'platform/database/src/pg-driver.test.ts',
      'platform/database/src/test-support/pg-test-admin.ts',
    ]),
    secretConfigFiles: Object.freeze(['platform/database/src/config.ts']),
    requirement: 'FIX-DATA-001',
    owner: 'database capability',
    reason: 'Existing PostgreSQL adapter; preservation approved by PR #45.',
    exposure: Object.freeze({
      tag: 'legacy-database-root',
      baseline: '41b27493fedb4eb18d659a824d54c86a294e9d22',
    }),
  }),
]);

export function sdkFor(
  specifier: string,
  registry = PROVIDER_SDKS,
): ProviderSdkRegistration | undefined {
  return registry.find((entry) => entry.root === packageNameOf(specifier));
}
export function permittedSdkImport(
  entry: ProviderSdkRegistration,
  path: string,
  specifier: string,
): boolean {
  return (
    entry.specifiers.includes(specifier) &&
    [...entry.runtimeFiles, ...entry.testFiles].includes(path)
  );
}

/** Malformed or overlapping governance records fail closed, never become a broad permission. */
export function validateProviderRegistry(
  scan: ScanResult,
  registry = PROVIDER_SDKS,
  libraries = NON_PROVIDER_LIBRARIES,
): Violation[] {
  const problems: Violation[] = [];
  const fail = (message: string): void => {
    problems.push(violation('ARCH_SCAN_FAILED', `provider registry: ${message}`));
  };
  const roots = new Set<string>();
  const files = new Set(scan.files.map((file) => file.path));
  const validRoot = (root: string): boolean =>
    /^(?:@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(root);
  const exact = (value: string): boolean =>
    !/[*?\\#]/.test(value) && !value.split('/').includes('..');
  const requiredMetadata = (entry: {
    requirement: string;
    owner: string;
    reason: string;
  }): boolean =>
    /^FIX-[A-Z]+-\d+$/.test(entry.requirement) &&
    entry.owner.trim() !== '' &&
    entry.reason.trim() !== '';
  for (const entry of registry) {
    if (!validRoot(entry.root) || roots.has(entry.root) || !requiredMetadata(entry))
      fail(`invalid/duplicate SDK root or metadata: ${entry.root}`);
    roots.add(entry.root);
    const pkg = scan.packages.find(
      (candidate) => candidate.name === entry.packageName && candidate.dir === entry.packageDir,
    );
    if (pkg?.kind !== 'platform') fail(`missing platform owner: ${entry.packageName}`);
    if (
      entry.specifiers.length === 0 ||
      new Set(entry.specifiers).size !== entry.specifiers.length ||
      entry.specifiers.some(
        (specifier) => !exact(specifier) || packageNameOf(specifier) !== entry.root,
      )
    )
      fail(`invalid literal specifiers: ${entry.root}`);
    if (entry.runtimeFiles.length === 0) fail(`missing runtime adapter: ${entry.root}`);
    const identities = [...entry.runtimeFiles, ...entry.testFiles, ...entry.secretConfigFiles];
    if (new Set(identities).size !== identities.length)
      fail(`duplicate file identities: ${entry.root}`);
    for (const path of identities) {
      if (!exact(path) || !path.startsWith(`${entry.packageDir}/src/`) || !files.has(path))
        fail(`missing/out-of-package file: ${path}`);
    }
    const exposure: unknown = entry.exposure;
    if (!exposure || typeof exposure !== 'object') {
      fail('invalid exposure record');
      continue;
    }
    if (entry.exposure.tag === 'legacy-database-root') {
      // Independent baseline: comparing the registry entry to itself would silently permit
      // an edit that broadened the grandfathered SDK permissions without changing the tag.
      const current = [
        entry.root,
        entry.packageName,
        entry.packageDir,
        [...entry.specifiers].sort(),
        [...entry.runtimeFiles].sort(),
        [...entry.testFiles].sort(),
        [...entry.secretConfigFiles].sort(),
        entry.exposure,
      ];
      const baseline = [
        'pg',
        '@fixora/platform-database',
        'platform/database',
        ['pg'],
        ['platform/database/src/pg-driver.ts'],
        [
          'platform/database/src/pg-driver.test.ts',
          'platform/database/src/test-support/pg-test-admin.ts',
        ],
        ['platform/database/src/config.ts'],
        { tag: 'legacy-database-root', baseline: '41b27493fedb4eb18d659a824d54c86a294e9d22' },
      ];
      if (JSON.stringify(current) !== JSON.stringify(baseline))
        fail('invalid/expanded legacy database record');
    } else if (
      JSON.stringify(exposure) !== JSON.stringify({ tag: 'server', subpath: 'server' }) ||
      pkg?.exportsSubpaths?.has('server') !== true
    )
      fail(`dedicated ./server export required: ${entry.root}`);
  }
  for (const entry of libraries) {
    if (!validRoot(entry.root) || roots.has(entry.root) || !requiredMetadata(entry))
      fail(`overlapping/invalid library: ${entry.root}`);
    roots.add(entry.root);
    if (
      entry.specifiers.length === 0 ||
      new Set(entry.specifiers).size !== entry.specifiers.length ||
      entry.specifiers.some(
        (specifier) => !exact(specifier) || packageNameOf(specifier) !== entry.root,
      )
    )
      fail(`invalid library specifiers: ${entry.root}`);
    if (
      entry.sourceRoots.length === 0 ||
      new Set(entry.sourceRoots).size !== entry.sourceRoots.length ||
      entry.sourceRoots.some(
        (root) => !SCOPED_RUNTIME_PACKAGES.some((dir) => root === `${dir}/src`),
      )
    )
      fail(`invalid library scope: ${entry.root}`);
  }
  return problems;
}

/** Immutable baseline tuples, not a permission to expose another path or SDK. */
export const LEGACY_DATABASE_EXPORTS = Object.freeze(
  [
    ['config', 'databaseSection', false],
    ['config', 'DatabaseConfig', true],
    ['schemas', 'APPROVED_SCHEMAS', false],
    ['schemas', 'isApprovedSchema', false],
    ['schemas', 'ApprovedSchema', true],
    ['schemas', 'SchemaName', true],
    ['database', 'createDatabase', false],
    ['database', 'CreateDatabaseOptions', true],
    ['database', 'Database', true],
    ['verify', 'SchemaVerification', true],
    ...[
      'DATABASE_ERRORS',
      'DATABASE_PROVISIONING_FAILED',
      'DATABASE_SCHEMA_MISSING',
      'DATABASE_UNAVAILABLE',
    ].map((name) => ['errors', name, false]),
    ...[
      'DATABASE_MIGRATION_DRIFT',
      'DATABASE_MIGRATION_FAILED',
      'DATABASE_MIGRATION_INVALID',
      'DATABASE_MIGRATION_LOCKED',
      'MIGRATION_ERRORS',
    ].map((name) => ['migrations/errors', name, false]),
    ...['QueryResult', 'QueryRow', 'Transaction'].map((name) => [
      'transaction/transaction',
      name,
      true,
    ]),
    ['transaction/params', 'jsonParam', false],
    ...['JsonParam', 'JsonPrimitive', 'JsonValue', 'QueryParam'].map((name) => [
      'transaction/params',
      name,
      true,
    ]),
    ...[
      'DATABASE_COMMIT_UNKNOWN',
      'DATABASE_CONSTRAINT_VIOLATION',
      'DATABASE_SERIALIZATION_FAILURE',
      'DATABASE_STATEMENT_FAILED',
      'TRANSACTION_ERRORS',
    ].map((name) => ['transaction/errors', name, false]),
  ]
    .map(
      ([source, name, type]) =>
        `${String(name)}:${String(name)}:${String(type)}:./${String(source)}.js`,
    )
    .sort(),
);
export const LEGACY_DATABASE_EDGES: readonly string[] = Object.freeze(
  [
    'platform/database/src/index.ts|export-from|false|./database.js|platform/database/src/database.ts',
    'platform/database/src/index.ts|export-from|true|./database.js|platform/database/src/database.ts',
    'platform/database/src/database.ts|import|false|./pg-driver.js|platform/database/src/pg-driver.ts',
    'platform/database/src/pg-driver.ts|import|false|pg|sdk:pg',
    'platform/database/src/index.ts|export-from|false|./config.js|platform/database/src/config.ts',
    'platform/database/src/index.ts|export-from|true|./config.js|platform/database/src/config.ts',
    'platform/database/src/database.ts|import|true|./config.js|platform/database/src/config.ts',
  ].sort(),
);
