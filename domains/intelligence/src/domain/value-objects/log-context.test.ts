import { describe, expect, test } from 'vitest';

import { intelligenceLogContext } from './log-context.js';

describe('the log context (FIX-INT-001 D-18)', () => {
  test('it holds the domain and the aggregate and nothing else', () => {
    const id = '0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11';
    expect(intelligenceLogContext('ModelEvaluation', id)).toEqual({
      domain: 'intelligence',
      aggregate_type: 'ModelEvaluation',
      aggregate_id: id,
    });
    expect(() => intelligenceLogContext('Household' as never, id)).toThrow(TypeError);
    expect(() => intelligenceLogContext('Experiment', 'not-a-uuid')).toThrow(TypeError);
  });
});
