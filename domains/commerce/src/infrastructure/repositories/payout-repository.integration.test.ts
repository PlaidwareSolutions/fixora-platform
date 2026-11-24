import { basisPoints } from '@fixora/money';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { PayeeAmount, Payment } from '../../domain/aggregates/model.js';
import {
  PROVIDER,
  appRejection,
  at,
  constraintOf,
  createCapturedPayment,
  later,
  newId,
  refusal,
  rejection,
  usd,
  useTestDatabase,
} from './commerce.test-support.js';
import { paymentRepository } from './payment-repository.js';
import { payoutRepository as repo } from './payout-repository.js';

/**
 * AC-2 and AC-3 of FIX-COM-001 against a real PostgreSQL: the Payout aggregate (decisions D-2,
 * D-11, D-12). A payout pays one payee share to the contractor company (FD-11); an adjustment is
 * signed and never zero (ADR-0018 M-6).
 */
async function payeeShare(
  tx: Transaction,
  bps = 1000,
): Promise<{ readonly payment: Payment; readonly share: PayeeAmount }> {
  const { payment, capture } = await createCapturedPayment(tx, usd(10_000n));
  const { split } = await paymentRepository.recordFeeSplit(tx, payment.id, payment.version, {
    paymentCaptureId: capture.id,
    basis: capture.amount,
    rate: basisPoints(bps),
    policyName: 'commerce.platform-fee',
    policyVersion: 1,
    computedAt: at,
  });
  return { payment, share: split.payeeAmount };
}

describe('FIX-COM-001: the Payout repository', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const raw = (sql: string, params: unknown[] = []) =>
    inTx((tx) => tx.query(sql, params as never[]));
  const newPayout = (share: PayeeAmount, overrides: Record<string, unknown> = {}) =>
    inTx((tx) =>
      repo.createPayout(tx, {
        payeeAmountId: share.id,
        paymentId: share.paymentId,
        payeeOrganizationId: share.payeeOrganizationId,
        amount: share.amount,
        provider: PROVIDER,
        ...overrides,
      }),
    );

  test('a payout pays exactly one payee share, to the payment contractor company, starting NOT_ELIGIBLE', async () => {
    const { payment, share } = await inTx((tx) => payeeShare(tx));
    expect(share.amount).toEqual(usd(9000n));
    const payout = await newPayout(share);
    expect(payout).toMatchObject({
      state: 'NOT_ELIGIBLE',
      version: 1,
      amount: usd(9000n),
      payeeOrganizationId: payment.payeeOrganizationId,
    });
    expect(await inTx((tx) => repo.loadPayout(tx, payout.id))).toEqual(payout);
    expect(await inTx((tx) => repo.loadPayoutForPayeeAmount(tx, share.id))).toEqual(payout);
    expect(await refusal(newPayout(share))).toEqual({
      code: 'COMMERCE_WRITE_CONFLICT',
      constraint: 'payouts_payee_amount_key',
    });
  });

  test('the amount, the payment and the payee are held to the share (FD-11): another value is refused', async () => {
    const { share } = await inTx((tx) => payeeShare(tx));
    for (const overrides of [
      { amount: usd(8999n) },
      { payeeOrganizationId: newId() },
      { paymentId: newId() },
    ]) {
      expect(
        await refusal(newPayout(share, overrides)),
        JSON.stringify(Object.keys(overrides)),
      ).toEqual({
        code: 'COMMERCE_WRITE_REJECTED',
        constraint: 'payouts_payee_amount_fkey',
      });
    }
  });

  test('a zero share is never paid out (M-6: a payout amount is > 0)', async () => {
    const { share } = await inTx((tx) => payeeShare(tx, 10_000));
    expect(share.amount).toEqual(usd(0n));
    await expect(newPayout(share)).rejects.toThrow(TypeError);
    expect(
      await refusal(
        raw(
          `INSERT INTO commerce.payouts (payee_amount_id, payment_id, currency, payee_organization_id,
             amount_minor, provider) VALUES ($1, $2, 'USD', $3, 0, 'test-provider')`,
          [share.id, share.paymentId, share.payeeOrganizationId],
        ),
      ),
    ).toMatchObject({ constraint: 'payouts_amount_minor_check' });
  });

  test('saved by compare-and-set; the provider reference is written once; identity fixed; never deleted', async () => {
    const { share } = await inTx((tx) => payeeShare(tx));
    const payout = await newPayout(share);
    const saved = await inTx((tx) =>
      repo.savePayout(tx, {
        id: payout.id,
        version: 1,
        state: 'ELIGIBLE',
        providerPayoutReference: 'po_1',
      }),
    );
    expect(saved).toMatchObject({ state: 'ELIGIBLE', version: 2, providerPayoutReference: 'po_1' });
    expect(
      (
        await appRejection(
          inTx((tx) => repo.savePayout(tx, { id: payout.id, version: 1, state: 'HOLD' })),
        )
      ).code,
    ).toBe('VERSION_CONFLICT');
    expect(
      await refusal(
        inTx((tx) =>
          repo.savePayout(tx, {
            id: payout.id,
            version: 2,
            state: 'ELIGIBLE',
            providerPayoutReference: 'po_2',
          }),
        ),
      ),
    ).toEqual({ code: 'COMMERCE_WRITE_CONFLICT', constraint: 'payouts_provider_reference_fixed' });
    expect(
      constraintOf(
        await rejection(
          raw('UPDATE commerce.payouts SET amount_minor = 1 WHERE id = $1', [payout.id]),
        ),
      ),
    ).toBe('payouts_identity_fixed');
    expect(
      constraintOf(await rejection(raw('DELETE FROM commerce.payouts WHERE id = $1', [payout.id]))),
    ).toBe('payouts_no_delete');
    expect(constraintOf(await rejection(raw('TRUNCATE commerce.payouts CASCADE')))).toBe(
      'payouts_no_delete',
    );
    expect(
      (
        await appRejection(
          inTx((tx) => repo.savePayout(tx, { id: newId(), version: 1, state: 'PAID' })),
        )
      ).code,
    ).toBe('COMMERCE_PAYOUT_NOT_FOUND');
    await expect(
      inTx((tx) => repo.savePayout(tx, { id: payout.id, version: 2, state: 'REVERSED' as never })),
    ).rejects.toThrow(TypeError);
  });

  describe('adjustments (M-6 signed; D-2)', () => {
    test('signed, under the payout version, append only; a stale version writes nothing; two racers, one wins', async () => {
      const { share } = await inTx((tx) => payeeShare(tx));
      const payout = await newPayout(share);
      const up = await inTx((tx) =>
        repo.appendAdjustment(tx, payout.id, 1, { amount: usd(250n), recordedAt: at }),
      );
      const down = await inTx((tx) =>
        repo.appendAdjustment(tx, payout.id, up.rootVersion, {
          amount: usd(-100n),
          recordedAt: later(1),
        }),
      );
      expect(down.rootVersion).toBe(3);
      expect(
        (await inTx((tx) => repo.listAdjustments(tx, payout.id))).map((a) => a.amount),
      ).toEqual([usd(250n), usd(-100n)]);
      expect(
        (
          await appRejection(
            inTx((tx) =>
              repo.appendAdjustment(tx, payout.id, 1, { amount: usd(1n), recordedAt: at }),
            ),
          )
        ).code,
      ).toBe('VERSION_CONFLICT');
      const outcomes = await Promise.allSettled(
        [1n, -1n].map((minor) =>
          db().transaction((tx) =>
            repo.appendAdjustment(tx, payout.id, 3, { amount: usd(minor), recordedAt: at }),
          ),
        ),
      );
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      expect(await inTx((tx) => repo.listAdjustments(tx, payout.id))).toHaveLength(3);
      for (const sql of [
        'UPDATE commerce.payout_adjustments SET amount_minor = 5 WHERE id = $1',
        'DELETE FROM commerce.payout_adjustments WHERE id = $1',
      ]) {
        expect(constraintOf(await rejection(raw(sql, [up.adjustment.id]))), sql).toBe(
          'payout_adjustments_append_only',
        );
      }
    });

    test('a zero adjustment is refused at the edge and by the database; the full signed range is accepted', async () => {
      const { share } = await inTx((tx) => payeeShare(tx));
      const payout = await newPayout(share);
      await expect(
        inTx((tx) => repo.appendAdjustment(tx, payout.id, 1, { amount: usd(0n), recordedAt: at })),
      ).rejects.toThrow(TypeError);
      for (const minor of ['0', '9007199254740992', '-9007199254740992']) {
        expect(
          await refusal(
            raw(
              `INSERT INTO commerce.payout_adjustments (payout_id, currency, amount_minor, recorded_at)
               VALUES ($1, 'USD', $2::bigint, $3)`,
              [payout.id, minor, at],
            ),
          ),
          minor,
        ).toMatchObject({ constraint: 'payout_adjustments_amount_minor_check' });
      }
      const extreme = await inTx((tx) =>
        repo.appendAdjustment(tx, payout.id, 1, {
          amount: usd(-9_007_199_254_740_991n),
          recordedAt: at,
        }),
      );
      expect(extreme.adjustment.amount).toEqual(usd(-9_007_199_254_740_991n));
      expect(
        (
          await appRejection(
            inTx((tx) =>
              repo.appendAdjustment(tx, newId(), 1, { amount: usd(1n), recordedAt: at }),
            ),
          )
        ).code,
      ).toBe('COMMERCE_PAYOUT_NOT_FOUND');
    });
  });
});
