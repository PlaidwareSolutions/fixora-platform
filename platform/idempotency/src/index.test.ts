import { describe, expect, test } from 'vitest';

import * as entry from './index.js';

describe('the entry point', () => {
  test('exposes exactly the public contract; the statements stay internal', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'CONSUMER_MARKER_RETENTION',
      'CONSUMER_MARKER_WINDOW', // G-PLAT-EVT-REDELIVER-1 D-6
      'CONSUMER_NAME_PATTERN',
      'CONSUMER_OPERATION_PREFIX',
      'EVENT_CONSUMER_FOLLOW_UP_FAILED', // G-PROD-004-1
      'HTTP_IDEMPOTENCY_RETENTION',
      'HTTP_OPERATION_PREFIX',
      'IDEMPOTENCY_ERRORS',
      'IDEMPOTENCY_KEY_HEADER',
      'IDEMPOTENCY_KEY_INVALID',
      'IDEMPOTENCY_KEY_PATTERN',
      'IDEMPOTENCY_KEY_REQUIRED',
      'IDEMPOTENCY_KEY_REUSED',
      'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      'IDEMPOTENCY_TABLE',
      'MAX_CONSUMER_NAME_LENGTH',
      'MAX_LEASE_MS', // FIX-DIAG-013
      'MAX_WEBHOOK_SOURCE_LENGTH',
      'WEBHOOK_OPERATION_PREFIX',
      'WEBHOOK_RECEIPT_RETENTION', // G-COM-006-2
      'WEBHOOK_RECEIPT_WINDOW', // G-PROD-006-5
      'actorScope',
      'canonicalJson',
      'consumeOnce',
      'consumerOperation',
      'defineEventConsumer',
      'deliverEvent', // G-PROD-004-1
      'fileAround', // G-PROD-004-1
      'forgetHttpRecordsOf',
      'httpOperation',
      'isConsumerName',
      'isEventProcessed',
      'isIdempotencyKey',
      'isWebhookSource',
      'readLastWebhookReceipt', // G-PROD-006-5
      'readProcessedEvents',
      'receiveOnce',
      'requestFingerprint',
      'requireIdempotencyKey',
      'runExclusive', // FIX-DIAG-013
      'runIdempotent',
      'webhookOperation',
    ]);
    expect(entry.HTTP_OPERATION_PREFIX).toBe('http:');
    expect(entry.IDEMPOTENCY_TABLE).toBe('platform.idempotency_records');
    expect(entry.CONSUMER_OPERATION_PREFIX).toBe('event-consumer:');
    expect(entry.WEBHOOK_OPERATION_PREFIX).toBe('webhook:');
  });
});
