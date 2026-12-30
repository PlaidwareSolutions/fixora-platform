import { readFileSync, readdirSync } from 'node:fs';

import { basisPoints } from '@fixora/money';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { PayeeAmount, Payment, ProcessingFee } from '../../domain/aggregates/model.js';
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
  seedReleaseOf,
  usd,
  useTestDatabase,
} from './commerce.test-support.js';
import { paymentRepository } from './payment-repository.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import { payoutRepository as repo } from './payout-repository.js';

/**
 * AC-2 and AC-3 of FIX-COM-001 against a real PostgreSQL: the Payout aggregate (decisions D-2,
 * D-11, D-12, D-29). A payout pays one payee share less the processing fee of the same capture to
 * the contractor company (FD-11; founder round 18); an adjustment is signed and never zero
 * (ADR-0018 M-6).
 */
interface Recorded {
  readonly payment: Payment;
  readonly share: PayeeAmount;
  readonly fee: ProcessingFee;
}

async function payeeShare(tx: Transaction, bps = 1000, processing = 300n): Promise<Recorded> {
  const { payment, authorization, capture } = await createCapturedPayment(tx, usd(10_000n));
  const { split, rootVersion } = await paymentRepository.recordFeeSplit(
    tx,
    payment.id,
    payment.version,
    {
      paymentCaptureId: capture.id,
      paymentAuthorizationId: authorization.id,
      scopeVersionId: authorization.scopeVersionId,
      basis: authorization.amount,
      rate: basisPoints(bps),
      policyName: 'commerce.platform-fee',
      policyVersion: 1,
      computedAt: at,
    },
  );
  const { processingFee } = await paymentRepository.recordProcessingFee(
    tx,
    payment.id,
    rootVersion,
    {
      paymentCaptureId: capture.id,
      amount: usd(processing),
      recordedAt: at,
    },
  );
  return { payment, share: split.payeeAmount, fee: processingFee };
}

describe('FIX-COM-001: the Payout repository', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });
  const raw = (sql: string, params: unknown[] = []) =>
    inTx((tx) => tx.query(sql, params as never[]));

  test('OD-COM-002-06: the migration copies who asked for an account before it, also one who released a payout', async () => {
    const folder = new URL('../../../../../platform/database/migrations/', import.meta.url);
    const name = readdirSync(folder).find((f) => f.endsWith('_commerce-payee-setup-people.sql'));
    const migration = readFileSync(new URL(String(name), folder), 'utf8');
    const undone = new Error('nothing of this stays');
    const [company, other, first, second] = [newId(), newId(), newId(), newId()];
    const ask = (of: string, by: string, minutes: number) =>
      [of, PROVIDER, by, later(minutes)] as const;
    let copied: readonly unknown[] = [];
    const work = inTx(async (tx) => {
      await tx.query('DROP TABLE commerce.payee_setup_people');
      for (const gone of [
        'payee_setup_by_another_person()',
        'payout_release_by_another_person()',
        'lock_payee_people(uuid, text)',
      ]) {
        await tx.query(`DROP FUNCTION commerce.${gone} CASCADE`);
      }
      // the same person asked twice, another once, and the first one released a payout as well
      for (const row of [
        ask(company, first, 5),
        ask(company, first, 1),
        ask(company, second, 9),
        ask(other, second, 3),
      ]) {
        await tx.query(
          `INSERT INTO commerce.payee_onboarding_intents
             (operation_id, payee_organization_id, provider, asked_by_user_id, asked_at, resolution, resolved_at)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, 'NOT_APPLIED', now() + interval '10 years')`,
          [...row],
        );
      }
      await seedReleaseOf(tx, company, first);
      await tx.query(migration);
      copied = (
        await tx.query(
          `SELECT payee_organization_id, provider, user_id, first_at FROM commerce.payee_setup_people
            WHERE payee_organization_id = ANY($1::uuid[])`,
          [[company, other]],
        )
      ).rows;
      throw undone;
    });
    expect(await rejection(work)).toBe(undone);
    const row = (of: string, by: string, minutes: number) => ({
      payee_organization_id: of,
      provider: PROVIDER,
      user_id: by,
      first_at: later(minutes),
    });
    expect(copied).toHaveLength(3);
    expect(copied).toEqual(
      expect.arrayContaining([
        row(company, first, 1),
        row(company, second, 9),
        row(other, second, 3),
      ]),
    );
  });

  const newPayout = ({ share, fee }: Recorded, overrides: Record<string, unknown> = {}) =>
    inTx((tx) =>
      repo.createPayout(tx, {
        payeeAmountId: share.id,
        processingFeeId: fee.id,
        paymentId: share.paymentId,
        paymentCaptureId: share.paymentCaptureId,
        payeeOrganizationId: share.payeeOrganizationId,
        payeeShare: share.amount,
        processingFee: fee.amount,
        provider: PROVIDER,
        ...overrides,
      }),
    );

  test('a payout pays exactly one payee share less its processing fee, to the payment contractor company, starting NOT_ELIGIBLE', async () => {
    const recorded = await inTx((tx) => payeeShare(tx));
    expect(recorded.share.amount).toEqual(usd(9000n));
    const payout = await newPayout(recorded);
    expect(payout).toMatchObject({
      state: 'NOT_ELIGIBLE',
      version: 1,
      payeeShare: usd(9000n),
      processingFee: usd(300n),
      amount: usd(8700n),
      payeeOrganizationId: recorded.payment.payeeOrganizationId,
    });
    expect(await inTx((tx) => repo.loadPayout(tx, payout.id))).toEqual(payout);
    expect(await inTx((tx) => repo.loadPayoutForPayeeAmount(tx, recorded.share.id))).toEqual(
      payout,
    );
    expect(await refusal(newPayout(recorded))).toEqual({
      code: 'COMMERCE_WRITE_CONFLICT',
      constraint: 'payouts_payee_amount_key',
    });
  });

  test('the share, the payment, the capture and the payee are held to the share row (FD-11): another value is refused', async () => {
    const recorded = await inTx((tx) => payeeShare(tx));
    for (const overrides of [
      { payeeShare: usd(8999n) },
      { payeeOrganizationId: newId() },
      { paymentId: newId() },
      { paymentCaptureId: newId() },
    ]) {
      expect(
        await refusal(newPayout(recorded, overrides)),
        JSON.stringify(Object.keys(overrides)),
      ).toMatchObject({ code: 'COMMERCE_WRITE_REJECTED' });
    }
    expect(await refusal(newPayout(recorded, { payeeShare: usd(8999n) }))).toEqual({
      code: 'COMMERCE_WRITE_REJECTED',
      constraint: 'payouts_payee_amount_fkey',
    });
  });

  test('D-29: the processing fee is held to the recorded fee of the same capture, and the amount to share less fee', async () => {
    const recorded = await inTx((tx) => payeeShare(tx));
    expect(await refusal(newPayout(recorded, { processingFee: usd(299n) }))).toEqual({
      code: 'COMMERCE_WRITE_REJECTED',
      constraint: 'payouts_processing_fee_fkey',
    });
    const other = await inTx((tx) => payeeShare(tx));
    expect(await refusal(newPayout(recorded, { processingFeeId: other.fee.id }))).toEqual({
      code: 'COMMERCE_WRITE_REJECTED',
      constraint: 'payouts_processing_fee_fkey',
    });
    expect(
      await refusal(
        raw(
          `INSERT INTO commerce.payouts (payee_amount_id, processing_fee_id, payment_id,
             payment_capture_id, currency, payee_organization_id, payee_share_minor,
             processing_fee_minor, amount_minor, provider)
           VALUES ($1, $2, $3, $4, 'USD', $5, 9000, 300, 9000, 'test-provider')`,
          [
            recorded.share.id,
            recorded.fee.id,
            recorded.share.paymentId,
            recorded.share.paymentCaptureId,
            recorded.share.payeeOrganizationId,
          ],
        ),
      ),
    ).toMatchObject({ constraint: 'payouts_net_check' });
  });

  test('a share not larger than its processing fee is never paid out (M-6: a payout amount is > 0; the loss is FD-11 F-6)', async () => {
    const zero = await inTx((tx) => payeeShare(tx, 10_000, 0n));
    expect(zero.share.amount).toEqual(usd(0n));
    await expect(newPayout(zero)).rejects.toThrow(TypeError);
    const eaten = await inTx((tx) => payeeShare(tx, 1000, 9000n));
    await expect(newPayout(eaten)).rejects.toThrow(TypeError);
    expect(
      await refusal(
        raw(
          `INSERT INTO commerce.payouts (payee_amount_id, processing_fee_id, payment_id,
             payment_capture_id, currency, payee_organization_id, payee_share_minor,
             processing_fee_minor, amount_minor, provider)
           VALUES ($1, $2, $3, $4, 'USD', $5, 9000, 9000, 0, 'test-provider')`,
          [
            eaten.share.id,
            eaten.fee.id,
            eaten.share.paymentId,
            eaten.share.paymentCaptureId,
            eaten.share.payeeOrganizationId,
          ],
        ),
      ),
    ).toMatchObject({ constraint: 'payouts_amount_minor_check' });
  });

  test('saved by compare-and-set; the provider reference is written once; identity fixed; never deleted', async () => {
    const recorded = await inTx((tx) => payeeShare(tx));
    const payout = await newPayout(recorded);
    const saved = await inTx((tx) =>
      repo.savePayout(
        tx,
        testChange({
          from: 'NOT_ELIGIBLE',
          id: payout.id,
          version: 1,
          state: 'ELIGIBLE',
          providerPayoutReference: 'po_1',
        }),
      ),
    );
    expect(saved).toMatchObject({ state: 'ELIGIBLE', version: 2, providerPayoutReference: 'po_1' });
    expect(
      (
        await appRejection(
          inTx((tx) =>
            repo.savePayout(
              tx,
              testChange({ from: 'NOT_ELIGIBLE', id: payout.id, version: 1, state: 'HOLD' }),
            ),
          ),
        )
      ).code,
    ).toBe('VERSION_CONFLICT');
    expect(
      await refusal(
        inTx((tx) =>
          repo.savePayout(
            tx,
            testChange({
              from: 'ELIGIBLE',
              id: payout.id,
              version: 2,
              state: 'ELIGIBLE',
              providerPayoutReference: 'po_2',
            }),
          ),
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
          inTx((tx) =>
            repo.savePayout(
              tx,
              testChange({ from: 'NOT_ELIGIBLE', id: newId(), version: 1, state: 'PAID' }),
            ),
          ),
        )
      ).code,
    ).toBe('COMMERCE_PAYOUT_NOT_FOUND');
    await expect(
      inTx((tx) =>
        repo.savePayout(
          tx,
          testChange({ from: 'ELIGIBLE', id: payout.id, version: 2, state: 'REVERSED' as never }),
        ),
      ),
    ).rejects.toThrow(TypeError);
  });

  describe('adjustments (M-6 signed; D-2)', () => {
    test('signed, under the payout version, append only; a stale version writes nothing; two racers, one wins', async () => {
      const recorded = await inTx((tx) => payeeShare(tx));
      const payout = await newPayout(recorded);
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
      const recorded = await inTx((tx) => payeeShare(tx));
      const payout = await newPayout(recorded);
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
