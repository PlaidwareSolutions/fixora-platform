import { describe, expect, test } from 'vitest';

import { serviceLogContext } from './log-context.js';

describe('the log context (FIX-SVC-001 D-20)', () => {
  test('it holds the domain and the aggregate and nothing else', () => {
    const id = '0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11';
    expect(serviceLogContext('WorkOrder', id)).toEqual({
      domain: 'service-execution',
      aggregate_type: 'WorkOrder',
      aggregate_id: id,
    });
    expect(() => serviceLogContext('Technician' as never, id)).toThrow(TypeError);
    expect(() => serviceLogContext('ScopeChange', 'not-a-uuid')).toThrow(TypeError);
  });
});
