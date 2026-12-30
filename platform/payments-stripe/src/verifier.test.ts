import { createHmac, randomBytes } from 'node:crypto';
import { inspect } from 'node:util';

import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import { isAppError } from '@fixora/platform-errors';
import { readPaymentWebhook } from '@fixora/platform-payments';
import { verifyDelivery } from '@fixora/platform-webhooks';
import { describe, expect, test } from 'vitest';

import { object } from './recorder.test-support.js';
import { STRIPE_WEBHOOK_API_VERSION } from './transport.js';
import {
  STRIPE_MAPPED_EVENT_TYPES,
  STRIPE_SIGNATURE_TOLERANCE_SECONDS,
  createStripeWebhookVerifier,
} from './verifier.js';

/**
 * FIX-COM-006 Part 2 (plan P2-3 item 2; ADR-0021 SC-5, SC-6): Stripe's signature scheme with a
 * signing secret made in the test, and every mapped event type through the real verifier and
 * `verifyDelivery`. No Stripe call, no real secret.
 */

const SECRET = `whsec_${randomBytes(24).toString('base64')}`;
const NOW = new Date('2026-12-01T12:00:00.000Z');
const T = Math.floor(NOW.getTime() / 1000);
const ACCOUNT = 'acct_Fx0000000001';
const OP = '00000000-0000-4000-8000-00000000000a';
const CONTEXT = { correlationId: 'test-correlation', cancellation: NEVER_CANCELLED };
const verifier = createStripeWebhookVerifier({ secret: new SecretValue(SECRET), clock: () => NOW });

function sign(body: string, t: number = T, secret: string = SECRET): string {
  return createHmac('sha256', secret)
    .update(`${String(t)}.${body}`)
    .digest('hex');
}

function event(
  type: string,
  dataObject: Record<string, unknown>,
  changes: Record<string, unknown> = {},
  key: string | null = null,
): string {
  return JSON.stringify({
    id: 'evt_Fx0000000001',
    object: 'event',
    api_version: STRIPE_WEBHOOK_API_VERSION,
    account: ACCOUNT,
    created: 1764590400,
    livemode: false,
    type,
    data: { object: dataObject },
    request: { id: key === null ? null : 'req_Fx0000000001', idempotency_key: key },
    ...changes,
  });
}

function delivery(body: string, header: string | undefined) {
  const bytes = new TextEncoder().encode(body);
  return {
    rawBody: bytes,
    header: (name: string) => (name === 'stripe-signature' ? header : undefined),
  };
}

/** G-COM-006-3: what an event the verifier cannot read becomes: labels only, with a receipt of its own. */
const unreadable = (type: string) => ({
  eventId: 'evt_Fx0000000001#unreadable',
  eventType: type,
  payload: { unreadable_event: 'evt_Fx0000000001', account_reference: ACCOUNT },
});
const typeOf = (body: string) => (JSON.parse(body) as { type: string }).type;

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (caught) {
    if (isAppError(caught)) return caught.code;
    throw caught;
  }
  throw new Error('expected a refusal');
}

const verified = (body: string, header = `t=${String(T)},v1=${sign(body)}`) =>
  verifyDelivery(verifier, delivery(body, header), CONTEXT);

describe('the signature (SC-5)', () => {
  const body = event('payment_intent.succeeded', object('payment_intent_captured'));

  test('a good signature is accepted; several v1 values with one good (a rolling secret)', async () => {
    expect((await verified(body)).eventId).toBe('evt_Fx0000000001');
    const other = sign(body, T, `whsec_${randomBytes(24).toString('base64')}`);
    expect(
      (await verified(body, `t=${String(T)},v1=${other},v0=abc,v1=${sign(body)}`)).eventId,
    ).toBe('evt_Fx0000000001');
  });

  test('a bad signature, a missing header, a header with no v1 or no t is WEBHOOK_SIGNATURE_INVALID', async () => {
    const bad = sign(body, T, `whsec_${randomBytes(24).toString('base64')}`);
    for (const header of [
      `t=${String(T)},v1=${bad}`,
      undefined,
      `t=${String(T)}`,
      `t=${String(T)},v0=${sign(body)}`,
      `v1=${sign(body)}`,
      `t=${String(T)},t=${String(T)},v1=${sign(body)}`,
      `t=${String(T)},v1=${sign(body).toUpperCase()}`,
      '',
    ]) {
      expect(await codeOf(verifier.verify(delivery(body, header), CONTEXT)), String(header)).toBe(
        'WEBHOOK_SIGNATURE_INVALID',
      );
    }
  });

  test('the signed content is exactly "<t>.<raw body>": a changed byte fails', async () => {
    const header = `t=${String(T)},v1=${sign(body)}`;
    expect(await codeOf(verifier.verify(delivery(`${body} `, header), CONTEXT))).toBe(
      'WEBHOOK_SIGNATURE_INVALID',
    );
  });

  test(`a timestamp ${String(STRIPE_SIGNATURE_TOLERANCE_SECONDS + 1)} s stale or ahead is refused; ${String(STRIPE_SIGNATURE_TOLERANCE_SECONDS)} s is accepted`, async () => {
    for (const t of [
      T - STRIPE_SIGNATURE_TOLERANCE_SECONDS - 1,
      T + STRIPE_SIGNATURE_TOLERANCE_SECONDS + 1,
    ]) {
      expect(
        await codeOf(
          verifier.verify(delivery(body, `t=${String(t)},v1=${sign(body, t)}`), CONTEXT),
        ),
      ).toBe('WEBHOOK_SIGNATURE_INVALID');
    }
    for (const t of [
      T - STRIPE_SIGNATURE_TOLERANCE_SECONDS,
      T + STRIPE_SIGNATURE_TOLERANCE_SECONDS,
    ]) {
      const accepted = await verifier.verify(
        delivery(body, `t=${String(t)},v1=${sign(body, t)}`),
        CONTEXT,
      );
      expect(accepted.eventId).toBe('evt_Fx0000000001');
    }
  });

  test('the verifier refuses a secret that is not a signing secret', () => {
    expect(() => createStripeWebhookVerifier({ secret: new SecretValue('sk_test_x') })).toThrow(
      TypeError,
    );
  });
});

describe('after the signature (SC-5, SC-10)', () => {
  const refusedPayload = async (body: string) => codeOf(verified(body));

  test('a live-mode event is refused in every environment', async () => {
    expect(
      await refusedPayload(
        event('payment_intent.succeeded', object('payment_intent_captured'), { livemode: true }),
      ),
    ).toBe('WEBHOOK_PAYLOAD_INVALID');
  });

  test('an authentic event that cannot be read keeps its id, type and account only (G-COM-006-3)', async () => {
    for (const body of [
      event('transfer.reversed', { id: 'tr_Fx0000000001', object: 'transfer' }),
      event('account.external_account.updated', object('account')),
      event('payment_intent.succeeded', {}),
      event('payment_intent.succeeded', object('payment_intent_captured'), { data: null }),
    ]) {
      expect(await verified(body)).toEqual(unreadable(typeOf(body)));
    }
  });

  test('an unreadable event is refused as before when it is not authentic or its labels may not be stored', async () => {
    const odd = object('refund_pending', { status: 'mystery' });
    const body = event('refund.created', odd);
    for (const header of [undefined, `t=${String(T)},v1=${'0'.repeat(64)}`]) {
      expect(await codeOf(verifyDelivery(verifier, delivery(body, header), CONTEXT))).toBe(
        'WEBHOOK_SIGNATURE_INVALID',
      );
    }
    for (const changes of [
      { livemode: true },
      { api_version: '2020-08-27' },
      { account: 'not an account' },
      { account: undefined },
      { created: 'yesterday' },
      // no date can hold it: refused as a wrong envelope, not a failure of Fixora's own
      { created: Number.MAX_SAFE_INTEGER },
      { created: 253_402_300_800 },
      { id: 'evt<b>' },
      { id: `evt_${'x'.repeat(200)}` },
      { object: 'v2.core.event' },
    ]) {
      expect(
        await refusedPayload(event('refund.created', odd, changes)),
        JSON.stringify(changes),
      ).toBe('WEBHOOK_PAYLOAD_INVALID');
    }
    for (const type of ['', 'Refund Created', '<b>', `a${'x'.repeat(100)}`]) {
      expect(await refusedPayload(event(type, odd)), type).toBe('WEBHOOK_PAYLOAD_INVALID');
    }
  });

  test('another API version, no account or a body that is not JSON is refused', async () => {
    for (const body of [
      // Accounts v2 also has events without the object ("thin"): the endpoint takes none of them
      JSON.stringify({
        id: 'evt_Fx0000000001',
        object: 'v2.core.event',
        type: 'v2.core.account[requirements].updated',
        created: '2026-12-01T12:00:00.000Z',
        livemode: false,
        related_object: { id: ACCOUNT, type: 'v2.core.account' },
      }),
      event('payment_intent.succeeded', object('payment_intent_captured'), {
        api_version: '2020-08-27',
      }),
      event('payment_intent.succeeded', object('payment_intent_captured'), { account: undefined }),
      'not json',
    ]) {
      expect(await refusedPayload(body)).toBe('WEBHOOK_PAYLOAD_INVALID');
    }
  });
});

describe('the mapping (SC-6)', () => {
  const payloadOf = async (body: string) => (await verified(body)).payload;
  const AT = new Date(1764590400 * 1000).toISOString();
  const pi = `${ACCOUNT}/pi_Fx0000000001`;

  test('a hold: the subject comes from the echoed key; no key reads as a first hold', async () => {
    const hold = object('payment_intent_requires_capture');
    expect(
      await payloadOf(
        event('payment_intent.amount_capturable_updated', hold, {}, `fixora.v1.authorize.${OP}`),
      ),
    ).toEqual({
      subject: 'AUTHORIZATION',
      outcome: 'CONFIRMED',
      provider_reference: pi,
      amount: { amount_minor: 12550, currency: 'USD' },
      occurred_at: AT,
      operation_id: OP,
    });
    expect(
      await payloadOf(
        event(
          'payment_intent.amount_capturable_updated',
          object('payment_intent_incremented'),
          {},
          `fixora.v1.adjustAuthorization.${OP}`,
        ),
      ),
    ).toMatchObject({
      subject: 'AUTHORIZATION_ADJUSTMENT',
      amount: { amount_minor: 15000, currency: 'USD' },
      operation_id: OP,
    });
    expect(await payloadOf(event('payment_intent.amount_capturable_updated', hold))).toMatchObject({
      subject: 'AUTHORIZATION',
      operation_id: null,
    });
  });

  test.each(['requires_reauthorization', 'expired', 'processing', undefined])(
    'a hold or a raise reported with the status %s: no amount, so it is unclear and never held',
    async (status) => {
      for (const operation of ['authorize', 'adjustAuthorization', 'replaceAuthorization']) {
        const delivered = await verified(
          event(
            'payment_intent.amount_capturable_updated',
            object('payment_intent_requires_capture', { status }),
            {},
            `fixora.v1.${operation}.${OP}`,
          ),
        );
        // it stays the report of that very request, so the person's item is about it
        expect(delivered.payload).toMatchObject({ amount: null, operation_id: OP });
        const tx = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as never;
        expect((await readPaymentWebhook(tx, delivered, 'stripe')).fact.outcome).toBe('UNKNOWN');
      }
    },
  );

  test("an echoed key of another operation, or Fixora's prefix malformed, is unreadable, never guessed", async () => {
    for (const key of [`fixora.v1.capture.${OP}`, 'fixora.v1.authorize.not-a-uuid', 'fixora.v1.']) {
      expect(
        await verified(
          event(
            'payment_intent.amount_capturable_updated',
            object('payment_intent_requires_capture'),
            {},
            key,
          ),
        ),
        key,
      ).toEqual(unreadable('payment_intent.amount_capturable_updated'));
    }
    // a key of the Dashboard or another client is no echo of Fixora's
    expect(
      await payloadOf(
        event(
          'payment_intent.amount_capturable_updated',
          object('payment_intent_requires_capture'),
          {},
          'dashboard-key-1',
        ),
      ),
    ).toMatchObject({ subject: 'AUTHORIZATION', operation_id: null });
  });

  test('a failed hold is DECLINED; a capture CONFIRMED with the amount received', async () => {
    expect(
      await payloadOf(
        event(
          'payment_intent.payment_failed',
          object('payment_intent_requires_action', { status: 'requires_payment_method' }),
          {},
          `fixora.v1.authorize.${OP}`,
        ),
      ),
    ).toMatchObject({ subject: 'AUTHORIZATION', outcome: 'DECLINED', amount: null });
    expect(
      await payloadOf(
        event(
          'payment_intent.succeeded',
          object('payment_intent_captured'),
          {},
          `fixora.v1.capture.${OP}`,
        ),
      ),
    ).toEqual({
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      provider_reference: pi,
      amount: { amount_minor: 14000, currency: 'USD' },
      occurred_at: AT,
      operation_id: OP,
    });
  });

  test('refunds: succeeded CONFIRMED, failed or canceled DECLINED, pending acknowledged and not applied (G-COM-006-3)', async () => {
    for (const type of ['refund.created', 'refund.updated']) {
      expect(
        await payloadOf(event(type, object('refund_succeeded'), {}, `fixora.v1.refund.${OP}`)),
      ).toEqual({
        subject: 'REFUND',
        outcome: 'CONFIRMED',
        provider_reference: `${ACCOUNT}/re_Fx0000000001`,
        amount: { amount_minor: 4000, currency: 'USD' },
        occurred_at: AT,
        operation_id: OP,
      });
    }
    expect(
      await payloadOf(event('refund.failed', object('refund_succeeded', { status: 'failed' }))),
    ).toMatchObject({ subject: 'REFUND', outcome: 'DECLINED' });
    // a pending refund is no fact yet: acknowledged (2xx at the ingress), nothing applied
    for (const status of ['pending', 'requires_action']) {
      for (const type of ['refund.created', 'refund.updated']) {
        expect(await payloadOf(event(type, object('refund_pending', { status })))).toEqual({
          acknowledged_only: 'REFUND_PENDING',
        });
      }
    }
    // not readable: an unknown status, a malformed id, the key of another operation
    for (const delivery of [
      event('refund.created', object('refund_pending', { status: 'mystery' })),
      event('refund.created', object('refund_pending', { id: 'pi_Fx0000000001' })),
      event('refund.created', object('refund_pending'), {}, `fixora.v1.capture.${OP}`),
    ]) {
      expect(await verified(delivery)).toEqual(unreadable(typeOf(delivery)));
    }
  });

  test('disputes carry the stage and the disputed charge (SC-3 item 6)', async () => {
    const dispute = {
      id: 'dp_Fx0000000001',
      object: 'dispute',
      amount: 14000,
      currency: 'usd',
      charge: 'ch_Fx0000000001',
      payment_intent: 'pi_Fx0000000001',
      status: 'needs_response',
    };
    const stages: readonly [string, Record<string, unknown>, string][] = [
      ['charge.dispute.created', {}, 'OPENED'],
      ['charge.dispute.updated', {}, 'UPDATED'],
      // SC-6, note of 2026-12-24 (G-COM-005-8): an update that says how the dispute ended is that
      // closing; any other status, also an unknown or missing one, is still open
      ['charge.dispute.updated', { status: 'won' }, 'CLOSED_WON'],
      ['charge.dispute.updated', { status: 'lost' }, 'CLOSED_LOST'],
      ['charge.dispute.updated', { status: 'warning_closed' }, 'CLOSED_OTHER'],
      ['charge.dispute.updated', { status: 'under_review' }, 'UPDATED'],
      ['charge.dispute.updated', { status: 'warning_under_review' }, 'UPDATED'],
      ['charge.dispute.updated', { status: 'a_new_status' }, 'UPDATED'],
      ['charge.dispute.updated', { status: null }, 'UPDATED'],
      // the status of the other types is not read: they say what happened by themselves
      ['charge.dispute.funds_withdrawn', { status: 'won' }, 'FUNDS_WITHDRAWN'],
      ['charge.dispute.created', { status: 'won' }, 'OPENED'],
      ['charge.dispute.funds_withdrawn', {}, 'FUNDS_WITHDRAWN'],
      ['charge.dispute.funds_reinstated', {}, 'FUNDS_REINSTATED'],
      ['charge.dispute.closed', { status: 'won' }, 'CLOSED_WON'],
      ['charge.dispute.closed', { status: 'lost' }, 'CLOSED_LOST'],
      ['charge.dispute.closed', { status: 'warning_closed' }, 'CLOSED_OTHER'],
    ];
    for (const [type, changes, stage] of stages) {
      expect(await payloadOf(event(type, { ...dispute, ...changes })), type).toEqual({
        subject: 'DISPUTE',
        outcome: 'CONFIRMED',
        provider_reference: `${ACCOUNT}/dp_Fx0000000001`,
        amount: { amount_minor: 14000, currency: 'USD' },
        occurred_at: AT,
        operation_id: null,
        dispute_stage: stage,
        // FIX-COM-002 Part 12: the PaymentIntent, under whose reference Commerce records the capture
        disputed_reference: `${ACCOUNT}/pi_Fx0000000001`,
      });
    }
    // a dispute that names no PaymentIntent falls back to its charge
    const chargeOnly: Record<string, unknown> = { ...dispute };
    delete chargeOnly.payment_intent;
    expect(await payloadOf(event('charge.dispute.created', chargeOnly))).toMatchObject({
      disputed_reference: `${ACCOUNT}/ch_Fx0000000001`,
    });
  });

  test('account.updated names the account and nothing it says about it (G-COM-002-7)', async () => {
    const changed = object('account', { id: ACCOUNT, charges_enabled: true });
    expect(await payloadOf(event('account.updated', changed))).toEqual({ payee_changed: ACCOUNT });
    // Fixora's own sign-up requests change the account too: their key is no reason to refuse it
    expect(
      await payloadOf(event('account.updated', changed, {}, `fixora.v1.onboardPayee.${OP}`)),
    ).toEqual({ payee_changed: ACCOUNT });
    for (const other of [
      object('account', { id: 'acct_Fx0000000002' }),
      { ...changed, object: 'person' },
    ]) {
      expect(await verified(event('account.updated', other))).toEqual(
        unreadable('account.updated'),
      );
    }
  });

  test('payouts: created is the release (with its key), paid/failed/canceled the outcome', async () => {
    const payout = object('payout_pending');
    expect(
      await payloadOf(event('payout.created', payout, {}, `fixora.v1.createPayout.${OP}`)),
    ).toMatchObject({ subject: 'PAYOUT_RELEASE', outcome: 'CONFIRMED', operation_id: OP });
    // Stripe's own payout schedule: no Fixora key, acknowledged and not applied (G-COM-006-3)
    expect(
      await payloadOf(event('payout.created', object('payout_pending', { metadata: {} }))),
    ).toEqual({
      acknowledged_only: 'PAYOUT_NOT_ASKED',
    });
    // not readable: the key of another Fixora operation, a malformed payout id
    expect(await verified(event('payout.created', payout, {}, `fixora.v1.refund.${OP}`))).toEqual(
      unreadable('payout.created'),
    );
    expect(
      await verified(event('payout.created', object('payout_pending', { id: 'po_' }))),
    ).toEqual(unreadable('payout.created'));
    expect(await payloadOf(event('payout.paid', payout))).toMatchObject({
      subject: 'PAYOUT_PAID',
      outcome: 'CONFIRMED',
      provider_reference: `${ACCOUNT}/po_Fx0000000001`,
      operation_id: null,
    });
    for (const type of ['payout.failed', 'payout.canceled']) {
      expect(await payloadOf(event(type, payout))).toMatchObject({ outcome: 'DECLINED' });
    }
  });

  test('G-COM-002-20 (SC-5, amendment 2026-12-25): a payout event names the request its metadata holds, apart from the key', async () => {
    const own = '00000000-0000-4000-8000-000000000008';
    const named = (metadata: unknown, type = 'payout.paid', key?: string) =>
      payloadOf(event(type, object('payout_pending', { metadata }), {}, key));
    for (const type of ['payout.paid', 'payout.failed', 'payout.canceled', 'payout.created']) {
      expect(await named({ fixora_operation_id: own }, type)).toMatchObject({
        operation_id: null,
        named_request: own,
        provider_account: ACCOUNT,
      });
    }
    // both are passed on; whether they agree is judged by the payments package
    expect(
      await named({ fixora_operation_id: own }, 'payout.created', `fixora.v1.createPayout.${OP}`),
    ).toMatchObject({ operation_id: OP, named_request: own });
    for (const wrong of ['', 'x', OP.toUpperCase(), 7, {}]) {
      expect(await named({ fixora_operation_id: wrong })).toMatchObject({
        named_request: 'UNCLEAR',
      });
    }
    expect(await named('text')).toMatchObject({ named_request: 'UNCLEAR' });
    for (const none of [null, undefined, {}, { other: own }]) {
      expect(await named(none)).not.toHaveProperty('named_request');
      // part 3: whose payout it is, is always said
      expect(await named(none)).toMatchObject({ provider_account: ACCOUNT });
    }
    // another object's metadata is not read
    expect(
      await payloadOf(
        event(
          'refund.updated',
          object('refund_succeeded', { metadata: { fixora_operation_id: own } }),
        ),
      ),
    ).not.toHaveProperty('named_request');
  });

  // Stripe's documentation (docs.stripe.com/connect/payout-reversals): a reversal is a payout below zero
  const reversal = () =>
    object('payout_pending', {
      id: 'po_Fx000000Rev1',
      amount: -11900,
      original_payout: 'po_Fx0000000001',
      // a payout of its own, with its own data
      metadata: {},
    });

  test('a payout taken back on the dashboard names its own payout and no amount, never the first one', async () => {
    const reversed = `${ACCOUNT}/po_Fx000000Rev1`;
    expect(await payloadOf(event('payout.created', reversal()))).toEqual({
      subject: 'PAYOUT_RELEASE',
      outcome: 'CONFIRMED',
      provider_reference: reversed,
      amount: null,
      occurred_at: AT,
      operation_id: null,
      provider_account: ACCOUNT,
    });
    // the named first payout is enough by itself
    expect(
      await payloadOf(event('payout.created', { ...reversal(), amount: 11900 })),
    ).toMatchObject({ subject: 'PAYOUT_RELEASE', provider_reference: reversed, amount: null });
    for (const type of ['payout.paid', 'payout.failed', 'payout.canceled']) {
      expect(await payloadOf(event(type, reversal())), type).toMatchObject({
        subject: 'PAYOUT_PAID',
        provider_reference: reversed,
        amount: null,
      });
    }
  });

  test('G-COM-002-20: a payout taken back that names a request in its data still carries no amount', async () => {
    const own = '00000000-0000-4000-8000-000000000008';
    const back = { ...reversal(), amount: 11900, metadata: { fixora_operation_id: own } };
    expect(await payloadOf(event('payout.created', back))).toMatchObject({
      subject: 'PAYOUT_RELEASE',
      amount: null,
      operation_id: null,
      named_request: own,
    });
  });

  test("Stripe's own debit of a balance below zero names no first payout, and is told in the same way", async () => {
    // docs.stripe.com/payouts, "Negative payouts": after a refund or a dispute; nobody reversed a payout
    const debit = { ...reversal(), original_payout: null };
    for (const [type, subject] of [
      ['payout.created', 'PAYOUT_RELEASE'],
      ['payout.paid', 'PAYOUT_PAID'],
      ['payout.failed', 'PAYOUT_PAID'],
    ] as const) {
      expect(await payloadOf(event(type, debit)), type).toMatchObject({
        subject,
        provider_reference: `${ACCOUNT}/po_Fx000000Rev1`,
        amount: null,
        operation_id: null,
      });
    }
  });

  describe('a hold that ended (payment_intent.canceled): three meanings (ADR-0021, 2026-12-25)', () => {
    const type = 'payment_intent.canceled';
    const canceled = (cancellation_reason: string | null) =>
      object('payment_intent_requires_capture', {
        status: 'canceled',
        amount_capturable: 0,
        cancellation_reason,
      });

    test("1. with the release's key: the report of that release, with the amount held, whatever the reason", async () => {
      for (const reason of [null, 'automatic']) {
        expect(
          await payloadOf(
            event(type, canceled(reason), {}, `fixora.v1.releaseAuthorization.${OP}`),
          ),
          String(reason),
        ).toEqual({
          subject: 'AUTHORIZATION_RELEASE',
          outcome: 'CONFIRMED',
          provider_reference: pi,
          amount: { amount_minor: 12550, currency: 'USD' },
          occurred_at: AT,
          operation_id: OP,
        });
      }
    });

    test('2. with no Fixora key: a cancellation at Stripe, reported on the hold without an amount', async () => {
      for (const reason of [
        null,
        'requested_by_customer',
        'duplicate',
        'fraudulent',
        'abandoned',
        'failed_invoice',
      ]) {
        expect(await payloadOf(event(type, canceled(reason))), String(reason)).toEqual({
          subject: 'AUTHORIZATION',
          outcome: 'CONFIRMED',
          provider_reference: pi,
          amount: null,
          occurred_at: AT,
          operation_id: null,
        });
      }
    });

    test('3. with no Fixora key and a reason of Stripe: the hold lapsed, acknowledged only', async () => {
      for (const reason of ['automatic', 'expired']) {
        expect(await payloadOf(event(type, canceled(reason))), reason).toEqual({
          acknowledged_only: 'HOLD_ENDED_BY_PROVIDER',
        });
      }
    });

    test('the key of another operation, or a hold that has not ended, is unreadable', async () => {
      for (const body of [
        event(type, canceled(null), {}, `fixora.v1.authorize.${OP}`),
        event(type, canceled('automatic'), {}, `fixora.v1.capture.${OP}`),
        event(type, object('payment_intent_requires_capture')),
      ]) {
        expect(await verified(body)).toEqual(unreadable(typeOf(body)));
      }
    });
  });

  test('every subscribed type is mapped by a test above', () => {
    expect([...STRIPE_MAPPED_EVENT_TYPES].sort()).toEqual(
      [
        'account.updated',
        'charge.dispute.closed',
        'charge.dispute.created',
        'charge.dispute.funds_reinstated',
        'charge.dispute.funds_withdrawn',
        'charge.dispute.updated',
        'payment_intent.amount_capturable_updated',
        'payment_intent.canceled',
        'payment_intent.payment_failed',
        'payment_intent.succeeded',
        'payout.canceled',
        'payout.created',
        'payout.failed',
        'payout.paid',
        'refund.created',
        'refund.failed',
        'refund.updated',
      ].sort(),
    );
  });
});

describe('through readPaymentWebhook (plan P2-3: the real verifier and the port normalisation)', () => {
  // a receipt transaction with no provider-call record: every fact Fixora asked for is HELD
  const tx = { query: () => Promise.resolve({ rows: [], rowCount: 0 }) } as never;

  test('each mapped payload becomes a provider fact of its subject and outcome', async () => {
    const cases: readonly [string, Record<string, unknown>, string | null, string, string][] = [
      [
        'payment_intent.amount_capturable_updated',
        object('payment_intent_requires_capture'),
        `fixora.v1.authorize.${OP}`,
        'AUTHORIZATION',
        'CONFIRMED',
      ],
      [
        'payment_intent.amount_capturable_updated',
        object('payment_intent_incremented'),
        `fixora.v1.adjustAuthorization.${OP}`,
        'AUTHORIZATION_ADJUSTMENT',
        'CONFIRMED',
      ],
      [
        'payment_intent.amount_capturable_updated',
        object('payment_intent_requires_capture'),
        `fixora.v1.replaceAuthorization.${OP}`,
        'AUTHORIZATION_REPLACEMENT',
        'CONFIRMED',
      ],
      [
        'payment_intent.payment_failed',
        object('payment_intent_requires_action'),
        `fixora.v1.replaceAuthorization.${OP}`,
        'AUTHORIZATION_REPLACEMENT',
        'DECLINED',
      ],
      [
        'payment_intent.payment_failed',
        object('payment_intent_requires_action'),
        null,
        'AUTHORIZATION',
        'DECLINED',
      ],
      [
        'payment_intent.succeeded',
        object('payment_intent_captured'),
        `fixora.v1.capture.${OP}`,
        'CAPTURE',
        'CONFIRMED',
      ],
      [
        'payment_intent.canceled',
        object('payment_intent_requires_capture', { status: 'canceled' }),
        `fixora.v1.releaseAuthorization.${OP}`,
        'AUTHORIZATION_RELEASE',
        'CONFIRMED',
      ],
      ['refund.updated', object('refund_succeeded'), null, 'REFUND', 'CONFIRMED'],
      [
        'charge.dispute.created',
        { id: 'dp_Fx0000000001', amount: 14000, currency: 'usd', charge: 'ch_Fx0000000001' },
        null,
        'DISPUTE',
        'CONFIRMED',
      ],
      [
        'payout.paid',
        object('payout_pending', { status: 'paid' }),
        null,
        'PAYOUT_PAID',
        'CONFIRMED',
      ],
      // the dashboard's acts: unclear facts, which no rule can apply
      [
        'payment_intent.canceled',
        object('payment_intent_requires_capture', {
          status: 'canceled',
          cancellation_reason: null,
        }),
        null,
        'AUTHORIZATION',
        'UNKNOWN',
      ],
      [
        'payout.created',
        object('payout_pending', { amount: -11900, original_payout: 'po_Fx0000000002' }),
        null,
        'PAYOUT_RELEASE',
        'UNKNOWN',
      ],
      [
        'payout.paid',
        object('payout_pending', { amount: -11900, original_payout: 'po_Fx0000000002' }),
        null,
        'PAYOUT_PAID',
        'UNKNOWN',
      ],
    ];
    for (const [type, data, key, subject, outcome] of cases) {
      const delivered = await readPaymentWebhook(
        tx,
        await verified(event(type, { ...data, client_secret: 'pi_secret_of_the_hold' }, {}, key)),
        'stripe',
      );
      // G-COM-005-44: the key of a hold is not kept with its report
      expect(inspect(delivered, { depth: null, showHidden: true })).not.toContain('pi_secret_of');
      expect(delivered.eventId).toBe('evt_Fx0000000001');
      expect(delivered.fact, type).toMatchObject({
        subject,
        outcome,
        origin: { kind: 'PROVIDER_EVENT', source: 'payments.stripe', eventId: 'evt_Fx0000000001' },
      });
      expect(delivered.fact.providerReference?.startsWith(`${ACCOUNT}/`)).toBe(true);
      // P2-D3 (SC-3 item 6): the port reads the dispute's stage and disputed charge, and only there
      expect(delivered.fact.dispute, type).toEqual(
        subject === 'DISPUTE'
          ? { stage: 'OPENED', disputedReference: `${ACCOUNT}/ch_Fx0000000001` }
          : undefined,
      );
    }
  });
});
