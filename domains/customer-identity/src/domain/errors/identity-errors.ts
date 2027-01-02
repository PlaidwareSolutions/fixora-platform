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

const INVARIANTS_OWNER = 'FIX-ID-003';

/*
 * The state-machine and invariant refusals (FIX-ID-003, decision D5). Messages are fixed text;
 * `details`, where present, carry state names, operation names and ids only, never personal data.
 * A refused transition is 409 and a broken invariant 422 (API & Contract Specification section 7).
 */

/** The operation is not in the D1 table for the current state, a same-state request included. */
export const IDENTITY_TRANSITION_NOT_ALLOWED = defineError({
  code: 'IDENTITY_TRANSITION_NOT_ALLOWED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This change is not allowed from the current state.',
  owner: INVARIANTS_OWNER,
  description:
    'details: machine, operation and current_state when a domain function refuses; none when a database backstop refuses (the aborted transaction cannot read the state).',
});

/** Specification section 6, invariant 5: the account's status forbids the operation. */
export const IDENTITY_ACCOUNT_RESTRICTED = defineError({
  code: 'IDENTITY_ACCOUNT_RESTRICTED',
  category: 'CONFLICT',
  status: 422,
  retryable: false,
  message: 'This account cannot perform or receive this change in its current state.',
  owner: INVARIANTS_OWNER,
  description: 'details: operation and account_status.',
});

/** ADR-0012 R20: a household with members keeps an active owner. */
export const IDENTITY_HOUSEHOLD_OWNER_REQUIRED = defineError({
  code: 'IDENTITY_HOUSEHOLD_OWNER_REQUIRED',
  category: 'CONFLICT',
  status: 422,
  retryable: false,
  message: 'The household must keep an owner.',
  owner: INVARIANTS_OWNER,
});

/** The user is already an active member of the household. */
export const IDENTITY_ALREADY_MEMBER = defineError({
  code: 'IDENTITY_ALREADY_MEMBER',
  category: 'CONFLICT',
  status: 422,
  retryable: false,
  message: 'This account is already a member of the household.',
  owner: INVARIANTS_OWNER,
});

/** Acceptance at or after `expires_at`, or with no `expires_at` while OD-ID-002-01 is open (fail closed). */
export const IDENTITY_INVITATION_NOT_VALID = defineError({
  code: 'IDENTITY_INVITATION_NOT_VALID',
  category: 'CONFLICT',
  status: 422,
  retryable: false,
  message: 'This invitation can no longer be accepted.',
  owner: INVARIANTS_OWNER,
});

/** Expiry before `expires_at`, or of an invitation with no `expires_at`. */
export const IDENTITY_INVITATION_NOT_EXPIRED = defineError({
  code: 'IDENTITY_INVITATION_NOT_EXPIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This invitation has not expired.',
  owner: INVARIANTS_OWNER,
});

/** Specification section 6, invariant 4: a marketing channel needs effective marketing consent. */
export const IDENTITY_MARKETING_CONSENT_REQUIRED = defineError({
  code: 'IDENTITY_MARKETING_CONSENT_REQUIRED',
  category: 'CONFLICT',
  status: 422,
  retryable: false,
  message: 'Marketing messages need marketing consent first.',
  owner: INVARIANTS_OWNER,
});

/** ADR-0012 R8: an organization scope (no OrganizationMembership yet), or a scope id missing or misplaced. */
export const IDENTITY_ROLE_SCOPE_NOT_ALLOWED = defineError({
  code: 'IDENTITY_ROLE_SCOPE_NOT_ALLOWED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'This role scope is not allowed.',
  owner: INVARIANTS_OWNER,
});

/** `ReinstateUser` needs a reason: not blank, at most 500 characters, no control character. */
export const IDENTITY_REASON_REQUIRED = defineError({
  code: 'IDENTITY_REASON_REQUIRED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'A reason is required.',
  owner: INVARIANTS_OWNER,
});

/** A status, household role or grantee type outside its closed set, loaded or passed in. Fails closed. */
export const IDENTITY_STATE_INVALID = defineError({
  code: 'IDENTITY_STATE_INVALID',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'An identity record is in an unknown state.',
  owner: INVARIANTS_OWNER,
  description: 'Raised with no details; never treated as a valid state.',
});

const APPLICATION_OWNER = 'FIX-ID-002';

/*
 * The application-layer refusals (FIX-ID-002, decision D13). Messages are fixed text; `details`,
 * where present, name request fields only, never their values.
 */

/** A request body or path value outside its closed field set or grammar (unknown fields refused). */
export const IDENTITY_REQUEST_INVALID = defineError({
  code: 'IDENTITY_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: APPLICATION_OWNER,
  description:
    'details.fields lists the names of the missing or malformed fields, never their values; a body with a field the operation does not define is reported as "body", never by the key sent.',
});

/**
 * Household invitations fail closed while their validity (OD-ID-002-01) and what marks one sent
 * (OD-ID-003-01) are open (FIX-ID-002 D9; AC-13). Raised before any read or write, with no details.
 */
export const IDENTITY_INVITATIONS_UNAVAILABLE = defineError({
  code: 'IDENTITY_INVITATIONS_UNAVAILABLE',
  category: 'CONFLICT',
  status: 422,
  retryable: false,
  message: 'Household invitations are not available yet.',
  owner: APPLICATION_OWNER,
});

/** `AssignRole` names a role key the catalog does not hold (AC-09). */
export const IDENTITY_ROLE_NOT_FOUND = defineError({
  code: 'IDENTITY_ROLE_NOT_FOUND',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The role does not exist.',
  owner: APPLICATION_OWNER,
});

/** No property access grant has the given id (the revoke route's resource lookup). */
export const IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND = defineError({
  code: 'IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The property access grant was not found.',
  owner: APPLICATION_OWNER,
});

const ORGANIZATION_OWNER = 'FIX-ID-007';

/*
 * The organization membership and invitation refusals (FIX-ID-007). Messages are fixed text; no
 * definition is raised with details that name an organization, a user, an invitation or a secret.
 */

/**
 * Organization invitations fail closed while their lifetime (OD-W3-08) is not set: there is no
 * default in code. Raised before any read or write, with no details.
 */
export const IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE = defineError({
  code: 'IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE',
  category: 'CONFLICT',
  status: 422,
  retryable: false,
  message: 'Organization invitations are not available yet.',
  owner: ORGANIZATION_OWNER,
});

/** The accepting account already has an active membership in the organization. */
export const IDENTITY_ORGANIZATION_ALREADY_MEMBER = defineError({
  code: 'IDENTITY_ORGANIZATION_ALREADY_MEMBER',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This account is already a member of the organization.',
  owner: ORGANIZATION_OWNER,
});

/** A role of an organization is granted to a user with no active membership there (ADR-0012 R8). */
export const IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED = defineError({
  code: 'IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The user is not an active member of the organization.',
  owner: ORGANIZATION_OWNER,
});

/**
 * Retired by migration 0040 and FIX-CON-011 (founder round 8, 2026-11-08: an organization may have
 * several administrators): no operation raises it any more. The definition stays because a stable
 * code is never reused or removed from the catalogue.
 */
export const IDENTITY_ORGANIZATION_ADMIN_EXISTS = defineError({
  code: 'IDENTITY_ORGANIZATION_ADMIN_EXISTS',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The organization already has an administrator.',
  owner: ORGANIZATION_OWNER,
});

/** The last contractor administrator of an organization is never removed or demoted. */
export const IDENTITY_ORGANIZATION_ADMIN_REQUIRED = defineError({
  code: 'IDENTITY_ORGANIZATION_ADMIN_REQUIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The last administrator of an organization cannot be removed.',
  owner: ORGANIZATION_OWNER,
});

/** The member's roles are not the set that the change says it was based on (`expected_role_keys`). */
export const IDENTITY_ORGANIZATION_MEMBER_ROLES_CHANGED = defineError({
  code: 'IDENTITY_ORGANIZATION_MEMBER_ROLES_CHANGED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The roles of the member are not the ones this change was based on.',
  owner: ORGANIZATION_OWNER,
});

/** No active membership with this id in this organization (an ended membership answers the same). */
export const IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND = defineError({
  code: 'IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The organization member was not found.',
  owner: ORGANIZATION_OWNER,
});

/** No invitation with this id in this organization. */
export const IDENTITY_ORGANIZATION_INVITATION_NOT_FOUND = defineError({
  code: 'IDENTITY_ORGANIZATION_INVITATION_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The organization invitation was not found.',
  owner: ORGANIZATION_OWNER,
});

/** The user has no open deletion request to cancel (FIX-ID-006). */
export const IDENTITY_DELETION_REQUEST_NOT_FOUND = defineError({
  code: 'IDENTITY_DELETION_REQUEST_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'There is no open deletion request.',
  owner: 'FIX-ID-006',
  description: 'Raised with no details.',
});

/** The open request can no longer be cancelled: it is already due or held (FIX-ID-006). */
export const IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE = defineError({
  code: 'IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This deletion request can no longer be cancelled.',
  owner: 'FIX-ID-006',
  description: 'The request has moved past REQUESTED. Raised with no details.',
});

/** No privacy-export storage is composed: nothing is written (FIX-ID-006 Part C, plan C9). */
export const IDENTITY_EXPORT_UNAVAILABLE = defineError({
  code: 'IDENTITY_EXPORT_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: false,
  message: 'Data export is not available yet.',
  owner: 'FIX-ID-006',
  description:
    'The deployment composes no export storage. Raised with no details; nothing was written.',
});

/** The user has no export that can be downloaded: none is ready, or it has expired (FIX-ID-006 Part C). */
export const IDENTITY_EXPORT_NOT_FOUND = defineError({
  code: 'IDENTITY_EXPORT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'There is no export ready to download.',
  owner: 'FIX-ID-006',
  description:
    'Raised with no details: another user, a missing, a failed and an expired export are indistinguishable.',
});

/**
 * A Trust & Risk re-open decision reached the erasure intent before the veto it follows
 * (FIX-ID-006 Part B; the HOME_WAITLIST_DELETION_OUT_OF_ORDER precedent). Consumer-only, retryable:
 * on no route list.
 */
export const IDENTITY_ERASURE_OUT_OF_ORDER = defineError({
  code: 'IDENTITY_ERASURE_OUT_OF_ORDER',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'A deletion decision arrived before the decision it follows. Try again.',
  owner: 'FIX-ID-006',
});

/**
 * A staff role change applied by one person (FIX-ID-009 D-10, D-12, D-14; founder round 23,
 * OD-W8-04 option B): `assignRole` and `revokeRole` of a `staff` role, and an approval by the
 * proposer or by the user whose role changes. Raised with no details; nothing is written.
 */
export const IDENTITY_SECOND_PERSON_REQUIRED = defineError({
  code: 'IDENTITY_SECOND_PERSON_REQUIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message:
    'A change of a staff role needs a second person: propose it, and another person approves it.',
  owner: 'FIX-ID-009',
  description:
    'A staff role is changed only by ApproveRoleChange, by a user who neither proposed the change nor is its subject.',
});

/** No role-change request has the given id (FIX-ID-009 D-12). */
export const IDENTITY_ROLE_CHANGE_REQUEST_NOT_FOUND = defineError({
  code: 'IDENTITY_ROLE_CHANGE_REQUEST_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The role change request was not found.',
  owner: 'FIX-ID-009',
});

/** The same staff role change is already proposed and not yet decided (FIX-ID-009 D-11). */
export const IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED = defineError({
  code: 'IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This role change is already proposed and waiting for a decision.',
  owner: 'FIX-ID-009',
});

/**
 * The proposer of a staff role change is no longer an ACTIVE account holding
 * `role-change.propose` (FIX-ID-009 review m-2). Fail closed: the request stays PROPOSED and can be
 * declined. Raised with no details.
 */
export const IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE = defineError({
  code: 'IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message:
    'The person who proposed this role change can no longer propose one; decline it instead.',
  owner: 'FIX-ID-009',
});

/**
 * A revocation would leave no ACTIVE holder of `role-change.decide` (FIX-ID-009 review round m-A).
 * Fail closed: nothing is written and the request stays PROPOSED. Raised with no details.
 */
export const IDENTITY_LAST_ROLE_CHANGE_DECIDER = defineError({
  code: 'IDENTITY_LAST_ROLE_CHANGE_DECIDER',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This would leave no one who can approve staff role changes.',
  owner: 'FIX-ID-009',
});

/**
 * A grant of a consent bound to its wording (`voice_input`) while no wording is current (FIX-ID-010
 * D-4, D-9; OD-W12-06): the consent is not offered. Nothing is written. Raised with no details.
 */
export const IDENTITY_CONSENT_NOT_OFFERED = defineError({
  code: 'IDENTITY_CONSENT_NOT_OFFERED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'This consent is not available yet.',
  owner: 'FIX-ID-010',
});

/**
 * A grant of a consent bound to its wording that names no wording version, or another one than the
 * current (FIX-ID-010 D-5, D-9): the person has to read the current wording first. Nothing is
 * written, and the version sent is never echoed. Raised with no details.
 */
export const IDENTITY_CONSENT_WORDING_NOT_CURRENT = defineError({
  code: 'IDENTITY_CONSENT_WORDING_NOT_CURRENT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The text of this consent has changed. Read the current text, then choose again.',
  owner: 'FIX-ID-010',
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
  IDENTITY_TRANSITION_NOT_ALLOWED,
  IDENTITY_ACCOUNT_RESTRICTED,
  IDENTITY_HOUSEHOLD_OWNER_REQUIRED,
  IDENTITY_ALREADY_MEMBER,
  IDENTITY_INVITATION_NOT_VALID,
  IDENTITY_INVITATION_NOT_EXPIRED,
  IDENTITY_MARKETING_CONSENT_REQUIRED,
  IDENTITY_ROLE_SCOPE_NOT_ALLOWED,
  IDENTITY_REASON_REQUIRED,
  IDENTITY_STATE_INVALID,
  IDENTITY_REQUEST_INVALID,
  IDENTITY_INVITATIONS_UNAVAILABLE,
  IDENTITY_ROLE_NOT_FOUND,
  IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND,
  IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE,
  IDENTITY_ORGANIZATION_ALREADY_MEMBER,
  IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED,
  IDENTITY_ORGANIZATION_ADMIN_EXISTS,
  IDENTITY_ORGANIZATION_ADMIN_REQUIRED,
  IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND,
  IDENTITY_ORGANIZATION_MEMBER_ROLES_CHANGED,
  IDENTITY_ORGANIZATION_INVITATION_NOT_FOUND,
  IDENTITY_DELETION_REQUEST_NOT_FOUND,
  IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE,
  IDENTITY_EXPORT_UNAVAILABLE,
  IDENTITY_EXPORT_NOT_FOUND,
  IDENTITY_SECOND_PERSON_REQUIRED,
  IDENTITY_ROLE_CHANGE_REQUEST_NOT_FOUND,
  IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED,
  IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE,
  IDENTITY_LAST_ROLE_CHANGE_DECIDER,
  IDENTITY_CONSENT_NOT_OFFERED,
  IDENTITY_CONSENT_WORDING_NOT_CURRENT,
] as const);
