import {
  PORT_SUITE_OPERATION_ID,
  PORT_SUITE_OTHER_AMOUNT,
  type PortMethod,
  type PortOutcome,
  type PortUnderTest,
  paymentPortSuite,
} from '@fixora/platform-payments/testing';
import { describe, expect, test } from 'vitest';

import { createStripePaymentProviders } from './adapter.js';
import { type Reply, error, object, ok, recorder } from './recorder.test-support.js';

/**
 * The Stripe adapter against the shared port suite, the one the scripted fake passes in
 * `platform/payments/src/port-suite.test.ts` (FIX-COM-006 box 4). No network: each outcome is an
 * answer of `fixtures/*.json`, written from Stripe's published shapes and replayed through the real
 * SDK client. **It is not a run against Stripe's test mode**, which box 4 asks for: that is
 * `test-support/test-mode-run.ts`, and the cases it could not reach are in `unproven-cases.json`.
 */
const ACCOUNT = 'acct_Fx0000000001';
const PI = 'payment_intent_requires_capture';

/** The hold after it ended, and Stripe's refusal to end it, with the intent as it stands. */
const released = object('payment_intent_incremented', {
  status: 'canceled',
  amount_capturable: 0,
  canceled_at: 1764590400,
});
const notReleased = (intent: unknown): Reply => ({
  status: 400,
  body: {
    error: {
      type: 'invalid_request_error',
      code: 'payment_intent_unexpected_state',
      message: 'fixture message, never read',
      payment_intent: intent,
    },
  },
});

/** What Stripe states instead of the amount asked for; the asked one stays elsewhere on the object. */
const OTHER = Number(PORT_SUITE_OTHER_AMOUNT.amountMinor);

/** Stripe's list of a kind: another call's record, then the ones of this operation. */
const listOf = (name: 'customer' | 'account', prefix: string, count: number): Reply =>
  ok({
    object: 'list',
    has_more: false,
    data: [
      object(name, { id: `${prefix}_Fx0000000009` }),
      ...Array.from({ length: count }, (_, n) =>
        object(name, {
          id: `${prefix}_Fx000000000${String(n + 1)}`,
          metadata: { fixora_operation_id: PORT_SUITE_OPERATION_ID },
        }),
      ),
    ],
  });
const searchReplies = (name: 'customer' | 'account', prefix: string) => ({
  FOUND: listOf(name, prefix, 1),
  SEVERAL: listOf(name, prefix, 2),
  NOT_FOUND: listOf(name, prefix, 0),
  PROVIDER_INVALID_RESPONSE: ok({ object: 'list', has_more: false, data: null }),
});

/** Stripe's list of a charge's disputes: the first is won, the next still waits for an answer. */
const disputeList = (count: number): Reply =>
  ok({
    object: 'list',
    has_more: false,
    data: ['won', 'needs_response'].slice(0, count).map((status, n) => ({
      id: `dp_Fx000000000${String(n + 1)}`,
      object: 'dispute',
      status,
      amount: 700,
      currency: 'usd',
    })),
  });

/** Stripe's list of a charge's refunds: the first was paid, the next is still pending. */
const refundList = (count: number): Reply =>
  ok({
    object: 'list',
    has_more: false,
    data: [object('refund_succeeded'), object('refund_pending', { id: 're_Fx0000000002' })].slice(
      0,
      count,
    ),
  });

/** Stripe's list of an account's payouts: the first is Fixora's and paid, the next names no request. */
const payoutList = (count: number): Reply =>
  ok({
    object: 'list',
    has_more: false,
    data: [
      object('payout_pending', {
        status: 'paid',
        metadata: { fixora_operation_id: PORT_SUITE_OPERATION_ID },
      }),
      object('payout_pending', { id: 'po_Fx0000000002', metadata: {} }),
    ].slice(0, count),
  });

/** Stripe's list of a customer's holds: the first is cancelled, the next still stands. */
const holdList = (count: number): Reply =>
  ok({
    object: 'list',
    has_more: false,
    data: [
      object('payment_intent_requires_capture', { status: 'canceled' }),
      object('payment_intent_requires_capture', { id: 'pi_Fx0000000002' }),
    ].slice(0, count),
  });

/** Stripe's card error, naming the same intent the good answers name. */
const DECLINED_FOR_THE_HOLD = error('capture_card_declined');

/** The second hold, an intent of its own. */
const replacement = (fields: Record<string, unknown> = {}) =>
  object(PI, { id: 'pi_Fx0000000002', amount: 15_000, amount_capturable: 15_000, ...fields });

/** One reply for each outcome that differs by method; the failures every method shares follow. */
const REPLIES: Readonly<Record<PortMethod, Partial<Record<PortOutcome, Reply>>>> = {
  createCustomerReference: {
    ANSWERED: ok(object('customer')),
    PROVIDER_INVALID_RESPONSE: ok(object('customer', { id: 42 })),
  },
  createPaymentEntry: {
    ANSWERED: ok(object('setup_intent')),
    PROVIDER_INVALID_RESPONSE: ok(object('setup_intent', { client_secret: null })),
  },
  authorize: {
    SUCCEEDED: ok(object(PI)),
    OTHER_AMOUNT: ok(object(PI, { amount_capturable: OTHER })),
    PENDING: ok(object(PI, { status: 'processing' })),
    DECLINED: DECLINED_FOR_THE_HOLD,
    PROVIDER_INVALID_RESPONSE: ok(object(PI, { status: 'succeeded' })),
  },
  adjustAuthorization: {
    SUCCEEDED: ok(object('payment_intent_incremented')),
    OTHER_AMOUNT: ok(object('payment_intent_incremented', { amount_capturable: OTHER })),
    PENDING: ok(object('payment_intent_incremented', { status: 'processing' })),
    DECLINED: DECLINED_FOR_THE_HOLD,
    PROVIDER_INVALID_RESPONSE: ok(object('payment_intent_incremented', { status: 'other' })),
  },
  replaceAuthorization: {
    SUCCEEDED: ok(replacement()),
    OTHER_AMOUNT: ok(replacement({ amount_capturable: OTHER })),
    PENDING: ok(replacement({ status: 'processing' })),
    DECLINED: {
      status: 402,
      body: {
        error: {
          type: 'card_error',
          code: 'card_declined',
          message: 'fixture message, never read',
          payment_intent: replacement({ status: 'requires_payment_method' }),
        },
      },
    },
    PROVIDER_INVALID_RESPONSE: ok(replacement({ status: 'other' })),
  },
  releaseAuthorization: {
    SUCCEEDED: ok(released),
    OTHER_AMOUNT: ok({ ...released, amount: OTHER }),
    ALREADY_ENDED: notReleased(released),
    DECLINED: notReleased(object('payment_intent_captured')),
    PROVIDER_INVALID_RESPONSE: ok(object(PI)),
  },
  capture: {
    SUCCEEDED: ok(object('payment_intent_captured')),
    OTHER_AMOUNT: ok(object('payment_intent_captured', { amount_received: OTHER })),
    PENDING: ok(object('payment_intent_captured', { status: 'processing' })),
    DECLINED: DECLINED_FOR_THE_HOLD,
    PROVIDER_INVALID_RESPONSE: ok(object('payment_intent_captured', { amount_received: null })),
  },
  refund: {
    SUCCEEDED: ok(object('refund_succeeded')),
    OTHER_AMOUNT: ok(object('refund_succeeded', { amount: OTHER })),
    PENDING: ok(object('refund_pending', { id: 're_Fx0000000001' })),
    DECLINED: ok(object('refund_succeeded', { status: 'failed' })),
    PROVIDER_INVALID_RESPONSE: ok(object('refund_succeeded', { amount: null })),
  },
  getPaymentStatus: {
    SUCCEEDED: ok(object('payment_intent_captured')),
    OTHER_AMOUNT: ok(object('payment_intent_captured', { amount_received: OTHER })),
    PENDING: ok(object('payment_intent_captured', { status: 'processing' })),
    DECLINED: ok(object('payment_intent_captured', { status: 'canceled' })),
    NOT_FOUND: error('not_found'),
    PROVIDER_INVALID_RESPONSE: ok(object('payment_intent_captured', { amount_received: null })),
  },
  listDisputes: {
    FOUND: disputeList(1),
    SEVERAL: disputeList(2),
    NOT_FOUND: disputeList(0),
    PROVIDER_INVALID_RESPONSE: ok({ object: 'list', has_more: false, data: null }),
  },
  listRefunds: {
    FOUND: refundList(1),
    SEVERAL: refundList(2),
    NOT_FOUND: refundList(0),
    PROVIDER_INVALID_RESPONSE: ok({ object: 'list', has_more: false, data: null }),
  },
  listHolds: {
    FOUND: holdList(1),
    SEVERAL: holdList(2),
    NOT_FOUND: holdList(0),
    PROVIDER_INVALID_RESPONSE: ok({ object: 'list', has_more: false, data: null }),
  },
  findCustomerReferences: searchReplies('customer', 'cus'),
  onboardPayee: {
    ANSWERED: ok(object('account_v2')),
    PROVIDER_INVALID_RESPONSE: ok(object('account_v2', { id: 'cus_Fx0000000001' })),
    PROVIDER_UNAVAILABLE: error('v2_rate_limited'),
    PROVIDER_REJECTED: error('v2_invalid_fields'),
    PROVIDER_OUTCOME_UNKNOWN: error('v2_server_error'),
  },
  createOnboardingAddress: {
    ANSWERED: ok(object('account_link')),
    PROVIDER_INVALID_RESPONSE: ok(object('account_link', { url: null })),
  },
  getPayeeStatus: {
    ACTIVE: ok(object('account')),
    PENDING: ok(object('account', { charges_enabled: false })),
    RESTRICTED: ok(
      object('account', {
        requirements: { currently_due: [], disabled_reason: 'requirements.past_due' },
      }),
    ),
    AUTOMATIC_PAYOUTS: ok(object('account', { settings: null })),
    PROVIDER_INVALID_RESPONSE: ok([]),
  },
  createPayout: {
    SUCCEEDED: ok(object('payout_pending', { status: 'paid' })),
    OTHER_AMOUNT: ok(object('payout_pending', { status: 'paid', amount: OTHER })),
    PENDING: ok(object('payout_pending')),
    DECLINED: error('balance_insufficient'),
    PROVIDER_INVALID_RESPONSE: ok(object('payout_pending', { status: 'other' })),
  },
  getPayoutStatus: {
    SUCCEEDED: ok(object('payout_pending', { status: 'paid' })),
    OTHER_AMOUNT: ok(object('payout_pending', { status: 'paid', amount: OTHER })),
    PENDING: ok(object('payout_pending')),
    DECLINED: ok(object('payout_pending', { status: 'failed' })),
    NOT_FOUND: error('not_found'),
    PROVIDER_INVALID_RESPONSE: ok(object('payout_pending', { status: 'other' })),
  },
  listPayouts: {
    FOUND: payoutList(1),
    SEVERAL: payoutList(2),
    NOT_FOUND: payoutList(0),
    PROVIDER_INVALID_RESPONSE: ok({ object: 'list', has_more: false, data: null }),
  },
  findPayees: searchReplies('account', 'acct'),
};
const SHARED: Partial<Record<PortOutcome, Reply>> = {
  PROVIDER_UNAVAILABLE: error('rate_limited'),
  PROVIDER_REJECTED: error('invalid_request'),
  PROVIDER_OUTCOME_UNKNOWN: error('server_error'),
};

function prepare(method: PortMethod, outcome: PortOutcome): PortUnderTest {
  const reply = REPLIES[method][outcome] ?? SHARED[outcome];
  if (reply === undefined) throw new Error(`no recorded answer for ${method}: ${outcome}`);
  return portsWith(method, reply);
}

function portsWith(method: PortMethod, reply: Reply): PortUnderTest {
  // a new company also has its payouts held and asks for the address of its set-up page; a new hold first
  // reads the card of the earlier one
  const held = ok(object('balance_settings_manual'));
  const replies =
    method === 'onboardPayee'
      ? [reply, held, ok(object('account_link'))]
      : method === 'createOnboardingAddress'
        ? [held, reply]
        : method === 'replaceAuthorization'
          ? [ok(object(PI)), reply]
          : // a refund first reads whether the charge has a fee to give back
            method === 'refund'
            ? [ok(object('payment_intent_captured')), reply]
            : [reply];
  const wire = recorder(...replies);
  const ports = createStripePaymentProviders({
    secretKey: 'rk_test_fixture1234',
    fetch: wire.fetch,
    payeeOnboarding: {
      dashboard: 'express',
      feesCollector: 'stripe',
      lossesCollector: 'stripe',
      country: 'US',
      refreshUrl: 'https://example.test/refresh',
      returnUrl: 'https://example.test/return',
    },
    payouts: 'enabled',
    holdRaises: 'enabled',
    clock: () => new Date('2026-12-01T12:00:00.000Z'),
  });
  return {
    ...ports,
    sentOperationIds: () =>
      // the request for a set-up page carries no Fixora key: it creates nothing that lasts
      wire.sent.flatMap(({ idempotencyKey }) => {
        const [, id] = idempotencyKey?.split(`fixora.v1.${method}.`) ?? [];
        return id === undefined ? [] : [id];
      }),
  };
}

const references = {
  payee: ACCOUNT,
  customer: `${ACCOUNT}/cus_Fx0000000001`,
  paymentMethod: 'pm_Fx0000000001',
  authorization: `${ACCOUNT}/pi_Fx0000000001`,
  replacement: `${ACCOUNT}/pi_Fx0000000002`,
  capture: `${ACCOUNT}/pi_Fx0000000001`,
  refund: `${ACCOUNT}/re_Fx0000000001`,
  payout: `${ACCOUNT}/po_Fx0000000001`,
  dispute: `${ACCOUNT}/dp_Fx0000000001`,
};

describe('the Stripe adapter passes the shared port suite', () => {
  for (const { name, run } of paymentPortSuite({ references, prepare })) test(name, run);
});

describe('a success in another currency is an answer the adapter cannot read, never a US dollar amount', () => {
  // the amount is right and only the currency is not: 99.00 EUR must not become 99.00 USD
  for (const currency of ['eur', 'jpy']) {
    const inAnother = (method: PortMethod): PortUnderTest => {
      const reply = REPLIES[method].SUCCEEDED;
      if (reply === undefined || !('body' in reply)) throw new Error(`no success of ${method}`);
      return portsWith(method, ok({ ...(reply.body as object), currency }));
    };
    const cases = paymentPortSuite({ references, prepare: inAnother }).filter(({ name }) => {
      const [method, outcome] = name.split(': ');
      return (
        outcome === 'PROVIDER_INVALID_RESPONSE' &&
        REPLIES[method as PortMethod].SUCCEEDED !== undefined
      );
    });
    test(`${currency}: every method that states an amount`, () => {
      expect(cases).toHaveLength(9);
    });
    for (const { name, run } of cases) test(`${currency}: ${name}`, run);
  }
});
