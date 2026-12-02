import { describe, expect, test } from 'vitest';

import { acknowledgedOnlyPayload, acknowledgedOnlyReason } from './acknowledged.js';

describe('acknowledged-only webhook payloads (G-COM-006-3)', () => {
  test('round-trips a reason, and reads nothing else as one', () => {
    expect(acknowledgedOnlyReason(acknowledgedOnlyPayload('REFUND_PENDING'))).toBe(
      'REFUND_PENDING',
    );
    for (const payload of [
      null,
      'REFUND_PENDING',
      {},
      { acknowledged_only: 'refund pending' },
      { acknowledged_only: 'REFUND_PENDING', subject: 'REFUND' },
      { subject: 'REFUND', outcome: 'CONFIRMED' },
    ]) {
      expect(acknowledgedOnlyReason(payload)).toBeNull();
    }
    expect(() => acknowledgedOnlyPayload('pending')).toThrow(TypeError);
  });
});
