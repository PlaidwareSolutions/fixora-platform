import { randomUUID } from 'node:crypto';

import {
  NEVER_CANCELLED,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import * as testing from '@fixora/platform-database/testing';
import { type Transaction, isInsideTransaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  type PaymentGateway,
  callPaymentProvider,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  fail,
  lapseTestPaymentCall,
  scriptedFailure,
  succeed,
  setTestPaymentCall,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { PaymentEntryDto } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { customerReferenceIntentRepository } from '../../infrastructure/repositories/customer-reference-repository.js';
import { customerPaymentProfileRepository } from '../../infrastructure/repositories/records-repositories.js';
import {
  type Job,
  type World,
  STAFF,
  composeFor,
  newWorld,
  person,
  seedJob,
  seedPayeeReference,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';
import { whileWaiting } from './waiting-request.test-support.js';

/**
 * G-COM-002-1 (`docs/implementation/G-COM-002-1-plan.md`, section 3) on a real PostgreSQL with the
 * scripted provider: `PreparePaymentEntry` creates the payer's customer reference once, on the
 * payee's account (ADR-0021 SC-2 option A, SC-3 item 1), under an ask recorded before the call
 * (ADR-0019 PC-4), and a fresh payment entry per request; every provider call is outside any
 * transaction; every refusal comes before any write or call.
 */
const AT = new Date('2026-11-27T09:59:58.000Z');
const VALID_UNTIL = new Date('2026-11-27T10:30:00.000Z');

const customer = (reference: string) => succeed({ customerReference: reference, occurredAt: AT });
const fields = (n: number, account: string | null = 'acct_payee') =>
  succeed({
    kind: 'PROVIDER_HOSTED_FIELDS',
    entryReference: `seti_${String(n)}`,
    clientToken: `seti_${String(n)}_secret_test`,
    accountReference: account,
    expiresAt: VALID_UNTIL,
  });

describe('G-COM-002-1: PreparePaymentEntry', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inContext = <T>(work: () => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, work);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    inContext(() => handle.inTx(work));
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  /** Whether each provider call the gateway received ran inside a transaction (T1, PC-4). */
  let insideAtCall: boolean[];
  /** What happens elsewhere while the next provider call is on its way. */
  let duringCall: (() => Promise<void>) | undefined;

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    insideAtCall = [];
    duringCall = undefined;
    const observed = (name: 'createCustomerReference' | 'createPaymentEntry') => {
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
      createPaymentEntry: observed('createPaymentEntry'),
    }) as unknown as PaymentGateway;
    app = composeFor(db(), world, registerPaymentProviders({ gateway, payouts: fake.payouts }));
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);

  /** A created payment of a job whose payee is active at the provider. */
  async function payable(job: Job, options: { readonly payee?: boolean } = {}): Promise<string> {
    if (options.payee !== false) {
      await inTx((tx) => seedPayeeReference(tx, job, fake.providers.provider));
    }
    const made = await inTx((tx) =>
      app.commands.createPayment(tx, {
        actor: person(job.payerUserId),
        workOrderId: job.workOrderId,
      }),
    );
    return made.data.payment.id;
  }

  const prepare = (job: Job, paymentId: string, as: string = job.payerUserId) =>
    inContext(() => app.paymentEntry.prepare({ actor: person(as), paymentId }));

  const profiles = (job: Job) =>
    rows<{ provider_customer_reference: string; payee_organization_id: string }>(
      'SELECT provider_customer_reference, payee_organization_id FROM commerce.customer_payment_profile_references WHERE payer_user_id = $1',
      [job.payerUserId],
    );
  const asks = (job: Job) =>
    rows<{ operation_id: string; resolution: string | null }>(
      'SELECT operation_id, resolution FROM commerce.customer_reference_intents WHERE payer_user_id = $1 ORDER BY asked_at, created_at, operation_id',
      [job.payerUserId],
    );
  const payeeAccount = (job: Job) => `acct_${job.payeeOrganizationId.slice(0, 12)}`;

  test('FIX-HO-013 P2-1: the composed public browser key is answered with hosted fields only, and never for a hosted page', async () => {
    const keyed = composeFor(db(), world, fake.providers, { entryClientKey: 'pk_test_browser' });
    const job = seedJob(world);
    const paymentId = await payable(job);
    fake.scripts.createCustomerReference.script(customer('acct_payee/cus_k'));
    fake.scripts.createPaymentEntry.script(
      fields(1),
      succeed({
        kind: 'PROVIDER_HOSTED_PAGE',
        entryReference: 'cs_k',
        url: 'https://pay.provider.example/c/k',
        expiresAt: VALID_UNTIL,
      }),
    );
    const ask = () =>
      inContext(() =>
        keyed.paymentEntry.prepare({
          actor: person(job.payerUserId),
          paymentId,
        }),
      );
    const hosted = await ask();
    expect(hosted.entry).toMatchObject({
      kind: 'PROVIDER_HOSTED_FIELDS',
      client_key: 'pk_test_browser',
      provider_account: 'acct_payee',
    });
    const page = await ask();
    expect(page.entry).toMatchObject({ kind: 'PROVIDER_HOSTED_PAGE', client_key: null });
    // the key is a composition value: nothing of it is written
    const audit = await readAuditEvents(db(), { actorId: job.payerUserId });
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toContain('pk_test_browser');
  });

  test("the first call creates the payer's customer on the payee's account and answers only what card entry needs", async () => {
    const job = seedJob(world);
    const paymentId = await payable(job);
    fake.scripts.createCustomerReference.script(customer('acct_payee/cus_1'));
    fake.scripts.createPaymentEntry.script(fields(1));
    const answer: PaymentEntryDto = await prepare(job, paymentId);
    expect(answer).toEqual({
      payment_id: paymentId,
      provider: fake.providers.provider,
      entry: {
        kind: 'PROVIDER_HOSTED_FIELDS',
        handle: 'seti_1_secret_test',
        provider_account: 'acct_payee',
        // FIX-HO-013 P2-1: no key is composed here (the scripted provider), so none is answered
        client_key: null,
        url: null,
        valid_until: VALID_UNTIL.toISOString(),
      },
    });
    // the customer reference and the entry reference never reach the client
    expect(JSON.stringify(answer)).not.toMatch(/cus_1|"seti_1"/);
    // ADR-0021 SC-3 item 1: the payee's recorded account, and the payer's id only
    expect(fake.sentInputs('createCustomerReference')).toEqual([
      {
        operationId: (await asks(job))[0]?.operation_id,
        customerId: job.payerUserId,
        payeeReference: payeeAccount(job),
      },
    ]);
    expect(fake.sentInputs('createPaymentEntry')).toEqual([
      expect.objectContaining({ customerReference: 'acct_payee/cus_1', currency: 'USD' }),
    ]);
    expect(await profiles(job)).toEqual([
      {
        provider_customer_reference: 'acct_payee/cus_1',
        payee_organization_id: job.payeeOrganizationId,
      },
    ]);
    expect((await asks(job)).map((a) => a.resolution)).toEqual(['RECORDED']);
    // PC-4: no provider call inside a transaction
    expect(insideAtCall).toEqual([false, false]);
    const audit = (await readAuditEvents(db(), { actorId: job.payerUserId })).filter(
      (row) => row.resource_id === paymentId,
    );
    expect(audit.map((r) => r.action)).toEqual([
      'payment.create',
      'payment.customer-reference.ask',
      'payment.customer-reference.record',
    ]);
    // no reference, handle or address in any audit row
    expect(JSON.stringify(audit)).not.toMatch(/acct_|cus_|seti_/);
  });

  test('a repeated call reuses the customer and makes a new entry; a hosted page answers its address', async () => {
    const job = seedJob(world);
    const paymentId = await payable(job);
    fake.scripts.createCustomerReference.script(customer('acct_payee/cus_2'));
    fake.scripts.createPaymentEntry.script(
      fields(1),
      succeed({
        kind: 'PROVIDER_HOSTED_PAGE',
        entryReference: 'cs_2',
        url: 'https://pay.provider.example/c/2',
        expiresAt: VALID_UNTIL,
      }),
    );
    const first = await prepare(job, paymentId);
    const second = await prepare(job, paymentId);
    expect(first.entry).toMatchObject({ handle: 'seti_1_secret_test' });
    expect(second.entry).toEqual({
      kind: 'PROVIDER_HOSTED_PAGE',
      handle: null,
      provider_account: null,
      client_key: null,
      url: 'https://pay.provider.example/c/2',
      valid_until: VALID_UNTIL.toISOString(),
    });
    expect(fake.scripts.createCustomerReference.callCount).toBe(1);
    const entryIds = fake.sentOperationIds('createPaymentEntry');
    expect(new Set(entryIds).size).toBe(2);
    expect(await profiles(job)).toHaveLength(1);
  });

  test('two first requests at once create one customer', async () => {
    const job = seedJob(world);
    const paymentId = await payable(job);
    fake.scripts.createCustomerReference.script(customer('acct_payee/cus_race'));
    fake.scripts.createPaymentEntry.script(fields(1), fields(2));
    const settled = await Promise.allSettled([prepare(job, paymentId), prepare(job, paymentId)]);
    expect(settled.some((s) => s.status === 'fulfilled')).toBe(true);
    for (const s of settled) {
      if (s.status === 'rejected') {
        expect((s.reason as { code?: string }).code).toBe('COMMERCE_PAYMENT_ENTRY_UNAVAILABLE');
      }
    }
    expect(fake.scripts.createCustomerReference.callCount).toBe(1);
    expect(await profiles(job)).toHaveLength(1);
    expect(await asks(job)).toHaveLength(1);
  });

  test('a first request that waited while another one created the customer uses that one: never a second customer', async () => {
    const job = seedJob(world);
    const paymentId = await payable(job);
    const { provider } = fake.providers;
    const { payerUserId, payeeOrganizationId } = job;
    fake.scripts.createCustomerReference.script(customer('acct_payee/cus_late'));
    fake.scripts.createPaymentEntry.script(fields(1));
    let payeeProviderReferenceId = '';
    const { late } = await whileWaiting(inTx, {
      lock: async (tx) => {
        await customerReferenceIntentRepository.lockAsks(
          tx,
          payerUserId,
          provider,
          payeeOrganizationId,
        );
        const payee = await tx.query<{ readonly id: string }>(
          'SELECT id FROM commerce.payee_provider_references WHERE payee_organization_id = $1',
          [payeeOrganizationId],
        );
        payeeProviderReferenceId = String(payee.rows[0]?.id);
        // a request that does not wait at its start waits here, with its reads done, when it records its ask
        await tx.query(
          'LOCK TABLE commerce.customer_reference_intents IN SHARE ROW EXCLUSIVE MODE',
        );
      },
      waitsIn: "query LIKE '%advisory%' OR query LIKE '%customer_reference_intents%'",
      late: () => prepare(job, paymentId),
      write: async (tx) => {
        const operationId = randomUUID();
        await customerReferenceIntentRepository.recordIntent(tx, {
          operationId,
          payerUserId,
          provider,
          payeeOrganizationId,
          payeeProviderReferenceId,
          paymentId,
          askedAt: AT,
        });
        await customerPaymentProfileRepository.recordProfileReference(tx, {
          payerUserId,
          provider,
          payeeOrganizationId,
          providerCustomerReference: 'acct_payee/cus_first',
        });
        await customerReferenceIntentRepository.resolveIntent(tx, operationId, 'RECORDED', AT);
      },
    });
    await late;
    expect(fake.scripts.createCustomerReference.callCount).toBe(0);
    expect(fake.scripts.createPaymentEntry.callCount).toBe(1);
    expect((await profiles(job)).map((row) => row.provider_customer_reference)).toEqual([
      'acct_payee/cus_first',
    ]);
    expect(await asks(job)).toHaveLength(1);
  });

  test('provider unavailable: refused retryably, the ask stays open, and the next request sends the same operation id as its next attempt', async () => {
    const job = seedJob(world);
    const paymentId = await payable(job);
    fake.scripts.createCustomerReference.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'createCustomerReference'),
      customer('acct_payee/cus_3'),
    );
    fake.scripts.createPaymentEntry.script(fields(1));
    const refused = await appRejection(prepare(job, paymentId));
    expect(refused).toMatchObject({ code: 'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE', retryable: true });
    expect((await asks(job)).map((a) => a.resolution)).toEqual([null]);
    expect(fake.scripts.createPaymentEntry.callCount).toBe(0);
    await prepare(job, paymentId);
    const sent = fake.sentOperationIds('createCustomerReference');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
    expect((await asks(job)).map((a) => a.resolution)).toEqual(['RECORDED']);
  });

  test('unknown outcome: the payer is held, nothing is sent again, the ask stays open (PC-5)', async () => {
    const job = seedJob(world);
    const paymentId = await payable(job);
    // any thrown value that is not a provider failure is an unknown outcome
    fake.scripts.createCustomerReference.script(fail(new Error('the answer was lost')));
    const first = await appRejection(prepare(job, paymentId));
    const second = await appRejection(prepare(job, paymentId));
    for (const refused of [first, second]) {
      expect(refused).toMatchObject({ code: 'COMMERCE_PAYMENT_ENTRY_HELD', retryable: false });
    }
    expect(fake.scripts.createCustomerReference.callCount).toBe(1);
    expect(fake.scripts.createPaymentEntry.callCount).toBe(0);
    expect((await asks(job)).map((a) => a.resolution)).toEqual([null]);
    expect(await profiles(job)).toEqual([]);
  });

  describe('Part 15 (G-COM-002-9): an unclear customer reference reaches a person', () => {
    const items = (paymentId: string) =>
      rows<{ id: string; kind: string; status: string; version: number; operation_id: string }>(
        `SELECT i.id, i.kind, i.status, i.version, o.operation_id
           FROM commerce.reconciliation_items i
           LEFT JOIN commerce.reconciliation_item_operations o ON o.reconciliation_item_id = i.id
          WHERE i.payment_id = $1 ORDER BY i.detected_at, i.id`,
        [paymentId],
      );
    /** The payer's first request, its answer lost; the item a person then has. */
    async function heldPayer() {
      const job = seedJob(world);
      const paymentId = await payable(job);
      fake.scripts.createCustomerReference.script(fail(new Error('the answer was lost')));
      await appRejection(prepare(job, paymentId));
      const [item] = await items(paymentId);
      if (item === undefined) throw new Error('no item');
      return { job, paymentId, item };
    }
    test('one item, announced once, however often the payer asks; nothing is sent again', async () => {
      const { job, paymentId, item } = await heldPayer();
      const [ask] = await asks(job);
      expect(item).toMatchObject({
        kind: 'PROVIDER_OUTCOME_UNKNOWN',
        status: 'OPEN',
        operation_id: ask?.operation_id,
      });
      for (let ask = 0; ask < 2; ask += 1) {
        expect((await appRejection(prepare(job, paymentId))).code).toBe(
          'COMMERCE_PAYMENT_ENTRY_HELD',
        );
      }
      expect(await items(paymentId)).toHaveLength(1);
      expect(fake.scripts.createCustomerReference.callCount).toBe(1);
      // the item is announced once, by its id (the outbox writer turns it into the event)
      expect(
        world.recorded
          .flatMap((one) => one.facts)
          .filter((fact) => fact.kind === 'RECONCILIATION_ITEM_OPENED'),
      ).toEqual([{ kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id }]);
      expect((await asks(job)).map((one) => one.resolution)).toEqual([null]);
      expect(await profiles(job)).toEqual([]);
    });

    test('a request while the first call is still on its way is asked to try again, and no item is opened', async () => {
      const job = seedJob(world);
      const paymentId = await payable(job);
      let second: string | undefined;
      duringCall = async () => {
        second = (await appRejection(prepare(job, paymentId))).code;
      };
      fake.scripts.createCustomerReference.script(customer(`acct_payee/cus_${randomUUID()}`));
      fake.scripts.createPaymentEntry.script(fields(1));
      await prepare(job, paymentId);
      expect(second).toBe('COMMERCE_PAYMENT_ENTRY_UNAVAILABLE');
      expect(await items(paymentId)).toEqual([]);
    });

    /** The first request's answer comes after its lease; another request opened the item meanwhile. */
    async function lateAnswer(answer: ReturnType<typeof customer>, refusedBefore = false) {
      const job = seedJob(world);
      const paymentId = await payable(job);
      if (refusedBefore) {
        fake.scripts.createCustomerReference.script(
          scriptedFailure(PROVIDER_REJECTED, 'createCustomerReference'),
        );
        await appRejection(prepare(job, paymentId));
        expect((await asks(job)).map((ask) => ask.resolution)).toEqual(['NOT_APPLIED']);
        expect(await items(paymentId)).toEqual([]);
      }
      let second: string | undefined;
      duringCall = async () => {
        await inTx(async (tx) =>
          lapseTestPaymentCall(tx, String((await asks(job)).at(-1)?.operation_id)),
        );
        second = (await appRejection(prepare(job, paymentId))).code;
      };
      fake.scripts.createCustomerReference.script(answer);
      const first = await prepare(job, paymentId).then(
        () => 'ANSWERED',
        (error: unknown) => (error as { code: string }).code,
      );
      expect(second).toBe('COMMERCE_PAYMENT_ENTRY_HELD');
      return { job, paymentId, first };
    }
    const closeItem = async (paymentId: string) => {
      const [item] = await items(paymentId);
      await inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(STAFF),
          paymentId,
          reconciliationItemId: item?.id,
          reason: 'checked on the provider side',
          expectedVersion: 1,
        }),
      );
    };

    test('a late success is recorded beside the open item; the payer continues and a person closes the item', async () => {
      fake.scripts.createPaymentEntry.script(fields(1), fields(2));
      const { job, paymentId, first } = await lateAnswer(
        customer(`acct_payee/cus_${randomUUID()}`),
      );
      expect(first).toBe('ANSWERED');
      expect(await profiles(job)).toHaveLength(1);
      expect((await asks(job)).map((ask) => ask.resolution)).toEqual(['RECORDED']);
      expect((await items(paymentId)).map((item) => item.status)).toEqual(['OPEN']);
      await prepare(job, paymentId);
      expect(fake.scripts.createCustomerReference.callCount).toBe(1);
      await closeItem(paymentId);
      expect((await items(paymentId)).map((item) => item.status)).toEqual(['RESOLVED']);
    });

    test('a late rejection closes the ask, but nothing new is sent until a person closes the item', async () => {
      const { job, paymentId, first } = await lateAnswer(
        scriptedFailure(PROVIDER_REJECTED, 'createCustomerReference'),
      );
      expect(first).toBe('COMMERCE_PAYMENT_ENTRY_UNAVAILABLE');
      for (let ask = 0; ask < 2; ask += 1) {
        expect((await appRejection(prepare(job, paymentId))).code).toBe(
          'COMMERCE_PAYMENT_ENTRY_HELD',
        );
      }
      expect((await asks(job)).map((ask) => ask.resolution)).toEqual(['NOT_APPLIED']);
      expect(await items(paymentId)).toHaveLength(1);
      expect(fake.scripts.createCustomerReference.callCount).toBe(1);

      await closeItem(paymentId);
      fake.scripts.createCustomerReference.script(customer(`acct_payee/cus_${randomUUID()}`));
      fake.scripts.createPaymentEntry.script(fields(1));
      await prepare(job, paymentId);
      expect((await asks(job)).map((ask) => ask.resolution)).toEqual(['NOT_APPLIED', 'RECORDED']);
      expect(fake.scripts.createCustomerReference.callCount).toBe(2);
    });

    test('the newest request decides: a plain refusal before it does not let a third request through', async () => {
      const { job, paymentId } = await lateAnswer(
        scriptedFailure(PROVIDER_REJECTED, 'createCustomerReference'),
        true,
      );
      expect((await asks(job)).map((ask) => ask.resolution)).toEqual([
        'NOT_APPLIED',
        'NOT_APPLIED',
      ]);
      expect((await appRejection(prepare(job, paymentId))).code).toBe(
        'COMMERCE_PAYMENT_ENTRY_HELD',
      );
      expect(await asks(job)).toHaveLength(2);
      expect(await items(paymentId)).toHaveLength(1);
      expect(fake.scripts.createCustomerReference.callCount).toBe(2);
    });

    test('two requests held at once share one item', async () => {
      const job = seedJob(world);
      const paymentId = await payable(job);
      fake.scripts.createCustomerReference.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'createCustomerReference'),
      );
      await appRejection(prepare(job, paymentId));
      const [ask] = await asks(job);
      // the call went out and its process stopped: unclear for every request after it
      await inTx(async (tx) => setTestPaymentCall(tx, String(ask?.operation_id), 'STALLED'));
      const settled = await Promise.allSettled([
        prepare(job, paymentId),
        prepare(job, paymentId),
        prepare(job, paymentId),
      ]);
      for (const one of settled) {
        expect(one).toMatchObject({
          status: 'rejected',
          reason: { code: 'COMMERCE_PAYMENT_ENTRY_HELD' },
        });
      }
      expect(await items(paymentId)).toHaveLength(1);
      expect(fake.scripts.createCustomerReference.callCount).toBe(1);
    });

    test('the id claimed with another request (MISMATCH): a stable code, one item, nothing sent', async () => {
      const job = seedJob(world);
      const paymentId = await payable(job);
      fake.scripts.createCustomerReference.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'createCustomerReference'),
      );
      await appRejection(prepare(job, paymentId));
      await inTx(async (tx) =>
        setTestPaymentCall(tx, String((await asks(job))[0]?.operation_id), 'OTHER_REQUEST'),
      );
      expect(await appRejection(prepare(job, paymentId))).toMatchObject({
        code: 'COMMERCE_PAYMENT_ENTRY_HELD',
        retryable: false,
      });
      expect((await items(paymentId)).map((item) => item.kind)).toEqual(['PROVIDER_CALL_MISMATCH']);
      expect(fake.scripts.createCustomerReference.callCount).toBe(1);
    });

    test('an answer that disagrees with its call record (PC-9): one item, and no later request records either', async () => {
      const job = seedJob(world);
      const paymentId = await payable(job);
      duringCall = async () => {
        await inTx(async (tx) =>
          setTestPaymentCall(tx, String((await asks(job))[0]?.operation_id), {
            ANSWERED_BY_A_READ: 'acct_payee/cus_other',
          }),
        );
      };
      fake.scripts.createCustomerReference.script(customer('acct_payee/cus_own'));
      for (let ask = 0; ask < 2; ask += 1) {
        expect((await appRejection(prepare(job, paymentId))).code).toBe(
          'COMMERCE_PAYMENT_ENTRY_HELD',
        );
      }
      expect((await items(paymentId)).map((item) => item.kind)).toEqual([
        'PROVIDER_ANSWER_CONFLICT',
      ]);
      expect(await profiles(job)).toEqual([]);
      expect(fake.scripts.createCustomerReference.callCount).toBe(1);
    });

    test('an ask resolved while its answer was lost needs no person: no item, and the payer may try again', async () => {
      const job = seedJob(world);
      const paymentId = await payable(job);
      duringCall = async () => {
        await rows(
          `UPDATE commerce.customer_reference_intents
              SET resolution = 'NOT_APPLIED', resolved_at = asked_at WHERE payer_user_id = $1`,
          [job.payerUserId],
        );
      };
      fake.scripts.createCustomerReference.script(fail(new Error('the answer was lost')));
      expect(await appRejection(prepare(job, paymentId))).toMatchObject({
        code: 'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE',
        retryable: true,
      });
      expect(await items(paymentId)).toEqual([]);
    });

    test('ResolveReconciliationItem alone never closes it: the payer would stay held with nothing showing it', async () => {
      const { job, paymentId, item } = await heldPayer();
      const refusal = await appRejection(
        inTx((tx) =>
          app.commands.resolveReconciliationItem(tx, {
            actor: person(STAFF),
            paymentId,
            reconciliationItemId: item.id,
            reason: 'close it',
            expectedVersion: 1,
          }),
        ),
      );
      expect(refusal).toMatchObject({
        code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
        details: { reason: 'INTENT_OPEN' },
      });
      expect((await items(paymentId)).map((one) => one.status)).toEqual(['OPEN']);
      expect((await asks(job)).map((ask) => ask.resolution)).toEqual([null]);
    });
  });

  describe('the payer has a customer reference, and an older request is still open (an older version of the server)', () => {
    const items = (paymentId: string) =>
      rows<{ id: string; kind: string; version: number }>(
        'SELECT id, kind, version FROM commerce.reconciliation_items WHERE payment_id = $1 ORDER BY detected_at, id',
        [paymentId],
      );
    const has = (job: Job, reference: string) =>
      inTx((tx) =>
        customerPaymentProfileRepository.recordProfileReference(tx, {
          payerUserId: job.payerUserId,
          provider: fake.providers.provider,
          payeeOrganizationId: job.payeeOrganizationId,
          providerCustomerReference: reference,
        }),
      );
    const lost = () => fail(new Error('the answer was lost'));
    const notTaken = () => scriptedFailure(PROVIDER_UNAVAILABLE, 'createCustomerReference');

    test.each([
      { name: 'was never sent', ends: 'NOT_APPLIED', told: [] },
      { name: 'was not taken', answer: notTaken, ends: 'NOT_APPLIED', told: [] },
      {
        name: 'made the same customer',
        answer: notTaken,
        made: 'cus_own',
        ends: 'RECORDED',
        told: [],
      },
      {
        name: 'made a second customer',
        answer: notTaken,
        made: 'cus_spare',
        ends: 'RECORDED',
        told: ['CONFIRMATION_REQUIRED'],
      },
      {
        name: 'stopped on its way',
        answer: notTaken,
        stalled: true,
        ends: 'RECORDED',
        told: ['CONFIRMATION_REQUIRED'],
      },
      {
        name: 'is with a person already',
        answer: lost,
        ends: 'RECORDED',
        told: ['PROVIDER_OUTCOME_UNKNOWN'],
      },
    ])(
      'one that $name: the payer enters a card with the recorded one, a person hears once',
      async (older) => {
        const job = seedJob(world);
        const paymentId = await payable(job);
        const suffix = job.payerUserId.slice(0, 12);
        const own = `acct_payee/cus_own_${suffix}`;
        const { provider } = fake.providers;
        if (older.answer === undefined) {
          await inTx(async (tx) => {
            const payee = await tx.query<{ readonly id: string }>(
              'SELECT id FROM commerce.payee_provider_references WHERE payee_organization_id = $1',
              [job.payeeOrganizationId],
            );
            await customerReferenceIntentRepository.recordIntent(tx, {
              operationId: randomUUID(),
              payerUserId: job.payerUserId,
              provider,
              payeeOrganizationId: job.payeeOrganizationId,
              payeeProviderReferenceId: String(payee.rows[0]?.id),
              paymentId,
              askedAt: world.now,
            });
          });
        } else {
          fake.scripts.createCustomerReference.script(older.answer());
          await appRejection(prepare(job, paymentId));
        }
        const operationId = String((await asks(job))[0]?.operation_id);
        if (older.stalled === true) {
          await inTx((tx) => setTestPaymentCall(tx, operationId, 'STALLED'));
        }
        const { made } = older;
        if (made !== undefined) {
          await inTx((tx) =>
            setTestPaymentCall(tx, operationId, {
              ANSWERED_BY_A_READ: `acct_payee/${made}_${suffix}`,
            }),
          );
        }
        const calls = fake.scripts.createCustomerReference.callCount;
        await has(job, own);
        fake.scripts.createPaymentEntry.script(fields(1), fields(2), fields(3));
        for (let press = 0; press < 2; press += 1) await prepare(job, paymentId);
        expect(fake.sentInputs('createPaymentEntry')).toEqual([
          expect.objectContaining({ customerReference: own }),
          expect.objectContaining({ customerReference: own }),
        ]);
        expect(fake.scripts.createCustomerReference.callCount).toBe(calls);
        expect((await asks(job)).map((ask) => ask.resolution)).toEqual([older.ends]);
        expect((await profiles(job)).map((row) => row.provider_customer_reference)).toEqual([own]);
        const opened = await items(paymentId);
        expect(opened.map((item) => item.kind)).toEqual(older.told);
        // a person can close it, and nothing opens again
        for (const item of opened) {
          await inTx((tx) =>
            app.commands.resolveReconciliationItem(tx, {
              actor: person(STAFF),
              paymentId,
              reconciliationItemId: item.id,
              reason: 'the spare customer stands unused',
              expectedVersion: item.version,
            }),
          );
        }
        await prepare(job, paymentId);
        expect(await items(paymentId)).toHaveLength(older.told.length);
      },
    );

    test('another customer is recorded while this one is on its way: both requests use the recorded one', async () => {
      const job = seedJob(world);
      const paymentId = await payable(job);
      const suffix = job.payerUserId.slice(0, 12);
      const own = `acct_payee/cus_own_${suffix}`;
      fake.scripts.createPaymentEntry.script(fields(1), fields(2));
      duringCall = async () => {
        await has(job, own);
        await prepare(job, paymentId);
        // the call may still be answered: its ask is left to it
        expect((await asks(job)).map((ask) => ask.resolution)).toEqual([null]);
        expect(await items(paymentId)).toEqual([]);
      };
      fake.scripts.createCustomerReference.script(customer(`acct_payee/cus_spare_${suffix}`));
      await prepare(job, paymentId);
      expect(fake.sentInputs('createPaymentEntry')).toEqual([
        expect.objectContaining({ customerReference: own }),
        expect.objectContaining({ customerReference: own }),
      ]);
      expect((await asks(job)).map((ask) => ask.resolution)).toEqual(['RECORDED']);
      expect((await profiles(job)).map((row) => row.provider_customer_reference)).toEqual([own]);
      expect((await items(paymentId)).map((item) => item.kind)).toEqual(['CONFIRMATION_REQUIRED']);
    });
  });

  test('rejected: the ask closes NOT_APPLIED and the next request asks anew under a new id', async () => {
    const job = seedJob(world);
    const paymentId = await payable(job);
    fake.scripts.createCustomerReference.script(
      scriptedFailure(PROVIDER_REJECTED, 'createCustomerReference'),
      customer('acct_payee/cus_4'),
    );
    fake.scripts.createPaymentEntry.script(fields(1));
    expect((await appRejection(prepare(job, paymentId))).code).toBe(
      'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE',
    );
    expect((await asks(job)).map((a) => a.resolution)).toEqual(['NOT_APPLIED']);
    await prepare(job, paymentId);
    const sent = fake.sentOperationIds('createCustomerReference');
    expect(sent).toHaveLength(2);
    expect(sent[1]).not.toBe(sent[0]);
    expect((await asks(job)).map((a) => a.resolution).sort()).toEqual(['NOT_APPLIED', 'RECORDED']);
  });

  test('a call answered whose answer was never recorded (a crash) is recorded from the call record on the next request, without a second send (PC-8)', async () => {
    const job = seedJob(world);
    const paymentId = await payable(job);
    fake.scripts.createCustomerReference.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'createCustomerReference'),
      customer('acct_payee/cus_5'),
    );
    await appRejection(prepare(job, paymentId));
    const [open] = await asks(job);
    if (open === undefined) throw new Error('no ask');
    // the earlier process sent the ask and stopped before Commerce recorded the answer
    const outcome = await callPaymentProvider(
      db(),
      fake.providers,
      {
        operation: 'createCustomerReference',
        input: {
          operationId: open.operation_id,
          customerId: job.payerUserId,
          payeeReference: payeeAccount(job),
        },
      },
      { correlationId: 'crash', cancellation: NEVER_CANCELLED },
    );
    expect(outcome).toMatchObject({ kind: 'RESULT', result: { status: 'SUCCEEDED' } });
    expect(await profiles(job)).toEqual([]);
    fake.scripts.createPaymentEntry.script(fields(1));
    await prepare(job, paymentId);
    expect(fake.scripts.createCustomerReference.callCount).toBe(2);
    expect(await profiles(job)).toEqual([
      expect.objectContaining({ provider_customer_reference: 'acct_payee/cus_5' }),
    ]);
    expect((await asks(job)).map((a) => a.resolution)).toEqual(['RECORDED']);
  });

  test('an entry the provider did not make, or whose outcome is unclear, is refused retryably; the customer stays recorded', async () => {
    const job = seedJob(world);
    const paymentId = await payable(job);
    fake.scripts.createCustomerReference.script(customer('acct_payee/cus_6'));
    fake.scripts.createPaymentEntry.script(
      fail(new Error('the answer was lost')),
      scriptedFailure(PROVIDER_UNAVAILABLE, 'createPaymentEntry'),
      // an answer the record cannot read (no account stated) is unclear too
      succeed({
        kind: 'PROVIDER_HOSTED_FIELDS',
        entryReference: 'seti_x',
        clientToken: 'seti_x_secret',
        expiresAt: VALID_UNTIL,
      }),
      fields(4, null),
    );
    for (let i = 0; i < 3; i += 1) {
      expect(await appRejection(prepare(job, paymentId))).toMatchObject({
        code: 'COMMERCE_PAYMENT_ENTRY_UNAVAILABLE',
        retryable: true,
      });
    }
    const answer = await prepare(job, paymentId);
    expect(answer.entry).toMatchObject({ handle: 'seti_4_secret_test', provider_account: null });
    // Part 15: no item for an unclear entry; each request made a new one and nothing waits for it
    expect(new Set(fake.sentOperationIds('createPaymentEntry')).size).toBe(4);
    expect(
      await rows('SELECT id FROM commerce.reconciliation_items WHERE payment_id = $1', [paymentId]),
    ).toEqual([]);
    expect(fake.scripts.createCustomerReference.callCount).toBe(1);
    expect(await profiles(job)).toHaveLength(1);
  });

  test('every refusal comes before any write or provider call; a stranger and an unknown payment answer identically', async () => {
    const job = seedJob(world);
    const paymentId = await payable(job);
    const stranger = await appRejection(prepare(job, paymentId, randomUUID()));
    const unknown = await appRejection(prepare(job, randomUUID()));
    expect(stranger.code).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
    expect([unknown.code, unknown.status, unknown.message, unknown.details]).toEqual([
      stranger.code,
      stranger.status,
      stranger.message,
      stranger.details,
    ]);
    // the company has no account at the provider (G-COM-002-7)
    const inactive = seedJob(world);
    const inactivePayment = await payable(inactive, { payee: false });
    expect((await appRejection(prepare(inactive, inactivePayment))).code).toBe(
      'COMMERCE_PAYEE_NOT_READY',
    );
    // a cancelled work order is not charged, so no customer is made for it
    const cancelled = seedJob(world);
    const cancelledPayment = await payable(cancelled);
    const view = world.scopes.get(cancelled.workOrderId);
    if (view === undefined) throw new Error('no scope');
    world.scopes.set(cancelled.workOrderId, { ...view, workOrderState: 'CANCELLED' });
    expect(await appRejection(prepare(cancelled, cancelledPayment))).toMatchObject({
      code: 'COMMERCE_APPROVED_PRICE_UNAVAILABLE',
      details: { reason: 'WORK_ORDER_CANCELLED' },
    });
    // no provider composed
    const bare = composeFor(db(), world, undefined);
    expect(
      (
        await appRejection(
          inContext(() => bare.paymentEntry.prepare({ actor: person(job.payerUserId), paymentId })),
        )
      ).code,
    ).toBe('COMMERCE_PROVIDER_NOT_CONFIGURED');
    expect(fake.scripts.createCustomerReference.callCount).toBe(0);
    expect(fake.scripts.createPaymentEntry.callCount).toBe(0);
    expect(
      await rows('SELECT 1 FROM commerce.customer_reference_intents WHERE payment_id = ANY($1)', [
        [paymentId, inactivePayment, cancelledPayment],
      ]),
    ).toEqual([]);
    // a malformed id is a validation refusal, not a deny
    expect(
      (
        await appRejection(
          inContext(() =>
            app.paymentEntry.prepare({ actor: person(job.payerUserId), paymentId: 'x' }),
          ),
        )
      ).code,
    ).toBe('COMMERCE_REQUEST_INVALID');
  });

  test('a payment whose hold holds has no card entry; its authorization uses the customer of its payee', async () => {
    const job = seedJob(world);
    const paymentId = await payable(job);
    fake.scripts.createCustomerReference.script(customer('acct_payee/cus_7'));
    fake.scripts.createPaymentEntry.script(fields(1));
    await prepare(job, paymentId);
    const payment = await app.queries.getPayment(
      { kind: 'payer', userId: job.payerUserId },
      paymentId,
    );
    fake.scripts.authorize.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: 'acct_payee/pi_7',
        amount: job.price,
        occurredAt: AT,
      }),
    );
    const asked = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_from_entry',
      }),
    );
    if (asked.followUp === undefined) throw new Error('no follow-up');
    await app.providerCalls.advance(asked.followUp);
    expect(fake.sentInputs('authorize')).toEqual([
      expect.objectContaining({
        customerReference: 'acct_payee/cus_7',
        paymentMethodReference: 'pm_from_entry',
      }),
    ]);
    expect(await appRejection(prepare(job, paymentId))).toMatchObject({
      details: { precondition: 'SCOPE_VERSION_ALREADY_HELD' },
    });
    expect(fake.scripts.createPaymentEntry.callCount).toBe(1);
  });
});
