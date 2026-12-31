import { inspect } from 'node:util';

import { money } from '@fixora/money';
import { NEVER_CANCELLED, isAccessRefused, isProviderFailure } from '@fixora/platform-adapters';
import {
  type CaptureInput,
  type CreateCustomerReferenceInput,
  PAYMENT_CALL_LEASE_SECONDS,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import { describe, expect, test, vi } from 'vitest';

import {
  RECORD_LIST_PAGES,
  type StripePayeeOnboarding,
  createStripePaymentProviders,
} from './adapter.js';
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
  FOLLOW_UP_REQUESTS_PER_CALL,
  PROVIDER_CALL_LEASE_MS,
  STRIPE_ACCOUNT_CREATION_API_VERSION,
  STRIPE_API_VERSION,
  STRIPE_FOLLOW_UP_TIMEOUT_MS,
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
    readonly holdRaises?: 'withheld' | 'enabled';
    readonly payeeOnboarding?: StripePayeeOnboarding | null;
  } = {},
) {
  const wire = recorder(...replies);
  const built = createStripePaymentProviders({
    secretKey: KEY,
    fetch: wire.fetch,
    payeeOnboarding: options.payeeOnboarding ?? null,
    payouts: options.payouts ?? 'withheld',
    holdRaises: options.holdRaises ?? 'enabled',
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
      STRIPE_REQUEST_TIMEOUT_MS +
        FOLLOW_UP_REQUESTS_PER_CALL * STRIPE_FOLLOW_UP_TIMEOUT_MS +
        CLAIM_TO_SEND_MARGIN_MS,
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
      { operationId: OP, customerId: OP, payeeReference: ACCOUNT },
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
          { operationId: OP, customerId: OP, payeeReference: ACCOUNT },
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
      },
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

  test('a missing or malformed payee account is refused before any send (defensive)', async () => {
    for (const payeeReference of [undefined, '', 'cus_1', 'acct_1/cus_1']) {
      const p = ports([ok(object('customer'))]);
      expect(
        await failureCode(
          p.gateway.createCustomerReference(
            {
              operationId: OP,
              customerId: OP,
              ...(payeeReference === undefined ? {} : { payeeReference }),
            } as CreateCustomerReferenceInput,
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

  test('raises withheld: the hold does not ask for them, and nothing else about it changes', async () => {
    const sentWith = async (holdRaises: 'withheld' | 'enabled') => {
      const p = ports([ok(object('payment_intent_requires_capture'))], { holdRaises });
      expect(await p.gateway.authorize(AUTHORIZE, CONTEXT)).toMatchObject({ status: 'SUCCEEDED' });
      return only(p.sent);
    };
    const withheld = await sentWith('withheld');
    expect(Object.keys(withheld.form).filter((key) => key.includes('options'))).toEqual([]);
    const enabled = await sentWith('enabled');
    expect(enabled.form).toEqual({
      ...withheld.form,
      'payment_method_options[card][request_incremental_authorization]': 'if_available',
    });
    expect(enabled.idempotencyKey).toBe(withheld.idempotencyKey);
  });

  test('a hold Stripe refuses for a feature of the account is sent once, never again without it', async () => {
    const p = ports([error('invalid_request'), ok(object('payment_intent_requires_capture'))]);
    expect(await failureCode(p.gateway.authorize(AUTHORIZE, CONTEXT))).toBe('PROVIDER_REJECTED');
    expect(p.sent).toHaveLength(1);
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
    const refund = ports([CHARGED, ok(object('refund_succeeded', { id: 'pi_Fx0000000001' }))]);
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

describe('replaceAuthorization (G-HO-013-H5-1: a second hold in place of an earlier one)', () => {
  const REPLACE = {
    operationId: OP,
    replacedAuthorizationReference: `${ACCOUNT}/pi_Fx0000000001`,
    customerReference: AUTHORIZE.customerReference,
    amount: USD(15_000n),
  };
  const old = (fields: Record<string, unknown> = {}) =>
    ok(object('payment_intent_requires_capture', fields));
  const second = () =>
    ok(
      object('payment_intent_requires_capture', {
        id: 'pi_Fx0000000002',
        amount: 15_000,
        amount_capturable: 15_000,
      }),
    );

  test('reads the card of the earlier hold, then makes a hold of its own; the earlier one is not touched', async () => {
    const p = ports([old(), second()], { holdRaises: 'withheld' });
    expect(await p.gateway.replaceAuthorization(REPLACE, CONTEXT)).toMatchObject({
      status: 'SUCCEEDED',
      providerReference: `${ACCOUNT}/pi_Fx0000000002`,
      amount: USD(15_000n),
    });
    expect(
      p.sent.map(({ method, path, account, idempotencyKey }) => [
        method,
        path,
        account,
        idempotencyKey,
      ]),
    ).toEqual([
      ['GET', '/v1/payment_intents/pi_Fx0000000001', ACCOUNT, null],
      ['POST', '/v1/payment_intents', ACCOUNT, `fixora.v1.replaceAuthorization.${OP}`],
    ]);
    expect(p.sent[1]?.form).toEqual({
      amount: '15000',
      currency: 'usd',
      customer: 'cus_Fx0000000001',
      payment_method: 'pm_Fx0000000001',
      'allowed_payment_method_types[0]': 'card',
      capture_method: 'manual',
      confirm: 'true',
      off_session: 'true',
      'metadata[fixora_operation_id]': OP,
    });
  });

  test('another card that was entered is used as it is, and the earlier hold is not read', async () => {
    const p = ports([second()]);
    await p.gateway.replaceAuthorization(
      { ...REPLACE, paymentMethodReference: `${ACCOUNT}/pm_Fx0000000007` },
      CONTEXT,
    );
    expect(only(p.sent).form.payment_method).toBe('pm_Fx0000000007');
  });

  test('a declined second hold is DECLINED and names the second one, never the first', async () => {
    const p = ports([old(), error('card_declined')]);
    expect(await p.gateway.replaceAuthorization(REPLACE, CONTEXT)).toMatchObject({
      status: 'DECLINED',
      providerReference: `${ACCOUNT}/pi_Fx0000000009`,
    });
  });

  test.each<[string, Reply, string]>([
    ['is of another customer', old({ customer: 'cus_Fx0000000008' }), 'PROVIDER_REJECTED'],
    ['names no card', old({ payment_method: null }), 'PROVIDER_REJECTED'],
    [
      'was declined, and names its card in the refusal only',
      old({
        status: 'requires_payment_method',
        payment_method: null,
        last_payment_error: { code: 'card_declined', payment_method: { id: 'pm_Fx0000000001' } },
      }),
      'PROVIDER_REJECTED',
    ],
    ['is another object', old({ id: 'pi_Fx0000000005' }), 'PROVIDER_REJECTED'],
    ['cannot be read now', error('rate_limited'), 'PROVIDER_UNAVAILABLE'],
  ])('an earlier hold that %s: no hold is asked for', async (_, reply, code) => {
    // a read is repeated by the client; none of its answers leads to a hold
    const p = ports([reply, reply, reply, reply]);
    expect(await failureCode(p.gateway.replaceAuthorization(REPLACE, CONTEXT))).toBe(code);
    expect(p.sent.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  test('a hold, a customer or a card of another account is refused before any send', async () => {
    const p = ports([]);
    for (const over of [
      { replacedAuthorizationReference: 'acct_Fx0000000002/pi_Fx0000000001' },
      { customerReference: 'acct_Fx0000000002/cus_Fx0000000001' },
      { paymentMethodReference: 'acct_Fx0000000002/pm_Fx0000000001' },
      { replacedAuthorizationReference: 'pi_Fx0000000001' },
    ]) {
      expect(
        await failureCode(p.gateway.replaceAuthorization({ ...REPLACE, ...over }, CONTEXT)),
      ).toBe('PROVIDER_REJECTED');
    }
    expect(p.sent).toHaveLength(0);
  });

  test('the ports say whether a hold can be raised', () => {
    expect(ports([], { holdRaises: 'withheld' }).gateway.raisesHolds).toBe(false);
    expect(ports([], { holdRaises: 'enabled' }).gateway.raisesHolds).toBe(true);
  });
});

describe('two statuses of a hold that Stripe names and Fixora has no rule for', () => {
  const HOLD = `${ACCOUNT}/pi_Fx0000000001`;
  const RAISE = { operationId: OP, authorizationReference: HOLD, amount: USD(15_000n) };
  const CHARGE = { ...RAISE, amount: USD(12_550n), platformFee: USD(1_255n) };

  describe.each(['requires_reauthorization', 'expired'])('%s', (status) => {
    const answered = () => ports([ok(object('payment_intent_requires_capture', { status }))]);

    test.each<[string, (p: ReturnType<typeof ports>) => Promise<unknown>]>([
      ['a hold', (p) => p.gateway.authorize(AUTHORIZE, CONTEXT)],
      ['a raise', (p) => p.gateway.adjustAuthorization(RAISE, CONTEXT)],
      [
        'a second hold',
        (p) =>
          p.gateway.replaceAuthorization(
            {
              operationId: OP,
              replacedAuthorizationReference: `${ACCOUNT}/pi_Fx0000000009`,
              customerReference: AUTHORIZE.customerReference,
              paymentMethodReference: 'pm_Fx0000000001',
              amount: USD(12_550n),
            },
            CONTEXT,
          ),
      ],
      ['a charge', (p) => p.gateway.capture(CHARGE, CONTEXT)],
      [
        'a release',
        (p) => p.gateway.releaseAuthorization({ ...RAISE, amount: USD(12_550n) }, CONTEXT),
      ],
      [
        'a read of the hold',
        (p) =>
          p.gateway.getPaymentStatus(
            { subject: 'AUTHORIZATION', providerReference: HOLD },
            CONTEXT,
          ),
      ],
    ])('answered to %s: unclear, never held, charged, freed or declined', async (_, ask) => {
      expect(await failureCode(ask(answered()))).toBe('PROVIDER_INVALID_RESPONSE');
    });

    test.each(['CAPTURE', 'AUTHORIZATION_RELEASE'] as const)(
      'read for a %s: proves nothing, also not that the hold still stands',
      async (subject) => {
        expect(
          await answered().gateway.getPaymentStatus({ subject, providerReference: HOLD }, CONTEXT),
        ).toEqual({ found: false });
      },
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
    // the raise's own operation id is written on the intent only by a raise that succeeded
    expect(sent.form).toEqual({
      amount: '15000',
      'metadata[fixora_adjustment_operation_id]': OP,
    });
    expect(answer).toEqual({
      status: 'SUCCEEDED',
      providerReference: `${ACCOUNT}/pi_Fx0000000001`,
      amount: USD(15_000n),
      occurredAt: new Date(Date.parse(DATE)),
    });
  });

  test('withheld: refused before any send, with a hold that stays as it is', async () => {
    const p = ports([ok(object('payment_intent_incremented'))], { holdRaises: 'withheld' });
    expect(
      await failureCode(
        p.gateway.adjustAuthorization(
          {
            operationId: OP,
            authorizationReference: `${ACCOUNT}/pi_Fx0000000001`,
            amount: USD(15_000n),
          },
          CONTEXT,
        ),
      ),
    ).toBe('PROVIDER_REJECTED');
    expect(p.sent).toHaveLength(0);
  });

  test('a mode nobody knows composes nothing', () => {
    expect(() => ports([], { holdRaises: 'on' as 'enabled' })).toThrow(TypeError);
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

  test('a declined raise followed by a read: the intent still shows the first hold, so the read proves nothing about the raise', async () => {
    // the intent after the decline: still held at the first amount, no raise written on it
    const p = ports([error('card_declined'), ok(object('payment_intent_requires_capture'), DATE)]);
    const reference = `${ACCOUNT}/pi_Fx0000000001`;
    const declined = await p.gateway.adjustAuthorization(
      { operationId: OP, authorizationReference: reference, amount: USD(15_000n) },
      CONTEXT,
    );
    expect(declined.status).toBe('DECLINED');
    // never SUCCEEDED at the old amount, never DECLINED from the hold's state: no read is made
    expect(
      await p.gateway.getPaymentStatus(
        { subject: 'AUTHORIZATION_ADJUSTMENT', providerReference: reference },
        CONTEXT,
      ),
    ).toEqual({ found: false });
    expect(p.sent).toHaveLength(1);
    // the first hold itself is still provable from the same intent
    const hold = await p.gateway.getPaymentStatus(
      { subject: 'AUTHORIZATION', providerReference: reference },
      CONTEXT,
    );
    expect(hold).toMatchObject({ found: true, subject: 'AUTHORIZATION', status: 'SUCCEEDED' });
  });

  test('an authorization read after a raise, and after the hold was cancelled or lapsed, is found: false', async () => {
    const reference = `${ACCOUNT}/pi_Fx0000000001`;
    const raised = object('payment_intent_requires_capture', {
      amount: 15_000,
      amount_capturable: 15_000,
      metadata: { fixora_operation_id: OP, fixora_adjustment_operation_id: OP },
    });
    const capturedAfterRaise = object('payment_intent_captured', {
      metadata: { fixora_operation_id: OP, fixora_adjustment_operation_id: OP },
    });
    const lapsed = object('payment_intent_requires_capture', {
      status: 'canceled',
      cancellation_reason: 'automatic',
      amount_capturable: 0,
    });
    // G-COM-005-46: that a cancelled one is gone is told only from the customer's own list
    for (const intent of [
      raised,
      capturedAfterRaise,
      { ...lapsed, amount_received: 0 },
      { ...raised, status: 'canceled', amount_received: 0 },
    ]) {
      for (const subject of ['AUTHORIZATION', 'AUTHORIZATION_REPLACEMENT'] as const) {
        const p = ports([ok(intent, DATE)]);
        expect(
          await p.gateway.getPaymentStatus({ subject, providerReference: reference }, CONTEXT),
        ).toEqual({ found: false });
      }
    }
    // an intent that never held (still waiting for a payment method) is a provable decline
    const never = ports([
      ok(object('payment_intent_requires_capture', { status: 'requires_payment_method' }), DATE),
    ]);
    expect(
      await never.gateway.getPaymentStatus(
        { subject: 'AUTHORIZATION', providerReference: reference },
        CONTEXT,
      ),
    ).toMatchObject({ found: true, status: 'DECLINED' });
  });
});

describe('releaseAuthorization (ADR-0023 RH-1, RH-9, RH-10)', () => {
  const RELEASE = {
    operationId: OP,
    authorizationReference: `${ACCOUNT}/pi_Fx0000000001`,
    amount: USD(15_000n),
  };
  const CANCELED_AT = 1764590400;
  const canceled = (changes: Record<string, unknown> = {}) =>
    object('payment_intent_incremented', {
      status: 'canceled',
      amount_capturable: 0,
      canceled_at: CANCELED_AT,
      cancellation_reason: null,
      ...changes,
    });
  /** Stripe's refusal because of the intent's state, with the intent it attaches. */
  const refusedWith = (intent?: Record<string, unknown>): Reply => ({
    status: 400,
    body: {
      error: {
        type: 'invalid_request_error',
        code: 'payment_intent_unexpected_state',
        message: 'fixture message, never read',
        ...(intent === undefined ? {} : { payment_intent: intent }),
      },
    },
  });

  test('cancels the whole hold on the payee account under its own key, naming no amount and no reason', async () => {
    const p = ports([ok(canceled(), DATE)]);
    const answer = await p.gateway.releaseAuthorization(RELEASE, CONTEXT);
    const sent = only(p.sent);
    expect(sent).toMatchObject({
      method: 'POST',
      path: '/v1/payment_intents/pi_Fx0000000001/cancel',
      account: ACCOUNT,
      idempotencyKey: `fixora.v1.releaseAuthorization.${OP}`,
    });
    expect(sent.form).toEqual({});
    expect(answer).toEqual({
      status: 'SUCCEEDED',
      providerReference: `${ACCOUNT}/pi_Fx0000000001`,
      // the hold that ended, a raise included, as Stripe reports it
      amount: USD(15_000n),
      occurredAt: new Date(CANCELED_AT * 1000),
      holdAlreadyEnded: false,
    });
  });

  test('a hold that had already ended is the result asked for, and says so (RH-9)', async () => {
    for (const cancellation_reason of ['automatic', null]) {
      const p = ports([refusedWith(canceled({ cancellation_reason }))]);
      expect(await p.gateway.releaseAuthorization(RELEASE, CONTEXT)).toEqual({
        status: 'SUCCEEDED',
        providerReference: `${ACCOUNT}/pi_Fx0000000001`,
        amount: USD(15_000n),
        occurredAt: new Date(CANCELED_AT * 1000),
        holdAlreadyEnded: true,
      });
    }
  });

  test('a hold already charged is DECLINED: it was not released and never can be', async () => {
    const p = ports([refusedWith(object('payment_intent_captured'))]);
    const answer = await p.gateway.releaseAuthorization(RELEASE, CONTEXT);
    expect(answer).toMatchObject({ status: 'DECLINED', amount: null });
    expect(answer).not.toHaveProperty('holdAlreadyEnded');
  });

  test('a refusal that shows neither, names no intent or names another one stays unclear', async () => {
    for (const intent of [
      undefined,
      object('payment_intent_requires_capture'),
      canceled({ id: 'pi_Fx0000000002' }),
      object('payment_intent_captured', { id: 'pi_Fx0000000002' }),
    ]) {
      const p = ports([refusedWith(intent)]);
      expect(await failureCode(p.gateway.releaseAuthorization(RELEASE, CONTEXT))).toBe(
        'PROVIDER_OUTCOME_UNKNOWN',
      );
    }
  });

  test('an answer that is not this intent cancelled, with its amount, is PROVIDER_INVALID_RESPONSE', async () => {
    for (const intent of [
      object('payment_intent_requires_capture'),
      object('payment_intent_captured'),
      canceled({ id: 'pi_Fx0000000002' }),
      canceled({ amount: 0 }),
      canceled({ amount: undefined }),
    ]) {
      const p = ports([ok(intent, DATE)]);
      expect(await failureCode(p.gateway.releaseAuthorization(RELEASE, CONTEXT))).toBe(
        'PROVIDER_INVALID_RESPONSE',
      );
    }
  });

  test('a reference that is no hold, or an operation id that is no uuid, sends nothing', async () => {
    for (const change of [
      { authorizationReference: 'pi_Fx0000000001' },
      { authorizationReference: `${ACCOUNT}/ch_Fx0000000001` },
      { operationId: 'not-a-uuid' },
    ]) {
      const p = ports([]);
      expect(
        await failureCode(p.gateway.releaseAuthorization({ ...RELEASE, ...change }, CONTEXT)),
      ).toBe('PROVIDER_REJECTED');
      expect(p.sent).toHaveLength(0);
    }
  });

  test('a read by operation id reads the hold it is told of; an expired hold is told apart', async () => {
    const query = {
      subject: 'AUTHORIZATION_RELEASE' as const,
      operationId: OP,
      accountReference: ACCOUNT,
      paymentReference: `${ACCOUNT}/pi_Fx0000000001`,
    };
    const read = async (reply: Reply) => {
      const p = ports([reply]);
      const answer = await p.gateway.getPaymentStatus(query, CONTEXT);
      expect(only(p.sent)).toMatchObject({
        method: 'GET',
        path: '/v1/payment_intents/pi_Fx0000000001',
        account: ACCOUNT,
      });
      return answer;
    };
    const found = {
      found: true,
      subject: 'AUTHORIZATION_RELEASE',
      status: 'SUCCEEDED',
      providerReference: `${ACCOUNT}/pi_Fx0000000001`,
      amount: USD(15_000n),
      occurredAt: new Date(CANCELED_AT * 1000),
    };
    expect(await read(ok(canceled(), DATE))).toEqual(found);
    for (const cancellation_reason of ['automatic', 'expired']) {
      expect(await read(ok(canceled({ cancellation_reason }), DATE))).toEqual({
        ...found,
        holdAlreadyEnded: true,
      });
    }
    expect(await read(ok(object('payment_intent_captured'), DATE))).toMatchObject({
      status: 'DECLINED',
      amount: null,
    });
    // still held, or not there: never proof (PC-5)
    expect(await read(ok(object('payment_intent_requires_capture'), DATE))).toEqual({
      found: false,
    });
    expect(await read(error('not_found'))).toEqual({ found: false });
  });

  test('a read without its hold, or with one of another account, is refused before any send', async () => {
    for (const paymentReference of [undefined, 'acct_Fx0000000002/pi_Fx0000000001']) {
      const p = ports([]);
      expect(
        await failureCode(
          p.gateway.getPaymentStatus(
            {
              subject: 'AUTHORIZATION_RELEASE',
              operationId: OP,
              accountReference: ACCOUNT,
              ...(paymentReference === undefined ? {} : { paymentReference }),
            },
            CONTEXT,
          ),
        ),
      ).toBe('PROVIDER_REJECTED');
      expect(p.sent).toHaveLength(0);
    }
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
    const answer = await p.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) }, CONTEXT);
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

  test('a zero fee is no fee: none is sent, so the charge has none to give back', async () => {
    const p = ports([ok(object('payment_intent_captured'))]);
    await p.gateway.capture({ ...CAPTURE, platformFee: USD(0n) }, CONTEXT);
    expect(only(p.sent).form).not.toHaveProperty('application_fee_amount');
  });

  test('a missing or unusable platform fee (defensive; the port requires it) captures nothing', async () => {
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
            { ...CAPTURE, ...(platformFee === undefined ? {} : { platformFee }) } as CaptureInput,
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
      (await pending.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) }, CONTEXT)).status,
    ).toBe('PENDING');
    const noFee = ports([
      ok(object('payment_intent_captured', { latest_charge: 'ch_Fx0000000001' })),
    ]);
    const answer = await noFee.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) }, CONTEXT);
    expect(answer).toMatchObject({ status: 'SUCCEEDED', processingFee: null });
  });

  test.each(['succeeded', 'processing'])(
    'an answer about another hold (%s) says nothing of this charge: its outcome stays unknown',
    async (status) => {
      const p = ports([ok(object('payment_intent_captured', { id: 'pi_Fx0000000005', status }))]);
      expect(
        await failureCode(p.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) }, CONTEXT)),
      ).toBe('PROVIDER_INVALID_RESPONSE');
      expect(p.sent).toHaveLength(1);
    },
  );

  test('a card refused on this very capture (402 card_error naming its intent) is a DECLINED answer', async () => {
    const p = ports([error('capture_card_declined')]);
    expect(await p.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) }, CONTEXT)).toEqual({
      status: 'DECLINED',
      providerReference: `${ACCOUNT}/pi_Fx0000000001`,
      amount: null,
      occurredAt: NOW,
    });
    expect(p.sent).toHaveLength(1);
  });

  test.each([
    ['a card error naming another intent', 'card_declined', 'PROVIDER_REJECTED'],
    ['a card error naming no intent', 'capture_card_declined_no_intent', 'PROVIDER_REJECTED'],
    ['a card error with another status', 'capture_card_error_other_status', 'PROVIDER_REJECTED'],
    ['a 402 of another type', 'capture_payment_required_other_type', 'PROVIDER_REJECTED'],
    ['a bad request', 'invalid_request', 'PROVIDER_REJECTED'],
    ['a wrong key', 'authentication', 'PROVIDER_REJECTED'],
    ['a hold no longer capturable', 'unexpected_state', 'PROVIDER_OUTCOME_UNKNOWN'],
    ['a charge captured already', 'already_captured', 'PROVIDER_OUTCOME_UNKNOWN'],
  ] as const)('a capture refused by %s is never a decline', async (_name, fixture, code) => {
    const p = ports([error(fixture)]);
    expect(
      await failureCode(p.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) }, CONTEXT)),
    ).toBe(code);
    expect(p.sent).toHaveLength(1);
  });
});

const CHARGED = ok(object('payment_intent_captured'));

describe('refund returns the platform fee in proportion (OD-W6-06 in part; SC-3 item 5)', () => {
  test('the refund of a charge with a fee asks for the fee back; Fixora computes no returned fee', async () => {
    const p = ports([CHARGED, ok(object('refund_succeeded'))]);
    const answer = await p.gateway.refund(
      { operationId: OP, captureReference: `${ACCOUNT}/pi_Fx0000000001`, amount: USD(4_000n) },
      CONTEXT,
    );
    const [read, sent] = p.sent;
    expect(p.sent).toHaveLength(2);
    // a read, under no key: nothing changes at Stripe before the refund itself
    expect(read).toMatchObject({
      method: 'GET',
      path: '/v1/payment_intents/pi_Fx0000000001',
      account: ACCOUNT,
      idempotencyKey: null,
      query: { 'expand[0]': 'latest_charge' },
    });
    expect(sent).toMatchObject({
      method: 'POST',
      path: '/v1/refunds',
      account: ACCOUNT,
      idempotencyKey: `fixora.v1.refund.${OP}`,
    });
    expect(sent?.form).toEqual({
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

  test('a refund refused for the charge state proves nothing applied: PROVIDER_OUTCOME_UNKNOWN', async () => {
    for (const name of ['unexpected_state', 'already_refunded', 'already_captured']) {
      const p = ports([CHARGED, error(name)]);
      expect(
        await failureCode(
          p.gateway.refund(
            {
              operationId: OP,
              captureReference: `${ACCOUNT}/pi_Fx0000000001`,
              amount: USD(4_000n),
            },
            CONTEXT,
          ),
        ),
        name,
      ).toBe('PROVIDER_OUTCOME_UNKNOWN');
      expect(p.sent).toHaveLength(2);
    }
  });

  test('a charge reference refunds the charge; a pending refund is PENDING with its reference', async () => {
    const p = ports([
      ok(object('payment_intent_captured').latest_charge),
      ok(object('refund_pending')),
    ]);
    const answer = await p.gateway.refund(
      { operationId: OP, captureReference: `${ACCOUNT}/ch_Fx0000000001`, amount: USD(4_000n) },
      CONTEXT,
    );
    expect(p.sent.map(({ path }) => path)).toEqual(['/v1/charges/ch_Fx0000000001', '/v1/refunds']);
    expect(p.sent[1]?.form).toMatchObject({
      charge: 'ch_Fx0000000001',
      refund_application_fee: 'true',
    });
    expect(answer).toMatchObject({
      status: 'PENDING',
      providerReference: `${ACCOUNT}/re_Fx0000000002`,
    });
  });

  const REFUND = {
    operationId: OP,
    captureReference: `${ACCOUNT}/pi_Fx0000000001`,
    amount: USD(4_000n),
  };

  test('a charge without a fee is refunded without asking for one: Stripe refuses that (run of 2026-12-29)', async () => {
    const zero = object('payment_intent_captured', {
      latest_charge: { id: 'ch_Fx0000000001', object: 'charge', application_fee_amount: 0 },
    });
    for (const charged of [object('payment_intent_read_before_refund'), zero]) {
      const p = ports([ok(charged), ok(object('refund_succeeded'))]);
      expect(await p.gateway.refund(REFUND, CONTEXT)).toMatchObject({ status: 'SUCCEEDED' });
      expect(p.sent[1]?.form).toEqual({
        payment_intent: 'pi_Fx0000000001',
        amount: '4000',
        'metadata[fixora_operation_id]': OP,
      });
    }
  });

  test.each([
    // nothing was sent that could change anything, so an unclear read is "not sent"
    ['a server error', error('server_error'), 'PROVIDER_UNAVAILABLE'],
    ['a lost connection', { throws: new TypeError('fetch failed') }, 'PROVIDER_UNAVAILABLE'],
    ['a busy provider', error('rate_limited'), 'PROVIDER_UNAVAILABLE'],
    ['a charge Stripe does not have', error('not_found'), 'PROVIDER_REJECTED'],
    [
      'a charge that does not say whether it has a fee',
      ok(object('payment_intent_captured', { latest_charge: { id: 'ch_Fx0000000001' } })),
      'PROVIDER_INVALID_RESPONSE',
    ],
    [
      'a payment without its charge',
      ok(object('payment_intent_captured', { latest_charge: null })),
      'PROVIDER_INVALID_RESPONSE',
    ],
  ] as const)('no refund is sent after %s', async (_name, reply, code) => {
    const p = ports([reply]);
    expect(await failureCode(p.gateway.refund(REFUND, CONTEXT))).toBe(code);
    expect(p.sent).toHaveLength(1);
  });
});

describe('the failure table of SC-8 (one row per fixture)', () => {
  const capture = (p: ReturnType<typeof ports>) =>
    p.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) }, CONTEXT);
  const thrown = (code: string, syscall?: string): Reply => ({
    throws: Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('fixture message'), { code, syscall }),
    }),
  });
  /** One reason for each address tried. */
  const thrownEach = (...reasons: readonly { code: string; syscall: string }[]): Reply => ({
    throws: Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('fixture message'), {
        errors: reasons.map((reason) => Object.assign(new Error('fixture message'), reason)),
      }),
    }),
  });
  const rows: readonly [string, Reply, string][] = [
    ['429 rate limited', error('rate_limited'), 'PROVIDER_UNAVAILABLE'],
    ['a connection refused before the send', thrown('ECONNREFUSED'), 'PROVIDER_UNAVAILABLE'],
    ['a name that did not resolve', thrown('ENOTFOUND'), 'PROVIDER_UNAVAILABLE'],
    // G-COM-002-2: these two are "not sent" only when the connect itself failed
    ['no route on connect', thrown('EHOSTUNREACH', 'connect'), 'PROVIDER_UNAVAILABLE'],
    ['no network on connect', thrown('ENETUNREACH', 'connect'), 'PROVIDER_UNAVAILABLE'],
    ['no route on an open connection', thrown('EHOSTUNREACH', 'read'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['no network, step not named', thrown('ENETUNREACH'), 'PROVIDER_OUTCOME_UNKNOWN'],
    [
      'every address failed on connect',
      thrownEach(
        { code: 'ECONNREFUSED', syscall: 'connect' },
        { code: 'ENETUNREACH', syscall: 'connect' },
      ),
      'PROVIDER_UNAVAILABLE',
    ],
    [
      'one address failed after the connect',
      thrownEach(
        { code: 'ECONNREFUSED', syscall: 'connect' },
        { code: 'EHOSTUNREACH', syscall: 'write' },
      ),
      'PROVIDER_OUTCOME_UNKNOWN',
    ],
    ['400 invalid request', error('invalid_request'), 'PROVIDER_REJECTED'],
    // a refund of a charge whose dispute is open or was lost: refused for good, nothing was given back
    ['400 charge_disputed', error('charge_disputed'), 'PROVIDER_REJECTED'],
    ['404 on a mutating call', error('not_found'), 'PROVIDER_REJECTED'],
    ['401 authentication', error('authentication'), 'PROVIDER_REJECTED'],
    ['403 permission', error('permission'), 'PROVIDER_REJECTED'],
    // as Stripe really answers them (test mode run of 2026-12-29): without its request id
    ['401 a wrong key, as given', error('wrong_key'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['403 a company Stripe does not know', error('account_invalid'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['400 resource_missing', error('resource_missing'), 'PROVIDER_REJECTED'],
    ['400 without a code', error('no_fee_to_give_back'), 'PROVIDER_REJECTED'],
    ['400 parameter_unknown', error('parameter_unknown'), 'PROVIDER_REJECTED'],
    ['400 url_invalid', error('url_invalid'), 'PROVIDER_REJECTED'],
    ['409 a concurrent request under the key', error('conflict'), 'PROVIDER_OUTCOME_UNKNOWN'],
    // an answer that did not come from Stripe, whatever its status
    ...[200, 400, 503].flatMap((status) =>
      ['a word', 1, true, null].map((body): [string, Reply, string] => [
        `${String(status)} with ${JSON.stringify(body)} for a body`,
        { status, body },
        'PROVIDER_OUTCOME_UNKNOWN',
      ]),
    ),
    ['idempotency_error', error('idempotency'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['500', error('server_error'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['a connection reset after the send', thrown('ECONNRESET'), 'PROVIDER_OUTCOME_UNKNOWN'],
    // review: stripe@23 resends once on a top-level ECONNRESET or EPIPE whatever maxNetworkRetries;
    // the transport strips the code, so `sent` stays one (one fetch per send, ADR-0019)
    [
      'a top-level ECONNRESET (no SDK resend)',
      { throws: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) },
      'PROVIDER_OUTCOME_UNKNOWN',
    ],
    [
      'a top-level EPIPE (no SDK resend)',
      { throws: Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }) },
      'PROVIDER_OUTCOME_UNKNOWN',
    ],
    // review: the intent is not capturable; an earlier send that acted looks the same
    ['400 payment_intent_unexpected_state', error('unexpected_state'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['400 charge_already_captured', error('already_captured'), 'PROVIDER_OUTCOME_UNKNOWN'],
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

describe('an answer that Stripe cannot have given is unclear for every kind of call (SC-8)', () => {
  const list = { object: 'list', data: [], has_more: false };
  const intent = object('payment_intent_captured');
  const bodies: readonly [string, readonly number[], unknown][] = [
    ['a word', [200, 400, 503], 'a word'],
    ['a number', [200, 400, 503], 1],
    ['true', [200, 400, 503], true],
    ['an empty list', [400, 429, 503], list],
    ['a payment', [400, 429, 503], intent],
    ['a message', [400, 429, 503], { message: 'Service Unavailable' }],
    ['an empty error', [400, 429, 503], { ...intent, error: null }],
    ['an array', [400, 503], []],
    ['null', [400, 503], null],
  ];
  const calls: readonly [string, (p: ReturnType<typeof ports>) => Promise<unknown>][] = [
    ['a hold', (p) => p.gateway.authorize(AUTHORIZE, CONTEXT)],
    [
      'a raise',
      (p) =>
        p.gateway.adjustAuthorization(
          {
            operationId: OP,
            authorizationReference: CAPTURE.authorizationReference,
            amount: USD(15_000n),
          },
          CONTEXT,
        ),
    ],
    ['a charge', (p) => p.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) }, CONTEXT)],
    [
      'the list of refunds',
      (p) => p.gateway.listRefunds({ captureReference: `${ACCOUNT}/pi_Fx0000000001` }, CONTEXT),
    ],
    [
      'the search for a hold',
      (p) =>
        p.gateway.getPaymentStatus(
          {
            subject: 'AUTHORIZATION',
            operationId: OP,
            accountReference: ACCOUNT,
            customerReference: `${ACCOUNT}/cus_Fx0000000001`,
            notBefore: NOW,
          },
          CONTEXT,
        ),
    ],
    [
      'the status of a payee',
      (p) => p.payouts.getPayeeStatus({ payeeReference: ACCOUNT }, CONTEXT),
    ],
    [
      'a new payee account',
      (p) => p.payouts.onboardPayee({ operationId: OP, payeeOrganizationId: OP }, CONTEXT),
    ],
  ];
  describe.each(calls)('%s', (_call, run) => {
    test.each(bodies)('%s', async (_name, statuses, body) => {
      for (const status of statuses) {
        const p = ports([{ status, body }], { payeeOnboarding: ONBOARDING });
        expect([status, await failureCode(run(p))]).toEqual([status, 'PROVIDER_OUTCOME_UNKNOWN']);
        expect(p.sent).toHaveLength(1);
      }
    });
  });
});

describe('every call ends, also when the answer never does', () => {
  test('a body that stops half way is unclear at the deadline, after one send', async () => {
    // the timers of the SDK only: the streams of the answer keep running
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let sends = 0;
      const { gateway } = createStripePaymentProviders({
        secretKey: KEY,
        fetch: (_url, { signal }) => {
          sends += 1;
          const body = new ReadableStream({
            start(stream) {
              stream.enqueue(new TextEncoder().encode('{"id":'));
              // as the real fetch does: the deadline ends the body too
              signal?.addEventListener('abort', () => {
                stream.error(signal.reason);
              });
            },
          });
          return Promise.resolve(new Response(body, { status: 200 }));
        },
        payeeOnboarding: null,
        payouts: 'withheld',
        holdRaises: 'withheld',
      });
      let ended = false;
      const code = failureCode(
        gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) }, CONTEXT),
      ).finally(() => {
        ended = true;
      });
      await vi.advanceTimersByTimeAsync(STRIPE_REQUEST_TIMEOUT_MS - 1);
      expect(ended).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await code).toBe('PROVIDER_OUTCOME_UNKNOWN');
      expect(sends).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('only an answer from Stripe itself counts as a refusal (G-COM-002-2)', () => {
  const stripes = { error: { type: 'invalid_request_error', message: 'fixture message' } };
  const statuses = [400, 401, 402, 403, 404, 429];
  const between: readonly [string, unknown, string | null][] = [
    ['no request id', stripes, null],
    ['a request id of another shape', stripes, 'abc-123'],
    ['an error of another shape', { error: { type: 'forbidden' } }, 'req_Fx0000000001'],
    ['an error that is only a word', { error: 'blocked' }, 'req_Fx0000000001'],
    ['a body that is not JSON', undefined, 'req_Fx0000000001'],
  ];
  const calls: readonly [string, (p: ReturnType<typeof ports>) => Promise<unknown>][] = [
    ['authorize', (p) => p.gateway.authorize(AUTHORIZE, CONTEXT)],
    ['capture', (p) => p.gateway.capture({ ...CAPTURE, platformFee: USD(2_100n) }, CONTEXT)],
  ];
  for (const [call, run] of calls) {
    test.each(between)(`${call}: %s is unclear, whatever the status`, async (_name, body, id) => {
      for (const status of statuses) {
        const p = ports([{ status, body, requestId: id }]);
        expect([status, await failureCode(run(p))]).toEqual([status, 'PROVIDER_OUTCOME_UNKNOWN']);
      }
    });
    test(`${call}: the same statuses from Stripe itself are clear`, async () => {
      for (const status of statuses) {
        const p = ports([{ status, body: stripes }]);
        expect([status, await failureCode(run(p))]).toEqual([
          status,
          status === 429 ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_REJECTED',
        ]);
      }
    });
  }

  const lockTimeout = {
    error: { type: 'invalid_request_error', code: 'lock_timeout', message: 'fixture message' },
  };
  test.each(calls)(
    '%s: a lock timeout was not processed, and carries no request id',
    async (_call, run) => {
      const p = ports([{ status: 429, body: lockTimeout, requestId: null }]);
      expect(await failureCode(run(p))).toBe('PROVIDER_UNAVAILABLE');
      // the exception is that code with that status only: another 429 without an id stays unclear
      const uncoded = { type: 'invalid_request_error', message: 'fixture message' };
      for (const body of [{ error: uncoded }, { error: { ...uncoded, code: 'rate_limit' } }]) {
        const plain = ports([{ status: 429, body, requestId: null }]);
        expect(await failureCode(run(plain))).toBe('PROVIDER_OUTCOME_UNKNOWN');
      }
      for (const status of [400, 403, 409, 500]) {
        const other = ports([{ status, body: lockTimeout, requestId: null }]);
        expect([status, await failureCode(run(other))]).toEqual([
          status,
          'PROVIDER_OUTCOME_UNKNOWN',
        ]);
      }
    },
  );

  /** What a failure says besides its code: that the key or the account was refused (G-COM-002-5). */
  const refusalOf = (promise: Promise<unknown>) =>
    promise.then(
      () => 'answered',
      (caught: unknown) => [isProviderFailure(caught) && caught.code, isAccessRefused(caught)],
    );
  const wrongAccount = { error: { type: 'invalid_request_error', code: 'account_invalid' } };
  const reads: typeof calls = [
    [
      'getPaymentStatus',
      (p) =>
        p.gateway.getPaymentStatus(
          { subject: 'CAPTURE', providerReference: CAPTURE.authorizationReference },
          CONTEXT,
        ),
    ],
    ['getPayeeStatus', (p) => p.payouts.getPayeeStatus({ payeeReference: 'acct_1' }, CONTEXT)],
  ];
  test.each([...reads, ...calls])(
    '%s: a wrong key and a wrong account stay unclear, and are marked as refused; nothing else is',
    async (_call, run) => {
      const answered = (status: number, body: unknown, requestId: string | null = null) =>
        refusalOf(run(ports([{ status, body, requestId }])));
      expect(await answered(401, stripes)).toEqual(['PROVIDER_OUTCOME_UNKNOWN', true]);
      expect(await answered(403, wrongAccount)).toEqual(['PROVIDER_OUTCOME_UNKNOWN', true]);
      for (const status of [400, 402, 404, 429, 500, 503]) {
        expect(await answered(status, stripes)).toEqual(['PROVIDER_OUTCOME_UNKNOWN', false]);
      }
      for (const body of [{ error: { type: 'forbidden' } }, { error: 'blocked' }, undefined]) {
        expect(await answered(403, body)).toEqual(['PROVIDER_OUTCOME_UNKNOWN', false]);
      }
    },
  );

  test('a card decline that Stripe did not sign is not a decline', async () => {
    const declined = error('card_declined');
    if ('throws' in declined) throw new Error('no fixture');
    const p = ports([{ ...declined, requestId: null }]);
    expect(await failureCode(p.gateway.authorize(AUTHORIZE, CONTEXT))).toBe(
      'PROVIDER_OUTCOME_UNKNOWN',
    );
  });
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
      // G-COM-002-6: the capture read asks for Stripe's card fee with the intent (SC-3 item 4)
      query: { 'expand[0]': 'latest_charge.balance_transaction' },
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
      processingFee: USD(436n),
      platformFee: USD(2_100n),
    });
  });

  test('G-COM-005-21: a charge that names no platform fee, or two different ones, reads as none', async () => {
    const captured = object('payment_intent_captured');
    const charge = captured.latest_charge as Record<string, unknown>;
    const transaction = charge.balance_transaction as Record<string, unknown>;
    const read = async (over: Record<string, unknown>) => {
      const p = ports([ok({ ...captured, latest_charge: { ...charge, ...over } })]);
      return p.gateway.getPaymentStatus(
        { subject: 'CAPTURE', providerReference: `${ACCOUNT}/pi_Fx0000000001` },
        CONTEXT,
      );
    };
    expect(await read({ application_fee_amount: null })).toMatchObject({ platformFee: null });
    expect(await read({ application_fee_amount: 2_000 })).toMatchObject({ platformFee: null });
    expect(await read({ balance_transaction: 'txn_Fx0000000001' })).toMatchObject({
      platformFee: USD(2_100n),
    });
    // the list of fees is there and names no platform fee: only "none" fits it
    const unnamed = { balance_transaction: { ...transaction, fee_details: [] } };
    expect(await read(unnamed)).toMatchObject({ platformFee: null });
    expect(await read({ ...unnamed, application_fee_amount: 0 })).toMatchObject({
      platformFee: USD(0n),
    });
    expect(await read({ application_fee_amount: 0, balance_transaction: null })).toMatchObject({
      platformFee: USD(0n),
    });
  });

  test('a captured intent whose balance transaction is not ready reads no fee (G-COM-002-6)', async () => {
    const captured = object('payment_intent_captured');
    const p = ports([ok({ ...captured, latest_charge: 'ch_Fx0000000001' })]);
    const answer = await p.gateway.getPaymentStatus(
      { subject: 'CAPTURE', providerReference: `${ACCOUNT}/pi_Fx0000000001` },
      CONTEXT,
    );
    expect(answer).toMatchObject({ found: true, status: 'SUCCEEDED', processingFee: null });
  });

  test('a read of the hold asks for no fee', async () => {
    const p = ports([ok(object('payment_intent_requires_capture'))]);
    await p.gateway.getPaymentStatus(
      { subject: 'AUTHORIZATION', providerReference: `${ACCOUNT}/pi_Fx0000000001` },
      CONTEXT,
    );
    expect(only(p.sent).query).toEqual({});
  });

  test('a hold not yet captured is no capture (found: false, never proof)', async () => {
    const p = ports([ok(object('payment_intent_requires_capture'))]);
    expect(
      await p.gateway.getPaymentStatus(
        { subject: 'CAPTURE', providerReference: `${ACCOUNT}/pi_Fx0000000001` },
        CONTEXT,
      ),
      // FIX-COM-005 box 4: and it says that this very hold is still on the card, and how much it keeps
    ).toEqual({ found: false, holdStands: true, heldAmount: USD(12_550n) });
  });

  test('of a hold that stands, until when Stripe keeps it, when its charge says so (G-COM-006-1)', async () => {
    const read = async (charge: unknown, over: object = {}) => {
      const hold = { ...object('payment_intent_requires_capture'), ...over, latest_charge: charge };
      const p = ports([ok(hold)]);
      const answer = await p.gateway.getPaymentStatus(
        { subject: 'CAPTURE', providerReference: `${ACCOUNT}/pi_Fx0000000001` },
        CONTEXT,
      );
      expect(only(p.sent).query).toEqual({ 'expand[0]': 'latest_charge.balance_transaction' });
      return answer;
    };
    const charge = (captureBefore: unknown) => ({
      id: 'ch_Fx0000000001',
      object: 'charge',
      balance_transaction: null,
      payment_method_details: { type: 'card', card: { capture_before: captureBefore } },
    });
    const stands = { found: false, holdStands: true, heldAmount: USD(12_550n) };
    expect(await read(charge(1_765_188_000))).toEqual({
      ...stands,
      holdEndsAt: new Date('2025-12-08T10:00:00.000Z'),
    });
    // not said, or not as a time: absent, never a time of Fixora's own
    for (const silent of [undefined, null, 0, -1, 1.5, '1765188000']) {
      expect(await read(charge(silent))).toEqual(stands);
    }
    expect(await read('ch_Fx0000000001')).toEqual(stands);
    // a hold that ended has no end to come, whatever its charge still says
    const ended = await read(charge(1_765_188_000), { status: 'canceled', amount_capturable: 0 });
    expect(ended).toMatchObject({ found: true, status: 'DECLINED' });
    expect(ended).not.toHaveProperty('holdEndsAt');
  });

  test('the hold of a request, looked for in the list of the customer: gone when it is the only one (G-COM-005-46)', async () => {
    const one = (id: string, status: string) => ({
      ...object('payment_intent_requires_capture'),
      id,
      status,
      amount_received: 0,
      metadata: { fixora_operation_id: OP },
    });
    const look = (...holds: object[]) =>
      ports([ok({ object: 'list', data: holds, has_more: false })]).gateway.getPaymentStatus(
        {
          subject: 'AUTHORIZATION',
          operationId: OP,
          accountReference: ACCOUNT,
          customerReference: `${ACCOUNT}/cus_Fx0000000001`,
          notBefore: new Date(DATE),
        },
        CONTEXT,
      );
    const gone = one('pi_Fx0000000001', 'canceled');
    expect(await look(gone)).toEqual({
      found: false,
      holdGone: `${ACCOUNT}/pi_Fx0000000001`,
    });
    // not when money was received or nothing is said about it, and not after a raise
    for (const other of [
      { amount_received: 1 },
      { amount_received: null },
      { metadata: { ...gone.metadata, fixora_adjustment_operation_id: OP } },
    ]) {
      expect(await look({ ...gone, ...other })).toEqual({ found: false });
    }
    // a search of the whole account may be behind, so it proves nothing
    const searched = ports([ok({ object: 'search_result', data: [gone], has_more: false })]);
    expect(
      await searched.gateway.getPaymentStatus(
        { subject: 'AUTHORIZATION', operationId: OP, accountReference: ACCOUNT },
        CONTEXT,
      ),
    ).toEqual({ found: false });
    // beside a second one under the same number nobody can say what the request keeps, whatever that one is
    for (const status of ['requires_capture', 'canceled']) {
      expect(await failureCode(look(gone, one('pi_Fx0000000002', status)))).toBe(
        'PROVIDER_INVALID_RESPONSE',
      );
    }
  });

  test('a hold that was raised says what it keeps now (G-COM-002-16)', async () => {
    const p = ports([
      ok({
        ...object('payment_intent_requires_capture'),
        amount_capturable: 15_500,
        metadata: { fixora_adjustment_operation_id: OP },
      }),
    ]);
    expect(
      await p.gateway.getPaymentStatus(
        { subject: 'CAPTURE', providerReference: `${ACCOUNT}/pi_Fx0000000001` },
        CONTEXT,
      ),
    ).toEqual({ found: false, holdStands: true, heldAmount: USD(15_500n), raisedBy: OP });
  });

  test('a name of a raise that is no request of Fixora is left out (G-HO-013-H5-2)', async () => {
    const p = ports([
      ok({
        ...object('payment_intent_requires_capture'),
        metadata: { fixora_adjustment_operation_id: 'something else' },
      }),
    ]);
    expect(
      await p.gateway.getPaymentStatus(
        { subject: 'CAPTURE', providerReference: `${ACCOUNT}/pi_Fx0000000001` },
        CONTEXT,
      ),
    ).toEqual({ found: false, holdStands: true, heldAmount: USD(12_550n) });
  });

  test('a refund read by its reference names that refund', async () => {
    const p = ports([ok(object('refund_succeeded'))]);
    expect(
      await p.gateway.getPaymentStatus(
        { subject: 'REFUND', providerReference: `${ACCOUNT}/re_Fx0000000001` },
        CONTEXT,
      ),
    ).toMatchObject({
      found: true,
      subject: 'REFUND',
      status: 'SUCCEEDED',
      providerReference: `${ACCOUNT}/re_Fx0000000001`,
    });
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
      { subject: 'AUTHORIZATION', operationId: OP, accountReference: ACCOUNT },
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

  test('a hold with its customer: the whole list of that customer since the claim, never a search', async () => {
    const notBefore = new Date('2026-12-01T12:00:00.000Z');
    const query = {
      subject: 'AUTHORIZATION' as const,
      operationId: OP,
      accountReference: ACCOUNT,
      customerReference: `${ACCOUNT}/cus_Fx0000000001`,
      notBefore,
    };
    const mine = object('payment_intent_requires_capture', {
      metadata: { fixora_operation_id: OP },
    });
    const other = object('payment_intent_requires_capture', {
      id: 'pi_Fx0000000099',
      metadata: {},
    });
    const list = (data: unknown[], has_more = false) => ok({ object: 'list', data, has_more });
    const p = ports([list([other], true), list([mine]), list([other]), list([mine], true)]);
    expect(await p.gateway.getPaymentStatus(query, CONTEXT)).toMatchObject({
      found: true,
      status: 'SUCCEEDED',
    });
    expect(p.sent.map((one) => one.path)).toEqual(['/v1/payment_intents', '/v1/payment_intents']);
    expect(p.sent[0]).toMatchObject({
      account: ACCOUNT,
      query: {
        customer: 'cus_Fx0000000001',
        limit: '100',
        'created[gte]': String(Math.floor(notBefore.getTime() / 1000) - 300),
      },
    });
    expect(p.sent[1]?.query).toMatchObject({ starting_after: 'pi_Fx0000000099' });
    // read to its end, and no hold carries the id: nothing was taken
    expect(await p.gateway.getPaymentStatus(query, CONTEXT)).toEqual({
      found: false,
      nothingTaken: true,
    });
    // a list half read is never "nothing"
    const half = ports([list([other], true), error('server_error')]);
    expect(await failureCode(half.gateway.getPaymentStatus(query, CONTEXT))).not.toBe('');
    const wrong = ports([]);
    for (const bad of [
      { ...query, customerReference: 'acct_Fx0000000002/cus_Fx0000000001' },
      { ...query, customerReference: `${ACCOUNT}/pi_Fx0000000001` },
      { ...query, notBefore: undefined },
    ]) {
      expect(await failureCode(wrong.gateway.getPaymentStatus(bad as never, CONTEXT))).toBe(
        'PROVIDER_REJECTED',
      );
    }
    expect(wrong.sent).toHaveLength(0);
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
          },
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
        { subject: 'AUTHORIZATION', operationId: OP, accountReference: ACCOUNT },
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

  test('a refund read by operation id lists only from the claim time, on the refunded payment when known', async () => {
    const claimed = new Date('2026-12-01T12:00:00.000Z');
    const since = String(Math.floor(claimed.getTime() / 1000) - 300);
    const mine = object('refund_succeeded', { metadata: { fixora_operation_id: OP } });
    const p = ports([
      ok({ object: 'list', data: [mine], has_more: false }),
      ok({ object: 'list', data: [], has_more: false }),
    ]);
    const query = {
      subject: 'REFUND' as const,
      operationId: OP,
      accountReference: ACCOUNT,
      notBefore: claimed,
      paymentReference: `${ACCOUNT}/pi_Fx0000000001`,
    };
    expect(await p.gateway.getPaymentStatus(query, CONTEXT)).toMatchObject({
      found: true,
      subject: 'REFUND',
      status: 'SUCCEEDED',
      // the call record has no reference to compare it with, so this one is what is stored
      providerReference: `${ACCOUNT}/re_Fx0000000001`,
    });
    expect(p.sent[0]).toMatchObject({
      method: 'GET',
      path: '/v1/refunds',
      account: ACCOUNT,
      query: { limit: '100', 'created[gte]': since, payment_intent: 'pi_Fx0000000001' },
    });
    const { paymentReference: _unused, ...withoutPayment } = query;
    expect(_unused).toBeDefined();
    expect(await p.gateway.getPaymentStatus(withoutPayment, CONTEXT)).toEqual({
      found: false,
      nothingTaken: true,
    });
    expect(p.sent[1]?.query).toEqual({ limit: '100', 'created[gte]': since });
  });

  test('a list read without the claim time, or on a payment of another account, is refused before any send', async () => {
    const p = ports([]);
    const base = { subject: 'REFUND', operationId: OP, accountReference: ACCOUNT };
    for (const query of [
      base,
      { ...base, notBefore: new Date(Number.NaN) },
      {
        ...base,
        notBefore: new Date(),
        paymentReference: 'acct_Fx0000000002/pi_Fx0000000001',
      },
      { ...base, notBefore: new Date(), paymentReference: `${ACCOUNT}/re_Fx0000000001` },
    ]) {
      expect(await failureCode(p.gateway.getPaymentStatus(query as never, CONTEXT))).toBe(
        'PROVIDER_REJECTED',
      );
    }
    const payouts = ports([], { payouts: 'enabled' });
    expect(
      await failureCode(
        payouts.payouts.getPayoutStatus({ operationId: OP, accountReference: ACCOUNT }, CONTEXT),
      ),
    ).toBe('PROVIDER_REJECTED');
    expect(p.sent).toHaveLength(0);
    expect(payouts.sent).toHaveLength(0);
  });

  test('a payout read by operation id lists only from the claim time', async () => {
    const claimed = new Date('2026-12-01T12:00:00.000Z');
    const p = ports([ok({ object: 'list', data: [], has_more: false })], { payouts: 'enabled' });
    expect(
      await p.payouts.getPayoutStatus(
        { operationId: OP, accountReference: ACCOUNT, notBefore: claimed },
        CONTEXT,
      ),
    ).toEqual({ found: false });
    expect(only(p.sent)).toMatchObject({
      path: '/v1/payouts',
      query: { limit: '100', 'created[gte]': String(Math.floor(claimed.getTime() / 1000) - 300) },
    });
  });

  describe('a payout or a refund read by operation id reads every page (G-COM-005-9, way 2)', () => {
    const CLAIMED = new Date('2026-12-01T12:00:00.000Z');
    const MINE = { metadata: { fixora_operation_id: OP } };
    const payout = (id: string, changes = {}) => object('payout_pending', { id, ...changes });
    const page = (data: readonly unknown[], hasMore: unknown) =>
      ok({ object: 'list', data, has_more: hasMore });
    const ask = (p: ReturnType<typeof ports>) =>
      p.payouts.getPayoutStatus(
        { operationId: OP, accountReference: ACCOUNT, notBefore: CLAIMED },
        CONTEXT,
      );
    const enabled = (...replies: Reply[]) => ports(replies, { payouts: 'enabled' });

    test('one on the second page is found; the next page starts after the last one shown', async () => {
      const p = enabled(
        page([payout('po_Fx0000000001'), payout('po_Fx0000000002')], true),
        page([payout('po_Fx0000000003', MINE)], false),
      );
      expect(await ask(p)).toMatchObject({
        found: true,
        providerReference: `${ACCOUNT}/po_Fx0000000003`,
      });
      const since = String(Math.floor(CLAIMED.getTime() / 1000) - 300);
      expect(p.sent.map((one) => [one.path, one.account, one.query])).toEqual([
        ['/v1/payouts', ACCOUNT, { limit: '100', 'created[gte]': since }],
        [
          '/v1/payouts',
          ACCOUNT,
          { limit: '100', 'created[gte]': since, starting_after: 'po_Fx0000000002' },
        ],
      ]);
    });

    test('"not found" only after the last page', async () => {
      const p = enabled(page([payout('po_Fx0000000001')], true), page([], false));
      expect(await ask(p)).toEqual({ found: false });
      expect(p.sent).toHaveLength(2);
    });

    test('a list that does not end within the limit is unknown, never "not found", also when one was seen', async () => {
      for (const seen of [{}, MINE]) {
        const p = enabled(
          ...Array.from({ length: RECORD_LIST_PAGES }, (_, at) =>
            page([payout(`po_Fx${String(at).padStart(10, '0')}`, at === 0 ? seen : {})], true),
          ),
        );
        expect(await failureCode(ask(p))).toBe('PROVIDER_OUTCOME_UNKNOWN');
        expect(p.sent).toHaveLength(RECORD_LIST_PAGES);
      }
    });

    test('a later page that fails, or a page that does not say whether there is more, is a failure', async () => {
      const first = page([payout('po_Fx0000000001')], true);
      expect(await failureCode(ask(enabled(first, error('server_error'))))).toBe(
        'PROVIDER_OUTCOME_UNKNOWN',
      );
      for (const bad of [
        page([], undefined),
        page([], true),
        page([{ object: 'payout' }], false),
        ok({ object: 'list', data: null, has_more: false }),
      ]) {
        expect(await failureCode(ask(enabled(first, bad)))).toBe('PROVIDER_INVALID_RESPONSE');
      }
    });

    test('the same payout on two pages counts once; two different ones are a failure', async () => {
      const twice = enabled(
        page([payout('po_Fx0000000001', MINE)], true),
        page([payout('po_Fx0000000001', MINE)], false),
      );
      expect(await ask(twice)).toMatchObject({ found: true });
      const two = enabled(
        page([payout('po_Fx0000000001', MINE)], true),
        page([payout('po_Fx0000000002', MINE)], false),
      );
      expect(await failureCode(ask(two))).toBe('PROVIDER_INVALID_RESPONSE');
    });

    test('a refund is read the same way, each page on the refunded payment', async () => {
      const refund = (id: string, changes = {}) => object('refund_succeeded', { id, ...changes });
      const askRefund = (p: ReturnType<typeof ports>) =>
        p.gateway.getPaymentStatus(
          {
            subject: 'REFUND',
            operationId: OP,
            accountReference: ACCOUNT,
            notBefore: CLAIMED,
            paymentReference: `${ACCOUNT}/pi_Fx0000000001`,
          },
          CONTEXT,
        );
      const second = ports([
        page([refund('re_Fx0000000001')], true),
        page([refund('re_Fx0000000002', MINE)], false),
      ]);
      expect(await askRefund(second)).toMatchObject({
        found: true,
        providerReference: `${ACCOUNT}/re_Fx0000000002`,
      });
      const first = {
        limit: '100',
        'created[gte]': String(Math.floor(CLAIMED.getTime() / 1000) - 300),
        payment_intent: 'pi_Fx0000000001',
      };
      expect(second.sent.map((one) => [one.path, one.account, one.query])).toEqual([
        ['/v1/refunds', ACCOUNT, first],
        ['/v1/refunds', ACCOUNT, { ...first, starting_after: 're_Fx0000000001' }],
      ]);

      const none = ports([page([refund('re_Fx0000000001')], true), page([], false)]);
      expect(await askRefund(none)).toEqual({ found: false, nothingTaken: true });
      expect(none.sent).toHaveLength(2);

      for (const seen of [{}, MINE]) {
        const endless = ports(
          Array.from({ length: RECORD_LIST_PAGES }, (_, at) =>
            page([refund(`re_Fx${String(at).padStart(10, '0')}`, at === 0 ? seen : {})], true),
          ),
        );
        expect(await failureCode(askRefund(endless))).toBe('PROVIDER_OUTCOME_UNKNOWN');
        expect(endless.sent).toHaveLength(RECORD_LIST_PAGES);
      }

      const broken = ports([page([refund('re_Fx0000000001')], true), error('server_error')]);
      expect(await failureCode(askRefund(broken))).toBe('PROVIDER_OUTCOME_UNKNOWN');
    });
  });
});

const ONBOARDING: StripePayeeOnboarding = {
  dashboard: 'express',
  feesCollector: 'stripe',
  lossesCollector: 'stripe',
  country: 'US',
  refreshUrl: 'https://example.test/refresh',
  returnUrl: 'https://example.test/return',
};

/** Stripe's answer that it no longer pays the account out by itself. */
const HELD = ok(object('balance_settings_manual'));

describe('payees and payouts (SC-7; P2-D10; G-COM-002-8)', () => {
  test('onboarding is refused before any send while the account configuration is undecided', async () => {
    const p = ports([ok(object('account_v2'))]);
    expect(
      await failureCode(
        p.payouts.onboardPayee({ operationId: OP, payeeOrganizationId: OP }, CONTEXT),
      ),
    ).toBe('PROVIDER_REJECTED');
    expect(p.sent).toHaveLength(0);
    // so nobody is offered it: it says so exactly while the configuration is there
    expect(p.payouts.onboardsPayees).toBe(false);
    expect(ports([], { payeeOnboarding: null }).payouts.onboardsPayees).toBe(false);
    expect(ports([], { payeeOnboarding: ONBOARDING }).payouts.onboardsPayees).toBe(true);
  });

  test('with a decided configuration: the account under the key, its payouts held, then a hosted onboarding link', async () => {
    const p = ports([ok(object('account_v2')), HELD, ok(object('account_link'))], {
      payeeOnboarding: ONBOARDING,
    });
    const answer = await p.payouts.onboardPayee(
      { operationId: OP, payeeOrganizationId: '00000000-0000-4000-8000-0000000000aa' },
      CONTEXT,
    );
    expect(p.sent).toHaveLength(3);
    expect(p.sent[0]).toMatchObject({
      method: 'POST',
      path: '/v2/core/accounts',
      account: null,
      idempotencyKey: `fixora.v1.onboardPayee.${OP}`,
    });
    // the whole body: nothing of the company or a person (no name, no email, no organization id),
    // and the operation id is the only metadata (SC-4, OD-W6-11)
    expect(p.sent[0]?.json).toEqual({
      identity: { country: 'US' },
      dashboard: 'express',
      defaults: { responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' } },
      configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
      metadata: { fixora_operation_id: OP },
    });
    // the newer version goes with the creation only; the link keeps the pinned one
    expect(p.sent.map((sent) => sent.stripeVersion)).toEqual([
      STRIPE_ACCOUNT_CREATION_API_VERSION,
      STRIPE_API_VERSION,
      STRIPE_API_VERSION,
    ]);
    expect(p.sent[1]).toMatchObject({
      method: 'POST',
      path: '/v1/balance_settings',
      account: ACCOUNT,
      form: { 'payments[payouts][schedule][interval]': 'manual' },
    });
    expect(p.sent[1]?.idempotencyKey ?? '').not.toContain('fixora');
    expect(p.sent[2]).toMatchObject({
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

  const onboard = (p: ReturnType<typeof ports>, context = CONTEXT) =>
    p.payouts.onboardPayee({ operationId: OP, payeeOrganizationId: OP }, context);

  test('who carries fees and losses, and the dashboard, are the values given, never fixed in code', async () => {
    const p = ports([ok(object('account_v2')), HELD, ok(object('account_link'))], {
      payeeOnboarding: {
        ...ONBOARDING,
        dashboard: 'full',
        feesCollector: 'application',
        lossesCollector: 'application',
      },
    });
    await onboard(p);
    expect(p.sent[0]?.json).toMatchObject({
      dashboard: 'full',
      defaults: {
        responsibilities: { fees_collector: 'application', losses_collector: 'application' },
      },
    });
  });

  test('an account whose link could not be made is still answered, without a link', async () => {
    for (const reply of [error('invalid_request'), error('server_error')]) {
      const p = ports([ok(object('account_v2')), HELD, reply], { payeeOnboarding: ONBOARDING });
      expect(await onboard(p)).toMatchObject({ payeeReference: ACCOUNT, onboarding: null });
      expect(p.sent).toHaveLength(3);
    }
  });

  const dropped: Reply = {
    throws: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
  };
  const neverOpened: Reply = {
    throws: Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('fixture message'), { code: 'ECONNREFUSED' }),
    }),
  };
  const timeout: Reply = {
    throws: Object.assign(new Error('aborted'), { name: 'AbortError' }),
  };
  const withoutId = (name: string): Reply => {
    const found = error(name);
    if ('throws' in found) throw new Error('no fixture');
    return { ...found, requestId: null };
  };
  const coded = (status: number, body: unknown): Reply => ({ status, body: { error: body } });
  test.each<readonly [string, Reply, string]>([
    ['Fixora may not carry losses', error('v2_losses_collector_unavailable'), 'PROVIDER_REJECTED'],
    ['an unsupported setting', error('v2_unsupported_configuration'), 'PROVIDER_REJECTED'],
    ['an unknown field', error('v2_invalid_fields'), 'PROVIDER_REJECTED'],
    ['403', error('v2_forbidden'), 'PROVIDER_REJECTED'],
    ['429', error('v2_rate_limited'), 'PROVIDER_UNAVAILABLE'],
    ['a connection never opened', neverOpened, 'PROVIDER_UNAVAILABLE'],
    // unclear: the account may exist, so nothing here may read as "not done"
    ['409 the key with other parameters', error('v2_idempotency'), 'PROVIDER_OUTCOME_UNKNOWN'],
    [
      'the same code with another status',
      coded(400, { code: 'idempotency_error' }),
      'PROVIDER_OUTCOME_UNKNOWN',
    ],
    ['500', error('v2_server_error'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['a connection dropped after the send', dropped, 'PROVIDER_OUTCOME_UNKNOWN'],
    ['a timeout', timeout, 'PROVIDER_OUTCOME_UNKNOWN'],
    ['400 without a request id', withoutId('v2_invalid_fields'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['429 without a request id', withoutId('v2_rate_limited'), 'PROVIDER_OUTCOME_UNKNOWN'],
    // Stripe answers a wrong key with a type and no request id (sandbox, 2026-12-29): nothing proves
    // whose answer it is, so it stays unclear
    ['401 for a wrong key', withoutId('v2_wrong_key'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['403 without a code', coded(403, { type: 'forbidden' }), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['no account id', ok(object('account_v2', { id: null })), 'PROVIDER_INVALID_RESPONSE'],
    [
      'a creation time in seconds, as v1 has it',
      ok(object('account_v2', { created: 1764583200 })),
      'PROVIDER_INVALID_RESPONSE',
    ],
    [
      'a creation time without a zone',
      ok(object('account_v2', { created: '2025-12-01T10:00:00' })),
      'PROVIDER_INVALID_RESPONSE',
    ],
    [
      'a creation time that is no time',
      ok(object('account_v2', { created: '2025-13-41T10:00:00Z' })),
      'PROVIDER_INVALID_RESPONSE',
    ],
  ])('a new account, %s: one request, no link', async (_name, reply, code) => {
    const p = ports([reply], { payeeOnboarding: ONBOARDING });
    expect(await failureCode(onboard(p))).toBe(code);
    expect(only(p.sent).path).toBe('/v2/core/accounts');
  });

  test('a repeat of an unclear creation sends the same key and the same body', async () => {
    const p = ports([dropped, ok(object('account_v2')), HELD, ok(object('account_link'))], {
      payeeOnboarding: ONBOARDING,
    });
    expect(await failureCode(onboard(p))).toBe('PROVIDER_OUTCOME_UNKNOWN');
    await onboard(p);
    expect(p.sent[1]?.idempotencyKey).toBe(p.sent[0]?.idempotencyKey);
    expect(p.sent[1]?.json).toEqual(p.sent[0]?.json);
  });

  test('a cancelled call creates nothing', async () => {
    const p = ports([ok(object('account_v2'))], { payeeOnboarding: ONBOARDING });
    expect(await failureCode(onboard(p, ABORTED))).toBe('PROVIDER_UNAVAILABLE');
    expect(p.sent).toHaveLength(0);
  });

  test('an error with a code and no type counts for the v2 call only', async () => {
    for (const name of ['v2_invalid_fields', 'v2_rate_limited']) {
      const p = ports([error(name)]);
      expect(await failureCode(p.gateway.authorize(AUTHORIZE, CONTEXT))).toBe(
        'PROVIDER_OUTCOME_UNKNOWN',
      );
    }
  });

  const schedule = (interval: unknown) => ({
    payments: { payouts: { schedule: { interval } } },
  });
  const notHeld: readonly [string, Reply, string][] = [
    ['refused', error('invalid_request'), 'PROVIDER_REJECTED'],
    ['not permitted for this key', error('permission'), 'PROVIDER_REJECTED'],
    ['not taken', error('rate_limited'), 'PROVIDER_UNAVAILABLE'],
    ['answered with 500', error('server_error'), 'PROVIDER_OUTCOME_UNKNOWN'],
    ['dropped after the send', dropped, 'PROVIDER_OUTCOME_UNKNOWN'],
    ['answered with a daily schedule', ok(schedule('daily')), 'PROVIDER_INVALID_RESPONSE'],
    ['answered without a schedule', ok({ payments: null }), 'PROVIDER_INVALID_RESPONSE'],
  ];
  test.each(notHeld)(
    'holding the payouts is %s: the company gets no page to sign up on, so it can take no money',
    async (_name, reply, code) => {
      const first = ports([ok(object('account_v2')), reply], { payeeOnboarding: ONBOARDING });
      // the account exists and is recorded, or a second one would be made
      expect(await onboard(first)).toMatchObject({ payeeReference: ACCOUNT, onboarding: null });
      expect(first.sent.map((sent) => sent.path)).toEqual([
        '/v2/core/accounts',
        '/v1/balance_settings',
      ]);
      const later = ports([reply], { payeeOnboarding: ONBOARDING });
      expect(
        await failureCode(
          later.payouts.createOnboardingAddress({ payeeReference: ACCOUNT }, CONTEXT),
        ),
      ).toBe(code);
      expect(only(later.sent).path).toBe('/v1/balance_settings');
    },
  );

  test('the requests after the first one have the shorter deadline the lease is reckoned with', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      await onboard(
        ports([ok(object('account_v2')), HELD, ok(object('account_link'))], {
          payeeOnboarding: ONBOARDING,
        }),
      );
      const deadlines = timers.mock.calls.map(([, ms]) => ms).filter((ms) => (ms ?? 0) >= 1000);
      expect(deadlines).toEqual([
        STRIPE_REQUEST_TIMEOUT_MS,
        STRIPE_FOLLOW_UP_TIMEOUT_MS,
        STRIPE_FOLLOW_UP_TIMEOUT_MS,
      ]);
    } finally {
      timers.mockRestore();
    }
  });

  test('a company that has not signed up yet is not finished, never restricted and never ready', async () => {
    const status = async (changes: Record<string, unknown>) => {
      const p = ports([ok(object('account_new_v2_read_by_v1', changes), DATE)]);
      return (await p.payouts.getPayeeStatus({ payeeReference: ACCOUNT }, CONTEXT)).status;
    };
    expect(await status({})).toBe('PENDING');
    // the same reason after the company sent its details, or when Stripe does not say
    expect(await status({ details_submitted: true })).toBe('RESTRICTED');
    expect(await status({ details_submitted: undefined })).toBe('RESTRICTED');
    // right after the sign-up Stripe checks what the company sent (the shapes the sandbox answered)
    for (const waits of ['individual.verification.document', 'individual.address.line1']) {
      const requirements = {
        currently_due: [],
        disabled_reason: 'requirements.pending_verification',
        pending_verification: [waits],
      };
      expect(await status({ details_submitted: true, requirements })).toBe('PENDING');
      expect(await status({ requirements })).toBe('PENDING');
    }
    // a reason of Stripe's own is a restriction, signed up or not
    for (const disabled_reason of ['rejected.fraud', 'under_review', 'platform_paused', 'new']) {
      expect(await status({ requirements: { currently_due: [], disabled_reason } })).toBe(
        'RESTRICTED',
      );
    }
  });

  test('an account that Stripe pays out by itself, or does not say, is never ready', async () => {
    const payouts = (interval: unknown) => ({ payouts: { schedule: { interval } } });
    for (const settings of [
      payouts('daily'),
      payouts('weekly'),
      payouts('monthly'),
      payouts(null),
      { payouts: null },
      null,
      undefined,
    ]) {
      const p = ports([ok(object('account', { settings }), DATE)]);
      expect(await p.payouts.getPayeeStatus({ payeeReference: ACCOUNT }, CONTEXT)).toMatchObject({
        status: 'AUTOMATIC_PAYOUTS',
      });
    }
  });

  test('another onboarding link for an account that exists: its payouts are held first, no Fixora key, no new account', async () => {
    const p = ports([HELD, ok(object('account_link'))], { payeeOnboarding: ONBOARDING });
    expect(await p.payouts.createOnboardingAddress({ payeeReference: ACCOUNT }, CONTEXT)).toEqual({
      url: 'https://connect.stripe.com/setup/e/acct_Fx0000000001/Fx0000000001',
      expiresAt: new Date(1764583500 * 1000),
    });
    expect(p.sent).toHaveLength(2);
    expect(p.sent[0]).toMatchObject({
      method: 'POST',
      path: '/v1/balance_settings',
      account: ACCOUNT,
      form: { 'payments[payouts][schedule][interval]': 'manual' },
    });
    expect(p.sent[1]).toMatchObject({
      method: 'POST',
      path: '/v1/account_links',
      account: null,
      form: {
        account: ACCOUNT,
        type: 'account_onboarding',
        refresh_url: ONBOARDING.refreshUrl,
        return_url: ONBOARDING.returnUrl,
      },
    });
    for (const sent of p.sent) expect(sent.idempotencyKey ?? '').not.toContain('fixora');
  });

  test('another onboarding link is refused before any send while onboarding is withheld, or for no account', async () => {
    const withheld = ports([ok(object('account_link'))]);
    const decided = ports([HELD, ok(object('account_link'))], { payeeOnboarding: ONBOARDING });
    for (const [p, payeeReference] of [
      [withheld, ACCOUNT],
      [decided, 'cus_Fx0000000001'],
      [decided, `${ACCOUNT}/cus_Fx0000000001`],
    ] as const) {
      expect(
        await failureCode(p.payouts.createOnboardingAddress({ payeeReference }, CONTEXT)),
      ).toBe('PROVIDER_REJECTED');
      expect(p.sent).toHaveLength(0);
    }
  });

  test('a link without an address or a time is no answer', async () => {
    for (const changes of [{ url: 7 }, { expires_at: null }, { expires_at: 1.5 }]) {
      const p = ports([HELD, ok(object('account_link', changes))], { payeeOnboarding: ONBOARDING });
      expect(
        await failureCode(p.payouts.createOnboardingAddress({ payeeReference: ACCOUNT }, CONTEXT)),
      ).toBe('PROVIDER_INVALID_RESPONSE');
    }
  });

  test('payee status: only an answer that names the account asked for counts', async () => {
    for (const body of [
      {},
      { message: 'fixture message' },
      { object: 'list', data: [], has_more: false },
      object('account', { id: undefined }),
      object('account', { id: 'acct_Fx0000000002' }),
    ]) {
      const p = ports([ok(body, DATE)]);
      expect(
        await failureCode(p.payouts.getPayeeStatus({ payeeReference: ACCOUNT }, CONTEXT)),
        JSON.stringify(body),
      ).toBe('PROVIDER_INVALID_RESPONSE');
    }
  });

  test('payee status: active, pending with requirements due, restricted when disabled', async () => {
    const cases: readonly [Record<string, unknown>, string][] = [
      [{}, 'ACTIVE'],
      [{ requirements: { currently_due: ['external_account'], disabled_reason: null } }, 'PENDING'],
      [{ charges_enabled: false }, 'PENDING'],
      [{ payouts_enabled: false }, 'PENDING'],
      // an answer that does not say what is due is never "nothing is due"
      [{ requirements: { currently_due: null, disabled_reason: null } }, 'PENDING'],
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

  test('an answer that is not this account, or leaves out what its status is read from, is no status', async () => {
    const due = { currently_due: [], disabled_reason: null };
    const answers: readonly [string, Record<string, unknown>][] = [
      ['an empty object', {}],
      ['a message', { message: 'fixture message' }],
      ['another account', object('account', { id: 'acct_Fx0000000002' })],
      ['no id', object('account', { id: undefined })],
      ['a deleted account', { id: ACCOUNT, object: 'account', deleted: true }],
      ['another kind of object', object('account', { object: 'balance_settings' })],
      ['nothing on charges', object('account', { charges_enabled: undefined })],
      ['a word on charges', object('account', { charges_enabled: 'true' })],
      ['nothing on payouts', object('account', { payouts_enabled: null })],
      ['no requirements', object('account', { requirements: null })],
      ['empty requirements', object('account', { requirements: {} })],
      [
        'not what is due',
        object('account', { requirements: { ...due, currently_due: undefined } }),
      ],
      ['not why', object('account', { requirements: { ...due, disabled_reason: undefined } })],
    ];
    for (const [name, body] of answers) {
      const p = ports([ok(body)]);
      const code = await failureCode(
        p.payouts.getPayeeStatus({ payeeReference: ACCOUNT }, CONTEXT),
      );
      expect([name, code]).toEqual([name, 'PROVIDER_INVALID_RESPONSE']);
      expect(p.sent).toHaveLength(1);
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

describe('G-COM-005-13: every refund of one charge, whoever asked for it', () => {
  const QUERY = { captureReference: `${ACCOUNT}/pi_Fx0000000001` };
  const refund = (n: number, status: unknown = 'succeeded', amount: unknown = 500) => ({
    id: `re_Fx${String(n).padStart(10, '0')}`,
    object: 'refund',
    status,
    amount,
    currency: 'usd',
  });
  const page = (hasMore: unknown, ...data: unknown[]) =>
    ok({ object: 'list', data, has_more: hasMore });
  const item = (n: number, status = 'SUCCEEDED') => ({
    providerReference: `${ACCOUNT}/re_Fx${String(n).padStart(10, '0')}`,
    status,
    amount: money(500n, 'USD'),
  });
  const read = (replies: Reply[], query = QUERY) => {
    const p = ports(replies);
    return { ...p, answer: p.gateway.listRefunds(query, CONTEXT) };
  };

  test('one read of the charge on its account; a refund that names no request is in it', async () => {
    const p = read([
      page(
        false,
        refund(1),
        refund(2, 'pending'),
        refund(3, 'requires_action'),
        refund(4, 'failed'),
        refund(5, 'canceled'),
      ),
    ]);
    expect(await p.answer).toEqual({
      complete: true,
      refunds: [
        item(1),
        item(2, 'PENDING'),
        item(3, 'PENDING'),
        item(4, 'DECLINED'),
        item(5, 'DECLINED'),
      ],
    });
    expect(only(p.sent)).toMatchObject({
      method: 'GET',
      path: '/v1/refunds',
      account: ACCOUNT,
      idempotencyKey: null,
      query: { payment_intent: 'pi_Fx0000000001', limit: '100' },
      form: {},
    });
  });

  test('a capture held under a charge reference is asked by its charge; none found is an empty list', async () => {
    const p = read([page(false)], { captureReference: `${ACCOUNT}/ch_Fx0000000001` });
    expect(await p.answer).toEqual({ complete: true, refunds: [] });
    expect(only(p.sent).query).toEqual({ charge: 'ch_Fx0000000001', limit: '100' });
  });

  test('two pages are read twice, and count only when nothing changed between', async () => {
    const same = [page(true, refund(2)), page(false, refund(1))];
    expect(await read([...same, ...same]).answer).toEqual({
      complete: true,
      refunds: [item(2), item(1)],
    });
    const changed = [page(true, refund(2)), page(false, refund(1, 'succeeded', 501))];
    expect(await read([...same, ...changed]).answer).toEqual({ complete: false });
  });

  test.each<readonly [string, unknown]>([
    ['a status this version does not know', refund(1, 'a_new_status')],
    ['no amount', refund(1, 'succeeded', null)],
    ['an object that is no refund', { ...refund(1), id: 'dp_Fx0000000001' }],
  ])('%s: a failure, never a list', async (_name, data) => {
    expect(await failureCode(read([page(false, data)]).answer)).toBe('PROVIDER_INVALID_RESPONSE');
  });

  describe('G-COM-005-41: the platform fee of the charge beside its refunds', () => {
    const CHARGE = 'ch_Fx0000000001';
    const charged = (n: number, status?: string) => ({ ...refund(n, status), charge: CHARGE });
    const fee = (change: Record<string, unknown> = {}) => ({
      id: 'fee_Fx0000000001',
      object: 'application_fee',
      amount: 2100,
      amount_refunded: 300,
      charge: CHARGE,
      currency: 'usd',
      ...change,
    });
    const STANDING = { taken: money(2100n, 'USD'), returned: money(300n, 'USD') };

    test('read once on the platform account; a refund that failed does not change what Stripe says', async () => {
      const p = read([page(false, charged(1, 'failed')), page(false, fee())]);
      expect(await p.answer).toEqual({
        complete: true,
        refunds: [item(1, 'DECLINED')],
        platformFee: STANDING,
      });
      expect(p.sent).toHaveLength(2);
      expect(p.sent[1]).toMatchObject({
        method: 'GET',
        path: '/v1/application_fees',
        account: null,
        idempotencyKey: null,
        query: { charge: CHARGE, limit: '2' },
        form: {},
      });
    });

    test('a fee that names the whole charge object is read too', async () => {
      const p = read([page(false, charged(1)), page(false, fee({ charge: { id: CHARGE } }))]);
      expect(await p.answer).toMatchObject({ platformFee: STANDING });
    });

    test.each<readonly [string, Reply]>([
      ['a failure of Stripe', error('server_error')],
      ['no fee on the charge', page(false)],
      ['two fees', page(false, fee(), fee({ id: 'fee_Fx0000000002' }))],
      ['more fees than one page', page(true, fee())],
      ['the fee of another charge', page(false, fee({ charge: 'ch_Fx0000000002' }))],
      ['more returned than taken', page(false, fee({ amount_refunded: 2101 }))],
      ['no amount returned', page(false, fee({ amount_refunded: null }))],
      ['no list', ok({ object: 'list', has_more: false, data: null })],
      ['a bare array', ok([fee()])],
    ])('%s: the list of refunds counts all the same, without a fee', async (_name, reply) => {
      const p = read([page(false, charged(1)), reply]);
      expect(await p.answer).toEqual({ complete: true, refunds: [item(1)] });
      expect(p.sent).toHaveLength(2);
    });

    test('refunds that name two charges, or none: no fee is asked for', async () => {
      const two = read([page(false, charged(1), { ...charged(2), charge: 'ch_Fx0000000002' })]);
      expect(await two.answer).toEqual({ complete: true, refunds: [item(1), item(2)] });
      expect(two.sent).toHaveLength(1);
      const none = read([page(false, charged(1), refund(2))]);
      expect(await none.answer).toEqual({ complete: true, refunds: [item(1), item(2)] });
      expect(none.sent).toHaveLength(1);
    });
  });

  test('a reference that is no charge is refused before anything is sent', async () => {
    const p = read([], { captureReference: `${ACCOUNT}/re_Fx0000000001` });
    expect(await failureCode(p.answer)).toBe('PROVIDER_REJECTED');
    expect(p.sent).toEqual([]);
  });
});

describe('G-COM-005-19: every payout of one account since a request (SC-7, addition of 2026-12-29)', () => {
  const NOT_BEFORE = new Date('2026-12-01T12:00:00.000Z');
  const SINCE = String(NOT_BEFORE.getTime() / 1000 - 300);
  const QUERY = { payeeReference: ACCOUNT, notBefore: NOT_BEFORE };
  const payout = (n: number, changes: Record<string, unknown> = {}) => ({
    id: `po_Fx${String(n).padStart(10, '0')}`,
    object: 'payout',
    status: 'paid',
    amount: 500,
    currency: 'usd',
    created: 1764590400 + n,
    metadata: {},
    ...changes,
  });
  const page = (hasMore: unknown, ...data: unknown[]) =>
    ok({ object: 'list', data, has_more: hasMore });
  const item = (n: number, changes: Record<string, unknown> = {}) => ({
    providerReference: `${ACCOUNT}/po_Fx${String(n).padStart(10, '0')}`,
    status: 'SUCCEEDED',
    amount: money(500n, 'USD'),
    occurredAt: new Date((1764590400 + n) * 1000),
    operationId: null,
    ...changes,
  });
  const read = (replies: Reply[], query = QUERY, payouts: 'enabled' | 'withheld' = 'enabled') => {
    const p = ports(replies, { payouts });
    return { ...p, answer: p.payouts.listPayouts(query, CONTEXT) };
  };

  test('one read of the account, from five minutes before the request; each says which request it names', async () => {
    const p = read([
      page(
        false,
        payout(1, { metadata: { fixora_operation_id: OP } }),
        payout(2, { status: 'in_transit' }),
        payout(3, { status: 'failed', metadata: { fixora_operation_id: 'edited by hand' } }),
        payout(4, { status: 'canceled', metadata: null }),
        // Stripe's own collection from the company, and one in another currency: no payment Fixora asked for
        payout(5, { amount: -900 }),
        payout(6, { currency: 'eur' }),
      ),
    ]);
    expect(await p.answer).toEqual({
      complete: true,
      payouts: [
        item(1, { operationId: OP }),
        item(2, { status: 'PENDING' }),
        item(3, { status: 'DECLINED' }),
        item(4, { status: 'DECLINED' }),
        item(5, { amount: null }),
        item(6, { amount: null }),
      ],
    });
    expect(only(p.sent)).toMatchObject({
      method: 'GET',
      path: '/v1/payouts',
      account: ACCOUNT,
      idempotencyKey: null,
      query: { 'created[gte]': SINCE, limit: '100' },
      form: {},
    });
  });

  test('two pages are read twice, and count only when nothing changed between', async () => {
    const same = [page(true, payout(2)), page(false, payout(1))];
    const whole = read([...same, ...same]);
    expect(await whole.answer).toEqual({ complete: true, payouts: [item(2), item(1)] });
    expect(whole.sent[1]?.query).toEqual({
      'created[gte]': SINCE,
      limit: '100',
      starting_after: 'po_Fx0000000002',
    });
    const changed = [page(true, payout(2)), page(false, payout(1, { status: 'failed' }))];
    expect(await read([...same, ...changed]).answer).toEqual({ complete: false });
  });

  test('a list that does not end counts as unread', async () => {
    const pages = Array.from({ length: 10 }, (_, n) => page(true, payout(n + 1)));
    expect(await read(pages).answer).toEqual({ complete: false });
  });

  test.each<readonly [string, unknown]>([
    ['a status this version does not know', payout(1, { status: 'a_new_status' })],
    ['no amount', payout(1, { amount: null })],
    ['no currency', payout(1, { currency: null })],
    ['an object that is no payout', payout(1, { id: 're_Fx0000000001' })],
  ])('%s: a failure, never a list', async (_name, data) => {
    expect(await failureCode(read([page(false, data)]).answer)).toBe('PROVIDER_INVALID_RESPONSE');
  });

  test('refused before anything is sent: payouts switched off, no account, no time', async () => {
    for (const p of [
      read([], QUERY, 'withheld'),
      read([], { ...QUERY, payeeReference: 'cus_Fx0000000001' }),
      read([], { ...QUERY, notBefore: undefined as never }),
    ]) {
      expect(await failureCode(p.answer)).toBe('PROVIDER_REJECTED');
      expect(p.sent).toEqual([]);
    }
  });
});

describe('G-COM-005-15: every hold of one customer, whoever asked for it', () => {
  const NOT_BEFORE = new Date('2026-12-01T12:00:00.000Z');
  const QUERY = { customerReference: `${ACCOUNT}/cus_Fx0000000001`, notBefore: NOT_BEFORE };
  const id = (n: number) => `pi_Fx${String(n).padStart(10, '0')}`;
  const intent = (n: number, status: unknown = 'canceled', over: object = {}) =>
    object('payment_intent_requires_capture', { id: id(n), status, metadata: {}, ...over });
  const page = (hasMore: unknown, ...data: unknown[]) =>
    ok({ object: 'list', data, has_more: hasMore });
  const item = (n: number, gone = true, operationId: string | null = null) => ({
    providerReference: `${ACCOUNT}/${id(n)}`,
    operationId,
    gone,
  });
  const read = (replies: Reply[], query: object = QUERY) => {
    const p = ports(replies);
    return { ...p, answer: p.gateway.listHolds(query as typeof QUERY, CONTEXT) };
  };

  test('one read of the customer since the request; a hold that names no request is in it', async () => {
    const p = read([
      page(false, intent(1), intent(2, 'canceled', { metadata: { fixora_operation_id: OP } })),
    ]);
    expect(await p.answer).toEqual({ complete: true, holds: [item(1), item(2, true, OP)] });
    expect(only(p.sent)).toMatchObject({
      method: 'GET',
      path: '/v1/payment_intents',
      account: ACCOUNT,
      idempotencyKey: null,
      query: {
        customer: 'cus_Fx0000000001',
        limit: '100',
        'created[gte]': String(Math.floor(NOT_BEFORE.getTime() / 1000) - 300),
      },
      form: {},
    });
    expect(await read([page(false)]).answer).toEqual({ complete: true, holds: [] });
  });

  test.each<readonly [string, object]>([
    ['still held', intent(1, 'requires_capture')],
    ['charged', intent(1, 'succeeded', { amount_received: 12_550 })],
    ['being charged', intent(1, 'processing')],
    ['waiting for a card', intent(1, 'requires_payment_method')],
    ['waiting for the bank', intent(1, 'requires_action')],
    ['a status this version does not know', intent(1, 'expired')],
    ['cancelled, but money was received', intent(1, 'canceled', { amount_received: 1 })],
    ['cancelled, without a word about money', intent(1, 'canceled', { amount_received: null })],
  ])('%s: never shown as gone', async (_name, data) => {
    expect(await read([page(false, data)]).answer).toEqual({
      complete: true,
      holds: [item(1, false)],
    });
  });

  test('two pages are read twice, and count only when nothing changed between', async () => {
    const same = [page(true, intent(2)), page(false, intent(1))];
    expect(await read([...same, ...same]).answer).toEqual({
      complete: true,
      holds: [item(2), item(1)],
    });
    const changed = [page(true, intent(2)), page(false, intent(1, 'requires_capture'))];
    expect(await read([...same, ...changed]).answer).toEqual({ complete: false });
  });

  test('a page that fails, or an object that is no hold: a failure, never a list', async () => {
    const half = read([page(true, intent(2)), error('server_error')]);
    expect(await failureCode(half.answer)).toBe('PROVIDER_OUTCOME_UNKNOWN');
    const wrong = read([page(false, { ...intent(1), id: 're_Fx0000000001' })]);
    expect(await failureCode(wrong.answer)).toBe('PROVIDER_INVALID_RESPONSE');
  });

  test('without a customer or a time it is refused before anything is sent', async () => {
    for (const bad of [
      { ...QUERY, customerReference: `${ACCOUNT}/pi_Fx0000000001` },
      { ...QUERY, notBefore: undefined },
    ]) {
      const p = read([], bad);
      expect(await failureCode(p.answer)).toBe('PROVIDER_REJECTED');
      expect(p.sent).toEqual([]);
    }
  });
});

describe('G-COM-005-5: every dispute of one charge (SC-7, addition of 2026-12-24)', () => {
  const QUERY = { disputedReference: `${ACCOUNT}/pi_Fx0000000001` };
  const dispute = (n: number, status: unknown = 'won') => ({
    id: `dp_Fx${String(n).padStart(10, '0')}`,
    object: 'dispute',
    status,
    amount: 700 + n,
    currency: 'usd',
  });
  const page = (hasMore: unknown, ...data: unknown[]) =>
    ok({ object: 'list', data, has_more: hasMore });
  const item = (n: number, standing = 'WON') => ({
    providerReference: `${ACCOUNT}/dp_Fx${String(n).padStart(10, '0')}`,
    standing,
    amount: money(BigInt(700 + n), 'USD'),
  });
  const read = (replies: Reply[], query = QUERY) => {
    const p = ports(replies);
    return { ...p, answer: p.gateway.listDisputes(query, CONTEXT) };
  };

  test('one page: one read of the charge on its account, with no key and nothing written', async () => {
    const p = read([
      page(
        false,
        dispute(1),
        dispute(2, 'lost'),
        dispute(3, 'warning_closed'),
        dispute(4, 'under_review'),
        dispute(5, 'needs_response'),
        dispute(6, 'a_new_status'),
        dispute(7, null),
        // an inquiry the bank has not closed: only `warning_closed` has ended
        dispute(8, 'warning_needs_response'),
        dispute(9, 'warning_under_review'),
      ),
    ]);
    expect(await p.answer).toEqual({
      complete: true,
      disputes: [
        item(1),
        item(2, 'LOST'),
        item(3, 'OTHER'),
        item(4, 'OPEN'),
        item(5, 'OPEN'),
        item(6, 'OPEN'),
        item(7, 'OPEN'),
        item(8, 'OPEN'),
        item(9, 'OPEN'),
      ],
    });
    expect(only(p.sent)).toMatchObject({
      method: 'GET',
      path: '/v1/disputes',
      account: ACCOUNT,
      idempotencyKey: null,
      query: { payment_intent: 'pi_Fx0000000001', limit: '100' },
      form: {},
    });
  });

  test('a capture held under a charge reference is asked by its charge; none found is an empty list', async () => {
    const p = read([page(false)], { disputedReference: `${ACCOUNT}/ch_Fx0000000001` });
    expect(await p.answer).toEqual({ complete: true, disputes: [] });
    expect(only(p.sent).query).toEqual({ charge: 'ch_Fx0000000001', limit: '100' });
  });

  test('more than one page: read to the end, twice, and whole only when both reads agree', async () => {
    const p = read([
      page(true, dispute(3), dispute(2)),
      page(false, dispute(1)),
      page(true, dispute(3), dispute(2)),
      page(false, dispute(1)),
    ]);
    expect(await p.answer).toEqual({ complete: true, disputes: [item(3), item(2), item(1)] });
    expect(p.sent.map((s) => s.query.starting_after)).toEqual([
      undefined,
      'dp_Fx0000000002',
      undefined,
      'dp_Fx0000000002',
    ]);
  });

  test.each<readonly [string, Reply[]]>([
    [
      'a dispute made between the two pages, seen only by the second read',
      [
        page(true, dispute(3), dispute(2)),
        page(false, dispute(1)),
        page(true, dispute(4, 'needs_response'), dispute(3)),
        page(false, dispute(2), dispute(1)),
      ],
    ],
    [
      'a dispute whose standing changed between the reads',
      [
        page(true, dispute(2)),
        page(false, dispute(1)),
        page(true, dispute(2)),
        page(false, dispute(1, 'lost')),
      ],
    ],
    [
      'the same dispute on both pages, both times',
      [
        page(true, dispute(1)),
        page(false, dispute(1)),
        page(true, dispute(1)),
        page(false, dispute(1)),
      ],
    ],
    ['a list that never ends', Array.from({ length: 10 }, (_, n) => page(true, dispute(n + 1)))],
  ])('%s: not whole', async (_name, replies) => {
    const p = read(replies);
    expect(await p.answer).toEqual({ complete: false });
    expect(p.pending()).toBe(0);
  });

  test.each<readonly [string, Reply[], string]>([
    [
      'the second page fails',
      [page(true, dispute(2)), error('server_error')],
      'PROVIDER_OUTCOME_UNKNOWN',
    ],
    [
      'the second read fails',
      [page(true, dispute(2)), page(false, dispute(1)), error('server_error')],
      'PROVIDER_OUTCOME_UNKNOWN',
    ],
    ['no word on whether more follow', [page(undefined, dispute(1))], 'PROVIDER_INVALID_RESPONSE'],
    ['more announced after an empty page', [page(true)], 'PROVIDER_INVALID_RESPONSE'],
    ['no list', [ok({ object: 'list', has_more: false })], 'PROVIDER_INVALID_RESPONSE'],
    [
      'an object that is no dispute',
      [page(false, { ...dispute(1), id: 're_Fx0000000001' })],
      'PROVIDER_INVALID_RESPONSE',
    ],
  ])('%s: a failure, never a list', async (_name, replies, code) => {
    expect(await failureCode(read(replies).answer)).toBe(code);
  });

  test('a reference that is no charge of a connected account is refused before any send', async () => {
    for (const disputedReference of ['pi_Fx0000000001', `${ACCOUNT}/dp_Fx0000000001`, '']) {
      const p = read([], { disputedReference });
      expect(await failureCode(p.answer)).toBe('PROVIDER_REJECTED');
      expect(p.sent).toHaveLength(0);
    }
  });
});

describe('the search for a record whose answer was lost (SC-7, amendment 2026-12-24, part B)', () => {
  const claimed = new Date('2026-12-01T12:00:00.000Z');
  const since = String(Math.floor(claimed.getTime() / 1000) - 300);
  const CREATED = new Date(1764583200 * 1000);
  const list = (data: unknown, has_more: unknown = false) => ok({ object: 'list', data, has_more });
  const mine = { metadata: { fixora_operation_id: OP } };
  const customer = (n: number, changes = {}) =>
    object('customer', { id: `cus_Fx000000000${String(n)}`, ...changes });
  const account = (n: number, changes = {}) =>
    object('account', { id: `acct_Fx000000000${String(n)}`, created: 1764583200, ...changes });
  const customers = (replies: Reply[], query = {}) => {
    const p = ports(replies);
    return {
      p,
      found: () =>
        p.gateway.findCustomerReferences(
          { operationId: OP, payeeReference: ACCOUNT, notBefore: claimed, ...query },
          CONTEXT,
        ),
    };
  };

  test('customers are listed on the connected account to the last page, and matched by operation id', async () => {
    const { p, found } = customers([
      list([customer(1), customer(2)], true),
      list([customer(3, mine), customer(4, { metadata: {} })]),
    ]);
    expect(await found()).toEqual([
      { reference: `${ACCOUNT}/cus_Fx0000000003`, occurredAt: CREATED },
    ]);
    expect(p.sent).toMatchObject([
      { method: 'GET', path: '/v1/customers', account: ACCOUNT },
      { method: 'GET', path: '/v1/customers', account: ACCOUNT },
    ]);
    expect(p.sent.map((sent) => sent.query)).toEqual([
      { limit: '100', 'created[gte]': since },
      { limit: '100', 'created[gte]': since, starting_after: 'cus_Fx0000000002' },
    ]);
    expect(p.sent.every((sent) => sent.idempotencyKey === null)).toBe(true);
  });

  test('two customers with the id are both answered; one shown on two pages is one', async () => {
    const two = customers([list([customer(1, mine)], true), list([customer(2, mine)])]);
    expect(await two.found()).toHaveLength(2);
    const twice = customers([list([customer(1, mine)], true), list([customer(1, mine)])]);
    expect(await twice.found()).toHaveLength(1);
    expect(await customers([list([])]).found()).toEqual([]);
  });

  test('payee accounts are listed on the platform, also while onboarding is withheld', async () => {
    const p = ports([list([account(1), account(2, mine)])]);
    expect(await p.payouts.findPayees({ operationId: OP, notBefore: claimed }, CONTEXT)).toEqual([
      { reference: 'acct_Fx0000000002', occurredAt: CREATED },
    ]);
    expect(only(p.sent)).toMatchObject({
      method: 'GET',
      path: '/v1/accounts',
      account: null,
      query: { limit: '100', 'created[gte]': since },
    });
  });

  test.each([
    ['a second page that fails', [list([customer(1, mine)], true), error('server_error')]],
    ['no word on whether more follow', [list([customer(1, mine)], null)]],
    ['more to follow after an empty page', [list([], true)]],
    ['no list', [list(null)]],
    ['an entry without an id', [list([{ ...mine }])]],
  ])('%s is a failure, never "none" or "one"', async (_name, replies) => {
    await expect(customers(replies).found()).rejects.toSatisfy(isProviderFailure);
  });

  test('a list that does not end is unclear', async () => {
    const { p, found } = customers(
      Array.from({ length: RECORD_LIST_PAGES + 1 }, () => list([customer(1)], true)),
    );
    expect(await failureCode(found())).toBe('PROVIDER_OUTCOME_UNKNOWN');
    expect(p.sent).toHaveLength(RECORD_LIST_PAGES);
  });

  test('a search without the account, the claim time or a proper operation id sends nothing', async () => {
    for (const query of [
      { payeeReference: 'not-an-account' },
      { notBefore: undefined },
      { operationId: 'x' },
    ]) {
      const { p, found } = customers([], query);
      expect(await failureCode(found())).toBe('PROVIDER_REJECTED');
      expect(p.sent).toHaveLength(0);
    }
  });
});

/**
 * G-COM-005-44 (ADR-0021 SC-8): with its key a hold that was never completed could still be completed in a browser.
 * No answer, error or log line of the adapter carries it, so only Fixora's server can.
 */
describe('the key of a hold never leaves the adapter', () => {
  const SECRET = 'pi_Fx0000000002_secret_Fx000000000000000002';
  const reference = `${ACCOUNT}/pi_Fx0000000002`;
  const amount = USD(12_550n);
  const intent = (status: string) =>
    object('payment_intent_requires_capture', {
      id: 'pi_Fx0000000002',
      status,
      client_secret: SECRET,
    });
  const refused = (): Reply => ({
    status: 402,
    body: {
      error: {
        type: 'card_error',
        code: 'authentication_required',
        message: `the bank wants to see the customer (${SECRET})`,
        payment_intent: intent('requires_payment_method'),
      },
    },
  });
  type Gateway = ReturnType<typeof ports>['gateway'];
  const CALLS: readonly (readonly [string, (gateway: Gateway) => Promise<unknown>])[] = [
    ['a first hold', (gateway) => gateway.authorize({ ...AUTHORIZE, amount }, CONTEXT)],
    [
      'a new hold in place of another',
      (gateway) =>
        gateway.replaceAuthorization(
          {
            operationId: OP,
            replacedAuthorizationReference: `${ACCOUNT}/pi_Fx0000000001`,
            customerReference: AUTHORIZE.customerReference,
            paymentMethodReference: AUTHORIZE.paymentMethodReference,
            amount,
          },
          CONTEXT,
        ),
    ],
    ...(['AUTHORIZATION', 'AUTHORIZATION_REPLACEMENT', 'CAPTURE'] as const).map(
      (subject) =>
        [
          `the read of ${subject}`,
          (gateway: Gateway) =>
            gateway.getPaymentStatus({ subject, providerReference: reference }, CONTEXT),
        ] as const,
    ),
  ];
  const STATUSES = [
    'requires_payment_method',
    'requires_confirmation',
    'requires_action',
    'processing',
    'requires_capture',
    'canceled',
    'a status that nobody knows',
  ];

  test.each(CALLS)('%s', async (_name, call) => {
    const lines: unknown[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args)),
    );
    try {
      for (const reply of [...STATUSES.map((status) => ok(intent(status))), refused()]) {
        const p = ports([reply, reply, reply]);
        const outcome: unknown = await call(p.gateway).catch((caught: unknown) => caught);
        expect(p.sent.length).toBeGreaterThan(0);
        expect(outcome).toBeDefined();
        const shown = inspect(outcome, { depth: null, showHidden: true });
        expect(shown).not.toContain(SECRET);
        expect(JSON.stringify(outcome)).not.toContain(SECRET);
      }
      expect(inspect(lines, { depth: null })).not.toContain(SECRET);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
