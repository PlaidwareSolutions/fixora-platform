import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-DIAG-006';

/**
 * The stable errors of the media jobs. Fixed text, no value in a message; the step is the closed
 * `details.step`. `platform.job_failures` stores the code of these (or of a domain refusal), never a
 * message.
 */
export const AI_MEDIA_STEP_FAILED = defineError({
  code: 'AI_MEDIA_STEP_FAILED',
  category: 'MEDIA',
  status: 503,
  retryable: true,
  message: 'A media processing step failed.',
  owner: OWNER,
});

export const AI_MEDIA_STEP_TIMEOUT = defineError({
  code: 'AI_MEDIA_STEP_TIMEOUT',
  category: 'MEDIA',
  status: 503,
  retryable: true,
  message: 'A media processing step timed out.',
  owner: OWNER,
});

export const AI_MEDIA_NOT_ADMITTED = defineError({
  code: 'AI_MEDIA_NOT_ADMITTED',
  category: 'MEDIA',
  status: 503,
  retryable: true,
  message: 'The media asset has not been admitted to processing.',
  owner: OWNER,
});

export const AI_MEDIA_ERRORS = Object.freeze([
  AI_MEDIA_STEP_FAILED,
  AI_MEDIA_STEP_TIMEOUT,
  AI_MEDIA_NOT_ADMITTED,
]);
