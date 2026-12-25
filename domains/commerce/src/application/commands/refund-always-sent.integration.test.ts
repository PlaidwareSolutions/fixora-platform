import { randomUUID } from 'node:crypto';

import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
} from '@fixora/platform-adapters';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { readPaymentWebhook } from '@fixora/platform-payments';
import {
  type ScriptedPaymentProvider,
  createScriptedPaymentProvider,
  scriptedFailure,
  paymentWebhookData,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import {
  type Job,
  type World,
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
 * G-COM-002-23: a refund gives money back, so it is sent whatever became of the work order. Before,
 * the check just before the send held it back once the work order was cancelled or closed: the refund
 * was recorded and never sent, and it went on counting against what may still be refunded.
 */
const answer = (status: 'SUCCEEDED' | 'DECLINED', reference: string, minor: bigint) =>
  succeed({
    status,
    providerReference: reference,
    amount: usd(minor),
    occurredAt: new Date('2026-12-25T10:00:00.000Z'),
  });

describe('G-COM-002-23: a refund is always sent', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let fake: ScriptedPaymentProvider;
  let app: CommerceApplication;

  beforeEach(() => {
    world = newWorld();
    world.policies.set('commerce.platform-fee', {
      version: 1,
      values: { feeRateBps: TEST_FEE_BPS },
    });
    world.policies.set('commerce.refund', { version: 1, values: { staffRefundsAllowed: true } });
    fake = createScriptedPaymentProvider();
    app = composeFor(handle.db(), world, fake.providers);
  });

  const rows = async <R>(sql: string, params: readonly unknown[]): Promise<R[]> =>
    inTx(async (tx) => (await tx.query(sql, params as never)).rows as R[]);
  const paymentOf = (id: string) => app.queries.getPaymentAsStaff(id);
  const itemsOf = (paymentId: string) =>
    rows<{ kind: string; status: string }>(
      'SELECT kind, status FROM commerce.reconciliation_items WHERE payment_id = $1',
      [paymentId],
    );

  /** A payment of 125.50, charged. */
  async function captured(): Promise<{ job: Job; id: string }> {
    const job = seedJob(world);
    await inTx((tx) => seedProfile(tx, job, fake.providers.provider));
    const { payment } = (
      await inTx((tx) =>
        app.commands.createPayment(tx, {
          actor: person(job.payerUserId),
          workOrderId: job.workOrderId,
        }),
      )
    ).data;
    fake.scripts.authorize.script(answer('SUCCEEDED', 'pi_1', job.price.amountMinor));
    await app.providerCalls.advance(
      followUpOf(
        await inTx((tx) =>
          app.commands.authorizePayment(tx, {
            actor: person(job.payerUserId),
            paymentId: payment.id,
            expectedVersion: payment.version,
            paymentMethodReference: 'pm_test_1',
          }),
        ),
      ),
    );
    fake.scripts.capture.script(answer('SUCCEEDED', 'ch_1', job.price.amountMinor));
    const held = await paymentOf(payment.id);
    await app.providerCalls.advance(
      followUpOf(
        await inTx((tx) =>
          app.commands.capturePayment(tx, {
            actor: person(STAFF),
            paymentId: payment.id,
            expectedVersion: held.version,
            reason: 'the work is done',
          }),
        ),
      ),
    );
    expect((await paymentOf(payment.id)).state).toBe('CAPTURED');
    return { job, id: payment.id };
  }

  const refund = async (id: string, minor: number) => {
    const { version } = await paymentOf(id);
    return inTx((tx) =>
      app.commands.refundPayment(tx, {
        actor: person(STAFF),
        paymentId: id,
        expectedVersion: version,
        amount: { amount_minor: minor, currency: 'USD' },
        reason: 'the customer gets it back',
      }),
    );
  };
  const workOrderIs = (job: Job, workOrderState: string): void => {
    const view = world.scopes.get(job.workOrderId);
    if (view === undefined) throw new Error('no scope');
    world.scopes.set(job.workOrderId, { ...view, workOrderState });
  };

  test.each(['COMPLETED', 'CLOSED', 'CANCELLED', 'A_STATE_NOT_KNOWN'])(
    'the work order is %s: the refund is sent and completed, with no item',
    async (state) => {
      const { job, id } = await captured();
      workOrderIs(job, state);
      const asked = await refund(id, 10_000);
      fake.scripts.refund.script(answer('SUCCEEDED', 're_1', 10_000n));
      expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
      expect(fake.scripts.refund.callCount).toBe(1);
      expect(await paymentOf(id)).toMatchObject({
        state: 'PARTIALLY_REFUNDED',
        refunds: [{ status: 'COMPLETED' }],
      });
      expect(await itemsOf(id)).toEqual([]);
    },
  );

  test('the work order cannot be read at all: the refund is sent', async () => {
    const { id } = await captured();
    const asked = await refund(id, 10_000);
    world.failScope = true;
    fake.scripts.refund.script(answer('SUCCEEDED', 're_1', 10_000n));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
  });

  test('nothing is found for the job, as after it was taken back: the refund is sent', async () => {
    const { job, id } = await captured();
    const asked = await refund(id, 10_000);
    world.scopes.delete(job.workOrderId);
    fake.scripts.refund.script(answer('SUCCEEDED', 're_1', 10_000n));
    expect(await app.providerCalls.advance(followUpOf(asked))).toMatchObject({ kind: 'APPLIED' });
  });

  /** As `main` left a refund of a cancelled or closed job: ended, with an item, and never sent. */
  async function heldBack(id: string, operationId: string): Promise<void> {
    const itemId = randomUUID();
    await rows(
      `INSERT INTO commerce.reconciliation_items
         (id, kind, payment_id, currency, difference_minor, detected_at)
       VALUES ($1, 'WORK_ORDER_NOT_CHARGEABLE', $2, 'USD', 0, now())`,
      [itemId, id],
    );
    await rows(
      `UPDATE commerce.provider_call_intents
          SET resolution = 'RECONCILIATION', resolved_at = now() + interval '1 day',
              reconciliation_item_id = $2
        WHERE operation_id = $1`,
      [operationId, itemId],
    );
  }
  const send = async (id: string, minor: number, reference: string) => {
    const asked = await refund(id, minor);
    fake.scripts.refund.script(answer('SUCCEEDED', reference, BigInt(minor)));
    return app.providerCalls.advance(followUpOf(asked));
  };
  const exceeds = { details: { rule: 'REFUND_EXCEEDS_REFUNDABLE' } };

  test('a refund held back before the fix: staff ask for the same amount again and it is sent', async () => {
    const { job, id } = await captured();
    workOrderIs(job, 'CLOSED');
    const old = followUpOf(await refund(id, 12_000));
    await heldBack(id, old.operationId);
    // the old request itself can no longer be sent
    expect(await app.providerCalls.advance(old)).toMatchObject({ kind: 'RESOLVED' });
    expect(fake.scripts.refund.callCount).toBe(0);

    expect(await send(id, 12_000, 're_2')).toMatchObject({ kind: 'APPLIED' });
    expect(fake.scripts.refund.callCount).toBe(1);
    // the one that was sent counts: 125.50 was charged and 120.00 is back
    expect(await appRejection(refund(id, 551))).toMatchObject(exceeds);
    expect(await send(id, 550, 're_3')).toMatchObject({ kind: 'APPLIED' });
    expect((await paymentOf(id)).state).toBe('REFUNDED');
  });

  test('beside a refund that was held back, a declined one can be sent again; the held-back one is not "declined"', async () => {
    const { id } = await captured();
    const old = await refund(id, 12_000);
    await heldBack(id, followUpOf(old).operationId);
    const second = await refund(id, 12_000);
    fake.scripts.refund.script(answer('DECLINED', 're_d', 12_000n));
    await app.providerCalls.advance(followUpOf(second));
    const retry = async (asked: typeof old) => {
      const { version } = await paymentOf(id);
      return inTx((tx) =>
        app.commands.retryDeclinedRefund(tx, {
          actor: person(STAFF),
          paymentId: id,
          refundId: String(asked.data.refund_id),
          expectedVersion: version,
          reason: 'the bank said try again',
        }),
      );
    };
    expect(await appRejection(retry(old))).toMatchObject({
      details: { precondition: 'DECLINE_NOT_PROVEN' },
    });
    // the item of the held-back refund is closed first, as staff are told
    const held = await paymentOf(id);
    const item = held.reconciliation_items.find((i) => i.kind === 'WORK_ORDER_NOT_CHARGEABLE');
    await inTx((tx) =>
      app.commands.resolveReconciliationItem(tx, {
        actor: person(STAFF),
        paymentId: id,
        reconciliationItemId: item?.id,
        expectedVersion: item?.version,
        reason: 'asked for again',
      }),
    );
    const again = await retry(second);
    fake.scripts.refund.script(answer('SUCCEEDED', 're_ok', 12_000n));
    expect(await app.providerCalls.advance(followUpOf(again))).toMatchObject({ kind: 'APPLIED' });
  });

  test('the provider refused the only attempt: the amount may be asked for again', async () => {
    const { id } = await captured();
    const first = await refund(id, 12_000);
    fake.scripts.refund.script(scriptedFailure(PROVIDER_REJECTED, 'refund'));
    await app.providerCalls.advance(followUpOf(first));
    expect(await send(id, 12_000, 're_2')).toMatchObject({ kind: 'APPLIED' });
  });

  test('an open, a declined and an unclear refund still count', async () => {
    const open = await captured();
    await refund(open.id, 12_000);
    expect(await appRejection(refund(open.id, 12_000))).toMatchObject(exceeds);

    const declined = await captured();
    const asked = await refund(declined.id, 12_000);
    fake.scripts.refund.script(answer('DECLINED', 're_d', 12_000n));
    await app.providerCalls.advance(followUpOf(asked));
    expect(await appRejection(refund(declined.id, 12_000))).toMatchObject(exceeds);

    const unclear = await captured();
    const lost = await refund(unclear.id, 12_000);
    fake.scripts.refund.script(scriptedFailure(PROVIDER_OUTCOME_UNKNOWN, 'refund'));
    await app.providerCalls.advance(followUpOf(lost));
    expect(await appRejection(refund(unclear.id, 12_000))).toMatchObject(exceeds);
  });

  test('a refund that was tried twice still counts: the second answer says nothing about the first', async () => {
    const { id } = await captured();
    const asked = followUpOf(await refund(id, 12_000));
    fake.scripts.refund.script(
      scriptedFailure(PROVIDER_UNAVAILABLE, 'refund'),
      scriptedFailure(PROVIDER_REJECTED, 'refund'),
    );
    await app.providerCalls.advance(asked);
    expect(await app.providerCalls.advance(asked)).toMatchObject({ resolved: true });
    expect(fake.scripts.refund.callCount).toBe(2);
    expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
  });

  test('a refund the provider reported still counts, although Fixora has no record of sending it', async () => {
    const { id } = await captured();
    const asked = followUpOf(await refund(id, 12_000));
    await heldBack(id, asked.operationId);
    const verified = await verifiedPaymentWebhook(
      `evt_${randomUUID()}`,
      paymentWebhookData({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        providerReference: 're_reported',
        amount: usd(12_000n),
        operationId: asked.operationId,
        occurredAt: new Date('2026-12-25T10:00:00.000Z'),
      }),
    );
    await inTx(async (tx) =>
      app.providerWebhooks.record(
        tx,
        await readPaymentWebhook(tx, verified, fake.providers.provider),
      ),
    );
    expect(await appRejection(refund(id, 12_000))).toMatchObject(exceeds);
  });
});
