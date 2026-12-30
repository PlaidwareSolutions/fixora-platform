import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import ts from 'typescript';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { diagnosisRoutesForTests } from './diagnosis-api.js';

/**
 * The release composition of the tests (FIX-OPSW-005 AC-18) cannot be switched on where the API is
 * deployed: nothing a deployable runs can reach this folder, no setting leads to it, and it refuses to
 * be composed in production or on a database that is not on this machine.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '..');
const LOCAL = 'postgres://u@127.0.0.1:5432/x_test';

const TEST_ONLY = /(^|\/)test-support(\/|$)|\.(test|test-support)\.ts$/;
/** What a module would have to name to reach this folder or a domain's fakes. */
const NAMES_IT = /test-support|\/testing\b/;

/** The program `pnpm build` compiles: every file it takes in, however an import is written. */
function builtProgram(root = resolve(SRC, '..')): readonly ts.SourceFile[] {
  const config = ts.getParsedCommandLineOfConfigFile(
    join(root, 'tsconfig.build.json'),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (problem) => {
        throw new Error(ts.flattenDiagnosticMessageText(problem.messageText, ' '));
      },
    },
  );
  if (config === undefined) throw new Error('tsconfig.build.json cannot be read');
  return ts
    .createProgram(config.fileNames, config.options)
    .getSourceFiles()
    .filter((file) => file.fileName.startsWith(`${SRC}/`));
}

/** The texts of a module's code, comments left out: a path in a variable is one of them too. */
function textsNaming(file: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      NAMES_IT.test(node.text)
    ) {
      found.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}
const parsed = (code: string): ts.SourceFile =>
  ts.createSourceFile('x.ts', code, ts.ScriptTarget.Latest);

const compose = (databaseUrl?: string) =>
  diagnosisRoutesForTests({
    database: { transaction: () => Promise.reject(new Error('unused')) } as never,
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    }),
    telemetry: NOOP_TELEMETRY,
    outbox: { append: () => Promise.resolve() } as never,
    ...(databaseUrl === undefined ? {} : { release: { databaseUrl } }),
  });

describe('the test compositions are not part of a deployed API', () => {
  test('what the build takes in holds no test file, and nothing in its code names this folder or a testing entry', () => {
    const built = builtProgram();
    const paths = built.map((file) => relative(SRC, file.fileName));
    expect(paths).toContain('main.ts');
    expect(paths).toContain('composition/diagnosis.ts');
    expect(paths.filter((path) => TEST_ONLY.test(path))).toEqual([]);
    expect(built.flatMap(textsNaming)).toEqual([]);
  }, 60_000);

  test.each([
    `import(/* x */ "./test-support/identity-api.js")`,
    "const path = './test-support/identity-api.ts'; await import(path);",
    'await import(`./test-support/${name}.js`);',
    "export * from '@fixora/platform-storage/testing';",
    "require('./test-support/e2e-guard.js')",
  ])('the search sees %s', (code) => {
    expect(textsNaming(parsed(code))).toHaveLength(1);
  });

  test('the search does not take a comment for code', () => {
    expect(textsNaming(parsed('// see `./test-support/x`\nexport const a = 1;'))).toEqual([]);
  });

  test('the build leaves this folder out, and the service starts the built main', () => {
    const json = (name: string): unknown =>
      JSON.parse(readFileSync(resolve(SRC, '..', name), 'utf8'));
    expect(json('tsconfig.build.json')).toMatchObject({
      exclude: expect.arrayContaining(['src/test-support/**']) as unknown,
    });
    expect(json('package.json')).toMatchObject({
      scripts: { build: 'tsc -p tsconfig.build.json', start: 'node dist/main.js' },
    });
  });
});

describe('the release composition of the tests', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('is composed on a local database only when a test asks for it', () => {
    expect(() => compose(LOCAL)).not.toThrow();
    expect(() => compose()).not.toThrow();
  });

  test('is refused in production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => compose(LOCAL)).toThrow(/production/);
  });

  test.each(['postgres://u@db.internal.example:5432/x', 'postgres://u@10.0.0.5/x_test', 'unread'])(
    'is refused on a database that is not on this machine: %s',
    (url) => {
      expect(() => compose(url)).toThrow(/this machine|DATABASE_URL/);
    },
  );
});
