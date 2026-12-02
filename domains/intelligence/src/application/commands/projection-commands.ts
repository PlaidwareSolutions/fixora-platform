import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { ProjectionCommandView } from '../../domain/aggregates/dto.js';
import type { EventProjection } from '../../domain/aggregates/model.js';
import { INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND } from '../../domain/errors/intelligence-errors.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { markStale, startRebuild } from '../../domain/state-machines/projection-operations.js';
import { SERVABLE_PROJECTION_STATE } from '../../domain/state-machines/transitions.js';
import { isCode, isVersionNumber } from '../../domain/value-objects/checks.js';
import {
  type IntelligenceRuntime,
  iso,
  observed,
  readBody,
  readReason,
  requestInvalid,
  requireExpectedVersion,
  userActor,
} from './runtime.js';

/**
 * `RebuildProjection` (FIX-INT-002 plan D-5; specification section 7; invariant 6). A staff member
 * asks for a projection to be rebuilt from canonical events, with the version they read and a
 * reason. The command moves the projection only through the FIX-INT-003 operations, saving each
 * minted change under the version and state it read: a `CURRENT` projection is first marked
 * `STALE` (`markStale`: the staff member's request is the staleness condition), then a `STALE` one
 * starts rebuilding (`startRebuild`), which clears the watermark. A `PENDING` or `REBUILDING` one is
 * refused by the machine (`INTELLIGENCE_INVALID_STATE_TRANSITION`; G-INT-003-1 for `PENDING`). In the
 * same transaction the old facts and metric values are cleared (allowed only while `REBUILDING`), so
 * the rebuild can replace the content only by re-deriving it (the FIX-INT-003 review m-2 condition
 * holds by construction). Re-applying the events and `completeRebuild` are the rebuild job's
 * (FIX-INT-004); until then the projection is not served as current and its reads show no value.
 * One audit row: the actor, the reason, the version read and the moves made.
 */
export interface RebuildProjectionInput {
  readonly actor: unknown;
  readonly projectionKey: unknown;
  /** The route's validated `expected_version` (FIX-API-004). */
  readonly expectedVersion: unknown;
  /** `{ expected_version, reason }`. */
  readonly body: unknown;
}

export interface ProjectionCommandResult {
  readonly outcome: 'changed';
  readonly aggregateId: string;
  readonly data: { readonly projection: ProjectionCommandView };
}

function projectionView(projection: EventProjection): ProjectionCommandView {
  return Object.freeze({
    projection_key: projection.projectionKey,
    state: projection.state,
    version: projection.version,
    state_changed_at: iso(projection.stateChangedAt),
  });
}

export async function rebuildProjectionCommand(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  input: RebuildProjectionInput,
): Promise<ProjectionCommandResult> {
  let projectionId: string | undefined;
  return observed(
    runtime,
    'RebuildProjection',
    { type: 'EventProjection', id: () => projectionId },
    async () => {
      const actor = userActor(input.actor, 'RebuildProjection');
      if (!isCode(input.projectionKey)) throw requestInvalid(['projection_key']);
      if (!isVersionNumber(input.expectedVersion)) throw requestInvalid(['expected_version']);
      const reason = readReason(readBody(input.body, ['expected_version', 'reason']));

      const read = await runtime.projections.findProjection(tx, input.projectionKey);
      if (read === undefined) throw new AppError(INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND);
      projectionId = read.id;
      requireExpectedVersion(read.version, input.expectedVersion);

      const transitions: TransitionRecord[] = [];
      let current = read;
      if (current.state === SERVABLE_PROJECTION_STATE) {
        const stale = markStale(current);
        current = await runtime.projections.saveProjectionState(tx, stale.change);
        transitions.push(stale.transition);
      }
      const rebuild = startRebuild(current);
      current = await runtime.projections.saveProjectionState(tx, rebuild.change);
      transitions.push(rebuild.transition);
      await runtime.projections.clearFacts(tx, current.id);
      await runtime.metrics.clearMetricValues(tx, current.id);

      await runtime.audit(tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'intelligence.projection.rebuild-started',
        resource: { type: 'event_projection', id: current.id },
        reason,
        before: { projection_key: read.projectionKey, state: read.state, version: read.version },
        after: {
          projection_key: current.projectionKey,
          state: current.state,
          version: current.version,
          operations: transitions.map((t) => t.operation),
        },
      });
      return Object.freeze({
        outcome: 'changed' as const,
        aggregateId: current.id,
        data: Object.freeze({ projection: projectionView(current) }),
      });
    },
  );
}
