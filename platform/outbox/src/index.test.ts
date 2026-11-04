import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import * as testing from './testing.js';

describe('the entry points', () => {
  test('the root entry exposes exactly the public contract; the statements stay internal', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'DELIVERED_OUTBOX_RETENTION',
      'OUTBOX_DISPATCH_JOB_TYPE',
      'OUTBOX_PUBLISH_TIMEOUT',
      'OUTBOX_TABLE',
      'RESOLVED_JOB_FAILURE_RETENTION',
      'backoffDelayMs',
      'claimDueEvents',
      'createOutbox',
      'createOutboxDispatcher',
      'dispatchSettingsFrom',
      'failureCode',
      'markPublished',
      'outboxDispatchSection',
      'parkEvent',
      'readDispatchFailures',
      'readOpenJobFailureKeys',
      'readOpenJobFailures',
      'readOutboxBacklog',
      'readOutboxHealth',
      'readWatchedEvents',
      'recordDispatchFailure',
      'recordJobFailure',
      'resolveJobFailure',
      'retryParked',
      'settleRedispatch',
      'withPublishTimeout',
    ]);
    expect(entry.OUTBOX_TABLE).toBe('platform.outbox_events');
  });

  test('the testing entry exposes the recording transaction, its helper, the memory publisher and the row read-back, and nothing of the root', () => {
    expect(Object.keys(testing).sort()).toEqual([
      'createMemoryEventPublisher',
      'createRecordingTransaction',
      'jsonParamText',
      'readOutboxEvents', // FIX-RISK-004: a producer suite's read-back
    ]);
    expect('createOutbox' in testing).toBe(false);
  });
});
