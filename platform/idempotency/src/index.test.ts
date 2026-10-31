import { describe, expect, test } from 'vitest';

import * as entry from './index.js';

describe('the entry point', () => {
  test('exposes exactly the public contract; the statement stays internal', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'CONSUMER_NAME_PATTERN',
      'CONSUMER_OPERATION_PREFIX',
      'IDEMPOTENCY_TABLE',
      'MAX_CONSUMER_NAME_LENGTH',
      'consumeOnce',
      'consumerOperation',
      'isConsumerName',
    ]);
    expect(entry.IDEMPOTENCY_TABLE).toBe('platform.idempotency_records');
    expect(entry.CONSUMER_OPERATION_PREFIX).toBe('event-consumer:');
  });
});
