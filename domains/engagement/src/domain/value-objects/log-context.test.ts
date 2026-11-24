import { describe, expect, test } from 'vitest';

import { engagementLogContext } from './log-context.js';

describe('the log context (FIX-ENG-001 D-19)', () => {
  test('it holds the domain and the aggregate and nothing else', () => {
    const id = '0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11';
    expect(engagementLogContext('Notification', id)).toEqual({
      domain: 'engagement',
      aggregate_type: 'Notification',
      aggregate_id: id,
    });
    expect(() => engagementLogContext('Conversation' as never, id)).toThrow(TypeError);
    expect(() => engagementLogContext('Review', 'not-a-uuid')).toThrow(TypeError);
  });
});
