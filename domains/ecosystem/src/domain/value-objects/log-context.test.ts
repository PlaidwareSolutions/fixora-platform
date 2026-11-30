import { describe, expect, test } from 'vitest';

import { ecosystemLogContext } from './log-context.js';

describe('the log context (FIX-ECO-001 D-19)', () => {
  test('it holds the domain and the aggregate and nothing else', () => {
    const id = '0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11';
    expect(ecosystemLogContext('Integration', id)).toEqual({
      domain: 'ecosystem',
      aggregate_type: 'Integration',
      aggregate_id: id,
    });
    expect(() => ecosystemLogContext('Household' as never, id)).toThrow(TypeError);
    expect(() => ecosystemLogContext('Partner', 'not-a-uuid')).toThrow(TypeError);
  });
});
