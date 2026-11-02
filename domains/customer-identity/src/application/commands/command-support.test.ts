import { VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  OTHER_USER_ID,
  TEST_REGISTRY,
  TEST_SYSTEM_ACTORS,
  TEST_SYSTEM_ACTOR_ID,
  USER_ID,
  fakeStore,
  testRuntime,
} from './application.test-support.js';
import {
  IDENTITY_COMMANDS_COUNTER,
  assertSystemActor,
  assertUserActor,
  createCommandRuntime,
  mapCommandError,
  readBody,
  readExpectedVersion,
  readPathId,
  readReason,
  requestInvalid,
} from './command-support.js';
import {
  IDENTITY_HOUSEHOLD_VERSION_CONFLICT,
  IDENTITY_REASON_REQUIRED,
  IDENTITY_TRANSITION_NOT_ALLOWED,
  IDENTITY_USER_VERSION_CONFLICT,
} from '../../domain/errors/identity-errors.js';

/** FIX-ID-002 decisions D6, D10 and D14: what every command shares, without a database. */

function codeOf(fn: () => unknown): { code: string; details: unknown } {
  try {
    fn();
  } catch (error) {
    if (isAppError(error)) return { code: error.code, details: error.details };
    throw error;
  }
  throw new Error('expected an AppError');
}

describe('FIX-ID-002 command support', () => {
  test('a closed body: absent is empty, unknown fields are refused without their names or values', () => {
    expect(readBody(undefined, ['reason'])).toEqual({});
    expect(readBody({ reason: 'x' }, ['reason'])).toEqual({ reason: 'x' });
    for (const body of [null, [], 'text', 7]) {
      expect(codeOf(() => readBody(body, []))).toEqual({
        code: 'IDENTITY_REQUEST_INVALID',
        details: { fields: ['body'] },
      });
    }
    const refused = codeOf(() =>
      readBody({ zeta: 'secret-value', alpha: 1, reason: 'ok' }, ['reason']),
    );
    expect(refused).toEqual({
      code: 'IDENTITY_REQUEST_INVALID',
      details: { fields: ['body'] },
    });
    expect(JSON.stringify(refused)).not.toContain('secret-value');
    expect(requestInvalid(['b', 'a', 'b']).details).toEqual({ fields: ['a', 'b'] });
  });

  test('an unknown field is never named after the key the client sent (review finding: keys reached the request log)', () => {
    const email = 'jane.doe@example.org';
    const token = 'opaque-token-0123456789abcdef';
    const refused = codeOf(() =>
      readBody({ reason: 'ok', [email]: true, [token]: 1, ['x'.repeat(5000)]: 2 }, ['reason']),
    );
    expect(refused).toEqual({ code: 'IDENTITY_REQUEST_INVALID', details: { fields: ['body'] } });
    const text = JSON.stringify(refused);
    expect(text).not.toContain(email);
    expect(text).not.toContain(token);
    expect(text.length).toBeLessThan(200);
  });

  test('expected_version, reasons and path ids are read strictly', () => {
    expect(readExpectedVersion({ expected_version: 3 })).toBe(3);
    for (const value of [undefined, 0, 1.5, '3', 2_147_483_648]) {
      expect(codeOf(() => readExpectedVersion({ expected_version: value })).code).toBe(
        'IDENTITY_REQUEST_INVALID',
      );
    }
    expect(readReason({ reason: 'Fraud review 12' })).toBe('Fraud review 12');
    for (const reason of [undefined, '', '   ', 'x'.repeat(501), 'a\u0000b', 4]) {
      expect(codeOf(() => readReason({ reason })).code).toBe(IDENTITY_REASON_REQUIRED.code);
    }
    expect(readPathId(USER_ID, 'user_id')).toBe(USER_ID);
    expect(codeOf(() => readPathId('not-a-uuid', 'user_id'))).toEqual({
      code: 'IDENTITY_REQUEST_INVALID',
      details: { fields: ['user_id'] },
    });
    expect(() => assertUserActor({ type: 'user', userId: 'x' }, 'Op')).toThrow(TypeError);
    expect(assertUserActor({ type: 'user', userId: USER_ID }, 'Op')).toEqual({
      type: 'user',
      userId: USER_ID,
    });
  });

  test('D6: identity version conflicts become VERSION_CONFLICT; other errors pass unchanged', () => {
    const user = mapCommandError(
      new AppError(IDENTITY_USER_VERSION_CONFLICT, { details: { current_version: 9 } }),
    );
    expect(isAppError(user) && [user.code, user.status, user.details]).toEqual([
      VERSION_CONFLICT.code,
      409,
      { current_version: 9 },
    ]);
    const household = mapCommandError(
      new AppError(IDENTITY_HOUSEHOLD_VERSION_CONFLICT, { details: { current_version: 4 } }),
      7,
    );
    expect(isAppError(household) && [household.code, household.details]).toEqual([
      VERSION_CONFLICT.code,
      { current_version: 7 },
    ]);
    const unversioned = new AppError(IDENTITY_HOUSEHOLD_VERSION_CONFLICT);
    expect(mapCommandError(unversioned)).toBe(unversioned);
    const other = new AppError(IDENTITY_TRANSITION_NOT_ALLOWED);
    expect(mapCommandError(other, 3)).toBe(other);
    const plain = new Error('boom');
    expect(mapCommandError(plain)).toBe(plain);
  });

  test('D10: only a registered system actor the operation names passes', () => {
    const production = testRuntime(fakeStore({}).store).runtime;
    const overridden = testRuntime(fakeStore({}).store, TEST_SYSTEM_ACTORS).runtime;
    const testActor = { type: 'system', id: TEST_SYSTEM_ACTOR_ID };
    // production: the key lists are empty and the test actor is not registered
    expect(() => assertSystemActor(production, 'VerifyUser', [], testActor)).toThrow(
      'registered system actor this operation names',
    );
    expect(assertSystemActor(overridden, 'VerifyUser', [], testActor)).toEqual(testActor);
    expect(
      assertSystemActor(overridden, 'GrantPropertyAccess', [], {
        type: 'system',
        id: TEST_SYSTEM_ACTOR_ID.toUpperCase(),
      }),
    ).toEqual(testActor);
    for (const actor of [
      { type: 'system', id: 'c4be69ce-95d0-43c4-a059-98de6da62645' }, // registered, not named
      { type: 'system', id: OTHER_USER_ID }, // unregistered
      { type: 'user', id: TEST_SYSTEM_ACTOR_ID },
      { type: 'user', userId: USER_ID },
      { type: 'anonymous', id: '3f11deb8-70c5-46aa-8167-64685a2bc44b' },
      undefined,
    ]) {
      expect(() => assertSystemActor(overridden, 'VerifyUser', [], actor)).toThrow(TypeError);
    }
    // a key the registry does not hold names nobody
    const missingKey = testRuntime(fakeStore({}).store, {
      registry: TEST_REGISTRY,
      keys: { VerifyUser: ['no-such-key'] },
    }).runtime;
    expect(() => assertSystemActor(missingKey, 'VerifyUser', [], testActor)).toThrow(TypeError);
  });

  test('createCommandRuntime refuses malformed ports and adds the domain binding', () => {
    const { runtime, sink } = testRuntime(fakeStore({}).store);
    runtime.logger.info('probe');
    expect(sink.records[0]).toMatchObject({ domain: 'customer-identity' });
    const valid = { store: fakeStore({}).store, logger: runtime.logger, telemetry: undefined };
    expect(() => createCommandRuntime(valid as never)).toThrow('telemetry');
    expect(() => createCommandRuntime({ ...valid, logger: {} } as never)).toThrow('logger');
    expect(() => createCommandRuntime(null as never)).toThrow(TypeError);
    expect(IDENTITY_COMMANDS_COUNTER).toMatchObject({
      kind: 'counter',
      name: 'identity.commands',
      labels: ['operation', 'result', 'error_code', 'consent_type'],
    });
  });
});
