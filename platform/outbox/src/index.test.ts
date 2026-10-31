import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import * as testing from './testing.js';

describe('the entry points', () => {
  test('the root entry exposes exactly the public contract; the statements stay internal', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'OUTBOX_TABLE',
      'createOutbox',
      'readOutboxBacklog',
    ]);
    expect(entry.OUTBOX_TABLE).toBe('platform.outbox_events');
  });

  test('the testing entry exposes the recording transaction and its helper, and nothing of the root', () => {
    expect(Object.keys(testing).sort()).toEqual(['createRecordingTransaction', 'jsonParamText']);
    expect('createOutbox' in testing).toBe(false);
  });
});
