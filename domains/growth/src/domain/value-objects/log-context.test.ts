import { describe, expect, test } from 'vitest';

import { growthLogContext } from './log-context.js';

describe('the log context (FIX-GROW-001 D-19)', () => {
  test('it holds the domain and the aggregate and nothing else', () => {
    const id = '0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11';
    expect(growthLogContext('Campaign', id)).toEqual({
      domain: 'growth',
      aggregate_type: 'Campaign',
      aggregate_id: id,
    });
    expect(() => growthLogContext('Household' as never, id)).toThrow(TypeError);
    expect(() => growthLogContext('CampaignRun', 'not-a-uuid')).toThrow(TypeError);
  });
});
