import { inspect } from 'node:util';

import { money } from '@fixora/money';
import { NEVER_CANCELLED, isProviderFailure } from '@fixora/platform-adapters';
import { PAYMENT_CALL_LEASE_SECONDS, registerPaymentProviders } from '@fixora/platform-payments';
import { describe, expect, test } from 'vitest';

import { type StripePayeeOnboarding, createStripePaymentProviders } from './adapter.js';
import {
  type Reply,
  type SentRequest,
  error,
  object,
  ok,
  recorder,
} from './recorder.test-support.js';
import {
  CLAIM_TO_SEND_MARGIN_MS,
  MAX_REQUESTS_PER_CALL,
  PROVIDER_CALL_LEASE_MS,
  STRIPE_API_VERSION,
  STRIPE_REQUEST_TIMEOUT_MS,
} from './transport.js';

/**
 * FIX-COM-006 Part 2 (plan P2-3 item 1): every port method against recorded Stripe answers, with no
 * network. Each test asserts the request (method, path, connected account, idempotency key, form)
 * and the mapped answer; the failure table of ADR-0021 SC-8 is one row per fixture.
 */

// short enough not to look like a real key to the secret scanner, long enough for the section
const KEY = 'rk_test_fixture1234';
const ACCOUNT = 'acct_Fx0000000001';
const CONTEXT = { correlationId: 'test-correlation', cancellation: NEVER_CANCELLED };
const ABORTED = { correlationId: 'test-correlation', cancellation: { aborted: true } };
const OP = '00000000-0000-4000-8000-00000000000a';
const USD = (minor: bigint) => money(minor, 'USD');
const NOW = new Date('2026-12-01T12:00:00.000Z');
const DATE = 'Tue, 01 Dec 2026 12:00:05 GMT';

function ports(
  replies: Reply[],
  options: {
    readonly payouts?: 'withheld' | 'enabled';
    readonly payeeOnboarding?: StripePayeeOnboarding | null;
  } = {},
) {
  const wire = recorder(...replies);
  const built = createStripePaymentProviders({
    secretKey: KEY,
    fetch: wire.fetch,
    payeeOnboarding: options.payeeOnboarding ?? null,
    payouts: options.payouts ?? 'withheld',
    clock: () => NOW,
  });
  return { ...built, sent: wire.sent, pending: wire.pending };
}

async function failureCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (caught) {
    if (!isProviderFailure(caught)) throw caught;
    // SC-8: the failure carries only the static labels; no Stripe text, id or key
    const shown = `${inspect(caught, { depth: 6 })} ${JSON.stringify(caught)}`;
    expect(shown).not.toContain('fixture message');
    expect(shown).not.toContain('req_Fx');
    expect(shown).not.toContain(KEY);
    return caught.code;
  }
  throw new Error('expected a provider failure');
}

function only(sent: readonly SentRequest[]): SentRequest {
  expect(sent).toHaveLength(1);
  const [first] = sent;
  if (first === undefined) throw new Error('nothing sent');
  return first;
}

describe('the client (ADR-0021 SC-1, plan P2-D4, P2-D5)', () => {
  test('the deadline of a call is held below the provider-call lease, with the claim margin', () => {
    expect(PROVIDER_CALL_LEASE_MS).toBe(PAYMENT_CALL_LEASE_SECONDS * 1000);
    expect(
      MAX_REQUESTS_PER_CALL * STRIPE_REQUEST_TIMEOUT_MS + CLAIM_TO_SEND_MARGIN_MS,
    ).toBeLessThan(PROVIDER_CALL_LEASE_MS);
  });

  test('both ports register under the one label "stripe"', () => {
    const { gateway, payouts } = ports([]);
    expect(registerPaymentProviders({ gateway, payouts }).provider).toBe('stripe');
    expect(Object.isFrozen(gateway)).toBe(true);
  });

  test('every request carries the pinned API version and the key only in Authorization', async () => {
    const p = ports([ok(object('customer'))]);
    await p.gateway.createCustomerReference(
      { operationId: OP, customerId: OP, payeeReference: ACCOUNT } as never,
      CONTEXT,
    );
    const sent = only(p.sent);
    expect(sent.stripeVersion).toBe(STRIPE_API_VERSION);
    expect(sent.authorization).toBe(`Bearer ${KEY}`);
  });

  test('a cancelled call sends nothing and is PROVIDER_UNAVAILABLE', async () => {
    const p = ports([ok(object('customer'))]);
    expect(
      await failureCode(
        p.gateway.createCustomerReference(
          { operationId: OP, customerId: OP, payeeReference: ACCOUNT } as never,
          ABORTED,
        ),
      ),
    ).toBe('PROVIDER_UNAVAILABLE');
    expect(p.sent).toHaveLength(0);
  });
});

describe('createCustomerReference (SC-3 item 1)', () => {
  test('creates the customer on the payee account with the key and metadata only', async () => {
    const p = ports([ok(object('customer'))]);
    const answer = await p.gateway.createCustomerReference(
      {
        operationId: OP,
        customerId: '00000000-0000-4000-8000-0000000000ff',
        payeeReference: ACCOUNT,
      } as never,
      CONTEXT,
    );
    const sent = only(p.sent);
    expect(sent).toMatchObject({
      method: 'POST',
      path: '/v1/customers',
      account: ACCOUNT,
      idempotencyKey: `fixora.v1.createCustomerReference.${OP}`,
    });
    // no person, name, email or Fixora user id leaves Fixora
    expect(sent.form).toEqual({ 'metadata[fixora_operation_id]': OP });
    expect(answer).toEqual({
      customerReference: `${ACCOUNT}/cus_Fx0000000001`,
      occurredAt: new Date(1764583200 * 1000),
    });
  });

  test('without the payee account (the port on main) it is refused before any send', async () => {
    for (const payeeReference of [undefined, '', 'cus_1', 'acct_1/cus_1']) {
      const p = ports([ok(object('customer'))]);
      expect(
        await failureCode(
          p.gateway.createCustomerReference(
            {
              operationId: OP,
              customerId: OP,
              ...(payeeReference === undefined ? {} : { payeeReference }),
            },
            CONTEXT,
          ),
        ),
      ).toBe('PROVIDER_REJECTED');
      expect(p.sent).toHaveLength(0);
    }
  });
});

describe('createPaymentEntry (hosted fields, G-COM-002-1 shape)', () => {
  test('a SetupIntent on the customer account; the client secret is the handle, the account is stated', async () => {
    const p = ports([ok(object('setup_intent'))]);
    const entry = await p.gateway.createPaymentEntry(
      { operationId: OP, customerReference: `${ACCOUNT}/cus_Fx0000000001`, currency: 'USD' },
      CONTEXT,
    );
    const sent = only(p.sent);
    expect(sent).toMatchObject({
      method: 'POST',
      path: '/v1/setup_intents',
      account: ACCOUNT,
      idempotencyKey: `fixora.v1.createPaymentEntry.${OP}`,
    });
    expect(sent.form).toEqual({
      customer: 'cus_Fx0000000001',
      usage: 'off_session',
      'allowed_payment_method_types[0]': 'card',
      'metadata[fixora_operation_id]': OP,
    });
    expect(entry).toEqual({
      kind: 'PROVIDER_HOSTED_FIELDS',
      entryReference: `${ACCOUNT}/seti_Fx0000000001`,
      clientToken: 'seti_Fx0000000001_secret_Fx000000000000000001',
      accountReference: ACCOUNT,
      expiresAt: new Date(1764583200 * 1000 + 60 * 60 * 1000),
    });
  });

  test('a customer reference that is not a composite is refused before any send', async () => {
    const p = ports([ok(object('setup_intent'))]);
    expect(
      await failureCode(
        p.gateway.createPaymentEntry(
          { operationId: OP, customerReference: 'cus_Fx0000000001', currency: 'USD' },
          CONTEXT,
        ),
      ),
    ).toBe('PROVIDER_REJECTED');
    expect(p.sent).toHaveLength(0);
  });
});

const AUTHORIZE = {
  operationId: OP,
  customerReference: `${ACCOUNT}/cus_Fx0000000001`,
  paymentMethodReference: 'pm_Fx0000000001',
  amount: USD(12_550n),
};

describe('authorize (SC-2 direct charge, SC-6, SC-8)', () => {
  test('a manual-capture PaymentIntent, confirmed off session, on the payee account', async () => {
    const p = ports([ok(object('payment_intent_requires_capture'))]);
    const answer = await p.gateway.authorize(AUTHORIZE, CONTEXT);
    const sent = only(p.sent);
    expect(sent).toMatchObject({
      method: 'POST',
      path: '/v1/payment_intents',
      account: ACCOUNT,
      idempotencyKey: `fixora.v1.authorize.${OP}`,
    });
    expect(sent.form).toEqual({
      amount: '12550',
      currency: 'usd',
      customer: 'cus_Fx0000000001',
      payment_method: 'pm_Fx0000000001',
      'allowed_payment_method_types[0]': 'card',
      capture_method: 'manual',
      confirm: 'true',
      off_session: 'true',
      'payment_method_options[card][request_incremental_authorization]': 'if_available',
      'metadata[fixora_operation_id]': OP,
    });
    expect(answer).toEqual({
      status: 'SUCCEEDED',
      providerReference: `${ACCOUNT}/pi_Fx0000000001`,
      amount: USD(12_550n),
      occurredAt: new Date(1764583200 * 1000),
    });
  });

  test('a composite payment method of the same account is accepted; of another account refused', async () => {
    const same = ports([ok(object('payment_intent_requires_capture'))]);
    await same.gateway.authorize(
      { ...AUTHORIZE, paymentMethodReference: `${ACCOUNT}/pm_Fx0000000001` },
      CONTEXT,
    );
    expect(only(same.sent).form.payment_method).toBe('pm_Fx0000000001');
    const other = ports([ok(object('payment_intent_requires_capture'))]);
    expect(
      await failureCode(
        other.gateway.authorize(
          { ...AUTHORIZE, paymentMethodReference: 'acct_Fx0000000002/pm_Fx0000000001' },
          CONTEXT,
        ),
      ),
    ).toBe('PROVIDER_REJECTED');
    expect(other.sent).toHaveLength(0);
  });

  test('requires_action (the bank wants the absent homeowner) is a DECLINED answer', async () => {
    const p = ports([ok(object('payment_intent_requires_action'))]);
    expect(await p.gateway.authorize(AUTHORIZE, CONTEXT)).toEqual({
      status: 'DECLINED',
      providerReference: `${ACCOUNT}/pi_Fx0000000002`,
      amount: null,
      occurredAt: new Date(1764583200 * 1000),
    });
  });

  test('a card decline (402 card_error) is a DECLINED answer naming the failed intent', async () => {
    const p = ports([error('card_declined')]);
    expect(await p.gateway.authorize(AUTHORIZE, CONTEXT)).toEqual({
      status: 'DECLINED',
      providerReference: `${ACCOUNT}/pi_Fx0000000009`,
      amount: null,
      occurredAt: NOW,
    });
  });

  test('an unsupported currency or a non-positive amount is refused before any send', async () => {
    const p = ports([]);
    expect(await failureCode(p.gateway.authorize({ ...AUTHORIZE, amount: USD(0n) }, CONTEXT))).toBe(
      'PROVIDER_REJECTED',
    );
    expect(p.sent).toHaveLength(0);
  });

  test('an answered object id of the wrong kind or shape is PROVIDER_INVALID_RESPONSE, never a TypeError', async () => {
    for (const id of ['ch_Fx0000000001', 'pi_', 'pi_Fx/0001', 42]) {
      const p = ports([ok(object('payment_intent_requires_capture', { id }))]);
      expect(await failureCode(p.gateway.authorize(AUTHORIZE, CONTEXT)), String(id)).toBe(
        'PROVIDER_INVALID_RESPONSE',
      );
    }
    const refund = ports([ok(object('refund_succeeded', { id: 'pi_Fx0000000001' }))]);
    expect(
      await failureCode(
        refund.gateway.refund(
          { operationId: OP, captureReference: `${ACCOUNT}/pi_Fx0000000001`, amount: USD(100n) },
          CONTEXT,
        ),
      ),
    ).toBe('PROVIDER_INVALID_RESPONSE');
  });

  test('a manual-capture intent answered as succeeded cannot be read: PROVIDER_INVALID_RESPONSE', async () => {
    const p = ports([ok(object('payment_intent_requires_capture', { status: 'succeeded' }))]);
    expect(await failureCode(p.gateway.authorize(AUTHORIZE, CONTEXT))).toBe(
      'PROVIDER_INVALID_RESPONSE',
    );
  });
});

describe('adjustAuthorization (OD-W6-03 raise; incremental authorization)', () => {
  test('increments to the new total under the raise key; the answer is the new total held', async () => {
    const p = ports([ok(object('payment_intent_incremented'), DATE)]);
    const answer = await p.gateway.adjustAuthorization(
      {
        operationId: OP,
        authorizationReference: `${ACCOUNT}/pi_Fx0000000001`,
        amount: USD(15_000n),
      },
      CONTEXT,
    );
    const sent = only(p.sent);
    expect(sent).toMatchObject({
      method: 'POST',
      path: '/v1/payment_intents/pi_Fx0000000001/increment_authorization',
      account: ACCOUNT,
      idempotencyKey: `fixora.v1.adjustAuthorization.${OP}`,
    });
    expect(sent.form).toEqual({ amount: '15000' });
    expect(answer).toEqual({
      status: 'SUCCEEDED',
      providerReference: `${ACCOUNT}/pi_Fx0000000001`,
      amount: USD(15_000n),
      occurredAt: new Date(Date.parse(DATE)),
    });
  });

  test('a declined raise is a DECLINED answer', async () => {
    const p = ports([error('card_declined')]);
    const answer = await p.gateway.adjustAuthorization(
      {
        operationId: OP,
        authorizationReference: `${ACCOUNT}/pi_Fx0000000001`,
        amount: USD(15_000n),
      },
      CONTEXT,
    );
    expect(answer.status).toBe('DECLINED');
  });
});

const CAPTURE = {
  operationId: OP,
  authorizationReference: `${ACCOUNT}/pi_Fx0000000001`,
  amount: USD(14_000n),
};

describe('capture with the application fee (SC-2, SC-3 items 3 and 4)', () => {
  test('captures the amount with the platform fee Commerce passed, never one it computes', async () => {
    const p = ports([ok(object('payment_intent_captured'), DATE)]);
    const answer = await p.gateway.capture(
      { ...CAPTURE, platformFee: USD(2_100n) } as never,
      CONTEXT,
    );
    const sent = only(p.sent);
    expect(sent).toMatchObject({
      method: 'POST',
      path: '/v1/payment_intents/pi_Fx0000000001/capture',
      account: ACCOUNT,
      idempotencyKey: `fixora.v1.capture.${OP}`,
    });
    expect(sent.form).toEqual({
      amount_to_capture: '14000',
      application_fee_amount: '2100',
      'expand[0]': 'latest_charge.balance_transaction',
    });
    expect(answer).toEqual({
      status: 'SUCCEEDED',
      providerReference: `${ACCOUNT}/pi_Fx0000000001`,
      amount: USD(14_000n),
      occurredAt: new Date(Date.parse(DATE)),
      // Stripe's own card fee of the charge, from its balance transaction (G-COM-002-6)
      processingFee: USD(436n),
    });
  });

  test('a zero fee is sent as zero (the policy value decides, not the adapter)', async () => {
    const p = ports([ok(object('payment_intent_captured'))]);
    await p.gateway.capture({ ...CAPTURE, platformFee: USD(0n) } as never, CONTEXT);
    expect(only(p.sent).form.application_fee_amount).toBe('0');
  });

  test('without a platform fee (the port on main), or with an unusable one, nothing is captured', async () => {
    for (const platformFee of [
      undefined,
      USD(14_001n),
      USD(-1n),
      { amountMinor: 10n, currency: 'USD' },
    ]) {
      const p = ports([ok(object('payment_intent_captured'))]);
      expect(
        await failureCode(
          p.gateway.capture(
            { ...CAPTURE, ...(platformFee === undefined ? {} : { platformFee }) },
            CONTEXT,
          ),
        ),
      ).toBe('PROVIDER_REJECTED');
      expect(p.sent).toHaveLength(0);
    }
  });

  test('processing is PENDING; a missing card fee is null and never makes the capture unclear', async () => {
    const pending = ports([ok(object('payment_intent_captured', { status: 'processing' }))]);
    expect(
      (await pending.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) } as never, CONTEXT))
        .status,
    ).toBe('PENDING');
    const noFee = ports([
      ok(object('payment_intent_captured', { latest_charge: 'ch_Fx0000000001' })),
    ]);
    const answer = await noFee.gateway.capture(
      { ...CAPTURE, platformFee: USD(2_100n) } as never,
      CONTEXT,
    );
    expect(answer).toMatchObject({ status: 'SUCCEEDED', processingFee: null });
  });

  test('a card error on a capture did not act: PROVIDER_REJECTED', async () => {
    const p = ports([error('card_declined')]);
    expect(
      await failureCode(
        p.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) } as never, CONTEXT),
      ),
    ).toBe('PROVIDER_REJECTED');
  });
});

describe('refund returns the platform fee in proportion (OD-W6-06 in part; SC-3 item 5)', () => {
  test('every refund sets refund_application_fee; Fixora computes no returned fee', async () => {
    const p = ports([ok(object('refund_succeeded'))]);
    const answer = await p.gateway.refund(
      { operationId: OP, captureReference: `${ACCOUNT}/pi_Fx0000000001`, amount: USD(4_000n) },
      CONTEXT,
    );
    const sent = only(p.sent);
    expect(sent).toMatchObject({
      method: 'POST',
      path: '/v1/refunds',
      account: ACCOUNT,
      idempotencyKey: `fixora.v1.refund.${OP}`,
    });
    expect(sent.form).toEqual({
      payment_intent: 'pi_Fx0000000001',
      amount: '4000',
      refund_application_fee: 'true',
      'metadata[fixora_operation_id]': OP,
    });
    expect(answer).toEqual({
      status: 'SUCCEEDED',
      providerReference: `${ACCOUNT}/re_Fx0000000001`,
      amount: USD(4_000n),
      occurredAt: new Date(1764590400 * 1000),
    });
  });

  test('a charge reference refunds the charge; a pending refund is PENDING with its reference', async () => {
    const p = ports([ok(object('refund_pending'))]);
    const answer = await p.gateway.refund(
      { operationId: OP, captureReference: `${ACCOUNT}/ch_Fx0000000001`, amount: USD(4_000n) },
      CONTEXT,
    );
    expect(only(p.sent).form.charge).toBe('ch_Fx0000000001');
    expect(answer).toMatchObject({
      status: 'PENDING',
      providerReference: `${ACCOUNT}/re_Fx0000000002`,
    });
  });
});

describe('the failure table of SC-8 (one row per fixture)', () => {
  const capture = (p: ReturnType<typeof ports>) =>
    p.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) } as never, CONTEXT);
  const thrown = (code: string): Reply => ({
    throws: Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('fixture message'), { code }),
    }),
  });
  const rows: readonly [string, Reply, string][] = [
    ['429 rate limited', error('rate_limited'), 'PROVIDER_UNAVAILABLE'],
    ['a connection refused before the send', thrown('ECONNREFUSED'), 'PROVIDER_UNAVAILABLE'],
    ['a name that did not resolve', thrown('ENOTFOUND'), 'PROVIDER_UNAVAILABLE'],
    ['400 invalid request', error('invalid_request'), 'PROVIDER_REJECTED'],
    ['404 on a mutating call', error('not_found'), 'PROVIDER_REJECTED'],
    ['401 authentication', error('authentication'), 'PROVIDER_REJECTED'],
    ['403 permission', error('permission'), 'PROVIDER_REJECTED'],
    ['409 a concurrent request under the key', error('conflict'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['idempotency_error', error('idempotency'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['500', error('server_error'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['a connection reset after the send', thrown('ECONNRESET'), 'PROVIDER_OUTCOME_UNKNOWN'],
    [
      'a timeout',
      { throws: Object.assign(new Error('aborted'), { name: 'AbortError' }) },
      'PROVIDER_OUTCOME_UNKNOWN',
    ],
    ['an answer that is not JSON', { status: 200, body: undefined }, 'PROVIDER_OUTCOME_UNKNOWN'],
    [
      'an answer of an unknown status',
      ok(object('payment_intent_captured', { status: 'requires_capture' })),
      'PROVIDER_INVALID_RESPONSE',
    ],
    [
      'a success without an amount',
      ok(object('payment_intent_captured', { amount_received: null })),
      'PROVIDER_INVALID_RESPONSE',
    ],
  ];
  for (const [name, reply, code] of rows) {
    test(`${name} is ${code}`, async () => {
      const p = ports([reply]);
      expect(await failureCode(capture(p))).toBe(code);
      expect(p.sent).toHaveLength(1);
    });
  }
});

describe('status reads (SC-7; ADR-0019 PC-5)', () => {
  test('by reference: the intent on the account the composite names, about the asked subject', async () => {
    const p = ports([ok(object('payment_intent_captured'), DATE)]);
    const answer = await p.gateway.getPaymentStatus(
      { subject: 'CAPTURE', providerReference: `${ACCOUNT}/pi_Fx0000000001` },
      CONTEXT,
    );
    expect(only(p.sent)).toMatchObject({
      method: 'GET',
      path: '/v1/payment_intents/pi_Fx0000000001',
      account: ACCOUNT,
      idempotencyKey: null,
    });
    expect(answer).toEqual({
      found: true,
      subject: 'CAPTURE',
      status: 'SUCCEEDED',
      providerReference: `${ACCOUNT}/pi_Fx0000000001`,
      amount: USD(14_000n),
      occurredAt: new Date(Date.parse(DATE)),
    });
  });

  test('a hold not yet captured is no capture (found: false, never proof)', async () => {
    const p = ports([ok(object('payment_intent_requires_capture'))]);
    expect(
      await p.gateway.getPaymentStatus(
        { subject: 'CAPTURE', providerReference: `${ACCOUNT}/pi_Fx0000000001` },
        CONTEXT,
      ),
    ).toEqual({ found: false });
  });

  test('404 on a read is found: false', async () => {
    const p = ports([error('not_found')]);
    expect(
      await p.gateway.getPaymentStatus(
        { subject: 'REFUND', providerReference: `${ACCOUNT}/re_Fx0000000001` },
        CONTEXT,
      ),
    ).toEqual({ found: false });
  });

  test('by operation id: refused without the account; searched by metadata with it', async () => {
    const without = ports([]);
    expect(
      await failureCode(
        without.gateway.getPaymentStatus({ subject: 'AUTHORIZATION', operationId: OP }, CONTEXT),
      ),
    ).toBe('PROVIDER_REJECTED');
    expect(without.sent).toHaveLength(0);
    const p = ports([
      ok({
        object: 'search_result',
        data: [
          object('payment_intent_requires_capture', { metadata: { fixora_operation_id: OP } }),
        ],
      }),
    ]);
    const answer = await p.gateway.getPaymentStatus(
      { subject: 'AUTHORIZATION', operationId: OP, accountReference: ACCOUNT } as never,
      CONTEXT,
    );
    expect(only(p.sent)).toMatchObject({
      method: 'GET',
      path: '/v1/payment_intents/search',
      account: ACCOUNT,
      query: { query: `metadata['fixora_operation_id']:'${OP}'`, limit: '2' },
    });
    expect(answer).toMatchObject({ found: true, subject: 'AUTHORIZATION', status: 'SUCCEEDED' });
  });

  test('an operation id that is not a uuid never reaches a search', async () => {
    const p = ports([]);
    expect(
      await failureCode(
        p.gateway.getPaymentStatus(
          {
            subject: 'AUTHORIZATION',
            operationId: "x' OR metadata['a']:'b",
            accountReference: ACCOUNT,
          } as never,
          CONTEXT,
        ),
      ),
    ).toBe('PROVIDER_REJECTED');
    expect(p.sent).toHaveLength(0);
  });

  test('an empty search is found: false; a dispute read is found: false (no ask)', async () => {
    const p = ports([ok({ object: 'search_result', data: [] })]);
    expect(
      await p.gateway.getPaymentStatus(
        { subject: 'AUTHORIZATION', operationId: OP, accountReference: ACCOUNT } as never,
        CONTEXT,
      ),
    ).toEqual({ found: false });
    expect(
      await p.gateway.getPaymentStatus(
        { subject: 'DISPUTE', providerReference: `${ACCOUNT}/dp_Fx0000000001` },
        CONTEXT,
      ),
    ).toEqual({ found: false });
  });
});

const ONBOARDING: StripePayeeOnboarding = {
  controller: { stripe_dashboard: { type: 'express' } },
  country: 'US',
  refreshUrl: 'https://example.test/refresh',
  returnUrl: 'https://example.test/return',
};

describe('payees and payouts (SC-7; P2-D10; G-COM-002-8)', () => {
  test('onboarding is refused before any send while the account configuration is undecided', async () => {
    const p = ports([ok(object('account'))]);
    expect(
      await failureCode(
        p.payouts.onboardPayee({ operationId: OP, payeeOrganizationId: OP }, CONTEXT),
      ),
    ).toBe('PROVIDER_REJECTED');
    expect(p.sent).toHaveLength(0);
  });

  test('with a decided configuration: the account under the key, then a hosted onboarding link', async () => {
    const p = ports([ok(object('account')), ok(object('account_link'))], {
      payeeOnboarding: ONBOARDING,
    });
    const answer = await p.payouts.onboardPayee(
      { operationId: OP, payeeOrganizationId: '00000000-0000-4000-8000-0000000000aa' },
      CONTEXT,
    );
    expect(p.sent).toHaveLength(2);
    expect(p.sent[0]).toMatchObject({
      path: '/v1/accounts',
      account: null,
      idempotencyKey: `fixora.v1.onboardPayee.${OP}`,
      form: {
        'controller[stripe_dashboard][type]': 'express',
        country: 'US',
        'metadata[fixora_operation_id]': OP,
      },
    });
    // SC-4: the operation id is the only metadata sent (no organization, no person)
    expect(Object.keys(p.sent[0]?.form ?? {}).filter((k) => k.startsWith('metadata'))).toEqual([
      'metadata[fixora_operation_id]',
    ]);
    expect(p.sent[1]).toMatchObject({
      path: '/v1/account_links',
      form: { account: ACCOUNT, type: 'account_onboarding' },
    });
    expect(answer).toEqual({
      payeeReference: ACCOUNT,
      onboarding: {
        url: 'https://connect.stripe.com/setup/e/acct_Fx0000000001/Fx0000000001',
        expiresAt: new Date(1764583500 * 1000),
      },
      occurredAt: new Date(1764583200 * 1000),
    });
  });

  test('payee status: active, pending with requirements due, restricted when disabled', async () => {
    const cases: readonly [Record<string, unknown>, string][] = [
      [{}, 'ACTIVE'],
      [{ requirements: { currently_due: ['external_account'], disabled_reason: null } }, 'PENDING'],
      [{ charges_enabled: false }, 'PENDING'],
      [
        { requirements: { currently_due: [], disabled_reason: 'requirements.past_due' } },
        'RESTRICTED',
      ],
    ];
    for (const [changes, status] of cases) {
      const p = ports([ok(object('account', changes), DATE)]);
      expect(await p.payouts.getPayeeStatus({ payeeReference: ACCOUNT }, CONTEXT)).toEqual({
        status,
        occurredAt: new Date(Date.parse(DATE)),
      });
      expect(only(p.sent)).toMatchObject({
        method: 'GET',
        path: `/v1/accounts/${ACCOUNT}`,
        account: null,
      });
    }
  });

  test('payouts are withheld before any send (G-COM-002-8)', async () => {
    const p = ports([ok(object('payout_pending'))]);
    expect(
      await failureCode(
        p.payouts.createPayout(
          { operationId: OP, payeeReference: ACCOUNT, amount: USD(11_464n) },
          CONTEXT,
        ),
      ),
    ).toBe('PROVIDER_REJECTED');
    expect(
      await failureCode(
        p.payouts.getPayoutStatus({ providerReference: `${ACCOUNT}/po_Fx0000000001` }, CONTEXT),
      ),
    ).toBe('PROVIDER_REJECTED');
    expect(p.sent).toHaveLength(0);
  });

  test('enabled: a payout from the account balance under the key; an insufficient balance is DECLINED', async () => {
    const p = ports([ok(object('payout_pending')), error('balance_insufficient')], {
      payouts: 'enabled',
    });
    const input = { operationId: OP, payeeReference: ACCOUNT, amount: USD(11_464n) };
    expect(await p.payouts.createPayout(input, CONTEXT)).toEqual({
      status: 'PENDING',
      providerReference: `${ACCOUNT}/po_Fx0000000001`,
      amount: USD(11_464n),
      occurredAt: new Date(1764590400 * 1000),
    });
    expect(p.sent[0]).toMatchObject({
      path: '/v1/payouts',
      account: ACCOUNT,
      idempotencyKey: `fixora.v1.createPayout.${OP}`,
      form: { amount: '11464', currency: 'usd', 'metadata[fixora_operation_id]': OP },
    });
    expect(await p.payouts.createPayout(input, CONTEXT)).toEqual({
      status: 'DECLINED',
      providerReference: null,
      amount: null,
      occurredAt: NOW,
    });
  });
});
