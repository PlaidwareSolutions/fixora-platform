import { describe, expect, test } from 'vitest';

import { fulfillmentLogContext } from './log-context.js';

describe('the log context (FIX-FUL-001 D-20)', () => {
  test('it holds the domain and the aggregate and nothing else', () => {
    const id = '0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11';
    expect(fulfillmentLogContext('Assignment', id)).toEqual({
      domain: 'marketplace-fulfillment',
      aggregate_type: 'Assignment',
      aggregate_id: id,
    });
    expect(() => fulfillmentLogContext('Technician' as never, id)).toThrow(TypeError);
    expect(() => fulfillmentLogContext('Assignment', 'not-a-uuid')).toThrow(TypeError);
  });
});
