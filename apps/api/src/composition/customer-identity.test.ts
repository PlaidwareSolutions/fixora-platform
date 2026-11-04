import {
  DENY_ALL_AUTHORIZER,
  authenticatedPrincipal,
  definePermission,
} from '@fixora/platform-auth';
import { AppError } from '@fixora/platform-errors';
import { DATABASE_UNAVAILABLE, type Database, type Transaction } from '@fixora/platform-database';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  composeCustomerIdentity,
  customerIdentityApplicationOptions,
} from './customer-identity.js';

/**
 * FIX-ID-002 decisions D4, D5 and D10: the production composition passes the application nothing
 * but the database, the logger and the telemetry (never the test-only `systemActors` override), so
 * the system-actor operations keep their own empty key lists; and the actor resolver maps the
 * facade's answer and never turns a failed lookup into an unregistered principal.
 */
const IDENTITY = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;
const logger = createLogger({ identity: IDENTITY, sink: createMemorySink() });

function database(rows: (sql: string) => readonly Record<string, unknown>[] | Error): Database {
  return {
    transaction: async <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => {
      const tx: Transaction = {
        query: (sql: string) => {
          const answer = rows(sql);
          if (answer instanceof Error) return Promise.reject(answer);
          return Promise.resolve({ rows: answer, rowCount: answer.length } as never);
        },
      };
      return fn(tx);
    },
  } as unknown as Database;
}

const USER_ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const RETENTION_EXPIRY = 'c4be69ce-95d0-43c4-a059-98de6da62645';

/** FIX-ID-004 D7: a stand-in outbox; nothing here appends. */
const RECORDING_OUTBOX = Object.freeze({
  append: () => Promise.reject(new Error('the composition test appends nothing')),
});

describe('composeCustomerIdentity', () => {
  test('FIX-ID-005 AC-01, D15: the composition carries the Customer & Identity authoriser, failing closed', async () => {
    const { authorizer } = composeCustomerIdentity({
      database: database(() => new Error('connection lost')),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: RECORDING_OUTBOX,
    });
    expect(authorizer.name).toBe('customer-identity');
    expect(authorizer.name).not.toBe(DENY_ALL_AUTHORIZER.name);
    const failure = await authorizer
      .decide({
        principal: authenticatedPrincipal({ provider: 'fake', subject: 'subject-c1' }),
        permission: definePermission({
          key: 'consent.read',
          owner: 'customer-identity',
          description: 'A permission under test.',
        }),
      })
      .catch((error: unknown) => error);
    expect((failure as { code?: string }).code).toBe('AUTH_AUTHORIZER_UNAVAILABLE');
  });

  test('the application options are exactly database, logger, telemetry and the outbox: no system-actor override', () => {
    const deps = {
      database: database(() => []),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: RECORDING_OUTBOX,
    };
    const options = customerIdentityApplicationOptions({
      ...deps,
      // a caller that tried to smuggle the override in is ignored
      systemActors: { registry: { version: 1, entries: [] }, keys: {} },
    } as typeof deps);
    expect(Object.keys(options).sort()).toEqual(['database', 'logger', 'outbox', 'telemetry']);
    expect('systemActors' in options).toBe(false);
  });

  test('VerifyUser refuses every system actor, a registered one included, before any statement', async () => {
    const statements: string[] = [];
    const db = database((sql) => {
      statements.push(sql);
      return [];
    });
    const { application } = composeCustomerIdentity({
      database: db,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: RECORDING_OUTBOX,
    });
    const tx: Transaction = {
      query: (sql: string) => {
        statements.push(sql);
        return Promise.resolve({ rows: [], rowCount: 0 } as never);
      },
    };
    for (const id of [RETENTION_EXPIRY, '7a9f8d0f-7ff6-46f7-9d8f-056b08fff97c']) {
      await expect(
        application.commands.verifyUser(tx, {
          actor: { type: 'system', id },
          userId: USER_ID,
          expectedVersion: 1,
        }),
      ).rejects.toBeInstanceOf(TypeError);
    }
    expect(statements).toEqual([]);
  });

  test('the actor resolver maps an unmapped principal to unregistered and fails closed on a lookup failure', async () => {
    const unmapped = composeCustomerIdentity({
      database: database(() => []),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: RECORDING_OUTBOX,
    });
    const signal = new AbortController().signal;
    await expect(
      unmapped.actorResolver.resolve({ provider: 'fake', subject: 'nobody' }, signal),
    ).resolves.toEqual({ kind: 'unregistered' });
    const failing = composeCustomerIdentity({
      database: database(() => new AppError(DATABASE_UNAVAILABLE)),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox: RECORDING_OUTBOX,
    });
    await expect(
      failing.actorResolver.resolve({ provider: 'fake', subject: 'someone' }, signal),
    ).rejects.toMatchObject({ code: 'DATABASE_UNAVAILABLE' });
  });

  test('refuses deps that are not an object', () => {
    expect(() => composeCustomerIdentity(null as never)).toThrow(TypeError);
  });
});
