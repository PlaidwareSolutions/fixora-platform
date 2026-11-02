import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-HOME-001';

/**
 * The stable errors of the Home Intelligence repository (FIX-HOME-001 decision D10). FIX-HOME-002
 * lists them in the API contract. Messages are fixed text, and no definition is raised with
 * `details`: an address line, a serial number or a fact value never reaches an error, a log or a
 * response. A stale save is `VERSION_CONFLICT` of `@fixora/platform-database` (409,
 * `details.current_version`), the code the requirement names, not a domain code.
 */

/** No property has the given id. */
export const HOME_PROPERTY_NOT_FOUND = defineError({
  code: 'HOME_PROPERTY_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The property was not found.',
  owner: OWNER,
});

/**
 * PostgreSQL refused a home write that no repository outcome expects: a `CHECK`, `NOT NULL`,
 * unique or foreign key, or a guard trigger (missing provenance, an unknown source type, a
 * duplicate identifier, a supersession across properties). The FIX-DATA-003 error stays on `cause`
 * with its constraint name for server-side diagnosis; no raw `DATABASE_*` code of a rejected write
 * leaves the domain, and the unit of work rolls back.
 */
export const HOME_WRITE_REJECTED = defineError({
  code: 'HOME_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A home record could not be written.',
  owner: OWNER,
});

/** Every error definition of this domain, for a bootstrap's or tool's catalog composition. */
export const HOME_ERRORS = Object.freeze([HOME_PROPERTY_NOT_FOUND, HOME_WRITE_REJECTED] as const);
