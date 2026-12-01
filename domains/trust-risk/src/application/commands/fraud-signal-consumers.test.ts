import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import {
  PAYMENT_AUTHORIZATION_FAILED_CONSUMER,
  PAYMENT_CAPTURED_CONSUMER,
  PAYMENT_CAPTURE_FAILED_CONSUMER,
  createFraudSignalConsumers,
} from './fraud-signal-consumers.js';
import type { PaymentFactInput, RiskSignalEvaluation } from './risk-signal-evaluation.js';

/*
 * FIX-RISK-011 decisions D-6 and D-7: the three consumers read exactly two payload fields and the
 * envelope's id and instant, pass one fact of their kind to RiskSignalEvaluation, and refuse a value
 * that reached them malformed with a TypeError before the evaluation is called (nothing written).
 */

const TX = {
  query: () => Promise.reject(new Error('no statement expected')),
} as unknown as Transaction;

function recording(recorded = true): {
  evaluation: RiskSignalEvaluation;
  calls: PaymentFactInput[];
} {
  const calls: PaymentFactInput[] = [];
  return {
    calls,
    evaluation: {
      evaluate: (_tx, input) => {
        calls.push(input);
        return Promise.resolve({ recorded, signals: [] });
      },
    },
  };
}

function envelope(eventType: string, payload: Record<string, unknown>): EventEnvelope {
  return {
    event_id: randomUUID().toUpperCase(),
    event_type: eventType,
    event_version: 1,
    aggregate_type: 'Payment',
    aggregate_id: randomUUID(),
    occurred_at: '2026-12-01T10:00:00.000Z',
    recorded_at: '2026-12-01T10:00:00.010Z',
    actor_type: 'system',
    actor_id: randomUUID(),
    market_id: null,
    correlation_id: randomUUID(),
    causation_id: null,
    payload,
    metadata: { producer: 'commerce', schema: `${eventType}.v1` },
  };
}

const CASES = [
  [
    PAYMENT_AUTHORIZATION_FAILED_CONSUMER,
    'fixora.commerce.payment_authorization_failed',
    'AUTHORIZATION_FAILED',
  ],
  [PAYMENT_CAPTURE_FAILED_CONSUMER, 'fixora.commerce.payment_capture_failed', 'CAPTURE_DECLINED'],
  [PAYMENT_CAPTURED_CONSUMER, 'fixora.commerce.payment_captured', 'CAPTURED'],
] as const;

describe('FIX-RISK-011 the Commerce payment consumers', () => {
  test('three consumers, named, typed and versioned as registered, in the worker order', () => {
    const consumers = createFraudSignalConsumers(recording().evaluation);
    expect(consumers.map((c) => [c.name, c.eventType, c.versions])).toEqual(
      CASES.map(([name, type]) => [name, type, [1]]),
    );
    expect(() => createFraudSignalConsumers(undefined as never)).toThrow(TypeError);
  });

  test.each(CASES)(
    '%s passes one %s fact of its kind, lower-cased, reading two payload fields',
    async (name, type, kind) => {
      const { evaluation, calls } = recording();
      const consumer = createFraudSignalConsumers(evaluation).find((c) => c.name === name);
      const workOrderId = randomUUID().toUpperCase();
      const paymentId = randomUUID().toUpperCase();
      const event = envelope(type, {
        work_order_id: workOrderId,
        payment_id: paymentId,
        // what the consumer must not read: an amount, an item, a state
        amount: { amount_minor: 4200, currency: 'USD' },
        reconciliation_item_id: randomUUID(),
        payment_capture_id: randomUUID(),
        payment_state: 'SENTINEL_STATE',
      });
      expect(await consumer?.handle(TX, event)).toBe('applied');
      expect(calls).toEqual([
        {
          kind,
          workOrderId: workOrderId.toLowerCase(),
          paymentId: paymentId.toLowerCase(),
          sourceEventId: event.event_id.toLowerCase(),
          occurredAt: new Date('2026-12-01T10:00:00.000Z'),
        },
      ]);
      // the exact `toEqual` above already proves the amount is not read; only markers that cannot
      // occur in a hex uuid are searched for (a number such as 4200 can, and made this flaky)
      expect(JSON.stringify(calls)).not.toMatch(/SENTINEL_STATE|USD/);
    },
  );

  test('a fact recorded before is skipped', async () => {
    const { evaluation } = recording(false);
    const [consumer] = createFraudSignalConsumers(evaluation);
    const event = envelope(CASES[0][1], { work_order_id: randomUUID(), payment_id: randomUUID() });
    expect(await consumer?.handle(TX, event)).toBe('skipped');
  });

  test.each([
    ['no work order', { payment_id: randomUUID() }, {}],
    ['a work order that is not a uuid', { work_order_id: 'wo-1', payment_id: randomUUID() }, {}],
    ['no payment', { work_order_id: randomUUID() }, {}],
    ['a payment that is not a uuid', { work_order_id: randomUUID(), payment_id: 7 }, {}],
    [
      'an event id that is not a uuid',
      { work_order_id: randomUUID(), payment_id: randomUUID() },
      { event_id: 'evt-1' },
    ],
    [
      'an unreadable instant',
      { work_order_id: randomUUID(), payment_id: randomUUID() },
      { occurred_at: 'yesterday' },
    ],
  ])(
    'fails closed on %s: a TypeError before the evaluation runs',
    async (_name, payload, change) => {
      for (const [name, type] of CASES) {
        const { evaluation, calls } = recording();
        const consumer = createFraudSignalConsumers(evaluation).find((c) => c.name === name);
        const event = { ...envelope(type, payload), ...change } as EventEnvelope;
        await expect(consumer?.handle(TX, event)).rejects.toThrow(TypeError);
        expect(calls).toEqual([]);
      }
    },
  );
});
