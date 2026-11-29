import { describe, expect, test } from 'vitest';

import {
  type DeliveryOutcome,
  countsAsAttempt,
  deliveryStateAfter,
  isDelivered,
  outcomeOfStatus,
} from './outcomes.js';
import { OUTBOUND_DELIVERY_SETTINGS, assertDeliverySettings, retryHorizonMs } from './settings.js';

/** FIX-ECO-006 plan D-8, D-12; amendment A-2: outcomes onto the WebhookDelivery states. */
const settings = OUTBOUND_DELIVERY_SETTINGS;

describe('deliveryStateAfter', () => {
  test('a pre-send refusal ends FAILED_FINAL (from PENDING, never through SENT) and is not an attempt', () => {
    for (const reason of [
      'DESTINATION_REFUSED',
      'NOT_DELIVERABLE',
      'SECRET_UNAVAILABLE',
    ] as const) {
      const outcome: DeliveryOutcome = { kind: 'REFUSED_BEFORE_SEND', reason };
      expect(deliveryStateAfter(outcome, 0, settings)).toBe('FAILED_FINAL');
      expect(countsAsAttempt(outcome)).toBe(false);
    }
  });

  test('only ACKNOWLEDGED is delivered; ambiguous and not-delivered retry until the last attempt', () => {
    const ambiguous: DeliveryOutcome = { kind: 'AMBIGUOUS', reason: 'TIMEOUT' };
    const notDelivered: DeliveryOutcome = { kind: 'NOT_DELIVERED', reason: 'CONNECT_FAILED' };
    expect(deliveryStateAfter({ kind: 'ACKNOWLEDGED', status: 200 }, 1, settings)).toBe(
      'ACKNOWLEDGED',
    );
    for (const outcome of [ambiguous, notDelivered]) {
      expect(isDelivered(outcome)).toBe(false);
      expect(countsAsAttempt(outcome)).toBe(true);
      expect(deliveryStateAfter(outcome, settings.maxAttempts - 1, settings)).toBe('RETRYING');
      expect(deliveryStateAfter(outcome, settings.maxAttempts, settings)).toBe('FAILED_FINAL');
    }
    expect(
      deliveryStateAfter({ kind: 'REJECTED', reason: 'STATUS', status: 400 }, 1, settings),
    ).toBe('FAILED_FINAL');
  });
});

describe('outcomeOfStatus', () => {
  test('classifies every status class', () => {
    expect(outcomeOfStatus(204, false)).toEqual({ kind: 'ACKNOWLEDGED', status: 204 });
    expect(outcomeOfStatus(200, true)).toEqual({ kind: 'AMBIGUOUS', reason: 'INVALID_ANSWER' });
    expect(outcomeOfStatus(302, false)).toEqual({
      kind: 'REJECTED',
      reason: 'REDIRECT',
      status: 302,
    });
    expect(outcomeOfStatus(503, false)).toEqual({
      kind: 'NOT_DELIVERED',
      reason: 'RETRYABLE_STATUS',
      status: 503,
    });
    expect(outcomeOfStatus(422, false)).toEqual({
      kind: 'REJECTED',
      reason: 'STATUS',
      status: 422,
    });
    expect(outcomeOfStatus(101, false)).toEqual({ kind: 'AMBIGUOUS', reason: 'INVALID_ANSWER' });
    expect(outcomeOfStatus(0, false)).toEqual({ kind: 'AMBIGUOUS', reason: 'INVALID_ANSWER' });
  });
});

describe('the named settings (OD-W10-09 A)', () => {
  test('are the plan values', () => {
    expect(settings).toEqual({
      timeoutMs: 10_000,
      maxAttempts: 6,
      backoffMs: [60_000, 300_000, 1_800_000, 7_200_000, 21_600_000],
      maxRequestBytes: 262_144,
      maxResponseBytes: 65_536,
    });
    expect(retryHorizonMs(settings)).toBe(30_960_000);
    expect(Object.isFrozen(settings) && Object.isFrozen(settings.backoffMs)).toBe(true);
  });

  test('inconsistent settings are refused', () => {
    expect(() => {
      assertDeliverySettings({ ...settings, backoffMs: [1] });
    }).toThrow(TypeError);
    expect(() => {
      assertDeliverySettings({ ...settings, timeoutMs: 0 });
    }).toThrow(TypeError);
  });
});
