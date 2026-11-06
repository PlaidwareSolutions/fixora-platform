import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-DIAG-007';

/**
 * The stable errors of the orchestrator. Fixed text, no value in a message.
 * `platform.job_failures` stores the code of these (or of a domain refusal), never a message.
 */
export const AI_ORCHESTRATOR_WAITING = defineError({
  code: 'AI_ORCHESTRATOR_WAITING',
  category: 'MEDIA',
  status: 503,
  retryable: true,
  message: 'The media of the case is not ready for analysis.',
  owner: OWNER,
});

export const AI_PROVIDER_TIMEOUT = defineError({
  code: 'AI_PROVIDER_TIMEOUT',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'The AI provider did not answer in time.',
  owner: OWNER,
});

export const AI_PROVIDER_FAILED = defineError({
  code: 'AI_PROVIDER_FAILED',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'The AI provider failed.',
  owner: OWNER,
});

export const AI_ORCHESTRATOR_ERRORS = Object.freeze([
  AI_ORCHESTRATOR_WAITING,
  AI_PROVIDER_TIMEOUT,
  AI_PROVIDER_FAILED,
]);
