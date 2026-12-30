import { AppError } from '@fixora/platform-errors';

import type {
  Appointment,
  AppointmentChange,
  Assignment,
  NewAppointment,
  ServiceRequest,
  ServiceRequestChange,
} from '../aggregates/model.js';
import { FULFILLMENT_ACTOR_NOT_PERMITTED } from '../errors/fulfillment-rule-errors.js';
import { assertThat, isDate, isRecord, isUuid } from '../value-objects/checks.js';
import type { AppointmentState } from '../value-objects/vocabulary.js';
import { localDateOf } from './booking-blocks.js';
import {
  type TransitionRecord,
  assertAggregate,
  moveTarget,
  precondition,
  record,
} from './common.js';
import { requestMove } from './service-request-operations.js';
import { APPOINTMENT_MACHINE, type AppointmentOperation } from './transitions.js';

/**
 * SERVICE-ONLY. The `Appointment` operations of FIX-FUL-003 (plan section 3). Pure: each returns the
 * change to save under the version it read, or throws having written nothing.
 *
 * Decisions this file carries (plan section 5): a reschedule retires the appointment (`RESCHEDULED`,
 * terminal) and opens a replacement row, so history is kept; `CONFIRMED` has no entering command in
 * the specification, so `confirmAppointment` is an internal legal move whose trigger FIX-FUL-002 or a
 * founder decision supplies (gap A-8) and `EN_ROUTE` is reachable only from `CONFIRMED`. The window
 * shape and lead time are OD-W4-04: only an ordered pair of instants is checked. What a cancellation
 * or a no-show costs anyone is OD-W4-10: nothing here records or applies a consequence.
 */

export interface AppointmentResult {
  readonly change: AppointmentChange;
  readonly transition: TransitionRecord;
}

/** A live appointment is any that is not in a terminal state. */
export const isLiveAppointment = (appointment: Appointment): boolean =>
  !APPOINTMENT_MACHINE.terminal.includes(appointment.state);

interface Window {
  readonly windowStartsAt: Date;
  readonly windowEndsAt: Date;
}

function requireWindow(window: Window, operation: string): void {
  assertThat(isRecord(window), operation, 'window', 'an object');
  assertThat(isDate(window.windowStartsAt), operation, 'windowStartsAt', 'a valid date');
  assertThat(isDate(window.windowEndsAt), operation, 'windowEndsAt', 'a valid date');
  // Equal ends are an exact time (FIX-FUL-001 D-8); no lead time or length exists (OD-W4-04).
  if (window.windowEndsAt.getTime() < window.windowStartsAt.getTime()) {
    throw precondition('WINDOW_NOT_ORDERED');
  }
}

/**
 * The request handed in must be the appointment's own (a foreign request is the caller's error, a
 * `TypeError`), and, except for `cancelAppointment`, an appointment cannot move on a request that has
 * been closed: once the request is `CANCELLED` or `UNFULFILLED` the operation is refused
 * (`REQUEST_CLOSED`; security review F5). `cancelAppointment` alone stays legal on a closed request:
 * it is the cleanup move of ambiguity A-1, so a cancelled request's appointment can reach a terminal
 * state (lead ruling; recorded under OD-W4-10, which decides any consequence).
 */
function requireOwnRequest(
  appointment: Appointment,
  request: ServiceRequest,
  operation: string,
  allowClosed = false,
): void {
  assertAggregate(request, operation, 'request');
  if (request.id !== appointment.serviceRequestId) {
    throw new TypeError(`${operation}: request must be the appointment's own request`);
  }
  if (!allowClosed && (request.state === 'CANCELLED' || request.state === 'UNFULFILLED')) {
    throw precondition('REQUEST_CLOSED');
  }
}

function requireActiveAssignment(assignment: Assignment, request: ServiceRequest): void {
  assertAggregate(assignment, 'appointment', 'assignment');
  if (assignment.endedAt !== null) throw precondition('ASSIGNMENT_ENDED');
  if (assignment.serviceRequestId !== request.id) {
    throw precondition('ASSIGNMENT_OF_ANOTHER_REQUEST');
  }
}

function requireNoOtherLive(
  others: readonly Appointment[],
  assignmentId: string,
  exceptId?: string,
) {
  assertThat(Array.isArray(others), 'appointment', 'otherAppointments', 'an array');
  if (
    others.some((o) => o.assignmentId === assignmentId && o.id !== exceptId && isLiveAppointment(o))
  ) {
    throw precondition('LIVE_APPOINTMENT_EXISTS');
  }
}

function appointmentChange(
  appointment: Appointment,
  operation: AppointmentOperation,
  to: AppointmentState,
  extra: Partial<AppointmentChange> = {},
): AppointmentResult {
  return Object.freeze({
    change: Object.freeze({
      id: appointment.id,
      state: to,
      version: appointment.version,
      ...extra,
    }),
    transition: record(APPOINTMENT_MACHINE, operation, appointment, appointment.state, to),
  });
}

/**
 * Opens an appointment row (`UNSCHEDULED`) for the active assignment of a request that is `ASSIGNED`
 * or `SCHEDULED`. Refused while the assignment has another live appointment.
 */
export function openAppointment(input: {
  readonly request: ServiceRequest;
  readonly assignment: Assignment;
  readonly otherAppointments: readonly Appointment[];
}): NewAppointment {
  const { request, assignment } = input;
  assertAggregate(request, 'openAppointment', 'request');
  requireActiveAssignment(assignment, request);
  if (request.state !== 'ASSIGNED' && request.state !== 'SCHEDULED') {
    throw precondition('REQUEST_NOT_OPEN_FOR_APPOINTMENT');
  }
  requireNoOtherLive(input.otherAppointments, assignment.id);
  return Object.freeze({ serviceRequestId: request.id, assignmentId: assignment.id });
}

export interface ScheduleResult extends AppointmentResult {
  /** `ASSIGNED -> SCHEDULED` of the request, or `null` when the request is already `SCHEDULED`. */
  readonly request: ServiceRequestChange | null;
  readonly requestTransition: TransitionRecord | null;
}

/** `UNSCHEDULED -> SCHEDULED` with an ordered window; moves an `ASSIGNED` request to `SCHEDULED`. */
export function scheduleAppointment(
  appointment: Appointment,
  input: Window & {
    readonly request: ServiceRequest;
    readonly assignment: Assignment;
    readonly otherAppointments: readonly Appointment[];
  },
): ScheduleResult {
  assertAggregate(appointment, 'scheduleAppointment', 'appointment');
  const to = moveTarget(APPOINTMENT_MACHINE, appointment.state, 'scheduleAppointment');
  requireWindow(input, 'scheduleAppointment');
  const { request, assignment } = input;
  if (request.id !== appointment.serviceRequestId) {
    throw new TypeError("scheduleAppointment: request must be the appointment's own request");
  }
  assertAggregate(request, 'scheduleAppointment', 'request');
  requireActiveAssignment(assignment, request);
  if (appointment.assignmentId !== assignment.id) {
    throw precondition('APPOINTMENT_OF_ANOTHER_ASSIGNMENT');
  }
  requireNoOtherLive(input.otherAppointments, assignment.id, appointment.id);
  // A replacement for a rescheduled appointment finds the request already SCHEDULED: no move. Any
  // other state is the request table's to refuse.
  const requestMoveResult =
    request.state === 'SCHEDULED' ? null : requestMove(request, 'scheduleRequest');
  return Object.freeze({
    ...appointmentChange(appointment, 'scheduleAppointment', to, {
      windowStartsAt: input.windowStartsAt,
      windowEndsAt: input.windowEndsAt,
    }),
    request: requestMoveResult?.change ?? null,
    requestTransition: requestMoveResult?.transition ?? null,
  });
}

/** `SCHEDULED -> CONFIRMED`. No command (gap A-8): an internal legal move; the trigger is not decided. */
export function confirmAppointment(
  appointment: Appointment,
  input: { readonly request: ServiceRequest },
): AppointmentResult {
  assertAggregate(appointment, 'confirmAppointment', 'appointment');
  const to = moveTarget(APPOINTMENT_MACHINE, appointment.state, 'confirmAppointment');
  requireOwnRequest(appointment, input.request, 'confirmAppointment');
  return appointmentChange(appointment, 'confirmAppointment', to);
}

/** The assigned technician, as the application layer authenticated them. */
export interface AssignedTechnicianActor {
  readonly kind: 'TECHNICIAN';
  readonly technicianId: string;
}

function requireAssignedTechnician(
  appointment: Appointment,
  actor: AssignedTechnicianActor,
  assignment: Assignment,
  operation: string,
): void {
  assertThat(isRecord(actor), operation, 'actor', 'an object');
  assertThat(isUuid(actor.technicianId), operation, 'actor.technicianId', 'a lowercase uuid');
  assertAggregate(assignment, operation, 'assignment');
  if (assignment.id !== appointment.assignmentId) {
    throw precondition('APPOINTMENT_OF_ANOTHER_ASSIGNMENT');
  }
  if (assignment.endedAt !== null) throw precondition('ASSIGNMENT_ENDED');
  if (
    (actor as { kind: unknown }).kind !== 'TECHNICIAN' ||
    actor.technicianId !== assignment.technicianId
  ) {
    throw new AppError(FULFILLMENT_ACTOR_NOT_PERMITTED);
  }
}

/** The longest local calendar day (the clock goes back): from here on an earlier day is certain in any zone. */
const LONGEST_DAY_MS = 25 * 60 * 60 * 1000;

/**
 * G-FUL-007-1: whether the visit's own calendar day, in the zone of its area, is still ahead. Without a
 * zone (none known, or it could not be read) only what is true in every zone counts, so a failed read
 * never stops a technician on the right day.
 */
export function visitDayAhead(windowStartsAt: Date, now: Date, zone: string | null): boolean {
  const ahead = windowStartsAt.getTime() - now.getTime();
  if (ahead <= 0) return false;
  if (ahead >= LONGEST_DAY_MS) return true;
  if (zone === null) return false;
  const [day, today] = [localDateOf(windowStartsAt, zone), localDateOf(now, zone)];
  return day.year !== today.year || day.month !== today.month || day.day !== today.day;
}

/**
 * `CONFIRMED -> EN_ROUTE`: only the assigned technician, and not before the visit's own day: from here on
 * the homeowner cannot cancel any more. Location is not involved (OD-W4-05).
 */
export function markTechnicianEnRoute(
  appointment: Appointment,
  input: {
    readonly request: ServiceRequest;
    readonly actor: AssignedTechnicianActor;
    readonly assignment: Assignment;
    readonly now: Date;
    /** The IANA zone of the request's area; `null` when it is not known. */
    readonly zone: string | null;
  },
): AppointmentResult {
  assertAggregate(appointment, 'markTechnicianEnRoute', 'appointment');
  const to = moveTarget(APPOINTMENT_MACHINE, appointment.state, 'markTechnicianEnRoute');
  requireOwnRequest(appointment, input.request, 'markTechnicianEnRoute');
  requireAssignedTechnician(appointment, input.actor, input.assignment, 'markTechnicianEnRoute');
  assertThat(isDate(input.now), 'markTechnicianEnRoute', 'now', 'a valid date');
  const start = appointment.windowStartsAt;
  if (start !== null && visitDayAhead(start, input.now, input.zone)) {
    throw precondition('VISIT_DAY_NOT_REACHED');
  }
  return appointmentChange(appointment, 'markTechnicianEnRoute', to, { enRouteAt: input.now });
}

/** `EN_ROUTE -> ARRIVED`: only the assigned technician. */
export function markTechnicianArrived(
  appointment: Appointment,
  input: {
    readonly request: ServiceRequest;
    readonly actor: AssignedTechnicianActor;
    readonly assignment: Assignment;
    readonly now: Date;
  },
): AppointmentResult {
  assertAggregate(appointment, 'markTechnicianArrived', 'appointment');
  const to = moveTarget(APPOINTMENT_MACHINE, appointment.state, 'markTechnicianArrived');
  requireOwnRequest(appointment, input.request, 'markTechnicianArrived');
  requireAssignedTechnician(appointment, input.actor, input.assignment, 'markTechnicianArrived');
  assertThat(isDate(input.now), 'markTechnicianArrived', 'now', 'a valid date');
  return appointmentChange(appointment, 'markTechnicianArrived', to, { arrivedAt: input.now });
}

export interface RescheduleResult {
  /** The retired appointment (`RESCHEDULED`, terminal). Save it first. */
  readonly superseded: AppointmentResult;
  /** The replacement row to create (`UNSCHEDULED`); schedule it with `windowStartsAt`/`windowEndsAt`. */
  readonly replacement: NewAppointment;
  readonly windowStartsAt: Date;
  readonly windowEndsAt: Date;
}

/** `SCHEDULED|CONFIRMED -> RESCHEDULED`, plus a replacement row for the new window. */
export function rescheduleAppointment(
  appointment: Appointment,
  input: Window & { readonly request: ServiceRequest; readonly assignment: Assignment },
): RescheduleResult {
  assertAggregate(appointment, 'rescheduleAppointment', 'appointment');
  const to = moveTarget(APPOINTMENT_MACHINE, appointment.state, 'rescheduleAppointment');
  requireWindow(input, 'rescheduleAppointment');
  requireOwnRequest(appointment, input.request, 'rescheduleAppointment');
  requireActiveAssignment(input.assignment, input.request);
  if (appointment.assignmentId !== input.assignment.id) {
    throw precondition('APPOINTMENT_OF_ANOTHER_ASSIGNMENT');
  }
  return Object.freeze({
    superseded: appointmentChange(appointment, 'rescheduleAppointment', to),
    replacement: Object.freeze({
      serviceRequestId: appointment.serviceRequestId,
      assignmentId: appointment.assignmentId,
    }),
    windowStartsAt: input.windowStartsAt,
    windowEndsAt: input.windowEndsAt,
  });
}

/**
 * The technician has set out or is there. The staff takeover (OD-FUL-008-01) and the homeowner's
 * cancellation of the request (G-FUL-002-1) are refused then; only `EndVisitUnderWay`, a command of
 * staff, ends such a visit.
 */
export const isVisitUnderWay = (appointment: Pick<Appointment, 'state'>): boolean =>
  appointment.state === 'EN_ROUTE' || appointment.state === 'ARRIVED';

/** `UNSCHEDULED|SCHEDULED|CONFIRMED -> CANCELLED`. Consequences are OD-W4-10 and not applied. */
export function cancelAppointment(
  appointment: Appointment,
  input: { readonly request: ServiceRequest; readonly now: Date },
): AppointmentResult {
  assertAggregate(appointment, 'cancelAppointment', 'appointment');
  const to = moveTarget(APPOINTMENT_MACHINE, appointment.state, 'cancelAppointment');
  requireOwnRequest(appointment, input.request, 'cancelAppointment', true);
  assertThat(isDate(input.now), 'cancelAppointment', 'now', 'a valid date');
  return appointmentChange(appointment, 'cancelAppointment', to, { cancelledAt: input.now });
}

/**
 * `EN_ROUTE|ARRIVED -> CANCELLED`, by staff only (G-FUL-002-1 step 1). The times the technician set out
 * and arrived stay on the row. No fee, penalty or no-show follows.
 */
export function endVisitUnderWay(
  appointment: Appointment,
  input: { readonly request: ServiceRequest; readonly now: Date },
): AppointmentResult {
  assertAggregate(appointment, 'endVisitUnderWay', 'appointment');
  const to = moveTarget(APPOINTMENT_MACHINE, appointment.state, 'endVisitUnderWay');
  requireOwnRequest(appointment, input.request, 'endVisitUnderWay', true);
  assertThat(isDate(input.now), 'endVisitUnderWay', 'now', 'a valid date');
  return appointmentChange(appointment, 'endVisitUnderWay', to, { cancelledAt: input.now });
}

/**
 * `SCHEDULED|CONFIRMED|EN_ROUTE|ARRIVED -> NO_SHOW`, only once the window has started. Who is
 * recorded as absent, and any consequence, are OD-W4-10: this records the state and nothing else.
 */
export function markNoShow(
  appointment: Appointment,
  input: { readonly request: ServiceRequest; readonly now: Date },
): AppointmentResult {
  assertAggregate(appointment, 'markNoShow', 'appointment');
  const to = moveTarget(APPOINTMENT_MACHINE, appointment.state, 'markNoShow');
  requireOwnRequest(appointment, input.request, 'markNoShow');
  assertThat(isDate(input.now), 'markNoShow', 'now', 'a valid date');
  if (
    appointment.windowStartsAt === null ||
    input.now.getTime() < appointment.windowStartsAt.getTime()
  ) {
    throw precondition('WINDOW_NOT_STARTED');
  }
  return appointmentChange(appointment, 'markNoShow', to);
}
