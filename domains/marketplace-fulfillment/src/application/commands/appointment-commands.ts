import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { type AppointmentDto, toAppointmentDto } from '../../domain/aggregates/dto.js';
import type {
  Appointment,
  Assignment,
  RescheduleSide,
  ServiceRequest,
} from '../../domain/aggregates/model.js';
import {
  FULFILLMENT_APPOINTMENT_NOT_FOUND,
  FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED,
  FULFILLMENT_SERVICE_REQUEST_NOT_FOUND,
} from '../../domain/errors/fulfillment-errors.js';
import {
  FULFILLMENT_APPOINTMENT_OVERLAP,
  FULFILLMENT_APPOINTMENT_WINDOW_INVALID,
  FULFILLMENT_BOOKING_POLICY_UNAVAILABLE,
  FULFILLMENT_POLICY_UNAVAILABLE,
  FULFILLMENT_PORT_UNAVAILABLE,
  FULFILLMENT_RESCHEDULE_LIMIT,
} from '../../domain/errors/fulfillment-application-errors.js';
import {
  cancelAppointment as cancelAppointmentRule,
  confirmAppointment as confirmAppointmentRule,
  markTechnicianArrived as markArrivedRule,
  markTechnicianEnRoute as markEnRouteRule,
  openAppointment,
  rescheduleAppointment as rescheduleRule,
  scheduleAppointment as scheduleRule,
} from '../../domain/state-machines/appointment-operations.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { type TimeWindow, refuseAppointmentWindow } from '../../domain/state-machines/windows.js';
import { LOCATION_CAPTURE_DECIDED } from '../../domain/value-objects/decisions.js';
import { isDate } from '../../domain/value-objects/checks.js';
import { SCHEDULING_POLICY_NAME } from '../../policies/scheduling.js';
import { arrivalMinutesOf, calendarClash, schedulingAsk } from './scheduling-context.js';
import { DecisionLedger, freshnessError, freshnessRefusal } from './decision-support.js';
import { findingForTechnician, requireEligible } from '../../domain/state-machines/eligibility.js';
import { assessNow } from './offer-commands.js';
import { regionZoneOf } from './region-zone.js';
import { flagOwnHousehold } from './own-household-flag.js';
import { CANCEL_REASONS_PROVISIONAL } from './request-commands.js';
import {
  type Actor,
  type CommandResult,
  type FulfillmentRuntime,
  type UserActor,
  actorNotPermitted,
  claimOf,
  claimOperation,
  evaluatePolicy,
  handOver,
  observed,
  readId,
  requestInvalid,
  requireAssigneeInStanding,
  requireOwnTechnician,
  technicianIdsOf,
  userActor,
  valuesOfDecision,
} from './runtime.js';

/**
 * The appointment commands of FIX-FUL-002 Part B (plan sections 3, 5.2 and 5.3; founder round 12,
 * OD-W4-04 A; lead rulings 6, 7, 9 and 10). Lock order (binding): the request row (the claim), then
 * the technician-calendar advisory lock, then the appointments. The arrival length, the allowance
 * per side, the lead time and the horizon are versioned policy data (never a constant here); the
 * overlap rule is held by the database (`appointments_technician_no_overlap`) and pre-checked under
 * the calendar lock. Every policy evaluation finishes before the first domain write (ADR-0011 S3).
 */

export interface AppointmentResult {
  readonly appointment: AppointmentDto;
}

/** Which side acts: set by the route that was reached (never by a body), and verified by the command. */
export type AppointmentSide = Extract<RescheduleSide, 'HOMEOWNER' | 'TECHNICIAN'>;

async function requestOf(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  id: string,
): Promise<ServiceRequest> {
  const found = await runtime.requests.loadServiceRequest(tx, id);
  if (found === undefined) throw new AppError(FULFILLMENT_SERVICE_REQUEST_NOT_FOUND);
  return found;
}

interface Located {
  readonly appointment: Appointment;
  readonly request: ServiceRequest;
  readonly assignment: Assignment;
}

/**
 * The appointment, its request (FIRST: plan section 5.1) and assignment. An unknown appointment and
 * one that is not the caller's answer alike (no existence oracle; lead ruling 13).
 */
async function locate(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  appointmentId: string,
  side: AppointmentSide,
  user: UserActor,
): Promise<Located & { readonly technicianId: string | null }> {
  const appointment = await runtime.appointments.loadAppointment(tx, appointmentId);
  if (appointment === undefined) throw actorNotPermitted();
  const request = await requestOf(runtime, tx, appointment.serviceRequestId);
  const assignment = await runtime.assignments.loadAssignment(tx, appointment.assignmentId);
  if (assignment === undefined) throw new AppError(FULFILLMENT_APPOINTMENT_NOT_FOUND);
  if (side === 'HOMEOWNER') {
    // the homeowner who made the request (lead ruling 9); the route authorised the property grant
    if (request.requesterUserId !== user.userId) throw actorNotPermitted();
    return { appointment, request, assignment, technicianId: null };
  }
  // per-resource identity: the assignment's technician must be one of the caller's own rows
  const technicianId = await requireOwnTechnician(runtime, user.userId, assignment.technicianId);
  // FIX-FUL-007 H-7: a displaced technician (the assignment ended) acts on nothing of it; and
  // FIX-FUL-008 GAP-1: an assignee not in good standing progresses nothing. Both meet the stranger's
  // refusal, byte for byte
  if (assignment.endedAt !== null) throw actorNotPermitted();
  await requireAssigneeInStanding(runtime, user.userId, technicianId);
  return { appointment, request, assignment, technicianId };
}

const sideOf = (value: unknown): AppointmentSide => {
  if (value === 'HOMEOWNER' || value === 'TECHNICIAN') return value;
  throw requestInvalid(['side']);
};

/**
 * The declared availability of the assigned technician (OD-W4-11 A), read through the pool. Exported
 * for the visit allowance (FIX-FUL-007 M2), which reads it exactly as the reschedule does.
 */
export async function availabilityOf(
  runtime: FulfillmentRuntime,
  request: ServiceRequest,
  technicianId: string,
): Promise<readonly TimeWindow[]> {
  if (runtime.pool === undefined) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  try {
    const assessment = await runtime.pool.assessOne(
      {
        serviceRequestId: request.id,
        tradeCode: request.tradeCode,
        serviceRegionId: request.serviceRegionId,
        postalCode: request.postalCode,
        requesterUserId: request.requesterUserId,
        propertyId: request.propertyId,
        availabilityOnly: true,
      },
      technicianId,
    );
    if (assessment === null) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
    return assessment.availability;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  }
}

/**
 * Evaluates the scheduling policy and reads the decided values. `rescheduleCountBySide` is supplied
 * only by a reschedule. A refusal is a stable error; the allowance used up is `FULFILLMENT_RESCHEDULE_LIMIT`.
 */
async function schedulingValues(
  runtime: FulfillmentRuntime,
  ledger: DecisionLedger,
  request: ServiceRequest,
  actor: Actor,
  windows: readonly TimeWindow[],
  stats: Readonly<{ at: Date }>,
  rescheduleCount?: number,
): Promise<number> {
  const ask = schedulingAsk(request, windows, stats.at, rescheduleCount);
  if (ask === null) throw new AppError(FULFILLMENT_BOOKING_POLICY_UNAVAILABLE);
  const answer = await evaluatePolicy(runtime, {
    policyName: SCHEDULING_POLICY_NAME,
    request,
    scope: ask.scope,
    context: ask.context,
    actor,
  });
  if (answer.kind === 'NO_ACTIVE_POLICY')
    throw new AppError(FULFILLMENT_BOOKING_POLICY_UNAVAILABLE);
  if (answer.kind === 'CONTEXT_INVALID') throw requestInvalid(['window']);
  if (answer.kind === 'UNAVAILABLE') throw new AppError(FULFILLMENT_POLICY_UNAVAILABLE);
  const { decision } = answer;
  if (decision.outcome !== 'allow') {
    const reason = decision.reasonCodes[0];
    if (reason === 'RESCHEDULE_LIMIT_REACHED') throw new AppError(FULFILLMENT_RESCHEDULE_LIMIT);
    if (reason === 'TOO_SOON' || reason === 'TOO_FAR') throw windowError(reason);
    if (reason === 'WINDOW_TOO_SHORT') throw windowError('LENGTH');
    throw new AppError(FULFILLMENT_BOOKING_POLICY_UNAVAILABLE);
  }
  const values = await valuesOfDecision(runtime, decision);
  const arrival = arrivalMinutesOf(values);
  if (arrival === undefined) throw new AppError(FULFILLMENT_POLICY_UNAVAILABLE);
  ledger.policy(decision, runtime.clock());
  return arrival;
}

function windowError(reason: string): AppError {
  return new AppError(FULFILLMENT_APPOINTMENT_WINDOW_INVALID, { details: { reason } });
}

function readWindow(startsAt: unknown, endsAt: unknown): TimeWindow {
  if (!isDate(startsAt) || !isDate(endsAt)) throw requestInvalid(['window']);
  return { startsAt, endsAt };
}

/** The live appointments of the technician that overlap `window`, other than the ones named. */
async function requireFreeCalendar(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  technicianId: string,
  window: TimeWindow,
  except: readonly string[],
): Promise<void> {
  const live = await runtime.appointments.listLiveAppointmentsForTechnician(tx, technicianId);
  if (calendarClash(window, live, except)) throw new AppError(FULFILLMENT_APPOINTMENT_OVERLAP);
}

/** SCHEDULED -> CONFIRMED in the same transaction: the technician's declared availability is their consent (F.2 item 3). */
async function confirmNow(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  appointment: Appointment,
  request: ServiceRequest,
  records: TransitionRecord[],
): Promise<Appointment> {
  const confirmed = confirmAppointmentRule(appointment, { request });
  records.push(confirmed.transition);
  return runtime.appointments.saveAppointment(tx, confirmed.change);
}

/** Opens a row for the assignment and schedules it into `window`, claim and calendar lock already taken. */
async function openAndSchedule(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  claimed: ServiceRequest,
  assignment: Assignment,
  window: TimeWindow,
  records: TransitionRecord[],
): Promise<{ readonly appointment: Appointment; readonly request: ServiceRequest }> {
  const others = await runtime.appointments.listAppointmentsForRequest(tx, claimed.id);
  const opened = openAppointment({ request: claimed, assignment, otherAppointments: others });
  const created = await runtime.appointments.createAppointment(tx, opened);
  const scheduled = scheduleRule(created, {
    windowStartsAt: window.startsAt,
    windowEndsAt: window.endsAt,
    request: claimed,
    assignment,
    otherAppointments: others,
  });
  let request = claimed;
  if (scheduled.request !== null && scheduled.requestTransition !== null) {
    request = await runtime.requests.saveServiceRequest(tx, scheduled.request);
    records.push(scheduled.requestTransition);
  }
  // the exclusion constraint is evaluated here, at the first write that gives the row its window
  const saved = await runtime.appointments.saveAppointment(tx, scheduled.change);
  records.push(scheduled.transition);
  return { appointment: await confirmNow(runtime, tx, saved, request, records), request };
}

export interface ScheduleAppointmentInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly requestId: string;
  readonly windowStartsAt: unknown;
  readonly windowEndsAt: unknown;
}

export async function scheduleAppointment(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: ScheduleAppointmentInput,
): Promise<CommandResult<AppointmentResult>> {
  const operation = 'ScheduleAppointment';
  const user = userActor(input.actor, operation);
  const requestId = readId(input.requestId, 'requestId');
  readId(input.operationId, 'operationId');
  const window = readWindow(input.windowStartsAt, input.windowEndsAt);
  return observed(runtime, operation, requestId, async () => {
    const live = async (): Promise<Appointment> => {
      const list = await runtime.appointments.listAppointmentsForRequest(tx, requestId);
      const found = list.findLast((a) => a.state === 'SCHEDULED' || a.state === 'CONFIRMED');
      if (found === undefined) throw new AppError(FULFILLMENT_APPOINTMENT_NOT_FOUND);
      return found;
    };
    // per-resource identity: the active assignment's technician must be one of the caller's own rows;
    // an unassigned request and another technician's request answer alike
    const assignment = await runtime.assignments.loadActiveAssignment(tx, requestId);
    const technicianId = await requireOwnTechnician(runtime, user.userId, assignment?.technicianId);
    if (assignment === undefined) throw actorNotPermitted();
    // FIX-FUL-008 GAP-1: a suspended assignee sets no visit time (the stranger's refusal)
    await requireAssigneeInStanding(runtime, user.userId, technicianId);
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'ServiceRequest', id: requestId },
        input.operationId,
        operation,
      ))
    ) {
      return {
        outcome: 'unchanged',
        aggregateId: requestId,
        data: { appointment: toAppointmentDto(await live()) },
      };
    }
    const request = await requestOf(runtime, tx, requestId);
    const scope = request.geographyScope;
    if (scope === null) throw new AppError(FULFILLMENT_BOOKING_POLICY_UNAVAILABLE);
    const homeowner = await runtime.availability.listWindows(tx, requestId);
    const ledger = new DecisionLedger(runtime, tx, requestId);
    const arrival = await schedulingValues(runtime, ledger, request, user, homeowner, {
      at: request.requestedAt,
    });
    // a NEW visit needs the technician's current eligibility, as accept does (security review): a
    // stale, unknown or non-ELIGIBLE finding refuses; operational moves on an existing visit do not
    const assessment = await assessNow(runtime, request, technicianId);
    const now = runtime.clock();
    const stale = await freshnessRefusal(
      runtime,
      ledger,
      request,
      scope,
      user,
      [assessment.finding],
      now,
    );
    if (stale !== null) throw freshnessError(stale);
    // refused below, and the technician is not told why; dispatch staff are
    const finding = findingForTechnician(assessment.finding);
    if (finding !== assessment.finding) await flagOwnHousehold(runtime, request, assignment);
    requireEligible(finding, { technicianId, serviceRequestId: requestId, now });
    const refusal = refuseAppointmentWindow({
      window,
      arrivalMinutes: arrival,
      now,
      homeowner,
      technician: assessment.availability,
    });
    if (refusal !== null) throw windowError(refusal);

    // every evaluation is done: decision rows, then the claim FIRST, then the calendar lock
    await ledger.flush();
    const claimed = await runtime.requests.saveServiceRequest(tx, claimOf(request));
    await runtime.appointments.lockTechnicianCalendar(tx, technicianId);
    await requireFreeCalendar(runtime, tx, technicianId, window, []);
    const records: TransitionRecord[] = [];
    const done = await openAndSchedule(runtime, tx, claimed, assignment, window, records);
    await handOver(runtime, tx, operation, records, user);
    return {
      outcome: 'created',
      aggregateId: requestId,
      data: { appointment: toAppointmentDto(done.appointment) },
    };
  });
}

export interface RescheduleAppointmentInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly appointmentId: string;
  readonly side: AppointmentSide;
  readonly windowStartsAt: unknown;
  readonly windowEndsAt: unknown;
}

export async function rescheduleAppointment(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: RescheduleAppointmentInput,
): Promise<CommandResult<AppointmentResult>> {
  const operation = 'RescheduleAppointment';
  const user = userActor(input.actor, operation);
  const appointmentId = readId(input.appointmentId, 'appointmentId');
  readId(input.operationId, 'operationId');
  const side = sideOf(input.side);
  const window = readWindow(input.windowStartsAt, input.windowEndsAt);
  return observed(runtime, operation, appointmentId, async () => {
    const located = await locate(runtime, tx, appointmentId, side, user);
    const { appointment, request, assignment } = located;
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'Appointment', id: appointmentId },
        input.operationId,
        operation,
      ))
    ) {
      const list = await runtime.appointments.listAppointmentsForRequest(tx, request.id);
      const current = list.findLast((a) => a.state === 'SCHEDULED' || a.state === 'CONFIRMED');
      return {
        outcome: 'unchanged',
        aggregateId: appointmentId,
        data: { appointment: toAppointmentDto(current ?? appointment) },
      };
    }
    const homeowner = await runtime.availability.listWindows(tx, request.id);
    const now = runtime.clock();
    // counted per side, read before the claim: the claim's compare-and-set rejects a stale count
    const count = await runtime.reschedules.countBySide(tx, request.id, side);
    const ledger = new DecisionLedger(runtime, tx, request.id);
    const arrival = await schedulingValues(
      runtime,
      ledger,
      request,
      user,
      // the technician picks inside the homeowner's windows; a homeowner proposes a window of their own
      side === 'TECHNICIAN' ? homeowner : [window],
      { at: side === 'TECHNICIAN' ? request.requestedAt : now },
      count,
    );
    const refusal = refuseAppointmentWindow({
      window,
      arrivalMinutes: arrival,
      now,
      homeowner: side === 'TECHNICIAN' ? homeowner : null,
      technician: await availabilityOf(runtime, request, assignment.technicianId),
    });
    if (refusal !== null) throw windowError(refusal);
    // the rule refuses a state with no reschedule move, a closed request or a foreign assignment
    const retired = rescheduleRule(appointment, {
      windowStartsAt: window.startsAt,
      windowEndsAt: window.endsAt,
      request,
      assignment,
    });

    await ledger.flush();
    const claimed = await runtime.requests.saveServiceRequest(tx, claimOf(request));
    await runtime.appointments.lockTechnicianCalendar(tx, assignment.technicianId);
    await requireFreeCalendar(runtime, tx, assignment.technicianId, window, [appointment.id]);
    const records: TransitionRecord[] = [];
    // the old appointment is retired first: its time is freed before the replacement takes one
    await runtime.appointments.saveAppointment(tx, retired.superseded.change);
    records.push(retired.superseded.transition);
    const done = await openAndSchedule(runtime, tx, claimed, assignment, window, records);
    await runtime.reschedules.recordReschedule(tx, {
      serviceRequestId: request.id,
      supersededAppointmentId: appointment.id,
      replacementAppointmentId: done.appointment.id,
      side,
      actorUserId: user.userId,
      requestedAt: now,
    });
    await handOver(runtime, tx, operation, records, user);
    return {
      outcome: 'changed',
      aggregateId: appointmentId,
      data: { appointment: toAppointmentDto(done.appointment) },
    };
  });
}

export interface CancelAppointmentInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly appointmentId: string;
  readonly side: AppointmentSide;
  readonly reasonCode: string;
}

export async function cancelAppointment(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: CancelAppointmentInput,
): Promise<CommandResult<AppointmentResult>> {
  const operation = 'CancelAppointment';
  const user = userActor(input.actor, operation);
  const appointmentId = readId(input.appointmentId, 'appointmentId');
  readId(input.operationId, 'operationId');
  const side = sideOf(input.side);
  if (!(CANCEL_REASONS_PROVISIONAL as readonly string[]).includes(input.reasonCode)) {
    throw requestInvalid(['reasonCode']);
  }
  return observed(runtime, operation, appointmentId, async () => {
    const { appointment, request } = await locate(runtime, tx, appointmentId, side, user);
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'Appointment', id: appointmentId },
        input.operationId,
        operation,
      ))
    ) {
      const current = await runtime.appointments.loadAppointment(tx, appointmentId);
      return {
        outcome: 'unchanged',
        aggregateId: appointmentId,
        data: { appointment: toAppointmentDto(current ?? appointment) },
      };
    }
    const now = runtime.clock();
    // EN_ROUTE and ARRIVED have no cancel move (FUL-003 D-5): the table refuses them
    const cancelled = cancelAppointmentRule(appointment, { request, now });
    await runtime.requests.saveServiceRequest(tx, claimOf(request));
    const saved = await runtime.appointments.saveAppointment(tx, cancelled.change);
    // OD-W4-10 A: the outcome is recorded; no fee, penalty or suspension follows
    await runtime.decisions.appendDecision(tx, {
      serviceRequestId: request.id,
      decisionCode: 'APPOINTMENT_CANCELLED',
      reasonCodes: [`${side}_${input.reasonCode}`.slice(0, 64)],
      evaluatedAt: now,
    });
    await handOver(runtime, tx, operation, [cancelled.transition], user);
    return {
      outcome: 'changed',
      aggregateId: appointmentId,
      data: { appointment: toAppointmentDto(saved) },
    };
  });
}

export interface AppointmentCommandInput {
  readonly actor: unknown;
  readonly operationId: string;
  readonly appointmentId: string;
}

type Progress = 'CONFIRM' | 'EN_ROUTE' | 'ARRIVED';

/** The zone of the request's area, or `null`: an area without one, or a read that failed (G-FUL-007-1). */
async function zoneOrNull(
  runtime: FulfillmentRuntime,
  request: ServiceRequest,
): Promise<string | null> {
  const found = await regionZoneOf(runtime, request.serviceRegionId);
  return found.kind === 'ZONE' ? found.zone : null;
}

/** The technician-only moves: the assigned technician, claim first, no location involved (OD-W4-05). */
async function progress(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: AppointmentCommandInput,
  operation: string,
  kind: Progress,
): Promise<CommandResult<AppointmentResult>> {
  const user = userActor(input.actor, operation);
  const appointmentId = readId(input.appointmentId, 'appointmentId');
  readId(input.operationId, 'operationId');
  return observed(runtime, operation, appointmentId, async () => {
    const { appointment, request, assignment } = await locate(
      runtime,
      tx,
      appointmentId,
      'TECHNICIAN',
      user,
    );
    if (
      !(await claimOperation(
        runtime,
        tx,
        { type: 'Appointment', id: appointmentId },
        input.operationId,
        operation,
      ))
    ) {
      return {
        outcome: 'unchanged',
        aggregateId: appointmentId,
        data: {
          appointment: toAppointmentDto(
            (await runtime.appointments.loadAppointment(tx, appointmentId)) ?? appointment,
          ),
        },
      };
    }
    const now = runtime.clock();
    // the assignment's technician, already verified to be one of the caller's own rows by `locate`
    const actor = { kind: 'TECHNICIAN' as const, technicianId: assignment.technicianId };
    const moved =
      kind === 'CONFIRM'
        ? confirmAppointmentRule(appointment, { request })
        : kind === 'EN_ROUTE'
          ? markEnRouteRule(appointment, {
              request,
              actor,
              assignment,
              now,
              zone: await zoneOrNull(runtime, request),
            })
          : markArrivedRule(appointment, { request, actor, assignment, now });
    await runtime.requests.saveServiceRequest(tx, claimOf(request));
    const saved = await runtime.appointments.saveAppointment(tx, moved.change);
    await handOver(runtime, tx, operation, [moved.transition], user);
    return {
      outcome: 'changed',
      aggregateId: appointmentId,
      data: { appointment: toAppointmentDto(saved) },
    };
  });
}

/** Internal (lead ruling 6): confirms a scheduled appointment the technician did not schedule themself. */
export const confirmAppointment = (
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: AppointmentCommandInput,
): Promise<CommandResult<AppointmentResult>> =>
  progress(runtime, tx, input, 'ConfirmAppointment', 'CONFIRM');

export const markTechnicianEnRoute = (
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: AppointmentCommandInput,
): Promise<CommandResult<AppointmentResult>> =>
  progress(runtime, tx, input, 'MarkTechnicianEnRoute', 'EN_ROUTE');

export const markTechnicianArrived = (
  runtime: FulfillmentRuntime,
  tx: Transaction,
  input: AppointmentCommandInput,
): Promise<CommandResult<AppointmentResult>> =>
  progress(runtime, tx, input, 'MarkTechnicianArrived', 'ARRIVED');

export interface UpdateOperationalLocationInput {
  readonly actor: unknown;
  readonly operationId: string;
}

/**
 * Refuses, always, until OD-W4-05 is decided (consent, form, retention): it authorises the technician
 * and refuses before reading any coordinate, so nothing is validated, stored or logged. Guard G-9: the
 * refusal follows `LOCATION_CAPTURE_DECIDED`; the day the founder decides, the deciding requirement
 * flips the constant and replaces this command and the test that pins it.
 */
export async function updateOperationalLocation(
  runtime: FulfillmentRuntime,
  _tx: Transaction,
  input: UpdateOperationalLocationInput,
): Promise<never> {
  const operation = 'UpdateOperationalLocation';
  const user = userActor(input.actor, operation);
  readId(input.operationId, 'operationId');
  return observed(runtime, operation, undefined, async () => {
    if ((await technicianIdsOf(runtime, user.userId)).length === 0) throw actorNotPermitted();
    if (!LOCATION_CAPTURE_DECIDED) throw new AppError(FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED);
    throw new TypeError(`${operation}: location capture needs its deciding requirement (OD-W4-05)`);
  });
}
