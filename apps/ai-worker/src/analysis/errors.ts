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

/** The provider refused the request itself (a rejected key, a request it will never accept): not retried. */
export const AI_PROVIDER_REJECTED = defineError({
  code: 'AI_PROVIDER_REJECTED',
  category: 'PROVIDER',
  status: 502,
  retryable: false,
  message: 'The AI provider rejected the request.',
  owner: OWNER,
});

/** There is nothing the provider can be sent for the case (no image, no transcript): nothing is called. */
export const AI_PROVIDER_NO_INPUT = defineError({
  code: 'AI_PROVIDER_NO_INPUT',
  category: 'PROVIDER',
  status: 422,
  retryable: false,
  message: 'The case holds nothing the AI provider can be sent.',
  owner: OWNER,
});

/** The household's consents could not be read just before a send: nothing is sent, the job retries. */
export const AI_CONSENT_UNAVAILABLE = defineError({
  code: 'AI_CONSENT_UNAVAILABLE',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'The consents of the household could not be read before the send.',
  owner: OWNER,
});

/** Another delivery holds the per-case lease of the provider call (AC-P2-04): the job retries later. */
export const AI_PROVIDER_BUSY = defineError({
  code: 'AI_PROVIDER_BUSY',
  category: 'PROVIDER',
  status: 503,
  retryable: true,
  message: 'A provider call for the case is already in flight.',
  owner: OWNER,
});

/**
 * FIX-DIAG-009 (security review m9): a case whose safety check allows reached a route-only worker,
 * which holds no provider. No analysis is started and no failure is recorded on the case (that would
 * be a false history); the case stays in `MEDIA_PROCESSING` and the job failure row with this code is
 * how an engineer finds it. Not retried: no attempt can change it.
 */
export const AI_ORCHESTRATOR_NO_PROVIDER = defineError({
  code: 'AI_ORCHESTRATOR_NO_PROVIDER',
  category: 'MEDIA',
  status: 503,
  retryable: false,
  message: 'The case may be analysed, but no AI provider is configured.',
  owner: 'FIX-DIAG-009',
});

export const AI_ORCHESTRATOR_ERRORS = Object.freeze([
  AI_ORCHESTRATOR_WAITING,
  AI_ORCHESTRATOR_NO_PROVIDER,
  AI_PROVIDER_TIMEOUT,
  AI_PROVIDER_FAILED,
  AI_PROVIDER_REJECTED,
  AI_PROVIDER_NO_INPUT,
  AI_CONSENT_UNAVAILABLE,
  AI_PROVIDER_BUSY,
]);
