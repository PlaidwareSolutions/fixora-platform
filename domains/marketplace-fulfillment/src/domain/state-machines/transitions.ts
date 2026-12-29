import {
  APPOINTMENT_STATES,
  JOB_OFFER_STATES,
  SERVICE_REQUEST_STATES,
  type AppointmentState,
  type JobOfferState,
  type ServiceRequestState,
} from '../value-objects/vocabulary.js';

/**
 * The transition tables of FIX-FUL-003 (plan section 3). They are the only place a state move is
 * listed: every operation looks its target up here, and tests hold the tables to the specification
 * (section 5), to the plan and to every state pair of the vocabularies. A state the tables do not
 * handle fails `machines.test.ts`; a pair the tables do not list is refused.
 *
 * Gaps the specification leaves open are NOT filled with a guess (plan section 5): no way back from
 * `ASSIGNED`/`SCHEDULED` to matching, none out of the terminal states, no `SCHEDULED -> EN_ROUTE`
 * shortcut past `CONFIRMED`. A later requirement adds a row with its source: FIX-FUL-008 added the
 * staff takeover `ASSIGNED|SCHEDULED -> MANUAL_DISPATCH` (founder round 17, GAP-2); G-FUL-002-1 step 1
 * added `EN_ROUTE|ARRIVED -> CANCELLED`, for staff only (founder direction 2026-12-28, statement 4), and
 * its Q7a a staff close from `MANUAL_DISPATCH`, apart from the homeowner's cancellation.
 */

export interface Transition<State extends string, Operation extends string> {
  readonly from: State;
  readonly operation: Operation;
  readonly to: State;
}

export const SERVICE_REQUEST_OPERATIONS = Object.freeze([
  'startMatching',
  'beginOffering',
  'assignRequest',
  'scheduleRequest',
  'escalateToManualDispatch',
  'cancelRequest',
  'markUnfulfilled',
  'takeOverAssignment',
  'closeRequestBeforeWork',
] as const);
export type ServiceRequestOperation = (typeof SERVICE_REQUEST_OPERATIONS)[number];

export const JOB_OFFER_OPERATIONS = Object.freeze([
  'sendOffer',
  'acceptOffer',
  'declineOffer',
  'expireOffer',
  'withdrawOffer',
] as const);
export type JobOfferOperation = (typeof JOB_OFFER_OPERATIONS)[number];

export const APPOINTMENT_OPERATIONS = Object.freeze([
  'scheduleAppointment',
  'confirmAppointment',
  'markTechnicianEnRoute',
  'markTechnicianArrived',
  'rescheduleAppointment',
  'cancelAppointment',
  'markNoShow',
  'endVisitUnderWay',
] as const);
export type AppointmentOperation = (typeof APPOINTMENT_OPERATIONS)[number];

/**
 * An assignment has no status column: active means `ended_at IS NULL` (FIX-FUL-001 D-10). Its two
 * phases are derived, and the one move between them is `endAssignment`.
 */
export const ASSIGNMENT_PHASES = Object.freeze(['ACTIVE', 'ENDED'] as const);
export type AssignmentPhase = (typeof ASSIGNMENT_PHASES)[number];
export const ASSIGNMENT_OPERATIONS = Object.freeze(['endAssignment'] as const);
export type AssignmentOperation = (typeof ASSIGNMENT_OPERATIONS)[number];

const row = <State extends string, Operation extends string>(
  from: State,
  operation: Operation,
  to: State,
): Transition<State, Operation> => Object.freeze({ from, operation, to });

const fromEach = <State extends string, Operation extends string>(
  froms: readonly State[],
  operation: Operation,
  to: State,
): Transition<State, Operation>[] => froms.map((from) => row(from, operation, to));

/** Every state a request can still leave by cancelling. `UNFULFILLED` is not a state it can be cancelled from. */
const CANCELLABLE_REQUEST: readonly ServiceRequestState[] = [
  'CREATED',
  'MATCHING',
  'OFFERING',
  'MANUAL_DISPATCH',
  'ASSIGNED',
  'SCHEDULED',
];

export const SERVICE_REQUEST_TRANSITIONS: readonly Transition<
  ServiceRequestState,
  ServiceRequestOperation
>[] = Object.freeze([
  row('CREATED', 'startMatching', 'MATCHING'),
  row('MATCHING', 'beginOffering', 'OFFERING'),
  row('OFFERING', 'assignRequest', 'ASSIGNED'),
  row('MANUAL_DISPATCH', 'assignRequest', 'ASSIGNED'),
  row('ASSIGNED', 'scheduleRequest', 'SCHEDULED'),
  row('MATCHING', 'escalateToManualDispatch', 'MANUAL_DISPATCH'),
  row('OFFERING', 'escalateToManualDispatch', 'MANUAL_DISPATCH'),
  ...fromEach(CANCELLABLE_REQUEST, 'cancelRequest', 'CANCELLED'),
  ...fromEach(['MATCHING', 'OFFERING', 'MANUAL_DISPATCH'], 'markUnfulfilled', 'UNFULFILLED'),
  // FIX-FUL-008 (founder round 17, GAP-2): the staff takeover, one audited edge back to a person
  ...fromEach(['ASSIGNED', 'SCHEDULED'], 'takeOverAssignment', 'MANUAL_DISPATCH'),
  // G-FUL-002-1, Q7a: staff close a job that waits for a person, before its work starts
  row('MANUAL_DISPATCH', 'closeRequestBeforeWork', 'CANCELLED'),
]);

export const JOB_OFFER_TRANSITIONS: readonly Transition<JobOfferState, JobOfferOperation>[] =
  Object.freeze([
    row('CREATED', 'sendOffer', 'OFFERED'),
    row('OFFERED', 'acceptOffer', 'ACCEPTED'),
    row('OFFERED', 'declineOffer', 'DECLINED'),
    row('OFFERED', 'expireOffer', 'EXPIRED'),
    row('CREATED', 'withdrawOffer', 'WITHDRAWN'),
    row('OFFERED', 'withdrawOffer', 'WITHDRAWN'),
  ]);

export const APPOINTMENT_TRANSITIONS: readonly Transition<
  AppointmentState,
  AppointmentOperation
>[] = Object.freeze([
  row('UNSCHEDULED', 'scheduleAppointment', 'SCHEDULED'),
  row('SCHEDULED', 'confirmAppointment', 'CONFIRMED'),
  row('CONFIRMED', 'markTechnicianEnRoute', 'EN_ROUTE'),
  row('EN_ROUTE', 'markTechnicianArrived', 'ARRIVED'),
  ...fromEach(['SCHEDULED', 'CONFIRMED'], 'rescheduleAppointment', 'RESCHEDULED'),
  ...fromEach(['UNSCHEDULED', 'SCHEDULED', 'CONFIRMED'], 'cancelAppointment', 'CANCELLED'),
  ...fromEach(['SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED'], 'markNoShow', 'NO_SHOW'),
  // G-FUL-002-1 step 1: only the staff command `EndVisitUnderWay`; the homeowner and the technician
  // still have no cancel move from here
  ...fromEach(['EN_ROUTE', 'ARRIVED'], 'endVisitUnderWay', 'CANCELLED'),
]);

export const ASSIGNMENT_TRANSITIONS: readonly Transition<AssignmentPhase, AssignmentOperation>[] =
  Object.freeze([row('ACTIVE', 'endAssignment', 'ENDED')]);

export interface MachineDefinition<State extends string, Operation extends string> {
  readonly aggregate: string;
  readonly states: readonly State[];
  /** The state a new row starts in; no row enters it. */
  readonly initial: State;
  /** States no row leaves. Declared, not derived, so a new state must be placed on purpose. */
  readonly terminal: readonly State[];
  readonly transitions: readonly Transition<State, Operation>[];
}

export const SERVICE_REQUEST_MACHINE: MachineDefinition<
  ServiceRequestState,
  ServiceRequestOperation
> = Object.freeze({
  aggregate: 'ServiceRequest',
  states: SERVICE_REQUEST_STATES,
  initial: 'CREATED',
  terminal: Object.freeze(['CANCELLED', 'UNFULFILLED'] as const),
  transitions: SERVICE_REQUEST_TRANSITIONS,
});

export const JOB_OFFER_MACHINE: MachineDefinition<JobOfferState, JobOfferOperation> = Object.freeze(
  {
    aggregate: 'JobOffer',
    states: JOB_OFFER_STATES,
    initial: 'CREATED',
    terminal: Object.freeze(['ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN'] as const),
    transitions: JOB_OFFER_TRANSITIONS,
  },
);

export const APPOINTMENT_MACHINE: MachineDefinition<AppointmentState, AppointmentOperation> =
  Object.freeze({
    aggregate: 'Appointment',
    states: APPOINTMENT_STATES,
    initial: 'UNSCHEDULED',
    terminal: Object.freeze(['RESCHEDULED', 'CANCELLED', 'NO_SHOW'] as const),
    transitions: APPOINTMENT_TRANSITIONS,
  });

export const ASSIGNMENT_MACHINE: MachineDefinition<AssignmentPhase, AssignmentOperation> =
  Object.freeze({
    aggregate: 'Assignment',
    states: ASSIGNMENT_PHASES,
    initial: 'ACTIVE',
    terminal: Object.freeze(['ENDED'] as const),
    transitions: ASSIGNMENT_TRANSITIONS,
  });

export const MACHINES = Object.freeze([
  SERVICE_REQUEST_MACHINE,
  JOB_OFFER_MACHINE,
  APPOINTMENT_MACHINE,
  ASSIGNMENT_MACHINE,
] as const);

/** The one target of a (state, operation) pair, or `undefined` when the table has no such row. */
export function targetOf<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State | undefined {
  return machine.transitions.find((t) => t.from === from && t.operation === operation)?.to;
}

/** True when some operation moves `from` to `to` directly. */
export function isLegalMove<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  to: State,
): boolean {
  return machine.transitions.some((t) => t.from === from && t.to === to);
}
