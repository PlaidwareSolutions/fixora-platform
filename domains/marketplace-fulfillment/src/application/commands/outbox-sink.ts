import type { Transaction } from '@fixora/platform-database';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import type {
  AppointmentRepository,
  AppointmentRescheduleRepository,
  AssignmentRepository,
  DispatchAttemptRepository,
  FulfillmentDecisionRepository,
  JobOfferRepository,
  MatchCandidateRepository,
  ServiceRequestRepository,
} from '../../domain/aggregates/model.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { questionsOf } from '../../domain/value-objects/homeowner-contact.js';
import type { TransitionSink } from '../ports/transition-sink.js';
import {
  type EventContext,
  appointmentCancelledEvent,
  appointmentRescheduledEvent,
  appointmentScheduledEvent,
  jobAcceptedEvent,
  jobDeclinedEvent,
  jobOfferExpiredEvent,
  jobOfferedEvent,
  manualDispatchRequiredEvent,
  matchCandidatesGeneratedEvent,
  matchingStartedEvent,
  homeownerQuestionAskedEvent,
  serviceRequestClosedBeforeWorkEvent,
  serviceRequestedEvent,
  technicianArrivedEvent,
  technicianAssignedEvent,
  technicianEnRouteEvent,
} from './fulfillment-events.js';

/**
 * The transactional outbox writer of FIX-FUL-004 (plan decisions D-1, D-2, D-17): it replaces the
 * pending sink. For every `TransitionRecord` a command hands over, it reads the saved rows inside the
 * caller's transaction (the `fulfillment` schema only, through this domain's own repositories) and
 * appends the event the record announces in that same transaction, so a rolled-back command writes no
 * event and a failing append rolls the state change back (a failure here is never caught).
 *
 * The map from `(aggregate, operation)` to an event is the one table below. A record the table calls
 * `NO_EVENT` publishes nothing (section 9 names no event for it); a record the table does not list is a
 * `TypeError`, so a new operation cannot be added without deciding its event (guard in
 * `fulfillment-events.contract.test.ts`).
 */

export interface SinkReaders {
  readonly requests: Pick<ServiceRequestRepository, 'loadServiceRequest'>;
  readonly candidates: Pick<MatchCandidateRepository, 'listCandidates'>;
  readonly offers: Pick<JobOfferRepository, 'loadJobOffer'>;
  readonly assignments: Pick<
    AssignmentRepository,
    'loadActiveAssignment' | 'loadLastEndedAssignment'
  >;
  readonly appointments: Pick<AppointmentRepository, 'loadAppointment'>;
  readonly attempts: Pick<DispatchAttemptRepository, 'listAttempts'>;
  readonly decisions: Pick<FulfillmentDecisionRepository, 'listDecisions'>;
  readonly reschedules: Pick<AppointmentRescheduleRepository, 'replacementOf'>;
}

const NO_EVENT = 'NO_EVENT';

/**
 * Every transition record the machines can produce, and the event it announces (or none). The question to
 * the homeowner is the one record that moves no state: the request waits for a person before and after.
 */
export const EVENT_OF_RECORD: Readonly<Record<string, string>> = Object.freeze({
  'ServiceRequest:createServiceRequest': 'SERVICE_REQUESTED',
  'ServiceRequest:startMatching': 'MATCHING_STARTED',
  'ServiceRequest:beginOffering': 'MATCH_CANDIDATES_GENERATED',
  'ServiceRequest:assignRequest': 'TECHNICIAN_ASSIGNED',
  'ServiceRequest:scheduleRequest': NO_EVENT,
  'ServiceRequest:escalateToManualDispatch': 'MANUAL_DISPATCH_REQUIRED',
  'ServiceRequest:cancelRequest': NO_EVENT,
  'ServiceRequest:markUnfulfilled': NO_EVENT,
  // FIX-FUL-008 (GAP-2): the takeover is a move into MANUAL_DISPATCH, announced like every other one
  'ServiceRequest:takeOverAssignment': 'MANUAL_DISPATCH_REQUIRED',
  // G-FUL-002-1, Q7a: Engagement tells the homeowner
  'ServiceRequest:closeRequestBeforeWork': 'REQUEST_CLOSED_BEFORE_WORK',
  // G-ID-009-4, part 2: Engagement tells the homeowner that a question waits
  'ServiceRequest:askHomeowner': 'HOMEOWNER_QUESTION_ASKED',
  'JobOffer:sendOffer': 'JOB_OFFERED',
  'JobOffer:acceptOffer': 'JOB_ACCEPTED',
  'JobOffer:declineOffer': 'JOB_DECLINED',
  'JobOffer:expireOffer': 'JOB_OFFER_EXPIRED',
  'JobOffer:withdrawOffer': NO_EVENT,
  'Appointment:scheduleAppointment': 'APPOINTMENT_SCHEDULED',
  'Appointment:confirmAppointment': NO_EVENT,
  'Appointment:markTechnicianEnRoute': 'TECHNICIAN_EN_ROUTE',
  'Appointment:markTechnicianArrived': 'TECHNICIAN_ARRIVED',
  'Appointment:rescheduleAppointment': 'APPOINTMENT_RESCHEDULED',
  'Appointment:cancelAppointment': 'APPOINTMENT_CANCELLED',
  'Appointment:markNoShow': NO_EVENT,
  // G-FUL-002-1 step 1: a visit staff ended is a cancelled visit, announced like every other one
  'Appointment:endVisitUnderWay': 'APPOINTMENT_CANCELLED',
  'Assignment:endAssignment': NO_EVENT,
});

const missing = (record: TransitionRecord, what: string): TypeError =>
  new TypeError(`${record.aggregate}:${record.operation}: the ${what} is not in the transaction`);

async function eventOf(
  readers: SinkReaders,
  tx: Transaction,
  record: TransitionRecord,
  context: EventContext,
): Promise<OutboxEventInput | undefined> {
  const key = `${record.aggregate}:${record.operation}`;
  const announced = EVENT_OF_RECORD[key];
  if (announced === undefined) {
    throw new TypeError(`the transition ${key} has no entry in the event table (FIX-FUL-004 D-2)`);
  }
  if (announced === NO_EVENT) return undefined;

  if (record.aggregate === 'ServiceRequest') {
    if (announced === 'TECHNICIAN_ASSIGNED') {
      const assignment = await readers.assignments.loadActiveAssignment(tx, record.aggregateId);
      if (assignment === undefined) throw missing(record, 'assignment');
      return technicianAssignedEvent(context, assignment);
    }
    const request = await readers.requests.loadServiceRequest(tx, record.aggregateId);
    if (request === undefined) throw missing(record, 'request');
    switch (announced) {
      case 'SERVICE_REQUESTED':
        return serviceRequestedEvent(context, request);
      case 'MATCHING_STARTED':
        return matchingStartedEvent(context, request);
      case 'MATCH_CANDIDATES_GENERATED': {
        const admitted = (await readers.candidates.listCandidates(tx, request.id)).filter(
          (candidate) => candidate.withdrawnAt === null,
        );
        return matchCandidatesGeneratedEvent(context, request, admitted.length);
      }
      case 'MANUAL_DISPATCH_REQUIRED': {
        const decision = (await readers.decisions.listDecisions(tx, request.id)).findLast(
          (d) => d.decisionCode === 'MANUAL_DISPATCH',
        );
        const reason = decision?.reasonCodes[0];
        if (reason === undefined) throw missing(record, 'manual dispatch decision');
        if (record.operation !== 'takeOverAssignment') {
          return manualDispatchRequiredEvent(context, request, reason);
        }
        // FIX-FUL-008 D-10: the takeover names the assignment it ended and why
        const ended = await readers.assignments.loadLastEndedAssignment(tx, request.id);
        if (ended === undefined) throw missing(record, 'ended assignment');
        return manualDispatchRequiredEvent(context, request, reason, ended);
      }
      case 'REQUEST_CLOSED_BEFORE_WORK': {
        const decision = (await readers.decisions.listDecisions(tx, request.id)).findLast(
          (d) => d.decisionCode === 'REQUEST_CANCELLED',
        );
        const reason = decision?.reasonCodes[0];
        if (reason === undefined) throw missing(record, 'closing decision');
        return serviceRequestClosedBeforeWorkEvent(context, request, reason);
      }
      case 'HOMEOWNER_QUESTION_ASKED': {
        const question = questionsOf(await readers.attempts.listAttempts(tx, request.id)).at(-1);
        if (question?.open !== true) throw missing(record, 'question');
        return homeownerQuestionAskedEvent(context, request, question.askedAt);
      }
      default:
        throw new TypeError(`${key}: no builder for ${announced}`);
    }
  }

  if (record.aggregate === 'JobOffer') {
    const offer = await readers.offers.loadJobOffer(tx, record.aggregateId);
    if (offer === undefined) throw missing(record, 'offer');
    switch (announced) {
      case 'JOB_OFFERED':
        return jobOfferedEvent(context, offer);
      case 'JOB_ACCEPTED':
        return jobAcceptedEvent(context, offer);
      case 'JOB_DECLINED':
        return jobDeclinedEvent(context, offer);
      case 'JOB_OFFER_EXPIRED':
        return jobOfferExpiredEvent(context, offer);
      default:
        throw new TypeError(`${key}: no builder for ${announced}`);
    }
  }

  const appointment = await readers.appointments.loadAppointment(tx, record.aggregateId);
  if (appointment === undefined) throw missing(record, 'appointment');
  switch (announced) {
    case 'APPOINTMENT_SCHEDULED':
      return appointmentScheduledEvent(context, appointment);
    case 'APPOINTMENT_RESCHEDULED': {
      const replacement = await readers.reschedules.replacementOf(tx, appointment.id);
      if (replacement === undefined) throw missing(record, 'reschedule record');
      return appointmentRescheduledEvent(context, appointment, replacement);
    }
    case 'APPOINTMENT_CANCELLED':
      return appointmentCancelledEvent(context, appointment);
    case 'TECHNICIAN_EN_ROUTE':
      return technicianEnRouteEvent(context, appointment);
    case 'TECHNICIAN_ARRIVED':
      return technicianArrivedEvent(context, appointment);
    default:
      throw new TypeError(`${key}: no builder for ${announced}`);
  }
}

export function createOutboxTransitionSink(options: {
  readonly outbox: Outbox;
  readonly readers: SinkReaders;
}): TransitionSink {
  const { outbox, readers } = options;
  if (!isRecord(outbox) || typeof outbox.append !== 'function') {
    throw new TypeError('createOutboxTransitionSink: outbox must provide append');
  }
  return Object.freeze({
    kind: 'OUTBOX' as const,
    async record(
      tx: Transaction,
      records: readonly TransitionRecord[],
      context: { readonly operation: string; readonly actor: EventContext['actor'] },
    ): Promise<void> {
      for (const record of records) {
        const event = await eventOf(readers, tx, record, { actor: context.actor });
        // never caught: a failing append rolls the state change back (AC-01 atomicity)
        if (event !== undefined) await outbox.append(tx, event);
      }
    },
  });
}
