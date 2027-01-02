import { AppError, defineError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

const OWNER = 'FIX-DATA-005';

/** Redis cannot be reached or the connection was lost; the caller may retry later. */
export const REDIS_UNAVAILABLE = defineError({
  code: 'REDIS_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'Redis is not available.',
  owner: OWNER,
});

/** Redis answered a command with an error; the command, key and value are not repeated anywhere. */
export const REDIS_COMMAND_FAILED = defineError({
  code: 'REDIS_COMMAND_FAILED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A Redis command failed.',
  owner: OWNER,
});

/** A job could not be added to its queue (FIX-EVT-003); the outbox row stays unpublished and is retried. */
export const QUEUE_PUBLISH_FAILED = defineError({
  code: 'QUEUE_PUBLISH_FAILED',
  category: 'QUEUE',
  status: 503,
  retryable: true,
  message: 'The job could not be published to its queue.',
  owner: 'FIX-EVT-003',
});

/**
 * A consumer job outlived its per-job bound (FIX-ID-004 D8): the attempt counts as failed and the job
 * is retried; the abandoned work's late commit is harmless because consumers are idempotent.
 */
export const EVENT_CONSUMER_TIMEOUT = defineError({
  code: 'EVENT_CONSUMER_TIMEOUT',
  category: 'QUEUE',
  status: 503,
  retryable: true,
  message: 'An event consumer did not finish within its time bound.',
  owner: 'FIX-ID-004',
});

/**
 * A job was in hand more often than allowed when its process ended, or lost its lock otherwise
 * (`MAX_STALLED_COUNT`): it is set aside without another attempt and recorded under this code.
 * A person looks at the cause before it is delivered again.
 */
export const EVENT_JOB_STALLED = defineError({
  code: 'EVENT_JOB_STALLED',
  category: 'QUEUE',
  status: 503,
  retryable: false,
  message: 'An event job was set aside because its worker kept ending while it ran.',
  owner: 'FIX-ID-004',
});

/**
 * A published outbox row lost its job and aged past the redelivery cutoff (FIX-EVT-003B D3): the
 * sweep does not redispatch it (a consumer marker may already have expired), and records it for an
 * operator check under this code.
 */
export const EVENT_REDISPATCH_EXPIRED = defineError({
  code: 'EVENT_REDISPATCH_EXPIRED',
  category: 'QUEUE',
  status: 503,
  retryable: false,
  message: 'A published event is past the redelivery window and needs an operator check.',
  owner: 'FIX-EVT-003B',
});

export const REDIS_ERRORS = Object.freeze([
  REDIS_UNAVAILABLE,
  REDIS_COMMAND_FAILED,
  QUEUE_PUBLISH_FAILED,
  EVENT_CONSUMER_TIMEOUT,
  EVENT_JOB_STALLED,
  EVENT_REDISPATCH_EXPIRED,
]);

/**
 * The closed mapping from a client failure to the definitions this package owns (decision D5): a
 * reply the server produced (`ReplyError`) is a failed command; everything else (refused, timed out,
 * closed, retries exhausted) is unavailability. The client error stays on `cause` and is never
 * serialised; no key, value or URL is attached.
 */
export function normalizeRedisFailure(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const name = isRecord(error) && typeof error.name === 'string' ? error.name : '';
  if (name === 'ReplyError') return new AppError(REDIS_COMMAND_FAILED, { cause: error });
  return new AppError(REDIS_UNAVAILABLE, { cause: error });
}
