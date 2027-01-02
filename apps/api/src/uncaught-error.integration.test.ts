import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { testDatabaseUrl } from './test-support/identity-api.js';
import { workerSource } from './test-support/worker-process.js';

/**
 * An error nobody caught, in the three real backend processes, each started from its built entry
 * point: everything the process prints is searched for a planted sentence, and it ends with code 1.
 * The rules of the line itself are proven in `platform/observability/src/uncaught.test.ts`.
 *
 * Needs `pnpm build` first, `DATABASE_URL` and `REDIS_URL`; fails closed without them.
 */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PLANTED = 'planted sentence about a kitchen';

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '') {
    throw new Error('REDIS_URL must be set; the uncaught error suite fails closed without it');
  }
  return raw;
}

const common = (service: string) => ({
  PATH: process.env.PATH,
  APP_ENV: 'development',
  NODE_ENV: 'test',
  SERVICE_NAME: service,
  SERVICE_VERSION: 'uncaught',
  DATABASE_URL: testDatabaseUrl(),
  REDIS_URL: redisUrl(),
});

const SERVICES = {
  api: {
    started: 'fixora-api started',
    source: () => ({
      ...common('fixora-api'),
      PORT: '0',
      API_BODY_LIMIT_BYTES: '65536',
      API_REQUEST_TIMEOUT_MS: '5000',
      API_HEALTH_CHECK_TIMEOUT_MS: '2000',
      API_CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
    }),
  },
  worker: {
    started: 'fixora-worker consumer runner running',
    source: () => ({
      ...workerSource({ databaseUrl: testDatabaseUrl(), redisUrl: redisUrl() }),
      SERVICE_VERSION: 'uncaught',
    }),
  },
  'ai-worker': {
    started: 'fixora-ai-worker started (placeholder: no AI or media processing)',
    source: () => common('fixora-ai-worker'),
  },
} as const;

type Service = keyof typeof SERVICES;
type When = 'while it loads' | 'while it starts' | 'while it runs';
type Kind = 'exception' | 'rejection' | 'aggregate' | 'database';

/** Loaded before the entry point: plants the failure. It is no part of the product. */
function preload(service: Service, when: When, kind: Kind): string {
  const code = `
    import { createRequire, registerHooks } from 'node:module';
    const S = ${JSON.stringify(PLANTED)};
    const one = () => Object.assign(
      new Error(S + ' message', { cause: new Error(S + ' cause') }),
      { note: S + ' property', code: S + ' code' },
    );
    const make = () => ${JSON.stringify(kind)} === 'aggregate' ? new AggregateError([one()], S) : one();
    const fail = () => {
      if (${JSON.stringify(kind)} === 'database') {
        // the server's own answer, through the driver the database package uses
        const pg = createRequire(${JSON.stringify(`${ROOT}platform/database/package.json`)})('pg');
        const url = new URL(process.env.DATABASE_URL);
        url.pathname = '/planted_missing';
        new pg.Client({ connectionString: url.href }).connect();
        return;
      }
      if (${JSON.stringify(kind)} === 'rejection') Promise.reject(make());
      else throw make();
    };
    const when = ${JSON.stringify(when)};
    globalThis.plantedError = make;
    if (when === 'while it loads') {
      registerHooks({
        load(url, context, next) {
          const loaded = next(url, context);
          return url.endsWith('/apps/${service}/dist/bootstrap.js')
            ? { ...loaded, source: 'throw globalThis.plantedError();' + String(loaded.source) }
            : loaded;
        },
      });
    }
    if (when === 'while it starts') {
      // as soon as the handler stands; without one after five seconds, so that a missing one is seen
      const until = Date.now() + 5000;
      const look = () => {
        if (process.listenerCount('uncaughtException') > 0 || Date.now() > until) fail();
        else setTimeout(look, 1);
      };
      look();
    }
    if (when === 'while it runs') process.on('SIGUSR2', fail);
  `;
  return `data:text/javascript,${encodeURIComponent(code)}`;
}

interface Ended {
  readonly code: number | null;
  readonly signal: string | null;
  readonly out: string;
  readonly err: string;
}

function run(service: Service, when: When, kind: Kind): Promise<Ended> {
  const entry = `${ROOT}apps/${service}/dist/main.js`;
  if (!existsSync(entry)) throw new Error(`${entry} is missing; run \`pnpm build\` first`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', preload(service, when, kind), entry], {
      cwd: ROOT,
      env: SERVICES[service].source(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const killer = setTimeout(() => child.kill('SIGKILL'), 50_000);
    let out = '';
    let err = '';
    let sent = false;
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      if (when === 'while it runs' && !sent && out.includes(SERVICES[service].started)) {
        sent = true;
        child.kill('SIGUSR2');
      }
    });
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')));
    child.once('error', reject);
    child.once('close', (code, signal) => {
      clearTimeout(killer);
      resolve({ code, signal, out, err });
    });
  });
}

describe('an error nobody caught, in the real processes', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;

  beforeAll(async () => {
    database = createDatabase({
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      lockWaitMs: 'none',
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  }, 120_000);

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const services = Object.keys(SERVICES) as Service[];
  const cases = services.flatMap((service) => [
    [service, 'while it loads', 'exception'] as const,
    [service, 'while it starts', 'exception'] as const,
    [service, 'while it starts', 'rejection'] as const,
    [service, 'while it runs', 'exception'] as const,
    [service, 'while it runs', 'rejection'] as const,
    [service, 'while it runs', 'aggregate'] as const,
    [service, 'while it runs', 'database'] as const,
  ]);

  test.each(cases)('%s, %s, %s', async (service, when, kind) => {
    const ended = await run(service, when, kind);
    expect(ended).toMatchObject({ code: 1, signal: null, err: '' });
    expect(ended.out).not.toContain('planted');
    const lines = ended.out
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines.at(-1)).toMatchObject({
      level: 'error',
      message: `fixora-${service} ended by ${kind === 'rejection' || kind === 'database' ? 'an unhandled rejection' : 'an uncaught exception'}`,
      service_name: `fixora-${service}`,
      service_version: 'uncaught',
      environment: 'development',
      error_class:
        kind === 'aggregate' ? 'AggregateError' : kind === 'database' ? 'DatabaseError' : 'Error',
      ...(kind === 'database' ? { cause_code: '3D000' } : {}),
    });
    expect(lines.filter((line) => String(line.message).includes('ended by'))).toHaveLength(1);
    // no orderly stop ran: nothing of the application is trusted after such an error
    expect(lines.some((line) => String(line.message).includes('stopp'))).toBe(false);
  });
});
