import { describe, expect, test } from 'vitest';

import {
  DEFAULT_EVENT_QUEUE,
  EVENT_DISPATCH_JOB,
  EVENT_QUEUE_ROUTES,
  QUEUE_NAMES,
  isQueueName,
  queueFor,
  queuePrefix,
} from './topology.js';

describe('the queue topology', () => {
  test('names the four physical queues, none containing a colon, and routes every event to core-jobs until a route exists', () => {
    expect(QUEUE_NAMES).toEqual(['core-jobs', 'ai-media', 'notifications', 'payments']);
    for (const name of QUEUE_NAMES) expect(name).not.toContain(':');
    expect(Object.isFrozen(QUEUE_NAMES)).toBe(true);
    expect(isQueueName('core-jobs')).toBe(true);
    expect(isQueueName('bull')).toBe(false);
    // FIX-DIAG-009 D-6: exactly the two events the AI worker consumes, both to ai-media
    expect(EVENT_QUEUE_ROUTES).toEqual({
      'fixora.diagnosis_ai.media_uploaded': 'ai-media',
      'fixora.diagnosis_ai.diagnostic_case_submitted': 'ai-media',
    });
    expect(queueFor('fixora.diagnosis_ai.media_uploaded')).toBe('ai-media');
    expect(queueFor('fixora.diagnosis_ai.diagnostic_case_submitted')).toBe('ai-media');
    expect(queueFor('fixora.diagnosis_ai.media_processing_completed')).toBe('core-jobs');
    expect(Object.isFrozen(EVENT_QUEUE_ROUTES)).toBe(true);
    expect(DEFAULT_EVENT_QUEUE).toBe('core-jobs');
    expect(queueFor('fixora.customer_identity.consent_granted')).toBe('core-jobs');
    expect(() => queueFor('')).toThrow(TypeError);
    expect(EVENT_DISPATCH_JOB).toBe('event.dispatch');
  });

  test('the queue prefix is the queue purpose of the FIX-DATA-005 namespace', () => {
    expect(queuePrefix('staging')).toBe('fixora:staging:queue');
    expect(() => queuePrefix('test' as never)).toThrow(TypeError);
  });
});
