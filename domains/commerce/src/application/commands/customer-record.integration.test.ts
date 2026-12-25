import { randomUUID } from 'node:crypto';

import { PROVIDER_REJECTED, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { type Database, type Transaction, isInsideTransaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { type PaymentGateway, registerPaymentProviders } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  fail,
  lapseTestPaymentCall,
  scriptedFailure,
  setTestPaymentCall,
  succeed,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  CommerceApplication,
  RecoverCustomerRecordInput,
} from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type Job,
  type World,
  STAFF,
  composeFor,
  newWorld,
  person,
  seedJob,
  seedPayeeReference,
} from './application.test-support.js';

/**
 * G-COM-002-9 (ADR-0019, amendment 2026-12-24, part B; `docs/implementation/G-COM-002-9-plan.md`) on a
 * real PostgreSQL with the scripted provider: a staff member looks for, confirms or asks again for a
 * homeowner's customer record whose answer was lost.
 */
const MADE_AT = new Date('2026-12-24T09:59:58.000Z');
const HOUR = 60 * 60;

describe('G-COM-002-9: RecoverCustomerRecord', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    inContext(() => handle.inTx(work));
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let insideAtCall: boolean[];
  /** What happens elsewhere while the next provider call is on its way. */
  let duringCall: (() => Promise<void>) | undefined;
  /** What happens elsewhere right after the command's own n-th transaction from now has committed. */
  let afterTransaction: { left: number; readonly work: () => Promise<unknown> } | undefined;

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    insideAtCall = [];
    duringCall = undefined;
    afterTransaction = undefined;
    const observed = (name: 'createCustomerReference' | 'findCustomerReferences') => {
      const method = fake.gateway[name].bind(fake.gateway) as (...a: unknown[]) => unknown;
      return async (...args: unknown[]) => {
        insideAtCall.push(isInsideTransaction());
        const meanwhile = duringCall;
        duringCall = undefined;
        await meanwhile?.();
        return method(...args);
      };
    };
    const gateway = Object.freeze({
      ...fake.gateway,
      provider: fake.gateway.provider,
      createCustomerReference: observed('createCustomerReference'),
      findCustomerReferences: observed('findCustomerReferences'),
    }) as unknown as PaymentGateway;
    const transaction: Database['transaction'] = async (work) => {
      const value = await db().transaction(work);
      if (afterTransaction !== undefined && (afterTransaction.left -= 1) === 0) {
        const { work: elsewhere } = afterTransaction;
        afterTransaction = undefined;
        await elsewhere();
      }
      return value;
    };
    const database: Database = Object.freeze({ ...db(), transaction });
    app = composeFor(database, world, registerPaymentProviders({ gateway, payouts: fake.payouts }));
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const items = (paymentId: string) =>
    rows<{ id: string; kind: string; status: string; resolved_by_user_id: string | null }>(
      `SELECT id, kind, status, resolved_by_user_id FROM commerce.reconciliation_items
        WHERE payment_id = $1 ORDER BY detected_at, created_at, id`,
      [paymentId],
    );
  const stored = async (job: Job) =>
    (
      await rows<{ reference: string }>(
        'SELECT provider_customer_reference AS reference FROM commerce.customer_payment_profile_references WHERE payer_user_id = $1',
        [job.payerUserId],
      )
    ).map((row) => row.reference);
  const resolutions = async (job: Job) =>
    (
      await rows<{ resolution: string | null }>(
        'SELECT resolution FROM commerce.customer_reference_intents WHERE payer_user_id = $1',
        [job.payerUserId],
      )
    ).map((row) => row.resolution);

  const made = (reference: string) =>
    succeed({ customerReference: reference, occurredAt: MADE_AT });
  const listed = (...references: string[]) =>
    succeed(references.map((reference) => ({ reference, occurredAt: MADE_AT })));
  const prepare = (job: Job, paymentId: string) =>
    inContext(() => app.paymentEntry.prepare({ actor: person(job.payerUserId), paymentId }));

  /** A homeowner whose customer record's answer was lost, and the item a person then has. */
  async function held() {
    const job = seedJob(world);
    await inTx((tx) => seedPayeeReference(tx, job, fake.providers.provider));
    const payment = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const paymentId = payment.data.payment.id;
    fake.scripts.createCustomerReference.script(fail(new Error('the answer was lost')));
    await appRejection(prepare(job, paymentId));
    const [item] = await items(paymentId);
    const [ask] = await rows<{ operation_id: string }>(
      'SELECT operation_id FROM commerce.customer_reference_intents WHERE payer_user_id = $1',
      [job.payerUserId],
    );
    if (item === undefined || ask === undefined) throw new Error('the payer is not held');
    insideAtCall = [];
    const recover = (action: string, more: Partial<RecoverCustomerRecordInput> = {}) =>
      inContext(() =>
        app.customerRecords.recover({
          actor: person(STAFF),
          paymentId,
          reconciliationItemId: item.id,
          action,
          reason: 'the homeowner called',
          expectedVersion: 1,
          ...more,
        }),
      );
    return {
      job,
      paymentId,
      itemId: item.id,
      operationId: ask.operation_id,
      recover,
      reference: `acct_payee/cus_${randomUUID()}`,
    };
  }
  /** What each item of the payment is about, as staff read it (FIX-OPSW-008 P-7). */
  const about = async (paymentId: string) =>
    (await app.queries.getPaymentAsStaff(paymentId)).reconciliation_items.map((i) => [
      i.kind,
      i.about,
    ]);
  /** Nothing changed: the homeowner is still held by the same open item. */
  async function unchanged({ job, paymentId, itemId }: Awaited<ReturnType<typeof held>>) {
    expect(await items(paymentId)).toEqual([
      expect.objectContaining({ id: itemId, status: 'OPEN' }),
    ]);
    expect(await resolutions(job)).toEqual([null]);
    expect(await stored(job)).toEqual([]);
  }
  async function settled({ job, paymentId, reference }: Awaited<ReturnType<typeof held>>) {
    expect(await items(paymentId)).toEqual([
      expect.objectContaining({ status: 'RESOLVED', resolved_by_user_id: STAFF }),
    ]);
    expect(await resolutions(job)).toEqual(['RECORDED']);
    expect(await stored(job)).toEqual([reference]);
  }

  test('look, then confirm: the record is stored, the item closes under the person, and the homeowner can enter a card', async () => {
    const one = await held();
    fake.scripts.findCustomerReferences.script(listed(one.reference), listed(one.reference));
    expect(await about(one.paymentId)).toEqual([['PROVIDER_OUTCOME_UNKNOWN', 'CUSTOMER_RECORD']]);
    const looked = await one.recover('LOOK');
    expect(looked).toEqual({
      payment_id: one.paymentId,
      reconciliation_item_id: one.itemId,
      result: 'FOUND',
      provider_created_at: MADE_AT.toISOString(),
    });
    await unchanged(one);
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: looked.provider_created_at }),
    ).toMatchObject({ result: 'RECORDED', provider_created_at: null });
    await settled(one);
    // ADR-0019 PC-4: no provider call inside a transaction
    expect(insideAtCall).toEqual([false, false]);
    fake.scripts.createPaymentEntry.script(
      succeed({
        kind: 'PROVIDER_HOSTED_FIELDS',
        entryReference: 'seti_1',
        clientToken: 'seti_1_secret_test',
        accountReference: 'acct_payee',
        expiresAt: new Date('2026-12-24T10:30:00.000Z'),
      }),
    );
    expect((await prepare(one.job, one.paymentId)).entry.kind).toBe('PROVIDER_HOSTED_FIELDS');
    expect(fake.scripts.createCustomerReference.callCount).toBe(1);

    const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (row) => row.resource_id === one.paymentId,
    );
    expect(audit.map((row) => row.action)).toEqual([
      'payment.customer-reference.look',
      'payment.customer-reference.confirm',
      'payment.customer-reference.record',
    ]);
    expect(JSON.stringify(audit)).toContain('the homeowner called');
    expect(JSON.stringify([audit, looked])).not.toMatch(/acct_|cus_/);
  });

  test('ask again: the identical request goes out under the same id, and its answer is stored', async () => {
    const one = await held();
    fake.scripts.createCustomerReference.script(made(one.reference));
    expect(await one.recover('REPEAT')).toMatchObject({ result: 'RECORDED' });
    await settled(one);
    const sent = fake.sentInputs('createCustomerReference');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(insideAtCall).toEqual([false]);
  });

  test('ask again is refused after 23 hours, and nothing is sent', async () => {
    const one = await held();
    await inTx((tx) => ageTestPaymentCall(tx, one.operationId, 23 * HOUR + 1));
    expect(await appRejection(one.recover('REPEAT'))).toMatchObject({
      code: 'COMMERCE_PRECONDITION_NOT_MET',
      details: { precondition: 'REPEAT_WINDOW_OVER' },
    });
    expect(fake.scripts.createCustomerReference.callCount).toBe(1);
    // and the audit does not say that it was asked again
    expect(
      (await readAuditEvents(db(), { actorId: STAFF })).filter(
        (row) => row.resource_id === one.paymentId,
      ),
    ).toEqual([]);
    await unchanged(one);
    // looking has no time limit
    fake.scripts.findCustomerReferences.script(listed());
    expect(await one.recover('LOOK')).toMatchObject({ result: 'NONE' });
  });

  test.each([
    ['its answer is lost too', 'STILL_UNCLEAR', () => fail(new Error('lost again'))],
    [
      'it is not taken',
      'REPEAT_NOT_TAKEN',
      () => scriptedFailure(PROVIDER_UNAVAILABLE, 'createCustomerReference'),
    ],
    [
      'it is refused',
      'REPEAT_REFUSED',
      () => scriptedFailure(PROVIDER_REJECTED, 'createCustomerReference'),
    ],
  ])(
    'ask again when %s: the first request stays unclear, and may be asked again',
    async (_, result, answer) => {
      const one = await held();
      fake.scripts.createCustomerReference.script(answer(), made(one.reference));
      expect(await one.recover('REPEAT')).toMatchObject({ result });
      await unchanged(one);
      expect(await one.recover('REPEAT')).toMatchObject({ result: 'RECORDED' });
      await settled(one);
    },
  );

  test.each([
    ['none', 'NONE', () => listed()],
    ['two', 'SEVERAL', () => listed('acct_payee/cus_a', 'acct_payee/cus_b')],
    [
      'an unreadable list',
      'UNREADABLE',
      () => scriptedFailure(PROVIDER_UNAVAILABLE, 'findCustomerReferences'),
    ],
  ])('looking and confirming with %s change nothing', async (_, result, list) => {
    const one = await held();
    fake.scripts.findCustomerReferences.script(list(), list());
    expect(await one.recover('LOOK')).toMatchObject({ result, provider_created_at: null });
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() }),
    ).toMatchObject({ result });
    await unchanged(one);
  });

  test('a record that another homeowner already has is neither shown nor stored', async () => {
    const holder = await held();
    fake.scripts.createCustomerReference.script(made(holder.reference));
    await holder.recover('REPEAT');
    const one = await held();
    fake.scripts.findCustomerReferences.script(listed(holder.reference), listed(holder.reference));
    expect(await one.recover('LOOK')).toMatchObject({ result: 'TAKEN', provider_created_at: null });
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() }),
    ).toMatchObject({ result: 'TAKEN' });
    await unchanged(one);
    await settled(holder);
  });

  test("the request's own answer names a record confirmed for another homeowner, and nobody was told: confirming tells a person", async () => {
    const holder = await held();
    fake.scripts.createCustomerReference.script(made(holder.reference));
    await holder.recover('REPEAT');
    const one = await held();
    await inTx((tx) =>
      setTestPaymentCall(tx, one.operationId, { ANSWERED_BY_A_READ: holder.reference }),
    );
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() }),
    ).toMatchObject({ result: 'CONFLICT' });
    expect((await items(one.paymentId)).map(({ kind, status }) => ({ kind, status }))).toEqual([
      { kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'RESOLVED' },
      { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' },
    ]);
    // opened at the same moment, so in either order
    expect((await about(one.paymentId)).sort()).toEqual([
      ['PROVIDER_ANSWER_CONFLICT', 'CUSTOMER_RECORD'],
      ['PROVIDER_OUTCOME_UNKNOWN', 'CUSTOMER_RECORD'],
    ]);
    expect(await stored(one.job)).toEqual([]);
    await settled(holder);
  });

  test('a confirmation of another time stores nothing and shows the time there is now', async () => {
    const one = await held();
    fake.scripts.findCustomerReferences.script(listed(one.reference));
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: '2026-12-24T09:00:00.000Z' }),
    ).toMatchObject({ result: 'FOUND', provider_created_at: MADE_AT.toISOString() });
    await unchanged(one);
  });

  test('two people ask again at once: one request goes out, and the record is stored once', async () => {
    const one = await held();
    let second: string | undefined;
    duringCall = async () => {
      second = (await one.recover('REPEAT')).result;
    };
    fake.scripts.createCustomerReference.script(made(one.reference));
    expect(await one.recover('REPEAT')).toMatchObject({ result: 'RECORDED' });
    expect(second).toBe('IN_PROGRESS');
    expect(fake.scripts.createCustomerReference.callCount).toBe(2);
    await settled(one);
  });

  test('two different answers: the first stays out, this item closes and a new one says so', async () => {
    const one = await held();
    duringCall = () =>
      inTx((tx) =>
        setTestPaymentCall(tx, one.operationId, { ANSWERED_BY_A_READ: 'acct_payee/cus_other' }),
      );
    fake.scripts.createCustomerReference.script(made(one.reference));
    expect(await one.recover('REPEAT')).toMatchObject({ result: 'CONFLICT' });
    const after = await items(one.paymentId);
    expect(after.map(({ kind, status }) => ({ kind, status }))).toEqual([
      { kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'RESOLVED' },
      { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' },
    ]);
    expect(await stored(one.job)).toEqual([]);
    // the homeowner stays held, and this command does not settle a conflict
    expect((await appRejection(prepare(one.job, one.paymentId))).code).toBe(
      'COMMERCE_PAYMENT_ENTRY_HELD',
    );
    expect(
      await appRejection(one.recover('LOOK', { reconciliationItemId: after[1]?.id })),
    ).toMatchObject({ details: { reason: 'NOT_RECOVERABLE' } });
  });

  test("the lost answer arrives while a person's confirmation is being stored, and names another record: the conflict stays open", async () => {
    const job = seedJob(world);
    await inTx((tx) => seedPayeeReference(tx, job, fake.providers.provider));
    const payment = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const paymentId = payment.data.payment.id;
    let confirmation: Promise<{ readonly result: string }> | undefined;
    let answerApplied = (): void => undefined;
    const applied = new Promise<void>((resolve) => {
      answerApplied = resolve;
    });
    // the first request is still on its way when its lease ends, and a person gets the item
    duringCall = async () => {
      const [ask] = await rows<{ operation_id: string }>(
        'SELECT operation_id FROM commerce.customer_reference_intents WHERE payer_user_id = $1',
        [job.payerUserId],
      );
      await inTx((tx) => lapseTestPaymentCall(tx, ask?.operation_id ?? ''));
      await appRejection(prepare(job, paymentId));
      const [item] = await items(paymentId);
      expect(item).toMatchObject({ kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'OPEN' });
      fake.scripts.findCustomerReferences.script(listed(`acct_payee/cus_${randomUUID()}`));
      await new Promise<void>((settledAtCall) => {
        // the call record holds the confirmed reference; Commerce has not stored it yet
        afterTransaction = {
          left: 4,
          work: async () => {
            settledAtCall();
            await applied;
          },
        };
        confirmation = inContext(() =>
          app.customerRecords.recover({
            actor: person(STAFF),
            paymentId,
            reconciliationItemId: item?.id,
            action: 'CONFIRM',
            reason: 'the homeowner called',
            expectedVersion: 1,
            providerCreatedAt: MADE_AT.toISOString(),
          }),
        );
      });
    };
    fake.scripts.createCustomerReference.script(made(`acct_payee/cus_${randomUUID()}`));
    expect((await appRejection(prepare(job, paymentId))).code).toBe('COMMERCE_PAYMENT_ENTRY_HELD');
    answerApplied();
    expect(await confirmation).toMatchObject({ result: 'CONFLICT' });
    expect((await items(paymentId)).map(({ kind, status }) => ({ kind, status }))).toEqual([
      { kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'RESOLVED' },
      { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' },
    ]);
    expect(await stored(job)).toEqual([]);
    expect((await appRejection(prepare(job, paymentId))).code).toBe('COMMERCE_PAYMENT_ENTRY_HELD');
  });

  test.each(['CONFIRM', 'REPEAT'])(
    'two people choose %s at the same moment, eight times: one record, one closed item, nobody is told of a conflict',
    async (action) => {
      for (let round = 0; round < 8; round += 1) {
        const one = await held();
        const before = fake.scripts.createCustomerReference.callCount;
        const more = action === 'CONFIRM' ? { providerCreatedAt: MADE_AT.toISOString() } : {};
        if (action === 'CONFIRM') {
          fake.scripts.findCustomerReferences.script(listed(one.reference), listed(one.reference));
        } else {
          fake.scripts.createCustomerReference.script(made(one.reference));
        }
        const both = await Promise.allSettled([
          one.recover(action, more),
          one.recover(action, more),
        ]);
        const said = both.map((end) =>
          end.status === 'fulfilled'
            ? end.value.result
            : (end.reason as { details?: { reason?: string } }).details?.reason,
        );
        expect(said).toContain('RECORDED');
        for (const word of said) expect(['RECORDED', 'IN_PROGRESS', 'RESOLVED']).toContain(word);
        expect(fake.scripts.createCustomerReference.callCount - before).toBe(
          action === 'REPEAT' ? 1 : 0,
        );
        await settled(one);
        fake.scripts.findCustomerReferences.reset();
      }
    },
  );

  test('the only request was refused by the provider: a person ends it, and the audit says so', async () => {
    const one = await held();
    await inTx((tx) => setTestPaymentCall(tx, one.operationId, 'REFUSED'));
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() }),
    ).toMatchObject({ result: 'NOT_TAKEN' });
    expect(await resolutions(one.job)).toEqual(['NOT_APPLIED']);
    expect(
      (await readAuditEvents(db(), { actorId: STAFF }))
        .filter((row) => row.resource_id === one.paymentId)
        .map((row) => row.action),
    ).toEqual(['payment.customer-reference.confirm', 'payment.customer-reference.close']);
  });

  test('the ask was settled between the button and the send: nothing goes out', async () => {
    const one = await held();
    afterTransaction = {
      left: 1,
      work: () =>
        rows(
          `UPDATE commerce.customer_reference_intents
              SET resolution = 'NOT_APPLIED', resolved_at = now() WHERE operation_id = $1`,
          [one.operationId],
        ),
    };
    expect(await appRejection(one.recover('REPEAT'))).toMatchObject({
      code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
      details: { reason: 'RESOLVED' },
    });
    expect(fake.scripts.createCustomerReference.callCount).toBe(1);
  });

  test('another record was stored just before this one: it is never replaced, and a person is told', async () => {
    const one = await held();
    await inTx((tx) =>
      setTestPaymentCall(tx, one.operationId, { ANSWERED_BY_A_READ: one.reference }),
    );
    afterTransaction = {
      left: 2,
      work: () =>
        inTx(async (tx) => {
          await tx.query(
            `INSERT INTO commerce.customer_payment_profile_references
               (payer_user_id, provider, payee_organization_id, provider_customer_reference)
             VALUES ($1, $2, $3, 'acct_payee/cus_other')`,
            [one.job.payerUserId, fake.providers.provider, one.job.payeeOrganizationId],
          );
          await tx.query(
            `UPDATE commerce.customer_reference_intents
                SET resolution = 'RECORDED', resolved_at = now() WHERE operation_id = $1`,
            [one.operationId],
          );
        }),
    };
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() }),
    ).toMatchObject({ result: 'CONFLICT' });
    expect((await items(one.paymentId)).map(({ kind, status }) => ({ kind, status }))).toEqual([
      { kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'RESOLVED' },
      { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' },
    ]);
    expect(await stored(one.job)).toEqual(['acct_payee/cus_other']);
  });

  test("the homeowner's own request answers late with another record than the one stored: a person is told", async () => {
    const job = seedJob(world);
    await inTx((tx) => seedPayeeReference(tx, job, fake.providers.provider));
    const payment = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    const paymentId = payment.data.payment.id;
    const first = `acct_payee/cus_${randomUUID()}`;
    duringCall = async () => {
      const [ask] = await rows<{ operation_id: string }>(
        'SELECT operation_id FROM commerce.customer_reference_intents WHERE payer_user_id = $1',
        [job.payerUserId],
      );
      await inTx((tx) =>
        setTestPaymentCall(tx, ask?.operation_id ?? '', { ANSWERED_BY_A_READ: first }),
      );
      fake.scripts.createPaymentEntry.script(fail(new Error('not part of this test')));
      // the second request stores that answer and ends the ask
      await appRejection(prepare(job, paymentId));
    };
    fake.scripts.createCustomerReference.script(made(`acct_payee/cus_${randomUUID()}`));
    expect((await appRejection(prepare(job, paymentId))).code).toBe('COMMERCE_PAYMENT_ENTRY_HELD');
    expect(await resolutions(job)).toEqual(['RECORDED']);
    expect((await items(paymentId)).map(({ kind, status }) => ({ kind, status }))).toEqual([
      { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'OPEN' },
    ]);
    expect(await stored(job)).toEqual([first]);
  });

  test('an answer that arrived meanwhile is shown by looking and stored by confirming, without a search', async () => {
    const one = await held();
    await inTx((tx) =>
      setTestPaymentCall(tx, one.operationId, { ANSWERED_BY_A_READ: one.reference }),
    );
    expect(await one.recover('LOOK')).toMatchObject({ result: 'ANSWERED' });
    await unchanged(one);
    expect(
      await one.recover('CONFIRM', { providerCreatedAt: MADE_AT.toISOString() }),
    ).toMatchObject({ result: 'RECORDED' });
    await settled(one);
    expect(fake.scripts.findCustomerReferences.callCount).toBe(0);
  });

  test('every refusal comes before any provider call and writes nothing', async () => {
    const one = await held();
    const member = randomUUID();
    world.memberships.set(member, [one.job.payeeOrganizationId]);
    const other = await held();
    const refusals: readonly [Partial<RecoverCustomerRecordInput>, object][] = [
      [{ actor: person(one.job.payerUserId) }, { code: 'COMMERCE_ACTOR_NOT_PERMITTED' }],
      [{ actor: person(member) }, { code: 'COMMERCE_ACTOR_NOT_PERMITTED' }],
      [{ action: 'DELETE' }, { details: { fields: ['action'] } }],
      [{ reason: ' ' }, { code: 'COMMERCE_REQUEST_INVALID' }],
      [{ expectedVersion: undefined }, { details: { fields: ['expected_version'] } }],
      [{ expectedVersion: 2 }, { details: { current_version: 1 } }],
      [{ action: 'CONFIRM' }, { details: { fields: ['provider_created_at'] } }],
      [{ reconciliationItemId: randomUUID() }, { code: 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND' }],
      // the item of another payment is not found through this one
      [{ reconciliationItemId: other.itemId }, { code: 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND' }],
    ];
    for (const [change, refusal] of refusals) {
      expect(await appRejection(one.recover('LOOK', change))).toMatchObject(refusal);
    }
    expect(fake.scripts.findCustomerReferences.callCount).toBe(0);
    expect(fake.scripts.createCustomerReference.callCount).toBe(2);
    expect(await readAuditEvents(db(), { actorId: member })).toEqual([]);
    await unchanged(one);
  });

  test('a settled item is refused, whoever asks next', async () => {
    const one = await held();
    fake.scripts.createCustomerReference.script(made(one.reference));
    await one.recover('REPEAT');
    const [item] = await rows<{ version: number }>(
      'SELECT version FROM commerce.reconciliation_items WHERE id = $1',
      [one.itemId],
    );
    expect(
      await appRejection(one.recover('REPEAT', { expectedVersion: item?.version })),
    ).toMatchObject({
      code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
      details: { reason: 'RESOLVED' },
    });
    expect(fake.scripts.createCustomerReference.callCount).toBe(2);
  });
});
