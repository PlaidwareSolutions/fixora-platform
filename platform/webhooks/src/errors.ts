import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-API-005';

/**
 * A delivery whose signature is missing, malformed, wrong or expired (FIX-API-005, decision D5). The
 * answer never says which, so a caller probing the endpoint learns nothing about the scheme.
 */
export const WEBHOOK_SIGNATURE_INVALID = defineError({
  code: 'WEBHOOK_SIGNATURE_INVALID',
  category: 'AUTH',
  status: 401,
  retryable: false,
  message: 'The webhook signature could not be verified.',
  owner: OWNER,
  description:
    'A provider adapter raises it for a missing, malformed, wrong or expired signature; nothing is recorded or applied.',
});

/** A delivery whose verified bytes do not yield the provider's event id and type (decision D5). */
export const WEBHOOK_PAYLOAD_INVALID = defineError({
  code: 'WEBHOOK_PAYLOAD_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The webhook payload is not a valid provider event.',
  owner: OWNER,
  description:
    'The signature was valid but the payload carries no usable event id or type; nothing is recorded or applied.',
});

/** Every error definition of the webhook foundation. */
export const WEBHOOK_ERRORS = Object.freeze([
  WEBHOOK_SIGNATURE_INVALID,
  WEBHOOK_PAYLOAD_INVALID,
] as const);
