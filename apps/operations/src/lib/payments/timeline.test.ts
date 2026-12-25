import { describe, expect, it } from 'vitest';

import { intent, item, payment, usd } from './fixtures';
import { paymentTimeline } from './timeline';

describe('what happened to a payment (FIX-OPSW-008 D-11)', () => {
  it('is in time order, and a request with no answer is only asked', () => {
    const texts = paymentTimeline(
      payment({ state: 'CAPTURE_PENDING', intents: [intent()], reconciliation_items: [item()] }),
    ).map((e) => e.text);
    expect(texts).toEqual([
      'The payment was created.',
      '$300.00 was held on the customer’s card.',
      'Fixora asked to charge the card $300.00.',
      'An item was opened: The customer’s bank opened a dispute.',
    ]);
    expect(texts.join(' ')).not.toMatch(/was charged|succe/i);
  });

  it('a refund is refunded only when the record says so; a dispute names who won', () => {
    const texts = paymentTimeline(
      payment({
        authorizations: [],
        capture: { id: 'c', amount: usd(30000), captured_at: '2026-12-20T11:00:00.000Z' },
        refunds: [
          {
            id: 'r1',
            payment_id: 'p',
            amount: usd(5000),
            status: 'REQUESTED',
            requested_at: '2026-12-20T12:00:00.000Z',
            completed_at: null,
          },
        ],
        disputes: [
          {
            id: 'd',
            amount: usd(30000),
            status: 'RESOLVED',
            outcome: 'WON',
            opened_at: '2026-12-20T13:00:00.000Z',
            resolved_at: '2026-12-20T14:00:00.000Z',
          },
        ],
      }),
    ).map((e) => e.text);
    expect(texts).toEqual([
      'The payment was created.',
      '$300.00 was charged.',
      'A refund of $50.00 was asked for.',
      'The customer’s bank opened a dispute of $300.00.',
      'The dispute ended: the customer lost, and the charge stands.',
    ]);
  });
});
