import { describe, expect, test } from 'vitest';

import { commerceLogContext } from './log-context.js';

describe('the log context (FIX-COM-001 D-20)', () => {
  test('it holds the domain and the aggregate and nothing else', () => {
    const id = '0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11';
    expect(commerceLogContext('Payment', id)).toEqual({
      domain: 'commerce',
      aggregate_type: 'Payment',
      aggregate_id: id,
    });
    expect(() => commerceLogContext('Refund' as never, id)).toThrow(TypeError);
    expect(() => commerceLogContext('Payout', 'not-a-uuid')).toThrow(TypeError);
  });
});
