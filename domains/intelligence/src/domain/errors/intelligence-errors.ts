import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-INT-001';

/**
 * The stable errors of the Intelligence repositories (FIX-INT-001 decision D-16). Messages are
 * fixed text and no error carries `details` that could hold a user id or a case id. A stale save is
 * `VERSION_CONFLICT` of `@fixora/platform-database` (409, `details.current_version`), not a domain
 * code. FIX-INT-002 lists these in the API contract.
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

const conflict = (code: string, message: string) =>
  defineError({
    code,
    category: 'CONFLICT',
    status: 409,
    retryable: false,
    message,
    owner: OWNER,
  });

export const INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND = notFound(
  'INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND',
  'The event projection was not found.',
);
export const INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND = notFound(
  'INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND',
  'The metric definition was not found.',
);
export const INTELLIGENCE_EXPERIMENT_NOT_FOUND = notFound(
  'INTELLIGENCE_EXPERIMENT_NOT_FOUND',
  'The experiment was not found.',
);
export const INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND = notFound(
  'INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND',
  'The model evaluation was not found.',
);

/**
 * OD-W9-11 A: no experiment runs on real people (`experiments_running_gated_check`). Nothing was
 * written; a live experiment needs the founder's approval and an expand migration.
 */
export const INTELLIGENCE_EXPERIMENT_GATED = conflict(
  'INTELLIGENCE_EXPERIMENT_GATED',
  'No experiment may run until a live experiment is approved.',
);

/**
 * A subject was assigned in an experiment that is not running
 * (`experiment_assignments_not_running`). Nothing was written.
 */
export const INTELLIGENCE_EXPERIMENT_NOT_RUNNING = conflict(
  'INTELLIGENCE_EXPERIMENT_NOT_RUNNING',
  'The experiment is not running.',
);

/**
 * Invariant 6: derived rows of a projection were cleared while it is not rebuilding
 * (`analytics_facts_not_rebuilding`, `metric_values_not_rebuilding`). Nothing was deleted.
 */
export const INTELLIGENCE_PROJECTION_NOT_REBUILDING = conflict(
  'INTELLIGENCE_PROJECTION_NOT_REBUILDING',
  'The projection is not rebuilding.',
);

/**
 * A write met a record that already holds the place it names: a projection key, a metric
 * definition version, an evaluation stage already recorded with other values, a retried create, or
 * a watermark that would move backwards. The caller re-reads and decides; nothing was written.
 */
export const INTELLIGENCE_WRITE_CONFLICT = conflict(
  'INTELLIGENCE_WRITE_CONFLICT',
  'The intelligence record conflicts with one that already exists.',
);

/**
 * PostgreSQL refused an intelligence write that no repository outcome expects: a CHECK, NOT NULL,
 * unique or foreign key, or a guard trigger. The FIX-DATA-003 error stays on `cause` with its
 * constraint name for server-side diagnosis; the unit of work rolls back.
 */
export const INTELLIGENCE_WRITE_REJECTED = defineError({
  code: 'INTELLIGENCE_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'An intelligence record could not be written.',
  owner: OWNER,
});

export const INTELLIGENCE_ERRORS = Object.freeze([
  INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND,
  INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND,
  INTELLIGENCE_EXPERIMENT_NOT_FOUND,
  INTELLIGENCE_MODEL_EVALUATION_NOT_FOUND,
  INTELLIGENCE_EXPERIMENT_GATED,
  INTELLIGENCE_EXPERIMENT_NOT_RUNNING,
  INTELLIGENCE_PROJECTION_NOT_REBUILDING,
  INTELLIGENCE_WRITE_CONFLICT,
  INTELLIGENCE_WRITE_REJECTED,
]);
