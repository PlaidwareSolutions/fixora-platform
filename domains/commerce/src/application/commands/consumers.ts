import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { COMMERCE_CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import type {
  ClaimHoldChange,
  ClaimHoldInput,
  ConsumedFactRepository,
  ServiceFactKind,
} from '../../domain/aggregates/model.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { RELEASE_HOLD_ACTOR, commerceSystemActor } from './actors.js';
import { askForRelease } from './hold-release.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * The Commerce consumers of specification section 10 (FIX-COM-004 plan D-8 to D-10; ADR-0011 T3,
 * E1). Each is declared in the shape of `EventConsumer` of `@fixora/platform-idempotency` (D-2: no
 * package dependency), and the worker wraps it with `defineEventConsumer`: the runner validates the
 * envelope against the registered schema, then runs `handle` under `consumeOnce` in a transaction of
 * its own, so a redelivery is refused before the handler and the effects commit with the marker.
 *
 * A consumer reads only the fields it needs and validates each (a malformed value throws before any
 * write: the runner retries and then records the delivery in `platform.job_failures`). It writes only
 * `commerce` tables and the audit row of a hold; it calls no other domain and no provider, and
 * applies nothing a decision does not allow.
 */

/** The envelope fields a Commerce consumer may read (the canonical envelope, structurally). */
export interface CommerceConsumedEvent {
  readonly event_id: string;
  readonly event_type: string;
  readonly event_version: number;
  readonly occurred_at: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export type CommerceConsumerEffect = 'applied' | 'held' | 'skipped';

export interface CommerceEventConsumer {
  /** `commerce.<handler>`; its processed events are its own namespace. */
  readonly name: string;
  readonly eventType: string;
  readonly versions: readonly number[];
  handle(tx: Transaction, event: CommerceConsumedEvent): Promise<CommerceConsumerEffect>;
}

export const COMMERCE_CONSUMER_NAMES = Object.freeze({
  SCOPE_CONFIRMED: 'commerce.scope-confirmed',
  SCOPE_CHANGE_APPROVED: 'commerce.scope-change-approved',
  WORK_COMPLETED: 'commerce.work-completed',
  CUSTOMER_SIGNED_OFF: 'commerce.customer-signed-off',
  CLAIM_OPENED: 'commerce.claim-opened',
  CLAIM_CLOSED: 'commerce.claim-closed',
  ELIGIBILITY_BLOCK_CREATED: 'commerce.eligibility-block-created',
  WORK_ORDER_CANCELLED: 'commerce.work-order-cancelled',
} as const);

class MalformedEvent extends TypeError {}

/** A payload uuid, lower-cased; anything else throws before any write. */
function uuidField(payload: Readonly<Record<string, unknown>>, field: string): string {
  const value = payload[field];
  const lowered = typeof value === 'string' ? value.toLowerCase() : value;
  if (!isUuid(lowered)) throw new MalformedEvent(`commerce consumer: ${field} is not a uuid`);
  return lowered;
}

function instantField(payload: Readonly<Record<string, unknown>>, field: string): Date {
  const value = payload[field];
  const at = typeof value === 'string' ? new Date(value) : undefined;
  if (at === undefined || Number.isNaN(at.getTime())) {
    throw new MalformedEvent(`commerce consumer: ${field} is not an instant`);
  }
  return at;
}

function payloadOf(event: CommerceConsumedEvent): Readonly<Record<string, unknown>> {
  if (!isRecord(event) || !isRecord(event.payload)) {
    throw new MalformedEvent('commerce consumer: the event has no payload');
  }
  return event.payload;
}

function eventIdOf(event: CommerceConsumedEvent): string {
  const lowered = typeof event.event_id === 'string' ? event.event_id.toLowerCase() : undefined;
  if (!isUuid(lowered)) throw new MalformedEvent('commerce consumer: event_id is not a uuid');
  return lowered;
}

function occurredAtOf(event: CommerceConsumedEvent): Date {
  const at = typeof event.occurred_at === 'string' ? new Date(event.occurred_at) : undefined;
  if (at === undefined || Number.isNaN(at.getTime())) {
    throw new MalformedEvent('commerce consumer: occurred_at is not an instant');
  }
  return at;
}

/** A consumer that applies nothing, by decision: it reads no field and writes nothing (D-8). */
function nothingToApply(name: string, eventType: string, versions: readonly number[]) {
  return Object.freeze<CommerceEventConsumer>({
    name,
    eventType,
    versions: Object.freeze([...versions]),
    // the transaction, the envelope and its payload are deliberately not read
    handle: () => Promise.resolve('skipped' as const),
  });
}

function claimInput(event: CommerceConsumedEvent): ClaimHoldInput {
  const payload = payloadOf(event);
  return Object.freeze({
    claimId: uuidField(payload, 'claim_id'),
    workOrderId: uuidField(payload, 'work_order_id'),
    serviceRequestId: uuidField(payload, 'service_request_id'),
    eventId: eventIdOf(event),
    at: occurredAtOf(event),
  });
}

/**
 * D-9: places or releases exactly the event's claim hold, and audits every row it writes.
 *
 * `CLAIM_CLOSED` is read at versions 1 and 2 (founder round 31, OD-RISK-009-05 option A; the
 * FIX-RISK-009 withdrawal plan, Part A): version 2 adds `closed_reason` (`DECIDED` or
 * `WITHDRAWN_IN_ERROR`) and makes the two codes nullable. Both versions carry the same three ids,
 * which are all this consumer reads, so there is one release path whatever the reason (the owner's
 * "one path that releases a payout hold"). Version 1 stays listed: a version 1 event published or
 * parked before the producer moves to version 2 must still release its hold, and a worker that does
 * not list a version records it as a contract violation and its sweep settles the row unapplied.
 */
const CLAIM_HOLD_VERSIONS = Object.freeze({
  CLAIM_OPENED: Object.freeze([1]),
  CLAIM_CLOSED: Object.freeze([1, 2]),
});

function claimHoldConsumer(
  runtime: CommerceRuntime,
  facts: ConsumedFactRepository,
  which: 'CLAIM_OPENED' | 'CLAIM_CLOSED',
): CommerceEventConsumer {
  const name = COMMERCE_CONSUMER_NAMES[which];
  const actor = commerceSystemActor(name);
  return Object.freeze<CommerceEventConsumer>({
    name,
    eventType: COMMERCE_CONSUMED_EVENT_TYPES[which],
    versions: CLAIM_HOLD_VERSIONS[which],
    async handle(tx, event) {
      const input = claimInput(event);
      const change: ClaimHoldChange =
        which === 'CLAIM_OPENED'
          ? await facts.placeClaimHold(tx, input)
          : await facts.releaseClaimHold(tx, input);
      if (change === 'ALREADY') return 'skipped';
      // Commerce section 18: holds and releases are audited (ids and the change only)
      await runtime.audit(tx, {
        actor: { type: actor.type, id: actor.id },
        action: which === 'CLAIM_OPENED' ? 'payout.claim-hold.place' : 'payout.claim-hold.release',
        resource: { type: 'claim', id: input.claimId },
        after: { work_order_id: input.workOrderId, change },
      });
      return 'applied';
    },
  });
}

/** D-10: records the completion or sign-off fact, append only. */
function serviceFactConsumer(
  facts: ConsumedFactRepository,
  which: 'WORK_COMPLETED' | 'CUSTOMER_SIGNED_OFF',
): CommerceEventConsumer {
  const subjectField =
    which === 'WORK_COMPLETED' ? 'technician_completion_id' : 'customer_signoff_id';
  const instant = which === 'WORK_COMPLETED' ? 'completed_at' : 'signed_off_at';
  const kind: ServiceFactKind = which;
  return Object.freeze<CommerceEventConsumer>({
    name: COMMERCE_CONSUMER_NAMES[which],
    eventType: COMMERCE_CONSUMED_EVENT_TYPES[which],
    versions: Object.freeze([1]),
    async handle(tx, event) {
      const payload = payloadOf(event);
      const recorded = await facts.recordServiceFact(tx, {
        kind,
        subjectId: uuidField(payload, subjectField),
        workOrderId: uuidField(payload, 'work_order_id'),
        eventId: eventIdOf(event),
        occurredAt: instantField(payload, instant),
      });
      return recorded === 'RECORDED' ? 'applied' : 'skipped';
    },
  });
}

/**
 * G-COM-004-1 step 3 (ADR-0023 RH-3): the ask for the release is recorded with the event, so no charge
 * is possible from here on. Nothing is sent here: the regular check does that, after asking again what
 * became of the job. A work order cannot be cancelled once its work was completed (Service Execution
 * specification section 5), so the event itself says that the company did not finish. Whether work was
 * started it does not say: the check asks that before the send, and takes the ask back (`jobEndOf`). When a charge or an
 * open request is in the way, nothing is written: the regular check looks at that payment again.
 */
function workOrderCancelledConsumer(runtime: CommerceRuntime): CommerceEventConsumer {
  return Object.freeze<CommerceEventConsumer>({
    name: COMMERCE_CONSUMER_NAMES.WORK_ORDER_CANCELLED,
    eventType: COMMERCE_CONSUMED_EVENT_TYPES.WORK_ORDER_CANCELLED,
    versions: Object.freeze([1]),
    async handle(tx, event) {
      const payload = payloadOf(event);
      const workOrderId = uuidField(payload, 'work_order_id');
      if (payload.state !== 'CANCELLED') {
        throw new MalformedEvent('commerce consumer: state is not CANCELLED');
      }
      let asked = false;
      for (const payment of await runtime.payments.listPaymentsForWorkOrder(tx, workOrderId)) {
        // only a worker that can call the provider which holds the money asks: another one could never
        // send it, and the payment would wait in VOID_PENDING. The check of the right worker finds it
        if (payment.provider !== runtime.providers?.provider) continue;
        const release = await askForRelease(runtime, tx, payment.id, RELEASE_HOLD_ACTOR);
        if (release.kind === 'ASKED') asked = true;
      }
      return asked ? 'applied' : 'skipped';
    },
  });
}

/** The eight consumers, in specification section 10 order. */
export function createCommerceConsumers(
  runtime: CommerceRuntime,
  facts: ConsumedFactRepository,
): readonly CommerceEventConsumer[] {
  const types = COMMERCE_CONSUMED_EVENT_TYPES;
  const names = COMMERCE_CONSUMER_NAMES;
  return Object.freeze([
    // FIX-SVC-006 hand-off: version 2 only (version 1 is no longer published). Nothing to apply:
    // OD-COM-002-01 is open (the payer creates the payment, placeholder A), and a raised hold is the
    // payer's AdjustAuthorization (OD-W6-18 A); no priced approval counts as consent to a charge
    // until the price is shown at the decision (FIX-TECH-021 review MINOR-1)
    nothingToApply(names.SCOPE_CONFIRMED, types.SCOPE_CONFIRMED, [2]),
    nothingToApply(names.SCOPE_CHANGE_APPROVED, types.SCOPE_CHANGE_APPROVED, [2]),
    serviceFactConsumer(facts, 'WORK_COMPLETED'),
    serviceFactConsumer(facts, 'CUSTOMER_SIGNED_OFF'),
    claimHoldConsumer(runtime, facts, 'CLAIM_OPENED'),
    claimHoldConsumer(runtime, facts, 'CLAIM_CLOSED'),
    // G-COM-004-2: whether a matching block is a payout risk hold is OD-W6-07's, and its clearance
    // is not consumed (section 10), so nothing is recorded
    nothingToApply(names.ELIGIBILITY_BLOCK_CREATED, types.ELIGIBILITY_BLOCK_CREATED, [1]),
    workOrderCancelledConsumer(runtime),
  ]);
}
