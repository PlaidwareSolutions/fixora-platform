import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-GROW-001';

/**
 * The stable errors of the Growth repositories (FIX-GROW-001 decision D-18). Messages are fixed
 * text and no error carries `details` that could hold a user id, a property id or a segment value.
 * A stale save is `VERSION_CONFLICT` of `@fixora/platform-database` (409,
 * `details.current_version`), not a domain code. FIX-GROW-002 lists these in the API contract.
 */

const notFound = (code: string, message: string) =>
  defineError({
    code,
    category: 'NOT_FOUND',
    status: 404,
    retryable: false,
    message,
    owner: OWNER,
  });

export const GROWTH_AUDIENCE_DEFINITION_NOT_FOUND = notFound(
  'GROWTH_AUDIENCE_DEFINITION_NOT_FOUND',
  'The audience definition was not found.',
);
export const GROWTH_CAMPAIGN_NOT_FOUND = notFound(
  'GROWTH_CAMPAIGN_NOT_FOUND',
  'The campaign was not found.',
);
/** A child write named a version that is not one of the campaign's versions. */
export const GROWTH_CAMPAIGN_VERSION_NOT_FOUND = notFound(
  'GROWTH_CAMPAIGN_VERSION_NOT_FOUND',
  'The campaign version was not found.',
);
export const GROWTH_CAMPAIGN_RUN_NOT_FOUND = notFound(
  'GROWTH_CAMPAIGN_RUN_NOT_FOUND',
  'The campaign run was not found.',
);
export const GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND = notFound(
  'GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND',
  'The campaign recipient was not found.',
);
export const GROWTH_LIFECYCLE_STATE_NOT_FOUND = notFound(
  'GROWTH_LIFECYCLE_STATE_NOT_FOUND',
  'The lifecycle state was not found.',
);

/**
 * Invariant 4: the campaign version is referenced by a run, so its audience, trigger and rules
 * can no longer change (`campaign_versions_run_started` and the child guards). The caller creates
 * a new version; nothing was written.
 */
export const GROWTH_CAMPAIGN_VERSION_IMMUTABLE = defineError({
  code: 'GROWTH_CAMPAIGN_VERSION_IMMUTABLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The campaign version is used by a run and cannot change.',
  owner: OWNER,
});

/**
 * A write met a record that already holds the place it names: a version number, a trigger or a
 * rule code already on the version, a recipient already in the run, an attribution already
 * recorded for the event, a lifecycle state already present for the person, a run start or end
 * already written, a segment added to an audience already in use, a retried create, or a
 * recipient or lifecycle state that is no longer in the state the caller read. The caller re-reads
 * and decides; nothing was written.
 */
export const GROWTH_WRITE_CONFLICT = defineError({
  code: 'GROWTH_WRITE_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The growth record conflicts with one that already exists.',
  owner: OWNER,
});

/**
 * PostgreSQL refused a growth write that no repository outcome expects: a CHECK, NOT NULL, unique
 * or foreign key, or a guard trigger. The FIX-DATA-003 error stays on `cause` with its constraint
 * name for server-side diagnosis; the unit of work rolls back.
 */
export const GROWTH_WRITE_REJECTED = defineError({
  code: 'GROWTH_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A growth record could not be written.',
  owner: OWNER,
});

export const GROWTH_ERRORS = Object.freeze([
  GROWTH_AUDIENCE_DEFINITION_NOT_FOUND,
  GROWTH_CAMPAIGN_NOT_FOUND,
  GROWTH_CAMPAIGN_VERSION_NOT_FOUND,
  GROWTH_CAMPAIGN_RUN_NOT_FOUND,
  GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND,
  GROWTH_LIFECYCLE_STATE_NOT_FOUND,
  GROWTH_CAMPAIGN_VERSION_IMMUTABLE,
  GROWTH_WRITE_CONFLICT,
  GROWTH_WRITE_REJECTED,
]);
