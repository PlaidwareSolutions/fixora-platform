import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-ECO-001';

/**
 * The stable errors of the Ecosystem repositories (FIX-ECO-001 decision D-18). Messages are fixed
 * text and no error carries `details` that could hold a variable name, an endpoint URL or an
 * external id. A stale save is `VERSION_CONFLICT` of `@fixora/platform-database` (409,
 * `details.current_version`), not a domain code. FIX-ECO-002 lists these in the API contract.
 */

export const ECOSYSTEM_PARTNER_NOT_FOUND = defineError({
  code: 'ECOSYSTEM_PARTNER_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The partner was not found.',
  owner: OWNER,
});

export const ECOSYSTEM_INTEGRATION_NOT_FOUND = defineError({
  code: 'ECOSYSTEM_INTEGRATION_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The integration was not found.',
  owner: OWNER,
});

/** A retirement named a credential reference that is not one of the integration's references. */
export const ECOSYSTEM_CREDENTIAL_REFERENCE_NOT_FOUND = defineError({
  code: 'ECOSYSTEM_CREDENTIAL_REFERENCE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The credential reference was not found.',
  owner: OWNER,
});

export const ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND = defineError({
  code: 'ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The webhook delivery was not found.',
  owner: OWNER,
});

export const ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND = defineError({
  code: 'ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The partner entitlement was not found.',
  owner: OWNER,
});

/**
 * A write met a record that already holds the place it names: a partner key already used, a
 * variable name already referenced, a current entitlement already granted for the key, a delivery
 * already created for the event and endpoint, an external id already mapped for its source, a feed
 * checkpoint already present, a retirement or revocation already written, a sync that is not later,
 * or a retried create. The caller re-reads and decides; nothing was written.
 */
export const ECOSYSTEM_WRITE_CONFLICT = defineError({
  code: 'ECOSYSTEM_WRITE_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The ecosystem record conflicts with one that already exists.',
  owner: OWNER,
});

/**
 * PostgreSQL refused an ecosystem write that no repository outcome expects: a CHECK, NOT NULL,
 * unique or foreign key, or a guard trigger. The FIX-DATA-003 error stays on `cause` with its
 * constraint name for server-side diagnosis; the unit of work rolls back.
 */
export const ECOSYSTEM_WRITE_REJECTED = defineError({
  code: 'ECOSYSTEM_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'An ecosystem record could not be written.',
  owner: OWNER,
});

/** FIX-ECO-005 plan D-7: an attention item id that names no item. */
export const ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND = defineError({
  code: 'ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The attention item was not found.',
  owner: 'FIX-ECO-005',
});

/**
 * FIX-ECO-005 plan D-7: the item was already resolved (by this or another staff member); a
 * resolution is written once and nothing was written now.
 */
export const ECOSYSTEM_ATTENTION_ITEM_RESOLVED = defineError({
  code: 'ECOSYSTEM_ATTENTION_ITEM_RESOLVED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The attention item is already resolved.',
  owner: 'FIX-ECO-005',
});

export const ECOSYSTEM_ERRORS = Object.freeze([
  ECOSYSTEM_PARTNER_NOT_FOUND,
  ECOSYSTEM_INTEGRATION_NOT_FOUND,
  ECOSYSTEM_CREDENTIAL_REFERENCE_NOT_FOUND,
  ECOSYSTEM_WEBHOOK_DELIVERY_NOT_FOUND,
  ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND,
  ECOSYSTEM_WRITE_CONFLICT,
  ECOSYSTEM_WRITE_REJECTED,
  ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND,
  ECOSYSTEM_ATTENTION_ITEM_RESOLVED,
]);
