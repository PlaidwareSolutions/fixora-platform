import { randomUUID } from 'node:crypto';

import { NEVER_CANCELLED, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type UncomparedAnswersPage, listUncomparedAnswers } from './call-answers.js';
import {
  type DispatchedPaymentCall,
  callPaymentProvider,
  claimPaymentCall,
  completeWithConflict,
  dispatchPaymentCall,
} from './calls.js';
import {
  type RecordCallRequest,
  confirmCreatedRecord,
  findCreatedRecord,
} from './created-records.js';
import {
  hasUncomparedRecord,
  listUncomparedRecords,
  markRecordsCompared,
} from './record-answers.js';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  lapseTestPaymentCall,
  scriptedFailure,
  setTestPaymentCall,
  succeed,
} from './testing.js';

/**
 * G-COM-002-28 (ADR-0019 PC-9) against a real PostgreSQL: a second, different customer or payee
 * reference is kept with the transaction that saw it, until the owning domain told a person. Fails
 * closed without `DATABASE_URL`.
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

const CONTEXT = { correlationId: 'com-002-28', cancellation: NEVER_CANCELLED };
const PROVIDER_TIME = new Date('2026-12-24T09:59:58.000Z');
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

describe('G-COM-002-28: a second, different customer or payee reference', () => {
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

  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('database not initialised');
    return admin;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>) => db().transaction(work);
  const kept = async (call: RecordCallRequest) =>
    (
      await adm().rows<{ line: string }>(
        `SELECT concat_ws(' ', attempt, state, provider_reference, CASE WHEN conflict THEN 'conflict' END,
                CASE WHEN compared_at IS NOT NULL THEN 'told' END) AS line
           FROM platform.payment_call_answers WHERE operation_id = $1 ORDER BY attempt`,
        [call.input.operationId],
      )
    ).map((row) => row.line);
  const open = (call: RecordCallRequest) =>
    inTx((tx) => hasUncomparedRecord(tx, call.input.operationId));
  const mark = (call: RecordCallRequest) =>
    inTx((tx) => markRecordsCompared(tx, call.input.operationId));
  const complete = (dispatched: DispatchedPaymentCall) =>
    inTx((tx) => completeWithConflict(tx, dispatched));
  const settledAs = (call: RecordCallRequest, reference: string) =>
    inTx((tx) => setTestPaymentCall(tx, call.input.operationId, { ANSWERED_BY_A_READ: reference }));
  /** One more attempt of the call, answered but not completed yet. */
  async function answeredAttempt(
    kind: (typeof KINDS)[number],
    fake: ScriptedPaymentProvider,
    call: RecordCallRequest,
    reference: string,
  ): Promise<DispatchedPaymentCall> {
    fake.scripts[kind.operation].script(kind.made(reference));
    const claimed = await inTx((tx) =>
      claimPaymentCall(tx, { provider: fake.providers.provider, call, repeatUnclear: true }),
    );
    if (claimed.kind !== 'DISPATCH') throw new Error(`not sent: ${claimed.kind}`);
    const dispatched = await dispatchPaymentCall(fake.providers, claimed.claim, CONTEXT);
    // its server is slow: the lease passes before the completion
    await inTx((tx) => lapseTestPaymentCall(tx, call.input.operationId));
    return dispatched;
  }
  const listed = async (operation: (typeof KINDS)[number]['operation'], limit = 100) => {
    const found: string[] = [];
    let after: string | null = null;
    do {
      const from: string | null = after;
      const page: UncomparedAnswersPage = await inTx((tx) =>
        listUncomparedRecords(tx, {
          operation,
          savedBefore: new Date(Date.now() + 60_000),
          limit,
          after: from,
        }),
      );
      found.push(...page.answers.map((answer) => answer.operationId));
      after = page.next;
    } while (after !== null);
    return found;
  };

  test.each(KINDS)(
    '$operation: an ordinary answer is not kept a second time, also when its completion is tried again',
    async (kind) => {
      const fake = createScriptedPaymentProvider();
      const call = kind.call();
      const dispatched = await answeredAttempt(kind, fake, call, rec(1));
      expect(await complete(dispatched)).toMatchObject({ conflict: false, applied: true });
      expect(await complete(dispatched)).toMatchObject({ conflict: false, applied: false });
      expect(await kept(call)).toEqual([]);
    },
  );

  test.each(KINDS)(
    '$operation: a different answer is kept with its completion or not at all, and marked once',
    async (kind) => {
      const fake = createScriptedPaymentProvider();
      const call = kind.call();
      const dispatched = await answeredAttempt(kind, fake, call, rec(2));
      await settledAs(call, rec(1));
      await expect(
        inTx(async (tx) => {
          await completeWithConflict(tx, dispatched);
          throw new Error('stopped before the commit');
        }),
      ).rejects.toThrow('stopped before the commit');
      expect(await kept(call)).toEqual([]);
      expect(await complete(dispatched)).toMatchObject({ conflict: true, applied: false });
      await complete(dispatched);
      expect(await kept(call)).toEqual([`1 SUCCEEDED ${rec(2)} conflict`]);
      expect(await open(call)).toBe(true);
      expect(await listed(kind.operation)).toContain(call.input.operationId);
      // whoever asks again hears of it, until a person was told; nothing is sent
      const replayed = () => callPaymentProvider(db(), fake.providers, call, CONTEXT);
      expect(await replayed()).toMatchObject({ replayed: true, conflict: true });
      // the list of the other calls, and of money calls, does not show it
      const other = kind.operation === 'onboardPayee' ? 'createCustomerReference' : 'onboardPayee';
      expect(await listed(other)).not.toContain(call.input.operationId);
      const money = await inTx((tx) =>
        listUncomparedAnswers(tx, {
          operations: ['authorize', 'capture', 'refund', 'createPayout'],
          savedBefore: new Date(Date.now() + 60_000),
          limit: 100,
        }),
      );
      expect(money.answers).toEqual([]);

      await mark(call);
      expect(await kept(call)).toEqual([`1 SUCCEEDED ${rec(2)} conflict told`]);
      expect(await open(call)).toBe(false);
      expect(await replayed()).toMatchObject({ replayed: true, conflict: false });
      expect(fake.scripts[kind.operation].callCount).toBe(1);
      expect(await listed(kind.operation)).not.toContain(call.input.operationId);
    },
  );

  test.each(KINDS)(
    '$operation: the first answer comes while the request is on its way again: it differs only once the second one is recorded',
    async (kind) => {
      for (const same of [true, false]) {
        const fake = createScriptedPaymentProvider();
        const call = kind.call();
        const first = rec(same ? 3 : 4);
        const one = await answeredAttempt(kind, fake, call, first);
        const two = await answeredAttempt(kind, fake, call, same ? first : rec(5));
        expect(await complete(one)).toMatchObject({ conflict: false, applied: false });
        expect(await kept(call)).toEqual([`1 SUCCEEDED ${first}`]);
        expect(await open(call)).toBe(false);
        expect(await complete(two)).toMatchObject({ applied: true });
        expect(await open(call)).toBe(!same);
        expect((await listed(kind.operation)).includes(call.input.operationId)).toBe(!same);
        await mark(call);
        expect(await open(call)).toBe(false);
      }
    },
  );

  test.each(KINDS)(
    '$operation: a difference of an earlier attempt that comes after a later one was dealt with is found too',
    async (kind) => {
      const fake = createScriptedPaymentProvider();
      const call = kind.call();
      const one = await answeredAttempt(kind, fake, call, rec(1));
      const two = await answeredAttempt(kind, fake, call, rec(2));
      await settledAs(call, rec(3));
      await complete(two);
      await mark(call);
      await complete(one);
      expect(await open(call)).toBe(true);
      expect(await listed(kind.operation)).toContain(call.input.operationId);
      await mark(call);
      expect(await kept(call)).toEqual([
        `1 SUCCEEDED ${rec(1)} conflict told`,
        `2 SUCCEEDED ${rec(2)} conflict told`,
      ]);
    },
  );

  test.each(KINDS)(
    '$operation: records found while the request was answered with another are kept, each once, beside its answers',
    async (kind) => {
      const fake = createScriptedPaymentProvider();
      const call = kind.call();
      const late = await answeredAttempt(kind, fake, call, rec(1));
      const confirming = async (reference: string, settle?: string) => {
        fake.scripts[kind.find].script(succeed([{ reference, occurredAt: PROVIDER_TIME }]));
        return confirmCreatedRecord(db(), fake.providers, call, PROVIDER_TIME, CONTEXT, {
          isHeld: async () => {
            // between the search and the settlement: another server recorded the answer
            if (settle !== undefined) await settledAs(call, settle);
            return false;
          },
        });
      };
      // three people at once, who found two different records; another one is recorded meanwhile
      const both = await Promise.all([
        confirming(rec(2), rec(4)),
        confirming(rec(3), rec(4)),
        confirming(rec(2), rec(4)),
      ]);
      for (const outcome of both) {
        expect(outcome).toMatchObject({
          kind: 'NOT_CONFIRMED',
          search: { kind: 'NOT_OPEN', conflict: true },
        });
      }
      await complete(late);
      const lines = await kept(call);
      expect(lines.map((line) => line.split(' ')[0])).toEqual(['1', '2', '3']);
      expect(lines.map((line) => line.split(' ')[2]).sort()).toEqual([rec(1), rec(2), rec(3)]);
      // nothing of it settled the call again
      expect(
        await adm().rows(
          'SELECT provider_reference AS r FROM platform.payment_provider_calls WHERE operation_id = $1',
          [call.input.operationId],
        ),
      ).toEqual([{ r: rec(4) }]);
    },
  );

  test.each(KINDS)(
    '$operation: confirming an answered call reads the list again: every other record is kept, once',
    async (kind) => {
      const fake = createScriptedPaymentProvider();
      const call = kind.call();
      await complete(await answeredAttempt(kind, fake, call, rec(1)));
      const records = (...references: string[]) =>
        succeed(references.map((reference) => ({ reference, occurredAt: PROVIDER_TIME })));
      const confirm = (
        outcome: ReturnType<typeof records>,
        isHeld = false,
        seen = PROVIDER_TIME,
      ) => {
        fake.scripts[kind.find].script(outcome);
        return confirmCreatedRecord(db(), fake.providers, call, seen, CONTEXT, {
          isHeld: () => Promise.resolve(isHeld),
        });
      };
      const conflict = (value: boolean) => ({
        kind: 'NOT_CONFIRMED',
        search: { kind: 'NOT_OPEN', conflict: value, result: { providerReference: rec(1) } },
      });
      // its own record, or none: nothing differs
      expect(await confirm(records(rec(1)))).toMatchObject(conflict(false));
      expect(await confirm(records())).toMatchObject(conflict(false));
      // looking keeps nothing and asks nothing
      expect(await findCreatedRecord(db(), fake.providers, call, CONTEXT)).toMatchObject({
        kind: 'NOT_OPEN',
      });
      expect(await kept(call)).toEqual([]);
      // the list cannot be read: that is said, and nothing is taken
      expect(await confirm(scriptedFailure(PROVIDER_UNAVAILABLE, kind.find) as never)).toEqual({
        kind: 'NOT_CONFIRMED',
        search: { kind: 'UNREADABLE' },
      });
      // another one, also when the domain holds one already, or another time was shown
      expect(await confirm(records(rec(2)), true)).toMatchObject(conflict(true));
      expect(await confirm(records(rec(3)), false, new Date(0))).toMatchObject(conflict(true));
      expect(await confirm(records(rec(1), rec(2), rec(4)))).toMatchObject(conflict(true));
      expect(await kept(call)).toEqual([
        `2 SUCCEEDED ${rec(2)} conflict`,
        `3 SUCCEEDED ${rec(3)} conflict`,
        `4 SUCCEEDED ${rec(4)} conflict`,
      ]);
    },
  );

  test('pages, oldest first, and a page starts after the last row of the one before', async () => {
    const [kind] = KINDS;
    const ids: string[] = [];
    for (let n = 1; n <= 3; n += 1) {
      const fake = createScriptedPaymentProvider();
      const call = kind.call();
      const dispatched = await answeredAttempt(kind, fake, call, rec(n));
      await settledAs(call, rec(n + 10));
      await complete(dispatched);
      ids.push(call.input.operationId);
    }
    const mine = (all: readonly string[]) => all.filter((id) => ids.includes(id));
    expect(mine(await listed(kind.operation, 1))).toEqual(ids);
    const early = await inTx((tx) =>
      listUncomparedRecords(tx, {
        operation: kind.operation,
        savedBefore: new Date(Date.now() - 60_000),
        limit: 100,
      }),
    );
    expect(mine(early.answers.map((answer) => answer.operationId))).toEqual([]);
  });

  test('a wrong input is refused before anything is read', async () => {
    const page = { savedBefore: new Date(), limit: 1 };
    await expect(
      inTx((tx) => listUncomparedRecords(tx, { ...page, operation: 'capture' as never })),
    ).rejects.toThrow(TypeError);
    await expect(
      inTx((tx) => listUncomparedRecords(tx, { ...page, operation: 'onboardPayee', limit: 0 })),
    ).rejects.toThrow(TypeError);
    await expect(inTx((tx) => hasUncomparedRecord(tx, 'nope'))).rejects.toThrow(TypeError);
    await expect(inTx((tx) => markRecordsCompared(tx, 'nope'))).rejects.toThrow(TypeError);
    await expect(hasUncomparedRecord(db() as never, randomUUID())).rejects.toThrow(TypeError);
  });
});
