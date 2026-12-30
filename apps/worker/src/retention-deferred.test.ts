import type * as Retention from '@fixora/platform-retention';
import { describe, expect, test, vi } from 'vitest';

// imported here, not in the test: loading the whole worker is slow on a busy machine and is no part of what the
// test measures. The mock below is hoisted above these imports, so they read the changed registry
import { DEFAULT_WORKER_RETENTION } from './bootstrap.js';
import { assertWorkerRetention } from './retention.js';

/**
 * The requirement's Ops Fallback (FIX-DATA-007): stopping expiry for a class is a reviewed registry
 * change marking it deferred with a reason. This file makes exactly that change to
 * `http-idempotency-key` and nothing else: the worker must still start, and bind only the classes
 * that stay active, so the deferred class is never run.
 */
vi.mock('@fixora/platform-retention', async (importOriginal) => {
  const actual = await importOriginal<typeof Retention>();
  const registry: Retention.RetentionRegistry = Object.freeze(
    actual.RETENTION_CLASSES.map((entry) =>
      entry.id === 'http-idempotency-key'
        ? Object.freeze({
            id: entry.id,
            owner: entry.owner,
            table: entry.table,
            classification: entry.classification,
            description: entry.description,
            status: 'deferred' as const,
            reason: 'Expiry of HTTP keys stopped by a reviewed registry change (unit test).',
            blockedBy: 'the unit test that simulates the Ops Fallback',
          })
        : entry,
    ),
  );
  return {
    ...actual,
    RETENTION_CLASSES: registry,
    activeRetentionClasses: (list: Retention.RetentionRegistry = registry) =>
      actual.activeRetentionClasses(list),
    activeRetentionClass: (id: string, list: Retention.RetentionRegistry = registry) =>
      actual.activeRetentionClass(id, list),
  };
});

describe('fixora-worker with http-idempotency-key deferred (FIX-DATA-007 Ops Fallback)', () => {
  test('the start-up check passes and only the classes still active are bound', () => {
    expect(() => {
      assertWorkerRetention(DEFAULT_WORKER_RETENTION, 12);
    }).not.toThrow();
    expect(Object.keys(DEFAULT_WORKER_RETENTION.bindings).sort()).toEqual([
      'commerce-aggregate-operation', // FIX-COM-004 Part 4
      'consumer-dedupe-marker',
      'delivered-outbox-event',
      'ecosystem-aggregate-operation', // FIX-ECO-002 D-16
      'engagement-aggregate-operation', // FIX-ENG-004 D-13
      'fulfillment-aggregate-operation',
      'growth-aggregate-operation', // FIX-GROW-004 D-14
      'identity-privacy-export',
      'resolved-job-failure',
      'service-aggregate-operation', // FIX-SVC-004 D-12
      'supply-aggregate-operation',
      'webhook-receipt-marker', // G-COM-006-2
    ]);
  });
});
