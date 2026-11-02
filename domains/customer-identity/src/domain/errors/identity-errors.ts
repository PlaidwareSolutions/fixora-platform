import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-ID-001';

/**
 * The stable errors of the Customer & Identity repositories (FIX-ID-001, decisions D9 to D11).
 * FIX-ID-002 lists them in the API contract. Messages are fixed text, and no definition here is
 * raised with `details` naming a user, a provider or a subject: a 409 never tells a caller which
 * account a provider identity belongs to, and an erased account is never described. The two version
 * conflicts carry only `details.current_version`, a number, from `versionedUpdate` (FIX-API-004).
 */

/** The `(provider, subject)` pair is already linked to another user (specification section 6, invariant 1). */
export const IDENTITY_ALREADY_MAPPED = defineError({
  code: 'IDENTITY_ALREADY_MAPPED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This sign-in identity is already linked to another account.',
  owner: OWNER,
  description:
    'Raised with no details: never the user id, the provider or the subject. The caller throws it so its whole transaction, a just-created user included, rolls back.',
});

/** The user's personal data was erased (FD-14 statements 2 and 3); erasure is final. */
export const IDENTITY_USER_ERASED = defineError({
  code: 'IDENTITY_USER_ERASED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This account can no longer be changed.',
  owner: OWNER,
  description:
    'A write that would re-attach personal data (an identity reference, the profile, a preference, the account state) to an erased user. Raised with no details.',
});

/** No user has the given id. */
export const IDENTITY_USER_NOT_FOUND = defineError({
  code: 'IDENTITY_USER_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The user account was not found.',
  owner: OWNER,
});

/** No household has the given id. */
export const IDENTITY_HOUSEHOLD_NOT_FOUND = defineError({
  code: 'IDENTITY_HOUSEHOLD_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The household was not found.',
  owner: OWNER,
});

/** The user account changed since it was read (FIX-API-004 `versionedUpdate`). */
export const IDENTITY_USER_VERSION_CONFLICT = defineError({
  code: 'IDENTITY_USER_VERSION_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The account changed since it was read; read it again and retry.',
  owner: OWNER,
  description: 'details.current_version names the version the account has now.',
});

/** The household changed since it was read (FIX-API-004 `versionedUpdate`). */
export const IDENTITY_HOUSEHOLD_VERSION_CONFLICT = defineError({
  code: 'IDENTITY_HOUSEHOLD_VERSION_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The household changed since it was read; read it again and retry.',
  owner: OWNER,
  description: 'details.current_version names the version the household has now.',
});

/**
 * PostgreSQL refused an identity write that no repository outcome expects: a `CHECK`, `NOT NULL`
 * or foreign key, or a unique index the repository does not handle with `ON CONFLICT` (D11). The
 * FIX-DATA-003 error stays on `cause` with its constraint name for server-side diagnosis; no raw
 * `DATABASE_*` code of a rejected write leaves the domain, and the unit of work rolls back.
 */
export const IDENTITY_WRITE_REJECTED = defineError({
  code: 'IDENTITY_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'An identity record could not be written.',
  owner: OWNER,
});

/** Every error definition of this domain, for a bootstrap's or tool's catalog composition. */
export const IDENTITY_ERRORS = Object.freeze([
  IDENTITY_ALREADY_MAPPED,
  IDENTITY_USER_ERASED,
  IDENTITY_USER_NOT_FOUND,
  IDENTITY_HOUSEHOLD_NOT_FOUND,
  IDENTITY_USER_VERSION_CONFLICT,
  IDENTITY_HOUSEHOLD_VERSION_CONFLICT,
  IDENTITY_WRITE_REJECTED,
] as const);
