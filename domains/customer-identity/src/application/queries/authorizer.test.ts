import {
  AUTH_AUTHORIZER_UNAVAILABLE,
  authenticatedPrincipal,
  definePermission,
} from '@fixora/platform-auth';
import type { Database, Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { NOOP_TELEMETRY, type Telemetry } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  AUTHORIZER_NAME,
  OWN_CONTEXT_PERMISSION_KEYS,
  createIdentityAuthorizer,
  isSoleActivePlatformHolder,
} from './authorizer.js';

/**
 * FIX-ID-005 `Authorizer` units over a fake database (decisions D2, D3, D9, D14): option checks,
 * every operational failure wrapped as `AUTH_AUTHORIZER_UNAVAILABLE`, telemetry that never changes
 * a decision, the own-context keys taken from the declarations, and the facade query answering
 * false for malformed input without a statement. The integration suite proves the SQL.
 */

const permission = definePermission({
  key: 'consent.read',
  owner: 'customer-identity',
  description: 'A permission under test.',
});
const request = {
  principal: authenticatedPrincipal({ provider: 'test-provider', subject: 'subject-u1' }),
  permission,
};

function failingDatabase(error: unknown): { database: Database; calls: () => number } {
  let calls = 0;
  const database = {
    transaction: () => {
      calls += 1;
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a non-Error rejection is the case under test
      return Promise.reject(error);
    },
  } as unknown as Database;
  return { database, calls: () => calls };
}

describe('FIX-ID-005 createIdentityAuthorizer (D2, D14)', () => {
  test('refuses malformed options', () => {
    expect(() => createIdentityAuthorizer(undefined as never)).toThrow(TypeError);
    expect(() =>
      createIdentityAuthorizer({ database: {} as Database, telemetry: NOOP_TELEMETRY }),
    ).toThrow(TypeError);
    expect(() =>
      createIdentityAuthorizer({
        database: failingDatabase(new Error('x')).database,
        telemetry: {} as Telemetry,
      }),
    ).toThrow(TypeError);
  });

  test('is named customer-identity and frozen', () => {
    const authorizer = createIdentityAuthorizer({
      database: failingDatabase(new Error('x')).database,
      telemetry: NOOP_TELEMETRY,
    });
    expect(authorizer.name).toBe(AUTHORIZER_NAME);
    expect(AUTHORIZER_NAME).toBe('customer-identity');
    expect(Object.isFrozen(authorizer)).toBe(true);
  });

  test('every operational failure is AUTH_AUTHORIZER_UNAVAILABLE with the cause kept (AC-09)', async () => {
    for (const cause of [new Error('connection lost'), 'not an error', undefined]) {
      const authorizer = createIdentityAuthorizer({
        database: failingDatabase(cause).database,
        telemetry: NOOP_TELEMETRY,
      });
      const failure = await authorizer.decide(request).catch((error: unknown) => error);
      expect(isAppError(failure) && failure.code).toBe(AUTH_AUTHORIZER_UNAVAILABLE.code);
      expect((failure as { cause?: unknown }).cause).toBe(cause);
    }
  });

  test('a telemetry failure never changes the answer', async () => {
    const throwing = {
      counter: () => ({
        add: () => {
          throw new Error('telemetry down');
        },
      }),
      histogram: () => ({
        record: () => {
          throw new Error('telemetry down');
        },
      }),
    } as unknown as Telemetry;
    const tx: Transaction = {
      query: () => Promise.resolve({ rows: [], rowCount: 0 } as never),
    };
    const database = {
      transaction: <T>(fn: (t: Transaction) => Promise<T>) => fn(tx),
    } as unknown as Database;
    const authorizer = createIdentityAuthorizer({ database, telemetry: throwing });
    // an unmapped principal on a key outside its own context: deny, despite the telemetry
    expect(await authorizer.decide(request)).toEqual({ kind: 'deny' });
  });

  test('D3: the own-context keys are exactly the declarations marked ownContext', () => {
    // FIX-ID-006: a CLOSED account holds exactly these eight keys; closing opens a deletion request
    // (counsel round 14), so its holder must read and cancel it. Nothing else is own-context.
    expect([...OWN_CONTEXT_PERMISSION_KEYS].sort()).toEqual([
      'account.deletion.cancel',
      'account.deletion.read',
      'account.deletion.request',
      'account.read',
      'account.register',
      // FIX-ID-006 Part C: a closed holder may still ask for, see and download a copy of their data
      'data-export.download',
      'data-export.read',
      'data-export.request',
    ]);
  });
});

describe('FIX-ID-005 isSoleActivePlatformHolder (D9)', () => {
  test('a malformed user id or key answers false without a statement', async () => {
    const { database, calls } = failingDatabase(new Error('must not run'));
    expect(await isSoleActivePlatformHolder(database, 'not-a-uuid', 'role.assign')).toBe(false);
    expect(
      await isSoleActivePlatformHolder(database, '1b4e28ba-2fa1-41d2-883f-0016d3cca427', ''),
    ).toBe(false);
    expect(calls()).toBe(0);
  });

  test('an outage is not hidden as false', async () => {
    const { database } = failingDatabase(new Error('connection lost'));
    await expect(
      isSoleActivePlatformHolder(database, '1b4e28ba-2fa1-41d2-883f-0016d3cca427', 'role.assign'),
    ).rejects.toThrow('connection lost');
  });
});
