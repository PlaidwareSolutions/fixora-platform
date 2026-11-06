import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-SUP-001';

/**
 * The stable errors of the Marketplace Supply repositories (FIX-SUP-001 decision D-21). Messages are
 * fixed text and no error carries `details` that could hold an id, a licence or a name. A stale save
 * is `VERSION_CONFLICT` of `@fixora/platform-database` (409, `details.current_version`), not a domain
 * code. FIX-SUP-002 lists these in the API contract.
 */

export const SUPPLY_CONTRACTOR_NOT_FOUND = defineError({
  code: 'SUPPLY_CONTRACTOR_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The contractor was not found.',
  owner: OWNER,
});

export const SUPPLY_TECHNICIAN_NOT_FOUND = defineError({
  code: 'SUPPLY_TECHNICIAN_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The technician was not found.',
  owner: OWNER,
});

export const SUPPLY_CREDENTIAL_NOT_FOUND = defineError({
  code: 'SUPPLY_CREDENTIAL_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The credential was not found.',
  owner: OWNER,
});

export const SUPPLY_EVIDENCE_NOT_FOUND = defineError({
  code: 'SUPPLY_EVIDENCE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The evidence object was not found.',
  owner: OWNER,
});

/** Only an active object still waiting for its upload can be confirmed. */
export const SUPPLY_EVIDENCE_NOT_PENDING = defineError({
  code: 'SUPPLY_EVIDENCE_NOT_PENDING',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The evidence object is not waiting for an upload.',
  owner: OWNER,
});

/**
 * A write met a record that already holds the place it names: a code already used, a user already a
 * technician of the contractor, a zone already listed, or an id a retried create already holds. The
 * caller re-reads and decides; nothing was written.
 */
export const SUPPLY_WRITE_CONFLICT = defineError({
  code: 'SUPPLY_WRITE_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The supply record conflicts with one that already exists.',
  owner: OWNER,
});

/**
 * PostgreSQL refused a supply write that no repository outcome expects: a CHECK, NOT NULL, unique or
 * foreign key, or a guard trigger. The FIX-DATA-003 error stays on `cause` with its constraint name
 * for server-side diagnosis; the unit of work rolls back.
 */
export const SUPPLY_WRITE_REJECTED = defineError({
  code: 'SUPPLY_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A supply record could not be written.',
  owner: OWNER,
});

export const SUPPLY_ERRORS = Object.freeze([
  SUPPLY_CONTRACTOR_NOT_FOUND,
  SUPPLY_TECHNICIAN_NOT_FOUND,
  SUPPLY_CREDENTIAL_NOT_FOUND,
  SUPPLY_EVIDENCE_NOT_FOUND,
  SUPPLY_EVIDENCE_NOT_PENDING,
  SUPPLY_WRITE_CONFLICT,
  SUPPLY_WRITE_REJECTED,
]);
