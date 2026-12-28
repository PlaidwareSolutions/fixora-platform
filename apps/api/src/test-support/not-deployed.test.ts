import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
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

const isTestOnly = (path: string): boolean =>
  path.startsWith('test-support/') || /\.(test|test-support)\.ts$/.test(path);

function sources(directory = SRC): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') ? [relative(SRC, path)] : [];
  });
}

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
  test('no module the API is built from names this folder or a testing entry', () => {
    const built = sources().filter((path) => !isTestOnly(path));
    expect(built).toContain('main.ts');
    expect(built).toContain('composition/diagnosis.ts');
    const reaching = built.filter((path) =>
      /\b(?:from|import|require)\s*\(?\s*['"`][^'"`\n]*(?:test-support|\/testing\b)/.test(
        readFileSync(join(SRC, path), 'utf8'),
      ),
    );
    expect(reaching).toEqual([]);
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
