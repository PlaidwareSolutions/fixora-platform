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
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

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

  beforeAll(async () => {
    const logger = createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    });
    database = createDatabase({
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
      fake.scripts[operation].script(made('rec_1'));
      expect(await ask(fake, call, true)).toMatchObject({
        kind: 'RESULT',
        replayed: false,
        conflict: false,
        result: { status: 'SUCCEEDED', providerReference: 'rec_1' },
      });
      const { operationId } = call.input;
      expect(fake.sentOperationIds(operation)).toEqual([operationId, operationId]);
      expect(fake.sentInputs(operation)[1]).toEqual(fake.sentInputs(operation)[0]);
      // settled: asking again sends nothing
      expect(await ask(fake, call, true)).toMatchObject({ kind: 'RESULT', replayed: true });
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
      fake.scripts[operation].script(made('rec_1'));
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
      ['not taken', PROVIDER_UNAVAILABLE],
      ['refused', PROVIDER_REJECTED],
      ['unreadable', PROVIDER_INVALID_RESPONSE],
      ['lost again', PROVIDER_OUTCOME_UNKNOWN],
    ])(
      'a repeat that is %s leaves the call unknown: it never goes out by itself or after the window',
      async (_name, code) => {
        const fake = createScriptedPaymentProvider();
        const call = await lost(fake);
        fake.scripts[operation].script(scriptedFailure(code, operation));
        expect(await ask(fake, call, true)).toMatchObject({ result: { status: 'UNKNOWN' } });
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
      fake.scripts[operation].script(made('rec_1'), made('rec_2'));
      const both = await Promise.all([ask(fake, call, true), ask(fake, call, true)]);
      expect(fake.scripts[operation].callCount).toBe(2);
      expect(both.filter((o) => o.kind === 'RESULT' && !o.replayed)).toHaveLength(1);
      expect(await recorded(call)).toMatchObject({ providerReference: 'rec_1' });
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
      ['names another record: a conflict', 'rec_2', true],
      ['names the same record: no conflict', 'rec_1', false],
    ])('the first attempt answers late and %s', async (_name, late, conflict) => {
      const fake = createScriptedPaymentProvider();
      const call = request();
      const claimed = await db().transaction((tx) =>
        claimPaymentCall(tx, { provider: fake.providers.provider, call }),
      );
      if (claimed.kind !== 'DISPATCH') throw new Error('not claimed');
      fake.scripts[operation].script(made(late), made('rec_1'));
      const first = await dispatchPaymentCall(fake.providers, claimed.claim, CONTEXT);
      await db().transaction((tx) => lapseTestPaymentCall(tx, call.input.operationId));
      expect(await ask(fake, call, true)).toMatchObject({
        result: { providerReference: 'rec_1' },
      });
      expect(await db().transaction((tx) => completeWithConflict(tx, first))).toMatchObject({
        applied: false,
        conflict,
        result: { providerReference: 'rec_1' },
      });
    });

    test('looking changes nothing; confirming the one record found settles the call, also after the window', async () => {
      const fake = createScriptedPaymentProvider();
      const call = await lost(fake);
      await age(call, 30 * 24 * HOUR);
      fake.scripts[find].script(found('rec_1'), found('rec_1'));
      expect(await findCreatedRecord(db(), fake.providers, call, CONTEXT)).toEqual({
        kind: 'FOUND',
        reference: 'rec_1',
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
        result: { status: 'SUCCEEDED', providerReference: 'rec_1' },
      });
      // a recorded reference is never replaced
      expect(
        await confirmCreatedRecord(db(), fake.providers, call, PROVIDER_TIME, CONTEXT),
      ).toMatchObject({ kind: 'NOT_CONFIRMED', search: { kind: 'NOT_OPEN' } });
      expect(fake.scripts[find].callCount).toBe(2);
    });

    test.each([
      ['none', () => found(), 'NONE'],
      ['two', () => found('rec_1', 'rec_2'), 'SEVERAL'],
      [
        'one created at another time',
        () =>
          succeed([{ reference: 'rec_2', occurredAt: new Date(PROVIDER_TIME.getTime() + 1000) }]),
        'FOUND',
      ],
      [
        'something with no usable reference',
        () => succeed([{ reference: '', occurredAt: PROVIDER_TIME }]),
        'UNREADABLE',
      ],
      [
        'something with no usable time',
        () => succeed([{ reference: 'rec_1', occurredAt: new Date(Number.NaN) }]),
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
      fake.scripts[operation].script(made('rec_9'));
      const answered = async () => {
        await ask(fake, call, true);
        return [{ reference: 'rec_1', occurredAt: PROVIDER_TIME }];
      };
      const providers = registerPaymentProviders({
        gateway: { ...fake.gateway, findCustomerReferences: answered },
        payouts: { ...fake.payouts, findPayees: answered },
      });
      expect(
        await confirmCreatedRecord(db(), providers, call, PROVIDER_TIME, CONTEXT),
      ).toMatchObject({
        kind: 'NOT_CONFIRMED',
        search: { kind: 'NOT_OPEN', result: { providerReference: 'rec_9' } },
      });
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
});
