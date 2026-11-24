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

/**
 * FIX-DIAG-009 (plan D-12): the stable failures of the real media toolkit and writer. A probe that
 * cannot read the input is a rejection (`MEDIA_CORRUPT`, `MEDIA_UNSUPPORTED`), never one of these;
 * these are step failures the event-job worker retries and then records, failing the asset.
 */
export const AI_MEDIA_TOOL_FAILED = defineError({
  code: 'AI_MEDIA_TOOL_FAILED',
  category: 'MEDIA',
  status: 503,
  retryable: true,
  message: 'The media tool could not process the object.',
  owner: 'FIX-DIAG-009',
});

export const AI_MEDIA_OUTPUT_TOO_LARGE = defineError({
  code: 'AI_MEDIA_OUTPUT_TOO_LARGE',
  category: 'MEDIA',
  status: 503,
  retryable: true,
  message: 'A derived media object is larger than its bound.',
  owner: 'FIX-DIAG-009',
});

export const AI_MEDIA_SOURCE_UNAVAILABLE = defineError({
  code: 'AI_MEDIA_SOURCE_UNAVAILABLE',
  category: 'MEDIA',
  status: 503,
  retryable: true,
  message: 'The media object could not be read from storage.',
  owner: 'FIX-DIAG-009',
});

export const AI_MEDIA_SOURCE_REFUSED = defineError({
  code: 'AI_MEDIA_SOURCE_REFUSED',
  category: 'MEDIA',
  status: 503,
  retryable: true,
  message: 'The media object link is not one of the private store.',
  owner: 'FIX-DIAG-009',
});

export const AI_MEDIA_ERRORS = Object.freeze([
  AI_MEDIA_STEP_FAILED,
  AI_MEDIA_STEP_TIMEOUT,
  AI_MEDIA_NOT_ADMITTED,
  AI_MEDIA_TOOL_FAILED,
  AI_MEDIA_OUTPUT_TOO_LARGE,
  AI_MEDIA_SOURCE_UNAVAILABLE,
  AI_MEDIA_SOURCE_REFUSED,
]);
