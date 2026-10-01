/**
 * Temporary-workspace builder for the unit tests. It produces the smallest workspace whose every
 * import satisfies every rule; a test then adds one offending file and asserts the matching code.
 * Nothing here is written inside the repository, and no violating source is ever committed.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export type FixtureFiles = Readonly<Record<string, string>>;

export const LIBRARY_PRESET = '@fixora/tsconfig/library.json';
export const NODE_PRESET = '@fixora/tsconfig/node.json';
export const NEXT_PRESET = '@fixora/tsconfig/next.json';

export function packageJson(name: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify(
    { name, version: '0.0.0', private: true, type: 'module', exports: {}, ...extra },
    null,
    2,
  );
}

const contractEntry = (file: string): Record<string, string> => ({
  types: `./dist/contracts/${file}.d.ts`,
  default: `./dist/contracts/${file}.js`,
});

/** A domain manifest with the closed two-entry-point exports map of FIX-REPO-004. */
export function domainPackageJson(dir: string, extra: Record<string, unknown> = {}): string {
  return packageJson(`@fixora/domain-${dir}`, {
    exports: { '.': contractEntry('public'), './events': contractEntry('events') },
    ...extra,
  });
}

export function tsconfigJson(preset: string): string {
  return JSON.stringify({ extends: preset });
}

function domainFiles(dir: string): Record<string, string> {
  const prefix = `domains/${dir}`;
  return {
    [`${prefix}/package.json`]: domainPackageJson(dir),
    [`${prefix}/tsconfig.json`]: tsconfigJson(LIBRARY_PRESET),
    [`${prefix}/src/contracts/public.ts`]: `export const ${dir} = '${dir}';\n`,
    [`${prefix}/src/contracts/events.ts`]: `export const ${dir}Event = '${dir.toUpperCase()}_EVENT';\n`,
    [`${prefix}/src/domain/entities/thing.ts`]: `import { ${dir} } from '../../contracts/public.js';\nexport const thing = ${dir};\n`,
    [`${prefix}/src/infrastructure/repositories/thing-repository.ts`]: `import { thing } from '../../domain/entities/thing.js';\nexport const repository = { thing };\n`,
  };
}

/**
 * Three domains (alpha, beta, gamma), a web client, a backend deployable, two platform packages
 * (`platform/database` among them) and one shared package. Alpha exercises the permitted edges:
 * own internals, a shared package and a platform package.
 */
export function baseFixtureFiles(): Record<string, string> {
  return {
    ...domainFiles('alpha'),
    ...domainFiles('beta'),
    ...domainFiles('gamma'),
    'domains/alpha/src/application/commands/create-thing.ts':
      "import { readFileSync } from 'node:fs';\nimport { audit } from '@fixora/platform-audit';\nimport { shared } from '@fixora/shared';\nexport const createThing = [audit, shared, readFileSync];\n",
    'apps/web/package.json': packageJson('@fixora/web-client'),
    'apps/web/tsconfig.json': tsconfigJson(NEXT_PRESET),
    'apps/web/src/app/page.tsx':
      "import { alpha } from '@fixora/domain-alpha';\nexport default function Page() {\n  return <main>{alpha}</main>;\n}\n",
    'apps/api/package.json': packageJson('@fixora/api-fixture'),
    'apps/api/tsconfig.json': tsconfigJson(NODE_PRESET),
    'apps/api/src/main.ts':
      "import { alpha } from '@fixora/domain-alpha';\nimport { betaEvent } from '@fixora/domain-beta/events';\nimport { db } from '@fixora/platform-database';\nexport const main = [alpha, betaEvent, db];\n",
    'platform/database/package.json': packageJson('@fixora/platform-database', {
      exports: { '.': './dist/index.js' },
    }),
    'platform/database/tsconfig.json': tsconfigJson(NODE_PRESET),
    'platform/database/src/index.ts':
      "import { readFileSync } from 'node:fs';\nexport const db = readFileSync;\n",
    'platform/audit/package.json': packageJson('@fixora/platform-audit', {
      exports: { '.': './dist/index.js' },
    }),
    'platform/audit/tsconfig.json': tsconfigJson(NODE_PRESET),
    'platform/audit/src/index.ts':
      "import { db } from '@fixora/platform-database';\nexport const audit = db;\n",
    'packages/shared/package.json': packageJson('@fixora/shared', {
      exports: { '.': './dist/index.js' },
    }),
    'packages/shared/tsconfig.json': tsconfigJson(LIBRARY_PRESET),
    'packages/shared/src/index.ts': 'export const shared = 1;\n',
  };
}

/**
 * The configuration platform package of FIX-PLAT-001 in fixture form: a server root entry and a
 * browser-safe `public` entry, both with the conditions-object exports shape of the real package.
 * Not part of the base fixture; the FIX-SEC-001 browser rule tests add it.
 */
export function configPackageFiles(): Record<string, string> {
  const entry = (file: string): Record<string, string> => ({
    types: `./dist/${file}.d.ts`,
    default: `./dist/${file}.js`,
  });
  return {
    'platform/config/package.json': packageJson('@fixora/platform-config', {
      exports: { '.': entry('index'), './public': entry('public') },
    }),
    'platform/config/tsconfig.json': tsconfigJson(LIBRARY_PRESET),
    'platform/config/src/index.ts':
      "export { publicConfig } from './public.js';\nexport const serverConfig = 'server';\n",
    'platform/config/src/public.ts': "export const publicConfig = 'public';\n",
  };
}

/** Writes `base` then `files` (which may override) into a fresh temporary directory and returns it. */
export function makeFixture(
  files: FixtureFiles = {},
  base: FixtureFiles = baseFixtureFiles(),
): string {
  const root = mkdtempSync(join(tmpdir(), 'fixora-architecture-'));
  for (const [path, content] of Object.entries({ ...base, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

export function removeFixture(root: string): void {
  rmSync(root, { recursive: true, force: true });
}
