import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-HOME-001';

/**
 * The stable errors of the Home Intelligence repository (FIX-HOME-001 decision D10) and of the
 * lifecycle (FIX-HOME-003 decision D10). FIX-HOME-002 lists them in the API contract. Messages are
 * fixed text; the two FIX-HOME-001 definitions are never raised with `details`, and a lifecycle
 * error's details hold only closed-set enum values (`HOME_ERROR_DETAIL_KEYS`): an id, an address
 * line, a serial number or a fact value never reaches an error, a log or a response. A stale save is `VERSION_CONFLICT` of `@fixora/platform-database` (409,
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

// The lifecycle and invariant errors (FIX-HOME-003 decision D10) ---------------------------------

const LIFECYCLE_OWNER = 'FIX-HOME-003';

/**
 * The detail keys a lifecycle error may carry; each value is a closed-set enum (a property status, a
 * fact status or an operation name), never an id, value, serial, model or address line.
 */
export const HOME_ERROR_DETAIL_KEYS = Object.freeze([
  'current_status',
  'target_status',
  'operation',
] as const);

/**
 * The property status move is not a section 5 transition: `ACTIVE -> DRAFT`, or a creation in any
 * status but `DRAFT`. `details.current_status` (absent at creation) and `details.target_status`.
 */
export const HOME_PROPERTY_TRANSITION_INVALID = defineError({
  code: 'HOME_PROPERTY_TRANSITION_INVALID',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The property cannot move to that status.',
  owner: LIFECYCLE_OWNER,
  description: 'details.current_status and details.target_status name the property statuses.',
});

/** The property is `ARCHIVED`: every mutation is refused (invariant 7; D14 names the one exception). */
export const HOME_PROPERTY_ARCHIVED = defineError({
  code: 'HOME_PROPERTY_ARCHIVED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The property is archived and cannot be changed.',
  owner: LIFECYCLE_OWNER,
});

/** `DRAFT -> ACTIVE` needs the property's address (D1). */
export const HOME_PROPERTY_ADDRESS_REQUIRED = defineError({
  code: 'HOME_PROPERTY_ADDRESS_REQUIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The property needs an address before it can be activated.',
  owner: LIFECYCLE_OWNER,
});

/**
 * The fact status move is not in the D4 table, or a supersession breaks D8's rules (a different
 * subject or attribute, or a confirmed fact superseded by a weaker source).
 * `details.current_status` (a fact status) and `details.operation`.
 */
export const HOME_FACT_TRANSITION_INVALID = defineError({
  code: 'HOME_FACT_TRANSITION_INVALID',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The fact cannot change in that way.',
  owner: LIFECYCLE_OWNER,
  description: 'details.current_status names the fact status; details.operation the operation.',
});

/** The subject already has a current fact for the attribute: a correction supersedes it (D5). */
export const HOME_FACT_CURRENT_EXISTS = defineError({
  code: 'HOME_FACT_CURRENT_EXISTS',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A current fact already exists for this subject and attribute.',
  owner: LIFECYCLE_OWNER,
});

/** No stored fact of the property has the given id (a new fact is not yet stored, D9). */
export const HOME_FACT_NOT_FOUND = defineError({
  code: 'HOME_FACT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The fact was not found.',
  owner: LIFECYCLE_OWNER,
});

/** No system or equipment item of the property has the given id. */
export const HOME_SUBJECT_NOT_FOUND = defineError({
  code: 'HOME_SUBJECT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The system or equipment item was not found.',
  owner: LIFECYCLE_OWNER,
});

/**
 * The source may not assert that status at creation (D4), the fact does not start at its asserted
 * status, or the operation does not accept that source (a confirming source outside `confirmFact`).
 */
export const HOME_FACT_SOURCE_INVALID = defineError({
  code: 'HOME_FACT_SOURCE_INVALID',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The fact source does not allow that status.',
  owner: LIFECYCLE_OWNER,
});

/** A confirming source from an actor that is not a `user` (D4, D7). */
export const HOME_FACT_CONFIRMATION_ACTOR_INVALID = defineError({
  code: 'HOME_FACT_CONFIRMATION_ACTOR_INVALID',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'Only a person can confirm a fact.',
  owner: LIFECYCLE_OWNER,
});

/** The equipment category does not belong to its system's category, and is not `other` (D8). */
export const HOME_EQUIPMENT_CATEGORY_MISMATCH = defineError({
  code: 'HOME_EQUIPMENT_CATEGORY_MISMATCH',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The equipment category does not belong to the system category.',
  owner: LIFECYCLE_OWNER,
});

/**
 * The operation's actor is refused: an ADR-0012 violation, `anonymous`, or a `system` actor the
 * operation does not list (D9, D15).
 */
export const HOME_ACTOR_INVALID = defineError({
  code: 'HOME_ACTOR_INVALID',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The actor may not perform this operation.',
  owner: LIFECYCLE_OWNER,
});

/** The FIX-HOME-003 definitions, in D10 order. */
export const HOME_LIFECYCLE_ERRORS = Object.freeze([
  HOME_PROPERTY_TRANSITION_INVALID,
  HOME_PROPERTY_ARCHIVED,
  HOME_PROPERTY_ADDRESS_REQUIRED,
  HOME_FACT_TRANSITION_INVALID,
  HOME_FACT_CURRENT_EXISTS,
  HOME_FACT_NOT_FOUND,
  HOME_SUBJECT_NOT_FOUND,
  HOME_FACT_SOURCE_INVALID,
  HOME_FACT_CONFIRMATION_ACTOR_INVALID,
  HOME_EQUIPMENT_CATEGORY_MISMATCH,
  HOME_ACTOR_INVALID,
] as const);

// The application layer (FIX-HOME-002 decision D7) ----------------------------------------------

/**
 * A request body or path the application refuses before anything is read: a missing or malformed
 * field, or a field the operation does not define. `details.fields` names the fields at fault,
 * never their values (an address line, a serial number or a fact value never reaches an error); a
 * field the operation does not define is reported as `body`, never by the key the client sent.
 */
export const HOME_REQUEST_INVALID = defineError({
  code: 'HOME_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The request is not valid.',
  owner: 'FIX-HOME-002',
  description:
    'details.fields lists the names of the missing or malformed fields, never their values; a body with a field the operation does not define is reported as "body", never by the key sent.',
});

// Geography and the waitlist (FIX-HOME-006 decision D4) ----------------------------------------

const GEOGRAPHY_OWNER = 'FIX-HOME-006';

/**
 * The homeowner has not granted the waitlist consent (FD-14 amendment of 2026-11-02; OD-0011-3):
 * nothing is written. Granting it is a Customer & Identity command.
 */
export const HOME_WAITLIST_CONSENT_REQUIRED = defineError({
  code: 'HOME_WAITLIST_CONSENT_REQUIRED',
  category: 'CONFLICT',
  status: 422,
  retryable: false,
  message: 'Joining the waitlist needs the waitlist consent first.',
  owner: GEOGRAPHY_OWNER,
});

/**
 * The waitlist consent could not be read: the Customer & Identity query failed, timed out, could
 * not get a decision-pool connection in time, or answered something unknown (ADR-0011 S6, P1).
 * Fail closed, nothing written; a retry with the same key may succeed.
 */
export const HOME_WAITLIST_CONSENT_UNAVAILABLE = defineError({
  code: 'HOME_WAITLIST_CONSENT_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'The waitlist consent could not be checked. Try again.',
  owner: GEOGRAPHY_OWNER,
});

/** The ZIP code is in an open service region: the homeowner is served, so there is nothing to wait for. */
export const HOME_WAITLIST_AREA_SERVED = defineError({
  code: 'HOME_WAITLIST_AREA_SERVED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'Fixora already serves this area.',
  owner: GEOGRAPHY_OWNER,
});

/** No waitlist entry of the acting user has the given id (another user's entry answers the same). */
export const HOME_WAITLIST_ENTRY_NOT_FOUND = defineError({
  code: 'HOME_WAITLIST_ENTRY_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The waitlist entry was not found.',
  owner: GEOGRAPHY_OWNER,
});

/** No market, service region or community has the given id. */
export const HOME_GEOGRAPHY_NOT_FOUND = defineError({
  code: 'HOME_GEOGRAPHY_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The market, service region or community was not found.',
  owner: GEOGRAPHY_OWNER,
});

/** Opening an open service region, or closing a closed one. `details.current_status`. */
export const HOME_SERVICE_REGION_TRANSITION_INVALID = defineError({
  code: 'HOME_SERVICE_REGION_TRANSITION_INVALID',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The service region cannot move to that state.',
  owner: GEOGRAPHY_OWNER,
  description: 'details.current_status names the region state (OPEN or CLOSED).',
});

/**
 * A ZIP code of the new coverage already belongs to another service region (D1): a ZIP is in at
 * most one region. The value is never echoed.
 */
export const HOME_POSTAL_CODE_COVERED = defineError({
  code: 'HOME_POSTAL_CODE_COVERED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A ZIP code in the list already belongs to another service region.',
  owner: GEOGRAPHY_OWNER,
});

/**
 * A waitlist deletion re-open reached the intent before the veto it follows (FIX-HOME-007; the
 * DIAGNOSIS_DELETION_OUT_OF_ORDER precedent). Consumer-only, retryable: on no route list.
 */
export const HOME_WAITLIST_DELETION_OUT_OF_ORDER = defineError({
  code: 'HOME_WAITLIST_DELETION_OUT_OF_ORDER',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'A deletion decision arrived before the decision it follows. Try again.',
  owner: GEOGRAPHY_OWNER,
});

/** The FIX-HOME-006 definitions, in D4 order. */
export const HOME_GEOGRAPHY_ERRORS = Object.freeze([
  HOME_WAITLIST_CONSENT_REQUIRED,
  HOME_WAITLIST_CONSENT_UNAVAILABLE,
  HOME_WAITLIST_AREA_SERVED,
  HOME_WAITLIST_ENTRY_NOT_FOUND,
  HOME_GEOGRAPHY_NOT_FOUND,
  HOME_SERVICE_REGION_TRANSITION_INVALID,
  HOME_POSTAL_CODE_COVERED,
] as const);

// The warranty and maintenance records (FIX-HOME-009 plan D-5, D-18) ----------------------------

const RECORDS_OWNER = 'FIX-HOME-009';

/**
 * The warranty entry or maintenance record a correction names does not exist for this property (an
 * unknown id, or a record of another property: the same answer, so an id reveals nothing). Neutral
 * fixed text (OD-W7-13): no warranty or maintenance wording.
 */
export const HOME_RECORD_NOT_FOUND = defineError({
  code: 'HOME_RECORD_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The record was not found.',
  owner: RECORDS_OWNER,
});

/**
 * The record a correction names has already been corrected: a record has at most one successor
 * (D-5), so the client re-reads the list and corrects the current record.
 */
export const HOME_RECORD_SUPERSEDED = defineError({
  code: 'HOME_RECORD_SUPERSEDED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The record has already been corrected.',
  owner: RECORDS_OWNER,
});

/** The FIX-HOME-009 definitions. */
export const HOME_RECORD_ERRORS = Object.freeze([
  HOME_RECORD_NOT_FOUND,
  HOME_RECORD_SUPERSEDED,
] as const);

/** Every error definition of this domain, for a bootstrap's or tool's catalog composition. */
export const HOME_ERRORS = Object.freeze([
  HOME_PROPERTY_NOT_FOUND,
  HOME_WRITE_REJECTED,
  ...HOME_LIFECYCLE_ERRORS,
  HOME_REQUEST_INVALID,
  ...HOME_GEOGRAPHY_ERRORS,
  ...HOME_RECORD_ERRORS,
] as const);
