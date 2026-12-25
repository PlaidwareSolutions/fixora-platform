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
 * The queues an event type is published to (FIX-EVT-003, decision D5). Every event goes to `core-jobs`
 * alone unless it has an entry here. The two Diagnosis events go to **both** `core-jobs`, where the
 * main worker's consumers read them (the Operations timeline), and `ai-media`, where the AI worker
 * does its work (FIX-DIAG-009 plan D-6, corrected by G-OPS-004-7: they went to `ai-media` alone, so
 * the timeline never got them). Each queue holds a job of its own under the event id, and the
 * redispatch sweep judges each one alone. While the AI worker's processing is off its jobs wait in
 * `ai-media`, and are processed once it is switched on.
 */
export const EVENT_QUEUE_ROUTES: Readonly<Record<string, readonly QueueName[]>> = Object.freeze({
  'fixora.diagnosis_ai.media_uploaded': Object.freeze(['core-jobs', 'ai-media'] as const),
  'fixora.diagnosis_ai.diagnostic_case_submitted': Object.freeze([
    'core-jobs',
    'ai-media',
  ] as const),
});

export const DEFAULT_EVENT_QUEUE: QueueName = 'core-jobs';

const DEFAULT_ROUTE: readonly QueueName[] = Object.freeze([DEFAULT_EVENT_QUEUE]);

/** Every queue an event type is published to; never empty. */
export function queuesFor(eventType: string): readonly QueueName[] {
  if (typeof eventType !== 'string' || eventType === '') {
    throw new TypeError('queuesFor: eventType must be a non-empty string');
  }
  const route: readonly QueueName[] | undefined = Object.hasOwn(EVENT_QUEUE_ROUTES, eventType)
    ? EVENT_QUEUE_ROUTES[eventType]
    : undefined;
  return route ?? DEFAULT_ROUTE;
}

/** `fixora:{environment}:queue`: the BullMQ prefix, so queue keys sit in the FIX-DATA-005 namespace. */
export function queuePrefix(environment: AppEnvironment): string {
  return redisKeyPrefix(environment, 'queue');
}
