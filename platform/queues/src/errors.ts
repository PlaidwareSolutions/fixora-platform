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

export const REDIS_ERRORS = Object.freeze([
  REDIS_UNAVAILABLE,
  REDIS_COMMAND_FAILED,
  QUEUE_PUBLISH_FAILED,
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
