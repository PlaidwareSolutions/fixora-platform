import { randomUUID } from 'node:crypto';

import { money } from '@fixora/money';
import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  PAYMENT_CALL_REPEAT_WINDOW_SECONDS,
  type PaymentCallRequest,
  callPaymentProvider,
  claimPaymentCall,
} from './calls.js';
import {
  type NotTakenScope,
  paymentCallRepeatableUntil,
  readHoldsSinceRequest,
  readNothingTaken,
} from './not-taken.js';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  scriptedFailure,
  succeed,
} from './testing.js';

/**
 * G-COM-002-16 against a real PostgreSQL: what each kind of request is asked about, and which answers of the
 * provider show that nothing was taken. Fails closed without `DATABASE_URL`.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-COM-005 suite fails closed without it';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

const CONTEXT = { correlationId: 'com-002-16', cancellation: NEVER_CANCELLED };
const AT = new Date('2026-12-29T09:59:58.000Z');
const USD = (minor: bigint) => money(minor, 'USD');
const HELD = USD(12_550n);
const RAISED = USD(15_000n);

const hold = (amount = HELD, over: object = {}) =>
  succeed({
    found: true,
    subject: 'AUTHORIZATION',
    status: 'SUCCEEDED',
    providerReference: 'pi_1',
    amount,
    occurredAt: AT,
    ...over,
  });
const nothing = (over: object = {}) => succeed({ found: false, ...over });

const KINDS: readonly {
  readonly call: (operationId: string) => PaymentCallRequest;
  readonly scope: NotTakenScope;
  readonly asks: object;
  readonly proof: unknown;
  /** Neither a proof nor a sign of the request. */
  readonly silent: readonly unknown[];
  /** What the request may have done. */
  readonly shown: readonly unknown[];
}[] = [
  {
    call: (operationId) => ({
      operation: 'authorize',
      input: {
        operationId,
        customerReference: 'cus_1',
        paymentMethodReference: 'pm_1',
        amount: HELD,
      },
    }),
    scope: { customerReference: 'cus_1' },
    asks: {
      subject: 'AUTHORIZATION',
      customerReference: 'cus_1',
      notBefore: expect.any(Date) as unknown,
    },
    proof: nothing({ nothingTaken: true }),
    silent: [nothing()],
    shown: [hold()],
  },
  {
    call: (operationId) => ({
      operation: 'refund',
      input: { operationId, captureReference: 'ch_1', amount: USD(500n) },
    }),
    scope: { paymentReference: 'ch_1' },
    asks: { subject: 'REFUND', paymentReference: 'ch_1', notBefore: expect.any(Date) as unknown },
    proof: nothing({ nothingTaken: true }),
    silent: [nothing()],
    shown: [hold(USD(500n), { subject: 'REFUND', providerReference: 're_1', status: 'PENDING' })],
  },
  {
    call: (operationId) => ({
      operation: 'capture',
      input: {
        operationId,
        authorizationReference: 'pi_1',
        amount: HELD,
        platformFee: USD(0n),
      },
    }),
    scope: { holdReference: 'pi_1' },
    asks: { subject: 'CAPTURE', providerReference: 'pi_1' },
    proof: nothing({ holdStands: true }),
    // a hold that is gone proves that nothing was charged, and that is answered another way
    silent: [nothing(), hold(HELD, { subject: 'CAPTURE', status: 'DECLINED', amount: null })],
    shown: [
      hold(HELD, { subject: 'CAPTURE' }),
      hold(HELD, { subject: 'CAPTURE', status: 'PENDING', amount: null }),
    ],
  },
  {
    call: (operationId) => ({
      operation: 'adjustAuthorization',
      input: { operationId, authorizationReference: 'pi_1', amount: RAISED },
    }),
    scope: { holdReference: 'pi_1', heldAmount: HELD },
    asks: { subject: 'CAPTURE', providerReference: 'pi_1' },
    proof: nothing({ holdStands: true, heldAmount: HELD }),
    silent: [nothing(), nothing({ heldAmount: HELD }), nothing({ holdStands: true })],
    shown: [
      nothing({ holdStands: true, heldAmount: RAISED }),
      nothing({ holdStands: true, heldAmount: USD(1n) }),
      hold(HELD, { subject: 'CAPTURE' }),
      hold(HELD, { subject: 'CAPTURE', status: 'PENDING', amount: null }),
    ],
  },
  {
    call: (operationId) => ({
      operation: 'replaceAuthorization',
      input: {
        operationId,
        replacedAuthorizationReference: 'pi_0',
        customerReference: 'cus_1',
        amount: HELD,
      },
    }),
    scope: { customerReference: 'cus_1' },
    asks: {
      subject: 'AUTHORIZATION_REPLACEMENT',
      customerReference: 'cus_1',
      notBefore: expect.any(Date) as unknown,
    },
    proof: nothing({ nothingTaken: true }),
    silent: [nothing()],
    shown: [hold(HELD, { subject: 'AUTHORIZATION_REPLACEMENT' })],
  },
];

function kindAt(at: number): (typeof KINDS)[number] {
  const kind = KINDS[at];
  if (kind === undefined) throw new Error('no such kind');
  return kind;
}

describe('G-COM-002-16: whether the provider shows that a request took nothing', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };

  beforeAll(async () => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  /** A request whose answer was lost. */
  async function lost(fake: ScriptedPaymentProvider, call: PaymentCallRequest) {
    fake.scripts[call.operation].script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, call.operation));
    expect(await callPaymentProvider(db(), fake.providers, call, CONTEXT)).toMatchObject({
      result: { status: 'UNKNOWN' },
    });
  }

  test.each(KINDS.map((kind) => [kind.call('').operation, kind] as const))(
    '%s: only its own proof counts, and nothing is sent',
    async (operation, { call: request, scope, asks, proof, silent, shown }) => {
      const fake = createScriptedPaymentProvider();
      const id = randomUUID();
      const call = request(id);
      await lost(fake, call);
      const read = () => readNothingTaken(db(), fake.providers, id, CONTEXT, scope);
      fake.scripts.getPaymentStatus.script(proof as never);
      const before = Date.now() - 1_000;
      const found = await read();
      expect(found).toMatchObject({
        nothingTaken: true,
        holdGone: false,
        showsRequest: false,
        failureCode: null,
      });
      expect(found?.startedAt.getTime()).toBeGreaterThan(before);
      expect(fake.sentInputs('getPaymentStatus')).toEqual([
        { ...asks, ...('providerReference' in asks ? {} : { operationId: id }) },
      ]);
      for (const [answers, showsRequest] of [
        [silent, false],
        [shown, true],
      ] as const) {
        for (const answer of answers) {
          fake.scripts.getPaymentStatus.script(answer as never);
          expect(await read()).toMatchObject({
            nothingTaken: false,
            holdGone: false,
            showsRequest,
          });
        }
      }
      fake.scripts.getPaymentStatus.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'getPaymentStatus'),
      );
      expect(await read()).toMatchObject({
        nothingTaken: false,
        failureCode: PROVIDER_UNAVAILABLE.code,
      });
      expect(fake.scripts[operation].callCount).toBe(1);
    },
  );

  test.each(['authorize', 'replaceAuthorization'] as const)(
    '%s: the one hold of the request, cancelled and never charged, keeps nothing (G-COM-005-46)',
    async (operation) => {
      const fake = createScriptedPaymentProvider();
      const id = randomUUID();
      const found = KINDS.find((kind) => kind.call('').operation === operation);
      if (found === undefined) throw new Error(`no ${operation}`);
      await lost(fake, found.call(id));
      fake.scripts.getPaymentStatus.script(nothing({ holdGone: 'pi_gone' }));
      expect(await readNothingTaken(db(), fake.providers, id, CONTEXT, found.scope)).toMatchObject({
        nothingTaken: true,
        holdGone: true,
        goneHold: 'pi_gone',
        showsRequest: false,
      });
    },
  );

  test('of a charge or a refund it says nothing (G-COM-005-46)', async () => {
    const fake = createScriptedPaymentProvider();
    for (const operation of ['capture', 'refund']) {
      const id = randomUUID();
      const found = KINDS.find((kind) => kind.call('').operation === operation);
      if (found === undefined) throw new Error(`no ${operation}`);
      await lost(fake, found.call(id));
      fake.scripts.getPaymentStatus.script(nothing({ holdGone: 'pi_gone' }));
      expect(await readNothingTaken(db(), fake.providers, id, CONTEXT, found.scope)).toMatchObject({
        nothingTaken: false,
        holdGone: false,
        goneHold: null,
      });
    }
  });

  test('a hold that names this very raise is no proof, whatever it keeps; one that names another raise is (G-HO-013-H5-2)', async () => {
    const fake = createScriptedPaymentProvider();
    const id = randomUUID();
    const raise = kindAt(3);
    await lost(fake, raise.call(id));
    const names = (raisedBy: string) => nothing({ holdStands: true, heldAmount: HELD, raisedBy });
    fake.scripts.getPaymentStatus.script(names(id), names(randomUUID()));
    const read = () => readNothingTaken(db(), fake.providers, id, CONTEXT, raise.scope);
    expect(await read()).toMatchObject({ nothingTaken: false, showsRequest: true });
    expect(await read()).toMatchObject({ nothingTaken: true, showsRequest: false });
  });

  test('a raise whose hold is gone and was never charged holds nothing; another hold says nothing', async () => {
    const fake = createScriptedPaymentProvider();
    const id = randomUUID();
    const raise = kindAt(3);
    await lost(fake, raise.call(id));
    const gone = { subject: 'CAPTURE', status: 'DECLINED', amount: null };
    fake.scripts.getPaymentStatus.script(
      hold(HELD, gone),
      hold(HELD, { ...gone, providerReference: 'pi_2' }),
    );
    const read = () => readNothingTaken(db(), fake.providers, id, CONTEXT, raise.scope);
    expect(await read()).toMatchObject({ nothingTaken: true, holdGone: true, showsRequest: false });
    expect(await read()).not.toMatchObject({ nothingTaken: true });
  });

  test('a refund that is there and gave nothing back itself proves it too; a hold never does (RS-8, RS-9)', async () => {
    const fake = createScriptedPaymentProvider();
    const asked = async (at: number, answer: ReturnType<typeof hold>, known: string[] = []) => {
      const id = randomUUID();
      const { call, scope } = kindAt(at);
      await lost(fake, call(id));
      fake.scripts.getPaymentStatus.script(answer);
      return readNothingTaken(db(), fake.providers, id, CONTEXT, {
        ...scope,
        recordedElsewhere: known,
      });
    };
    const refund = (over: object) => hold(USD(500n), { subject: 'REFUND', ...over });
    const paid = refund({ providerReference: 're_1' });
    const proven = { nothingTaken: true, showsRequest: false };
    const shows = { nothingTaken: false, showsRequest: true };
    expect(await asked(1, refund({ status: 'DECLINED', amount: null }))).toMatchObject(proven);
    expect(await asked(1, paid, ['re_1'])).toMatchObject(proven);
    expect(await asked(1, paid, ['re_2'])).toMatchObject(shows);
    expect(
      await asked(1, refund({ providerReference: 're_1', status: 'PENDING', amount: null }), [
        're_1',
      ]),
    ).toMatchObject(shows);
    expect(await asked(0, hold(HELD, { status: 'DECLINED', amount: null }))).toMatchObject(shows);
  });

  test('no call, one that is still out, and one of another kind are not asked about', async () => {
    const fake = createScriptedPaymentProvider();
    const read = (id: string) => readNothingTaken(db(), fake.providers, id, CONTEXT, {});
    expect(await read(randomUUID())).toBeUndefined();
    const out = randomUUID();
    await db().transaction((tx) =>
      claimPaymentCall(tx, { provider: fake.providers.provider, call: kindAt(0).call(out) }),
    );
    expect(await read(out)).toBeUndefined();
    const release = randomUUID();
    await lost(fake, {
      operation: 'releaseAuthorization',
      input: { operationId: release, authorizationReference: 'pi_1', amount: HELD },
    });
    expect(await read(release)).toBeUndefined();
    expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
  });

  test('a charge or a raise without what it is compared with, and a read inside a transaction, are refused', async () => {
    const fake = createScriptedPaymentProvider();
    for (const [at, scope] of [
      [2, {}],
      [3, { holdReference: 'pi_1' }],
      [3, { holdReference: 'pi_1', heldAmount: RAISED }],
    ] as const) {
      const id = randomUUID();
      await lost(fake, kindAt(at).call(id));
      await expect(readNothingTaken(db(), fake.providers, id, CONTEXT, scope)).rejects.toThrow(
        TypeError,
      );
    }
    await expect(
      db().transaction(() => readNothingTaken(db(), fake.providers, randomUUID(), CONTEXT, {})),
    ).rejects.toThrow(/inside a caller/);
    expect(fake.scripts.getPaymentStatus.callCount).toBe(0);
  });

  test('G-COM-005-15: the holds of the customer since the request, taken only whole and well formed', async () => {
    const fake = createScriptedPaymentProvider();
    const id = randomUUID();
    await lost(fake, kindAt(0).call(id));
    const read = () => readHoldsSinceRequest(db(), fake.providers, id, CONTEXT, 'cus_1');
    const gone = { providerReference: 'pi_1', operationId: id, gone: true };
    const stands = { providerReference: 'pi_2', operationId: null, gone: false };
    fake.scripts.listHolds.script(
      succeed({ complete: true, holds: [{ ...gone, extra: 'dropped' }, stands] }),
      succeed({ complete: false, holds: [gone] }),
    );
    const before = Date.now() - 1_000;
    const found = await read();
    expect(found).toMatchObject({
      listed: { complete: true, holds: [gone, stands] },
      failureCode: null,
    });
    expect(found?.startedAt.getTime()).toBeGreaterThan(before);
    expect(fake.sentInputs('listHolds')).toEqual([
      { customerReference: 'cus_1', notBefore: expect.any(Date) as unknown },
    ]);
    expect(await read()).toMatchObject({ listed: { complete: false }, failureCode: null });
    for (const answer of [
      {},
      { complete: true },
      { complete: 'yes', holds: [gone] },
      { complete: true, holds: [gone, gone] },
      { complete: true, holds: [{ ...gone, gone: 'yes' }] },
      { complete: true, holds: [{ ...gone, operationId: undefined }] },
      { complete: true, holds: [{ operationId: null, gone: true }] },
    ]) {
      fake.scripts.listHolds.script(succeed(answer));
      expect(await read()).toMatchObject({
        listed: { complete: false },
        failureCode: 'PROVIDER_INVALID_RESPONSE',
      });
    }
    fake.scripts.listHolds.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'listHolds'));
    expect(await read()).toMatchObject({
      listed: { complete: false },
      failureCode: PROVIDER_UNAVAILABLE.code,
    });
  });

  test('G-COM-005-15: the holds are asked for only for a first hold that is not on its way', async () => {
    const fake = createScriptedPaymentProvider();
    const read = (id: string) => readHoldsSinceRequest(db(), fake.providers, id, CONTEXT, 'cus_1');
    expect(await read(randomUUID())).toBeUndefined();
    const out = randomUUID();
    await db().transaction((tx) =>
      claimPaymentCall(tx, { provider: fake.providers.provider, call: kindAt(0).call(out) }),
    );
    expect(await read(out)).toBeUndefined();
    const raise = randomUUID();
    await lost(fake, kindAt(3).call(raise));
    expect(await read(raise)).toBeUndefined();
    await expect(
      readHoldsSinceRequest(db(), fake.providers, out, CONTEXT, undefined as never),
    ).rejects.toThrow(TypeError);
    await expect(db().transaction(() => read(out))).rejects.toThrow(/inside a caller/);
    expect(fake.scripts.listHolds.callCount).toBe(0);
  });

  test('until when it may be sent again counts from the first claim', async () => {
    const fake = createScriptedPaymentProvider();
    const until = (id: string) => db().transaction((tx) => paymentCallRepeatableUntil(tx, id));
    expect(await until(randomUUID())).toBeUndefined();
    const id = randomUUID();
    await lost(fake, kindAt(0).call(id));
    const left = Number(await until(id)) - Date.now();
    expect(left).toBeGreaterThan((PAYMENT_CALL_REPEAT_WINDOW_SECONDS - 60) * 1_000);
    await db().transaction((tx) =>
      ageTestPaymentCall(tx, id, PAYMENT_CALL_REPEAT_WINDOW_SECONDS + 1),
    );
    expect(Number(await until(id))).toBeLessThan(Date.now());
  });
});
