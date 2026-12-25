import { createOperationsTimeline } from '@fixora/domain-operations/application';
import { isConsumerName } from '@fixora/platform-idempotency';
import { EVENT_QUEUE_ROUTES, queuesFor } from '@fixora/platform-queues';
import { describe, expect, test } from 'vitest';

import { REMOTE_DELIVERIES } from './remote-deliveries.js';

/**
 * G-OPS-004-7. The fault was a route that took an event away from a consumer of this worker, and
 * nothing compared the two lists. These tests do.
 */
describe('the queue routes, this worker and the AI worker agree', () => {
  test('every queue but core-jobs that an event is routed to has exactly one delivery with a finished marker, and none is left over', () => {
    const routed = Object.entries(EVENT_QUEUE_ROUTES).flatMap(([type, queues]) =>
      queues.filter((queue) => queue !== 'core-jobs').map((queue) => `${queue}|${type}`),
    );
    expect(REMOTE_DELIVERIES.map((d) => `${d.queue}|${d.eventType}`).sort()).toEqual(routed.sort());
    const names = REMOTE_DELIVERIES.map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
    for (const delivery of REMOTE_DELIVERIES) {
      expect(isConsumerName(delivery.name)).toBe(true);
      expect(delivery.failureJobTypes.length).toBeGreaterThan(0);
    }
  });

  test('every event the Operations timeline reads reaches core-jobs, the queue this worker consumes', () => {
    const types = createOperationsTimeline().consumers.map((c) => c.eventType);
    expect(types).toContain('fixora.diagnosis_ai.diagnostic_case_submitted');
    expect(types).toContain('fixora.diagnosis_ai.media_uploaded');
    expect(types.filter((type) => !queuesFor(type).includes('core-jobs'))).toEqual([]);
  });
});
