import { describe, expect, test } from 'vitest';

import {
  APPOINTMENT_STATES,
  JOB_OFFER_STATES,
  SERVICE_REQUEST_STATES,
} from '../value-objects/vocabulary.js';
import {
  cancelAppointment,
  endVisitUnderWay,
  confirmAppointment,
  markNoShow,
  markTechnicianArrived,
  markTechnicianEnRoute,
  rescheduleAppointment,
  scheduleAppointment,
} from './appointment-operations.js';
import {
  assignTechnician,
  dispatchTechnicianManually,
  endAssignment,
} from './assignment-operations.js';
import {
  ASSIGNMENT_ID,
  CANDIDATE_A,
  NOW,
  OFFER_A,
  OPS_USER,
  TECH_A,
  appointment,
  assignment,
  candidate,
  codeOf,
  EARLIER,
  eligible,
  LATER,
  MUCH_LATER,
  offer,
  request,
} from './fixtures.test-support.js';
import {
  acceptOffer,
  declineOffer,
  expireOffer,
  sendOffer,
  withdrawOffer,
} from './job-offer-operations.js';
import {
  beginOffering,
  cancelRequest,
  escalateToManualDispatch,
  markUnfulfilled,
  startMatching,
  closeRequestBeforeWork,
  takeOverAssignment,
} from './service-request-operations.js';
import { specificationStates } from './spec-states.test-support.js';
import {
  APPOINTMENT_MACHINE,
  APPOINTMENT_OPERATIONS,
  ASSIGNMENT_MACHINE,
  ASSIGNMENT_OPERATIONS,
  JOB_OFFER_MACHINE,
  JOB_OFFER_OPERATIONS,
  MACHINES,
  type MachineDefinition,
  SERVICE_REQUEST_MACHINE,
  SERVICE_REQUEST_OPERATIONS,
  type AppointmentOperation,
  type JobOfferOperation,
  type ServiceRequestOperation,
  isLegalMove,
} from './transitions.js';
import type {
  AppointmentState,
  JobOfferState,
  ServiceRequestState,
} from '../value-objects/vocabulary.js';

/**
 * The mechanical guards of FIX-FUL-003 (plan section 6). They are derived from specification
 * section 5, not from a list in this file:
 *  - a state added to the specification fails here until a machine handles it;
 *  - every (state, operation) pair is driven through the REAL operation, and the operation must
 *    succeed exactly where the table has a row and refuse with the stable code everywhere else;
 *  - every state pair is asserted legal or refused.
 */

const SPEC = {
  ServiceRequest: specificationStates('ServiceRequest'),
  JobOffer: specificationStates('JobOffer'),
  Appointment: specificationStates('Appointment'),
} as const;

describe('the machines handle every state of specification section 5', () => {
  test.each([
    ['ServiceRequest', SERVICE_REQUEST_MACHINE, SERVICE_REQUEST_STATES],
    ['JobOffer', JOB_OFFER_MACHINE, JOB_OFFER_STATES],
    ['Appointment', APPOINTMENT_MACHINE, APPOINTMENT_STATES],
  ] as const)(
    '%s: the machine and the vocabulary hold the specification states',
    (name, machine, vocabulary) => {
      expect([...machine.states].sort()).toEqual([...SPEC[name]].sort());
      expect([...vocabulary].sort()).toEqual([...SPEC[name]].sort());
    },
  );

  test.each(MACHINES.map((m) => [m.aggregate, m] as [string, MachineDefinition<string, string>]))(
    '%s: every state is initial, entered by a row, or the table fails',
    (_name, machine) => {
      for (const state of machine.states) {
        const entered = machine.transitions.some((t) => t.to === state);
        expect(
          entered || state === machine.initial,
          `${state} is neither initial nor entered`,
        ).toBe(true);
      }
      expect(machine.transitions.filter((t) => t.to === machine.initial)).toEqual([]);
    },
  );

  test.each(MACHINES.map((m) => [m.aggregate, m] as [string, MachineDefinition<string, string>]))(
    '%s: every state is left by a row or declared terminal, and a terminal state is left by none',
    (_name, machine) => {
      for (const state of machine.states) {
        const left = machine.transitions.some((t) => t.from === state);
        const terminal = machine.terminal.includes(state);
        expect(
          left !== terminal,
          `${state} must be exactly one of left-by-a-row and terminal`,
        ).toBe(true);
      }
      for (const state of machine.terminal) expect(machine.states).toContain(state);
    },
  );

  test.each(MACHINES.map((m) => [m.aggregate, m] as [string, MachineDefinition<string, string>]))(
    '%s: no row repeats a (state, operation) pair and every row uses known states',
    (_name, machine) => {
      const pairs = machine.transitions.map((t) => `${t.from}|${t.operation}`);
      expect(new Set(pairs).size).toBe(pairs.length);
      for (const t of machine.transitions) {
        expect(machine.states).toContain(t.from);
        expect(machine.states).toContain(t.to);
        expect(t.from).not.toBe(t.to);
      }
    },
  );
});

// Drivers: every operation, run against a state with context that satisfies every other rule, so a
// refusal can only be the table's. A Record keyed by the operation union fails to compile when an
// operation is added without a driver.

const ctxRequest = (state: ServiceRequestState) => request(state);
const driveRequest: Record<ServiceRequestOperation, (s: ServiceRequestState) => { state: string }> =
  {
    startMatching: (s) => startMatching(ctxRequest(s)).change,
    beginOffering: (s) => beginOffering(ctxRequest(s)).change,
    assignRequest: (s) =>
      s === 'MANUAL_DISPATCH'
        ? dispatchTechnicianManually({
            actor: { kind: 'OPERATIONS', userId: OPS_USER },
            request: ctxRequest(s),
            candidate: candidate(),
            finding: eligible(),
            activeAssignment: undefined,
            assignedAt: NOW,
          }).request
        : assignTechnician({
            request: ctxRequest(s),
            candidate: candidate(),
            offer: offer('ACCEPTED'),
            finding: eligible(),
            activeAssignment: undefined,
            assignedAt: NOW,
          }).request,
    scheduleRequest: (s) => {
      const result = scheduleAppointment(appointment('UNSCHEDULED'), {
        windowStartsAt: LATER,
        windowEndsAt: MUCH_LATER,
        request: ctxRequest(s),
        assignment: assignment(),
        otherAppointments: [],
      });
      // A SCHEDULED request (a replacement appointment) makes no request move. The matrix reports
      // that as NO_MOVE, which it accepts only where the table really has no row (below).
      return result.request ?? { state: NO_MOVE };
    },
    escalateToManualDispatch: (s) => escalateToManualDispatch(ctxRequest(s)).change,
    cancelRequest: (s) => cancelRequest(ctxRequest(s)).change,
    markUnfulfilled: (s) => markUnfulfilled(ctxRequest(s)).change,
    takeOverAssignment: (s) => takeOverAssignment(ctxRequest(s)).change,
    closeRequestBeforeWork: (s) => closeRequestBeforeWork(ctxRequest(s)).change,
  };

const sentOffer = (s: JobOfferState) =>
  offer(s, {
    expiresAt: s === 'CREATED' ? null : LATER,
    offeredAt: s === 'CREATED' ? null : EARLIER,
  });
const driveOffer: Record<JobOfferOperation, (s: JobOfferState) => { state: string }> = {
  sendOffer: (s) =>
    sendOffer(sentOffer(s), {
      request: request('OFFERING'),
      candidate: candidate(),
      finding: eligible(),
      siblingOffers: [],
      offeredAt: NOW,
      expiresAt: LATER,
    }).change,
  acceptOffer: (s) =>
    acceptOffer(sentOffer(s), {
      actor: { kind: 'TECHNICIAN', technicianId: TECH_A },
      request: request('OFFERING'),
      candidate: candidate(),
      finding: eligible(),
      siblingOffers: [],
      now: NOW,
    }).change,
  declineOffer: (s) =>
    declineOffer(sentOffer(s), { actor: { kind: 'TECHNICIAN', technicianId: TECH_A }, now: NOW })
      .change,
  expireOffer: (s) => expireOffer(sentOffer(s), { now: MUCH_LATER }).change,
  withdrawOffer: (s) => withdrawOffer(sentOffer(s), { reasonCode: 'REQUEST_CLOSED' }).change,
};

const scheduledWindow = { windowStartsAt: LATER, windowEndsAt: MUCH_LATER };
const driveAppointment: Record<AppointmentOperation, (s: AppointmentState) => { state: string }> = {
  scheduleAppointment: (s) =>
    scheduleAppointment(appointment(s), {
      ...scheduledWindow,
      request: request('ASSIGNED'),
      assignment: assignment(),
      otherAppointments: [],
    }).change,
  confirmAppointment: (s) =>
    confirmAppointment(appointment(s), { request: request('SCHEDULED') }).change,
  markTechnicianEnRoute: (s) =>
    markTechnicianEnRoute(appointment(s), {
      request: request('SCHEDULED'),
      actor: { kind: 'TECHNICIAN', technicianId: TECH_A },
      assignment: assignment(),
      now: NOW,
      zone: null,
    }).change,
  markTechnicianArrived: (s) =>
    markTechnicianArrived(appointment(s), {
      request: request('SCHEDULED'),
      actor: { kind: 'TECHNICIAN', technicianId: TECH_A },
      assignment: assignment(),
      now: NOW,
    }).change,
  rescheduleAppointment: (s) =>
    rescheduleAppointment(appointment(s), {
      ...scheduledWindow,
      request: request('SCHEDULED'),
      assignment: assignment(),
    }).superseded.change,
  cancelAppointment: (s) =>
    cancelAppointment(appointment(s), { request: request('SCHEDULED'), now: NOW }).change,
  endVisitUnderWay: (s) =>
    endVisitUnderWay(appointment(s), { request: request('SCHEDULED'), now: NOW }).change,
  markNoShow: (s) =>
    markNoShow(appointment(s), { request: request('SCHEDULED'), now: MUCH_LATER }).change,
};

/** The one reported outcome that is not a refusal and not a move: allowed only for the pairs listed in `NO_MOVE_PAIRS`. */
const NO_MOVE = 'NO_MOVE';
const NO_MOVE_PAIRS = new Set(['ServiceRequest|SCHEDULED|scheduleRequest']);

function outcome(work: () => { state: string }): string {
  try {
    return work().state;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === undefined) throw error;
    return code;
  }
}

describe('every (state, operation) pair is driven through the real operation', () => {
  test.each([
    [
      'ServiceRequest',
      SERVICE_REQUEST_MACHINE,
      SPEC.ServiceRequest,
      SERVICE_REQUEST_OPERATIONS,
      driveRequest,
    ],
    ['JobOffer', JOB_OFFER_MACHINE, SPEC.JobOffer, JOB_OFFER_OPERATIONS, driveOffer],
    [
      'Appointment',
      APPOINTMENT_MACHINE,
      SPEC.Appointment,
      APPOINTMENT_OPERATIONS,
      driveAppointment,
    ],
  ] as const)(
    '%s: succeeds exactly where the table has a row, refuses everywhere else',
    (_name, machine, states, operations, drivers) => {
      expect(Object.keys(drivers).sort()).toEqual([...operations].sort());
      let legal = 0;
      let refused = 0;
      for (const state of states) {
        for (const operation of operations) {
          const row = machine.transitions.find(
            (t) => t.from === state && t.operation === operation,
          );
          const drive = (drivers as Record<string, ((s: string) => { state: string }) | undefined>)[
            operation
          ];
          if (drive === undefined) throw new Error(`no driver for ${operation}`);
          const result = outcome(() => drive(state));
          if (row === undefined) {
            const expected = NO_MOVE_PAIRS.has(`${machine.aggregate}|${state}|${operation}`)
              ? NO_MOVE
              : 'FULFILLMENT_INVALID_STATE_TRANSITION';
            expect(result, `${state} x ${operation} must be refused`).toBe(expected);
            refused += 1;
          } else {
            expect(result, `${state} x ${operation} must move to ${row.to}`).toBe(row.to);
            legal += 1;
          }
        }
      }
      expect(legal).toBe(machine.transitions.length);
      expect(legal + refused).toBe(states.length * operations.length);
    },
  );

  test('every state pair is asserted legal or refused, from the specification states', () => {
    for (const [name, machine] of [
      ['ServiceRequest', SERVICE_REQUEST_MACHINE],
      ['JobOffer', JOB_OFFER_MACHINE],
      ['Appointment', APPOINTMENT_MACHINE],
    ] as const) {
      const states = SPEC[name];
      const legalPairs = new Set(machine.transitions.map((t) => `${t.from}>${t.to}`));
      let seen = 0;
      for (const from of states) {
        for (const to of states) {
          expect(isLegalMove(machine as MachineDefinition<string, string>, from, to)).toBe(
            legalPairs.has(`${from}>${to}`),
          );
          seen += 1;
        }
      }
      expect(seen).toBe(states.length ** 2);
    }
  });

  test('the Assignment phases: ACTIVE ends once, ENDED is final', () => {
    expect(ASSIGNMENT_OPERATIONS).toEqual(['endAssignment']);
    const cancelled = request('CANCELLED');
    const reason = 'REQUEST_CANCELLED' as const;
    expect(
      endAssignment(assignment(), { request: cancelled, endedAt: NOW, reason }).transition.to,
    ).toBe('ENDED');
    expect(
      codeOf(() =>
        endAssignment(assignment({ endedAt: NOW }), {
          request: cancelled,
          endedAt: LATER,
          reason,
        }),
      ).code,
    ).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
    expect(ASSIGNMENT_MACHINE.terminal).toEqual(['ENDED']);
  });

  test('constants the drivers rely on exist', () => {
    expect([OFFER_A, CANDIDATE_A, ASSIGNMENT_ID].every((v) => typeof v === 'string')).toBe(true);
  });
});
