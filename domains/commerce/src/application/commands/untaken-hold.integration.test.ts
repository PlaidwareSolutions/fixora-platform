import { randomUUID } from 'node:crypto';

import {
  NEVER_CANCELLED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  callPaymentProvider,
  readPaymentWebhook,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  paymentWebhookData,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import type { CommerceOutbox, CommerceOutboxEventInput } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import { SendWithheld, applyResult, intentStillOpen } from './advance.js';
import {
  type Job,
  STAFF,
  TEST_FEE_BPS,
  type World,
  approveChange,
  composeFor,
  followUpOf,
  newWorld,
  openCustomerItem,
  person,
  runtimeFor,
  seedJob,
  seedProfile,
  usd,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';

/**
 * G-COM-002-2 (owner decision 2026-12-24, question I; test money only): a homeowner whose request for a
 * hold the provider clearly did not take may enter a card again right away. Anything unclear stays with
 * a person, nobody is reported for fraud, and at most one of the two holds is ever charged. Real
 * PostgreSQL, scripted provider.
 */
const ANSWER_TIME = new Date('2026-11-27T09:59:58.000Z');
const ANSWER_ACTOR = COMMERCE_SYSTEM_ACTORS['commerce.provider-answer'];
const answer = (reference: string, minor: bigint) =>
  succeed({
    status: 'SUCCEEDED' as const,
    providerReference: reference,
    amount: usd(minor),
    occurredAt: ANSWER_TIME,
  });

describe('G-COM-002-2: a hold the provider did not take', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let appended: CommerceOutboxEventInput[];
  const outbox: CommerceOutbox = {
    async append(tx, input) {
      await tx.query('SELECT 1');
      appended.push(input);
      return input;
    },
  };
  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    appended = [];
    app = composeFor(db(), world, fake.providers, { outbox });
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const view = (paymentId: string) => app.queries.getPaymentAsStaff(paymentId);
  const itemsOf = (paymentId: string) =>
    rows<{ id: string; kind: string; status: string }>(
      'SELECT id, kind, status FROM commerce.reconciliation_items WHERE payment_id = $1 ORDER BY kind, id',
      [paymentId],
    );
  const events = () => appended.map((e) => e.event_type.replace('fixora.commerce.', '')).sort();

  const newPayment = async (job: Job) =>
    (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data.payment;
  async function asked(job: Job, card = 'pm_test_1') {
    const payment = await newPayment(job);
    const result = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: card,
      }),
    );
    return { paymentId: payment.id, followUp: followUpOf(result) };
  }
  async function firstJob() {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    return job;
  }
  /** A payment whose request the provider did not take. */
  async function untaken(failure = PROVIDER_UNAVAILABLE) {
    const job = await firstJob();
    const first = await asked(job);
    fake.scripts.authorize.script(scriptedFailure(failure, 'authorize'));
    const outcome = await app.providerCalls.advance(first.followUp);
    return { job, ...first, outcome };
  }
  const report = async (
    job: Job,
    operationId: string,
    outcome: 'CONFIRMED' | 'DECLINED' = 'CONFIRMED',
  ) => {
    const verified = await verifiedPaymentWebhook(
      `evt_${randomUUID()}`,
      paymentWebhookData({
        subject: 'AUTHORIZATION',
        outcome,
        providerReference: 'pi_first',
        amount: outcome === 'CONFIRMED' ? job.price : null,
        operationId,
        occurredAt: ANSWER_TIME,
      }),
    );
    return inTx(async (tx) =>
      app.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, fake.providers.provider),
      ),
    );
  };
  const capture = async (paymentId: string) => {
    const { version } = await view(paymentId);
    return inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId,
        expectedVersion: version,
        reason: 'the work is done',
      }),
    );
  };

  test.each([
    ['could not be reached or was too busy', PROVIDER_UNAVAILABLE],
    ['refused the request', PROVIDER_REJECTED],
  ] as const)(
    'the provider %s: the payment ends, a person gets one item, and nobody is reported',
    async (_name, failure) => {
      const { paymentId, followUp, outcome } = await untaken(failure);
      expect(outcome).toMatchObject({
        kind: 'RECONCILIATION',
        reconciliationKind: 'PROVIDER_NOT_APPLIED',
        resolved: true,
      });
      expect(await view(paymentId)).toMatchObject({ state: 'AUTH_FAILED', authorizations: [] });
      expect(await itemsOf(paymentId)).toEqual([
        expect.objectContaining({ kind: 'PROVIDER_NOT_APPLIED', status: 'OPEN' }),
      ]);
      // no PAYMENT_AUTHORIZATION_FAILED: Trust & Risk counts it against the homeowner
      expect(events()).toEqual(['payment_created', 'reconciliation_exception_created']);
      const audit = (await readAuditEvents(db(), { actorId: ANSWER_ACTOR })).filter(
        (row) => row.resource_id === paymentId,
      );
      expect(audit).toEqual([
        expect.objectContaining({
          action: 'payment.provider-answer.apply',
          before_summary: expect.objectContaining({ state: 'AUTHORIZATION_PENDING' }) as unknown,
          after_summary: expect.objectContaining({ state: 'AUTH_FAILED' }) as unknown,
        }),
      ]);
      // the same request, asked again with its card still in memory, sends nothing
      expect((await app.providerCalls.advance(followUp)).kind).toBe('RESOLVED');
      expect(fake.scripts.authorize.callCount).toBe(1);
    },
  );

  test('the homeowner enters a card again right away; a late report of the first hold gives a person one item, and only the second hold is charged', async () => {
    const { job, paymentId, followUp } = await untaken();
    const second = await asked(job, 'pm_test_2');
    expect(second.paymentId).not.toBe(paymentId);
    fake.scripts.authorize.script(answer('pi_second', job.price.amountMinor));
    expect((await app.providerCalls.advance(second.followUp)).kind).toBe('APPLIED');

    // Fixora was wrong: the provider holds the first amount too, and says so twice
    expect(await report(job, followUp.operationId)).toMatchObject({
      disposition: 'RECONCILIATION',
    });
    expect(await report(job, followUp.operationId)).toMatchObject({ disposition: 'KEPT' });
    expect((await itemsOf(paymentId)).map((item) => `${item.kind}:${item.status}`)).toEqual([
      'PROVIDER_ANSWER_CONFLICT:OPEN',
      'PROVIDER_NOT_APPLIED:OPEN',
    ]);
    expect(await view(paymentId)).toMatchObject({ state: 'AUTH_FAILED', authorizations: [] });
    expect(await itemsOf(second.paymentId)).toEqual([]);

    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    expect((await appRejection(capture(paymentId))).code).toBe('COMMERCE_INVALID_STATE_TRANSITION');
    fake.scripts.capture.script(answer('ch_second', job.price.amountMinor));
    await app.providerCalls.advance(followUpOf(await capture(second.paymentId)));
    expect((await view(second.paymentId)).state).toBe('CAPTURED');
    expect(fake.scripts.capture.callCount).toBe(1);
  });

  describe('at most two holds that may sit on the card, then staff look', () => {
    /** One more try of this booking, ended by `failure`. */
    const tryAgain = async (job: Job, failure = PROVIDER_UNAVAILABLE) => {
      const attempt = await asked(job);
      fake.scripts.authorize.script(scriptedFailure(failure, 'authorize'));
      await app.providerCalls.advance(attempt.followUp);
      return attempt.paymentId;
    };
    const close = async (paymentId: string) => {
      const [item] = await itemsOf(paymentId);
      await inTx((tx) =>
        app.commands.resolveReconciliationItem(tx, {
          actor: person(STAFF),
          paymentId,
          reconciliationItemId: item?.id,
          reason: 'nothing found at the provider',
          expectedVersion: 1,
        }),
      );
    };
    const enterCard = (job: Job, paymentId: string) =>
      app.paymentEntry.prepare({ actor: person(job.payerUserId), paymentId });
    const authorize = (job: Job, payment: { readonly id: string; readonly version: number }) =>
      inTx((tx) =>
        app.commands.authorizePayment(tx, {
          actor: person(job.payerUserId),
          paymentId: payment.id,
          expectedVersion: payment.version,
          paymentMethodReference: 'pm_test_3',
        }),
      );
    const waits = async (job: Job, payment: { readonly id: string; readonly version: number }) => {
      const sent = fake.scripts.authorize.callCount;
      expect((await appRejection(enterCard(job, payment.id))).code).toBe(
        'COMMERCE_PAYMENT_ENTRY_HELD',
      );
      expect(await appRejection(authorize(job, payment))).toMatchObject({
        code: 'COMMERCE_PRECONDITION_NOT_MET',
        details: { precondition: 'EARLIER_HOLDS_NEED_REVIEW' },
      });
      expect((await view(payment.id)).state).toBe('CREATED');
      expect(fake.scripts.createPaymentEntry.callCount).toBe(0);
      expect(fake.scripts.authorize.callCount).toBe(sent);
    };

    test.each([
      ['the older', 0],
      ['the newer', 1],
    ] as const)(
      'after two, a third card entry and a third hold wait until staff closed both items (%s one first); so does a fourth after a third',
      async (_name, closedFirst) => {
        const { job, paymentId: first } = await untaken();
        const second = await tryAgain(job);
        const third = await newPayment(job);
        await waits(job, third);
        const items = closedFirst === 0 ? [first, second] : [second, first];
        await close(items[0] ?? '');
        await waits(job, third);
        await close(items[1] ?? '');
        const followUp = followUpOf(await authorize(job, third));
        fake.scripts.authorize.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'authorize'));
        await app.providerCalls.advance(followUp);
        const fourth = await newPayment(job);
        await waits(job, fourth);
        await close(third.id);
        expect((await authorize(job, fourth)).outcome).toBe('changed');
      },
    );

    test('an open item about the customer record is not one of them', async () => {
      const { job, paymentId: first } = await untaken();
      const second = await tryAgain(job);
      await close(first);
      await close(second);
      const spare = { paymentId: second, job };
      await inTx((tx) => openCustomerItem(tx, spare, fake.providers.provider));
      expect((await authorize(job, await newPayment(job))).outcome).toBe('changed');
    });

    test('a refused request does not count, and neither does another booking', async () => {
      const { job } = await untaken();
      await tryAgain(job, PROVIDER_REJECTED);
      await tryAgain(job, PROVIDER_REJECTED);
      expect((await authorize(job, await newPayment(job))).outcome).toBe('changed');

      const full = await untaken();
      await tryAgain(full.job);
      await waits(full.job, await newPayment(full.job));
      const other = await firstJob();
      expect((await authorize(other, await newPayment(other))).outcome).toBe('changed');
    });

    test('a declined card and a request that was never sent do not count', async () => {
      const { job } = await untaken();
      const declined = await asked(job);
      fake.scripts.authorize.script(
        succeed({
          status: 'DECLINED' as const,
          providerReference: 'pi_declined',
          amount: null,
          occurredAt: ANSWER_TIME,
        }),
      );
      await app.providerCalls.advance(declined.followUp);
      expect((await view(declined.paymentId)).state).toBe('AUTH_FAILED');
      const unsent = await asked(job);
      await app.jobs.reconcilePayments({
        now: new Date(world.now.getTime() + 11 * 60_000),
        batch: 1000,
      });
      expect((await view(unsent.paymentId)).state).toBe('AUTH_FAILED');
      expect((await authorize(job, await newPayment(job))).outcome).toBe('changed');
    });

    test('a second attempt that was refused does not hide a first one that was not taken', async () => {
      const { job } = await untaken();
      const twice = await asked(job);
      fake.scripts.authorize.script(
        scriptedFailure(PROVIDER_UNAVAILABLE, 'authorize'),
        scriptedFailure(PROVIDER_REJECTED, 'authorize'),
      );
      // the process stopped after the first attempt was recorded and before it was applied
      await callPaymentProvider(
        db(),
        fake.providers,
        {
          operation: 'authorize',
          input: {
            operationId: twice.followUp.operationId,
            customerReference: `cus_${job.payerUserId.slice(0, 8)}`,
            paymentMethodReference: 'pm_test_1',
            amount: job.price,
          },
        },
        { correlationId: 'test', cancellation: NEVER_CANCELLED },
      );
      await app.providerCalls.advance(twice.followUp);
      expect((await view(twice.paymentId)).state).toBe('AUTH_FAILED');
      // G-COM-002-14: sent twice, so the last answer says nothing about the first one; not even a new
      // payment starts until staff closed its item
      expect(await appRejection(newPayment(job))).toMatchObject({
        code: 'COMMERCE_PRECONDITION_NOT_MET',
        details: { precondition: 'EARLIER_REQUEST_UNDECIDED' },
      });
      await close(twice.paymentId);
      // and it counts as the second untaken hold: the item of the first one is still open
      await waits(job, await newPayment(job));
    });

    test('two tries at the same moment cannot both be the second one', async () => {
      const { job } = await untaken();
      const both = await Promise.allSettled([asked(job), asked(job)]);
      expect(both.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
      expect(both.find((one) => one.status === 'rejected')?.reason).toMatchObject({
        code: 'COMMERCE_LIVE_PAYMENT_EXISTS',
      });
    });
  });

  test('a report after a person closed the item still reaches a person', async () => {
    const { job, paymentId, followUp } = await untaken();
    const [item] = await itemsOf(paymentId);
    await inTx((tx) =>
      app.commands.resolveReconciliationItem(tx, {
        actor: person(STAFF),
        paymentId,
        reconciliationItemId: item?.id,
        reason: 'nothing found at the provider',
        expectedVersion: 1,
      }),
    );
    await report(job, followUp.operationId);
    await report(job, followUp.operationId);
    expect((await itemsOf(paymentId)).map((one) => `${one.kind}:${one.status}`)).toEqual([
      'PROVIDER_ANSWER_CONFLICT:OPEN',
      'PROVIDER_NOT_APPLIED:RESOLVED',
    ]);
  });

  test('a report that the first hold was declined agrees that nothing is held: no second item', async () => {
    const { job, paymentId, followUp } = await untaken();
    expect(await report(job, followUp.operationId, 'DECLINED')).toMatchObject({
      disposition: 'KEPT',
    });
    expect(await itemsOf(paymentId)).toHaveLength(1);
  });

  test('an unclear answer stays with a person: the payment does not end and no second one can start', async () => {
    const { job, paymentId, outcome } = await untaken(PROVIDER_OUTCOME_UNKNOWN);
    expect(outcome).toMatchObject({
      reconciliationKind: 'PROVIDER_OUTCOME_UNKNOWN',
      resolved: false,
    });
    expect((await view(paymentId)).state).toBe('AUTHORIZATION_PENDING');
    expect((await appRejection(newPayment(job))).code).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
  });

  test('a report that came before the answer: the provider may know the request, so a person looks first', async () => {
    const job = await firstJob();
    const { paymentId, followUp } = await asked(job);
    expect(await report(job, followUp.operationId)).toMatchObject({ disposition: 'HELD' });
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'authorize'));
    await app.providerCalls.advance(followUp);
    expect((await view(paymentId)).state).toBe('AUTHORIZATION_PENDING');
    expect((await itemsOf(paymentId)).map((item) => item.kind)).toEqual(['PROVIDER_NOT_APPLIED']);
  });

  test('an overlapping attempt that claimed the request again keeps the payment as it is', async () => {
    const job = await firstJob();
    const { paymentId, followUp } = await asked(job);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const slow = registerPaymentProviders({
      gateway: {
        ...fake.gateway,
        provider: fake.gateway.provider,
        authorize: async (input, context) => {
          reached();
          await gate;
          return fake.gateway.authorize(input, context);
        },
      },
      payouts: fake.payouts,
    });
    const send = (providers: typeof slow) =>
      callPaymentProvider(
        db(),
        providers,
        {
          operation: 'authorize',
          input: {
            operationId: followUp.operationId,
            customerReference: `cus_${job.payerUserId.slice(0, 8)}`,
            paymentMethodReference: 'pm_test_1',
            amount: job.price,
          },
        },
        { correlationId: 'test', cancellation: NEVER_CANCELLED },
      );
    // the first attempt was not taken; a second one is on its way when the first is applied
    fake.scripts.authorize.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'authorize'),
      answer('pi_1', job.price.amountMinor),
    );
    const first = await send(fake.providers);
    if (first.kind !== 'RESULT') throw new Error('no result');
    const again = send(slow);
    await inFlight;
    const runtime = runtimeFor(db(), world, fake.providers);
    await inTx(async (tx) => {
      const intent = await runtime.intents.lockIntent(tx, followUp.operationId);
      if (intent === undefined) throw new Error('no intent');
      await applyResult(runtime, tx, intent, first.result, undefined, {
        actor: { type: 'system', id: ANSWER_ACTOR },
        canResend: true,
      });
    });
    expect((await view(paymentId)).state).toBe('AUTHORIZATION_PENDING');
    release();
    await again;
    // the second attempt's hold is applied, not lost
    expect((await app.providerCalls.advance(followUp)).kind).toBe('APPLIED');
    expect((await view(paymentId)).state).toBe('AUTHORIZED');
  });

  test('a declined report after the provider did not take the hold is known by the call it joined, and ends the payment', async () => {
    const job = await firstJob();
    const { paymentId, followUp } = await asked(job);
    const runtime = runtimeFor(db(), world, fake.providers);
    const reported = () =>
      inTx((tx) => runtime.providerEvents.hasReportOfCall(tx, followUp.operationId));
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'authorize'));
    await callPaymentProvider(
      db(),
      fake.providers,
      {
        operation: 'authorize',
        input: {
          operationId: followUp.operationId,
          customerReference: `cus_${job.payerUserId.slice(0, 8)}`,
          paymentMethodReference: 'pm_test_1',
          amount: job.price,
        },
      },
      { correlationId: 'test', cancellation: NEVER_CANCELLED },
    );
    expect(await reported()).toBe(false);
    await report(job, followUp.operationId, 'DECLINED');
    expect(
      await rows(
        'SELECT ask_operation_id, echoed_operation_id FROM commerce.provider_event_facts WHERE ask_operation_id = $1',
        [followUp.operationId],
      ),
    ).toEqual([{ ask_operation_id: followUp.operationId, echoed_operation_id: null }]);
    expect(await reported()).toBe(true);
    expect((await view(paymentId)).state).toBe('AUTH_FAILED');
  });

  test('the rule is about a hold only: repeated reports of a charge that was not taken stay with the item of the charge', async () => {
    const job = await firstJob();
    const { paymentId, followUp } = await asked(job);
    fake.scripts.authorize.script(answer('pi_1', job.price.amountMinor));
    await app.providerCalls.advance(followUp);
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    const asking = followUpOf(await capture(paymentId));
    fake.scripts.capture.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'capture'));
    await app.providerCalls.advance(asking);
    expect((await itemsOf(paymentId)).map((item) => item.kind)).toEqual(['PROVIDER_NOT_APPLIED']);
    const [untakenItem] = await itemsOf(paymentId);
    const charged = async () => {
      const verified = await verifiedPaymentWebhook(
        `evt_${randomUUID()}`,
        paymentWebhookData({
          subject: 'CAPTURE',
          outcome: 'CONFIRMED',
          providerReference: 'ch_1',
          amount: job.price,
          operationId: asking.operationId,
          occurredAt: ANSWER_TIME,
        }),
      );
      return inTx(async (tx) =>
        app.providerWebhooks.record(
          tx,
          await readPaymentWebhook(tx, verified, fake.providers.provider),
        ),
      );
    };
    // the first report contradicts the charge's own answer, as for every call
    expect(await charged()).toMatchObject({ disposition: 'RECONCILIATION' });
    expect(await charged()).toMatchObject({
      disposition: 'KEPT',
      reconciliationItemId: untakenItem?.id,
    });
    expect(await itemsOf(paymentId)).toHaveLength(2);
  });

  test('a request that already has an item about something unclear: a person looks first', async () => {
    const job = await firstJob();
    const { paymentId, followUp } = await asked(job);
    const runtime = runtimeFor(db(), world, fake.providers);
    await inTx(async (tx) => {
      const item = await runtime.reconciliation.createReconciliationItem(tx, {
        kind: 'PROVIDER_OUTCOME_UNKNOWN',
        paymentId,
        difference: usd(0n),
        detectedAt: world.now,
      });
      await runtime.intents.linkReconciliationItem(tx, followUp.operationId, item.id);
    });
    fake.scripts.authorize.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'authorize'));
    await app.providerCalls.advance(followUp);
    expect((await view(paymentId)).state).toBe('AUTHORIZATION_PENDING');
    expect(await itemsOf(paymentId)).toHaveLength(1);
  });

  test('never sent, the race: a send that starts at the same moment as the sweep wins, and its hold is applied', async () => {
    const job = await firstJob();
    const { paymentId, followUp } = await asked(job);
    const runtime = runtimeFor(db(), world, fake.providers);
    fake.scripts.authorize.script(answer('pi_1', job.price.amountMinor));
    const open = intentStillOpen((tx) => runtime.intents.lockIntent(tx, followUp.operationId));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const claiming = new Promise<void>((resolve) => {
      reached = resolve;
    });
    // the claim holds the request's lock and is not committed yet
    const sending = callPaymentProvider(
      db(),
      fake.providers,
      {
        operation: 'authorize',
        input: {
          operationId: followUp.operationId,
          customerReference: `cus_${job.payerUserId.slice(0, 8)}`,
          paymentMethodReference: 'pm_test_1',
          amount: job.price,
        },
      },
      { correlationId: 'test', cancellation: NEVER_CANCELLED },
      {
        beforeSend: async (tx) => {
          await open(tx);
          reached();
          await gate;
        },
      },
    );
    await claiming;
    const sweeping = app.jobs.reconcilePayments({
      now: new Date(world.now.getTime() + 11 * 60_000),
      batch: 1000,
    });
    // the sweep found no call recorded, and now waits for the lock
    await vi.waitFor(async () => {
      expect(
        await rows(
          "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%provider_call_intents%' AND datname = current_database()",
        ),
      ).toHaveLength(1);
    });
    release();
    await sending;
    await sweeping;
    expect((await view(paymentId)).state).toBe('AUTHORIZATION_PENDING');
    expect((await app.providerCalls.advance(followUp)).kind).toBe('APPLIED');
    expect((await view(paymentId)).state).toBe('AUTHORIZED');
    expect(fake.scripts.authorize.callCount).toBe(1);
  });

  test('a raise the provider did not take changes nothing: the first hold stands', async () => {
    const job = await firstJob();
    const { paymentId, followUp } = await asked(job);
    fake.scripts.authorize.script(answer('pi_1', job.price.amountMinor));
    await app.providerCalls.advance(followUp);
    approveChange(world, job, usd(job.price.amountMinor + 5_000n));
    const { version } = await view(paymentId);
    fake.scripts.adjustAuthorization.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'adjustAuthorization'),
    );
    const raised = await inTx((tx) =>
      app.commands.adjustAuthorization(tx, {
        actor: person(job.payerUserId),
        paymentId,
        expectedVersion: version,
      }),
    );
    await app.providerCalls.advance(followUpOf(raised));
    expect((await view(paymentId)).state).toBe('AUTHORIZED');
  });

  test('a request that was never sent: the sweep ends the payment, and the first attempt can no longer send it', async () => {
    const job = await firstJob();
    const { paymentId, followUp } = await asked(job);
    const later = new Date(world.now.getTime() + 11 * 60_000);
    // other tests' rows share the database; a large batch reaches this one
    await app.jobs.reconcilePayments({ now: later, batch: 1000 });
    expect((await view(paymentId)).state).toBe('AUTH_FAILED');
    expect((await itemsOf(paymentId)).map((item) => item.kind)).toEqual(['PROVIDER_CALL_NOT_SENT']);
    expect((await app.providerCalls.advance(followUp)).kind).toBe('RESOLVED');
    // nor can one that was prepared before the sweep and claims only now
    const runtime = runtimeFor(db(), world, fake.providers);
    await expect(
      callPaymentProvider(
        db(),
        fake.providers,
        {
          operation: 'authorize',
          input: {
            operationId: followUp.operationId,
            customerReference: `cus_${job.payerUserId.slice(0, 8)}`,
            paymentMethodReference: 'pm_test_1',
            amount: job.price,
          },
        },
        { correlationId: 'test', cancellation: NEVER_CANCELLED },
        {
          beforeSend: intentStillOpen((tx) => runtime.intents.lockIntent(tx, followUp.operationId)),
        },
      ),
    ).rejects.toBeInstanceOf(SendWithheld);
    expect(fake.scripts.authorize.callCount).toBe(0);
    expect(events().filter((type) => type === 'payment_authorization_failed')).toEqual([]);
    // the homeowner starts again
    expect((await newPayment(job)).state).toBe('CREATED');
  });
});
