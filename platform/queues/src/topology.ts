import type { AppEnvironment } from '@fixora/platform-config';

import { redisKeyPrefix } from './keys.js';

/** The four physical queues of Initial Deployment Specification section 16; a name never contains `:`. */
export const QUEUE_NAMES = Object.freeze([
  'core-jobs',
  'ai-media',
  'notifications',
  'payments',
] as const);

export type QueueName = (typeof QUEUE_NAMES)[number];

export function isQueueName(value: unknown): value is QueueName {
  return typeof value === 'string' && (QUEUE_NAMES as readonly string[]).includes(value);
}

/** The job name of a dispatched canonical event; its data is the validated envelope, its id the event id. */
export const EVENT_DISPATCH_JOB = 'event.dispatch';

/**
 * Where an event type is published (FIX-EVT-003, decision D5). Every event goes to `core-jobs` unless
 * it has an entry here. FIX-DIAG-009 (plan D-6; FIX-DIAG-006 D-14, FIX-DIAG-007 D-13): the two
 * Diagnosis events the AI worker consumes go to `ai-media`; no `core-jobs` consumer reads either.
 * While the AI worker's processing is off they wait there, and are processed once it is switched on.
 */
export const EVENT_QUEUE_ROUTES: Readonly<Record<string, QueueName>> = Object.freeze({
  'fixora.diagnosis_ai.media_uploaded': 'ai-media',
  'fixora.diagnosis_ai.diagnostic_case_submitted': 'ai-media',
});

export const DEFAULT_EVENT_QUEUE: QueueName = 'core-jobs';

export function queueFor(eventType: string): QueueName {
  if (typeof eventType !== 'string' || eventType === '') {
    throw new TypeError('queueFor: eventType must be a non-empty string');
  }
  const route: QueueName | undefined = Object.hasOwn(EVENT_QUEUE_ROUTES, eventType)
    ? EVENT_QUEUE_ROUTES[eventType]
    : undefined;
  return route ?? DEFAULT_EVENT_QUEUE;
}

/** `fixora:{environment}:queue`: the BullMQ prefix, so queue keys sit in the FIX-DATA-005 namespace. */
export function queuePrefix(environment: AppEnvironment): string {
  return redisKeyPrefix(environment, 'queue');
}
