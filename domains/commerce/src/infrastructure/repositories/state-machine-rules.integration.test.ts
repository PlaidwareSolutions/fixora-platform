import { basisPoints } from '@fixora/money';
import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { Payment, Payout } from '../../domain/aggregates/model.js';
import type {
  ApprovedPrice,
  CommerceActor,
  ProviderFact,
} from '../../domain/state-machines/common.js';
import {
  completeRefund,
  confirmAuthorization,
  confirmAuthorizationAdjustment,
  confirmCapture,
  prepareAuthorizationAdjustment,
  preparePayment,
  prepareRefund,
  requestAuthorization,
  requestCapture,
} from '../../domain/state-machines/payment-operations.js';
import {
  type PayoutEligibilityFacts,
  type PayoutReleaseRule,
  confirmPayoutPaid,
  confirmPayoutRelease,
  markPayoutEligible,
  placePayoutHold,
  requestPayoutRelease,
} from '../../domain/state-machines/payout-operations.js';
import {
  PROVIDER,
  appRejection,
  at,
  later,
  newId,
  usd,
  useTestDatabase,
} from './commerce.test-support.js';
import { paymentRepository as payments } from './payment-repository.js';
import { payoutRepository as payouts } from './payout-repository.js';

/**
 * FIX-COM-003 composed with the FIX-COM-001 repositories on a real PostgreSQL (plan section 6): the
 * rules return the change under the version read and the child inputs; the root is saved first, then
 * each child under the version the save returned (decision D-1). Concurrency is the aggregate
 * version (section 13): of two racing confirmations exactly one commits.
 */

const fact = (minute: number, providerReference?: string): ProviderFact =>
  Object.freeze({
    outcome: 'CONFIRMED',
    source: Object.freeze({
      kind: 'PROVIDER_RESPONSE',
      providerReference: `pr_TEST_${String(minute)}`,
    }),
    occurredAt: later(minute),
    ...(providerReference === undefined ? {} : { providerReference }),
  });

const RULE: PayoutReleaseRule = Object.freeze({
  policyName: 'commerce.test-payout-release',
  policyVersion: 1,
  requireCustomerSignoff: false,
  reviewPeriodSeconds: 0,
});

describe('FIX-COM-003: the rules with the repositories', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });

  async function newPayment(
    tx: Transaction,
  ): Promise<{ readonly payment: Payment; readonly payer: CommerceActor }> {
    const input = {
      workOrderId: newId(),
      payerUserId: newId(),
      payeeOrganizationId: newId(),
      provider: PROVIDER,
      currency: 'USD',
    };
    const existing = await payments.listPaymentsForWorkOrder(tx, input.workOrderId);
    const payment = await payments.createPayment(tx, preparePayment(input, existing));
    return { payment, payer: { kind: 'PERSON', userId: input.payerUserId } };
  }

  /** CREATED to AUTHORIZED for `price`, through the rules: the save first, then the hold. */
  async function authorized(tx: Transaction, price: ApprovedPrice) {
    const { payment, payer } = await newPayment(tx);
    const asked = requestAuthorization(payment, { actor: payer, approvedPrice: price });
    const pending = await payments.savePayment(tx, asked.change);
    const done = confirmAuthorization(pending, { approvedPrice: price, fact: fact(1) });
    const saved = await payments.savePayment(tx, done.change);
    const held = await payments.appendAuthorization(
      tx,
      saved.id,
      saved.version,
      done.authorization,
    );
    return { payment: { ...saved, version: held.rootVersion }, payer };
  }

  async function reload(tx: Transaction, id: string): Promise<Payment> {
    const p = await payments.loadPayment(tx, id);
    if (p === undefined) throw new Error('payment missing');
    return p;
  }

  const staff: CommerceActor = { kind: 'PERSON', userId: newId() };

  test('a payment from CREATED to REFUNDED: hold, raised hold, charge, two refunds', async () => {
    const v1 = { scopeVersionId: newId(), amount: usd(10_000n) };
    const v2 = { scopeVersionId: newId(), amount: usd(12_500n) };
    const id = await inTx(async (tx) => {
      const { payment, payer } = await authorized(tx, v1);
      // the hold rises on approved extra work; the payment stays AUTHORIZED (D-7)
      const authorizations = await payments.listAuthorizations(tx, payment.id);
      prepareAuthorizationAdjustment(payment, { actor: payer, authorizations, approvedPrice: v2 });
      const raise = confirmAuthorizationAdjustment(payment, {
        authorizations,
        approvedPrice: v2,
        fact: fact(2),
      });
      const raised = await payments.appendAuthorization(
        tx,
        payment.id,
        payment.version,
        raise.authorization,
      );
      expect(raised.authorization.sequenceNumber).toBe(2);
      let current = await reload(tx, payment.id);
      expect(current.state).toBe('AUTHORIZED');

      // a person charges exactly the current held approved price (D-8)
      const holds = await payments.listAuthorizations(tx, payment.id);
      const charge = requestCapture(current, {
        actor: staff,
        authorizations: holds,
        currentApprovedPrice: v2,
        amount: v2.amount,
      });
      current = await payments.savePayment(tx, charge.change);
      const captured = confirmCapture(current, {
        authorizations: holds,
        captures: [],
        fact: fact(3),
      });
      current = await payments.savePayment(tx, captured.change);
      const recorded = await payments.recordCapture(
        tx,
        current.id,
        current.version,
        captured.capture,
      );
      // the fee is taken on the hold the capture names (FIX-COM-001 hand-off 2; database-held)
      await payments.recordFeeSplit(tx, current.id, recorded.rootVersion, {
        paymentCaptureId: recorded.capture.id,
        paymentAuthorizationId: captured.hold.paymentAuthorizationId,
        scopeVersionId: captured.hold.scopeVersionId,
        basis: captured.hold.amount,
        rate: basisPoints(1000),
        policyName: 'commerce.test-platform-fee',
        policyVersion: 1,
        computedAt: later(3),
      });
      current = await reload(tx, payment.id);
      expect(current.state).toBe('CAPTURED');

      // two partial refunds: CAPTURED -> PARTIALLY_REFUNDED -> REFUNDED (D-9)
      for (const [minor, minute, expected] of [
        [5_000n, 4, 'PARTIALLY_REFUNDED'],
        [7_500n, 5, 'REFUNDED'],
      ] as const) {
        const captures = await payments.listCaptures(tx, current.id);
        const asked = prepareRefund(current, {
          actor: staff,
          captures,
          refunds: await payments.listRefunds(tx, current.id),
          amount: usd(minor),
          requestedAt: later(minute),
        });
        const requested = await payments.requestRefund(
          tx,
          current.id,
          current.version,
          asked.refund,
        );
        current = { ...current, version: requested.rootVersion };
        const done = completeRefund(current, {
          captures,
          refunds: await payments.listRefunds(tx, current.id),
          refundId: requested.refund.id,
          fact: fact(minute),
        });
        if (done.change === null) throw new Error('expected a move');
        current = await payments.savePayment(tx, done.change);
        await payments.completeRefund(tx, current.id, current.version, done.completion);
        current = await reload(tx, current.id);
        expect(current.state).toBe(expected);
      }
      return payment.id;
    });
    const final = await inTx((tx) => reload(tx, id));
    expect(final.state).toBe('REFUNDED');
  });

  test('a payout from NOT_ELIGIBLE to PAID; a claim while held keeps it in HOLD', async () => {
    const result = await inTx(async (tx) => {
      const price = { scopeVersionId: newId(), amount: usd(10_000n) };
      let { payment } = await authorized(tx, price);
      const holds = await payments.listAuthorizations(tx, payment.id);
      payment = await payments.savePayment(
        tx,
        requestCapture(payment, {
          actor: staff,
          authorizations: holds,
          currentApprovedPrice: price,
          amount: price.amount,
        }).change,
      );
      const captured = confirmCapture(payment, {
        authorizations: holds,
        captures: [],
        fact: fact(2),
      });
      payment = await payments.savePayment(tx, captured.change);
      const recorded = await payments.recordCapture(
        tx,
        payment.id,
        payment.version,
        captured.capture,
      );
      const split = await payments.recordFeeSplit(tx, payment.id, recorded.rootVersion, {
        paymentCaptureId: recorded.capture.id,
        paymentAuthorizationId: captured.hold.paymentAuthorizationId,
        scopeVersionId: captured.hold.scopeVersionId,
        basis: captured.hold.amount,
        rate: basisPoints(1000),
        policyName: 'commerce.test-platform-fee',
        policyVersion: 1,
        computedAt: later(2),
      });
      const processing = await payments.recordProcessingFee(tx, payment.id, split.rootVersion, {
        paymentCaptureId: recorded.capture.id,
        amount: usd(300n),
        recordedAt: later(2),
      });
      const share = split.split.payeeAmount;
      let payout: Payout = await payouts.createPayout(tx, {
        payeeAmountId: share.id,
        processingFeeId: processing.processingFee.id,
        paymentId: payment.id,
        paymentCaptureId: recorded.capture.id,
        payeeOrganizationId: share.payeeOrganizationId,
        payeeShare: share.amount,
        processingFee: processing.processingFee.amount,
        provider: PROVIDER,
      });
      const facts = async (claimOpen: boolean): Promise<PayoutEligibilityFacts> => ({
        paymentRecords: {
          payment: await reload(tx, payment.id),
          refunds: await payments.listRefunds(tx, payment.id),
          disputes: await payments.listDisputes(tx, payment.id),
        },
        workCompletion: { completedAt: at },
        customerSignoff: 'NOT_SIGNED_OFF',
        claimOpen,
        riskHold: false,
        payeeActive: true,
      });
      // with no release rule nothing is eligible (OD-W6-07)
      const refused = await appRejection(
        (async () =>
          markPayoutEligible(payout, { facts: await facts(false), rule: null, now: later(3) }))(),
      );
      expect(refused.code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
      payout = await payouts.savePayout(
        tx,
        markPayoutEligible(payout, { facts: await facts(false), rule: RULE, now: later(3) }).change,
      );
      payout = await payouts.savePayout(tx, placePayoutHold(payout).change);
      const held = await appRejection(
        (async () =>
          requestPayoutRelease(payout, {
            actor: staff,
            facts: await facts(true),
            rule: RULE,
            now: later(4),
          }))(),
      );
      expect(held.code).toBe('COMMERCE_PAYOUT_NOT_ELIGIBLE');
      payout = await payouts.savePayout(
        tx,
        requestPayoutRelease(payout, {
          actor: staff,
          facts: await facts(false),
          rule: RULE,
          now: later(5),
        }).change,
      );
      payout = await payouts.savePayout(
        tx,
        confirmPayoutRelease(payout, { fact: fact(6, 'po_TEST_1') }).change,
      );
      payout = await payouts.savePayout(tx, confirmPayoutPaid(payout, { fact: fact(7) }).change);
      return payout;
    });
    expect(result.state).toBe('PAID');
    expect(result.providerPayoutReference).toBe('po_TEST_1');
    expect(result.amount).toEqual(usd(8_700n));
  });

  test('two confirmations of one capture race: exactly one commits, the other writes nothing', async () => {
    for (let round = 0; round < 5; round += 1) {
      const price = { scopeVersionId: newId(), amount: usd(10_000n) };
      const pendingId = await inTx(async (tx) => {
        const { payment } = await authorized(tx, price);
        const holds = await payments.listAuthorizations(tx, payment.id);
        const charge = requestCapture(payment, {
          actor: staff,
          authorizations: holds,
          currentApprovedPrice: price,
          amount: price.amount,
        });
        return (await payments.savePayment(tx, charge.change)).id;
      });
      const seen = await inTx(async (tx) => ({
        payment: await reload(tx, pendingId),
        holds: await payments.listAuthorizations(tx, pendingId),
      }));
      const outcomes = await Promise.allSettled(
        [8, 9].map((minute) =>
          db().transaction(async (tx) => {
            const done = confirmCapture(seen.payment, {
              authorizations: seen.holds,
              captures: [],
              fact: fact(minute),
            });
            const saved = await payments.savePayment(tx, done.change);
            return payments.recordCapture(tx, saved.id, saved.version, done.capture);
          }),
        ),
      );
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      const loser = outcomes.find((o) => o.status === 'rejected');
      expect(isAppError(loser?.reason) && loser.reason.code).toBe('VERSION_CONFLICT');
      const after = await inTx(async (tx) => ({
        payment: await reload(tx, pendingId),
        captures: await payments.listCaptures(tx, pendingId),
      }));
      expect(after.payment.state).toBe('CAPTURED');
      expect(after.captures).toHaveLength(1);
    }
  });

  test('a change computed from a stale read is refused with nothing written', async () => {
    const price = { scopeVersionId: newId(), amount: usd(10_000n) };
    const { stale, id } = await inTx(async (tx) => {
      const { payment } = await authorized(tx, price);
      const holds = await payments.listAuthorizations(tx, payment.id);
      const charge = requestCapture(payment, {
        actor: staff,
        authorizations: holds,
        currentApprovedPrice: price,
        amount: price.amount,
      });
      await payments.savePayment(tx, charge.change);
      return { stale: charge.change, id: payment.id };
    });
    const error = await appRejection(inTx((tx) => payments.savePayment(tx, stale)));
    expect(error.code).toBe('VERSION_CONFLICT');
    expect((await inTx((tx) => reload(tx, id))).state).toBe('CAPTURE_PENDING');
  });

  test('a second payment for a work order with a live payment is refused by the rule', async () => {
    const error = await appRejection(
      inTx(async (tx) => {
        const { payment } = await newPayment(tx);
        const input = { ...payment, currency: 'USD' };
        preparePayment(input, await payments.listPaymentsForWorkOrder(tx, payment.workOrderId));
      }),
    );
    expect(error.code).toBe('COMMERCE_LIVE_PAYMENT_EXISTS');
  });
});
