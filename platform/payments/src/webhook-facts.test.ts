import { money } from '@fixora/money';
import { isAppError } from '@fixora/platform-errors';
import type { VerifiedWebhook } from '@fixora/platform-webhooks';
import { describe, expect, test } from 'vitest';

import { isPaymentProviderFact } from './facts.js';
import { paymentWebhookData } from './testing.js';
import { readPaymentWebhook } from './webhook-facts.js';

/** FIX-COM-006 plan D-6 and D-9: a verified payment webhook becomes a minted fact, or is refused. */
const AT = new Date('2026-11-25T10:00:00.000Z');
const event = (payload: unknown, eventId = 'evt_1'): VerifiedWebhook => ({
  eventId,
  eventType: 'charge.captured',
  payload: payload as VerifiedWebhook['payload'],
});
const code = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return isAppError(error) ? error.code : 'not-an-app-error';
  }
  return undefined;
};

describe('readPaymentWebhook', () => {
  test('a normalised confirmed capture becomes a minted fact with the provider time and its origin', () => {
    const data = paymentWebhookData({
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: money(12_550n, 'USD'),
      occurredAt: AT,
    });
    const { eventId, fact } = readPaymentWebhook(event(data), 'acme');
    expect(eventId).toBe('evt_1');
    expect(isPaymentProviderFact(fact)).toBe(true);
    expect(fact).toMatchObject({
      subject: 'CAPTURE',
      outcome: 'CONFIRMED',
      providerReference: 'ch_1',
      amount: money(12_550n, 'USD'),
      askedAmount: null,
      origin: { kind: 'PROVIDER_EVENT', source: 'payments.acme', eventId: 'evt_1' },
    });
    expect(fact.occurredAt).toEqual(AT);
  });

  test('a confirmed payload without the amount is ambiguous: an UNKNOWN fact, not a refusal', () => {
    const { fact } = readPaymentWebhook(
      event(
        paymentWebhookData({
          subject: 'PAYOUT_PAID',
          outcome: 'CONFIRMED',
          providerReference: 'po_1',
          occurredAt: AT,
        }),
      ),
      'acme',
    );
    expect(fact.outcome).toBe('UNKNOWN');
    expect(fact.occurredAt).toEqual(AT);
  });

  test('a declined payload needs no amount', () => {
    const { fact } = readPaymentWebhook(
      event(paymentWebhookData({ subject: 'AUTHORIZATION', outcome: 'DECLINED', occurredAt: AT })),
      'acme',
    );
    expect(fact.outcome).toBe('DECLINED');
  });

  test('a malformed payload is WEBHOOK_PAYLOAD_INVALID', () => {
    const good = paymentWebhookData({
      subject: 'REFUND',
      outcome: 'CONFIRMED',
      amount: money(1n, 'USD'),
      occurredAt: AT,
    });
    for (const payload of [
      null,
      [],
      { ...good, subject: 'CHARGE' },
      { ...good, outcome: 'SUCCEEDED' },
      { ...good, outcome: 'UNKNOWN' },
      { ...good, amount: 1 },
      { ...good, amount: { amount_minor: 1.5, currency: 'USD' } },
      { ...good, amount: { amount_minor: 1, currency: 'EUR' } },
      { ...good, occurred_at: 'yesterday' },
      { ...good, occurred_at: null },
      { ...good, provider_reference: 'has space' },
    ]) {
      expect(code(() => readPaymentWebhook(event(payload), 'acme'))).toBe(
        'WEBHOOK_PAYLOAD_INVALID',
      );
    }
    expect(code(() => readPaymentWebhook(event(good, ''), 'acme'))).toBe('WEBHOOK_PAYLOAD_INVALID');
    expect(() => readPaymentWebhook(event(good), 'Acme')).toThrow(TypeError);
  });
});
