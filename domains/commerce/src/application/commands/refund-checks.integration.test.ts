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
import { reconciliationRepository } from '../../infrastructure/repositories/records-repositories.js';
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
import { closeItem } from './advance.js';
import { toPaymentDto } from '../queries/dto.js';
import { readPaymentFacts } from '../queries/facts.js';
import { certainlyBack, isGivenBack } from './given-back.js';
import { earlierRequestInTheWay } from './earlier-requests.js';
import { refundsFitTheCharge } from './refund-attempts.js';
import { uncheckedRefundInTheWay } from './refund-checks.js';
import { refundsThatMayTakeMoney } from './refund-unpaid.js';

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

    const minuteLater = () => {
      world.now = new Date(world.now.getTime() + 60_000);
    };
    /** A declined refund that is owed, and one of the same amount made by hand, recorded, seen by both and closed. */
    async function settledByHand() {
      const of = await plainNo('declined');
      minuteLater();
      const one = byHand(FIFTY);
      await check(of, 'declined', [one]);
      await record(of.paymentId);
      await check(of, 'declined', [one]);
      await closeItems(of.paymentId, OTHER_STAFF);
      minuteLater();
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

    test('two of them fail: each has an alert of its own, and neither is closed for the other', async () => {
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
      expect(ended.map((r) => r.status)).toEqual(['rejected', 'rejected']);
      expect(await openKinds(of.paymentId)).toEqual([
        'PROVIDER_ANSWER_CONFLICT',
        'PROVIDER_ANSWER_CONFLICT',
      ]);
    });

    test('a command that settles another doubt closes its alert with it: a new one is opened at once', async () => {
      const { of, one, refundId } = await settledByHand();
      await reportByHand(one, 'DECLINED');
      const alerts = async () =>
        (await paymentOf(of.paymentId)).reconciliation_items
          .filter((i) => i.kind === 'PROVIDER_ANSWER_CONFLICT' && i.status === 'OPEN')
          .map((i) => i.id);
      const [alert, ...others] = await alerts();
      if (alert === undefined) throw new Error('no alert');
      expect(others).toEqual([]);
      const runtime = runtimeFor(db(), world, fake.providers);
      await inTx(async (tx) => {
        await runtime.payments.lockPayment(tx, of.paymentId);
        await closeItem(runtime, tx, alert, OTHER_STAFF);
      });
      const after = await alerts();
      expect(after).toHaveLength(1);
      expect(after).not.toContain(alert);
      expect(await inQuestion(of.paymentId)).toEqual([refundId]);
      // answered, it is closed like any other, and nothing new is opened
      await check(of, 'declined', [one]);
      await closeItems(of.paymentId, OTHER_STAFF);
      expect(await alerts()).toEqual([]);
    });

    test('the look at another request shows it as failed: it gets an alert under its own', async () => {
      const { of, one, refundId } = await settledByHand();
      const later = await askRefund(of.paymentId, OTHER_STAFF, 1_000);
      fake.scripts.refund.script(answer('DECLINED', later.reference, null));
      await app.providerCalls.advance(later.ask);
      await check(later, 'declined', [{ ...one, status: 'DECLINED' }]);
      expect(await inQuestion(of.paymentId)).toEqual([refundId]);
      // whatever staff close, one that tells of this refund stays
      for (const item of (await paymentOf(of.paymentId)).reconciliation_items) {
        if (item.status !== 'OPEN') continue;
        await inTx((tx) =>
          closeAlert(app, tx, {
            actor: person(OTHER_STAFF),
            paymentId: of.paymentId,
            reconciliationItemId: item.id,
            reason: 'looked at it',
            expectedVersion: item.version,
          }),
        ).catch(() => undefined);
      }
      expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
    });

    describe('G-COM-005-42: it really failed, and its record is taken back', () => {
      const failedOne = (one: Shown): Shown => ({ ...one, status: 'DECLINED' });
      const failedOf = async (paymentId: string) =>
        (await paymentOf(paymentId)).failed_found_refunds ?? [];
      const refundOf = async (paymentId: string, id: string | undefined) =>
        (await paymentOf(paymentId)).refunds.find((r) => r.id === id);
      async function takeBack(
        paymentId: string,
        actor: string = THIRD_STAFF,
        look?: { readonly id: string; readonly operation_id: string },
      ) {
        const named = look ?? (await failedOf(paymentId))[0];
        if (named === undefined) throw new Error('nothing to take back');
        const { version } = await paymentOf(paymentId);
        return inTx((tx) =>
          app.commands.reconcilePayment(tx, {
            actor: person(actor),
            paymentId,
            operationId: named.operation_id,
            action: 'TAKE_BACK_FOUND_REFUND',
            reason: 'it failed at the provider',
            expectedVersion: version,
            providerReadId: named.id,
          }),
        );
      }
      const payerReads = (paymentId: string) =>
        inTx(async (tx) => {
          const runtime = runtimeFor(db(), world, fake.providers);
          return toPaymentDto(await readPaymentFacts(runtime, tx, paymentId)).refunds;
        });
      const sweep = () =>
        app.jobs.reconcileProviderFacts({
          now: new Date(world.now.getTime() + 60 * 60_000),
          factBatch: 1000,
          intentBatch: 1000,
        });
      const sweptAs = async (one: Shown) => {
        const { rows } = await inTx((tx) =>
          tx.query<{ outcome: string }>(
            `SELECT s.outcome FROM commerce.provider_events e
               JOIN commerce.provider_event_fact_sweeps s ON s.provider_event_id = e.id
              WHERE e.provider_object_reference = $1`,
            [one.providerReference],
          ),
        );
        return rows.map((row) => row.outcome);
      };
      const closeConflict = async (paymentId: string) => {
        for (const item of (await paymentOf(paymentId)).reconciliation_items) {
          if (item.status !== 'OPEN' || item.kind !== 'PROVIDER_ANSWER_CONFLICT') continue;
          await inTx((tx) =>
            closeAlert(app, tx, {
              actor: person(OTHER_STAFF),
              paymentId,
              reconciliationItemId: item.id,
              reason: 'looked at it',
              expectedVersion: item.version,
            }),
          );
        }
      };

      test('another person takes it back: what it covered is owed again once, and can be refunded once the list agrees', async () => {
        const { of, one, refundId } = await settledByHand();
        expect(await refundOf(of.paymentId, of.refundId)).toMatchObject({ covered: true });
        await reportByHand(one, 'DECLINED');
        // a report alone offers nothing
        expect(await failedOf(of.paymentId)).toEqual([]);
        await check(of, 'declined', [failedOne(one)]);
        expect(await failedOf(of.paymentId)).toMatchObject([
          {
            operation_id: of.ask.operationId,
            refund_id: refundId,
            read_by_user_id: STAFF,
            recorded_by_user_id: OTHER_STAFF,
          },
        ]);
        // neither who looked nor who recorded it
        for (const actor of [STAFF, OTHER_STAFF]) {
          expect(
            await refusedRecord(() => takeBack(of.paymentId, actor), of.paymentId),
          ).toMatchObject({ precondition: 'SECOND_PERSON_NEEDED' });
        }
        appended = [];
        await takeBack(of.paymentId);
        const after = await paymentOf(of.paymentId);
        expect(after.state).toBe('CAPTURED');
        expect(after.failed_found_refunds).toBeUndefined();
        expect(await refundOf(of.paymentId, refundId)).toMatchObject({
          status: 'REQUESTED',
          completed_at: null,
          failed_at: expect.any(String) as string,
          taken_back: true,
        });
        expect(await inQuestion(of.paymentId)).toEqual([]);
        expect(await back(of.paymentId)).toEqual([false, 0n]);
        expect((await payerReads(of.paymentId)).map((r) => r.id)).not.toContain(refundId);
        // nobody is told that money moved
        expect(appended.filter((e) => e.event_type.includes('refund'))).toEqual([]);
        // a person closes the alert; the refund that is owed again has an item of its own
        expect(await openKinds(of.paymentId)).toEqual([
          'PROVIDER_ANSWER_CONFLICT',
          'PROVIDER_DECLINED',
        ]);
        // and whoever took the record back had a part in that money
        const alert = after.reconciliation_items.find(
          (i) => i.status === 'OPEN' && i.kind === 'PROVIDER_ANSWER_CONFLICT',
        );
        if (alert === undefined) throw new Error('no alert');
        expect(
          await appRejection(inTx((tx) => confirmAlertAs(app, tx, person(THIRD_STAFF), alert))),
        ).toMatchObject({ details: { reason: 'OWN_ACT' } });
        await closeConflict(of.paymentId);
        const owedAgain = { id: of.refundId, not_paid: 'OWED' };
        expect(await refundOf(of.paymentId, of.refundId)).toMatchObject(owedAgain);
        expect(await payerReads(of.paymentId)).toMatchObject([owedAgain]);
        // the same report again: nothing is left to do about it
        await reportByHand(one, 'DECLINED');
        await sweep();
        expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
        expect((await sweptAs(one)).sort()).toEqual(['ALREADY_APPLIED', 'RECONCILIATION']);
        // a further refund waits for a look that agrees, and then takes the place of the owed one
        expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
        await check(of, 'declined', [failedOne(one)]);
        expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
        minuteLater();
        await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
        expect(await refundOf(of.paymentId, of.refundId)).toMatchObject({ covered: true });
      });

      test('never the payer or a member of the company', async () => {
        const { of, one } = await settledByHand();
        await check(of, 'declined', [failedOne(one)]);
        const member = randomUUID();
        const { payer_user_id: payer, payee_organization_id: company } = await paymentOf(
          of.paymentId,
        );
        world.memberships.set(member, [company]);
        for (const party of [payer, member]) {
          expect(
            (await refusedRecord(() => takeBack(of.paymentId, party), of.paymentId)).code,
          ).toBe('COMMERCE_ACTOR_NOT_PERMITTED');
        }
      });

      test.each<readonly [string, (one: Shown) => Shown[]]>([
        ['is only missing from the list', () => []],
        ['is listed with another amount', (one) => [{ ...one, amount: usd(1n) }]],
        ['is listed as pending', (one) => [{ ...one, status: 'PENDING' }]],
      ])('one that %s proves nothing', async (_what, list) => {
        const { of, one } = await settledByHand();
        await check(of, 'declined', list(one));
        expect(await failedOf(of.paymentId)).toEqual([]);
        const { rows } = await inTx((tx) =>
          tx.query<{ id: string }>(
            'SELECT id FROM commerce.found_refund_looks WHERE payment_id = $1',
            [of.paymentId],
          ),
        );
        const look = { id: rows[0]?.id ?? '', operation_id: of.ask.operationId };
        expect(
          await refusedRecord(() => takeBack(of.paymentId, THIRD_STAFF, look), of.paymentId),
        ).toMatchObject({ reason: 'READ_REPLACED' });
        expect(await inQuestion(of.paymentId)).toHaveLength(1);
      });

      test('only the newest look counts, also when it was not whole; whoever found the refund may confirm', async () => {
        const { of, one } = await settledByHand();
        await check(of, 'declined', [failedOne(one)]);
        const [old] = await failedOf(of.paymentId);
        fake.scripts.getPaymentStatus.script(nothingOf(of, 'declined'));
        fake.scripts.listRefunds.script(succeed({ complete: false }));
        await ask(of, STAFF);
        expect(await failedOf(of.paymentId)).toEqual([]);
        expect(
          await refusedRecord(() => takeBack(of.paymentId, THIRD_STAFF, old), of.paymentId),
        ).toMatchObject({ reason: 'READ_REPLACED' });
        // the person who recorded it may look; the one who had only asked for the first list confirms
        await check(of, 'declined', [failedOne(one)], OTHER_STAFF);
        await takeBack(of.paymentId, STAFF);
        expect((await paymentOf(of.paymentId)).state).toBe('CAPTURED');
      });

      test('a report since the look says that it was paid: refused', async () => {
        const { of, one } = await settledByHand();
        await check(of, 'declined', [failedOne(one)]);
        await reportByHand(one);
        expect(await refusedRecord(() => takeBack(of.paymentId), of.paymentId)).toMatchObject({
          reason: 'REPORT_DISAGREES',
        });
      });

      // G-COM-005-39: every time of what is there is ahead of the step that comes after it
      test('the clock is set back between the steps: the record, the looks and the reports count in the order they came', async () => {
        const of = await plainNo('declined');
        const { paymentId } = of;
        const setBack = () => inTx((tx) => clockWasAhead(tx, paymentId));
        const waiting = { reason: 'CONFIRMATION_WAITING' };
        await closeItems(paymentId, OTHER_STAFF);
        await setBack();
        const one = byHand(FIFTY);
        await check(of, 'declined', [one]);
        await record(paymentId);
        await check(of, 'declined', [failedOne(one)]);
        await setBack();
        await check(of, 'declined', [one]);
        expect(await failedOf(paymentId)).toEqual([]);
        await setBack();
        await check(of, 'declined', [failedOne(one)]);
        await setBack();
        await reportByHand(one);
        expect(await refusedRecord(() => takeBack(paymentId), paymentId)).toMatchObject({
          reason: 'REPORT_DISAGREES',
        });
        await check(of, 'declined', [failedOne(one)]);
        await takeBack(paymentId);
        await check(of, 'declined', [failedOne(one)]);
        await closeConflict(paymentId);
        // it had been closed as not owed before the record was made
        expect(await openKinds(paymentId)).toEqual([]);
        // called paid once more, by a report and then by a look: only a list asked for after that ends it
        await setBack();
        await reportByHand(one);
        expect((await appRejection(closeConflict(paymentId))).details).toMatchObject(waiting);
        await check(of, 'declined', [one]);
        await setBack();
        expect((await appRejection(closeConflict(paymentId))).details).toMatchObject(waiting);
        await check(of, 'declined', [failedOne(one)]);
        await closeConflict(paymentId);
        expect(await openKinds(paymentId)).toEqual([]);
      });

      test('G-COM-005-39: a look that the version before the counter makes during a deploy takes nothing back and ends no alert', async () => {
        const { of, one } = await settledByHand();
        await check(of, 'declined', [failedOne(one)]);
        const [look] = await failedOf(of.paymentId);
        const oldVersionLooks = async () => {
          await check(of, 'declined', [failedOne(one)]);
          await inTx((tx) => keptByOldVersion(tx, of));
        };
        await oldVersionLooks();
        expect(await failedOf(of.paymentId)).toEqual([]);
        expect(
          await refusedRecord(() => takeBack(of.paymentId, THIRD_STAFF, look), of.paymentId),
        ).toMatchObject({ reason: 'READ_REPLACED' });
        await check(of, 'declined', [failedOne(one)]);
        await takeBack(of.paymentId);
        await reportByHand(one);
        await oldVersionLooks();
        expect((await appRejection(closeConflict(of.paymentId))).details).toMatchObject({
          reason: 'CONFIRMATION_WAITING',
        });
        await check(of, 'declined', [failedOne(one)]);
        await closeConflict(of.paymentId);
      });

      test('a statement of two people does not stand once a look shows such a refund otherwise than before', async () => {
        const { of, one } = await settledByHand();
        await check(of, 'declined', [{ ...one, status: 'PENDING' }]);
        // a second alert, so that this one is not the last sign of it
        const id = randomUUID();
        await inTx(async (tx) => {
          await reconciliationRepository.createReconciliationItem(tx, {
            id,
            kind: 'PROVIDER_ANSWER_CONFLICT',
            paymentId: of.paymentId,
            difference: usd(0n),
            detectedAt: world.now,
          });
          await reconciliationRepository.recordItemOperation(tx, id, of.ask.operationId);
        });
        const settle = (action: string, more: Record<string, unknown>) =>
          inTx((tx) =>
            app.commands.settleReconciliationItemOutside(tx, {
              actor: person(randomUUID()),
              reconciliationItemId: id,
              reason: 'looked at the provider',
              expectedVersion: 1,
              action,
              ...more,
            }),
          );
        const stated = await settle('STATE', { finding: 'REPORT_WAS_WRONG' });
        const statementId = stated.data.reconciliation_item.statement?.id;
        await check(of, 'declined', [failedOne(one)]);
        expect(await appRejection(settle('CONFIRM', { statementId }))).toMatchObject({
          details: { reason: 'STATEMENT_VOID' },
        });
      });

      test('two confirmations, reports and the regular check at once: taken back once, and owed once', async () => {
        const { of, one } = await settledByHand();
        await check(of, 'declined', [failedOne(one)]);
        const [look] = await failedOf(of.paymentId);
        const ended = await Promise.allSettled([
          takeBack(of.paymentId, THIRD_STAFF, look),
          takeBack(of.paymentId, randomUUID(), look),
          reportByHand(one, 'DECLINED'),
          sweep(),
          reportByHand(one, 'DECLINED'),
        ]);
        expect(ended.slice(0, 2).filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        await sweep();
        expect(await openKinds(of.paymentId)).toEqual([
          'PROVIDER_ANSWER_CONFLICT',
          'PROVIDER_DECLINED',
        ]);
        expect(await sweptAs(one)).not.toContain('AWAITING_PERSON');
      });

      test('exactly what it covered is owed again, also when another refund was paid in between', async () => {
        const of = await plainNo('declined');
        const one = byHand(TWENTY);
        minuteLater();
        await check(of, 'declined', [one]);
        await record(of.paymentId);
        await check(of, 'declined', [one]);
        await closeItems(of.paymentId, OTHER_STAFF);
        minuteLater();
        // thirty of the fifty are left, and forty are refunded: the other ten are for something else
        const rest = await askRefund(of.paymentId, OTHER_STAFF, 4_000);
        fake.scripts.refund.script(answer('SUCCEEDED', rest.reference, usd(4_000n)));
        await app.providerCalls.advance(rest.ask);
        expect(await refundOf(of.paymentId, of.refundId)).toMatchObject({ covered: true });
        minuteLater();
        await check(of, 'declined', [
          failedOne(one),
          shown(rest.reference, 'SUCCEEDED', usd(4_000n)),
        ]);
        await takeBack(of.paymentId);
        expect((await paymentOf(of.paymentId)).state).toBe('PARTIALLY_REFUNDED');
        await closeConflict(of.paymentId);
        expect(await refundOf(of.paymentId, of.refundId)).toMatchObject({
          not_paid: 'OWED',
          still_owed_amount: { amount_minor: 2_000 },
        });
        expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
      });

      test('a refund that a person had closed as not owed before stays closed', async () => {
        const of = await plainNo('declined');
        await closeItems(of.paymentId, OTHER_STAFF);
        minuteLater();
        const one = byHand(FIFTY);
        await check(of, 'declined', [one]);
        await record(of.paymentId);
        await check(of, 'declined', [failedOne(one)]);
        await takeBack(of.paymentId);
        await closeConflict(of.paymentId);
        expect(await openKinds(of.paymentId)).toEqual([]);
        expect(await refundOf(of.paymentId, of.refundId)).toMatchObject({ not_paid: 'CLOSED' });
      });

      test('the whole charge had been given back: the rest stays, and one made by hand later is recorded', async () => {
        const of = await plainNo('declined');
        const charged = lastAmount(await paymentOf(of.paymentId));
        const [first, second] = [byHand(TWENTY), byHand(usd(charged - 2_000n))];
        await check(of, 'declined', [first, second]);
        await record(of.paymentId);
        await record(of.paymentId);
        expect((await paymentOf(of.paymentId)).state).toBe('REFUNDED');
        await check(of, 'declined', [failedOne(first), second]);
        await takeBack(of.paymentId);
        expect((await paymentOf(of.paymentId)).state).toBe('PARTIALLY_REFUNDED');
        expect(await back(of.paymentId)).toEqual([false, charged - 2_000n]);
        // the failed one counts against no limit any more
        await check(of, 'declined', [failedOne(first), second, byHand(TWENTY)]);
        await record(of.paymentId);
        expect((await paymentOf(of.paymentId)).state).toBe('REFUNDED');
      });

      /** `RetryDeclinedRefund`: the declined refund is asked for once more. */
      const sendAgain = async (of: Asked, actor: string): Promise<Asked> => {
        const { version } = await paymentOf(of.paymentId);
        const again = await inTx((tx) =>
          app.commands.retryDeclinedRefund(tx, {
            actor: person(actor),
            paymentId: of.paymentId,
            refundId: of.refundId,
            expectedVersion: version,
            reason: 'it is still owed',
          }),
        );
        return {
          paymentId: of.paymentId,
          refundId: String(again.data.refund_id),
          ask: followUpOf(again),
          reference: `re_${randomUUID().slice(0, 12)}`,
        };
      };
      const goesOut = async (one: Asked, amount = FIFTY) => {
        const before = sent();
        fake.scripts.refund.script(answer('SUCCEEDED', one.reference, amount));
        expect(await app.providerCalls.advance(one.ask)).toMatchObject({ kind: 'APPLIED' });
        expect(sent()).toBe(before + 1);
        expect(await refundOf(one.paymentId, one.refundId)).toMatchObject({ status: 'COMPLETED' });
      };
      const mayTakeMoney = (paymentId: string) =>
        inTx(async (tx) => {
          const runtime = runtimeFor(db(), world, fake.providers);
          const payment = await runtime.payments.loadPayment(tx, paymentId);
          if (payment === undefined) throw new Error('no payment');
          return (await refundsThatMayTakeMoney(runtime, tx, payment)).map((r) => r.id);
        });
      /** What each check of the claim says about this request now, in the order in which they are asked. */
      const checksOf = ({ paymentId, ask: { operationId } }: Asked, askedBy: string) =>
        inTx(async (tx) => {
          const runtime = runtimeFor(db(), world, fake.providers);
          const payment = await runtime.payments.loadPayment(tx, paymentId);
          if (payment === undefined) throw new Error('no payment');
          return {
            fits: await refundsFitTheCharge(runtime, tx, operationId),
            earlier: await earlierRequestInTheWay(runtime, tx, 'refund', payment, operationId),
            unchecked: await uncheckedRefundInTheWay(runtime, tx, payment, {
              askedBy,
              except: operationId,
            }),
          };
        });

      test.each(['a new refund', 'the declined one sent again'])(
        'after it is taken back %s goes out, once, and is paid',
        async (what) => {
          const { of, one } = await settledByHand();
          await check(of, 'declined', [failedOne(one)]);
          await takeBack(of.paymentId);
          await check(of, 'declined', [failedOne(one)]);
          await closeConflict(of.paymentId);
          minuteLater();
          const next =
            what === 'a new refund'
              ? await askRefund(of.paymentId, OTHER_STAFF)
              : await sendAgain(of, THIRD_STAFF);
          await goesOut(next);
          expect(await back(of.paymentId)).toEqual([false, 5_000n]);
          expect(await refundOf(of.paymentId, of.refundId)).toMatchObject({ given_back: true });
        },
      );

      test('a second one was made by hand in its place, and it is taken back first: the second one covers what was owed', async () => {
        const { of, one } = await settledByHand();
        const second = byHand(FIFTY);
        await check(of, 'declined', [failedOne(one), second]);
        await takeBack(of.paymentId);
        await closeConflict(of.paymentId);
        expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_DECLINED']);
        minuteLater();
        await record(of.paymentId);
        expect(await refundOf(of.paymentId, of.refundId)).toMatchObject({ covered: true });
        // nothing goes on saying that it is owed
        expect(await openKinds(of.paymentId)).toEqual([]);
        await check(of, 'declined', [failedOne(one), second]);
        await closeConflict(of.paymentId);
        expect((await appRejection(sendAgain(of, THIRD_STAFF))).details).toMatchObject({
          precondition: 'REFUND_COVERED',
        });
        expect(await back(of.paymentId)).toEqual([false, 5_000n]);
        expect(sent()).toBe(1);
      });

      test('the second one is recorded first: refused, also after a newer look that proved nothing', async () => {
        const { of, one } = await settledByHand();
        const second = byHand(FIFTY);
        await check(of, 'declined', [failedOne(one), second]);
        const refused = { reason: 'RECORDED_REFUND_FAILED' };
        expect(await refusedRecord(() => record(of.paymentId), of.paymentId)).toMatchObject(
          refused,
        );
        fake.scripts.getPaymentStatus.script(nothingOf(of, 'declined'));
        fake.scripts.listRefunds.script(succeed({ complete: false }));
        await ask(of, STAFF);
        expect(await failedOf(of.paymentId)).toEqual([]);
        expect(await refusedRecord(() => record(of.paymentId), of.paymentId)).toMatchObject(
          refused,
        );
        await check(of, 'declined', [failedOne(one), second]);
        await takeBack(of.paymentId);
        await expect(record(of.paymentId)).resolves.toBeDefined();
        await closeConflict(of.paymentId);
        expect(await refundOf(of.paymentId, of.refundId)).toMatchObject({ covered: true });
      });

      test('both were recorded before the first one failed: the second one covers it, and nothing is sent again', async () => {
        const { of, one } = await settledByHand();
        const second = byHand(FIFTY);
        await check(of, 'declined', [one, second]);
        await record(of.paymentId);
        minuteLater();
        await check(of, 'declined', [failedOne(one), second]);
        await takeBack(of.paymentId);
        await check(of, 'declined', [failedOne(one), second]);
        await closeConflict(of.paymentId);
        expect(await refundOf(of.paymentId, of.refundId)).toMatchObject({ covered: true });
        expect(await openKinds(of.paymentId)).toEqual([]);
        expect((await appRejection(sendAgain(of, THIRD_STAFF))).details).toMatchObject({
          precondition: 'REFUND_COVERED',
        });
        expect(await back(of.paymentId)).toEqual([false, 5_000n]);
        expect(sent()).toBe(1);
      });

      test('one that Fixora never asked for has no request to send again or to withdraw, taken back or not', async () => {
        const { of, one, refundId = '' } = await settledByHand();
        const both = async () => {
          const { version } = await paymentOf(of.paymentId);
          const input = {
            actor: person(OTHER_STAFF),
            paymentId: of.paymentId,
            refundId,
            expectedVersion: version,
            reason: 'try it',
          };
          for (const act of [
            () => inTx((tx) => app.commands.retryDeclinedRefund(tx, input)),
            () => inTx((tx) => app.commands.withdrawUnsentRefund(tx, input)),
          ]) {
            expect((await appRejection(act())).details).toMatchObject({
              precondition: 'REFUND_NOT_REQUESTED',
            });
          }
        };
        await both();
        await check(of, 'declined', [failedOne(one)]);
        await takeBack(of.paymentId);
        await both();
      });

      test('it holds no payout any more, unless the provider calls it paid once more', async () => {
        const { of, one, refundId } = await settledByHand();
        expect(await mayTakeMoney(of.paymentId)).toContain(refundId);
        await check(of, 'declined', [failedOne(one)]);
        await takeBack(of.paymentId);
        await check(of, 'declined', [failedOne(one)]);
        await closeItems(of.paymentId, OTHER_STAFF);
        expect(await mayTakeMoney(of.paymentId)).toEqual([]);
        await reportByHand(one);
        expect(await mayTakeMoney(of.paymentId)).toContain(refundId);
        await check(of, 'declined', [failedOne(one)]);
        await closeItems(of.paymentId, OTHER_STAFF);
        expect(await mayTakeMoney(of.paymentId)).toEqual([]);
      });

      test('a report alone calls it paid once more: a person is told, and nobody closes that before a list shows it otherwise', async () => {
        const { of, one, refundId } = await settledByHand();
        await check(of, 'declined', [failedOne(one)]);
        await takeBack(of.paymentId);
        await check(of, 'declined', [failedOne(one)]);
        await closeItems(of.paymentId, OTHER_STAFF);
        const taken = await refundOf(of.paymentId, refundId);
        expect(taken).toMatchObject({ taken_back: true });
        expect(taken).not.toHaveProperty('in_question');
        await reportByHand(one);
        await sweep();
        expect(await refundOf(of.paymentId, refundId)).toMatchObject({
          taken_back: true,
          in_question: true,
        });
        // whoever paid reads that nothing comes of it, also when asking for exactly that refund
        const { payer_user_id: userId } = await paymentOf(of.paymentId);
        const read = await app.queries.getRefund(
          { kind: 'payer', userId },
          of.paymentId,
          String(refundId),
        );
        expect(read).toMatchObject({ status: 'REQUESTED', not_paid: 'CLOSED' });
        expect(read).not.toHaveProperty('in_question');
        expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
        expect(await sweptAs(one)).toEqual(['RECONCILIATION']);
        const kept = { reason: 'CONFIRMATION_WAITING' };
        const close = async () => (await appRejection(closeConflict(of.paymentId))).details;
        expect(await close()).toMatchObject(kept);
        // a list that shows it as paid too, and one that was not read to its end, leave it so
        await check(of, 'declined', [one]);
        expect(await close()).toMatchObject(kept);
        fake.scripts.getPaymentStatus.script(nothingOf(of, 'declined'));
        fake.scripts.listRefunds.script(succeed({ complete: false }));
        await ask(of, STAFF);
        expect(await close()).toMatchObject(kept);
        // on its way is not failed either
        await check(of, 'declined', [{ ...one, status: 'PENDING' }]);
        expect(await close()).toMatchObject(kept);
        expect(await refundOf(of.paymentId, refundId)).toMatchObject({ in_question: true });
        // the last word is that it failed after all
        await check(of, 'declined', [failedOne(one)]);
        await closeConflict(of.paymentId);
        expect(await openKinds(of.paymentId)).toEqual([]);
      });

      test.each<readonly [string, number, boolean]>([
        ['the refunds still fit in the charge', 2_000, true],
        ['the refunds would be more than the charge', 5_000, false],
      ])(
        'called paid once more before the new refund is sent, and %s: it is not sent',
        async (_what, amount, fits) => {
          const { of, one } = await settledByHand();
          await check(of, 'declined', [failedOne(one)]);
          await takeBack(of.paymentId);
          await check(of, 'declined', [failedOne(one)]);
          await closeItems(of.paymentId, OTHER_STAFF);
          minuteLater();
          const next = await askRefund(of.paymentId, THIRD_STAFF, amount);
          expect(await checksOf(next, THIRD_STAFF)).toEqual({ fits: true });
          await reportByHand(one);
          // the alert under the earlier request stops it, and so does the report by itself
          expect(await checksOf(next, THIRD_STAFF)).toEqual({
            fits,
            earlier: 'EARLIER_ANSWER_IN_CONFLICT',
            unchecked: 'EARLIER_REFUND_NOT_CHECKED',
          });
          const before = sent();
          await app.providerCalls.advance(next.ask);
          expect(sent()).toBe(before);
          expect(await openKinds(of.paymentId)).toEqual(
            fits
              ? ['PROVIDER_ANSWER_CONFLICT']
              : ['PROVIDER_ANSWER_CONFLICT', 'PROVIDER_CALL_NOT_SENT'],
          );
        },
      );

      test('it is shown as paid again after that: a person is told, nothing goes out, and nothing records it', async () => {
        const { of, one } = await settledByHand();
        await check(of, 'declined', [failedOne(one)]);
        await takeBack(of.paymentId);
        await closeItems(of.paymentId, OTHER_STAFF);
        await check(of, 'declined', [one]);
        expect(await foundOf(of.paymentId)).toEqual([]);
        expect(await openKinds(of.paymentId)).toEqual(['PROVIDER_ANSWER_CONFLICT']);
        expect((await appRejection(closeConflict(of.paymentId))).details).toMatchObject({
          reason: 'CONFIRMATION_WAITING',
        });
        for (const actor of [STAFF, OTHER_STAFF, THIRD_STAFF]) {
          expect(await refusal(of.paymentId, actor, 1_000)).toEqual({
            precondition: 'EARLIER_ANSWER_IN_CONFLICT',
          });
        }
      });

      test('the database holds who may confirm, that the look showed it as failed, and that it is final', async () => {
        const { of, one, refundId = '' } = await settledByHand();
        const broken = async (sql: string, values: readonly string[]) => {
          const error: unknown = await inTx((tx) => tx.query(sql, values)).catch((e: unknown) => e);
          return (error as { cause?: { constraint?: string } }).cause?.constraint;
        };
        const insert = (by: string, showed = 'FAILED') =>
          broken(
            `INSERT INTO commerce.found_refund_take_backs
               (refund_id, found_refund_look_id, payment_id, read_by_user_id, recorded_by_user_id,
                confirmed_by_user_id, shown, completed_at, taken_back_at)
             SELECT l.refund_id, l.id, l.payment_id, l.read_by_user_id, r.confirmed_by_user_id, $2,
                    $3, now(), now()
               FROM commerce.found_refund_looks l
               JOIN commerce.found_refund_records r ON r.refund_id = l.refund_id
              WHERE l.refund_id = $1 ORDER BY l.refund_check_id DESC LIMIT 1`,
            [refundId, by, showed],
          );
        await check(of, 'declined', []);
        expect(await insert(THIRD_STAFF)).toBe('found_refund_take_backs_look_fkey');
        expect(await insert(THIRD_STAFF, 'MISSING')).toBe('found_refund_take_backs_shown_check');
        await check(of, 'declined', [failedOne(one)]);
        for (const by of [STAFF, OTHER_STAFF]) {
          expect(await insert(by)).toBe('found_refund_take_backs_other_person_check');
        }
        const end = `UPDATE commerce.refunds
                        SET status = 'FAILED', completed_at = NULL, failed_at = now() WHERE id = $1`;
        expect(await broken(end, [refundId])).toBe('refunds_completed_fixed');
        await takeBack(of.paymentId);
        const askAgain = `UPDATE commerce.refunds SET status = 'REQUESTED', failed_at = NULL WHERE id = $1`;
        expect(await broken(askAgain, [refundId])).toBe('refunds_failed_fixed');
        for (const statement of [
          'UPDATE commerce.found_refund_take_backs SET payment_id = payment_id',
          'DELETE FROM commerce.found_refund_take_backs',
          'TRUNCATE commerce.found_refund_take_backs',
        ]) {
          await expect(inTx((tx) => tx.query(statement))).rejects.toBeDefined();
        }
      });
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

  /** What it was refused with; `null` when it was done. */
  const settledOf = (work: Promise<unknown>): Promise<string | null> =>
    work.then(
      () => null,
      (error: unknown) => (isAppError(error) ? error.code : String(error)),
    );

  test('another refund asked for at any one read of this one: one of the two is kept, the other one refused as a conflict, never by a fault', async () => {
    const refusedWith: string[] = [];
    const first = { other: 0, own: 0 };
    for (let before = 1; ; before += 1) {
      const paymentId = await captured();
      const { version } = await paymentOf(paymentId);
      const seen = { reads: 0, holds: false };
      let other: Promise<unknown> | undefined;
      const outcome = await settledOf(
        inTx((tx) => {
          const watched: Transaction = {
            query: async (sql, params) => {
              // from its first write or its lock on, this one holds the payment, and the other one waits for it
              seen.holds ||=
                !/^\s*SELECT/i.test(sql) || /commerce\.payments\b[^;]*FOR UPDATE/i.test(sql);
              seen.reads += 1;
              if (seen.reads === before) {
                other = settledOf(askRefund(paymentId, OTHER_STAFF));
                if (!seen.holds) await other;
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
      );
      expect((await paymentOf(paymentId)).refunds).toHaveLength(1);
      if (other === undefined) break;
      const refused = [outcome, await other].filter((one) => one !== null);
      expect(refused).toHaveLength(1);
      first[outcome === null ? 'own' : 'other'] += 1;
      refusedWith.push(...refused.map(String));
    }
    // at the reads before the lock, and at those under it
    expect(first.other).toBeGreaterThan(0);
    expect(first.own).toBeGreaterThan(5);
    // the other one can also have been asked for just after this one was kept
    for (const code of refusedWith) {
      expect(['VERSION_CONFLICT', 'COMMERCE_PRECONDITION_NOT_MET']).toContain(code);
    }
  }, 120_000); // a payment of its own for each read of the command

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
