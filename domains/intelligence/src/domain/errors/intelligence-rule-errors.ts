import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-INT-003';

/**
 * The stable refusals of the Intelligence state machines and invariant rules (FIX-INT-003 decision
 * D-11). Messages are fixed text; `details` hold closed values only (an aggregate name, a state, an
 * operation, a reason or a stage name), never a user id, a case id or an event id. A malformed
 * argument (not a loaded aggregate, a non-uuid subject) is the caller's `TypeError`, not one of
 * these. The OD-W9-11 gate and the not-running assignment reuse FIX-INT-001's
 * `INTELLIGENCE_EXPERIMENT_GATED` and `INTELLIGENCE_EXPERIMENT_NOT_RUNNING`; a stale save reuses
 * `INTELLIGENCE_WRITE_CONFLICT` or `VERSION_CONFLICT`. FIX-INT-002 lists them in the API contract.
 */

/** A (state, operation) pair the transition tables do not hold. `details`: aggregate, from, operation. */
export const INTELLIGENCE_INVALID_STATE_TRANSITION = defineError({
  code: 'INTELLIGENCE_INVALID_STATE_TRANSITION',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The intelligence record cannot make this state change from its current state.',
  owner: OWNER,
});

/**
 * A projection that is not `CURRENT` was asked for as current: a stale, pending or rebuilding
 * projection is never served as current. `details.state`: the state it is in.
 */
export const INTELLIGENCE_PROJECTION_NOT_CURRENT = defineError({
  code: 'INTELLIGENCE_PROJECTION_NOT_CURRENT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The projection is not current.',
  owner: OWNER,
});

/**
 * Invariant 6: a build or rebuild was declared done before it was complete. `details.reason`:
 * `SOURCE_HEAD_UNKNOWN` (no valid account of the newest source event was given) or
 * `WATERMARK_NOT_AT_HEAD` (the projection has not applied up to it). Nothing moved.
 */
export const INTELLIGENCE_PROJECTION_INCOMPLETE = defineError({
  code: 'INTELLIGENCE_PROJECTION_INCOMPLETE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The projection has not applied every source event yet.',
  owner: OWNER,
});

/** Invariant 2: a derived fact or value names no source event (`details.field`). */
export const INTELLIGENCE_SOURCE_EVENT_MISSING = defineError({
  code: 'INTELLIGENCE_SOURCE_EVENT_MISSING',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'A derived record must name the source events it was derived from.',
  owner: OWNER,
});

/**
 * Invariant 3: a metric value does not name the definition version it was computed with, names
 * another one, or does not have that version's kind. `details.reason`: `MISSING`, `OTHER_VERSION`
 * or `KIND_MISMATCH`.
 */
export const INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED = defineError({
  code: 'INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'A metric value must name the definition version it was computed with.',
  owner: OWNER,
});

/**
 * Lead item G-INT-001-2: no variant list and split is recorded for the experiment, or the one given
 * is not a valid list. `details.reason`: `ABSENT` or `MALFORMED`. No default split is assumed.
 */
export const INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED = defineError({
  code: 'INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'The variants of this experiment have not been decided.',
  owner: OWNER,
});

/**
 * Invariant 5: an evaluation write would merge two stages: one write carrying more than one stage,
 * or a stage naming the source event of the prediction or of another stage. `details.stage`: the
 * stage being written.
 */
export const INTELLIGENCE_STAGES_MERGED = defineError({
  code: 'INTELLIGENCE_STAGES_MERGED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'The evaluation stages must stay separate.',
  owner: OWNER,
});

export const INTELLIGENCE_RULE_ERRORS = Object.freeze([
  INTELLIGENCE_INVALID_STATE_TRANSITION,
  INTELLIGENCE_PROJECTION_NOT_CURRENT,
  INTELLIGENCE_PROJECTION_INCOMPLETE,
  INTELLIGENCE_SOURCE_EVENT_MISSING,
  INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED,
  INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED,
  INTELLIGENCE_STAGES_MERGED,
]);
