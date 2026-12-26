import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  at,
  constraintOf,
  createPayment,
  newId,
  rejection,
  usd,
  useTestDatabase,
} from './commerce.test-support.js';
import { paymentRepository } from './payment-repository.js';

/** G-COM-004-1 step 3: what the database itself holds about the release of a hold (migration 0163). */
describe('the release of a hold in the database (ADR-0023)', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  const held = (): Promise<{ readonly paymentId: string; readonly holdId: string }> =>
    inTx(async (tx) => {
      const payment = await createPayment(tx);
      const { authorization } = await paymentRepository.appendAuthorization(
        tx,
        payment.id,
        payment.version,
        { scopeVersionId: newId(), amount: usd(30_000n), authorizedAt: at },
      );
      return { paymentId: payment.id, holdId: authorization.id };
    });

  const insert = (
    tx: Transaction,
    hold: { readonly paymentId: string; readonly holdId: string | null },
    askedBy: string | null = null,
    scope: string | null = null,
    command = 'ReleaseAuthorization',
    operation = 'releaseAuthorization',
  ) =>
    tx.query(
      `INSERT INTO commerce.provider_call_intents
         (operation_id, payment_id, currency, command, provider_operation, amount_minor,
          scope_version_id, payment_authorization_id, asked_by_user_id, asked_at)
       VALUES ($1, $2, 'USD', $3, $4, 30000, $5, $6, $7, $8)`,
      [newId(), hold.paymentId, command, operation, scope, hold.holdId, askedBy, at],
    );
  const refusedBy = async (run: (tx: Transaction) => Promise<unknown>) =>
    constraintOf(await rejection(inTx(run)));

  test('one release for a payment, also after the first one ended', async () => {
    const hold = await held();
    await inTx((tx) => insert(tx, hold));
    expect(await refusedBy((tx) => insert(tx, hold))).toBe('provider_call_intents_release_key');
    await inTx((tx) =>
      tx.query(
        `UPDATE commerce.provider_call_intents SET resolution = 'APPLIED', resolved_at = $2
          WHERE payment_id = $1`,
        [hold.paymentId, at],
      ),
    );
    expect(await refusedBy((tx) => insert(tx, hold))).toBe('provider_call_intents_release_key');
  });

  test('a release names its hold and no person; every other request names a person', async () => {
    const hold = await held();
    expect(await refusedBy((tx) => insert(tx, { ...hold, holdId: null }))).toBe(
      'provider_call_intents_shape_check',
    );
    expect(await refusedBy((tx) => insert(tx, hold, null, newId()))).toBe(
      'provider_call_intents_shape_check',
    );
    expect(await refusedBy((tx) => insert(tx, hold, newId()))).toBe(
      'provider_call_intents_asker_check',
    );
    expect(
      await refusedBy((tx) =>
        insert(tx, hold, null, newId(), 'AdjustAuthorization', 'adjustAuthorization'),
      ),
    ).toBe('provider_call_intents_asker_check');
  });

  test('a payment being released, or released, keeps its work order taken', async () => {
    for (const state of ['VOID_PENDING', 'VOIDED']) {
      const workOrderId = newId();
      await inTx(async (tx) => {
        const payment = await createPayment(tx, { workOrderId });
        await tx.query(`UPDATE commerce.payments SET state = $2 WHERE id = $1`, [
          payment.id,
          state,
        ]);
      });
      expect(await refusedBy((tx) => createPayment(tx, { workOrderId }))).toBe(
        'payments_live_work_order_key',
      );
    }
  });
});
