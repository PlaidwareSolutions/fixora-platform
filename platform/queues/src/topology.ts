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
 * Where an event type is published (FIX-EVT-003, decision D5). Empty in Wave 0: every event goes to
 * `core-jobs`; the first requirement that needs another queue for an event type adds its entry here.
 */
export const EVENT_QUEUE_ROUTES: Readonly<Record<string, QueueName>> = Object.freeze({});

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
