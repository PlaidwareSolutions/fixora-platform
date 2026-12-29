import { randomUUID } from 'node:crypto';

import type { Money } from '@fixora/money';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentWebhook } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  lapseTestPaymentCall,
  paymentWebhookData,
  recordTestWebhookReceipt,
  scriptedFailure,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication, FollowUp } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type World,
  OTHER_STAFF,
  STAFF,
  TEST_FEE_BPS,
  composeFor,
  followUpOf,
  newWorld,
  person,
  seedJob,
  seedProfile,
  usd,
} from './application.test-support.js';

/**
 * FIX-COM-005 box 2 (G-COM-005-13 point 5, G-COM-002-23): a second refund only when the provider's record
 * shows that the earlier one paid nothing, on a real PostgreSQL with the scripted provider. STAFF asks for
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

  beforeEach(() => {
    world = newWorld();
    // a provider of its own for each test: a report that names no request counts for the whole provider
    fake = createScriptedPaymentProvider({ provider: `scripted-${randomUUID().slice(0, 8)}` });
    app = composeFor(db(), world, fake.providers);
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
        app.commands.resolveReconciliationItem(tx, {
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
    test('the answer alone is no proof; once its record agrees, the same person may refund again', async () => {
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
      ['a paid refund that Fixora does not know', () => [shown('re_nameless', 'SUCCEEDED')]],
      ['a pending refund that Fixora does not know', () => [shown('re_nameless', 'PENDING')]],
      ['this refund as paid', (of) => [shown(of.reference, 'SUCCEEDED')]],
    ])(
      'the provider shows %s: a person is told, and nobody refunds again',
      async (_what, refunds) => {
        const of = await plainNo(how);
        expect(await check(of, how, refunds(of))).toMatchObject({
          reconciliationKind: 'PROVIDER_ANSWER_CONFLICT',
        });
        expect(await openKinds(of.paymentId)).toContain('PROVIDER_ANSWER_CONFLICT');
        // whoever closes the item, what the provider showed still counts
        await closeItems(of.paymentId, OTHER_STAFF);
        expect(await refusal(of.paymentId, STAFF)).toEqual(NOT_CHECKED);
        expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
      },
    );

    test('the provider shows it paid, and later as it was: now another person than the one who checked must ask', async () => {
      const of = await plainNo(how);
      await check(of, how, [shown('re_nameless', 'PENDING')]);
      await closeItems(of.paymentId, OTHER_STAFF);
      await check(of, how, [shown('re_nameless', 'DECLINED')]);
      expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
      // their own check does not make the one who asks a second person
      await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
    });
  });

  test.each<readonly [string, () => void]>([
    [
      'the list could not be read',
      () => fake.scripts.listRefunds.script(scriptedFailure(PROVIDER_UNAVAILABLE, 'listRefunds')),
    ],
    ['the list is not whole', () => fake.scripts.listRefunds.script(succeed({ complete: false }))],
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

  /** The provider reports a paid refund that names no request, as the one it keeps after a refusal does. */
  async function reportNameless(): Promise<void> {
    const eventId = `evt_${randomUUID().slice(0, 12)}`;
    const verified = await verifiedPaymentWebhook(
      eventId,
      paymentWebhookData({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: `re_${randomUUID().slice(0, 12)}`,
        amount: FIFTY,
        occurredAt: AT,
        operationId: null,
      }),
    );
    const delivery = await inTx((tx) => readPaymentWebhook(tx, verified, fake.providers.provider));
    await inTx(async (tx) => {
      await recordTestWebhookReceipt(tx, fake.providers.provider, eventId);
      return app.providerWebhooks.record(tx, delivery);
    });
  }

  test('a report of a paid refund that names no request ends the check; a newer one counts, by another person', async () => {
    const of = await plainNo('refused');
    await check(of, 'refused');
    await reportNameless();
    expect(await refusal(of.paymentId, OTHER_STAFF)).toEqual(NOT_CHECKED);
    await check(of, 'refused');
    expect(await refusal(of.paymentId, STAFF)).toEqual(SECOND_PERSON);
    await expect(askRefund(of.paymentId, OTHER_STAFF)).resolves.toBeDefined();
  });

  test('the same report after the second refund was asked for and before it is sent: it is not sent', async () => {
    const of = await plainNo('refused');
    await check(of, 'refused');
    const second = await askRefund(of.paymentId, OTHER_STAFF);
    await reportNameless();
    const before = sent();
    await app.providerCalls.advance(second.ask);
    expect(sent()).toBe(before);
    // the person who checks again is not the one who asked: now it goes, once
    await check(of, 'refused');
    fake.scripts.refund.script(answer('SUCCEEDED', second.reference, FIFTY));
    expect(await app.providerCalls.advance(second.ask)).toMatchObject({ kind: 'APPLIED' });
    expect(sent()).toBe(before + 1);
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
