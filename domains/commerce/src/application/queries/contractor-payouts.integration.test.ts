import { randomUUID } from 'node:crypto';

import { type MoneyWire, basisPoints, toWire } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { CommerceApplication } from '../../contracts/application.js';
import type { PayoutState } from '../../domain/value-objects/vocabulary.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import {
  appRejection,
  createCapturedPayment,
  useTestDatabase,
} from '../../infrastructure/repositories/commerce.test-support.js';
import { paymentRepository } from '../../infrastructure/repositories/payment-repository.js';
import { payoutRepository } from '../../infrastructure/repositories/payout-repository.js';
import {
  TEST_FEE_BPS,
  type World,
  composeFor,
  newWorld,
  usd,
} from '../commands/application.test-support.js';

/** Masks UUIDs so a word check over a JSON body never matches random hex ("fee" is valid hex). */
const withoutIds = (json: string): string =>
  json.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>');

/**
 * FIX-CON-010 (`GetContractorPayouts`, plan D-5, D-6; section 3) on a real PostgreSQL. No command
 * creates a payout yet (G-COM-002-6), so payouts are seeded through Commerce's repositories and
 * walked along the section 5 machine to each state (the FIX-TECH-013 seeding). Every amount is a
 * test value: a 10,000 minor-unit capture, the test fee split, a 300 processing fee.
 */
const PATH: Record<PayoutState, readonly PayoutState[]> = {
  NOT_ELIGIBLE: [],
  ELIGIBLE: ['ELIGIBLE'],
  HOLD: ['ELIGIBLE', 'HOLD'],
  RELEASE_PENDING: ['ELIGIBLE', 'HOLD', 'RELEASE_PENDING'],
  RELEASED: ['ELIGIBLE', 'HOLD', 'RELEASE_PENDING', 'RELEASED'],
  PAID: ['ELIGIBLE', 'HOLD', 'RELEASE_PENDING', 'RELEASED', 'PAID'],
  FAILED: ['ELIGIBLE', 'HOLD', 'RELEASE_PENDING', 'FAILED'],
};

interface Seeded {
  readonly payoutId: string;
  readonly workOrderId: string;
  /** The amount paid out, as the wire carries it. */
  readonly paidOut: MoneyWire;
}

describe('FIX-CON-010: GetContractorPayouts', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      handle.inTx(work),
    );
  let world: World;
  let app: CommerceApplication;

  beforeEach(() => {
    world = newWorld();
    app = composeFor(handle.db(), world, undefined);
  });

  /** One captured payment of a new work order paid to `payee`, and one payout in `state`. */
  async function seedPayout(payee: string, state: PayoutState): Promise<Seeded> {
    return inTx(async (tx) => {
      const workOrderId = randomUUID();
      const amount = usd(10_000n);
      const { payment, authorization, capture } = await createCapturedPayment(tx, amount, {
        workOrderId,
        payeeOrganizationId: payee,
      });
      const { split, rootVersion } = await paymentRepository.recordFeeSplit(
        tx,
        payment.id,
        payment.version,
        {
          paymentCaptureId: capture.id,
          paymentAuthorizationId: authorization.id,
          scopeVersionId: authorization.scopeVersionId,
          basis: authorization.amount,
          rate: basisPoints(TEST_FEE_BPS),
          policyName: 'commerce.platform-fee',
          policyVersion: 1,
          computedAt: world.now,
        },
      );
      const fee = await paymentRepository.recordProcessingFee(tx, payment.id, rootVersion, {
        paymentCaptureId: capture.id,
        amount: usd(300n),
        recordedAt: world.now,
      });
      let payout = await payoutRepository.createPayout(tx, {
        payeeAmountId: split.payeeAmount.id,
        processingFeeId: fee.processingFee.id,
        paymentId: payment.id,
        paymentCaptureId: capture.id,
        payeeOrganizationId: payee,
        payeeShare: split.payeeAmount.amount,
        processingFee: fee.processingFee.amount,
        provider: payment.provider,
      });
      for (const next of PATH[state]) {
        payout = await payoutRepository.savePayout(
          tx,
          testChange({
            id: payout.id,
            version: payout.version,
            from: payout.state,
            state: next,
            ...(next === 'RELEASED' ? { providerPayoutReference: `po_${randomUUID()}` } : {}),
          }),
        );
      }
      return { payoutId: payout.id, workOrderId, paidOut: toWire(payout.amount) };
    });
  }

  test("every payout state of the company's own payouts, newest first, with the amount paid out", async () => {
    const company = randomUUID();
    const states = Object.keys(PATH) as PayoutState[];
    const seeded: Seeded[] = [];
    for (const state of states) seeded.push(await seedPayout(company, state));
    const answer = await app.queries.getContractorPayouts(company);
    expect(answer.contractor_id).toBe(company);
    expect(answer.as_of).toBe(world.now.toISOString());
    expect(answer.has_more).toBe(false);
    // each payout in its own transaction, so newest recorded first is the reverse of the seeding
    expect(answer.payouts.map((p) => p.payout_id)).toEqual(
      [...seeded].reverse().map((s) => s.payoutId),
    );
    expect(answer.payouts.map((p) => p.status)).toEqual([...states].reverse());
    const first = seeded[0];
    const last = answer.payouts.at(-1);
    expect(last?.work_order_id).toBe(first?.workOrderId);
    // the amount paid out is the share less the processing fee, as recorded (a test value)
    expect(last?.amount).toEqual(first?.paidOut);
    expect(first?.paidOut.currency).toBe('USD');
    expect(first?.paidOut.amount_minor).toBeGreaterThan(0);
  });

  test('D-6: exactly the named fields at every level; no share, fee, payment, provider or reference', async () => {
    const company = randomUUID();
    await seedPayout(company, 'RELEASED');
    const answer = await app.queries.getContractorPayouts(company);
    expect(Object.keys(answer).sort()).toEqual([
      'as_of',
      'contractor_id',
      'has_more',
      'pay_waiting',
      'payouts',
      'unfinished_jobs',
    ]);
    expect(Object.keys(answer.payouts[0] ?? {}).sort()).toEqual([
      'amount',
      'payout_id',
      'recorded_at',
      'status',
      'status_changed_at',
      'work_order_id',
    ]);
    expect(Object.keys(answer.payouts[0]?.amount ?? {}).sort()).toEqual([
      'amount_minor',
      'currency',
    ]);
    expect(withoutIds(JSON.stringify(answer))).not.toMatch(/po_|share|fee|payment|provider|payee/i);
  });

  test("another company's payouts are never listed; none recorded is an empty list", async () => {
    const company = randomUUID();
    const other = randomUUID();
    const mine = await seedPayout(company, 'HOLD');
    await seedPayout(other, 'PAID');
    const answer = await app.queries.getContractorPayouts(company);
    expect(answer.payouts.map((p) => p.payout_id)).toEqual([mine.payoutId]);
    const none = await app.queries.getContractorPayouts(randomUUID());
    expect(none.payouts).toEqual([]);
    expect(none.has_more).toBe(false);
  });

  test('the newest 100, and has_more when there are older ones', async () => {
    const company = randomUUID();
    const seeded: Seeded[] = [];
    for (let index = 0; index < 100; index += 1)
      seeded.push(await seedPayout(company, 'NOT_ELIGIBLE'));
    // exactly 100: all of them, and none older
    const full = await app.queries.getContractorPayouts(company);
    expect(full.payouts).toHaveLength(100);
    expect(full.has_more).toBe(false);
    seeded.push(await seedPayout(company, 'NOT_ELIGIBLE'));
    const answer = await app.queries.getContractorPayouts(company);
    expect(answer.payouts).toHaveLength(100);
    expect(answer.has_more).toBe(true);
    // the oldest is the one left out
    expect(answer.payouts.map((p) => p.payout_id)).not.toContain(seeded[0]?.payoutId);
  });

  test('a path id that is not a uuid is refused before any read', async () => {
    const error = await appRejection(app.queries.getContractorPayouts('not-a-uuid'));
    expect(error.code).toBe('COMMERCE_REQUEST_INVALID');
  });
});
