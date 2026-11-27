import { type AppError, isAppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  CONTEXT,
  TEST_SYSTEM_ACTORS,
  TEST_SYSTEM_ACTOR_ID,
  USER_ID,
  commandLines,
  fakeStore,
  fakeTransaction,
  summary,
  testRuntime,
} from './application.test-support.js';
import {
  VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS,
  setContactAddress,
  verifyContactAddress,
} from './contact-addresses.js';
import { type ContactAddress, isEmailAddress } from '../../domain/aggregates/contact-address.js';
import { IDENTITY_ACCOUNT_RESTRICTED } from '../../domain/errors/identity-errors.js';
import { refusal } from '../../domain/state-machines/transition.js';
import {
  DELIVERY_ADDRESS_SYSTEM_ACTOR_KEYS,
  assertDeliveryAddressActor,
} from '../queries/contact-addresses.js';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';

/**
 * FIX-ID-008 contact-address commands over a fake store (plan D-2, D-4, D-6, D-11, D-12): body and
 * address validation naming fields only, the runner called with what, the unchanged path writing no
 * audit row, the DTO without the address, the empty production verifier list and the delivery-actor
 * check. The integration suite proves the same against PostgreSQL.
 */

const ACTOR = Object.freeze({ type: 'user' as const, userId: USER_ID });
const ADDRESS = 'person.unit@example.test';
const AT = new Date('2026-11-27T08:00:00.000Z');

const row = (overrides: Partial<ContactAddress> = {}): ContactAddress =>
  Object.freeze({
    id: '0f9a1e2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b',
    userId: USER_ID,
    channel: 'email',
    address: ADDRESS,
    state: 'UNVERIFIED',
    verifiedAt: null,
    version: 1,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  });

const audit = (outcome: 'created' | 'changed' | 'unchanged', state: ContactAddress) => ({
  outcome,
  state,
  audit: {
    before: { channel: null, state: null, version: null },
    after: { channel: 'email', state: state.state, version: String(state.version) },
  },
});

async function appError(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error;
    throw error;
  }
  throw new Error('expected an AppError');
}

const inContext = <T>(fn: () => Promise<T>): Promise<T> => runWithContext(CONTEXT, fn);

describe('the email address check (D-2)', () => {
  test('accepts a bounded address and refuses the rest', () => {
    for (const good of ['a@b.co', ADDRESS, 'Mixed.Case+tag@Example.Test']) {
      expect(isEmailAddress(good)).toBe(true);
    }
    for (const bad of [
      undefined,
      42,
      '',
      'ab',
      'no-at-sign.test',
      'two@@example.test',
      'a@b@c.test',
      '@example.test',
      'person@localhost',
      'person@.example.test',
      'person@example.test.',
      'person@example..test',
      ' person@example.test',
      'per son@example.test',
      'person@example.test\n',
      `${'x'.repeat(65)}@example.test`,
      `a@${'d'.repeat(250)}.test`,
    ]) {
      expect(isEmailAddress(bad), String(bad)).toBe(false);
    }
  });
});

describe('SetContactAddress (D-4, D-6, D-11, D-12)', () => {
  test('a refusal names the fields, never the value, and touches no store', async () => {
    const { store, members } = fakeStore({});
    const { runtime, sink } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const bad = 'not an address';
    const refused = await appError(
      inContext(() =>
        setContactAddress(runtime, tx, { actor: ACTOR, channel: 'sms', body: { address: bad } }),
      ),
    );
    expect(refused.code).toBe('IDENTITY_REQUEST_INVALID');
    expect(refused.details).toEqual({ fields: ['address', 'channel'] });
    expect(JSON.stringify(refused)).not.toContain(bad);
    expect(JSON.stringify(sink.records)).not.toContain(bad);
    const unknownField = await appError(
      setContactAddress(runtime, tx, {
        actor: ACTOR,
        channel: 'email',
        body: { address: ADDRESS, [ADDRESS]: true },
      }),
    );
    expect(unknownField.details).toEqual({ fields: ['body'] });
    expect(members()).toEqual([]);
    expect(audits()).toEqual([]);
  });

  test('a new address: the runner, one audit row without the address, a DTO without the address', async () => {
    const created = row();
    const { store, calls } = fakeStore({
      runSetContactAddress: () => Promise.resolve(audit('created', created)),
    });
    const { runtime, sink, outbox } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const result = await inContext(() =>
      setContactAddress(runtime, tx, {
        actor: ACTOR,
        channel: 'email',
        body: { address: ADDRESS },
      }),
    );
    expect(calls[0]?.args[1]).toEqual({
      actor: ACTOR,
      userId: USER_ID,
      channel: 'email',
      address: ADDRESS,
    });
    expect(result.outcome).toBe('created');
    expect(result.event).toBeNull();
    expect(result.data).toEqual({
      channel: 'email',
      state: 'UNVERIFIED',
      verified_at: null,
      version: 1,
      updated_at: AT.toISOString(),
    });
    expect(JSON.stringify(result)).not.toContain(ADDRESS);
    const [row0] = audits();
    expect(row0?.[2]).toBe('identity.contact_address.set');
    expect(row0?.[3]).toBe('contact_address');
    expect(summary(row0?.[6])).toEqual({ channel: 'email', state: 'UNVERIFIED', version: '1' });
    expect(JSON.stringify(row0)).not.toContain(ADDRESS);
    expect(outbox.appended).toEqual([]);
    expect(commandLines(sink).map((line) => [line.operation, line.result])).toEqual([
      ['SetContactAddress', 'created'],
    ]);
    expect(JSON.stringify(sink.records)).not.toContain(ADDRESS);
  });

  test('the same address again is unchanged: no audit row', async () => {
    const { store } = fakeStore({
      runSetContactAddress: () => Promise.resolve(audit('unchanged', row())),
    });
    const { runtime } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const result = await setContactAddress(runtime, tx, {
      actor: ACTOR,
      channel: 'email',
      body: { address: ADDRESS },
    });
    expect(result.outcome).toBe('unchanged');
    expect(audits()).toEqual([]);
  });

  test("the runner's refusal is thrown as it is", async () => {
    const { store } = fakeStore({
      runSetContactAddress: () =>
        Promise.resolve(
          refusal(IDENTITY_ACCOUNT_RESTRICTED, {
            operation: 'SetContactAddress',
            account_status: 'SUSPENDED',
          }),
        ),
    });
    const { runtime } = testRuntime(store);
    const { tx, audits } = fakeTransaction();
    const refused = await appError(
      setContactAddress(runtime, tx, {
        actor: ACTOR,
        channel: 'email',
        body: { address: ADDRESS },
      }),
    );
    expect(refused.code).toBe('IDENTITY_ACCOUNT_RESTRICTED');
    expect(audits()).toEqual([]);
  });
});

describe('VerifyContactAddress (D-4)', () => {
  const SYSTEM = Object.freeze({ type: 'system' as const, id: TEST_SYSTEM_ACTOR_ID });

  test('no production actor may verify: the list is empty and a registered actor is refused', async () => {
    expect(VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS).toEqual([]);
    const { store, members } = fakeStore({});
    const { runtime } = testRuntime(store);
    const { tx } = fakeTransaction();
    const registered = {
      type: 'system' as const,
      id: systemActorId('identity.email-verification', SYSTEM_ACTORS),
    };
    await expect(
      verifyContactAddress(runtime, tx, {
        actor: registered,
        userId: USER_ID,
        channel: 'email',
        address: ADDRESS,
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      verifyContactAddress(runtime, tx, {
        actor: { type: 'user', userId: USER_ID } as never,
        userId: USER_ID,
        channel: 'email',
        address: ADDRESS,
      }),
    ).rejects.toThrow(TypeError);
    expect(members()).toEqual([]);
  });

  test('the fixture verifier: the runner gets the clock, one audit row, no address anywhere', async () => {
    const verified = row({ state: 'VERIFIED', verifiedAt: AT, version: 2 });
    const { store, calls } = fakeStore({
      runVerifyContactAddress: () => Promise.resolve(audit('changed', verified)),
    });
    const { runtime, sink } = testRuntime(store, TEST_SYSTEM_ACTORS);
    const { tx, audits } = fakeTransaction();
    const result = await inContext(() =>
      verifyContactAddress(runtime, tx, {
        actor: SYSTEM,
        userId: USER_ID,
        channel: 'email',
        address: ADDRESS,
      }),
    );
    expect(result.data).toEqual({ user_id: USER_ID, result: 'verified' });
    expect(calls[0]?.args[1]).toEqual({
      actor: { type: 'system' },
      userId: USER_ID,
      channel: 'email',
      address: ADDRESS,
      verifiedAt: new Date('2026-11-05T09:15:00.000Z'),
    });
    const [row0] = audits();
    expect(row0?.[2]).toBe('identity.contact_address.verify');
    expect(JSON.stringify(audits())).not.toContain(ADDRESS);
    expect(JSON.stringify(sink.records)).not.toContain(ADDRESS);
  });

  test('a changed address is not-current and an already verified one unchanged: no audit row', async () => {
    for (const [answer, expected] of [
      [{ outcome: 'not-current', state: undefined }, 'not-current'],
      [audit('unchanged', row({ state: 'VERIFIED', verifiedAt: AT })), 'already-verified'],
    ] as const) {
      const { store } = fakeStore({ runVerifyContactAddress: () => Promise.resolve(answer) });
      const { runtime } = testRuntime(store, TEST_SYSTEM_ACTORS);
      const { tx, audits } = fakeTransaction();
      const result = await verifyContactAddress(runtime, tx, {
        actor: SYSTEM,
        userId: USER_ID,
        channel: 'email',
        address: ADDRESS,
      });
      expect(result.outcome).toBe('unchanged');
      expect(result.data.result).toBe(expected);
      expect(audits()).toEqual([]);
    }
  });
});

describe('the delivery-address actor check (D-5)', () => {
  test('only the two registered Engagement delivery actors pass', () => {
    expect(DELIVERY_ADDRESS_SYSTEM_ACTOR_KEYS).toEqual([
      'engagement.send-notification',
      'engagement.retry-delivery',
    ]);
    for (const key of DELIVERY_ADDRESS_SYSTEM_ACTOR_KEYS) {
      const id = systemActorId(key, SYSTEM_ACTORS);
      expect(assertDeliveryAddressActor({ type: 'system', id })).toEqual({
        type: 'system',
        id: id.toLowerCase(),
      });
    }
    for (const other of [
      undefined,
      { type: 'user', id: USER_ID },
      { type: 'system', id: systemActorId('engagement.privacy-export', SYSTEM_ACTORS) },
      { type: 'system', id: systemActorId('customer-identity.hard-delete', SYSTEM_ACTORS) },
      { type: 'system', id: 'not-registered' },
    ]) {
      expect(() => assertDeliveryAddressActor(other)).toThrow(TypeError);
    }
  });
});
