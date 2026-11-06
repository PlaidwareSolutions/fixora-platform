import { describe, expect, test } from 'vitest';

import { supplyLogContext } from './log-context.js';

describe('supplyLogContext (specification section 19)', () => {
  test('holds the domain and the aggregate only', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(supplyLogContext('Credential', id)).toEqual({
      domain: 'marketplace-supply',
      aggregate_type: 'Credential',
      aggregate_id: id,
    });
  });

  test('refuses an unknown aggregate and a malformed id', () => {
    expect(() => supplyLogContext('Licence' as never, 'x')).toThrow(TypeError);
    expect(() => supplyLogContext('Technician', 'x')).toThrow(TypeError);
  });
});
