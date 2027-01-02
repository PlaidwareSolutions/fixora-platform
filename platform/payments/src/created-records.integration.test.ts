import { randomUUID } from 'node:crypto';

import {
  NEVER_CANCELLED,
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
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
import { money } from '@fixora/money';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  PAYMENT_CALL_REPEAT_WINDOW_SECONDS,
  type PaymentCallRequest,
  callPaymentProvider,
  claimPaymentCall,
  completeWithConflict,
  dispatchPaymentCall,
  readPaymentCall,
} from './calls.js';
import {
  type RecordCallRequest,
  confirmCreatedRecord,
  findCreatedRecord,
} from './created-records.js';
import { askOnboardingAddress } from './onboarding-address.js';
import { registerPaymentProviders } from './providers.js';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  lapseTestPaymentCall,
  scriptedFailure,
  succeed,
} from './testing.js';

/**
 * G-COM-002-9 (ADR-0019, amendment 2026-12-24, part B) against a real PostgreSQL: a customer or a
 * payee call whose answer was lost is sent again under the same id inside the window, or the record it
 * made is looked for and confirmed. Fails closed without `DATABASE_URL`.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-COM-006 suite fails closed without it';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

const CONTEXT = { correlationId: 'com-002-9', cancellation: NEVER_CANCELLED };
const PROVIDER_TIME = new Date('2026-12-24T09:59:58.000Z');
const HOUR = 60 * 60;

const CUSTOMER_ID = '00000000-0000-4000-8000-0000000000bb';

/** The two calls the rule covers, with the answer and the search each has. */
const KINDS = [
  {
    operation: 'createCustomerReference',
    find: 'findCustomerReferences',
    call: (operationId: string = randomUUID()): RecordCallRequest => ({
      operation: 'createCustomerReference',
      input: { operationId, customerId: CUSTOMER_ID, payeeReference: 'acct_1' },
    }),
    made: (reference: string) =>
      succeed({ customerReference: reference, occurredAt: PROVIDER_TIME }),
  },
  {
    operation: 'onboardPayee',
    find: 'findPayees',
    call: (operationId: string = randomUUID()): RecordCallRequest => ({
      operation: 'onboardPayee',
      input: { operationId, payeeOrganizationId: '00000000-0000-4000-8000-0000000000aa' },
    }),
    made: (reference: string) =>
      succeed({ payeeReference: reference, onboarding: null, occurredAt: PROVIDER_TIME }),
  },
] as const;

describe('G-COM-002-9: a customer or payee record whose answer was lost', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };

  // the database is shared by these tests, and a reference belongs to one call
  let run = '';
  beforeEach(() => {
    run = randomUUID();
  });
  const rec = (n: number): string => `rec_${run}_${String(n)}`;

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

  const ask = (fake: ScriptedPaymentProvider, call: PaymentCallRequest, repeatUnclear = false) =>
    callPaymentProvider(db(), fake.providers, call, CONTEXT, { repeatUnclear });
  const recorded = (call: PaymentCallRequest) =>
    db().transaction((tx) => readPaymentCall(tx, call.input.operationId));
  const age = (call: PaymentCallRequest, seconds: number) =>
    db().transaction((tx) => ageTestPaymentCall(tx, call.input.operationId, seconds));
  const found = (...references: string[]) =>
    succeed(references.map((reference) => ({ reference, occurredAt: PROVIDER_TIME })));

  /**
   * One database per caller, each stopping before its third transaction (the one that records) until
   * all `callers` are there.
   */
  const meeting = (callers: number): (() => Database) => {
    let open = (): void => undefined;
    const all = new Promise<void>((resolve) => {
      open = resolve;
    });
    let there = 0;
    return () => {
      let transactions = 0;
      return {
        ...db(),
        transaction: async (fn, ...rest) => {
          transactions += 1;
          if (transactions === 3) {
            there += 1;
            if (there === callers) open();
            await all;
          }
          return db().transaction(fn, ...rest);
        },
      };
    };
  };

  /** Providers whose search always lists this one record. */
  const listing = (fake: ScriptedPaymentProvider, reference: string) => {
    const list = () => Promise.resolve([{ reference, occurredAt: PROVIDER_TIME }]);
    return registerPaymentProviders({
      gateway: { ...fake.gateway, findCustomerReferences: list },
      payouts: { ...fake.payouts, findPayees: list },
    });
  };

  describe.each(KINDS)('$operation', ({ operation, find, call: request, made }) => {
    /** A call whose answer was lost. */
    async function lost(fake: ScriptedPaymentProvider): Promise<RecordCallRequest> {
      const call = request();
      fake.scripts[operation].script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, operation));
      expect(await ask(fake, call)).toMatchObject({ result: { status: 'UNKNOWN' } });
      return call;
    }

    test('it goes out again only when a person asks, under the same id, and its answer settles it', async () => {
      const fake = createScriptedPaymentProvider();
      const call = await lost(fake);
      expect(await ask(fake, call)).toMatchObject({ kind: 'RECONCILE' });
      expect(fake.scripts[operation].callCount).toBe(1);
      fake.scripts[operation].script(made(rec(1)));
      expect(await ask(fake, call, true)).toMatchObject({
        kind: 'RESULT',
        replayed: false,
        conflict: false,
        result: { status: 'SUCCEEDED', providerReference: rec(1) },
      });
      const { operationId } = call.input;
      expect(fake.sentOperationIds(operation)).toEqual([operationId, operationId]);
      expect(fake.sentInputs(operation)[1]).toEqual(fake.sentInputs(operation)[0]);
      // settled: asking again sends nothing
      expect(await ask(fake, call, true)).toMatchObject({
        kind: 'RESULT',
        replayed: true,
        conflict: false,
      });
      expect(fake.scripts[operation].callCount).toBe(2);
    });

    test('a caller that stopped before its answer: only after its lease', async () => {
      const fake = createScriptedPaymentProvider();
      const call = request();
      await db().transaction((tx) =>
        claimPaymentCall(tx, { provider: fake.providers.provider, call }),
      );
      expect(await ask(fake, call, true)).toEqual({ kind: 'IN_PROGRESS' });
      await db().transaction((tx) => lapseTestPaymentCall(tx, call.input.operationId));
      fake.scripts[operation].script(made(rec(1)));
      expect(await ask(fake, call, true)).toMatchObject({ result: { status: 'SUCCEEDED' } });
    });

    test('the window: just inside it goes out, after it nothing does, and a repeat does not restart it', async () => {
      const fake = createScriptedPaymentProvider();
      const call = await lost(fake);
      await age(call, PAYMENT_CALL_REPEAT_WINDOW_SECONDS - 60);
      fake.scripts[operation].script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, operation));
      expect(await ask(fake, call, true)).toMatchObject({ kind: 'RESULT' });
      await age(call, PAYMENT_CALL_REPEAT_WINDOW_SECONDS + 1);
      expect(await ask(fake, call, true)).toMatchObject({ kind: 'RECONCILE' });
      expect(fake.scripts[operation].callCount).toBe(2);
    });

    test.each([
      ['not taken', PROVIDER_UNAVAILABLE, 'NOT_TAKEN'],
      ['refused', PROVIDER_REJECTED, 'REFUSED'],
      ['unreadable', PROVIDER_INVALID_RESPONSE, undefined],
      ['lost again', PROVIDER_OUTCOME_UNKNOWN, undefined],
    ])(
      'a repeat that is %s leaves the call unknown: it never goes out by itself or after the window',
      async (_name, code, repeat) => {
        const fake = createScriptedPaymentProvider();
        const call = await lost(fake);
        fake.scripts[operation].script(scriptedFailure(code, operation));
        const outcome = await ask(fake, call, true);
        expect(outcome).toMatchObject({ kind: 'RESULT', result: { status: 'UNKNOWN' } });
        // the caller can say how the repeat ended; without one, only that it is still unknown
        expect('repeat' in outcome ? outcome.repeat : undefined).toBe(repeat);
        expect(await recorded(call)).toMatchObject({ status: 'UNKNOWN' });
        // the ordinary path would send a call that was "not taken" again, whatever its age
        expect(await ask(fake, call)).toMatchObject({ kind: 'RECONCILE' });
        await age(call, 25 * HOUR);
        expect(await ask(fake, call, true)).toMatchObject({ kind: 'RECONCILE' });
        expect(fake.scripts[operation].callCount).toBe(2);
      },
    );

    test('two people at once: one request goes out', async () => {
      const fake = createScriptedPaymentProvider();
      const call = await lost(fake);
      fake.scripts[operation].script(made(rec(1)), made(rec(2)));
      const both = await Promise.all([ask(fake, call, true), ask(fake, call, true)]);
      expect(fake.scripts[operation].callCount).toBe(2);
      expect(both.filter((o) => o.kind === 'RESULT' && !o.replayed)).toHaveLength(1);
      expect(await recorded(call)).toMatchObject({ providerReference: rec(1) });
    });

    test('another request under the id, or a check that says no, sends nothing', async () => {
      const fake = createScriptedPaymentProvider();
      const call = await lost(fake);
      const other =
        call.operation === 'onboardPayee'
          ? { ...call, input: { ...call.input, payeeOrganizationId: randomUUID() } }
          : { ...call, input: { ...call.input, payeeReference: 'acct_2' } };
      expect(await ask(fake, other as RecordCallRequest, true)).toEqual({ kind: 'MISMATCH' });
      await expect(
        callPaymentProvider(db(), fake.providers, call, CONTEXT, {
          repeatUnclear: true,
          beforeSend: () => Promise.reject(new Error('withheld')),
        }),
      ).rejects.toThrow('withheld');
      expect(await recorded(call)).toMatchObject({ status: 'UNKNOWN' });
      expect(fake.scripts[operation].callCount).toBe(1);
      // looking is bound to the same request
      expect(
        await findCreatedRecord(db(), fake.providers, other as RecordCallRequest, CONTEXT),
      ).toEqual({ kind: 'MISMATCH' });
      expect(fake.scripts[find].callCount).toBe(0);
    });

    test.each([
      ['names another record: a conflict', 2, true],
      ['names the same record: no conflict', 1, false],
    ])('the first attempt answers late and %s', async (_name, late, conflict) => {
      const fake = createScriptedPaymentProvider();
      const call = request();
      const claimed = await db().transaction((tx) =>
        claimPaymentCall(tx, { provider: fake.providers.provider, call }),
      );
      if (claimed.kind !== 'DISPATCH') throw new Error('not claimed');
      fake.scripts[operation].script(made(rec(late)), made(rec(1)));
      const first = await dispatchPaymentCall(fake.providers, claimed.claim, CONTEXT);
      await db().transaction((tx) => lapseTestPaymentCall(tx, call.input.operationId));
      expect(await ask(fake, call, true)).toMatchObject({
        result: { providerReference: rec(1) },
      });
      expect(await db().transaction((tx) => completeWithConflict(tx, first))).toMatchObject({
        applied: false,
        conflict,
        result: { providerReference: rec(1) },
      });
    });

    test('looking changes nothing; confirming the one record found settles the call, also after the window', async () => {
      const fake = createScriptedPaymentProvider();
      const call = await lost(fake);
      await age(call, 30 * 24 * HOUR);
      fake.scripts[find].script(found(rec(1)), found(rec(1)), found(rec(1)));
      expect(await findCreatedRecord(db(), fake.providers, call, CONTEXT)).toEqual({
        kind: 'FOUND',
        reference: rec(1),
        occurredAt: PROVIDER_TIME,
      });
      expect(await recorded(call)).toMatchObject({ status: 'UNKNOWN' });
      const [query] = fake.sentInputs(find) as [Record<string, unknown>];
      expect(query.operationId).toBe(call.input.operationId);
      expect((query.notBefore as Date).getTime()).toBeLessThan(Date.now() - 29 * 24 * HOUR * 1000);
      if (operation === 'createCustomerReference') expect(query.payeeReference).toBe('acct_1');
      expect(
        await confirmCreatedRecord(db(), fake.providers, call, PROVIDER_TIME, CONTEXT),
      ).toMatchObject({
        kind: 'RECORDED',
        result: { status: 'SUCCEEDED', providerReference: rec(1) },
      });
      // a recorded reference is never replaced
      expect(
        await confirmCreatedRecord(db(), fake.providers, call, PROVIDER_TIME, CONTEXT),
      ).toMatchObject({ kind: 'NOT_CONFIRMED', search: { kind: 'NOT_OPEN', conflict: false } });
      expect(fake.scripts[find].callCount).toBe(3);
    });

    test.each([
      ['none', () => found(), 'NONE'],
      ['two', () => found(rec(1), rec(2)), 'SEVERAL'],
      [
        'one created at another time',
        () =>
          succeed([{ reference: rec(2), occurredAt: new Date(PROVIDER_TIME.getTime() + 1000) }]),
        'FOUND',
      ],
      [
        'something with no usable reference',
        () => succeed([{ reference: '', occurredAt: PROVIDER_TIME }]),
        'UNREADABLE',
      ],
      [
        'something with no usable time',
        () => succeed([{ reference: rec(1), occurredAt: new Date(Number.NaN) }]),
        'UNREADABLE',
      ],
      [
        'a list it could not finish',
        () => scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, find),
        'UNREADABLE',
      ],
    ])(
      'the provider lists %s when a person confirms: nothing changes',
      async (_name, list, kind) => {
        const fake = createScriptedPaymentProvider();
        const call = await lost(fake);
        fake.scripts[find].script(list());
        expect(
          await confirmCreatedRecord(db(), fake.providers, call, PROVIDER_TIME, CONTEXT),
        ).toMatchObject({ kind: 'NOT_CONFIRMED', search: { kind } });
        expect(await recorded(call)).toMatchObject({ status: 'UNKNOWN' });
      },
    );

    test('an answer that lands while the provider is being read stays', async () => {
      const fake = createScriptedPaymentProvider();
      const call = await lost(fake);
      fake.scripts[operation].script(made(rec(9)));
      const answered = async () => {
        await ask(fake, call, true);
        return [{ reference: rec(1), occurredAt: PROVIDER_TIME }];
      };
      const providers = registerPaymentProviders({
        gateway: { ...fake.gateway, findCustomerReferences: answered },
        payouts: { ...fake.payouts, findPayees: answered },
      });
      expect(
        await confirmCreatedRecord(db(), providers, call, PROVIDER_TIME, CONTEXT),
      ).toMatchObject({
        kind: 'NOT_CONFIRMED',
        // the provider lists one record and answered another: it made two
        search: { kind: 'NOT_OPEN', conflict: true, result: { providerReference: rec(9) } },
      });
    });

    test('the answer that lands while the provider is being read names the record it lists: no conflict', async () => {
      const fake = createScriptedPaymentProvider();
      const call = await lost(fake);
      fake.scripts[operation].script(made(rec(1)));
      const answered = async () => {
        await ask(fake, call, true);
        return [{ reference: rec(1), occurredAt: PROVIDER_TIME }];
      };
      const providers = registerPaymentProviders({
        gateway: { ...fake.gateway, findCustomerReferences: answered },
        payouts: { ...fake.payouts, findPayees: answered },
      });
      expect(
        await confirmCreatedRecord(db(), providers, call, PROVIDER_TIME, CONTEXT),
      ).toMatchObject({
        search: { kind: 'NOT_OPEN', conflict: false, result: { providerReference: rec(1) } },
      });
    });

    test('a first attempt that is not taken or refused is no repeat', async () => {
      for (const code of [PROVIDER_UNAVAILABLE, PROVIDER_REJECTED]) {
        const fake = createScriptedPaymentProvider();
        fake.scripts[operation].script(scriptedFailure(code, operation));
        const outcome = await ask(fake, request());
        expect(outcome.kind).toBe('RESULT');
        expect(outcome).not.toHaveProperty('repeat');
      }
    });

    test('a record another call holds is not found and not confirmed', async () => {
      const fake = createScriptedPaymentProvider();
      const holder = request();
      fake.scripts[operation].script(made(rec(1)));
      await ask(fake, holder);
      const call = await lost(fake);
      fake.scripts[find].script(found(rec(1)), found(rec(1)));
      expect(await findCreatedRecord(db(), fake.providers, call, CONTEXT)).toEqual({
        kind: 'TAKEN',
      });
      expect(
        await confirmCreatedRecord(db(), fake.providers, call, PROVIDER_TIME, CONTEXT),
      ).toEqual({ kind: 'NOT_CONFIRMED', search: { kind: 'TAKEN' } });
      expect(await recorded(call)).toMatchObject({ status: 'UNKNOWN' });
      expect(await recorded(holder)).toMatchObject({ providerReference: rec(1) });
    });

    test('a record the caller holds itself is taken, also when it is stored after the search; it cannot write there', async () => {
      const fake = createScriptedPaymentProvider();
      const call = await lost(fake);
      fake.scripts[find].script(found(rec(1)), found(rec(1)), found(rec(1)));
      const isHeld = () => Promise.resolve(true);
      expect(await findCreatedRecord(db(), fake.providers, call, CONTEXT, { isHeld })).toEqual({
        kind: 'TAKEN',
      });
      const asked: string[] = [];
      const afterTheSearch = (_: unknown, reference: string) =>
        Promise.resolve(asked.push(reference) > 1);
      expect(
        await confirmCreatedRecord(db(), fake.providers, call, PROVIDER_TIME, CONTEXT, {
          isHeld: afterTheSearch,
        }),
      ).toEqual({ kind: 'NOT_CONFIRMED', search: { kind: 'TAKEN' } });
      expect(asked).toEqual([rec(1), rec(1)]);
      await expect(
        findCreatedRecord(db(), fake.providers, call, CONTEXT, {
          isHeld: async (tx) =>
            (await tx.query('DELETE FROM platform.payment_provider_calls')).rows.length > 0,
        }),
      ).rejects.toThrow();
      expect(await recorded(call)).toMatchObject({ status: 'UNKNOWN' });
    });

    test('two calls confirmed with one record at the same moment: one gets it', async () => {
      for (let round = 1; round <= 8; round += 1) {
        const fake = createScriptedPaymentProvider();
        const calls = [await lost(fake), await lost(fake)];
        // both have looked, and found it free, before either records it
        const connect = meeting(2);
        const outcomes = await Promise.all(
          calls.map((call) =>
            confirmCreatedRecord(
              connect(),
              listing(fake, rec(round)),
              call,
              PROVIDER_TIME,
              CONTEXT,
            ),
          ),
        );
        expect(outcomes.map((o) => o.kind).sort()).toEqual(['NOT_CONFIRMED', 'RECORDED']);
        expect(outcomes.find((o) => o.kind === 'NOT_CONFIRMED')).toEqual({
          kind: 'NOT_CONFIRMED',
          search: { kind: 'TAKEN' },
        });
        const states = await Promise.all(calls.map(recorded));
        expect(states.map((s) => s?.status).sort()).toEqual(['SUCCEEDED', 'UNKNOWN']);
      }
    });

    test('the call that made the record answers after it was confirmed for another: a conflict', async () => {
      const fake = createScriptedPaymentProvider();
      const other = await lost(fake);
      fake.scripts[find].script(found(rec(1)));
      expect(
        await confirmCreatedRecord(db(), fake.providers, other, PROVIDER_TIME, CONTEXT),
      ).toMatchObject({ kind: 'RECORDED' });
      fake.scripts[operation].script(made(rec(1)));
      const own = request();
      const result = { status: 'SUCCEEDED', providerReference: rec(1) };
      expect(await ask(fake, own)).toMatchObject({ kind: 'RESULT', conflict: true, result });
      // a caller that stopped before it told anyone hears it again
      expect(await ask(fake, own)).toMatchObject({ replayed: true, conflict: true, result });
      expect(await findCreatedRecord(db(), fake.providers, own, CONTEXT)).toMatchObject({
        kind: 'NOT_OPEN',
        conflict: true,
        result,
      });
    });

    test('a confirmation waits for the answer that is being recorded, and is then refused', async () => {
      const fake = createScriptedPaymentProvider();
      const other = await lost(fake);
      const own = request();
      const claimed = await db().transaction((tx) =>
        claimPaymentCall(tx, { provider: fake.providers.provider, call: own }),
      );
      if (claimed.kind !== 'DISPATCH') throw new Error('not claimed');
      fake.scripts[operation].script(made(rec(1)));
      const answer = await dispatchPaymentCall(fake.providers, claimed.claim, CONTEXT);
      let written = (): void => undefined;
      const answerWritten = new Promise<void>((resolve) => {
        written = resolve;
      });
      const confirming = answerWritten.then(() =>
        confirmCreatedRecord(db(), listing(fake, rec(1)), other, PROVIDER_TIME, CONTEXT),
      );
      const completed = await db().transaction(async (tx) => {
        const outcome = await completeWithConflict(tx, answer);
        // not committed yet: the confirmation finds the reference free, and has time to record it
        written();
        await new Promise((resolve) => setTimeout(resolve, 500));
        return outcome;
      });
      expect(completed).toMatchObject({ conflict: false, result: { providerReference: rec(1) } });
      expect(await confirming).toEqual({ kind: 'NOT_CONFIRMED', search: { kind: 'TAKEN' } });
      expect(await recorded(other)).toMatchObject({ status: 'UNKNOWN' });
    });

    test("a defect of Fixora's own is thrown, not called an unreadable list", async () => {
      const fake = createScriptedPaymentProvider();
      const call = await lost(fake);
      const broken = () => Promise.reject(new TypeError('a defect'));
      const providers = registerPaymentProviders({
        gateway: { ...fake.gateway, findCustomerReferences: broken },
        payouts: { ...fake.payouts, findPayees: broken },
      });
      await expect(findCreatedRecord(db(), providers, call, CONTEXT)).rejects.toThrow('a defect');
    });

    test('it asks the provider outside any transaction, and only about a recorded call', async () => {
      const fake = createScriptedPaymentProvider();
      const call = request();
      await expect(findCreatedRecord(db(), fake.providers, call, CONTEXT)).rejects.toThrow(
        'no call is recorded',
      );
      await expect(
        db().transaction(() => findCreatedRecord(db(), fake.providers, call, CONTEXT)),
      ).rejects.toThrow("inside a caller's transaction");
    });
  });

  test('a call that moves money, or a card entry, never goes out again after a lost answer', async () => {
    const amount = money(500n, 'USD');
    const calls: PaymentCallRequest[] = [
      {
        operation: 'createPayout',
        input: { operationId: randomUUID(), payeeReference: 'acct_1', amount },
      },
      {
        operation: 'authorize',
        input: {
          operationId: randomUUID(),
          customerReference: 'cus_1',
          paymentMethodReference: 'pm_1',
          amount,
        },
      },
      {
        operation: 'createPaymentEntry',
        input: { operationId: randomUUID(), customerReference: 'cus_1', currency: 'USD' },
      },
    ];
    for (const call of calls) {
      const fake = createScriptedPaymentProvider();
      fake.scripts[call.operation].script(
        scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, call.operation),
      );
      await ask(fake, call);
      expect(await ask(fake, call, true)).toMatchObject({ kind: 'RECONCILE' });
      expect(fake.scripts[call.operation].callCount).toBe(1);
      await expect(
        findCreatedRecord(db(), fake.providers, call as RecordCallRequest, CONTEXT),
      ).rejects.toThrow('only a customer or a payee record');
    }
  });

  test('another onboarding address is never asked for inside a transaction (G-COM-002-11 a)', async () => {
    const fake = createScriptedPaymentProvider();
    await expect(
      db().transaction(() =>
        askOnboardingAddress(fake.providers, { payeeReference: 'acct_1' }, CONTEXT),
      ),
    ).rejects.toThrow("inside a caller's transaction");
    expect(fake.scripts.createOnboardingAddress.callCount).toBe(0);
  });
});
