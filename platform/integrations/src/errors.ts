import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-ECO-006';

/**
 * A verified partner delivery for an integration that does not accept deliveries now (disabled, or
 * not active; FIX-ECO-006 plan D-13). Retryable: the receipt rolls back and no marker is left, so the
 * partner's later retry is applied once the integration accepts again.
 */
export const INTEGRATION_WEBHOOK_NOT_ACCEPTED = defineError({
  code: 'INTEGRATION_WEBHOOK_NOT_ACCEPTED',
  category: 'INTEGRATION',
  status: 503,
  retryable: true,
  message: 'The integration does not accept deliveries now.',
  owner: OWNER,
  description:
    'The delivery was verified, but the integration is not accepting deliveries; nothing is recorded and no receipt marker is left.',
});

/** Every error definition of the integrations capability. */
export const INTEGRATION_ERRORS = Object.freeze([INTEGRATION_WEBHOOK_NOT_ACCEPTED] as const);
