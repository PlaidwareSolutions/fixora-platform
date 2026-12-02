import { AppError } from '@fixora/platform-errors';

import type { EventProjection, ProjectionStateChange } from '../aggregates/model.js';
import {
  INTELLIGENCE_PROJECTION_INCOMPLETE,
  INTELLIGENCE_PROJECTION_NOT_CURRENT,
} from '../errors/intelligence-rule-errors.js';
import { isCode, isDate, isRecord, isUuid } from '../value-objects/checks.js';
import { isProjectionState } from '../value-objects/vocabulary.js';
import { mintChange } from './changes.js';
import { type TransitionRecord, assertLoadedRoot, moveTarget, record } from './common.js';
import {
  PROJECTION_MACHINE,
  type ProjectionOperation,
  SERVABLE_PROJECTION_STATE,
} from './transitions.js';

/**
 * The `Projection` operations (FIX-INT-003 plan section 3, decisions D-3, D-7, D-8). Pure functions
 * of the loaded projection and explicit inputs, each returning the minted change to save under the
 * version and state it read and one transition record, or throwing having written nothing. The
 * table is checked first, so an illegal pair is always `INTELLIGENCE_INVALID_STATE_TRANSITION`.
 *
 * Invariant 6 (decision D-8): a build or rebuild becomes `CURRENT` only when complete, that is when
 * the projection's watermark is exactly the newest source event the caller read from its source in
 * the same transaction (`SourceHead`). Entering `REBUILDING` clears the watermark (FIX-INT-001 D-5),
 * so a rebuild is complete only once it has re-applied up to the head; until then the projection is
 * `REBUILDING`, never served as current, and its old content is not replaced.
 */

export interface ProjectionMove {
  readonly change: ProjectionStateChange;
  readonly transition: TransitionRecord;
}

/**
 * The caller's account of the newest canonical event the projection must have applied, read from
 * the source in the transaction of the move: `EMPTY` when the source has none, otherwise that event
 * by reference and its instant. Anything else (absent, `null`, a partial object) is unknown, and an
 * unknown head never completes a build (section 17: ambiguity never becomes success).
 */
export type SourceHead =
  | { readonly kind: 'EMPTY' }
  | { readonly kind: 'AT'; readonly eventId: string; readonly occurredAt: Date };

/** The exact key set of a head: a missing or an extra key makes it unknown. */
const hasKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).sort().join() === [...keys].sort().join();

const isSourceHead = (value: unknown): value is SourceHead => {
  if (!isRecord(value)) return false;
  if (value.kind === 'EMPTY') return hasKeys(value, ['kind']);
  return (
    value.kind === 'AT' &&
    hasKeys(value, ['kind', 'eventId', 'occurredAt']) &&
    isUuid(value.eventId) &&
    isDate(value.occurredAt)
  );
};

function assertProjection(value: unknown, operation: string): asserts value is EventProjection {
  assertLoadedRoot(value, operation, 'projection', isProjectionState);
  const p = value as Record<string, unknown>;
  if (!isCode(p.projectionKey)) {
    throw new TypeError(`${operation}: projection.projectionKey must be an upper-case code`);
  }
  const both =
    (p.lastSourceEventId === null && p.lastSourceOccurredAt === null) ||
    (isUuid(p.lastSourceEventId) && isDate(p.lastSourceOccurredAt));
  if (!both) {
    throw new TypeError(`${operation}: projection watermark must be both present or both absent`);
  }
}

function move(projection: EventProjection, operation: ProjectionOperation): ProjectionMove {
  const to = moveTarget(PROJECTION_MACHINE, projection.state, operation);
  return Object.freeze({
    change: mintChange({
      id: projection.id,
      expectedVersion: projection.version,
      expectedState: projection.state,
      state: to,
    }),
    transition: record(PROJECTION_MACHINE, operation, projection, projection.state, to),
  });
}

/** Invariant 6: the watermark is exactly the head, or both are empty. */
export function assertComplete(projection: EventProjection, head: unknown): void {
  if (!isSourceHead(head)) {
    throw new AppError(INTELLIGENCE_PROJECTION_INCOMPLETE, {
      details: { reason: 'SOURCE_HEAD_UNKNOWN' },
    });
  }
  const atHead =
    head.kind === 'EMPTY'
      ? projection.lastSourceEventId === null && projection.lastSourceOccurredAt === null
      : projection.lastSourceEventId === head.eventId &&
        projection.lastSourceOccurredAt !== null &&
        projection.lastSourceOccurredAt.getTime() === head.occurredAt.getTime();
  if (!atHead) {
    throw new AppError(INTELLIGENCE_PROJECTION_INCOMPLETE, {
      details: { reason: 'WATERMARK_NOT_AT_HEAD' },
    });
  }
}

/** `PENDING -> CURRENT`: the first build has applied every source event (invariant 6). */
export function completeBuild(projection: EventProjection, head: SourceHead): ProjectionMove {
  const operation = 'completeBuild';
  assertProjection(projection, operation);
  moveTarget(PROJECTION_MACHINE, projection.state, operation);
  assertComplete(projection, head);
  return move(projection, operation);
}

/**
 * `CURRENT -> STALE`: the projection no longer reflects its source (a definition changed, a gap was
 * found; which conditions is FIX-INT-004's). It is marked, never served as current afterwards.
 */
export function markStale(projection: EventProjection): ProjectionMove {
  const operation = 'markStale';
  assertProjection(projection, operation);
  return move(projection, operation);
}

/**
 * `STALE -> REBUILDING`: the save clears the watermark (FIX-INT-001 D-5), and the derived rows may be
 * cleared only from now on (`clearFacts`, `clearMetricValues`).
 */
export function startRebuild(projection: EventProjection): ProjectionMove {
  const operation = 'startRebuild';
  assertProjection(projection, operation);
  return move(projection, operation);
}

/** `REBUILDING -> CURRENT`: only a complete rebuild replaces the projection (invariant 6). */
export function completeRebuild(projection: EventProjection, head: SourceHead): ProjectionMove {
  const operation = 'completeRebuild';
  assertProjection(projection, operation);
  moveTarget(PROJECTION_MACHINE, projection.state, operation);
  assertComplete(projection, head);
  return move(projection, operation);
}

/**
 * The read rule (the requirement's business rule): only a `CURRENT` projection is served as
 * current. A `STALE`, `PENDING` or `REBUILDING` one is refused with its state, so a caller can show
 * it as stale or not ready, never silently as current.
 */
export function servedAsCurrent(projection: EventProjection): EventProjection {
  assertProjection(projection, 'servedAsCurrent');
  if (projection.state !== SERVABLE_PROJECTION_STATE) {
    throw new AppError(INTELLIGENCE_PROJECTION_NOT_CURRENT, {
      details: { state: projection.state },
    });
  }
  return projection;
}
