import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import * as testing from './testing.js';

describe('the entry points', () => {
  test('the root entry exposes exactly the public contract; the statements stay internal', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'DELIVERED_OUTBOX_RETENTION',
      // G-PLAT-EVT-REDELIVER-1: the redelivery errors, constants and record functions
      'EVENT_REDELIVERY_CONSUMER_UNKNOWN',
      'EVENT_REDELIVERY_ERRORS',
      'EVENT_REDELIVERY_EVENT_NOT_FOUND',
      'EVENT_REDELIVERY_EXPIRED',
      'EVENT_REDELIVERY_MARGIN_MS',
      'EVENT_REDELIVERY_NOT_FOUND',
      'EVENT_REDELIVERY_NOT_PUBLISHED',
      'EVENT_REDELIVERY_PENDING',
      'EVENT_REDELIVERY_REQUEST_INVALID',
      'EVENT_REDELIVERY_STATUSES',
      'EVENT_REDELIVERY_UNREADABLE',
      // G-PROD-006-2: the restart of a parked event
      'EVENT_RESTART_ERRORS',
      'EVENT_RESTART_EVENT_NOT_FOUND',
      'EVENT_RESTART_EXPIRED',
      'EVENT_RESTART_NOT_PARKED',
      'EVENT_RESTART_REQUEST_INVALID',
      'JOB_FAILURE_PAGE_LIMIT', // FIX-PLAT-009
      'OUTBOX_DISPATCH_JOB_TYPE',
      'OUTBOX_PUBLISH_TIMEOUT',
      'OUTBOX_TABLE',
      'RECORDED_EVENT_TYPES_LIMIT', // FIX-INT-004 D-6
      'RESOLVED_JOB_FAILURE_RETENTION',
      'backoffDelayMs',
      'claimDueEvents',
      'completeEventRedelivery',
      'createOutbox',
      'createOutboxDispatcher',
      'dispatchSettingsFrom',
      'failureCode',
      'isJobFailureOpenWith', // G-PROD-004-1
      'isPastRedeliveryDeadline',
      'isRedeliveryConsumerName',
      'listJobFailurePage', // FIX-PLAT-009: the staff read
      'markPublished',
      'outboxDispatchSection',
      'parkEvent',
      'readDispatchFailures',
      'readEventRedelivery',
      'readEverParked', // G-PROD-006-2
      'readMatchingEvent',
      'readNewestRecordedEventOfTypes', // FIX-INT-004 D-6: the replay read
      'readOpenJobFailureKeys',
      'readOpenJobFailures',
      'readOutboxBacklog',
      'readOutboxHealth',
      'readPendingEventRedeliveries',
      'readPublishedEvent',
      'readRecordedEventsOfTypes', // FIX-INT-004 D-6
      'readWatchedEvents',
      'recordDispatchFailure',
      'recordJobFailure',
      'redeliveryAnchor',
      'redeliveryDeadline',
      'renewOpenJobFailure',
      'requestEventRedelivery',
      'resolveJobFailure',
      'resolveOtherJobFailures', // G-COM-005-55
      'resolveQuietJobFailure', // G-PROD-006-5
      'restartParkedEvent', // G-PROD-006-2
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
