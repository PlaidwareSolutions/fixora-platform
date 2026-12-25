import {
  type PortMethod,
  type PortOutcome,
  type PortUnderTest,
  paymentPortSuite,
} from '@fixora/platform-payments/testing';
import { describe, test } from 'vitest';

import { createStripePaymentProviders } from './adapter.js';
import { type Reply, error, object, ok, recorder } from './recorder.test-support.js';

/**
 * The Stripe adapter against the shared port suite, the one the scripted fake passes in
 * `platform/payments/src/port-suite.test.ts` (FIX-COM-006 box 4). No network: each outcome is an
 * answer of `fixtures/*.json`, written from Stripe's published shapes and replayed through the real
 * SDK client. **It is not a run against Stripe's test mode**, which box 4 also asks for.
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
    PENDING: ok(object(PI, { status: 'processing' })),
    DECLINED: error('card_declined'),
    PROVIDER_INVALID_RESPONSE: ok(object(PI, { status: 'succeeded' })),
  },
  adjustAuthorization: {
    SUCCEEDED: ok(object('payment_intent_incremented')),
    PENDING: ok(object('payment_intent_incremented', { status: 'processing' })),
    DECLINED: error('card_declined'),
    PROVIDER_INVALID_RESPONSE: ok(object('payment_intent_incremented', { status: 'other' })),
  },
  releaseAuthorization: {
    SUCCEEDED: ok(released),
    ALREADY_ENDED: notReleased(released),
    DECLINED: notReleased(object('payment_intent_captured')),
    PROVIDER_INVALID_RESPONSE: ok(object(PI)),
  },
  capture: {
    SUCCEEDED: ok(object('payment_intent_captured')),
    PENDING: ok(object('payment_intent_captured', { status: 'processing' })),
    DECLINED: error('capture_card_declined'),
    PROVIDER_INVALID_RESPONSE: ok(object('payment_intent_captured', { amount_received: null })),
  },
  refund: {
    SUCCEEDED: ok(object('refund_succeeded')),
    PENDING: ok(object('refund_pending')),
    DECLINED: ok(object('refund_succeeded', { status: 'failed' })),
    PROVIDER_INVALID_RESPONSE: ok(object('refund_succeeded', { amount: null })),
  },
  getPaymentStatus: {
    SUCCEEDED: ok(object('payment_intent_captured')),
    PENDING: ok(object('payment_intent_captured', { status: 'processing' })),
    DECLINED: ok(object('payment_intent_captured', { status: 'canceled' })),
    NOT_FOUND: error('not_found'),
    PROVIDER_INVALID_RESPONSE: ok(object('payment_intent_captured', { amount_received: null })),
  },
  onboardPayee: {
    ANSWERED: ok(object('account')),
    PROVIDER_INVALID_RESPONSE: ok(object('account', { id: 'cus_Fx0000000001' })),
  },
  getPayeeStatus: {
    ACTIVE: ok(object('account')),
    PENDING: ok(object('account', { charges_enabled: false })),
    RESTRICTED: ok(
      object('account', {
        requirements: { currently_due: [], disabled_reason: 'requirements.past_due' },
      }),
    ),
    PROVIDER_INVALID_RESPONSE: ok([]),
  },
  createPayout: {
    SUCCEEDED: ok(object('payout_pending', { status: 'paid' })),
    PENDING: ok(object('payout_pending')),
    DECLINED: error('balance_insufficient'),
    PROVIDER_INVALID_RESPONSE: ok(object('payout_pending', { status: 'other' })),
  },
  getPayoutStatus: {
    SUCCEEDED: ok(object('payout_pending', { status: 'paid' })),
    PENDING: ok(object('payout_pending')),
    DECLINED: ok(object('payout_pending', { status: 'failed' })),
    NOT_FOUND: error('not_found'),
    PROVIDER_INVALID_RESPONSE: ok(object('payout_pending', { status: 'other' })),
  },
};
const SHARED: Partial<Record<PortOutcome, Reply>> = {
  PROVIDER_UNAVAILABLE: error('rate_limited'),
  PROVIDER_REJECTED: error('invalid_request'),
  PROVIDER_OUTCOME_UNKNOWN: error('server_error'),
};

function prepare(method: PortMethod, outcome: PortOutcome): PortUnderTest {
  const reply = REPLIES[method][outcome] ?? SHARED[outcome];
  if (reply === undefined) throw new Error(`no recorded answer for ${method}: ${outcome}`);
  // a new company also asks for the address of its set-up page
  const wire = recorder(reply, ...(method === 'onboardPayee' ? [ok(object('account_link'))] : []));
  const ports = createStripePaymentProviders({
    secretKey: 'rk_test_fixture1234',
    fetch: wire.fetch,
    payeeOnboarding: {
      controller: { stripe_dashboard: { type: 'express' } },
      country: 'US',
      refreshUrl: 'https://example.test/refresh',
      returnUrl: 'https://example.test/return',
    },
    payouts: 'enabled',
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
  capture: `${ACCOUNT}/pi_Fx0000000001`,
  payout: `${ACCOUNT}/po_Fx0000000001`,
};

describe('the Stripe adapter passes the shared port suite', () => {
  for (const { name, run } of paymentPortSuite({ references, prepare })) test(name, run);
});
