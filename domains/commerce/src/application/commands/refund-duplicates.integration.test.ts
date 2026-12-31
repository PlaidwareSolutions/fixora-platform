import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import {
  latestClosedCallRead,
  readPaymentWebhook,
  registerPaymentProviders,
  settleCallFromWebhook,
} from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  keepTestClosedCallRead,
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { FollowUp } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import {
  closeAlert,
  type Job,
  type World,
  STAFF,
  TEST_FEE_BPS,
  clockWasAhead,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
  seenUnpaid,
  type TestApplication as CommerceApplication,
} from './application.test-support.js';

/**
 * The homeowner gets a refund once, on a real PostgreSQL with the scripted provider. A first refund ended
 * without a result and a second one was asked for on that word. Then something says that the first may
 * have been paid, and a person closes what asked for them. The second one is not sent, whatever the first
 * was, whatever said so, and in every order. Test amounts and test references only.
 */
const ANSWERED = new Date('2026-11-27T09:59:58.000Z');
const REPORTED = new Date('2026-11-27T09:59:59.000Z');
const OTHER_STAFF = randomUUID();
const ROUNDS = 12;
const FIFTY = usd(5_000n);

const answer = (
  status: 'SUCCEEDED' | 'DECLINED' | 'PENDING',
  reference: string | null,
  amount: Money | null,
) => succeed({ status, providerReference: reference, amount, occurredAt: ANSWERED });

const newReference = (): string => `re_${randomUUID().slice(0, 12)}`;

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface Paid {
  readonly job: Job;
  readonly paymentId: string;
}
interface Asked extends Paid {
  readonly refundId: string;
  readonly ask: FollowUp;
}

describe('one refund, not two: news about the first one while a second one waits', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;

  beforeEach(() => {
    world = newWorld();
    fake = createScriptedPaymentProvider();
    app = composeFor(db(), world, fake.providers);
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
  });

  const rows = async <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx: Transaction) => (await tx.query(sql, params as never)).rows as R[]);
  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const refundsOf = (paymentId: string) =>
    rows<{ id: string; status: string; amount: string; replaces: string | null }>(
      `SELECT id, status, amount_minor::text AS amount, replaces_refund_id AS replaces
         FROM commerce.refunds WHERE payment_id = $1 ORDER BY created_at, id`,
      [paymentId],
    );
  const statusOf = async (paymentId: string, refundId: string) =>
    (await refundsOf(paymentId)).find((r) => r.id === refundId)?.status;
  const kindsOf = async (paymentId: string) =>
    (await paymentOf(paymentId)).reconciliation_items.map((i) => `${i.kind}:${i.status}`).sort();

  /** A captured payment of 125.50. */
  async function captured(): Promise<Paid> {
    const job = seedJob(world);
    const hold = `pi_${randomUUID().slice(0, 12)}`;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    fake.scripts.authorize.script(answer('SUCCEEDED', hold, job.price));
    const held = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    await app.providerCalls.advance(followUpOf(held));
    fake.scripts.capture.script(answer('SUCCEEDED', `ch_${randomUUID().slice(0, 12)}`, job.price));
    const { version } = await paymentOf(payment.id);
    const charged = await inTx((tx) =>
      app.commands.capturePayment(tx, {
        actor: person(STAFF),
        paymentId: payment.id,
        expectedVersion: version,
        reason: 'the work is done',
      }),
    );
    expect(await app.providerCalls.advance(followUpOf(charged))).toMatchObject({ kind: 'APPLIED' });
    return { job, paymentId: payment.id };
  }

  async function askRefund(
    paid: Paid,
    amount: Money = FIFTY,
    earlier: 'CHECKED' | 'NOT_CHECKED' = 'CHECKED',
  ): Promise<Asked> {
    const { version } = await paymentOf(paid.paymentId);
    if (earlier === 'CHECKED') await inTx((tx) => seenUnpaid(tx, paid.paymentId));
    const asked = await inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(STAFF),
        paymentId: paid.paymentId,
        expectedVersion: version,
        amount: { amount_minor: Number(amount.amountMinor), currency: 'USD' },
        reason: 'part of the work was not done',
      }),
    );
    return { ...paid, refundId: String(asked.data.refund_id), ask: followUpOf(asked) };
  }

  async function decline(asked: Asked, reference: string | null = null): Promise<Asked> {
    fake.scripts.refund.script(answer('DECLINED', reference, null));
    expect(await app.providerCalls.advance(asked.ask)).toMatchObject({
      reconciliationKind: 'PROVIDER_DECLINED',
      resolved: true,
    });
    return asked;
  }

  async function report(
    of: Asked,
    outcome: 'CONFIRMED' | 'DECLINED' | 'UNCLEAR',
    input: {
      readonly operationId?: string;
      readonly beforeCommit?: () => Promise<void>;
      readonly reference?: string;
      /** The report's own step after its commit: it settles the call that has not answered. */
      readonly settles?: true;
      /** The report names only this provider object, and no operation of Fixora. */
      readonly onlyReference?: string;
      readonly amount?: Money;
    } = {},
  ) {
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject: 'REFUND',
        // "paid" with no amount: it cannot be compared with what was asked
        outcome: outcome === 'UNCLEAR' ? 'CONFIRMED' : outcome,
        providerReference: input.onlyReference ?? input.reference ?? newReference(),
        amount: outcome === 'UNCLEAR' ? null : (input.amount ?? FIFTY),
        occurredAt: REPORTED,
        ...(input.onlyReference === undefined
          ? { operationId: input.operationId ?? of.ask.operationId }
          : {}),
      }),
    );
    const { recorded, delivery } = await inTx(async (tx) => {
      // the sweep joins a report only through its receipt
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      const received = await readPaymentWebhook(tx, verified, fake.providers.provider);
      const written = await app.providerWebhooks.record(tx, received);
      await input.beforeCommit?.();
      return { recorded: written, delivery: received };
    });
    if (input.settles) expect(await settleCallFromWebhook(db(), delivery)).toBe('SETTLED');
    return recorded;
  }

  async function closeItems(paymentId: string, actor = STAFF): Promise<void> {
    for (const item of (await paymentOf(paymentId)).reconciliation_items) {
      if (item.status !== 'OPEN') continue;
      await inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(actor),
          paymentId,
          reconciliationItemId: item.id,
          reason: 'looked at it',
          expectedVersion: item.version,
        }),
      );
    }
  }

  const sweep = () =>
    app.jobs.reconcileProviderFacts({
      // past the time in which a report normally joins its call
      now: new Date(world.now.getTime() + 7_200_000),
      factBatch: 1000,
    });
  /** A person looks at everything the first refund left open, the reports that match nothing included. */
  async function lookedAt(of: Asked): Promise<void> {
    await sweep();
    await closeItems(of.paymentId);
    const unmatched = await rows<{ id: string; version: number }>(
      `SELECT DISTINCT i.id, i.version FROM commerce.reconciliation_items i
         JOIN commerce.provider_event_fact_sweeps s ON s.reconciliation_item_id = i.id
         JOIN commerce.provider_event_facts f ON f.provider_event_id = s.provider_event_id
        WHERE i.payment_id IS NULL AND i.status = 'OPEN' AND f.echoed_operation_id = $1`,
      [of.ask.operationId],
    );
    for (const { id, version } of unmatched) {
      await inTx((tx) =>
        closeAlert(app, tx, {
          actor: person(OTHER_STAFF),
          reconciliationItemId: id,
          reason: 'looked at it',
          expectedVersion: version,
        }),
      );
    }
  }
  const calls = () => fake.scripts.refund.callCount;
  const PRECONDITION = (name: string) => ({ details: { precondition: name } });
  const NOT_SENT = { reconciliationKind: 'PROVIDER_CALL_NOT_SENT', resolved: true };
  const TEN = usd(1_000n);

  type Gateway = typeof fake.providers.gateway;
  /** The provider has worked on this one call, and its answer comes only at `answerNow`. */
  async function answeredLate<T>(
    method: 'refund' | 'getPaymentStatus',
    work: (slow: CommerceApplication) => Promise<T>,
  ) {
    const started = deferred();
    const gate = deferred();
    const { gateway, payouts } = fake.providers;
    const wait = async () => {
      started.resolve();
      await gate.promise;
    };
    const late: Partial<Gateway> =
      method === 'refund'
        ? {
            refund: async (...args) => {
              const answered = await gateway.refund(...args);
              await wait();
              return answered;
            },
          }
        : {
            getPaymentStatus: async (...args) => {
              const answered = await gateway.getPaymentStatus(...args);
              await wait();
              return answered;
            },
          };
    const slow = registerPaymentProviders({
      gateway: Object.freeze({ ...gateway, ...late }),
      payouts,
    });
    const working = work(composeFor(db(), world, slow));
    await started.promise;
    return {
      answerNow: async () => {
        gate.resolve();
        return working;
      },
    };
  }

  /** How the first refund ended. Each one leaves staff free to ask for another. */
  const ENDED = {
    declined: (asked: Asked) => decline(asked),
    'not taken': async (asked: Asked) => {
      fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
      expect(await app.providerCalls.advance(asked.ask)).toMatchObject({
        reconciliationKind: 'PROVIDER_NOT_APPLIED',
      });
      return asked;
    },
    'never sent': async (asked: Asked) => {
      const itemId = randomUUID();
      await rows(
        `INSERT INTO commerce.reconciliation_items
           (id, kind, payment_id, currency, difference_minor, detected_at)
         VALUES ($1, 'WORK_ORDER_NOT_CHARGEABLE', $2, 'USD', 0, $3)`,
        [itemId, asked.paymentId, world.now],
      );
      await rows(
        `UPDATE commerce.provider_call_intents
            SET resolution = 'RECONCILIATION', resolved_at = $3, reconciliation_item_id = $2
          WHERE operation_id = $1`,
        [asked.ask.operationId, itemId, world.now],
      );
      return asked;
    },
  } as const;
  type Ended = keyof typeof ENDED;
  const EVERY = Object.keys(ENDED) as Ended[];

  /** The first refund has ended, and a second one is recorded and waits to be sent. */
  async function waiting(ended: Ended = 'declined', amount: Money = FIFTY) {
    const first = await ENDED[ended](await askRefund(await captured()));
    const second = await askRefund(first, amount);
    return { first, second, before: calls() };
  }
  async function notSent(second: Asked, before: number) {
    expect(await app.providerCalls.advance(second.ask)).toMatchObject(NOT_SENT);
    // nor later, once a person closed the item that says so
    await closeItems(second.paymentId, OTHER_STAFF);
    expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'RESOLVED' });
    expect(calls()).toBe(before);
    expect(await statusOf(second.paymentId, second.refundId)).toBe('REQUESTED');
  }

  describe.each(EVERY)('the first one was %s', (ended) => {
    test.each([
      ['the same amount', FIFTY],
      ['a part of it', TEN],
    ])(
      'reported as paid, the alert closed: the second one, %s, is not sent',
      async (_n, amount) => {
        const { first, second, before } = await waiting(ended, amount);
        await report(first, 'CONFIRMED');
        await lookedAt(first);
        await notSent(second, before);
      },
    );

    test('tried in between: it waits, and is not sent once the alert is closed', async () => {
      const { first, second, before } = await waiting(ended);
      await report(first, 'CONFIRMED');
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'WAITING' });
      await sweep();
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'WAITING' });
      await lookedAt(first);
      await notSent(second, before);
    });

    test('a report that says nothing clear, the alert closed: the second one is not sent', async () => {
      const { first, second, before } = await waiting(ended);
      await report(first, 'UNCLEAR');
      await lookedAt(first);
      await notSent(second, before);
    });

    test('a report that it was declined changes nothing: the second one is sent', async () => {
      const { first, second, before } = await waiting(ended);
      await report(first, 'DECLINED');
      await lookedAt(first);
      fake.scripts.refund.script(answer('SUCCEEDED', newReference(), FIFTY));
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'APPLIED' });
      expect(calls()).toBe(before + 1);
    });

    test('a refund asked for after the alert was closed is sent: staff knew the news', async () => {
      const { first, second, before } = await waiting(ended);
      await report(first, 'CONFIRMED');
      expect(await appRejection(askRefund(first, TEN))).toMatchObject({
        code: 'COMMERCE_PRECONDITION_NOT_MET',
      });
      await lookedAt(first);
      await notSent(second, before);
      const third = await askRefund(first, TEN);
      fake.scripts.refund.script(answer('SUCCEEDED', newReference(), TEN));
      expect(await app.providerCalls.advance(third.ask)).toMatchObject({ kind: 'APPLIED' });
      expect(calls()).toBe(before + 1);
    });
  });

  test('G-COM-005-39: the clock is set back before the alert is closed: the second one is still not sent', async () => {
    const { first, second, before } = await waiting();
    await inTx((tx) => clockWasAhead(tx, first.paymentId));
    await report(first, 'CONFIRMED');
    await lookedAt(first);
    await notSent(second, before);
  });

  test('a report that no sweep looked at yet: no second refund is asked for, and one that waits stays', async () => {
    const early = await askRefund(await captured());
    // ahead of the call's own answer: it joins no call yet
    expect(await report(early, 'CONFIRMED')).toMatchObject({ disposition: 'HELD' });
    await decline(early);
    expect(await appRejection(askRefund(early, TEN))).toMatchObject(
      PRECONDITION('EARLIER_REQUEST_UNDECIDED'),
    );
    await sweep();
    expect(await appRejection(askRefund(early, TEN))).toMatchObject(
      PRECONDITION('EARLIER_ANSWER_IN_CONFLICT'),
    );
    await closeItems(early.paymentId);
    await expect(askRefund(early, TEN)).resolves.toBeDefined();
  });

  test('the provider\u2019s record shows the first one paid and a person records it: the second one is not sent', async () => {
    const reference = newReference();
    const first = await decline(await askRefund(await captured()), reference);
    const second = await askRefund(first, TEN);
    const before = calls();
    const reconcile = async (action: 'READ' | 'CONFIRM', readId?: string) => {
      const { version } = await paymentOf(first.paymentId);
      return inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(OTHER_STAFF),
          paymentId: first.paymentId,
          operationId: first.ask.operationId,
          action,
          reason: 'looked at the provider',
          expectedVersion: version,
          ...(readId === undefined ? {} : { providerReadId: readId }),
        }),
      );
    };
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'REFUND',
        status: 'SUCCEEDED',
        providerReference: reference,
        amount: FIFTY,
        occurredAt: REPORTED,
      }),
    );
    await app.providerCalls.advance(followUpOf(await reconcile('READ')), {
      resolverUserId: OTHER_STAFF,
    });
    const read = await inTx((tx) => latestClosedCallRead(tx, first.ask.operationId));
    await reconcile('CONFIRM', String(read?.id));
    expect(await statusOf(first.paymentId, first.refundId)).toBe('COMPLETED');
    await notSent(second, before);
  });

  test.each([
    ['paid, for another amount', 'SUCCEEDED', usd(4_000n)],
    ['paid, and names no amount', 'SUCCEEDED', null],
  ] as const)(
    'the provider\u2019s record shows the first one %s: the second one waits, and is not sent once the record is clear',
    async (_name, status, amount) => {
      const reference = newReference();
      const first = await decline(await askRefund(await captured()), reference);
      const second = await askRefund(first, TEN);
      const before = calls();
      const read = async (shown: typeof status | 'DECLINED') => {
        const { version } = await paymentOf(first.paymentId);
        const asked = await inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(OTHER_STAFF),
            paymentId: first.paymentId,
            operationId: first.ask.operationId,
            action: 'READ',
            reason: 'looked at the provider',
            expectedVersion: version,
          }),
        );
        fake.scripts.getPaymentStatus.script(
          succeed({
            found: true,
            subject: 'REFUND',
            status: shown,
            providerReference: reference,
            amount: shown === 'DECLINED' ? null : amount,
            occurredAt: REPORTED,
          }),
        );
        return app.providerCalls.advance(followUpOf(asked), { resolverUserId: OTHER_STAFF });
      };
      await read(status);
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'WAITING' });
      // an answer without its amount cannot be read, so nothing in it waits to be recorded
      if (amount !== null) {
        expect(await appRejection(closeItems(first.paymentId))).toMatchObject({
          details: { reason: 'CONFIRMATION_WAITING' },
        });
        await read('DECLINED');
      }
      await closeItems(first.paymentId);
      await notSent(second, before);
    },
  );

  test('the first one was recorded as paid, then reported for another amount, the alert closed: the second one is not sent', async () => {
    const first = await askRefund(await captured());
    const reference = newReference();
    fake.scripts.refund.script(answer('SUCCEEDED', reference, FIFTY));
    expect(await app.providerCalls.advance(first.ask)).toMatchObject({ kind: 'APPLIED' });
    const second = await askRefund(first, TEN);
    const before = calls();
    await report(first, 'CONFIRMED', { reference, amount: usd(6_000n) });
    expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'WAITING' });
    await lookedAt(first);
    await notSent(second, before);
  });

  test('the first one was recorded as paid, and the same is reported again: the second one is sent', async () => {
    const first = await askRefund(await captured());
    const reference = newReference();
    fake.scripts.refund.script(answer('SUCCEEDED', reference, FIFTY));
    await app.providerCalls.advance(first.ask);
    const second = await askRefund(first, TEN);
    await report(first, 'CONFIRMED', { reference });
    fake.scripts.refund.script(answer('SUCCEEDED', newReference(), TEN));
    expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'APPLIED' });
  });

  test('a refund closed instead of sent leaves a record: who, why, and because of which other one', async () => {
    const { first, second, before } = await waiting();
    await report(first, 'CONFIRMED');
    await lookedAt(first);
    await notSent(second, before);
    const audited = (
      await readAuditEvents(db(), { actorId: COMMERCE_SYSTEM_ACTORS['commerce.provider-answer'] })
    ).filter(
      (row) => row.resource_id === first.paymentId && row.action === 'payment.refund.not-sent',
    );
    expect(audited).toMatchObject([
      {
        actor_type: 'system',
        after_summary: {
          operation_id: second.ask.operationId,
          refund_id: second.refundId,
          reason_code: 'NEWS_SINCE_ASKED',
          about_operation_id: first.ask.operationId,
        },
      },
    ]);
  });

  /**
   * A read of the provider's record that proves nothing about a declined refund which was sent again. The
   * homeowner never gets the money twice, and always gets what is still owed. 125.50 were charged.
   */
  describe('a read that proves nothing', () => {
    const MOST = usd(12_000n);
    const SIXTY = usd(6_000n);

    async function look(
      of: Asked,
      shown: 'PAID' | 'PAID_OTHERWISE' | 'PENDING' | 'DECLINED' | 'UNREADABLE' | 'UNAVAILABLE',
      reference: string,
      amount: Money,
      through: CommerceApplication = app,
    ) {
      const { version } = await paymentOf(of.paymentId);
      const asked = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.paymentId,
          operationId: of.ask.operationId,
          action: 'READ',
          reason: 'looked at the provider',
          expectedVersion: version,
        }),
      );
      const failed = {
        UNREADABLE: PROVIDER_INVALID_RESPONSE,
        UNAVAILABLE: PROVIDER_UNAVAILABLE,
      } as const;
      fake.scripts.getPaymentStatus.script(
        shown === 'UNREADABLE' || shown === 'UNAVAILABLE'
          ? scriptedFailure(failed[shown], 'getPaymentStatus')
          : succeed({
              found: true,
              subject: 'REFUND',
              status: shown === 'PAID' || shown === 'PAID_OTHERWISE' ? 'SUCCEEDED' : shown,
              providerReference: reference,
              amount: shown === 'PAID_OTHERWISE' ? usd(amount.amountMinor - 100n) : amount,
              occurredAt: REPORTED,
            }),
      );
      return through.providerCalls.advance(followUpOf(asked), { resolverUserId: OTHER_STAFF });
    }

    /** A declined refund, sent again as a new one that waits. */
    async function sentAgain(amount: Money, answered?: null) {
      const reference = newReference();
      const first = await decline(
        await askRefund(await captured(), amount),
        answered === null ? null : reference,
      );
      const { version } = await paymentOf(first.paymentId);
      await inTx((tx) => seenUnpaid(tx, first.paymentId));
      const again = await inTx((tx) =>
        app.commands.retryDeclinedRefund(tx, {
          actor: person(STAFF),
          paymentId: first.paymentId,
          refundId: first.refundId,
          expectedVersion: version,
          reason: 'the account works again',
        }),
      );
      const second = { ...first, refundId: String(again.data.refund_id), ask: followUpOf(again) };
      return {
        first,
        second,
        reference,
        read: (shown: Parameters<typeof look>[1], through = app) =>
          look(first, shown, reference, amount, through),
      };
    }
    const paid = async (of: Asked, amount: Money) => {
      fake.scripts.refund.script(answer('SUCCEEDED', newReference(), amount));
      expect(await app.providerCalls.advance(of.ask)).toMatchObject({ kind: 'APPLIED' });
    };
    /** What is still owed can be asked for, and it is sent. */
    const owed = async (of: Asked, amount: Money) => paid(await askRefund(of, amount), amount);

    test('not readable, the replacement waiting: it is not sent, and the full amount can be asked for again', async () => {
      const { first, second, read } = await sentAgain(MOST);
      const before = calls();
      expect(await read('UNREADABLE')).toMatchObject({
        reconciliationKind: 'PROVIDER_ANSWER_CONFLICT',
      });
      expect(await statusOf(first.paymentId, first.refundId)).toBe('FAILED');
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'WAITING' });
      await closeItems(first.paymentId);
      await notSent(second, before);
      await owed(first, MOST);
      expect(await appRejection(askRefund(first, TEN))).toMatchObject(TOO_MUCH);
    });

    test('not readable, the replacement paid: another refund waits for the alert, and is then sent', async () => {
      const { first, second, read } = await sentAgain(FIFTY);
      await paid(second, FIFTY);
      await read('UNREADABLE');
      expect(await appRejection(askRefund(first, SIXTY))).toMatchObject(
        PRECONDITION('EARLIER_ANSWER_IN_CONFLICT'),
      );
      await closeItems(first.paymentId);
      await owed(first, SIXTY);
    });

    const UNSETTLED = {
      details: {
        precondition: expect.stringMatching(
          /^EARLIER_(ANSWER_IN_CONFLICT|REQUEST_UNDECIDED)$/,
        ) as string,
      },
    };
    const TOO_MUCH = { details: { rule: 'REFUND_EXCEEDS_REFUNDABLE' } };
    const WAITS = { details: { reason: 'CONFIRMATION_WAITING' } };

    test.each(['waiting', 'paid'] as const)(
      'still pending, the replacement %s: the alert stays until the record is clear',
      async (replacement) => {
        const amount = replacement === 'paid' ? FIFTY : MOST;
        const { first, second, read } = await sentAgain(amount);
        if (replacement === 'paid') await paid(second, amount);
        const before = calls();
        expect(await read('PENDING')).toMatchObject({
          reconciliationKind: 'CONFIRMATION_REQUIRED',
        });
        // a second look opens no second alert, and an answer that says nothing changes nothing
        for (const shown of ['PENDING', 'UNAVAILABLE'] as const) await read(shown);
        expect(
          (await kindsOf(first.paymentId)).filter((k) => k === 'CONFIRMATION_REQUIRED:OPEN'),
        ).toHaveLength(1);
        expect(await appRejection(closeItems(first.paymentId))).toMatchObject(WAITS);
        expect(await appRejection(askRefund(first, usd(100n)))).toMatchObject(
          PRECONDITION('EARLIER_REQUEST_UNDECIDED'),
        );
        if (replacement === 'waiting') {
          expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'WAITING' });
        }
        expect(calls()).toBe(before);
        await read('DECLINED');
        await closeItems(first.paymentId);
        if (replacement === 'waiting') await notSent(second, before);
        await owed(first, replacement === 'waiting' ? MOST : SIXTY);
      },
    );

    test('still pending, then paid: recorded, and the replacement is not sent', async () => {
      const { first, second, read } = await sentAgain(MOST);
      const before = calls();
      await read('PENDING');
      await read('PAID');
      expect(await appRejection(closeItems(first.paymentId))).toMatchObject(WAITS);
      const shown = await inTx((tx) => latestClosedCallRead(tx, first.ask.operationId));
      const { version } = await paymentOf(first.paymentId);
      await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(OTHER_STAFF),
          paymentId: first.paymentId,
          operationId: first.ask.operationId,
          action: 'CONFIRM',
          reason: 'looked at the provider',
          expectedVersion: version,
          providerReadId: shown?.id,
        }),
      );
      expect(await statusOf(first.paymentId, first.refundId)).toBe('COMPLETED');
      expect(await app.providerCalls.advance(second.ask)).toMatchObject(NOT_SENT);
      expect(calls()).toBe(before);
    });

    test('pending again after a clear answer: the alert that is still open stays', async () => {
      const { first, read } = await sentAgain(FIFTY);
      for (const shown of ['PENDING', 'DECLINED', 'PENDING'] as const) await read(shown);
      expect(await appRejection(closeItems(first.paymentId))).toMatchObject(WAITS);
    });

    test('pending, and then paid for another amount: a new alert says so and stays, and nothing more goes out until the record is clear', async () => {
      const { first, second, read } = await sentAgain(FIFTY);
      await paid(second, FIFTY);
      await read('PENDING');
      expect(await read('PAID_OTHERWISE')).toMatchObject({
        reconciliationKind: 'PROVIDER_ANSWER_CONFLICT',
      });
      expect((await kindsOf(first.paymentId)).filter((k) => k.endsWith(':OPEN'))).toEqual([
        'CONFIRMATION_REQUIRED:OPEN',
        'PROVIDER_ANSWER_CONFLICT:OPEN',
      ]);
      // the first one counts now: 50 and 50 of 125.50
      expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
      expect(await appRejection(closeItems(first.paymentId))).toMatchObject(WAITS);
      // which of its alerts a person could close first decides the word, never whether it is refused
      expect(await appRejection(askRefund(first, usd(2_000n)))).toMatchObject(UNSETTLED);
      await read('DECLINED');
      await closeItems(first.paymentId);
      await owed(first, usd(7_500n));
    });

    test.each(['UNREADABLE', 'UNAVAILABLE'] as const)(
      'pending, and then %s: the refund may still be paid, so its alert stays',
      async (shown) => {
        const { first, read } = await sentAgain(FIFTY);
        await read('PENDING');
        await read(shown);
        expect(await appRejection(closeItems(first.paymentId))).toMatchObject(WAITS);
      },
    );

    test('pending, and then another refund shown as paid for another amount: the first may still be paid', async () => {
      const { first } = await sentAgain(FIFTY, null);
      await look(first, 'PENDING', newReference(), FIFTY);
      await look(first, 'PAID_OTHERWISE', newReference(), FIFTY);
      expect(await appRejection(closeItems(first.paymentId))).toMatchObject(WAITS);
    });

    test.each([
      ['paid for another amount', ['PAID_OTHERWISE']],
      ['not readable, and then as paid', ['UNREADABLE', 'PAID']],
    ] as const)(
      'its own answer named no refund, shown as %s, and later as not paid: what is owed can be asked for',
      async (_name, shown) => {
        const { first, second } = await sentAgain(MOST, null);
        const reference = newReference();
        const before = calls();
        for (const each of shown) await look(first, each, reference, MOST);
        expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
        await look(first, 'DECLINED', reference, MOST);
        expect(await statusOf(first.paymentId, first.refundId)).toBe('FAILED');
        await closeItems(first.paymentId);
        await notSent(second, before);
        await owed(first, MOST);
      },
    );

    test('pending while an alert about two answers is open: it gets an alert of its own', async () => {
      const { first, read } = await sentAgain(FIFTY);
      await read('UNREADABLE');
      await read('PENDING');
      expect(await kindsOf(first.paymentId)).toEqual([
        'CONFIRMATION_REQUIRED:OPEN',
        'PROVIDER_ANSWER_CONFLICT:OPEN',
        'PROVIDER_DECLINED:RESOLVED',
      ]);
    });

    test('a refund the provider did not take, shown as still pending: nothing else is refunded', async () => {
      const first = await ENDED['not taken'](await askRefund(await captured()));
      const reference = newReference();
      await look(first, 'PENDING', reference, FIFTY);
      expect(await appRejection(closeItems(first.paymentId))).toMatchObject(WAITS);
      expect(await appRejection(askRefund(first, TEN))).toMatchObject(
        PRECONDITION('EARLIER_REQUEST_UNDECIDED'),
      );
      await look(first, 'DECLINED', reference, FIFTY);
      await closeItems(first.paymentId);
      await owed(first, MOST);
    });

    test.each([
      ['at once', ['PAID_OTHERWISE']],
      ['after it was shown as pending', ['PENDING', 'PAID_OTHERWISE']],
    ] as const)(
      'a refund the provider did not take, shown %s as paid for another amount: nothing else is refunded and its alert stays, until it is shown as not paid',
      async (_name, shown) => {
        const first = await ENDED['not taken'](await askRefund(await captured()));
        const reference = newReference();
        const before = calls();
        for (const each of shown) await look(first, each, reference, FIFTY);
        expect(await appRejection(closeItems(first.paymentId))).toMatchObject(WAITS);
        expect(await appRejection(askRefund(first, MOST))).toMatchObject(TOO_MUCH);
        expect(await appRejection(askRefund(first, TEN))).toMatchObject(UNSETTLED);
        expect(calls()).toBe(before);
        await look(first, 'DECLINED', reference, FIFTY);
        await closeItems(first.paymentId);
        await owed(first, MOST);
      },
    );

    const sendAgain = async (of: Asked, actor: string) => {
      const { version } = await paymentOf(of.paymentId);
      await inTx((tx) => seenUnpaid(tx, of.paymentId));
      return inTx((tx) =>
        app.commands.retryDeclinedRefund(tx, {
          actor: person(actor),
          paymentId: of.paymentId,
          refundId: of.refundId,
          expectedVersion: version,
          reason: 'the account works again',
        }),
      );
    };

    /** The table of the plan, section 1.3: a declined refund, everything closed that can be. */
    test.each([
      ['PAID', false, 'REFUND_REPORTED_PAID'],
      ['PAID_OTHERWISE', false, 'REFUND_REPORTED_PAID'],
      ['PENDING', false, 'RECONCILIATION_ITEM_OPEN'],
      ['OLD_ROW', false, 'RECONCILIATION_ITEM_OPEN'],
      ['UNREADABLE', true, null],
      ['UNAVAILABLE', true, null],
    ] as const)(
      'a declined refund, last shown as %s: its alert can be closed is %s, and sending it again answers %s',
      async (shown, closable, refused) => {
        const reference = newReference();
        const first = await decline(await askRefund(await captured()), reference);
        if (shown === 'OLD_ROW') {
          await look(first, 'PENDING', reference, FIFTY);
          await look(first, 'DECLINED', reference, FIFTY);
          await inTx((tx) => keepTestClosedCallRead(tx, first.ask.operationId));
        } else await look(first, shown, reference, FIFTY);
        if (closable) await closeItems(first.paymentId);
        else expect(await appRejection(closeItems(first.paymentId))).toMatchObject(WAITS);
        const before = calls();
        const again = sendAgain(first, OTHER_STAFF);
        if (refused === null) await expect(again).resolves.toBeDefined();
        else expect((await appRejection(again)).details?.precondition).toBe(refused);
        expect(calls()).toBe(before);
      },
    );

    /** A read that is kept without its next step, which counts the refund again and tells a person. */
    const keptAlone = (of: Asked, showed: 'PAID_OTHERWISE' | 'PENDING') =>
      inTx((tx) => keepTestClosedCallRead(tx, of.ask.operationId, showed));

    describe('the record alone says that a failed refund was paid for another amount', () => {
      test('no other refund of the payment is asked for', async () => {
        const { first, second } = await sentAgain(FIFTY);
        await paid(second, FIFTY);
        await keptAlone(first, 'PAID_OTHERWISE');
        expect(await statusOf(first.paymentId, first.refundId)).toBe('FAILED');
        // it would fit beside both: 50, 50 and 10 of 125.50
        expect(await appRejection(askRefund(first, TEN))).toMatchObject(
          PRECONDITION('EARLIER_REQUEST_UNDECIDED'),
        );
      });

      test('just before the send it counts, so a third refund that no longer fits is closed', async () => {
        const { first, second } = await sentAgain(FIFTY);
        await paid(second, FIFTY);
        const third = await askRefund(first, usd(3_000n));
        const before = calls();
        await keptAlone(first, 'PAID_OTHERWISE');
        await notSent(third, before);
        const actorId = COMMERCE_SYSTEM_ACTORS['commerce.provider-answer'];
        const notSentRows = (await readAuditEvents(db(), { actorId })).filter(
          (r) =>
            r.action === 'payment.refund.not-sent' &&
            (r.after_summary as Record<string, unknown>).operation_id === third.ask.operationId,
        );
        expect(notSentRows).toMatchObject([{ after_summary: { reason_code: 'EXCEEDS_CHARGE' } }]);
      });

      test('the refund that waits in its place cannot be withdrawn', async () => {
        const { first, second } = await sentAgain(FIFTY);
        await keptAlone(first, 'PAID_OTHERWISE');
        const { version } = await paymentOf(first.paymentId);
        const withdrawn = inTx((tx) =>
          app.commands.withdrawUnsentRefund(tx, {
            actor: person(STAFF),
            paymentId: first.paymentId,
            refundId: second.refundId,
            expectedVersion: version,
            reason: 'not meant any more',
          }),
        );
        expect(await appRejection(withdrawn)).toMatchObject(PRECONDITION('REFUND_REPORTED_PAID'));
        expect(await statusOf(first.paymentId, second.refundId)).toBe('REQUESTED');
      });
    });

    test('one refund paid for another amount, another one pending, and only the first shown as not paid: it still counts', async () => {
      const { first } = await sentAgain(FIFTY, null);
      const reference = newReference();
      await look(first, 'PAID_OTHERWISE', reference, FIFTY);
      await look(first, 'PENDING', newReference(), FIFTY);
      await look(first, 'DECLINED', reference, FIFTY);
      expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
    });

    describe.each([
      ['at once', ['PAID_OTHERWISE']],
      ['after it was shown as pending', ['PENDING', 'PAID_OTHERWISE']],
    ] as const)('a declined refund, shown %s as paid for another amount', (_name, shown) => {
      test('its alert stays, and nobody can send it again, until it is shown as not paid', async () => {
        const reference = newReference();
        const first = await decline(await askRefund(await captured()), reference);
        const before = calls();
        for (const each of shown) await look(first, each, reference, FIFTY);
        expect(await appRejection(closeItems(first.paymentId))).toMatchObject(WAITS);
        for (const actor of [STAFF, OTHER_STAFF]) {
          expect(await appRejection(sendAgain(first, actor))).toMatchObject(
            PRECONDITION('REFUND_REPORTED_PAID'),
          );
        }
        expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
        await look(first, 'DECLINED', reference, FIFTY);
        await closeItems(first.paymentId);
        const again = followUpOf(await sendAgain(first, randomUUID()));
        fake.scripts.refund.script(answer('SUCCEEDED', newReference(), FIFTY));
        expect(await app.providerCalls.advance(again)).toMatchObject({ kind: 'APPLIED' });
        expect(calls()).toBe(before + 1);
      });

      test('just before the send: the record alone stops the refund that was sent in its place', async () => {
        const { first, second } = await sentAgain(FIFTY);
        const before = calls();
        // kept by itself, without the step that counts the first refund again and tells a person
        for (const each of shown) await keptAlone(first, each);
        expect(await statusOf(first.paymentId, first.refundId)).toBe('FAILED');
        await notSent(second, before);
      });
    });

    test('a read that was kept without what it showed: the alert stays until a newer read says not paid', async () => {
      const { first, read } = await sentAgain(FIFTY);
      for (const shown of ['PENDING', 'DECLINED'] as const) await read(shown);
      // as every row older than migration 0166: it does not say what the provider showed
      await inTx((tx) => keepTestClosedCallRead(tx, first.ask.operationId));
      expect(await appRejection(closeItems(first.paymentId))).toMatchObject(WAITS);
      await read('DECLINED');
      await closeItems(first.paymentId);
    });

    test.each(['PAID', 'PAID_OTHERWISE'] as const)(
      'shown as %s it counts again, and shown as not paid after that it does not',
      async (shown) => {
        const { first, second, read } = await sentAgain(MOST);
        const before = calls();
        await read(shown);
        expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
        await read('DECLINED');
        expect(await statusOf(first.paymentId, first.refundId)).toBe('FAILED');
        // the record says that a read changed it, both times
        const changed = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
          (r) => r.resource_id === first.paymentId && r.action === 'payment.refund.changed-by-read',
        );
        expect(
          changed.map((r) => (r.after_summary as Record<string, unknown>).refund_status).sort(),
        ).toEqual(['FAILED', 'REQUESTED']);
        await closeItems(first.paymentId);
        await notSent(second, before);
        await owed(first, MOST);
      },
    );

    test.each(['PAID', 'PAID_OTHERWISE'] as const)(
      'shown as %s, and another refund shown as not paid after that: it still counts',
      async (shown) => {
        const { first } = await sentAgain(MOST, null);
        await look(first, shown, newReference(), MOST);
        await look(first, 'DECLINED', newReference(), MOST);
        expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
      },
    );

    test('a declined refund that nobody sent again stays as it is when a read shows it as not paid', async () => {
      const reference = newReference();
      const only = await decline(await askRefund(await captured()), reference);
      await look(only, 'DECLINED', reference, FIFTY);
      expect(await statusOf(only.paymentId, only.refundId)).toBe('REQUESTED');
    });

    test('nor does one fail whose own answer did not decline it', async () => {
      const first = await ENDED['not taken'](await askRefund(await captured()));
      // past every command, which send only a declined refund again
      await rows(
        `INSERT INTO commerce.refunds
           (id, payment_id, amount_minor, currency, requested_at, replaces_refund_id)
         SELECT $2, payment_id, amount_minor, currency, requested_at, id
           FROM commerce.refunds WHERE id = $1`,
        [first.refundId, randomUUID()],
      );
      await look(first, 'DECLINED', newReference(), FIFTY);
      expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
    });

    test.each([
      ['showed money', 'PAID_OTHERWISE'],
      ['got no answer', 'UNAVAILABLE'],
    ] as const)(
      'a read that shows it as not paid comes back after a newer one %s: it still counts, until a new read is clear',
      async (_name, newer) => {
        const { first, read } = await sentAgain(MOST);
        await read('PAID');
        const older = await answeredLate('getPaymentStatus', (slow) => read('DECLINED', slow));
        await read(newer);
        await older.answerNow();
        expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
        await read('DECLINED');
        expect(await statusOf(first.paymentId, first.refundId)).toBe('FAILED');
      },
    );

    test('reported as paid as well: a read that shows it as not paid does not outweigh the report', async () => {
      const { first, read, reference } = await sentAgain(MOST);
      await report(first, 'CONFIRMED', { reference });
      expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
      await read('DECLINED');
      expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
    });

    test('the record of each read says what the provider showed', async () => {
      const { first, read } = await sentAgain(FIFTY);
      const shown = ['UNREADABLE', 'PAID_OTHERWISE', 'PENDING', 'UNAVAILABLE', 'DECLINED'] as const;
      for (const each of shown) await read(each);
      const audited = (await readAuditEvents(db(), { actorId: OTHER_STAFF })).filter(
        (r) => r.resource_id === first.paymentId && r.action === 'payment.reconcile.read-result',
      );
      const said = audited.map((r) => {
        const { provider_read, provider_showed } = r.after_summary as Record<string, unknown>;
        return [provider_read, provider_showed];
      });
      expect(said).toHaveLength(5);
      expect(said).toEqual(
        expect.arrayContaining([
          ['NOTHING', 'UNREADABLE'],
          ['NOTHING', 'PAID_OTHERWISE'],
          ['NOTHING', 'PENDING'],
          ['NOTHING', null],
          ['DECLINED', null],
        ]),
      );
    });
  });

  test('two refunds took nothing and the earlier one is reported as paid: the third is not sent', async () => {
    const zero = await ENDED['not taken'](await askRefund(await captured()));
    const first = await ENDED['not taken'](await askRefund(zero, TEN));
    const second = await askRefund(zero, TEN);
    const before = calls();
    await report(zero, 'CONFIRMED');
    await closeItems(zero.paymentId);
    await notSent(second, before);
    expect(await statusOf(first.paymentId, first.refundId)).toBe('REQUESTED');
  });

  test('a declined refund sent again, while the news is about another one: it is not sent', async () => {
    const other = await ENDED['not taken'](await askRefund(await captured(), TEN));
    await closeItems(other.paymentId);
    const first = await decline(await askRefund(other));
    const { version } = await paymentOf(first.paymentId);
    await inTx((tx) => seenUnpaid(tx, first.paymentId));
    const again = await inTx((tx) =>
      app.commands.retryDeclinedRefund(tx, {
        actor: person(STAFF),
        paymentId: first.paymentId,
        refundId: first.refundId,
        expectedVersion: version,
        reason: 'the account works again',
      }),
    );
    const second = { ...first, refundId: String(again.data.refund_id), ask: followUpOf(again) };
    const before = calls();
    await report(other, 'CONFIRMED');
    await closeItems(other.paymentId);
    await notSent(second, before);
  });

  describe('at the same moment', () => {
    /** `work` runs to its end inside its transaction, which commits only at `commit`. */
    async function held<T>(work: (beforeCommit: () => Promise<void>) => Promise<T>) {
      const done = deferred();
      const gate = deferred();
      const running = work(async () => {
        done.resolve();
        await gate.promise;
      });
      await done.promise;
      return {
        commit: async () => {
          gate.resolve();
          return running;
        },
      };
    }
    const closeConflict = async (of: Asked, beforeCommit?: () => Promise<void>) => {
      const item = (await paymentOf(of.paymentId)).reconciliation_items.find(
        (i) => i.kind === 'PROVIDER_ANSWER_CONFLICT',
      );
      return inTx(async (tx) => {
        await closeAlert(app, tx, {
          actor: person(OTHER_STAFF),
          paymentId: of.paymentId,
          reconciliationItemId: item?.id,
          reason: 'looked at it',
          expectedVersion: item?.version,
        });
        await beforeCommit?.();
      });
    };
    const shortly = () => new Promise((resolve) => setTimeout(resolve, 150));

    test.each(['with its request', 'by the provider\u2019s refund only'] as const)(
      'the report, naming it %s, commits first: the send waits for it',
      async (how) => {
        const first = await ENDED['not taken'](await askRefund(await captured()));
        const reference = newReference();
        // an earlier "declined" of the first refund tells which one the provider means
        await report(first, 'DECLINED', { reference });
        const second = await askRefund(first, TEN);
        const before = calls();
        const reporting = await held((beforeCommit) =>
          report(first, 'CONFIRMED', {
            beforeCommit,
            ...(how === 'with its request' ? { reference } : { onlyReference: reference }),
          }),
        );
        const sending = app.providerCalls.advance(second.ask);
        await shortly();
        expect(calls()).toBe(before);
        await reporting.commit();
        expect(await sending).toMatchObject({ kind: 'WAITING' });
        expect(calls()).toBe(before);
      },
    );

    test('the report names only the refund of an own answer that came after another report: the send waits', async () => {
      const first = await askRefund(await captured());
      const reference = newReference();
      fake.scripts.refund.script(answer('DECLINED', reference, null));
      const late = await answeredLate('refund', (slow) => slow.providerCalls.advance(first.ask));
      // the call's record keeps the reference of this report, and only its own answer names the other
      await report(first, 'DECLINED', { settles: true });
      await late.answerNow();
      await closeItems(first.paymentId);
      const second = await askRefund(first, TEN);
      const before = calls();
      const reporting = await held((beforeCommit) =>
        report(first, 'CONFIRMED', { beforeCommit, onlyReference: reference }),
      );
      const sending = app.providerCalls.advance(second.ask);
      await shortly();
      expect(calls()).toBe(before);
      await reporting.commit();
      expect(await sending).toMatchObject({ kind: 'WAITING' });
      expect(calls()).toBe(before);
    });

    test('the report names only the refund that the first one\u2019s own answer named: the send waits for it', async () => {
      const reference = newReference();
      const first = await decline(await askRefund(await captured()), reference);
      const second = await askRefund(first, TEN);
      const before = calls();
      const reporting = await held((beforeCommit) =>
        report(first, 'CONFIRMED', { beforeCommit, onlyReference: reference }),
      );
      const sending = app.providerCalls.advance(second.ask);
      await shortly();
      expect(calls()).toBe(before);
      await reporting.commit();
      expect(await sending).toMatchObject({ kind: 'WAITING' });
      expect(calls()).toBe(before);
    });

    test('the send claims first: the report opens an alert, and no third refund is asked for', async () => {
      const { first, second, before } = await waiting('declined', TEN);
      fake.scripts.refund.script(answer('SUCCEEDED', newReference(), TEN));
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'APPLIED' });
      await report(first, 'CONFIRMED');
      expect(calls()).toBe(before + 1);
      expect(await kindsOf(first.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT:OPEN');
      expect(await appRejection(askRefund(first, TEN))).toMatchObject(
        PRECONDITION('EARLIER_ANSWER_IN_CONFLICT'),
      );
    });

    test('the alert is being closed while the second one is about to be sent: not sent', async () => {
      const { first, second, before } = await waiting('declined', TEN);
      await report(first, 'CONFIRMED');
      const closing = await held((beforeCommit) => closeConflict(first, beforeCommit));
      const sending = app.providerCalls.advance(second.ask);
      await shortly();
      await closing.commit();
      // whether it still saw the alert open or saw it closed, it sent nothing, and never will
      expect(['WAITING', 'RECONCILIATION']).toContain((await sending).kind);
      await app.providerCalls.advance(second.ask);
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'RESOLVED' });
      expect(calls()).toBe(before);
    });

    test('the alert is being closed while a second one is asked for: that waits; not closed after all: refused; closed: allowed', async () => {
      const first = await decline(await askRefund(await captured()));
      await report(first, 'CONFIRMED');
      for (const isUndone of [true, false]) {
        const closing = await held((beforeCommit) =>
          closeConflict(first, async () => {
            await beforeCommit();
            if (isUndone) throw new Error('undone');
          }).catch((error: unknown) => {
            if (!isUndone) throw error;
          }),
        );
        let isAnswered = false;
        const asking = Promise.allSettled([
          askRefund(first, TEN, isUndone ? 'NOT_CHECKED' : 'CHECKED'),
        ]).finally(() => {
          isAnswered = true;
        });
        await shortly();
        // both write under the payment's lock (G-COM-005-49)
        expect(isAnswered).toBe(false);
        await closing.commit();
        const [asked] = await asking;
        if (isUndone) {
          expect(asked).toMatchObject({
            status: 'rejected',
            reason: PRECONDITION('EARLIER_ANSWER_IN_CONFLICT'),
          });
        } else {
          expect(asked).toMatchObject({ status: 'fulfilled' });
        }
      }
    });

    test('the second one is being asked for while the report arrives and the alert is closed: not sent', async () => {
      const first = await decline(await askRefund(await captured()));
      const { version } = await paymentOf(first.paymentId);
      let second: Asked | undefined;
      const asking = await held((beforeCommit) =>
        inTx(async (tx) => {
          await seenUnpaid(tx, first.paymentId);
          const asked = await app.commands.refundPayment(tx, {
            actor: person(STAFF),
            paymentId: first.paymentId,
            expectedVersion: version,
            amount: { amount_minor: 1_000, currency: 'USD' },
            reason: 'part of the work was not done',
          });
          second = { ...first, refundId: String(asked.data.refund_id), ask: followUpOf(asked) };
          await beforeCommit();
        }),
      );
      const reporting = report(first, 'CONFIRMED');
      await shortly();
      await asking.commit();
      await reporting;
      await closeItems(first.paymentId, OTHER_STAFF);
      if (second === undefined) throw new Error('no second refund');
      await notSent(second, calls());
    });

    test('report, closing and send together, many times: never sent after the report', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const { first, second, before } = await waiting('declined', TEN);
        fake.scripts.refund.script(answer('SUCCEEDED', newReference(), TEN));
        const [sent] = await Promise.all([
          app.providerCalls.advance(second.ask),
          report(first, 'CONFIRMED').then(() => closeConflict(first)),
        ]);
        expect(calls() - before).toBe(sent.kind === 'APPLIED' ? 1 : 0);
        if (sent.kind !== 'APPLIED') {
          const later = await app.providerCalls.advance(second.ask);
          expect(['RECONCILIATION', 'RESOLVED']).toContain(later.kind);
          expect(calls()).toBe(before);
        }
        fake.scripts.refund.reset();
      }
    });
  });
});
