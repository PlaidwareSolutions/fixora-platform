import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type ConsumerEffect,
  type EventConsumer,
  defineEventConsumer,
} from '@fixora/platform-idempotency';
import { isRecord } from '@fixora/shared-types';

import {
  DIAGNOSTIC_RESULT_READY_EVENT_TYPE,
  ELIGIBILITY_BLOCK_CREATED_EVENT_TYPE,
  SERVICE_REQUEST_CANCELLED_EVENT_TYPE,
  TECHNICIAN_AVAILABILITY_CHANGED_EVENT_TYPE,
  TECHNICIAN_SUSPENDED_EVENT_TYPE,
} from '../../contracts/events.js';
import { FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS } from '../../domain/errors/fulfillment-rule-errors.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { endAssignment } from '../../domain/state-machines/assignment-operations.js';
import { cancelAppointment } from '../../domain/state-machines/appointment-operations.js';
import { isOpenOffer, withdrawOffer } from '../../domain/state-machines/job-offer-operations.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { ASSIGNED_TECHNICIAN_UNAVAILABLE } from '../../domain/value-objects/decisions.js';
import type { ServiceRequestState } from '../../domain/value-objects/vocabulary.js';
import {
  type FulfillmentJobRuntime,
  MAX_SWEEP_PAGES,
  derivedOperationId,
  systemActorOf,
} from './job-runtime.js';
import { withdrawAdmission } from './withdraw-admission.js';
import { claimOf, claimOperation, handOver } from './runtime.js';

/**
 * The five Fulfillment consumers (FIX-FUL-004 D-7, D-8, D-9; specification section 10; ADR-0011 T3,
 * E1, S4). Each runs inside `consumeOnce` in the runner's transaction, as its OWN registered consumer
 * actor, and writes only `fulfillment` rows through the owning commands and repositories. It reads no
 * other schema. Dedupe is twofold: the platform marker refuses a redelivery before the handler, and
 * every effect claims a durable operation key `(aggregate, derived uuid of consumer, event id,
 * subject)`, so a redelivery after the marker is gone, or two deliveries at once, change nothing.
 *
 * **Stale events only remove.** Nothing here admits, ranks, offers or assigns anyone: a suspension, a
 * block or an empty availability withdraws candidacy; a changed non-empty availability and a cleared
 * block change nothing (re-adding goes through a fresh Supply query at offer time). After a
 * withdrawal the request is re-offered by `DispatchRetry`, never inline.
 */

export const TECHNICIAN_SUSPENDED_CONSUMER = 'fulfillment.technician-suspended';
export const ELIGIBILITY_BLOCK_CREATED_CONSUMER = 'fulfillment.eligibility-block-created';
export const TECHNICIAN_AVAILABILITY_CHANGED_CONSUMER =
  'fulfillment.technician-availability-changed';
export const DIAGNOSTIC_RESULT_READY_CONSUMER = 'fulfillment.diagnostic-result-ready';
export const SERVICE_REQUEST_CANCELLED_CONSUMER = 'fulfillment.service-request-cancelled';

/** The consumers' registry keys are their names (system-actor registry: "a consumer's key is its consumer name"). */
export const FULFILLMENT_CONSUMER_NAMES = Object.freeze([
  TECHNICIAN_SUSPENDED_CONSUMER,
  ELIGIBILITY_BLOCK_CREATED_CONSUMER,
  TECHNICIAN_AVAILABILITY_CHANGED_CONSUMER,
  DIAGNOSTIC_RESULT_READY_CONSUMER,
  SERVICE_REQUEST_CANCELLED_CONSUMER,
] as const);

/** The closed codes the consumers record (decision rows and withdrawal reasons). */
export const CONSUMER_REASONS = Object.freeze({
  suspended: 'TECHNICIAN_SUSPENDED',
  blocked: 'ELIGIBILITY_BLOCKED',
  noAvailability: 'NO_AVAILABILITY',
  assignedUnavailable: ASSIGNED_TECHNICIAN_UNAVAILABLE,
  newDiagnosticResult: 'NEW_DIAGNOSTIC_RESULT',
  diagnosisUpdated: 'DIAGNOSIS_RESULT_UPDATED',
} as const);

const OPEN_FOR_CANDIDACY: readonly ServiceRequestState[] = ['MATCHING', 'OFFERING'];
const ASSIGNED: readonly ServiceRequestState[] = ['ASSIGNED', 'SCHEDULED'];
const OPEN_FOR_DIAGNOSIS: readonly ServiceRequestState[] = [
  'CREATED',
  'MATCHING',
  'OFFERING',
  'MANUAL_DISPATCH',
];

const eventIdOf = (name: string, event: EventEnvelope): string => {
  const id = typeof event.event_id === 'string' ? event.event_id.toLowerCase() : '';
  if (!isUuid(id)) throw new TypeError(`${name}: the event id is not a uuid`);
  return id;
};

const payloadOf = (name: string, event: EventEnvelope): Readonly<Record<string, unknown>> => {
  if (!isRecord(event.payload)) throw new TypeError(`${name}: the payload is not an object`);
  return event.payload;
};

const uuidField = (
  name: string,
  payload: Readonly<Record<string, unknown>>,
  field: string,
): string => {
  const value = payload[field];
  if (!isUuid(value)) throw new TypeError(`${name}: ${field} is not a uuid`);
  return value;
};

/**
 * Removes a technician's candidacy on every open request and flags each assigned request that is
 * theirs. Returns `applied` when it changed anything, `skipped` when there was nothing to do.
 */
async function removeCandidacy(
  deps: FulfillmentJobRuntime,
  tx: Transaction,
  input: {
    readonly consumer: string;
    readonly eventId: string;
    readonly technicianId: string;
    readonly reasonCode: string;
    /** Whether an assigned technician's requests are flagged for a person (D-9). */
    readonly flagAssigned: boolean;
  },
): Promise<ConsumerEffect> {
  const { runtime, jobs } = deps;
  const actor = systemActorOf(runtime, input.consumer);
  let changed = false;

  // 1. admissions (and, with them, open offers) on requests still being matched
  const seen = new Set<string>();
  for (let page = 0; page < MAX_SWEEP_PAGES; page += 1) {
    const admissions = (
      await jobs.listOpenAdmissionsOfTechnician(tx, {
        technicianId: input.technicianId,
        states: OPEN_FOR_CANDIDACY,
        limit: 100,
      })
    ).filter((a) => !seen.has(a.candidateId));
    if (admissions.length === 0) break;
    for (const admission of admissions) {
      seen.add(admission.candidateId);
      try {
        const result = await withdrawAdmission(runtime, tx, {
          actor,
          operationId: derivedOperationId(input.consumer, input.eventId, admission.candidateId),
          requestId: admission.serviceRequestId,
          candidateId: admission.candidateId,
          reasonCode: input.reasonCode,
        });
        if (result.outcome === 'changed') changed = true;
      } catch (error) {
        // an admission already carrying the request's active assignment is handled below, never a failure
        if (error instanceof AppError && error.code === FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS.code)
          continue;
        throw error;
      }
    }
  }

  // 2. requests already assigned to them: no automatic reassignment (A-9), a decision a person sees
  if (input.flagAssigned) {
    const flagged = new Set<string>();
    for (let page = 0; page < MAX_SWEEP_PAGES; page += 1) {
      const requests = (
        await jobs.listAssignedRequestsOfTechnician(tx, {
          technicianId: input.technicianId,
          states: ASSIGNED,
          limit: 100,
        })
      ).filter((r) => !flagged.has(r.id));
      if (requests.length === 0) break;
      for (const request of requests) {
        flagged.add(request.id);
        const recorded = await claimOperation(
          runtime,
          tx,
          { type: 'ServiceRequest', id: request.id },
          derivedOperationId(input.consumer, input.eventId, request.id),
          'FlagAssignedTechnicianUnavailable',
        );
        if (!recorded) continue;
        await runtime.decisions.appendDecision(tx, {
          serviceRequestId: request.id,
          technicianId: input.technicianId,
          decisionCode: CONSUMER_REASONS.assignedUnavailable,
          reasonCodes: [input.reasonCode],
          evaluatedAt: runtime.clock(),
        });
        changed = true;
      }
    }
  }
  return changed ? 'applied' : 'skipped';
}

function consumer(
  name: string,
  eventType: string,
  version: number,
  handle: (tx: Transaction, event: EventEnvelope) => Promise<ConsumerEffect>,
): EventConsumer {
  return defineEventConsumer({ name, eventType, versions: [version], handle });
}

/**
 * The sweep of a request that is already `CANCELLED` (decision D-3): withdraws any open offer, ends the
 * active assignment and cancels any live appointment, request claim first. An event never cancels a
 * request: that is the owning command's change of state, so any other state is `skipped`.
 */
async function sweepCancelledRequest(
  deps: FulfillmentJobRuntime,
  tx: Transaction,
  input: { readonly consumer: string; readonly eventId: string; readonly requestId: string },
): Promise<ConsumerEffect> {
  const { runtime } = deps;
  const actor = systemActorOf(runtime, input.consumer);
  const request = await runtime.requests.loadServiceRequest(tx, input.requestId);
  if (request?.state !== 'CANCELLED') return 'skipped';
  const recorded = await claimOperation(
    runtime,
    tx,
    { type: 'ServiceRequest', id: request.id },
    derivedOperationId(input.consumer, input.eventId, request.id),
    'SweepCancelledRequest',
  );
  if (!recorded) return 'skipped';
  const now = runtime.clock();
  const offers = (await runtime.offers.listOffersForRequest(tx, request.id)).filter(isOpenOffer);
  const active = await runtime.assignments.loadActiveAssignment(tx, request.id);
  const appointments = (
    await runtime.appointments.listAppointmentsForRequest(tx, request.id)
  ).filter((a) => a.state === 'UNSCHEDULED' || a.state === 'SCHEDULED' || a.state === 'CONFIRMED');
  if (offers.length === 0 && active === undefined && appointments.length === 0) return 'skipped';
  // the claim first (plan section 5.2), then offers, assignment and appointments
  const saved = await runtime.requests.saveServiceRequest(tx, claimOf(request));
  const records: TransitionRecord[] = [];
  for (const offer of offers) {
    const withdrawal = withdrawOffer(offer, { reasonCode: 'REQUEST_CANCELLED' });
    await runtime.offers.saveJobOffer(tx, withdrawal.change);
    records.push(withdrawal.transition);
  }
  if (active !== undefined) {
    const ended = endAssignment(active, { request: saved, endedAt: now });
    await runtime.assignments.endAssignment(tx, ended.end);
    records.push(ended.transition);
  }
  for (const appointment of appointments) {
    const cancelled = cancelAppointment(appointment, { request: saved, now });
    await runtime.appointments.saveAppointment(tx, cancelled.change);
    records.push(cancelled.transition);
  }
  await handOver(runtime, tx, 'SweepCancelledRequest', records, actor);
  return 'applied';
}

export function createFulfillmentConsumers(deps: FulfillmentJobRuntime): readonly EventConsumer[] {
  const { runtime, jobs } = deps;

  return Object.freeze([
    consumer(TECHNICIAN_SUSPENDED_CONSUMER, TECHNICIAN_SUSPENDED_EVENT_TYPE, 1, (tx, event) => {
      const payload = payloadOf(TECHNICIAN_SUSPENDED_CONSUMER, event);
      return removeCandidacy(deps, tx, {
        consumer: TECHNICIAN_SUSPENDED_CONSUMER,
        eventId: eventIdOf(TECHNICIAN_SUSPENDED_CONSUMER, event),
        technicianId: uuidField(TECHNICIAN_SUSPENDED_CONSUMER, payload, 'technician_id'),
        reasonCode: CONSUMER_REASONS.suspended,
        flagAssigned: true,
      });
    }),

    consumer(
      ELIGIBILITY_BLOCK_CREATED_CONSUMER,
      ELIGIBILITY_BLOCK_CREATED_EVENT_TYPE,
      1,
      (tx, event) => {
        const payload = payloadOf(ELIGIBILITY_BLOCK_CREATED_CONSUMER, event);
        // a contractor block names no technician, and Fulfillment may not read Supply to expand it: the
        // offer-time fresh assessment is the safety net (decision D-8)
        if (payload.subject_type !== 'technician') return Promise.resolve('skipped');
        return removeCandidacy(deps, tx, {
          consumer: ELIGIBILITY_BLOCK_CREATED_CONSUMER,
          eventId: eventIdOf(ELIGIBILITY_BLOCK_CREATED_CONSUMER, event),
          technicianId: uuidField(ELIGIBILITY_BLOCK_CREATED_CONSUMER, payload, 'subject_id'),
          reasonCode: CONSUMER_REASONS.blocked,
          flagAssigned: true,
        });
      },
    ),

    consumer(
      TECHNICIAN_AVAILABILITY_CHANGED_CONSUMER,
      TECHNICIAN_AVAILABILITY_CHANGED_EVENT_TYPE,
      1,
      (tx, event) => {
        const payload = payloadOf(TECHNICIAN_AVAILABILITY_CHANGED_CONSUMER, event);
        // only an empty availability removes candidacy; a changed non-empty one never adds, and a
        // fresh query at offer time re-checks it (decision D-8)
        if (payload.window_count !== 0) return Promise.resolve('skipped');
        return removeCandidacy(deps, tx, {
          consumer: TECHNICIAN_AVAILABILITY_CHANGED_CONSUMER,
          eventId: eventIdOf(TECHNICIAN_AVAILABILITY_CHANGED_CONSUMER, event),
          technicianId: uuidField(
            TECHNICIAN_AVAILABILITY_CHANGED_CONSUMER,
            payload,
            'technician_id',
          ),
          reasonCode: CONSUMER_REASONS.noAvailability,
          flagAssigned: false,
        });
      },
    ),

    consumer(
      DIAGNOSTIC_RESULT_READY_CONSUMER,
      DIAGNOSTIC_RESULT_READY_EVENT_TYPE,
      1,
      async (tx, event) => {
        const payload = payloadOf(DIAGNOSTIC_RESULT_READY_CONSUMER, event);
        const eventId = eventIdOf(DIAGNOSTIC_RESULT_READY_CONSUMER, event);
        const caseId = uuidField(DIAGNOSTIC_RESULT_READY_CONSUMER, payload, 'diagnostic_case_id');
        let changed = false;
        for (const request of await jobs.listRequestsOfCase(tx, {
          diagnosticCaseId: caseId,
          states: OPEN_FOR_DIAGNOSIS,
          limit: 100,
        })) {
          const recorded = await claimOperation(
            runtime,
            tx,
            { type: 'ServiceRequest', id: request.id },
            derivedOperationId(DIAGNOSTIC_RESULT_READY_CONSUMER, eventId, request.id),
            'RecordDiagnosticResult',
          );
          if (!recorded) continue;
          // the booking's trade and urgency are fixed; a newer result is recorded, never acted on (D-8)
          await runtime.decisions.appendDecision(tx, {
            serviceRequestId: request.id,
            decisionCode: CONSUMER_REASONS.diagnosisUpdated,
            reasonCodes: [CONSUMER_REASONS.newDiagnosticResult],
            evaluatedAt: runtime.clock(),
          });
          changed = true;
        }
        return changed ? 'applied' : 'skipped';
      },
    ),

    consumer(
      SERVICE_REQUEST_CANCELLED_CONSUMER,
      SERVICE_REQUEST_CANCELLED_EVENT_TYPE,
      1,
      (tx, event) => {
        // registered and unreachable (A-1, D-3): reads the envelope only, never a payload field
        if (event.aggregate_type !== 'ServiceRequest' || !isUuid(event.aggregate_id)) {
          return Promise.resolve('skipped');
        }
        return sweepCancelledRequest(deps, tx, {
          consumer: SERVICE_REQUEST_CANCELLED_CONSUMER,
          eventId: eventIdOf(SERVICE_REQUEST_CANCELLED_CONSUMER, event),
          requestId: event.aggregate_id,
        });
      },
    ),
  ]);
}
