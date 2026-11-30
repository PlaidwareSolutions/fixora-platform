import { describe, expect, test } from 'vitest';

import { operationsLogContext } from './log-context.js';

describe('the log context (FIX-OPS-001 D-19)', () => {
  test('it holds the domain and the aggregate and nothing else', () => {
    const id = '0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11';
    expect(operationsLogContext('OpsCase', id)).toEqual({
      domain: 'operations',
      aggregate_type: 'OpsCase',
      aggregate_id: id,
    });
    expect(() => operationsLogContext('InternalNote' as never, id)).toThrow(TypeError);
    expect(() => operationsLogContext('ManualAction', 'not-a-uuid')).toThrow(TypeError);
  });
});
