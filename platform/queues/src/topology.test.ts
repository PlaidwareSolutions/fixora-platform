import { describe, expect, test } from 'vitest';

import {
  DEFAULT_EVENT_QUEUE,
  EVENT_DISPATCH_JOB,
  EVENT_QUEUE_ROUTES,
  QUEUE_NAMES,
  isQueueName,
  queuePrefix,
  queuesFor,
} from './topology.js';

describe('the queue topology', () => {
  test('names the four physical queues, none containing a colon, and routes every event to core-jobs until a route exists', () => {
    expect(QUEUE_NAMES).toEqual(['core-jobs', 'ai-media', 'notifications', 'payments']);
    for (const name of QUEUE_NAMES) expect(name).not.toContain(':');
    expect(Object.isFrozen(QUEUE_NAMES)).toBe(true);
    expect(isQueueName('core-jobs')).toBe(true);
    expect(isQueueName('bull')).toBe(false);
    // FIX-DIAG-009 D-6, corrected by G-OPS-004-7: exactly the two events the AI worker consumes, and
    // both also stay on core-jobs, where the timeline reads them
    expect(EVENT_QUEUE_ROUTES).toEqual({
      'fixora.diagnosis_ai.media_uploaded': ['core-jobs', 'ai-media'],
      'fixora.diagnosis_ai.diagnostic_case_submitted': ['core-jobs', 'ai-media'],
    });
    expect(queuesFor('fixora.diagnosis_ai.media_uploaded')).toEqual(['core-jobs', 'ai-media']);
    expect(queuesFor('fixora.diagnosis_ai.media_processing_completed')).toEqual(['core-jobs']);
    expect(Object.isFrozen(EVENT_QUEUE_ROUTES)).toBe(true);
    for (const route of Object.values(EVENT_QUEUE_ROUTES))
      expect(Object.isFrozen(route)).toBe(true);
    expect(DEFAULT_EVENT_QUEUE).toBe('core-jobs');
    expect(queuesFor('fixora.customer_identity.consent_granted')).toEqual(['core-jobs']);
    expect(() => queuesFor('')).toThrow(TypeError);
    expect(EVENT_DISPATCH_JOB).toBe('event.dispatch');
  });

  test('the queue prefix is the queue purpose of the FIX-DATA-005 namespace', () => {
    expect(queuePrefix('staging')).toBe('fixora:staging:queue');
    expect(() => queuePrefix('test' as never)).toThrow(TypeError);
  });
});
