import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import {
  type ConsumerEffect,
  type EventConsumer,
  defineEventConsumer,
} from '@fixora/platform-idempotency';

import { OPERATIONAL_EVENT_COUNTS, PROJECTED_EVENT_TYPES } from '../../contracts/events.js';
import { derivedFact } from '../../domain/state-machines/invariant-rules.js';
import { sourceOf } from './event-fields.js';
import type { IntelligenceRuntime } from './runtime.js';

/**
 * `ProjectCanonicalEvents` (FIX-INT-004 plan D-1, D-2; specification section 16): eight consumers
 * under the platform consumer runner, one per event type the metric list counts. Each records one
 * fact in the `OPERATIONAL_EVENT_COUNTS` projection: the event's reference, its constant (the fact
 * type), its instant and the envelope's market. Nothing of the payload is read or kept.
 *
 * Idempotent twice: the platform marker (one per consumer and event) and the fact's own key (one
 * per projection, fact type and source event), so a redelivery and a rebuild's replay of the same
 * event record nothing more. Order does not matter: a fact is keyed by its event, and the watermark
 * is the jobs' (D-3), never moved here. The projection is locked `FOR SHARE`, so `ComputeMetrics`
 * and a rebuild (which lock it `FOR UPDATE`) never read the facts while one is landing. A consumer
 * writes no audit row and no event, so it has no system actor (D-16). It runs after the producer's
 * commit in a transaction of its own, on `intelligence` tables only (section 17).
 */

export const projectionConsumerName = (constant: string): string =>
  `intelligence.project-${constant.toLowerCase().replaceAll('_', '-')}`;

async function project(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
  name: string,
  constant: string,
): Promise<ConsumerEffect> {
  const source = sourceOf(event, name);
  const ensured = await runtime.projections.ensureProjection(tx, OPERATIONAL_EVENT_COUNTS);
  const projection = await runtime.projections.lockProjection(tx, ensured.id, 'SHARE');
  if (projection === undefined) throw new Error(`${name}: the projection cannot be locked`);
  const fact = derivedFact({
    eventProjectionId: projection.id,
    factType: constant,
    sourceEventId: source.eventId,
    sourceEventType: constant,
    occurredAt: source.occurredAt,
    marketId: source.marketId,
    serviceRegionId: null,
  });
  const { created } = await runtime.projections.recordFact(tx, fact);
  return created ? 'applied' : 'skipped';
}

/** The eight projection consumers (D-2), in the order of `PROJECTED_EVENT_TYPES`. */
export function createProjectionConsumers(runtime: IntelligenceRuntime): readonly EventConsumer[] {
  return Object.freeze(
    Object.entries(PROJECTED_EVENT_TYPES).map(([constant, eventType]) => {
      const name = projectionConsumerName(constant);
      return defineEventConsumer({
        name,
        eventType,
        versions: [1],
        handle: (tx, event) => project(runtime, tx, event, name, constant),
      });
    }),
  );
}
