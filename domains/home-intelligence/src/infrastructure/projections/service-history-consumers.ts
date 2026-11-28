import type {
  EventEnvelope,
  PartInstalledPayloadV1,
  ServiceOutcomeRecordedPayloadV1,
  ServiceRequestedPayloadV1,
  TechnicianFindingRecordedPayloadV1,
  WorkCompletedPayloadV1,
} from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  type ProjectionProvenance,
  type ProjectionWrite,
  serviceHistoryProjection,
} from './service-history-projection.js';

/**
 * The completed-work learning consumers of Home Intelligence (FIX-HOME-008 plan D-1 to D-8, D-14;
 * OD-W7-08 option A: record the data, compute nothing; OD-W7-22 option A: the source record's actor,
 * `TECHNICIAN_CONFIRMED`, the work order as source reference, the consumer as the recording
 * mechanism). Each runs under `consumeOnce` in one transaction of `fixora-worker`'s runner, after the
 * runner validated the envelope against the registered schema (ADR-0011 E1); payload types come from
 * `@fixora/event-types`, never from the publisher's package.
 *
 * They write only the `home` service-history projections (ADR-0011 R2), never another domain's
 * table, never a `Property` row, and call no other domain: the property of a work order is learnt
 * from Fulfillment's `SERVICE_REQUESTED` (D-1), because a port on Service Execution or Fulfillment
 * would close a cycle (ADR-0011 S4). Nothing but identifiers, closed codes, counts and instants is
 * stored (D-2): the request's creator is kept on the request link only, so the read can apply
 * OD-W7-09's placeholder C; the Supply technician row, the assignment, the policy decision, the
 * evidence and every free text stay where they are. Actor and requester ids are pseudonymous person
 * references (G-HOME-008-2). These consumers write no equipment fact and publish no event (D-3,
 * D-9); the technician-confirmed equipment facts of `PART_INSTALLED` version 2 are
 * `equipment-fact-consumer.ts`'s (FIX-SVC-008, FIX-HOME-008 Part 2).
 *
 * Duplicate and out-of-order delivery: every record is inserted once under its own id and its links
 * and status are resolved on read (D-4, D-5). A payload that reached a handler malformed, an actor
 * that is neither a user nor a registered system actor, or a delivered copy that differs from the
 * stored record throws before or instead of any write, so the runner retries and, once the
 * attempts are spent, records the delivery for an operator (FIX-EVT-004; D-8).
 */
export const SERVICE_REQUESTED_CONSUMER = 'home-intelligence.service-requested';
export const WORK_COMPLETED_CONSUMER = 'home-intelligence.work-completed';
export const TECHNICIAN_FINDING_RECORDED_CONSUMER = 'home-intelligence.technician-finding-recorded';
export const PART_INSTALLED_CONSUMER = 'home-intelligence.part-installed';
export const SERVICE_OUTCOME_RECORDED_CONSUMER = 'home-intelligence.service-outcome-recorded';

/** The five consumer names, in the order the worker composes them. */
export const SERVICE_HISTORY_CONSUMERS: readonly string[] = Object.freeze([
  SERVICE_REQUESTED_CONSUMER,
  WORK_COMPLETED_CONSUMER,
  TECHNICIAN_FINDING_RECORDED_CONSUMER,
  PART_INSTALLED_CONSUMER,
  SERVICE_OUTCOME_RECORDED_CONSUMER,
]);

export const SERVICE_REQUESTED_EVENT_TYPE = 'fixora.marketplace_fulfillment.service_requested';
export const WORK_COMPLETED_EVENT_TYPE = 'fixora.service_execution.work_completed';
export const TECHNICIAN_FINDING_RECORDED_EVENT_TYPE =
  'fixora.service_execution.technician_finding_recorded';
export const PART_INSTALLED_EVENT_TYPE = 'fixora.service_execution.part_installed';
export const SERVICE_OUTCOME_RECORDED_EVENT_TYPE =
  'fixora.service_execution.service_outcome_recorded';

export interface ServiceHistoryConsumerOptions {
  /** Test-only: a registry replacing `SYSTEM_ACTORS`. */
  readonly registry?: SystemActorRegistry;
}

const OUTCOME_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** A payload read: each field checked before use; a `TypeError` names the consumer and the field. */
class PayloadReader {
  readonly #payload: Record<string, unknown>;
  readonly #consumer: string;

  constructor(event: EventEnvelope, consumer: string) {
    const payload: unknown = event.payload;
    if (!isRecord(payload)) throw new TypeError(`${consumer}: the payload is not an object`);
    this.#payload = payload;
    this.#consumer = consumer;
  }

  #fail(field: string): never {
    throw new TypeError(`${this.#consumer}: payload field ${field} is missing or invalid`);
  }

  uuid(field: string): string {
    const value = this.#payload[field];
    const lower = typeof value === 'string' ? value.toLowerCase() : value;
    if (!isUuid(lower)) this.#fail(field);
    return lower;
  }

  uuidOrNull(field: string): string | null {
    return this.#payload[field] === null ? null : this.uuid(field);
  }

  instant(field: string): Date {
    const value = this.#payload[field];
    const date = typeof value === 'string' ? new Date(value) : new Date(Number.NaN);
    if (!Number.isFinite(date.getTime())) this.#fail(field);
    return date;
  }

  count(field: string): number {
    const value = this.#payload[field];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) this.#fail(field);
    return value;
  }

  code(field: string, pattern: RegExp): string {
    const value = this.#payload[field];
    if (typeof value !== 'string' || !pattern.test(value)) this.#fail(field);
    return value;
  }
}

/**
 * The source record's actor (ADR-0012 R2 to R4): a user by internal id, or a registered system
 * actor. An anonymous actor never records work; anything else is refused before any write.
 */
function provenanceOf(
  event: EventEnvelope,
  consumer: string,
  recordedBy: string,
  registry: SystemActorRegistry,
): ProjectionProvenance {
  const actorId = typeof event.actor_id === 'string' ? event.actor_id.toLowerCase() : undefined;
  const eventId = typeof event.event_id === 'string' ? event.event_id.toLowerCase() : undefined;
  if (!isUuid(eventId)) throw new TypeError(`${consumer}: the event id is invalid`);
  if (!isUuid(actorId)) throw new TypeError(`${consumer}: the actor id is invalid`);
  const registered = registry.entries.find((entry) => entry.actor_id.toLowerCase() === actorId);
  const actorType: 'user' | 'system' | undefined =
    event.actor_type === 'user' && registered === undefined
      ? 'user'
      : event.actor_type === 'system' && registered !== undefined && registered.kind !== 'anonymous'
        ? 'system'
        : undefined;
  if (actorType === undefined) {
    throw new TypeError(`${consumer}: the actor is not a user or a registered system`);
  }
  return {
    actorType,
    actorId,
    sourceEventId: eventId,
    recordedBy,
  };
}

const effect = (written: ProjectionWrite) => (written === 'inserted' ? 'applied' : 'skipped');

interface ConsumerSpec {
  readonly name: string;
  readonly eventType: string;
  /** The payload versions consumed; `[1]` unless named (FIX-SVC-008 D-5). */
  readonly versions?: readonly number[];
  readonly apply: (
    tx: Transaction,
    read: PayloadReader,
    provenance: ProjectionProvenance,
  ) => Promise<ProjectionWrite>;
}

const SPECS: readonly ConsumerSpec[] = Object.freeze([
  {
    // the property and the creator of a request (D-1; the creator for OD-W7-09 placeholder C,
    // D-10); every other field stays with Fulfillment
    name: SERVICE_REQUESTED_CONSUMER,
    eventType: SERVICE_REQUESTED_EVENT_TYPE,
    apply: (tx, read, provenance) =>
      serviceHistoryProjection.recordRequestLink(tx, {
        ...provenance,
        serviceRequestId: read.uuid('service_request_id' satisfies keyof ServiceRequestedPayloadV1),
        propertyId: read.uuid('property_id' satisfies keyof ServiceRequestedPayloadV1),
        requesterUserId: read.uuid('requester_user_id' satisfies keyof ServiceRequestedPayloadV1),
        requestedAt: read.instant('requested_at' satisfies keyof ServiceRequestedPayloadV1),
      }),
  },
  {
    // the completed-work entry; the assignment, policy decision and evidence are not kept (D-2)
    name: WORK_COMPLETED_CONSUMER,
    eventType: WORK_COMPLETED_EVENT_TYPE,
    apply: (tx, read, provenance) =>
      serviceHistoryProjection.recordEntry(tx, {
        ...provenance,
        workOrderId: read.uuid('work_order_id' satisfies keyof WorkCompletedPayloadV1),
        serviceRequestId: read.uuid('service_request_id' satisfies keyof WorkCompletedPayloadV1),
        technicianCompletionId: read.uuid(
          'technician_completion_id' satisfies keyof WorkCompletedPayloadV1,
        ),
        completedAt: read.instant('completed_at' satisfies keyof WorkCompletedPayloadV1),
      }),
  },
  {
    // a reference to the finding, never its text (D-2, D-3)
    name: TECHNICIAN_FINDING_RECORDED_CONSUMER,
    eventType: TECHNICIAN_FINDING_RECORDED_EVENT_TYPE,
    apply: (tx, read, provenance) => {
      read.code(
        'source_type' satisfies keyof TechnicianFindingRecordedPayloadV1,
        /^TECHNICIAN_CONFIRMED$/,
      );
      return serviceHistoryProjection.recordFinding(tx, {
        ...provenance,
        findingId: read.uuid('finding_id' satisfies keyof TechnicianFindingRecordedPayloadV1),
        workOrderId: read.uuid('work_order_id' satisfies keyof TechnicianFindingRecordedPayloadV1),
        observedAt: read.instant('observed_at' satisfies keyof TechnicianFindingRecordedPayloadV1),
        supersedesFindingId: read.uuidOrNull(
          'supersedes_finding_id' satisfies keyof TechnicianFindingRecordedPayloadV1,
        ),
      });
    },
  },
  {
    // FIX-SVC-008 D-5: version 2 is version 1 plus the request, the equipment and the identifiers;
    // the projection reads the version 1 fields of either and stores no identifier (D-2)
    name: PART_INSTALLED_CONSUMER,
    eventType: PART_INSTALLED_EVENT_TYPE,
    versions: [1, 2],
    apply: (tx, read, provenance) =>
      serviceHistoryProjection.recordInstalledPart(tx, {
        ...provenance,
        installedPartId: read.uuid('installed_part_id' satisfies keyof PartInstalledPayloadV1),
        workOrderId: read.uuid('work_order_id' satisfies keyof PartInstalledPayloadV1),
        workTaskId: read.uuidOrNull('work_task_id' satisfies keyof PartInstalledPayloadV1),
        quantity: read.count('quantity' satisfies keyof PartInstalledPayloadV1),
        installedAt: read.instant('installed_at' satisfies keyof PartInstalledPayloadV1),
        supersedesInstalledPartId: read.uuidOrNull(
          'supersedes_installed_part_id' satisfies keyof PartInstalledPayloadV1,
        ),
      }),
  },
  {
    name: SERVICE_OUTCOME_RECORDED_CONSUMER,
    eventType: SERVICE_OUTCOME_RECORDED_EVENT_TYPE,
    apply: (tx, read, provenance) =>
      serviceHistoryProjection.recordOutcome(tx, {
        ...provenance,
        serviceOutcomeId: read.uuid(
          'service_outcome_id' satisfies keyof ServiceOutcomeRecordedPayloadV1,
        ),
        workOrderId: read.uuid('work_order_id' satisfies keyof ServiceOutcomeRecordedPayloadV1),
        outcomeCode: read.code(
          'outcome_code' satisfies keyof ServiceOutcomeRecordedPayloadV1,
          OUTCOME_CODE,
        ),
        recordedAt: read.instant('recorded_at' satisfies keyof ServiceOutcomeRecordedPayloadV1),
        supersedesOutcomeId: read.uuidOrNull(
          'supersedes_outcome_id' satisfies keyof ServiceOutcomeRecordedPayloadV1,
        ),
      }),
  },
]);

/** The five consumers (D-15: composed by `fixora-worker`). */
export function createServiceHistoryConsumers(
  options: ServiceHistoryConsumerOptions = {},
): readonly EventConsumer[] {
  const registry = options.registry ?? SYSTEM_ACTORS;
  return Object.freeze(
    SPECS.map((spec) => {
      const recordedBy = systemActorId(spec.name, registry);
      return defineEventConsumer({
        name: spec.name,
        eventType: spec.eventType,
        versions: [...(spec.versions ?? [1])],
        async handle(tx, event: EventEnvelope) {
          const read = new PayloadReader(event, spec.name);
          const provenance = provenanceOf(event, spec.name, recordedBy, registry);
          return effect(await spec.apply(tx, read, provenance));
        },
      });
    }),
  );
}
