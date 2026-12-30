import { describe, expect, test } from 'vitest';

import {
  acknowledgedOnlyPayload,
  acknowledgedOnlyReason,
  payeeChangedPayload,
  payeeChangedReference,
} from './acknowledged.js';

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

describe('payee-changed webhook payloads (G-COM-002-7)', () => {
  test('carry the account only, and nothing else reads as one', () => {
    const payload = payeeChangedPayload('acct_1');
    expect(payload).toEqual({ payee_changed: 'acct_1' });
    expect(payeeChangedReference(payload)).toBe('acct_1');
    expect(acknowledgedOnlyReason(payload)).toBeNull();
    for (const other of [
      null,
      'acct_1',
      {},
      { payee_changed: '' },
      { payee_changed: 1 },
      { payee_changed: 'acct_1', status: 'ACTIVE' },
      acknowledgedOnlyPayload('REFUND_PENDING'),
    ]) {
      expect(payeeChangedReference(other)).toBeNull();
    }
    expect(() => payeeChangedPayload('')).toThrow(TypeError);
  });
});
