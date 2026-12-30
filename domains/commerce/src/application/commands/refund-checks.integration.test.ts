import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentWebhook, registerPaymentProviders } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  ageTestPaymentCall,
  createScriptedPaymentProvider,
  lapseTestPaymentCall,
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type {
  CommerceOutbox,
  CommerceOutboxEventInput,
  FollowUp,
} from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  closeAlert,
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  clockWasAhead,
  keptByOldVersion,
  composeFor,
  followUpOf,
  newWorld,
  person,
  runtimeFor,
  seedJob,
  seedProfile,
  usd,
  type TestApplication as CommerceApplication,
  confirmAlertAs,
} from './application.test-support.js';
import { certainlyBack, isGivenBack } from './given-back.js';

/**
 * FIX-COM-005 box 2 (G-COM-005-13 point 5, G-COM-002-23): the checks before a further refund
 * (rules RC-1 to RC-10 of docs/implementation/FIX-COM-005-plan.md), on a real PostgreSQL with the scripted provider. STAFF asks for
 * the first refund and checks it, unless a test says otherwise. Test amounts and references only.
 */
const AT = new Date('2026-12-28T09:59:58.000Z');
const FIFTY = usd(5_000n);

type Status = 'SUCCEEDED' | 'DECLINED' | 'PENDING';
interface Shown {
  readonly providerReference: string;
  readonly status: Status;
  readonly amount: Money;
}
interface Asked {
  readonly paymentId: string;
  readonly refundId: string;
  readonly ask: FollowUp;
  readonly reference: string;
}

describe('a second refund of a payment', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const db = handle.db;
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;
  let lastCharge = '';
  let appended: CommerceOutboxEventInput[] = [];
  const outbox: CommerceOutbox = {
    async append(tx, input) {
      await tx.query('SELECT 1');
      appended.push(input);
      return input;
    },
  };

  beforeEach(() => {
    world = newWorld();
    // a provider of its own for each test: a report that names no request counts for the whole provider
    fake = createScriptedPaymentProvider({ provider: `scripted-${randomUUID().slice(0, 8)}` });
    appended = [];
    app = composeFor(db(), world, fake.providers, { outbox });
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
  });

  const answer = (status: Status, reference: string | null, amount: Money | null) =>
    succeed({ status, providerReference: reference, amount, occurredAt: AT });
  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const sent = () => fake.scripts.refund.callCount;
  const openKinds = async (id: string) =>
    (await paymentOf(id)).reconciliation_items
      .filter((i) => i.status === 'OPEN')
      .map((i) => i.kind)
      .sort();

  async function askRefund(paymentId: string, actor = STAFF, minor = 5_000): Promise<Asked> {
    const { version } = await paymentOf(paymentId);
    const refund = await inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(actor),
        paymentId,
        expectedVersion: version,
        amount: { amount_minor: minor, currency: 'USD' },
        reason: 'part of the work was not done',
      }),
    );
    return {
      paymentId,
      refundId: String(refund.data.refund_id),
      ask: followUpOf(refund),
      reference: `re_${randomUUID().slice(0, 12)}`,
    };
  }
  async function captured(): Promise<string> {
    const job = seedJob(world);
    const charge = `pi_${randomUUID().slice(0, 12)}`;
    lastCharge = charge;
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    fake.scripts.authorize.script(answer('SUCCEEDED', charge, job.price));
    const held = await inTx((tx) =>
      app.commands.authorizePayment(tx, {
        actor: person(job.payerUserId),
        paymentId: payment.id,
        expectedVersion: payment.version,
        paymentMethodReference: 'pm_test_1',
      }),
    );
    await app.providerCalls.advance(followUpOf(held));
    fake.scripts.capture.script(answer('SUCCEEDED', charge, job.price));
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
    return payment.id;
  }

  type How = 'declined' | 'refused';
  /** The provider answers no, at the only attempt. */
  async function plainNo(how: How, paymentId?: string): Promise<Asked> {
    const of = await askRefund(paymentId ?? (await captured()));
    fake.scripts.refund.script(
      how === 'declined'
        ? answer('DECLINED', of.reference, null)
        : scriptedFailure(PROVIDER_REJECTED, 'refund'),
    );
    expect(await app.providerCalls.advance(of.ask)).toMatchObject({ resolved: true });
    return of;
  }
  /** What the provider's record shows of that very request when a person asks. */
  const nothingOf = (of: Asked, how: How) =>
    how === 'refused'
      ? succeed({ found: false })
      : succeed({
          found: true,
          subject: 'REFUND',
          status: 'DECLINED',
          providerReference: of.reference,
          amount: FIFTY,
          occurredAt: AT,
        });
  const listed = (...refunds: Shown[]) => succeed({ complete: true, refunds });
  const shown = (providerReference: string, status: Status, amount = FIFTY): Shown => ({
    providerReference,
    status,
    amount,
  });
  async function ask(of: Asked, actor: string) {
    const { version } = await paymentOf(of.paymentId);
    const read = await inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId: of.paymentId,
        operationId: of.ask.operationId,
        action: 'READ',
        reason: 'looked at the provider',
        expectedVersion: version,
      }),
    );
    return app.providerCalls.advance(followUpOf(read), { resolverUserId: actor });
  }
  /** A staff member checks a refund the provider refused, and the provider shows these refunds. */
  async function check(of: Asked, how: How, refunds: readonly Shown[] = [], actor = STAFF) {
    fake.scripts.getPaymentStatus.script(nothingOf(of, how));
    fake.scripts.listRefunds.script(listed(...refunds));
    return ask(of, actor);
  }
  async function closeItems(paymentId: string, actor: string): Promise<void> {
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
  async function refusal(paymentId: string, actor = STAFF, minor = 5_000) {
    const before = [(await paymentOf(paymentId)).refunds.length, sent()];
    const error = await appRejection(askRefund(paymentId, actor, minor));
    expect([(await paymentOf(paymentId)).refunds.length, sent()]).toEqual(before);
    return error.details;
  }
  const clearOf = async (of: Asked) => {
    const kept = await inTx((tx) =>
      tx.query<{ clear: boolean }>(
        'SELECT clear FROM commerce.refund_checks WHERE operation_id = $1 ORDER BY id',
        [of.ask.operationId],
      ),
    );
    return kept.rows.map((row) => row.clear);
  };
  const lastAmount = (payment: Awaited<ReturnType<typeof paymentOf>>) =>
    BigInt(payment.capture?.amount.amount_minor ?? 0);
  const NOT_CHECKED = { precondition: 'EARLIER_REFUND_NOT_CHECKED' };
  const SECOND_PERSON = { precondition: 'SECOND_PERSON_NEEDED' };

  test('a first refund that is known to be paid needs no check, and the same person may refund more', async () => {
    const paymentId = await captured();
    const first = await askRefund(paymentId);
    fake.scripts.refund.script(answer('SUCCEEDED', first.reference, FIFTY));
    expect(await app.providerCalls.advance(first.ask)).toMatchObject({ kind: 'APPLIED' });
    const second = await askRefund(paymentId);
    fake.scripts.refund.script(answer('SUCCEEDED', second.reference, FIFTY));
    expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'APPLIED' });
    expect(fake.scripts.listRefunds.callCount).toBe(0);
  });

  describe.each(['declined', 'refused'] as const)('the provider %s the first one', (how) => {
    test('RC-1: not before a check; after a clear one the same person may refund again', async () => {
      const of = await plainNo(how);
      expect(await refusal(of.paymentId)).toEqual(NOT_CHECKED);
      expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
      await check(of, how, how === 'declined' ? [shown(of.reference, 'DECLINED')] : []);
      const second = await askRefund(of.paymentId);
      fake.scripts.refund.script(answer('SUCCEEDED', second.reference, FIFTY));
      expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'APPLIED' });
      expect(sent()).toBe(2);
    });

    test.each<readonly [string, (of: Asked) => Shown[]]>([
      ['RC-2, first difference', () => [shown('re_other', 'SUCCEEDED')]],
      ['RC-2, second difference', () => [shown('re_other', 'PENDING')]],
      ['RC-2, third difference', (of) => [shown(of.reference, 'SUCCEEDED')]],
    ])('%s: a person is told, and nobody refunds again', async (_what, refunds) => {
      const of = await plainNo(how);
      expect(await check(of, how, refunds(of))).toMatchObject({
        reconciliationKind: 'PROVIDER_ANSWER_CONFLICT',
      });
      expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
      // whoever closes the item, what the provider showed still counts
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await refusal(of.paymentId, STAFF)).toEqual(NOT_CHECKED);
      expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
    });

    test('RC-4: not clear, and clear later: now another person than the one who checked must ask', async () => {
      const of = await plainNo(how);
      await check(of, how, [shown('re_other', 'PENDING')]);
      await closeItems(of.paymentId, OTHER_STAFF);
      await check(of, how, [shown('re_other', 'DECLINED')]);
      expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
      // their own check does not make the one who asks a second person
      await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
    });
  });

  test.each<readonly [string, () => void]>([
    [
      'the list could not be read',
      () => {
        fake.scripts.listRefunds.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'listRefunds'));
      },
    ],
    [
      'the list is not whole',
      () => {
        fake.scripts.listRefunds.script(succeed({ complete: false }));
      },
    ],
  ])('%s: that is no check', async (_what, script) => {
    const of = await plainNo('declined');
    fake.scripts.getPaymentStatus.script(nothingOf(of, 'declined'));
    script();
    await ask(of, STAFF);
    expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
  });

  test('the request itself could not be read: that is no check, and it replaces an earlier one', async () => {
    const of = await plainNo('declined');
    await check(of, 'declined');
    fake.scripts.getPaymentStatus.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
    fake.scripts.listRefunds.script(listed());
    await ask(of, STAFF);
    expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
  });

  test('a recorded refund is expected in the list, with its amount, and does not stand in the way', async () => {
    const paymentId = await captured();
    const paid = await askRefund(paymentId);
    fake.scripts.refund.script(answer('SUCCEEDED', paid.reference, FIFTY));
    await app.providerCalls.advance(paid.ask);
    const of = await plainNo('declined', paymentId);
    for (const wrong of [
      [],
      [shown(paid.reference, 'SUCCEEDED', usd(4_999n))],
      [shown(paid.reference, 'PENDING')],
      [shown(paid.reference, 'SUCCEEDED'), shown('re_more', 'SUCCEEDED')],
    ]) {
      await check(of, 'declined', wrong);
      await closeItems(paymentId, OTHER_STAFF);
      expect(await refusal(paymentId, OTHER_STAFF, 2_000)).toEqual(NOT_CHECKED);
    }
    await check(of, 'declined', [shown(paid.reference, 'SUCCEEDED')]);
    await expect(askRefund(paymentId, OTHER_STAFF, 2_000)).resolves.toBeDefined();
  });

  /** A report that nothing connects. */
  const reportUnconnected = (beforeCommit?: () => Promise<void>) =>
    report(
      {
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: `re_${randomUUID().slice(0, 12)}`,
        amount: FIFTY,
        occurredAt: AT,
        operationId: null,
      },
      beforeCommit,
    );
  /** The provider reports a dispute of the last charge. */
  const reportDispute = () =>
    report({
      subject: 'DISPUTE',
      outcome: 'CONFIRMED',
      providerReference: `dp_${randomUUID().slice(0, 12)}`,
      amount: usd(12_000n),
      occurredAt: AT,
      operationId: null,
      dispute: { stage: 'OPENED', disputedReference: lastCharge },
    });
  async function report(
    data: Parameters<typeof paymentWebhookData>[0],
    beforeCommit?: () => Promise<void>,
  ): Promise<void> {
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    const verified = await verifiedPaymentWebhook(eventId, paymentWebhookData(data));
    const delivery = await inTx((tx) => readPaymentWebhook(tx, verified, fake.providers.provider));
    await inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      await app.providerWebhooks.record(tx, delivery);
      await beforeCommit?.();
    });
  }

  test('RC-3: a report that nothing connects ends the check; a newer one counts, by another person', async () => {
    const of = await plainNo('refused');
    await check(of, 'refused');
    await reportUnconnected();
    expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
    await check(of, 'refused');
    expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
    await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
  });

  test('the same report after the second refund was asked for and before it is sent: it is not sent', async () => {
    const of = await plainNo('refused');
    await check(of, 'refused');
    const second = await askRefund(of.paymentId, OTHER_STAFF);
    await reportUnconnected();
    const before = sent();
    await app.providerCalls.advance(second.ask);
    expect(sent()).toBe(before);
    // the person who checks again is not the one who asked: now it goes, once
    await check(of, 'refused');
    fake.scripts.refund.script(answer('SUCCEEDED', second.reference, FIFTY));
    expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'APPLIED' });
    expect(sent()).toBe(before + 1);
  });

  /** How the provider reports it: by the refund's own reference, with no request named (sandbox run). */
  const reportFailed = (reference: string, amount: Money) =>
    report({
      subject: 'REFUND',
      outcome: 'DECLINED',
      providerReference: reference,
      amount,
      occurredAt: new Date(AT.getTime() + 65_000),
      operationId: null,
    });

  test('G-COM-005-37: the report alone that a paid refund failed reaches a person, moves nothing and holds back the next one', async () => {
    const paymentId = await captured();
    const of = await askRefund(paymentId);
    fake.scripts.refund.script(answer('SUCCEEDED', of.reference, FIFTY));
    expect(await app.providerCalls.advance(of.ask)).toMatchObject({ kind: 'APPLIED' });
    const before = await paymentOf(paymentId);
    await reportFailed(of.reference, FIFTY);

    expect(await openKinds(paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
    // only two people take a recorded refund back (`refund-failed.integration`): the record stays, nothing is sent
    const after = await paymentOf(paymentId);
    expect(after.state).toBe(before.state);
    expect(after.refunds).toMatchObject([{ status: 'COMPLETED', in_question: true }]);
    expect(await refusal(paymentId)).toEqual({ precondition: 'EARLIER_ANSWER_IN_CONFLICT' });
    expect(await refusal(paymentId, OTHER_STAFF)).toEqual({
      precondition: 'EARLIER_ANSWER_IN_CONFLICT',
    });
  });

  test('an answer that was lost: one person checks and another asks', async () => {
    const paymentId = await captured();
    const of = await askRefund(paymentId);
    fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
    await app.providerCalls.advance(of.ask);
    await inTx((tx) => lapseTestPaymentCall(tx, of.ask.operationId));
    // the provider shows that it was declined, and a person confirms that
    fake.scripts.getPaymentStatus.script(nothingOf(of, 'declined'));
    await ask(of, STAFF);
    const { version } = await paymentOf(paymentId);
    await inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(OTHER_STAFF),
        paymentId,
        operationId: of.ask.operationId,
        action: 'CONFIRM',
        reason: 'the provider shows it as declined',
        expectedVersion: version,
      }),
    );
    await closeItems(paymentId, OTHER_STAFF);
    expect(await refusal(paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
    await check(of, 'declined', [shown(of.reference, 'DECLINED')]);
    expect(await refusal(paymentId, STAFF)).toEqual(SECOND_PERSON);
    await expect(askRefund(paymentId, OTHER_STAFF)).resolves.toBeDefined();
  });

  test('a declined refund sent again follows the same rule', async () => {
    const of = await plainNo('declined');
    const again = async (actor: string) => {
      const { version } = await paymentOf(of.paymentId);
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
    expect((await appRejection(again(OTHER_STAFF))).details).toEqual(NOT_CHECKED);
    await check(of, 'declined', [shown(of.reference, 'DECLINED')]);
    expect((await again(STAFF)).outcome).toBe('changed');
  });

  describe('G-COM-002-29: a refund that did not reach the provider', () => {
    async function notTaken(): Promise<Asked> {
      const of = await askRefund(await captured());
      fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
      await app.providerCalls.advance(of.ask);
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      return of;
    }
    async function sendAgain(of: Asked, actor = STAFF) {
      const { version } = await paymentOf(of.paymentId);
      const asked = await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(actor),
          paymentId: of.paymentId,
          operationId: of.ask.operationId,
          action: 'SEND_AGAIN',
          reason: 'the provider works again',
          expectedVersion: version,
        }),
      );
      return app.providerCalls.advance(followUpOf(asked), { resolverUserId: actor });
    }
    const NOTHING_TO_SEND = {
      code: 'COMMERCE_RECONCILIATION_NOT_APPLICABLE',
      details: { reason: 'NOTHING_TO_SEND' },
    };

    test('a READ never sends it, however often; SEND_AGAIN sends the same request once', async () => {
      const of = await notTaken();
      for (const actor of [STAFF, OTHER_STAFF]) {
        await ask(of, actor);
        expect(sent()).toBe(1);
      }
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_NOT_APPLIED']);
      fake.scripts.refund.script(answer('SUCCEEDED', of.reference, FIFTY));
      expect(await sendAgain(of)).toMatchObject({ kind: 'APPLIED' });
      const asks = fake.sentInputs('refund') as { readonly operationId: string }[];
      expect(asks.map((one) => one.operationId)).toEqual([of.ask.operationId, of.ask.operationId]);
      expect(await appRejection(sendAgain(of))).toMatchObject({
        details: { reason: 'RESOLVED' },
      });
      expect(sent()).toBe(2);
    });

    test('never sent at all: a READ only tells a person, SEND_AGAIN sends it', async () => {
      const of = await askRefund(await captured());
      await ask(of, STAFF);
      expect(sent()).toBe(0);
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_CALL_NOT_SENT']);
      fake.scripts.refund.script(answer('SUCCEEDED', of.reference, FIFTY));
      expect(await sendAgain(of)).toMatchObject({ kind: 'APPLIED' });
      expect(sent()).toBe(1);
    });

    test('unclear, declined or paid: there is nothing to send again', async () => {
      const unclear = await askRefund(await captured());
      fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
      await app.providerCalls.advance(unclear.ask);
      expect(await appRejection(sendAgain(unclear))).toMatchObject(NOTHING_TO_SEND);
      const declined = await plainNo('declined');
      expect(await appRejection(sendAgain(declined))).toMatchObject(NOTHING_TO_SEND);
      expect(sent()).toBe(2);
    });

    test('a dispute was reported, its item closed and the provider shows none: a READ sends nothing, and the person who dealt with it cannot send', async () => {
      const paymentId = await captured();
      const paid = await askRefund(paymentId, STAFF, 500);
      fake.scripts.refund.script(answer('SUCCEEDED', paid.reference, usd(500n)));
      await app.providerCalls.advance(paid.ask);
      const of = await askRefund(paymentId, STAFF, 600);
      fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
      await app.providerCalls.advance(of.ask);
      await reportDispute();
      expect((await appRejection(sendAgain(of))).details).toEqual({
        precondition: 'DISPUTE_REPORTED',
      });
      const disputed = (await paymentOf(paymentId)).reconciliation_items.filter(
        (item) => item.status === 'OPEN' && item.kind !== 'PROVIDER_NOT_APPLIED',
      );
      expect(disputed).toHaveLength(1);
      for (const item of disputed) {
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(STAFF),
            paymentId,
            reconciliationItemId: item.id,
            reason: 'there is no dispute at the provider',
            expectedVersion: item.version,
          }),
        );
      }
      for (const actor of [STAFF, OTHER_STAFF]) await ask(of, actor);
      expect(sent()).toBe(2);
      // closing the item says nothing of what the bank gave back: the provider's list does (G-COM-005-34)
      expect((await appRejection(sendAgain(of, OTHER_STAFF))).details).toEqual({
        precondition: 'DISPUTE_REPORTED',
      });
      fake.scripts.listDisputes.script(succeed({ complete: true as const, disputes: [] }));
      const { version } = await paymentOf(paymentId);
      const { checkFollowUp } = await inTx((tx) =>
        app.commands.checkPaymentDisputes(tx, {
          actor: person(STAFF),
          paymentId,
          reason: 'there is no dispute at the provider',
          expectedVersion: version,
        }),
      );
      await app.disputeChecks.run(checkFollowUp);
      expect((await appRejection(sendAgain(of, STAFF))).details).toEqual(SECOND_PERSON);
      fake.scripts.refund.script(answer('SUCCEEDED', of.reference, usd(600n)));
      expect(await sendAgain(of, OTHER_STAFF)).toMatchObject({ kind: 'APPLIED' });
      expect(sent()).toBe(3);
    });
  });

  test('RC-2: the request itself shows something: that is no check, whatever the list shows', async () => {
    const of = await plainNo('declined');
    fake.scripts.getPaymentStatus.script(
      succeed({
        found: true,
        subject: 'REFUND',
        status: 'SUCCEEDED',
        providerReference: of.reference,
        amount: FIFTY,
        occurredAt: AT,
      }),
    );
    fake.scripts.listRefunds.script(listed());
    await ask(of, STAFF);
    expect(await clearOf(of)).toEqual([false]);
  });

  test('a look from before the provider could no longer answer is no check', async () => {
    const of = await plainNo('declined');
    await inTx((tx) =>
      tx.query(
        `INSERT INTO commerce.refund_checks
           (provider_read_id, payment_id, operation_id, read_by_user_id, clear, refunds_shown, started_at,
            started_no)
         VALUES (gen_random_uuid(), $1, $2, $3, true, 'AS_RECORDED', now() - interval '1 hour',
                 nextval('platform.event_order_seq'))`,
        [of.paymentId, of.ask.operationId, OTHER_STAFF],
      ),
    );
    expect(await refusal(of.paymentId)).toEqual(NOT_CHECKED);
  });

  test('RC-4: sent twice, so another person must ask', async () => {
    const of = await askRefund(await captured());
    fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
    await app.providerCalls.advance(of.ask);
    const { version } = await paymentOf(of.paymentId);
    const again = await inTx((tx) =>
      app.commands.reconcilePayment(tx, {
        actor: person(STAFF),
        paymentId: of.paymentId,
        operationId: of.ask.operationId,
        action: 'SEND_AGAIN',
        reason: 'the provider works again',
        expectedVersion: version,
      }),
    );
    fake.scripts.refund.script(answer('DECLINED', of.reference, null));
    await app.providerCalls.advance(followUpOf(again), { resolverUserId: STAFF });
    await check(of, 'declined');
    await closeItems(of.paymentId, OTHER_STAFF);
    expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
    await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
  });

  test('RC-4: a report once said otherwise, so another person must ask', async () => {
    const of = await plainNo('declined');
    await report({
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      providerReference: of.reference,
      amount: FIFTY,
      occurredAt: AT,
      operationId: of.ask.operationId,
    });
    await check(of, 'declined');
    await closeItems(of.paymentId, OTHER_STAFF);
    expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
  });

  /** A person's question whose list of refunds is answered only when `finish` says what it shows. */
  async function slowCheck(of: Asked, actor: string) {
    const { gateway, payouts } = fake.providers;
    let begun: () => void = () => undefined;
    let answerWith: (refunds: readonly Shown[]) => void = () => undefined;
    const started = new Promise<void>((resolve) => (begun = resolve));
    const gate = new Promise<readonly Shown[]>((resolve) => (answerWith = resolve));
    const slow = composeFor(
      db(),
      world,
      registerPaymentProviders({
        gateway: Object.freeze({
          ...gateway,
          listRefunds: async () => {
            begun();
            return { complete: true as const, refunds: await gate };
          },
        }),
        payouts,
      }),
    );
    const { version } = await paymentOf(of.paymentId);
    const read = await inTx((tx) =>
      slow.commands.reconcilePayment(tx, {
        actor: person(actor),
        paymentId: of.paymentId,
        operationId: of.ask.operationId,
        action: 'READ',
        reason: 'looked at the provider',
        expectedVersion: version,
      }),
    );
    const done = slow.providerCalls.advance(followUpOf(read), { resolverUserId: actor });
    done.catch(() => undefined);
    await Promise.race([started, done]);
    return async (refunds: readonly Shown[]) => {
      fake.scripts.getPaymentStatus.script(nothingOf(of, 'declined'));
      answerWith(refunds);
      return done;
    };
  }
  const UNKNOWN = [shown('re_other', 'SUCCEEDED')];
  const THIRD_STAFF = randomUUID();

  describe('RC-9: checks that overlap', () => {
    test('one that began before another was kept does not replace it, whichever is kept last', async () => {
      const of = await plainNo('declined');
      const first = await slowCheck(of, STAFF);
      const third = await slowCheck(of, THIRD_STAFF);
      await check(of, 'declined', [], OTHER_STAFF);
      await first(UNKNOWN);
      expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
      await closeItems(of.paymentId, OTHER_STAFF);
      for (const actor of [STAFF, OTHER_STAFF, THIRD_STAFF]) {
        expect(await refusal(of.paymentId, actor)).toEqual(NOT_CHECKED);
      }
      // clear and kept last, but the provider was asked before the first answer was kept
      await third([]);
      expect(await clearOf(of)).toEqual([true, false, true]);
      for (const actor of [STAFF, OTHER_STAFF, THIRD_STAFF]) {
        expect(await refusal(of.paymentId, actor)).toEqual(NOT_CHECKED);
      }
      await check(of, 'declined', [], STAFF);
      expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
      await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
      expect(sent()).toBe(1);
    });

    test('one kept after the next refund was asked for: it is not sent', async () => {
      const of = await plainNo('declined');
      const slow = await slowCheck(of, STAFF);
      await check(of, 'declined', [], OTHER_STAFF);
      const second = await askRefund(of.paymentId, STAFF);
      await slow(UNKNOWN);
      await closeItems(of.paymentId, OTHER_STAFF);
      await app.providerCalls.advance(second.ask);
      expect(sent()).toBe(1);
    });

    test('one that never ends leaves nothing, and stands in nobody’s way', async () => {
      const of = await plainNo('declined');
      await slowCheck(of, STAFF);
      await check(of, 'declined', [], OTHER_STAFF);
      expect(await clearOf(of)).toEqual([true]);
      await expect(askRefund(of.paymentId, STAFF)).resolves.toBeDefined();
    });

    test('one that began before a report and was kept after it does not count', async () => {
      const of = await plainNo('declined');
      const slow = await slowCheck(of, OTHER_STAFF);
      await reportUnconnected();
      await slow([]);
      expect(await clearOf(of)).toEqual([true]);
      expect(await refusal(of.paymentId, STAFF)).toEqual(NOT_CHECKED);
      await check(of, 'declined', [], OTHER_STAFF);
      await expect(askRefund(of.paymentId, STAFF)).resolves.toBeDefined();
    });
  });

  describe('FR: a refund that Fixora never asked for (FIX-COM-005 box 4)', () => {
    const TWENTY = usd(2_000n);
    const byHand = (amount = TWENTY) =>
      shown(`re_${randomUUID().slice(0, 12)}`, 'SUCCEEDED', amount);
    const foundOf = async (paymentId: string) => (await paymentOf(paymentId)).found_refunds ?? [];
    async function record(paymentId: string, actor = OTHER_STAFF, n = 0) {
      const payment = await paymentOf(paymentId);
      const found = payment.found_refunds?.[n];
      if (found === undefined) throw new Error('nothing was found');
      return recordNamed(paymentId, found, actor);
    }
    async function recordNamed(
      paymentId: string,
      found: { readonly id: string; readonly operation_id: string },
      actor = OTHER_STAFF,
    ) {
      const { version } = await paymentOf(paymentId);
      return inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(actor),
          paymentId,
          operationId: found.operation_id,
          action: 'RECORD_FOUND_REFUND',
          reason: 'made by hand at the provider',
          expectedVersion: version,
          providerReadId: found.id,
        }),
      );
    }
    /** Refused, and nothing about the payment changed. */
    async function refusedRecord(act: () => Promise<unknown>, paymentId: string) {
      const before = (await paymentOf(paymentId)).refunds;
      const { code, details } = await appRejection(act());
      expect((await paymentOf(paymentId)).refunds).toEqual(before);
      return { code, ...details };
    }
    const reportByHand = (one: Shown, outcome: 'CONFIRMED' | 'DECLINED' = 'CONFIRMED') =>
      report({
        subject: 'REFUND',
        outcome,
        providerReference: one.providerReference,
        amount: one.amount,
        occurredAt: AT,
      });

    test('one person looks, another records it: it counts, and a further refund goes out once the list agrees', async () => {
      const of = await plainNo('declined');
      const one = byHand();
      await check(of, 'declined', [one]);
      expect(await foundOf(of.paymentId)).toMatchObject([
        {
          operation_id: of.ask.operationId,
          amount: { amount_minor: 2_000, currency: 'USD' },
          read_by_user_id: STAFF,
        },
      ]);
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
      expect(await refusedRecord(() => record(of.paymentId, STAFF), of.paymentId)).toMatchObject({
        reason: 'SECOND_PERSON_NEEDED',
      });
      await record(of.paymentId);
      const after = await paymentOf(of.paymentId);
      expect(after.state).toBe('PARTIALLY_REFUNDED');
      expect(after.found_refunds).toBeUndefined();
      expect(after.refunds.filter((r) => r.status === 'COMPLETED')).toMatchObject([
        { amount: { amount_minor: 2_000 } },
      ]);
      expect(sent()).toBe(1);
      // recording it is not a look at the list
      expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
      await check(of, 'declined', [one]);
      await expect(askRefund(of.paymentId, OTHER_STAFF, 3_000)).resolves.toBeDefined();
    });

    test('Fixora never asked for a refund: the report lets staff look from the charge, and close it afterwards', async () => {
      const paymentId = await captured();
      expect((await paymentOf(paymentId)).refund_list_operation_id).toBeUndefined();
      const one = byHand();
      await reportByHand(one);
      const operationId = (await paymentOf(paymentId)).refund_list_operation_id;
      if (operationId === undefined) throw new Error('the list cannot be asked for');
      const of: Asked = { paymentId, refundId: '', ask: { operationId }, reference: '' } as Asked;
      const look = async (actor: string) => {
        fake.scripts.listRefunds.script(listed(one));
        await ask(of, actor);
      };
      await look(STAFF);
      expect(await refusal(paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
      await record(paymentId);
      expect((await paymentOf(paymentId)).state).toBe('PARTIALLY_REFUNDED');
      await look(OTHER_STAFF);
      await closeItems(paymentId, OTHER_STAFF);
      expect(await openKinds(paymentId)).toEqual([]);
      // it fails afterwards: the same question is offered again, and nothing is refunded before it is answered
      await reportByHand(one, 'DECLINED');
      expect(await openKinds(paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      expect((await paymentOf(paymentId)).refund_list_operation_id).toBe(operationId);
      expect(await refusal(paymentId, STAFF)).toEqual(NOT_CHECKED);
      await look(OTHER_STAFF);
      await expect(askRefund(paymentId, STAFF)).resolves.toBeDefined();
      expect(fake.scripts.capture.callCount).toBe(1);
    });

    test('two of them, one after the other; together they may give back the whole charge', async () => {
      const of = await plainNo('declined');
      const charged = lastAmount(await paymentOf(of.paymentId));
      await check(of, 'declined', [byHand(usd(2_000n)), byHand(usd(charged - 2_000n))]);
      await record(of.paymentId);
      await record(of.paymentId);
      expect((await paymentOf(of.paymentId)).state).toBe('REFUNDED');
    });

    test('more than the charge, or the whole charge in one step: nothing is recorded and the item stays', async () => {
      for (const [over, code] of [
        [1n, 'REFUND_EXCEEDS_REFUNDABLE'],
        [0n, 'FULL_REFUND_FROM_CAPTURED'],
      ] as const) {
        const of = await plainNo('declined');
        const charged = lastAmount(await paymentOf(of.paymentId));
        await check(of, 'declined', [byHand(usd(charged + over))]);
        expect(
          JSON.stringify(await refusedRecord(() => record(of.paymentId), of.paymentId)),
        ).toContain(code);
        expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
        await closeItems(of.paymentId, OTHER_STAFF);
        expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
      }
    });

    test('a newer look replaces what an earlier one found; a list that was not whole does not', async () => {
      const of = await plainNo('declined');
      const one = byHand();
      await check(of, 'declined', [one]);
      const [old] = await foundOf(of.paymentId);
      if (old === undefined) throw new Error('nothing was found');
      fake.scripts.getPaymentStatus.script(nothingOf(of, 'declined'));
      fake.scripts.listRefunds.script(succeed({ complete: false }));
      await ask(of, STAFF);
      expect(await foundOf(of.paymentId)).toEqual([old]);
      await check(of, 'declined', [one], OTHER_STAFF);
      expect(await refusedRecord(() => recordNamed(of.paymentId, old), of.paymentId)).toMatchObject(
        {
          reason: 'READ_REPLACED',
        },
      );
      // the roles changed with the newer look
      expect(
        await refusedRecord(() => record(of.paymentId, OTHER_STAFF), of.paymentId),
      ).toMatchObject({
        reason: 'SECOND_PERSON_NEEDED',
      });
      await record(of.paymentId, STAFF);
      // and once the list agreed there is nothing to record
      await check(of, 'declined', [one]);
      expect(await foundOf(of.paymentId)).toEqual([]);
    });

    test('a report since the look says that it failed: refused', async () => {
      const of = await plainNo('declined');
      const one = byHand();
      await check(of, 'declined', [one]);
      await reportByHand(one, 'DECLINED');
      expect(await refusedRecord(() => record(of.paymentId), of.paymentId)).toMatchObject({
        reason: 'REPORT_DISAGREES',
      });
    });

    // G-COM-005-39: each step comes after the one before it, although every time of what is there is ahead of it
    test('the clock is set back between the steps: reports and looks still count in the order they came', async () => {
      const setBack = (paymentId: string) => inTx((tx) => clockWasAhead(tx, paymentId));
      const paymentId = await captured();
      await setBack(paymentId);
      const one = byHand();
      await reportByHand(one);
      const operationId = (await paymentOf(paymentId)).refund_list_operation_id;
      if (operationId === undefined) throw new Error('the list cannot be asked for');
      const of: Asked = { paymentId, refundId: '', ask: { operationId }, reference: '' } as Asked;
      const look = async (actor: string, ...shownNow: Shown[]) => {
        await setBack(paymentId);
        fake.scripts.listRefunds.script(listed(...shownNow));
        await ask(of, actor);
      };
      // the newest look decides what is offered
      await look(STAFF, one, byHand());
      expect(await foundOf(paymentId)).toHaveLength(2);
      await look(STAFF, one);
      expect(await foundOf(paymentId)).toHaveLength(1);
      await setBack(paymentId);
      await record(paymentId);
      await look(OTHER_STAFF, one);
      await closeItems(paymentId, OTHER_STAFF);
      // a report that it failed, and then a look that shows it as failed: each is the last word until a newer look
      await setBack(paymentId);
      await reportByHand(one, 'DECLINED');
      expect(await refusal(paymentId, STAFF)).toEqual(NOT_CHECKED);
      await look(OTHER_STAFF, { ...one, status: 'DECLINED' });
      expect(await refusal(paymentId, STAFF)).toEqual(NOT_CHECKED);
      await look(OTHER_STAFF, one);
      await closeItems(paymentId, OTHER_STAFF);
      await expect(askRefund(paymentId, STAFF)).resolves.toBeDefined();
    });

    test('G-COM-005-39: a look that the version before the counter makes during a deploy ends the one before it, and offers nothing itself', async () => {
      const of = await plainNo('declined');
      const one = byHand();
      await check(of, 'declined', [one]);
      expect(await foundOf(of.paymentId)).toHaveLength(1);
      for (const now of [[one], []]) {
        await check(of, 'declined', now);
        await inTx((tx) => keptByOldVersion(tx, of));
        expect(await foundOf(of.paymentId)).toEqual([]);
      }
      expect(await refusal(of.paymentId, OTHER_STAFF)).toHaveProperty('precondition');
      await check(of, 'declined', [one]);
      await record(of.paymentId);
    });

    test('the same for a report that it failed, before it is recorded: refused', async () => {
      const of = await plainNo('declined');
      const one = byHand();
      await check(of, 'declined', [one]);
      await inTx((tx) => clockWasAhead(tx, of.paymentId));
      await reportByHand(one, 'DECLINED');
      expect(await refusedRecord(() => record(of.paymentId), of.paymentId)).toMatchObject({
        reason: 'REPORT_DISAGREES',
      });
    });

    test('a refund that Fixora asked for is undecided: it may be that very one, so it is settled first', async () => {
      const of = await plainNo('declined');
      const one = byHand();
      await check(of, 'declined', [one]);
      await closeItems(of.paymentId, OTHER_STAFF);
      // something says since that the declined one was paid after all
      await report({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: of.reference,
        amount: FIFTY,
        occurredAt: AT,
        operationId: of.ask.operationId,
      });
      expect(await refusedRecord(() => record(of.paymentId), of.paymentId)).toMatchObject({
        reason: 'OTHER_REQUEST_UNDECIDED',
      });
    });

    test('a dispute of the payment is recorded: nothing is recorded beside it', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined', [byHand()]);
      await report({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        providerReference: `dp_${randomUUID().slice(0, 12)}`,
        amount: FIFTY,
        occurredAt: AT,
        dispute: { stage: 'OPENED', disputedReference: lastCharge },
      });
      expect((await paymentOf(of.paymentId)).state).toBe('DISPUTED');
      expect((await refusedRecord(() => record(of.paymentId), of.paymentId)).code).toBe(
        'COMMERCE_INVALID_STATE_TRANSITION',
      );
    });

    test('pending ones, and ones that a request of Fixora names, are never offered', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined', [
        shown('re_pending', 'PENDING'),
        shown(of.reference, 'SUCCEEDED'),
      ]);
      expect(await foundOf(of.paymentId)).toEqual([]);
    });

    test('never the payer or a member of the company, and never twice at once', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined', [byHand()]);
      const member = randomUUID();
      const { payer_user_id: payer, payee_organization_id: company } = await paymentOf(
        of.paymentId,
      );
      world.memberships.set(member, [company]);
      for (const party of [payer, member]) {
        expect((await refusedRecord(() => record(of.paymentId, party), of.paymentId)).code).toBe(
          'COMMERCE_ACTOR_NOT_PERMITTED',
        );
      }
      const both = await Promise.allSettled([record(of.paymentId), record(of.paymentId)]);
      expect(both.filter((one) => one.status === 'fulfilled')).toHaveLength(1);
      const { refunds } = await paymentOf(of.paymentId);
      expect(refunds.filter((r) => r.status === 'COMPLETED')).toHaveLength(1);
    });

    test('the database holds that they are two people and that it is recorded once; the tables are append only', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined', [byHand()]);
      await record(of.paymentId);
      await check(of, 'declined', []);
      for (const table of ['found_refunds', 'found_refund_records', 'found_refund_looks']) {
        for (const statement of [
          `UPDATE commerce.${table} SET payment_id = payment_id`,
          `DELETE FROM commerce.${table}`,
          `TRUNCATE commerce.${table} CASCADE`,
        ]) {
          await expect(inTx((tx) => tx.query(statement))).rejects.toBeDefined();
        }
      }
      await expect(
        inTx((tx) =>
          tx.query(
            `INSERT INTO commerce.found_refund_records
               (found_refund_id, payment_id, read_by_user_id, refund_id, confirmed_by_user_id,
                provider, provider_reference)
             SELECT f.id, f.payment_id, f.read_by_user_id, r.id, f.read_by_user_id, 'scripted',
                    f.provider_reference
               FROM commerce.found_refunds f JOIN commerce.refunds r ON r.payment_id = f.payment_id
              WHERE f.payment_id = $1 AND r.id = $2`,
            [of.paymentId, of.refundId],
          ),
        ),
      ).rejects.toMatchObject({
        cause: { constraint: 'found_refund_records_two_people_check' },
      });
    });

    /** A declined refund that is owed, and one of the same amount made by hand, recorded, seen by both and closed. */
    async function settledByHand() {
      const of = await plainNo('declined');
      const one = byHand(FIFTY);
      await check(of, 'declined', [one]);
      await record(of.paymentId);
      await check(of, 'declined', [one]);
      await closeItems(of.paymentId, OTHER_STAFF);
      const { refunds } = await paymentOf(of.paymentId);
      const refundId = refunds.find((r) => r.id !== of.refundId)?.id;
      return { of, one, refundId };
    }
    const inQuestion = async (paymentId: string) =>
      (await paymentOf(paymentId)).refunds.filter((r) => r.in_question === true).map((r) => r.id);

    test('one that fails after the list agreed and every item was closed: a person is told, and nothing more goes out', async () => {
      const { of, one, refundId } = await settledByHand();
      expect(await openKinds(of.paymentId)).toEqual([]);
      expect(await inQuestion(of.paymentId)).toEqual([]);
      await reportByHand(one, 'DECLINED');
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      expect(await inQuestion(of.paymentId)).toEqual([refundId]);
      for (const actor of [STAFF, OTHER_STAFF]) {
        expect(await refusal(of.paymentId, actor, 1_000)).toBeDefined();
      }
      // the alert is all that tells of it, so nobody closes it while that is the last word
      expect((await appRejection(closeItems(of.paymentId, OTHER_STAFF))).details).toMatchObject({
        reason: 'CONFIRMATION_WAITING',
      });
      // the same report again opens nothing more, but whoever loaded the item before it looks again (G-COM-005-15)
      const itemVersion = async () =>
        (await paymentOf(of.paymentId)).reconciliation_items.find((i) => i.status === 'OPEN')
          ?.version;
      const before = await itemVersion();
      if (before === undefined) throw new Error('no open item');
      await reportByHand(one, 'DECLINED');
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      expect(await itemVersion()).toBe(before + 1);
      // the provider's list shows it as failed too: nothing changes
      await check(of, 'declined', [{ ...one, status: 'DECLINED' }]);
      expect(await inQuestion(of.paymentId)).toEqual([refundId]);
      expect(await refusal(of.paymentId, OTHER_STAFF, 1_000)).toBeDefined();
      expect(sent()).toBe(1);
      // until the list shows it as paid again
      await check(of, 'declined', [one]);
      const alert = (await paymentOf(of.paymentId)).reconciliation_items.find(
        (i) => i.status === 'OPEN',
      );
      if (alert === undefined) throw new Error('no alert');
      // whoever recorded it had a part in that money, so another person confirms how the alert ended
      expect(
        await appRejection(inTx((tx) => confirmAlertAs(app, tx, person(OTHER_STAFF), alert))),
      ).toMatchObject({ details: { reason: 'OWN_ACT' } });
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await inQuestion(of.paymentId)).toEqual([]);
      expect(await refusal(of.paymentId, STAFF, 1_000)).toEqual(SECOND_PERSON);
      await expect(askRefund(of.paymentId, OTHER_STAFF, 1_000)).resolves.toBeDefined();
    });

    test('it failed: it is not money that the customer certainly has back', async () => {
      const { of, one } = await settledByHand();
      const amount = async () => (await back(of.paymentId))[1];
      expect(await amount()).toBe(5_000n);
      await reportByHand(one, 'DECLINED');
      expect(await amount()).toBe(0n);
      // a list that shows it as failed too is no answer that it was paid
      await check(of, 'declined', [{ ...one, status: 'DECLINED' }]);
      expect(await amount()).toBe(0n);
      await check(of, 'declined', [one]);
      expect(await amount()).toBe(5_000n);
    });

    /** Whether the homeowner certainly has the whole charge back, and how much of it. */
    async function back(paymentId: string) {
      const runtime = runtimeFor(db(), world, fake.providers);
      return inTx(async (tx) => {
        const payment = await runtime.payments.loadPayment(tx, paymentId);
        if (payment === undefined) throw new Error('no payment');
        return [
          await isGivenBack(runtime, tx, payment),
          (await certainlyBack(runtime, tx, payment)).amountMinor,
        ] as const;
      });
    }

    test.each<readonly [string, (one: Shown) => Shown[], boolean]>([
      ['shows it as failed', (one) => [{ ...one, status: 'DECLINED' }], false],
      ['does not have it any more', () => [], false],
      ['shows it with another amount', (one) => [{ ...one, amount: usd(1n) }], false],
      [
        'shows it as failed, as a report did before it was found',
        (one) => [{ ...one, status: 'DECLINED' }],
        true,
      ],
    ])(
      'no report, but the list %s: it is in question, and the alert stays',
      async (_what, later, reportedBefore) => {
        const of = await plainNo('declined');
        const one = byHand(FIFTY);
        if (reportedBefore) await reportByHand(one, 'DECLINED');
        await check(of, 'declined', [one]);
        await record(of.paymentId);
        await check(of, 'declined', [one]);
        await closeItems(of.paymentId, OTHER_STAFF);
        const refundId = (await paymentOf(of.paymentId)).refunds.find(
          (r) => r.id !== of.refundId,
        )?.id;
        expect(await inQuestion(of.paymentId)).toEqual([]);
        expect(await back(of.paymentId)).toEqual([false, 5_000n]);

        await check(of, 'declined', later(one));
        expect(await inQuestion(of.paymentId)).toEqual([refundId]);
        expect(await back(of.paymentId)).toEqual([false, 0n]);
        expect(await refusal(of.paymentId, OTHER_STAFF, 1_000)).toBeDefined();
        expect((await appRejection(closeItems(of.paymentId, OTHER_STAFF))).details).toMatchObject({
          reason: 'CONFIRMATION_WAITING',
        });
        // a list that was not read to its end says nothing
        fake.scripts.getPaymentStatus.script(nothingOf(of, 'declined'));
        fake.scripts.listRefunds.script(succeed({ complete: false }));
        await ask(of, STAFF);
        expect(await back(of.paymentId)).toEqual([false, 0n]);

        await check(of, 'declined', [one]);
        await closeItems(of.paymentId, OTHER_STAFF);
        expect(await inQuestion(of.paymentId)).toEqual([]);
        expect(await back(of.paymentId)).toEqual([false, 5_000n]);
        await expect(askRefund(of.paymentId, OTHER_STAFF, 1_000)).resolves.toBeDefined();
      },
    );

    test('the whole charge was given back, and the list shows one of them as failed: it is not given back', async () => {
      const of = await plainNo('declined');
      const charged = lastAmount(await paymentOf(of.paymentId));
      const both = [byHand(TWENTY), byHand(usd(charged - 2_000n))] as const;
      await check(of, 'declined', both);
      await record(of.paymentId);
      await record(of.paymentId);
      await check(of, 'declined', both);
      await closeItems(of.paymentId, OTHER_STAFF);
      expect((await paymentOf(of.paymentId)).state).toBe('REFUNDED');
      expect(await back(of.paymentId)).toEqual([true, charged]);
      await check(of, 'declined', [{ ...both[0], status: 'DECLINED' }, both[1]]);
      // only that one is in question
      expect(await back(of.paymentId)).toEqual([false, charged - 2_000n]);
      expect(await inQuestion(of.paymentId)).toHaveLength(1);
    });

    test('another refund made by hand is found later: the recorded one is not in question for that', async () => {
      const { of, one } = await settledByHand();
      const other = byHand();
      await check(of, 'declined', [one, other]);
      expect(await inQuestion(of.paymentId)).toEqual([]);
      await record(of.paymentId);
      expect(await back(of.paymentId)).toEqual([false, 7_000n]);
    });

    test('the alert is not under an unknown payment: the sweep opens no second item', async () => {
      const { of, one } = await settledByHand();
      await reportByHand(one, 'DECLINED');
      const later = new Date(world.now.getTime() + 60 * 60_000);
      await app.jobs.reconcileProviderFacts({ now: later, factBatch: 1000, intentBatch: 1000 });
      const { rows } = await inTx((tx) =>
        tx.query(
          `SELECT s.outcome, i.kind, i.payment_id
             FROM commerce.provider_events e
             JOIN commerce.provider_event_fact_sweeps s ON s.provider_event_id = e.id
             LEFT JOIN commerce.reconciliation_items i ON i.provider_event_id = e.id
            WHERE e.provider_object_reference = $1`,
          [one.providerReference],
        ),
      );
      expect(rows).toEqual([
        {
          outcome: 'RECONCILIATION',
          kind: 'PROVIDER_ANSWER_CONFLICT',
          payment_id: of.paymentId,
        },
      ]);
    });

    test('recorded while somebody else was still being shown the list: that list says nothing about it', async () => {
      const of = await plainNo('declined');
      const one = byHand();
      const slow = await slowCheck(of, STAFF);
      await check(of, 'declined', [one]);
      await record(of.paymentId);
      await slow([]);
      expect(await inQuestion(of.paymentId)).toEqual([]);
      // asked after it was recorded, the same answer does
      await check(of, 'declined', []);
      expect(await inQuestion(of.paymentId)).toHaveLength(1);
    });

    test('the last two alerts are closed at the same moment: one of them stays', async () => {
      const { of, one } = await settledByHand();
      const other = byHand(usd(1_000n));
      const later = await askRefund(of.paymentId, OTHER_STAFF, 1_000);
      fake.scripts.refund.script(answer('DECLINED', later.reference, null));
      await app.providerCalls.advance(later.ask);
      await check(later, 'declined', [one, other]);
      await record(of.paymentId);
      await check(later, 'declined', [one, other]);
      await closeItems(of.paymentId, OTHER_STAFF);
      // each under the request that was asked about when it was found
      await reportByHand(one, 'DECLINED');
      await reportByHand(other, 'DECLINED');
      const alerts = (await paymentOf(of.paymentId)).reconciliation_items.filter(
        (item) => item.status === 'OPEN',
      );
      expect(alerts.map((item) => item.kind)).toEqual([
        'PROVIDER_ANSWER_CONFLICT',
        'PROVIDER_ANSWER_CONFLICT',
      ]);
      const close = (item: (typeof alerts)[number]) =>
        inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(OTHER_STAFF),
            paymentId: of.paymentId,
            reconciliationItemId: item.id,
            reason: 'looked at it',
            expectedVersion: item.version,
          }),
        );
      const waiting = async () =>
        (
          await inTx((tx) =>
            tx.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`,
            ),
          )
        ).rows[0]?.n ?? 0;
      // both have come as far as the payment before either goes on
      const both = await inTx(async (tx) => {
        await runtimeFor(db(), world, fake.providers).payments.lockPayment(tx, of.paymentId);
        const closing = Promise.allSettled(alerts.map(close));
        await expect.poll(waiting, { timeout: 20_000 }).toBe(2);
        return { closing };
      });
      const ended = await both.closing;
      expect(ended.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
    });

    test('the same refund of the provider is recorded on one payment only', async () => {
      const one = byHand();
      const [first, second] = [await plainNo('declined'), await plainNo('declined')];
      await check(first, 'declined', [one]);
      await check(second, 'declined', [one]);
      await record(first.paymentId);
      expect(await refusedRecord(() => record(second.paymentId), second.paymentId)).toMatchObject({
        reason: 'RESOLVED',
      });
      // and at the same moment, on two others
      const other = byHand();
      const [third, fourth] = [await plainNo('declined'), await plainNo('declined')];
      await check(third, 'declined', [other]);
      await check(fourth, 'declined', [other]);
      const both = await Promise.allSettled([record(third.paymentId), record(fourth.paymentId)]);
      expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    });

    test('recording it is told once, as done by the second person', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined', [byHand()]);
      appended = [];
      await record(of.paymentId);
      const { refunds, work_order_id: workOrderId } = await paymentOf(of.paymentId);
      expect(
        appended.filter((e) => e.event_type === 'fixora.commerce.refund_completed'),
      ).toMatchObject([
        {
          actor_id: OTHER_STAFF,
          payload: {
            payment_id: of.paymentId,
            work_order_id: workOrderId,
            refund_id: refunds.find((r) => r.id !== of.refundId)?.id,
            amount: { amount_minor: 2_000, currency: 'USD' },
            payment_state: 'PARTIALLY_REFUNDED',
          },
        },
      ]);
    });
  });

  describe('G-COM-005-39: what came first is counted, whatever the clock says', () => {
    const setBack = (of: Asked) => inTx((tx) => clockWasAhead(tx, of.paymentId));

    test('a report after the clock was set back: the check before it does not count, a new one does', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined');
      await setBack(of);
      await reportUnconnected();
      expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
      await check(of, 'declined');
      expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
      await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
    });

    test('the same just before the send: it is not sent', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined');
      const second = await askRefund(of.paymentId, OTHER_STAFF);
      await setBack(of);
      await reportUnconnected();
      await app.providerCalls.advance(second.ask);
      expect(sent()).toBe(1);
    });

    test('a check that is not clear, after the clock was set back, ends the clear one before it', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined');
      await setBack(of);
      await check(of, 'declined', UNKNOWN);
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
      // and a clear one ends that, although every time of the earlier ones is ahead of it
      await setBack(of);
      await check(of, 'declined');
      expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
      await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
    });

    /** The report is stored, and its transaction ends only when the returned function is called. */
    async function reportHeldOpen() {
      let stored: () => void = () => undefined;
      let commit: () => void = () => undefined;
      const isStored = new Promise<void>((resolve) => (stored = resolve));
      const mayCommit = new Promise<void>((resolve) => (commit = resolve));
      const done = reportUnconnected(async () => {
        stored();
        await mayCommit;
      });
      done.catch(() => undefined);
      await Promise.race([isStored, done]);
      return async () => {
        commit();
        await done;
      };
    }

    test('numbers and commits cross: a check that began after the report arrived counts, although the report is saved last', async () => {
      const of = await plainNo('declined');
      const commit = await reportHeldOpen();
      await check(of, 'declined');
      await commit();
      // the provider was asked after its report had arrived, so its list knew of it
      expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
      await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
    });

    test('and the other way round: a check that began before the report arrived does not, although it is saved last', async () => {
      const of = await plainNo('declined');
      const slow = await slowCheck(of, STAFF);
      const commit = await reportHeldOpen();
      await slow([]);
      await commit();
      expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
    });

    /** A row as the version before the counter wrote it. */
    const withoutNumber = (
      table: 'refund_checks' | 'provider_event_facts' | 'provider_call_intents',
      column: string,
    ) =>
      inTx(async (tx) => {
        await tx.query('SET LOCAL session_replication_role = replica');
        await tx.query(
          `UPDATE commerce.${table} SET ${column} = NULL WHERE ${column} =
             (SELECT max(${column}) FROM commerce.${table})`,
        );
      });

    test('a check whose start has no number does not count, whatever its time, beside a report or alone', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined');
      await inTx((tx) => keptByOldVersion(tx, of));
      expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
      await reportUnconnected();
      await check(of, 'declined');
      await inTx((tx) => keptByOldVersion(tx, of));
      await setBack(of);
      expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
      await check(of, 'declined');
      await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
    });

    test('a report without a number is older than a numbered check; two rows without one keep the order of their times', async () => {
      const of = await plainNo('declined');
      // everything up to the report is from before the counter
      await withoutNumber('provider_call_intents', 'asked_no');
      await check(of, 'declined');
      await withoutNumber('refund_checks', 'started_no');
      await withoutNumber('refund_checks', 'kept_no');
      await reportUnconnected();
      await withoutNumber('provider_event_facts', 'stored_no');
      expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
      await check(of, 'declined');
      expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
      await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
    });

    test('every change of a request takes a new number, also when the statement names none', async () => {
      const of = await askRefund(await captured());
      const change = async () =>
        (
          await inTx((tx) =>
            tx.query<{ asked: string; changed: string }>(
              `UPDATE commerce.provider_call_intents SET updated_at = now() WHERE operation_id = $1
                RETURNING asked_no::text AS asked, changed_no::text AS changed`,
              [of.ask.operationId],
            ),
          )
        ).rows[0];
      const [first, second] = [await change(), await change()];
      expect(Number(first?.changed)).toBeGreaterThan(Number(first?.asked));
      expect(Number(second?.changed)).toBeGreaterThan(Number(first?.changed));
    });

    test('no session keeps numbers for itself: what one connection takes later is always the higher number', async () => {
      const { rows } = await inTx((tx) =>
        tx.query<{ cache: string; cycles: boolean }>(
          `SELECT seqcache::text AS cache, seqcycle AS cycles FROM pg_sequence
            WHERE seqrelid = 'platform.event_order_seq'::regclass`,
        ),
      );
      expect(rows).toEqual([{ cache: '1', cycles: false }]);
    });
  });

  describe('RC-10: the list as a whole, whatever became of the refund that was asked about', () => {
    /** The provider shows this refund as paid, and these others beside it. */
    async function foundPaid(of: Asked, others: readonly Shown[], actor = STAFF) {
      fake.scripts.getPaymentStatus.script(
        succeed({
          found: true,
          subject: 'REFUND',
          status: 'SUCCEEDED',
          providerReference: of.reference,
          amount: FIFTY,
          occurredAt: AT,
        }),
      );
      fake.scripts.listRefunds.script(listed(shown(of.reference, 'SUCCEEDED'), ...others));
      return ask(of, actor);
    }
    async function confirmPaid(of: Asked, actor = STAFF) {
      const payment = await paymentOf(of.paymentId);
      const read = payment.intents.find(
        (i) => i.operation_id === of.ask.operationId,
      )?.provider_read;
      await inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(actor),
          paymentId: of.paymentId,
          operationId: of.ask.operationId,
          action: 'CONFIRM',
          reason: 'the provider shows it as paid',
          expectedVersion: payment.version,
          providerReadId: read?.id,
        }),
      );
    }
    const reportPaid = (of: Asked) =>
      report({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: of.reference,
        amount: FIFTY,
        occurredAt: AT,
        operationId: of.ask.operationId,
      });
    async function readList(of: Asked, refunds: readonly Shown[], actor = STAFF) {
      fake.scripts.listRefunds.script(listed(...refunds));
      return ask(of, actor);
    }
    const listToAsk = async (of: Asked) =>
      (await paymentOf(of.paymentId)).refund_list_operation_id ?? null;

    test('nothing else in the list: once it is confirmed, the same person may refund more', async () => {
      const of = await plainNo('declined');
      await foundPaid(of, []);
      expect(await openKinds(of.paymentId)).not.toContain('PROVIDER_ANSWER_CONFLICT');
      await confirmPaid(of);
      expect(await openKinds(of.paymentId)).toEqual([]);
      expect(await listToAsk(of)).toBeNull();
      expect(await appRejection(readList(of, []))).toMatchObject({
        details: { reason: 'RESOLVED' },
      });
      await expect(askRefund(of.paymentId, STAFF, 2_000)).resolves.toBeDefined();
    });

    test('something else in it: a person is told, before and after the confirmation, and the list is asked for again', async () => {
      const of = await plainNo('declined');
      await foundPaid(of, UNKNOWN);
      expect(await openKinds(of.paymentId)).toEqual(
        expect.arrayContaining(['CONFIRMATION_REQUIRED', 'PROVIDER_ANSWER_CONFLICT']),
      );
      expect(await listToAsk(of)).toBeNull();
      await confirmPaid(of);
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      expect(await listToAsk(of)).toBe(of.ask.operationId);
      await closeItems(of.paymentId, OTHER_STAFF);
      for (const actor of [STAFF, OTHER_STAFF]) {
        expect(await refusal(of.paymentId, actor, 2_000)).toEqual(NOT_CHECKED);
      }
      // still there: told again
      const own = shown(of.reference, 'SUCCEEDED');
      expect(await readList(of, [own, ...UNKNOWN])).toMatchObject({
        reconciliationKind: 'PROVIDER_ANSWER_CONFLICT',
      });
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await refusal(of.paymentId, OTHER_STAFF, 2_000)).toEqual(NOT_CHECKED);
      // not whole: that proves nothing
      fake.scripts.listRefunds.script(succeed({ complete: false }));
      await ask(of, STAFF);
      expect(await refusal(of.paymentId, OTHER_STAFF, 2_000)).toEqual(NOT_CHECKED);
      // it agrees now: another person than the one who looked may refund
      await readList(of, [own, shown('re_other', 'DECLINED')]);
      // it stays askable until a second person saw it as well, who may be needed (below)
      expect(await listToAsk(of)).toBe(of.ask.operationId);
      expect(await refusal(of.paymentId, STAFF, 2_000)).toEqual(SECOND_PERSON);
      expect(sent()).toBe(1);
      await expect(askRefund(of.paymentId, OTHER_STAFF, 2_000)).resolves.toBeDefined();
    });

    /** Recorded as paid while the list did not agree; every item is closed. */
    async function paidInDoubt() {
      const of = await plainNo('declined');
      await foundPaid(of, UNKNOWN);
      await confirmPaid(of);
      await closeItems(of.paymentId, OTHER_STAFF);
      return { of, own: shown(of.reference, 'SUCCEEDED') };
    }
    const sendAgain = async (of: Asked, actor: string) => {
      const { version } = await paymentOf(of.paymentId);
      return inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(actor),
          paymentId: of.paymentId,
          operationId: of.ask.operationId,
          action: 'SEND_AGAIN',
          reason: 'the check is done',
          expectedVersion: version,
        }),
      );
    };

    test('a further refund that waits is never stuck: whoever asked for it looked again, and a third person still can', async () => {
      const { of, own } = await paidInDoubt();
      await readList(of, [own], STAFF);
      const further = await askRefund(of.paymentId, OTHER_STAFF, 2_000);
      await reportUnconnected();
      await app.providerCalls.advance(further.ask);
      expect(sent()).toBe(1);
      expect((await appRejection(sendAgain(further, STAFF))).details).toEqual(NOT_CHECKED);
      // the person who asked for it is the only one who looked since
      await readList(of, [own], OTHER_STAFF);
      for (const actor of [STAFF, OTHER_STAFF, THIRD_STAFF]) {
        expect((await appRejection(sendAgain(further, actor))).details).toEqual(NOT_CHECKED);
      }
      expect(await listToAsk(of)).toBe(of.ask.operationId);
      await readList(of, [own], THIRD_STAFF);
      expect(await listToAsk(of)).toBeNull();
      fake.scripts.refund.script(answer('SUCCEEDED', further.reference, usd(2_000n)));
      const asked = followUpOf(await sendAgain(further, STAFF));
      expect(await app.providerCalls.advance(asked, { resolverUserId: STAFF })).toMatchObject({
        kind: 'APPLIED',
      });
      expect(sent()).toBe(2);
    });

    test('the list agreed again before the refund is confirmed: no new conflict, and a second person may still look', async () => {
      const of = await plainNo('declined');
      await foundPaid(of, UNKNOWN);
      expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
      await foundPaid(of, []);
      await confirmPaid(of, THIRD_STAFF);
      expect(await openKinds(of.paymentId)).toEqual([]);
      expect(await listToAsk(of)).toBe(of.ask.operationId);
    });

    test('one person who looks twice is one person', async () => {
      const { of, own } = await paidInDoubt();
      await readList(of, [own], STAFF);
      await readList(of, [own], STAFF);
      expect(await listToAsk(of)).toBe(of.ask.operationId);
      expect(await refusal(of.paymentId, STAFF, 2_000)).toEqual(SECOND_PERSON);
      await readList(of, [own], OTHER_STAFF);
      expect(await listToAsk(of)).toBeNull();
      expect(await appRejection(readList(of, [own], THIRD_STAFF))).toMatchObject({
        details: { reason: 'RESOLVED' },
      });
    });

    test('a report that nothing connects, after the list agreed: it is looked at again', async () => {
      const { of, own } = await paidInDoubt();
      await readList(of, [own], STAFF);
      await readList(of, [own], THIRD_STAFF);
      expect(await listToAsk(of)).toBeNull();
      await reportUnconnected();
      expect(await refusal(of.paymentId, OTHER_STAFF, 2_000)).toEqual(NOT_CHECKED);
      expect(await listToAsk(of)).toBe(of.ask.operationId);
      await readList(of, [own], STAFF);
      await expect(askRefund(of.paymentId, OTHER_STAFF, 2_000)).resolves.toBeDefined();
    });

    test('a look that began at the very moment the other one was kept does not count', async () => {
      const { of } = await paidInDoubt();
      await inTx((tx) =>
        tx.query(
          `INSERT INTO commerce.refund_checks
             (payment_id, operation_id, read_by_user_id, clear, refunds_shown, started_at, started_no)
           VALUES ($1, $2, $3, false, 'DIFFERENT', clock_timestamp(),
                   nextval('platform.event_order_seq'))`,
          [of.paymentId, of.ask.operationId, STAFF],
        ),
      );
      const kept = await inTx(async (tx) => {
        const { rows } = await tx.query<{ no: number }>(
          'SELECT max(kept_no)::int AS no FROM commerce.refund_checks WHERE operation_id = $1',
          [of.ask.operationId],
        );
        return rows[0]?.no ?? 0;
      });
      const look = (plus: number) =>
        inTx((tx) =>
          tx.query(
            `INSERT INTO commerce.refund_checks
               (payment_id, operation_id, read_by_user_id, clear, refunds_shown, started_at, started_no)
             VALUES ($1, $2, $3, false, 'AS_RECORDED', clock_timestamp(), $4)`,
            [of.paymentId, of.ask.operationId, STAFF, kept + plus],
          ),
        );
      await look(0);
      expect(await refusal(of.paymentId, OTHER_STAFF, 2_000)).toEqual(NOT_CHECKED);
      await look(1);
      await expect(askRefund(of.paymentId, OTHER_STAFF, 2_000)).resolves.toBeDefined();
    });

    test('a refund that is recorded while the provider is asked: the list says nothing about it', async () => {
      const of = await plainNo('declined');
      await check(of, 'declined', [], OTHER_STAFF);
      const further = await askRefund(of.paymentId, STAFF);
      const slow = await slowCheck(of, OTHER_STAFF);
      fake.scripts.refund.script(answer('SUCCEEDED', further.reference, FIFTY));
      expect(await app.providerCalls.advance(further.ask)).toMatchObject({ kind: 'APPLIED' });
      await slow([]);
      expect(await openKinds(of.paymentId)).not.toContain('PROVIDER_ANSWER_CONFLICT');
      expect(await listToAsk(of)).toBeNull();
      // it proves nothing either
      expect(await clearOf(of)).toEqual([true, false]);
      expect(await refusal(of.paymentId, STAFF, 1_000)).toEqual(NOT_CHECKED);
    });

    test('a refund recorded as paid takes that one question and nothing else', async () => {
      const { of } = await paidInDoubt();
      expect(await listToAsk(of)).toBe(of.ask.operationId);
      expect((await appRejection(sendAgain(of, STAFF))).details).toEqual({ reason: 'RESOLVED' });
      expect((await appRejection(confirmPaid(of, THIRD_STAFF))).details).toEqual({
        reason: 'RESOLVED',
      });
      expect(sent()).toBe(1);
    });

    test('the same with a report of that refund beside it', async () => {
      const of = await plainNo('declined');
      await foundPaid(of, UNKNOWN);
      await reportPaid(of);
      await confirmPaid(of);
      await closeItems(of.paymentId, OTHER_STAFF);
      for (const actor of [STAFF, OTHER_STAFF]) {
        expect(await refusal(of.paymentId, actor, 2_000)).toEqual(NOT_CHECKED);
      }
    });

    test('the list alone, asked for by two at once: the one that began earlier does not replace what the other kept', async () => {
      const of = await plainNo('declined');
      await foundPaid(of, UNKNOWN);
      await confirmPaid(of);
      await closeItems(of.paymentId, OTHER_STAFF);
      const own = shown(of.reference, 'SUCCEEDED');
      const slow = await slowCheck(of, OTHER_STAFF);
      await readList(of, [own, ...UNKNOWN]);
      await closeItems(of.paymentId, OTHER_STAFF);
      await slow([own]);
      expect(await refusal(of.paymentId, STAFF, 2_000)).toEqual(NOT_CHECKED);
      expect(sent()).toBe(1);
    });

    test('the other order: the answer kept last does not agree, so the look that ended before it does not count', async () => {
      const of = await plainNo('declined');
      await foundPaid(of, UNKNOWN);
      await confirmPaid(of);
      await closeItems(of.paymentId, OTHER_STAFF);
      const own = shown(of.reference, 'SUCCEEDED');
      const slow = await slowCheck(of, OTHER_STAFF);
      await readList(of, [own]);
      await slow([own, ...UNKNOWN]);
      await closeItems(of.paymentId, OTHER_STAFF);
      for (const actor of [STAFF, OTHER_STAFF, THIRD_STAFF]) {
        expect(await refusal(of.paymentId, actor, 2_000)).toEqual(NOT_CHECKED);
      }
      expect(sent()).toBe(1);
    });

    test('seen while another refund of the payment was asked about', async () => {
      const paymentId = await captured();
      const one = await plainNo('declined', paymentId);
      await check(one, 'declined', [], OTHER_STAFF);
      const two = await plainNo('declined', paymentId);
      await check(two, 'declined', UNKNOWN);
      await closeItems(paymentId, OTHER_STAFF);
      await check(one, 'declined', [shown(one.reference, 'DECLINED')], OTHER_STAFF);
      // the first is clear again; the second was not asked about since
      expect(await refusal(paymentId, STAFF, 2_000)).toEqual(NOT_CHECKED);
      await check(two, 'declined', [], OTHER_STAFF);
      await expect(askRefund(paymentId, STAFF, 2_000)).resolves.toBeDefined();
    });

    test.each<readonly [string, (reference: string) => Shown[]]>([
      ['is not there', () => []],
      ['is shown as declined', (reference) => [shown(reference, 'DECLINED')]],
    ])('a recorded refund %s: a person is told, and it is asked for again', async (_what, now) => {
      const paymentId = await captured();
      const paid = await askRefund(paymentId, STAFF, 5_000);
      fake.scripts.refund.script(answer('SUCCEEDED', paid.reference, FIFTY));
      await app.providerCalls.advance(paid.ask);
      const of = await plainNo('declined', paymentId);
      await closeItems(paymentId, OTHER_STAFF);
      expect(await check(of, 'declined', now(paid.reference))).toMatchObject({
        reconciliationKind: 'PROVIDER_ANSWER_CONFLICT',
      });
      expect(await openKinds(paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
      await closeItems(paymentId, OTHER_STAFF);
      expect(await refusal(paymentId, OTHER_STAFF, 2_000)).toEqual(NOT_CHECKED);
      await check(of, 'declined', [shown(paid.reference, 'SUCCEEDED')]);
      await expect(askRefund(paymentId, OTHER_STAFF, 2_000)).resolves.toBeDefined();
    });
  });

  test('RC-4: a request that ended without the provider’s own no needs a second person', async () => {
    const of = await askRefund(await captured());
    fake.scripts.refund.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'));
    await app.providerCalls.advance(of.ask);
    await inTx((tx) => ageTestPaymentCall(tx, of.ask.operationId, 24 * 3_600));
    // each question is followed by the one whether the request ever arrived (G-COM-002-16)
    fake.scripts.getPaymentStatus.script(
      ...Array.from({ length: 4 }, () => succeed({ found: false as const })),
    );
    fake.scripts.listRefunds.script(...Array.from({ length: 4 }, () => listed()));
    await ask(of, STAFF);
    await ask(of, STAFF);
    await closeItems(of.paymentId, OTHER_STAFF);
    expect(await clearOf(of)).toContain(true);
    expect(await refusal(of.paymentId, STAFF, 2_000)).toEqual(SECOND_PERSON);
    await expect(askRefund(of.paymentId, OTHER_STAFF, 2_000)).resolves.toBeDefined();
  });

  test('RC-5: held back just before the send: a person is told, the order to send says why, and it goes after the check', async () => {
    const of = await plainNo('refused');
    await check(of, 'refused');
    const second = await askRefund(of.paymentId, OTHER_STAFF);
    await reportUnconnected();
    await app.providerCalls.advance(second.ask);
    await app.jobs.reconcilePayments({ now: new Date(Date.now() + 3_600_000), batch: 1000 });
    expect(await openKinds(of.paymentId)).toContain('PROVIDER_CALL_NOT_SENT');
    const send = async () => {
      const { version } = await paymentOf(of.paymentId);
      return inTx((tx) =>
        app.commands.reconcilePayment(tx, {
          actor: person(STAFF),
          paymentId: of.paymentId,
          operationId: second.ask.operationId,
          action: 'SEND_AGAIN',
          reason: 'the check is done',
          expectedVersion: version,
        }),
      );
    };
    expect((await appRejection(send())).details).toEqual(NOT_CHECKED);
    // the one who asked for it checks alone: that is not another person
    await check(of, 'refused', [], OTHER_STAFF);
    expect((await appRejection(send())).details).toEqual(NOT_CHECKED);
    await check(of, 'refused', [], STAFF);
    fake.scripts.refund.script(answer('SUCCEEDED', second.reference, FIFTY));
    expect(
      await app.providerCalls.advance(followUpOf(await send()), { resolverUserId: STAFF }),
    ).toMatchObject({ kind: 'APPLIED' });
    expect(sent()).toBe(2);
  });

  test('another refund kept before any one read of this one: refused as a conflict, never by a fault', async () => {
    const refusedWith: string[] = [];
    for (let before = 1; ; before += 1) {
      const paymentId = await captured();
      const { version } = await paymentOf(paymentId);
      const seen = { reads: 0, writes: false, landed: false };
      const [outcome] = await Promise.allSettled([
        inTx((tx) => {
          const watched: Transaction = {
            query: async (sql, params) => {
              // from its first write on, this one holds the payment and nothing can land any more
              seen.writes ||= !/^\s*SELECT/i.test(sql);
              seen.reads += 1;
              if (!seen.writes && seen.reads === before) {
                seen.landed = true;
                await askRefund(paymentId, OTHER_STAFF);
              }
              return tx.query(sql, params);
            },
          };
          return app.commands.refundPayment(watched, {
            actor: person(STAFF),
            paymentId,
            expectedVersion: version,
            amount: { amount_minor: 5_000, currency: 'USD' },
            reason: 'part of the work was not done',
          });
        }),
      ]);
      expect((await paymentOf(paymentId)).refunds).toHaveLength(1);
      if (!seen.landed) break;
      if (outcome.status !== 'rejected') throw new Error('both refunds were kept');
      const { reason } = outcome as { reason: unknown };
      refusedWith.push(isAppError(reason) ? reason.code : String(reason));
    }
    expect(refusedWith.length).toBeGreaterThan(5);
    expect(new Set(refusedWith)).toEqual(
      new Set(['VERSION_CONFLICT', 'COMMERCE_PRECONDITION_NOT_MET']),
    );
  });

  test('a check is kept as it was made', async () => {
    const of = await plainNo('declined');
    await check(of, 'declined');
    for (const change of [
      'UPDATE commerce.refund_checks SET clear = false',
      'DELETE FROM commerce.refund_checks',
      'TRUNCATE commerce.refund_checks',
    ]) {
      await expect(inTx((tx) => tx.query(change))).rejects.toThrow();
    }
  });
});
