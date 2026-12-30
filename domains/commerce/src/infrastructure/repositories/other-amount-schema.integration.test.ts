import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  constraintOf,
  createPayment,
  newId,
  rejection,
  useTestDatabase,
} from './commerce.test-support.js';

/** G-COM-005-16: what the database itself holds about a recorded charge beside the job's live payment. */
describe('one live payment for a job, and a recorded charge beside it', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });

  const refusedBy = async (run: (tx: Transaction) => Promise<unknown>) =>
    constraintOf(await rejection(inTx(run)));
  const set = (tx: Transaction, id: string, state: string, beside?: boolean) =>
    tx.query(
      `UPDATE commerce.payments SET state = $2, beside_live = coalesce($3, beside_live) WHERE id = $1`,
      [id, state, beside ?? null],
    );
  const paymentOf = (workOrderId: string, state: string) =>
    inTx(async (tx) => {
      const { id } = await createPayment(tx, { workOrderId });
      await set(tx, id, state);
      return id;
    });
  const NOT_CHARGED = [
    'CREATED',
    'AUTHORIZATION_PENDING',
    'AUTHORIZED',
    'CAPTURE_PENDING',
    'AUTH_FAILED',
    'VOID_PENDING',
    'VOIDED',
  ];
  const CHARGED = ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'DISPUTED'];

  test('only an ended payment that is recorded as charged gets there, and in that one step', async () => {
    for (const from of [...NOT_CHARGED, ...CHARGED]) {
      for (const to of [...NOT_CHARGED, ...CHARGED]) {
        const id = await paymentOf(newId(), from);
        const move = (tx: Transaction) => set(tx, id, to, true);
        if (from === 'AUTH_FAILED' && to === 'CAPTURED') await inTx(move);
        else {
          expect(await refusedBy(move), `${from} to ${to}`).toBe('payments_beside_live_fixed');
        }
      }
    }
  });

  test('it can be refunded or disputed there, never held or charged again, and it never leaves', async () => {
    for (const to of [...NOT_CHARGED, ...CHARGED]) {
      const id = await paymentOf(newId(), 'AUTH_FAILED');
      await inTx((tx) => set(tx, id, 'CAPTURED', true));
      if (CHARGED.includes(to)) await inTx((tx) => set(tx, id, to));
      else {
        expect(await refusedBy((tx) => set(tx, id, to)), to).toBe('payments_beside_live_check');
      }
      expect(await refusedBy((tx) => set(tx, id, 'CAPTURED', false))).toBe(
        'payments_beside_live_fixed',
      );
    }
  });

  test('no payment is created there', async () => {
    expect(
      await refusedBy((tx) =>
        tx.query(
          `INSERT INTO commerce.payments
             (work_order_id, payer_user_id, payee_organization_id, provider, currency, state, beside_live)
           VALUES ($1, $2, $3, 'test-provider', 'USD', 'CAPTURED', true)`,
          [newId(), newId(), newId()],
        ),
      ),
    ).toBe('payments_beside_live_fixed');
  });

  test('beside it the job still has one live payment at most', async () => {
    const job = newId();
    const ended = await paymentOf(job, 'AUTH_FAILED');
    const live = await paymentOf(job, 'AUTHORIZED');
    // recorded as the job's own payment it would be the second one
    expect(await refusedBy((tx) => set(tx, ended, 'CAPTURED'))).toBe(
      'payments_live_work_order_key',
    );
    await inTx((tx) => set(tx, ended, 'CAPTURED', true));
    expect(await refusedBy((tx) => createPayment(tx, { workOrderId: job }))).toBe(
      'payments_live_work_order_key',
    );
    await inTx((tx) => set(tx, live, 'AUTH_FAILED'));
    await inTx((tx) => createPayment(tx, { workOrderId: job }));
  });

  test("two sessions at once, a new payment and the recorded charge as the job's own: one of them is refused", async () => {
    for (const chargeFirst of [true, false]) {
      const job = newId();
      const ended = await paymentOf(job, 'AUTH_FAILED');
      const charge = (tx: Transaction) => set(tx, ended, 'CAPTURED');
      const create = (tx: Transaction) => createPayment(tx, { workOrderId: job });
      let second: Promise<string | undefined> | undefined;
      await db().transaction(async (tx) => {
        await (chargeFirst ? charge(tx) : create(tx));
        second = refusedBy(chargeFirst ? create : charge);
        await new Promise((done) => setTimeout(done, 200));
      });
      expect(await second).toBe('payments_live_work_order_key');
    }
  });
});
