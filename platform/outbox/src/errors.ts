import { defineError } from '@fixora/platform-errors';

/**
 * A publish did not answer within the configured bound (FIX-EVT-003, decision D4 as revised in
 * review): recorded on the row like any other failure, so an unreachable queue never holds a tick,
 * its row locks or the worker's shutdown hostage. The late answer, if it comes, is harmless: the job
 * id is the event id and a later republish is a no-op.
 */
export const OUTBOX_PUBLISH_TIMEOUT = defineError({
  code: 'OUTBOX_PUBLISH_TIMEOUT',
  category: 'QUEUE',
  status: 503,
  retryable: true,
  message: 'Publishing the event to its queue did not complete in time.',
  owner: 'FIX-EVT-003',
});
