import { randomUUID } from 'node:crypto';

import { money } from '@fixora/money';
import * as testing from '@fixora/platform-database/testing';
import {
  type PaymentProviderFact,
  callPaymentProvider,
  readPaymentWebhook,
} from '@fixora/platform-payments';
import {
  createScriptedPaymentProvider,
  paymentWebhookData,
  succeed,
  verifiedPaymentWebhook,
} from '@fixora/platform-payments/testing';
import { isAppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { PaymentCapture } from '../../domain/aggregates/model.js';
import {
  APPLIED_AT,
  EVENT_ID,
  PAYMENT_ID,
  applied,
  authorization,
  payment,
} from '../../domain/state-machines/fixtures.test-support.js';
import { confirmCapture } from '../../domain/state-machines/payment-operations.js';
import { useTestDatabase } from './commerce.test-support.js';

/**
 * FIX-COM-006 acceptance items handed over by FIX-COM-003 (D-23, D-26, D-27), end to end through the
 * payments port's real paths on PostgreSQL: the capture's answer is recorded by the provider-call
 * record (the asked amount and the provider's own time stored), the same capture then arrives as a
 * verified webhook, and both reach the Commerce rule as the same reference and amount: the first is
 * applied, the second is `ALREADY_APPLIED`. Neither fact is built by hand.
 */
const CONTEXT = {
  correlationId: 'com006-commerce',
  cancellation: Object.freeze({ aborted: false }),
};
const USD = (minor: bigint) => money(minor, 'USD');
const PROVIDER_TIME = new Date('2026-11-24T11:30:00.000Z');
/** The operation id the fact's ask names: the call Commerce asked under (second review Maj2). */
const askOf = (fact: PaymentProviderFact): string =>
  fact.ask.kind === 'RECORDED' ? fact.ask.operationId : 'not-joined';
/** The operation id of the call whose answer a fact is (review C6: the source names it). */
const answeredOperation = (fact: PaymentProviderFact): string =>
  fact.origin.kind === 'PROVIDER_RESPONSE' ? fact.origin.operationId : 'not-an-answer';

describe('FIX-COM-006: a fact delivered twice reaches the rules as the same fact', () => {
  const { db } = useTestDatabase(testing, { beforeAll, afterAll });

  async function answeredCapture(
    fake: ReturnType<typeof createScriptedPaymentProvider>,
  ): Promise<PaymentProviderFact> {
    const call = {
      operation: 'capture' as const,
      input: {
        operationId: randomUUID(),
        authorizationReference: 'pi_TEST_1',
        amount: USD(10_000n),
        platformFee: USD(1_500n),
      },
    };
    const outcome = await callPaymentProvider(db(), fake.providers, call, CONTEXT);
    const result = outcome.kind === 'RESULT' ? outcome.result : undefined;
    if (result?.status !== 'SUCCEEDED' || result.fact === null) {
      throw new Error('expected a confirmed capture');
    }
    return result.fact;
  }

  test('the answer, then the webhook: APPLIED, then ALREADY_APPLIED', async () => {
    const fake = createScriptedPaymentProvider({ provider: 'test-provider' });
    fake.scripts.capture.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: 'ch_TEST_9',
        amount: USD(10_000n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    const answered = await answeredCapture(fake);
    expect(answered).toMatchObject({
      ask: { kind: 'RECORDED', amount: USD(10_000n) },
      amount: USD(10_000n),
      providerReference: 'ch_TEST_9',
    });

    const first = applied(
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: askOf(answered),
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [],
        fact: {
          evidence: answered,
          source: { kind: 'PROVIDER_RESPONSE', operationId: answeredOperation(answered) },
        },
      }),
    );
    expect(first.capture).toMatchObject({ amount: USD(10_000n), providerReference: 'ch_TEST_9' });
    // D-26: the row time is Fixora's; the provider's time travels on the transition record only
    expect(first.capture.capturedAt).toEqual(APPLIED_AT);
    expect(first.transitions[0]?.fact?.occurredAt).toEqual(PROVIDER_TIME);
    const recorded: PaymentCapture = Object.freeze({
      id: randomUUID(),
      paymentId: PAYMENT_ID,
      amount: first.capture.amount,
      providerReference: first.capture.providerReference ?? null,
      capturedAt: first.capture.capturedAt,
      createdAt: APPLIED_AT,
    });

    // the receipt's transaction, as the API route hands it (second review B1)
    const event = await verifiedPaymentWebhook(
      'evt_TEST_capture_9',
      paymentWebhookData({
        subject: 'CAPTURE',
        outcome: 'CONFIRMED',
        providerReference: 'ch_TEST_9',
        amount: USD(10_000n),
        occurredAt: PROVIDER_TIME,
        // a capture joins only by the operation id the provider echoes (second review Maj2)
        operationId: askOf(answered),
      }),
    );
    const { fact: delivered } = await db().transaction((tx) =>
      readPaymentWebhook(tx, event, 'test-provider'),
    );
    // review A1: the webhook joined the capture's call record and carries its ask
    expect(delivered.ask).toMatchObject({ kind: 'RECORDED', amount: USD(10_000n) });
    expect(
      confirmCapture(payment('CAPTURED', { version: 5 }), {
        askedUnder: askOf(answered),
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [recorded],
        fact: {
          evidence: delivered,
          source: {
            kind: 'PROVIDER_EVENT',
            providerEventId: EVENT_ID,
            eventId: 'evt_TEST_capture_9',
          },
        },
      }),
    ).toEqual({ outcome: 'ALREADY_APPLIED' });
    expect(fake.scripts.capture.callCount).toBe(1);
  });

  test('an answer for another amount than the ask is refused against the recorded ask, with reconciliation', async () => {
    const fake = createScriptedPaymentProvider({ provider: 'test-provider' });
    fake.scripts.capture.script(
      succeed({
        status: 'SUCCEEDED',
        providerReference: 'ch_TEST_10',
        amount: USD(9_999n),
        occurredAt: PROVIDER_TIME,
      }),
    );
    const answered = await answeredCapture(fake);
    let error: unknown;
    try {
      confirmCapture(payment('CAPTURE_PENDING'), {
        askedUnder: askOf(answered),
        appliedAt: APPLIED_AT,
        authorizations: [authorization(1)],
        captures: [],
        fact: {
          evidence: answered,
          source: { kind: 'PROVIDER_RESPONSE', operationId: answeredOperation(answered) },
        },
      });
    } catch (caught) {
      error = caught;
    }
    expect(isAppError(error) && error.details).toEqual({
      rule: 'PROVIDER_AMOUNT_MISMATCH',
      reconciliation_required: true,
    });
  });
});
