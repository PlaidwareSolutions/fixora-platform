import { randomUUID } from 'node:crypto';

import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { requestFingerprint, runIdempotent } from '@fixora/platform-idempotency';
import { readHttpRecordsOf } from '@fixora/platform-idempotency/testing';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { IDENTITY } from './application.test-support.js';
import {
  EVENT_CONTRACTS,
  type Harness,
  TEST_SYSTEM,
  codeOf,
  createHarness,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import { createCommandRuntime } from './command-support.js';
import { eraseUserPersonalData } from './erase-user.js';
import { buildIdentitySection } from './privacy-export-preparation.js';
import { IDENTITY_STORE } from './store.js';
import { createCustomerIdentityFacade } from '../../contracts/public.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
} from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-ID-008 against a real PostgreSQL (plan section 3): the set and verify commands, the delivery
 * address port for every account state, the privacy export, the ADR-0017 erasure, the schema rules,
 * and the special care: the address appears in no audit row, outbox row or log line.
 */

describe('FIX-ID-008 contact addresses for delivery', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let harness: Harness | undefined;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  const SENDER = Object.freeze({
    type: 'system' as const,
    id: systemActorId('engagement.send-notification', SYSTEM_ACTORS),
  });
  const RETRIER = Object.freeze({
    type: 'system' as const,
    id: systemActorId('engagement.retry-delivery', SYSTEM_ACTORS),
  });
  /** A fresh test address: unique per call, so every scan below finds only its own runs. */
  const newAddress = () => `person-${randomUUID()}@example.test`;
  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ) => db().transaction(async (tx) => [...(await tx.query<Row>(text, params as never)).rows]);
  const set = (userId: string, address: string) =>
    h().run((tx) =>
      h().app.commands.setContactAddress(tx, {
        actor: as(userId),
        channel: 'email',
        body: { address },
      }),
    );
  const verify = (userId: string, address: string) =>
    h().run((tx) =>
      h().app.commands.verifyContactAddress(tx, {
        actor: TEST_SYSTEM,
        userId,
        channel: 'email',
        address,
      }),
    );
  const delivery = (userId: string, actor: object = SENDER, channel = 'email') =>
    createCustomerIdentityFacade({ database: db() }).getDeliveryAddress(actor as never, userId, {
      channel,
    });

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    harness = createHarness(recordTransactionWrites(database));
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('SetContactAddress: created UNVERIFIED, the same address unchanged, a new one replaces and loses verification', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const first = newAddress();
    const created = valueOf(await set(user.userId, first));
    expect(created.outcome).toBe('created');
    expect(created.data).toMatchObject({ channel: 'email', state: 'UNVERIFIED', version: 1 });
    expect(JSON.stringify(created)).not.toContain(first);
    const again = await set(user.userId, first);
    expect(valueOf(again).outcome).toBe('unchanged');
    expect(again.tables).toEqual([]);
    expect(valueOf(await verify(user.userId, first)).data.result).toBe('verified');
    const second = newAddress();
    const replaced = valueOf(await set(user.userId, second));
    expect(replaced.outcome).toBe('changed');
    expect(replaced.data).toMatchObject({ state: 'UNVERIFIED', verified_at: null, version: 3 });
    // another person's row exists, so a read that dropped its owner filter would show it
    const neighbour = await userAt(h(), 'ACTIVE');
    const neighbourAddress = newAddress();
    valueOf(await set(neighbour.userId, neighbourAddress));
    const own = await h().app.queries.getContactAddresses(user.userId);
    expect(own.contact_addresses).toEqual([
      expect.objectContaining({ channel: 'email', address: second, state: 'UNVERIFIED' }),
    ]);
    expect(JSON.stringify(own)).not.toContain(neighbourAddress);
    // the proof of the old address does not verify the new one
    expect(valueOf(await verify(user.userId, first)).data.result).toBe('not-current');
    expect((await delivery(user.userId)).address).toBeNull();
  });

  test('SetContactAddress compares exactly (plan D-2): another spelling in case is another address and loses verification', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const local = `Person-${randomUUID()}`;
    const capitalised = `${local}@Example.test`;
    const lower = capitalised.toLowerCase();
    valueOf(await set(user.userId, capitalised));
    expect(valueOf(await verify(user.userId, capitalised)).data.result).toBe('verified');
    const changed = valueOf(await set(user.userId, lower));
    expect(changed.outcome).toBe('changed');
    expect(changed.data).toMatchObject({ state: 'UNVERIFIED', verified_at: null, version: 3 });
    const own = await h().app.queries.getContactAddresses(user.userId);
    expect(own.contact_addresses).toEqual([
      expect.objectContaining({ address: lower, state: 'UNVERIFIED', version: 3 }),
    ]);
    // and the proof of the capitalised spelling does not verify the lower-case one
    expect(valueOf(await verify(user.userId, capitalised)).data.result).toBe('not-current');
  });

  test('SetContactAddress refuses a restricted account, an erased user and a bad address, and writes nothing', async () => {
    const operator = await userAt(h(), 'ACTIVE');
    for (const status of ['PENDING_VERIFICATION', 'SUSPENDED', 'CLOSED'] as const) {
      const user = await userAt(h(), status, operator.userId);
      const refused = await set(user.userId, newAddress());
      expect(codeOf(refused), status).toBe('IDENTITY_ACCOUNT_RESTRICTED');
      expect(refused.tables, status).toEqual([]);
    }
    const user = await userAt(h(), 'ACTIVE');
    const bad = await set(user.userId, 'not an address');
    expect(codeOf(bad)).toBe('IDENTITY_REQUEST_INVALID');
    expect(JSON.stringify((bad as { error: unknown }).error)).not.toContain('not an address');
    expect(
      await sql('SELECT 1 FROM identity.contact_addresses WHERE user_id = $1', [user.userId]),
    ).toEqual([]);
  });

  test('GetDeliveryAddress answers an address only for a verified address of an ACTIVE account', async () => {
    const operator = await userAt(h(), 'ACTIVE');
    // missing
    const none = await userAt(h(), 'ACTIVE');
    expect(await delivery(none.userId)).toEqual({
      userId: none.userId,
      channel: 'email',
      address: null,
    });
    // unverified
    const unverified = await userAt(h(), 'ACTIVE');
    valueOf(await set(unverified.userId, newAddress()));
    expect((await delivery(unverified.userId)).address).toBeNull();
    // verified and ACTIVE: the one case that answers, for both delivery actors
    const verified = await userAt(h(), 'ACTIVE');
    const address = newAddress();
    valueOf(await set(verified.userId, address));
    valueOf(await verify(verified.userId, address));
    expect((await delivery(verified.userId)).address).toBe(address);
    expect((await delivery(verified.userId, RETRIER)).address).toBe(address);
    // an unknown channel and an unknown user
    expect((await delivery(verified.userId, SENDER, 'sms')).address).toBeNull();
    expect((await delivery(randomUUID())).address).toBeNull();
    // the same verified address on an account in every other state
    const suspended = await userAt(h(), 'ACTIVE');
    const suspendedAddress = newAddress();
    valueOf(await set(suspended.userId, suspendedAddress));
    valueOf(await verify(suspended.userId, suspendedAddress));
    valueOf(
      await h().run((tx) =>
        h().app.commands.suspendUser(tx, {
          actor: as(operator.userId),
          userId: suspended.userId,
          body: { expected_version: suspended.version, reason: 'Fixture suspension' },
        }),
      ),
    );
    expect((await delivery(suspended.userId)).address).toBeNull();
    const closed = await userAt(h(), 'ACTIVE');
    const closedAddress = newAddress();
    valueOf(await set(closed.userId, closedAddress));
    valueOf(await verify(closed.userId, closedAddress));
    valueOf(
      await h().run((tx) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: as(closed.userId),
          body: { expected_version: closed.version },
        }),
      ),
    );
    expect((await delivery(closed.userId)).address).toBeNull();
    // PENDING_VERIFICATION: a verified row cannot be set through the command; the port still refuses it
    const pending = await userAt(h(), 'PENDING_VERIFICATION');
    await sql(
      "INSERT INTO identity.contact_addresses (user_id, channel, address, state, verified_at) VALUES ($1, 'email', $2, 'VERIFIED', now())",
      [pending.userId, newAddress()],
    );
    expect((await delivery(pending.userId)).address).toBeNull();
  });

  test('GetDeliveryAddress refuses every actor but the two Engagement delivery actors, before any statement', async () => {
    const user = await userAt(h(), 'ACTIVE');
    for (const actor of [
      { type: 'user', userId: user.userId },
      { type: 'system', id: systemActorId('engagement.privacy-export', SYSTEM_ACTORS) },
      { type: 'system', id: systemActorId('customer-identity.hard-delete', SYSTEM_ACTORS) },
      { type: 'system', id: TEST_SYSTEM.id },
    ]) {
      await expect(delivery(user.userId, actor)).rejects.toThrow(TypeError);
    }
  });

  test('VerifyContactAddress: refused for a CLOSED account, idempotent when verified', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const address = newAddress();
    valueOf(await set(user.userId, address));
    expect(valueOf(await verify(user.userId, address)).data.result).toBe('verified');
    const again = await verify(user.userId, address);
    expect(valueOf(again).data.result).toBe('already-verified');
    expect(again.tables).toEqual([]);
    const closing = await userAt(h(), 'ACTIVE');
    const closingAddress = newAddress();
    valueOf(await set(closing.userId, closingAddress));
    valueOf(
      await h().run((tx) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: as(closing.userId),
          body: { expected_version: closing.version },
        }),
      ),
    );
    expect(codeOf(await verify(closing.userId, closingAddress))).toBe(
      'IDENTITY_ACCOUNT_RESTRICTED',
    );
  });

  test('the Identity export section carries the person’s own address, and the ADR-0017 erasure removes it', async () => {
    const runtime = createCommandRuntime({
      store: IDENTITY_STORE,
      logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
      telemetry: NOOP_TELEMETRY,
      outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
    });
    const user = await userAt(h(), 'ACTIVE');
    const other = await userAt(h(), 'ACTIVE');
    const address = newAddress();
    const otherAddress = newAddress();
    valueOf(await set(user.userId, address));
    valueOf(await verify(user.userId, address));
    valueOf(await set(other.userId, otherAddress));
    // the HTTP records the contact-address PUT leaves for 30 days, one per person (G-ID-008-1)
    const putRecord = (identity: { provider: string; subject: string }, body: string) =>
      db().transaction((tx) =>
        runIdempotent(
          tx,
          {
            operationId: 'setContactAddress',
            key: `key-${randomUUID()}`,
            actor: identity,
            fingerprint: requestFingerprint({
              method: 'PUT',
              operationId: 'setContactAddress',
              params: { channel: 'email' },
              query: [],
              body: { address: body },
            }),
          },
          () => Promise.resolve({ status: 200 }),
        ),
      );
    await putRecord(user.identity, address);
    await putRecord(other.identity, otherAddress);
    expect(await readHttpRecordsOf(db(), user.identity)).toHaveLength(1);
    const section = JSON.parse(
      new TextDecoder().decode(
        await db().transaction((tx) => buildIdentitySection(runtime, tx, user.userId)),
      ),
    ) as { contact_addresses: unknown[] };
    expect(section.contact_addresses).toEqual([
      {
        channel: 'email',
        address,
        state: 'VERIFIED',
        verified_at: expect.any(String) as unknown,
        updated_at: expect.any(String) as unknown,
      },
    ]);
    expect(JSON.stringify(section)).not.toContain(otherAddress);
    // the erasure: closed, then EraseUserPersonalData as the ADR-0017 hard-delete pass runs it
    valueOf(
      await h().run((tx) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: as(user.userId),
          body: { expected_version: user.version },
        }),
      ),
    );
    const erased = await runWithContext({ correlation_id: randomUUID() }, () =>
      db().transaction((tx) =>
        eraseUserPersonalData(runtime, tx, {
          actor: {
            type: 'system',
            id: systemActorId('customer-identity.hard-delete', SYSTEM_ACTORS),
          },
          userId: user.userId,
        }),
      ),
    );
    expect(erased.data.result).toBe('erased');
    // G-ID-008-1: the erased person's HTTP records are gone, another person's stays
    expect(await readHttpRecordsOf(db(), user.identity)).toEqual([]);
    expect(await readHttpRecordsOf(db(), other.identity)).toEqual([
      { operation: 'http:setContactAddress', status: 'completed' },
    ]);
    expect(
      await sql('SELECT 1 FROM identity.contact_addresses WHERE user_id = $1', [user.userId]),
    ).toEqual([]);
    expect(
      await sql('SELECT 1 FROM identity.contact_addresses WHERE user_id = $1', [other.userId]),
    ).toHaveLength(1);
    expect((await delivery(user.userId)).address).toBeNull();
    // an erased user can never be given an address again
    expect(codeOf(await set(user.userId, newAddress()))).toBe('IDENTITY_USER_ERASED');
  });

  test('no audit row, outbox row or log line carries the address', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const first = newAddress();
    const second = newAddress();
    valueOf(await set(user.userId, first));
    valueOf(await verify(user.userId, first));
    valueOf(await set(user.userId, second));
    expect(codeOf(await set(user.userId, `${second} `))).toBe('IDENTITY_REQUEST_INVALID');
    await delivery(user.userId);
    const [row] = await sql<{ id: string }>(
      'SELECT id::text AS id FROM identity.contact_addresses WHERE user_id = $1',
      [user.userId],
    );
    const rowId = row?.id ?? '';
    // every audit row the person and the verifier wrote, and every event on the user or the row
    // (the whole-table scans run in the API suite, which may name platform tables)
    const audits = [
      ...(await readAuditEvents(db(), { actorId: user.userId })),
      ...(await readAuditEvents(db(), { actorId: TEST_SYSTEM.id })),
    ];
    // the person's two sets, then the verifier's one (read per actor)
    expect(
      audits.filter((entry) => entry.resource_id === rowId).map((entry) => entry.action),
    ).toEqual([
      'identity.contact_address.set',
      'identity.contact_address.set',
      'identity.contact_address.verify',
    ]);
    const events = [
      ...(await readOutboxEvents(db(), { aggregateId: user.userId })),
      ...(await readOutboxEvents(db(), { aggregateId: rowId })),
    ];
    for (const address of [first, second]) {
      expect(JSON.stringify(audits)).not.toContain(address);
      expect(JSON.stringify(events)).not.toContain(address);
      expect(JSON.stringify(h().sink.records)).not.toContain(address);
    }
    expect(events.filter((event) => JSON.stringify(event).includes(rowId))).toEqual([]);
  });

  test('the schema refuses a second row per channel, another channel, a verified row without an instant, a verified address change and a change of an identity column', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const other = await userAt(h(), 'ACTIVE');
    const refusal = async (text: string, params: readonly unknown[] = []) =>
      constraintOf(await appRejection(sql(text, params)));
    const insert = (channel: string, state: string, verified: boolean) =>
      refusal(
        `INSERT INTO identity.contact_addresses (user_id, channel, address, state, verified_at) VALUES ($1, $2, $3, $4, ${verified ? 'now()' : 'NULL'})`,
        [user.userId, channel, newAddress(), state],
      );
    expect(await insert('sms', 'UNVERIFIED', false)).toBe('contact_addresses_channel_check');
    expect(await insert('email', 'VERIFIED', false)).toBe('contact_addresses_verified_check');
    expect(await insert('email', 'UNVERIFIED', true)).toBe('contact_addresses_verified_check');
    expect(
      await refusal(
        "INSERT INTO identity.contact_addresses (user_id, channel, address) VALUES ($1, 'email', 'has space@example.test')",
        [user.userId],
      ),
    ).toBe('contact_addresses_address_check');
    await sql(
      "INSERT INTO identity.contact_addresses (user_id, channel, address, state, verified_at) VALUES ($1, 'email', $2, 'VERIFIED', now())",
      [user.userId, newAddress()],
    );
    expect(await insert('email', 'UNVERIFIED', false)).toBe('contact_addresses_user_channel_key');
    expect(
      await refusal('UPDATE identity.contact_addresses SET address = $2 WHERE user_id = $1', [
        user.userId,
        newAddress(),
      ]),
    ).toBe('contact_addresses_change_unverified');
    // the identity columns are fixed: id, user, channel and creation instant
    for (const [column, value] of [
      ['id', randomUUID()],
      ['user_id', other.userId],
      ['channel', 'sms'],
      ['created_at', '2020-01-01T00:00:00Z'],
    ] as const) {
      expect(
        await refusal(`UPDATE identity.contact_addresses SET ${column} = $2 WHERE user_id = $1`, [
          user.userId,
          value,
        ]),
        column,
      ).toBe('contact_addresses_identity_fixed');
    }
    expect(
      await sql<{ n: number }>(
        'SELECT count(*)::int AS n FROM identity.contact_addresses WHERE user_id = $1',
        [other.userId],
      ),
    ).toEqual([{ n: 0 }]);
  });
});
