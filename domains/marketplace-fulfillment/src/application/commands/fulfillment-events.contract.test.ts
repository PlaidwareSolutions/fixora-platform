import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { findRepositoryRoot, loadEventContracts, validateEvent } from '@fixora/platform-events';
import { describe, expect, test } from 'vitest';

import {
  FULFILLMENT_EVENTS,
  FULFILLMENT_PRODUCER,
  MATCHING_STARTED,
} from '../../contracts/events.js';
import type {
  Appointment,
  Assignment,
  JobOffer,
  ServiceRequest,
} from '../../domain/aggregates/model.js';
import { MACHINES } from '../../domain/state-machines/transitions.js';
import {
  appointmentCancelledEvent,
  appointmentRescheduledEvent,
  appointmentScheduledEvent,
  homeownerQuestionAskedEvent,
  jobAcceptedEvent,
  jobDeclinedEvent,
  jobOfferExpiredEvent,
  jobOfferedEvent,
  manualDispatchRequiredEvent,
  matchCandidatesGeneratedEvent,
  matchingStartedEvent,
  serviceRequestedEvent,
  technicianArrivedEvent,
  technicianAssignedEvent,
  technicianEnRouteEvent,
} from './fulfillment-events.js';
import { EVENT_OF_RECORD, createOutboxTransitionSink } from './outbox-sink.js';

/**
 * FIX-FUL-004 AC-01 (decisions D-1, D-2, D-5, D-6): the fourteen events are registered with strict
 * payloads of identifiers, closed values, a count and instants; every builder output is a valid
 * envelope once the outbox wraps it; the table from transition records to events is exhaustive.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const contracts = loadEventContracts({ repositoryRoot: root });
const id = (n: number) => `7a3b5c10-4d2e-4f60-8a1b-${String(n).padStart(12, '0')}`;
const T = new Date('2026-11-14T15:00:00.000Z');
const LATER = new Date('2026-11-14T17:00:00.000Z');
const USER = { type: 'user' as const, id: id(90) };
const context = { actor: USER };

const request = (state: ServiceRequest['state']): ServiceRequest => ({
  id: id(1),
  state,
  stateChangedAt: T,
  requestedAt: T,
  requesterUserId: id(2),
  propertyId: id(3),
  diagnosticCaseId: id(4),
  tradeCode: 'PLUMBING',
  serviceRegionId: id(5),
  postalCode: '77406',
  geographyScope: { geography: {} },
  version: 3,
  createdAt: T,
  updatedAt: T,
});
const offer = (state: JobOffer['state']): JobOffer => ({
  id: id(6),
  matchCandidateId: id(11),
  serviceRequestId: id(1),
  technicianId: id(7),
  state,
  stateChangedAt: T,
  offeredAt: T,
  expiresAt: LATER,
  respondedAt: T,
  version: 2,
  createdAt: T,
  updatedAt: T,
});
const assignment: Assignment = {
  id: id(8),
  matchCandidateId: id(11),
  serviceRequestId: id(1),
  technicianId: id(7),
  jobOfferId: id(6),
  assignedAt: T,
  endedAt: null,
  endReason: null,
  version: 1,
  createdAt: T,
  updatedAt: T,
};
const appointment = (state: Appointment['state']): Appointment => ({
  id: id(9),
  serviceRequestId: id(1),
  assignmentId: id(8),
  technicianId: id(7),
  state,
  stateChangedAt: T,
  windowStartsAt: T,
  windowEndsAt: LATER,
  enRouteAt: T,
  arrivedAt: T,
  cancelledAt: T,
  version: 2,
  createdAt: T,
  updatedAt: T,
});

const BUILT = [
  ['SERVICE_REQUESTED', serviceRequestedEvent(context, request('CREATED'))],
  ['MATCHING_STARTED', matchingStartedEvent(context, request('MATCHING'))],
  ['MATCH_CANDIDATES_GENERATED', matchCandidatesGeneratedEvent(context, request('OFFERING'), 3)],
  ['JOB_OFFERED', jobOfferedEvent(context, offer('OFFERED'))],
  ['JOB_ACCEPTED', jobAcceptedEvent(context, offer('ACCEPTED'))],
  ['JOB_DECLINED', jobDeclinedEvent(context, offer('DECLINED'))],
  ['JOB_OFFER_EXPIRED', jobOfferExpiredEvent(context, offer('EXPIRED'))],
  ['TECHNICIAN_ASSIGNED', technicianAssignedEvent(context, assignment)],
  ['APPOINTMENT_SCHEDULED', appointmentScheduledEvent(context, appointment('SCHEDULED'))],
  [
    'APPOINTMENT_RESCHEDULED',
    appointmentRescheduledEvent(context, appointment('RESCHEDULED'), {
      appointmentId: id(10),
      side: 'HOMEOWNER',
    }),
  ],
  ['APPOINTMENT_CANCELLED', appointmentCancelledEvent(context, appointment('CANCELLED'))],
  ['TECHNICIAN_EN_ROUTE', technicianEnRouteEvent(context, appointment('EN_ROUTE'))],
  ['TECHNICIAN_ARRIVED', technicianArrivedEvent(context, appointment('ARRIVED'))],
  [
    'MANUAL_DISPATCH_REQUIRED',
    manualDispatchRequiredEvent(context, request('MANUAL_DISPATCH'), 'NO_ELIGIBLE_CANDIDATE'),
  ],
  ['HOMEOWNER_QUESTION_ASKED', homeownerQuestionAskedEvent(context, request('MANUAL_DISPATCH'), T)],
] as const;

/** What the outbox does with an input: it adds the identity and the clock, then validates the whole envelope. */
const envelopeOf = (input: (typeof BUILT)[number][1], payload: Record<string, unknown> = {}) => ({
  event_id: randomUUID(),
  event_type: input.event_type,
  event_version: input.event_version,
  aggregate_type: input.aggregate_type,
  aggregate_id: input.aggregate_id,
  occurred_at: input.occurred_at.toISOString(),
  recorded_at: new Date().toISOString(),
  actor_type: input.actor_type,
  actor_id: input.actor_id,
  market_id: input.market_id,
  correlation_id: randomUUID(),
  causation_id: input.causation_id,
  payload: { ...input.payload, ...payload },
  metadata: {
    producer: input.producer,
    schema: `${input.event_type}.v${String(input.event_version)}`,
  },
});

describe('FIX-FUL-004 AC-01: the fourteen Fulfillment events', () => {
  test('all fourteen are registered at version 1, owned by Fulfillment, with the class and classification of the plan', () => {
    const raw = JSON.parse(readFileSync(`${root}/contracts/events/registry.json`, 'utf8')) as {
      events: {
        owner: string;
        constant: string;
        status: string;
        version: number;
        event_type: string;
        retention_class?: string;
        pii_classification?: string;
      }[];
    };
    const registered = raw.events.filter((e) => e.owner === FULFILLMENT_PRODUCER);
    expect(registered.map((e) => e.constant)).toEqual(FULFILLMENT_EVENTS.map((e) => e.constant));
    for (const event of registered) {
      expect(event.status, event.constant).toBe('registered');
      expect(event.version, event.constant).toBe(1);
      expect(event.retention_class, event.constant).toBe('delivered-outbox-event');
      // D-5: only the request event holds the requester, property and case by reference
      expect(event.pii_classification, event.constant).toBe(
        event.constant === 'SERVICE_REQUESTED' ? 'CONFIDENTIAL' : 'INTERNAL',
      );
      expect(contracts.byType.get(event.event_type), event.constant).toBeDefined();
    }
  });

  test.each(BUILT)(
    '%s: the builder output is a valid envelope of the registered contract',
    (name, input) => {
      expect(input.event_type).toBe(`fixora.marketplace_fulfillment.${name.toLowerCase()}`);
      expect(input.producer).toBe(FULFILLMENT_PRODUCER);
      expect(input.market_id).toBeNull();
      expect(validateEvent(contracts, envelopeOf(input)).ok, name).toBe(true);
    },
  );

  test.each(BUILT)('%s: a field removed, or an extra field, is refused', (name, input) => {
    for (const key of Object.keys(input.payload)) {
      const without = Object.fromEntries(
        Object.entries(input.payload).filter(([name]) => name !== key),
      );
      const candidate = { ...envelopeOf(input), payload: without };
      expect(validateEvent(contracts, candidate).ok, `${name} without ${key}`).toBe(false);
    }
    expect(validateEvent(contracts, envelopeOf(input, { address: '1 Main St' })).ok, name).toBe(
      false,
    );
  });

  test('no payload carries an address, a postal code, a name, coordinates, a phone number or free text', () => {
    const FORBIDDEN =
      /(^|_)(address|zip|postal|name|phone|email|lat|latitude|lon|longitude|coords?|notes?|text|description)(_|$)/i;
    for (const [name, input] of BUILT) {
      for (const [key, value] of Object.entries(input.payload)) {
        expect(FORBIDDEN.test(key), `${name}.${key}`).toBe(false);
        // every value is an id, an instant, a closed code, a count or null
        const ok =
          value === null ||
          typeof value === 'number' ||
          (typeof value === 'string' &&
            /^([0-9a-f-]{36}|\d{4}-\d\d-\d\dT[\d:.]+Z|[A-Z][A-Z0-9_]*)$/.test(value));
        expect(ok, `${name}.${key}`).toBe(true);
      }
    }
  });

  test('a builder refuses a row that is not in the state its event announces', () => {
    expect(() => matchingStartedEvent(context, request('OFFERING'))).toThrow(TypeError);
    expect(() => jobOfferedEvent(context, offer('ACCEPTED'))).toThrow(TypeError);
    expect(() => matchCandidatesGeneratedEvent(context, request('OFFERING'), 0)).toThrow(TypeError);
    expect(() => appointmentCancelledEvent(context, appointment('SCHEDULED'))).toThrow(TypeError);
    expect(() => homeownerQuestionAskedEvent(context, request('CANCELLED'), T)).toThrow(TypeError);
    expect(() => technicianAssignedEvent(context, { ...assignment, endedAt: T })).toThrow(
      TypeError,
    );
    expect(() => jobAcceptedEvent(context, { ...offer('ACCEPTED'), respondedAt: null })).toThrow(
      TypeError,
    );
  });

  test('a manual assignment says so, and an offer assignment names its offer', () => {
    expect(technicianAssignedEvent(context, assignment).payload).toMatchObject({
      assignment_source: 'OFFER_ACCEPTED',
      job_offer_id: id(6),
    });
    expect(
      technicianAssignedEvent(context, { ...assignment, jobOfferId: null }).payload,
    ).toMatchObject({ assignment_source: 'MANUAL_DISPATCH', job_offer_id: null });
  });
});

describe('FIX-FUL-008 D-10: the takeover names the assignment it ended and why (MANUAL_DISPATCH_REQUIRED v1, additive)', () => {
  const ended: Assignment = { ...assignment, endedAt: T, endReason: 'STAFF_TAKEOVER', version: 2 };
  const takeover = manualDispatchRequiredEvent(
    context,
    request('MANUAL_DISPATCH'),
    'STAFF_TAKEOVER',
    ended,
  );

  test('the payload states why the assignment ended, and validates against v1', () => {
    expect(takeover.event_version).toBe(1);
    expect(takeover.payload).toEqual({
      service_request_id: id(1),
      state: 'MANUAL_DISPATCH',
      reason_code: 'STAFF_TAKEOVER',
      escalated_at: T.toISOString(),
      ended_assignment_id: id(8),
      assignment_end_reason: 'STAFF_TAKEOVER',
    });
    expect(validateEvent(contracts, envelopeOf(takeover)).ok).toBe(true);
    // the two fields are optional (every other escalation omits them) and closed
    expect(
      validateEvent(contracts, {
        ...envelopeOf(takeover),
        payload: { ...takeover.payload, assignment_end_reason: 'REQUEST_CANCELLED' },
      }).ok,
    ).toBe(false);
    expect(
      validateEvent(contracts, {
        ...envelopeOf(takeover),
        payload: { ...takeover.payload, ended_assignment_id: 'not-a-uuid' },
      }).ok,
    ).toBe(false);
    // review m6: the two fields come together or not at all
    for (const key of ['ended_assignment_id', 'assignment_end_reason']) {
      const alone = Object.fromEntries(
        Object.entries(takeover.payload).filter(([name]) => name !== key),
      );
      expect(validateEvent(contracts, { ...envelopeOf(takeover), payload: alone }).ok, key).toBe(
        false,
      );
    }
  });

  test('the builder refuses an assignment that is not this takeover', () => {
    const md = request('MANUAL_DISPATCH');
    for (const wrong of [
      { ...ended, endReason: 'REQUEST_CANCELLED' as const },
      { ...ended, endedAt: null, endReason: null },
      { ...ended, serviceRequestId: id(2) },
    ]) {
      expect(() => manualDispatchRequiredEvent(context, md, 'STAFF_TAKEOVER', wrong)).toThrow(
        TypeError,
      );
    }
  });
});

describe('FIX-FUL-004 D-2: the table from transition records to events', () => {
  test('every operation of every machine, and the creation, is classified', () => {
    const operations = MACHINES.flatMap((machine) =>
      machine.transitions.map((t) => `${machine.aggregate}:${t.operation}`),
    );
    for (const key of new Set([...operations, 'ServiceRequest:createServiceRequest'])) {
      expect(EVENT_OF_RECORD[key], key).toBeDefined();
    }
    // and nothing in the table names an operation that does not exist: the question to the homeowner is
    // the one record that moves no state (G-ID-009-4)
    const known = [
      ...operations,
      'ServiceRequest:createServiceRequest',
      'ServiceRequest:askHomeowner',
    ];
    for (const key of Object.keys(EVENT_OF_RECORD)) {
      expect(known, key).toContain(key);
    }
  });

  test('every event of section 9 is announced by at least one record, and only those', () => {
    const announced = new Set(Object.values(EVENT_OF_RECORD).filter((v) => v !== 'NO_EVENT'));
    expect([...announced].sort()).toEqual(FULFILLMENT_EVENTS.map((e) => e.constant).sort());
  });

  test('the records with no event are exactly the ones section 9 names no event for', () => {
    expect(
      Object.entries(EVENT_OF_RECORD)
        .filter(([, v]) => v === 'NO_EVENT')
        .map(([k]) => k)
        .sort(),
    ).toEqual([
      'Appointment:confirmAppointment',
      'Appointment:markNoShow',
      'Assignment:endAssignment',
      'JobOffer:withdrawOffer',
      'ServiceRequest:cancelRequest',
      'ServiceRequest:markUnfulfilled',
      'ServiceRequest:scheduleRequest',
    ]);
  });

  test('a record the table does not list is a TypeError, never a silent drop', async () => {
    const sink = createOutboxTransitionSink({
      outbox: { append: () => Promise.reject(new Error('not reached')) },
      readers: {} as never,
    });
    await expect(
      sink.record(
        {} as never,
        [
          {
            aggregate: 'ServiceRequest',
            operation: 'aBrandNewOperation',
            aggregateId: id(1),
            versionRead: 1,
            from: 'A',
            to: 'B',
          },
        ],
        { operation: 'Fixture', actor: USER },
      ),
    ).rejects.toThrow(TypeError);
  });

  test('the identity constants and the sink agree on the machine type', () => {
    expect(MATCHING_STARTED.eventType).toBe('fixora.marketplace_fulfillment.matching_started');
  });
});
