import { type SectionValues, defineSection, field } from '@fixora/platform-config';

import type { DispatchSettings } from './dispatcher.js';

const OWNER = 'FIX-EVT-003';

/**
 * The `outbox` configuration category (FIX-EVT-003, decision D4): the six operational settings of
 * the dispatcher, each required with no default, composed by `fixora-worker` only. None is a
 * founder, legal or commercial threshold; each environment states its own values.
 */
export const outboxDispatchSection = defineSection('outbox', {
  OUTBOX_DISPATCH_POLL_INTERVAL_MS: field.integer({
    min: 100,
    description: 'How often the dispatcher looks for due outbox rows, in milliseconds',
    owner: OWNER,
  }),
  OUTBOX_DISPATCH_BATCH_SIZE: field.integer({
    min: 1,
    max: 1000,
    description: 'How many due rows one tick claims and publishes',
    owner: OWNER,
  }),
  OUTBOX_DISPATCH_MAX_ATTEMPTS: field.integer({
    min: 1,
    max: 1_000_000,
    description:
      'Failed attempts after which a row is parked and recorded in platform.job_failures',
    owner: OWNER,
  }),
  OUTBOX_DISPATCH_BACKOFF_BASE_MS: field.integer({
    min: 100,
    description:
      'Delay before the retry after the first failure, in milliseconds; doubles per attempt',
    owner: OWNER,
  }),
  OUTBOX_DISPATCH_BACKOFF_MAX_MS: field.integer({
    min: 100,
    description: 'Upper bound of the retry delay, in milliseconds; not below the base',
    owner: OWNER,
  }),
  OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS: field.integer({
    min: 100,
    description:
      'Upper bound on one publish to the queue, in milliseconds; a slower publish is recorded as a failure',
    owner: OWNER,
  }),
});

export type OutboxDispatchConfig = SectionValues<typeof outboxDispatchSection.fields>;

/** The dispatcher's settings from the loaded section; `createOutboxDispatcher` is the one validator of their ranges. */
export function dispatchSettingsFrom(
  config: OutboxDispatchConfig,
): DispatchSettings & { readonly pollIntervalMs: number } {
  return Object.freeze({
    pollIntervalMs: config.OUTBOX_DISPATCH_POLL_INTERVAL_MS,
    batchSize: config.OUTBOX_DISPATCH_BATCH_SIZE,
    maxAttempts: config.OUTBOX_DISPATCH_MAX_ATTEMPTS,
    backoffBaseMs: config.OUTBOX_DISPATCH_BACKOFF_BASE_MS,
    backoffMaxMs: config.OUTBOX_DISPATCH_BACKOFF_MAX_MS,
    publishTimeoutMs: config.OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS,
  });
}
