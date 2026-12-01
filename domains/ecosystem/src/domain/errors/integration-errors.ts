import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-ECO-002';

/**
 * The stable errors of the Ecosystem application layer (FIX-ECO-002 plan section 5): the
 * `INTEGRATION_*` family of the Initial Deployment Specification. Messages are fixed text; `details`
 * hold closed values only (field names, a destination-guard code), never a URL, a credential
 * variable name, an external id or a partner's wording. FIX-ECO-001's `ECOSYSTEM_*` repository
 * errors and FIX-ECO-003's rule refusals keep their own codes.
 */

/** A malformed request. `details.fields`: the offending field names, sorted. */
export const INTEGRATION_REQUEST_INVALID = defineError({
  code: 'INTEGRATION_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The integration request is invalid.',
  owner: OWNER,
});

/** An operation id already ran another command (plan D-7). */
export const INTEGRATION_IDEMPOTENCY_MISMATCH = defineError({
  code: 'INTEGRATION_IDEMPOTENCY_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The operation id was already used for another integration command.',
  owner: OWNER,
});

/**
 * The integration holds no unretired credential reference where one is needed (configure), or the
 * change would leave an operating integration without one of a purpose (plan D-9).
 */
export const INTEGRATION_CREDENTIAL_REQUIRED = defineError({
  code: 'INTEGRATION_CREDENTIAL_REQUIRED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The integration needs a current credential reference for this change.',
  owner: OWNER,
});

/**
 * A credential reference names a variable this deployable cannot resolve (unset, empty or too
 * short; OD-W10-06 placeholder: an integration cannot leave CONFIGURED without a resolvable
 * reference). The variable is never named.
 */
export const INTEGRATION_CREDENTIAL_UNRESOLVABLE = defineError({
  code: 'INTEGRATION_CREDENTIAL_UNRESOLVABLE',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'A credential reference of the integration cannot be resolved.',
  owner: OWNER,
});

/** The destination guard refused the endpoint (FIX-ECO-006 D-4). `details.reason`: its closed code. */
export const INTEGRATION_ENDPOINT_REFUSED = defineError({
  code: 'INTEGRATION_ENDPOINT_REFUSED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The webhook endpoint is not a permitted destination.',
  owner: OWNER,
});

/** The endpoint is retired, or an unretired outbound reference still names it. */
export const INTEGRATION_ENDPOINT_IN_USE = defineError({
  code: 'INTEGRATION_ENDPOINT_IN_USE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The webhook endpoint cannot be used or retired in its current state.',
  owner: OWNER,
});

export const INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND = defineError({
  code: 'INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The webhook endpoint was not found.',
  owner: OWNER,
});

export const INTEGRATION_EXTERNAL_IDENTIFIER_NOT_FOUND = defineError({
  code: 'INTEGRATION_EXTERNAL_IDENTIFIER_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The external identifier was not found.',
  owner: OWNER,
});

export const INTEGRATION_CATALOG_REFERENCE_NOT_FOUND = defineError({
  code: 'INTEGRATION_CATALOG_REFERENCE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The catalogue reference was not found.',
  owner: OWNER,
});

/** No partner adapter is composed in this deployable for the integration's adapter (plan D-17). */
export const INTEGRATION_ADAPTER_NOT_COMPOSED = defineError({
  code: 'INTEGRATION_ADAPTER_NOT_COMPOSED',
  category: 'INTEGRATION',
  status: 503,
  retryable: true,
  message: 'The partner adapter of the integration is not available here.',
  owner: OWNER,
});

/** A partner call whose answer is needed to record anything failed or was ambiguous; nothing was recorded. */
export const INTEGRATION_PARTNER_UNAVAILABLE = defineError({
  code: 'INTEGRATION_PARTNER_UNAVAILABLE',
  category: 'INTEGRATION',
  status: 503,
  retryable: true,
  message: 'The partner did not give a usable answer; nothing was recorded.',
  owner: OWNER,
});

export const INTEGRATION_APPLICATION_ERRORS = Object.freeze([
  INTEGRATION_REQUEST_INVALID,
  INTEGRATION_IDEMPOTENCY_MISMATCH,
  INTEGRATION_CREDENTIAL_REQUIRED,
  INTEGRATION_CREDENTIAL_UNRESOLVABLE,
  INTEGRATION_ENDPOINT_REFUSED,
  INTEGRATION_ENDPOINT_IN_USE,
  INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND,
  INTEGRATION_EXTERNAL_IDENTIFIER_NOT_FOUND,
  INTEGRATION_CATALOG_REFERENCE_NOT_FOUND,
  INTEGRATION_ADAPTER_NOT_COMPOSED,
  INTEGRATION_PARTNER_UNAVAILABLE,
]);
