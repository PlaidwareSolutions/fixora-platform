import type { WorkOrder } from '../aggregates/model.js';
import {
  EVIDENCE_PROCESSING_STATUSES,
  SCOPE_CHANGE_STATUSES,
  WORK_ORDER_STATES,
  type EvidenceProcessingStatus,
  type ScopeChangeStatus,
  type WorkOrderState,
} from '../value-objects/vocabulary.js';

/**
 * The transition tables of FIX-SVC-003 (plan section 3). They are the only place a state move is
 * listed: every operation looks its target up here, and tests hold the work-order table EQUAL to the
 * arrows of specification section 5 (no edge added, none left out), to the plan, and to every state
 * pair. A pair the tables do not list is refused.
 *
 * Gaps the specification leaves open are NOT filled with a guess (plan section 4): `CANCELLED` is
 * entered after a rejected scope change or, since OD-SVC-003-01 option N (FIX-SVC-002 D-3, the
 * specification amendment of 2026-11-24), by supersession before `IN_PROGRESS` once Fulfillment has
 * ended the work order's assignment, or, since OD-SVC-003-05 option A (amendment of 2026-11-28), by
 * the audited staff close once the assignment has ended; there is no general cancel. A pending scope change is never
 * withdrawn or expired (OD-W5-06 option A), and an evidence object is never deleted (OD-W5-11).
 */

export interface Transition<State extends string, Operation extends string> {
  readonly from: State;
  readonly operation: Operation;
  readonly to: State;
}

export const WORK_ORDER_OPERATIONS = Object.freeze([
  'acceptWorkOrder',
  'beginTechnicianReview',
  'confirmScope',
  'recordVisitScheduled',
  'recordTechnicianEnRoute',
  'recordTechnicianArrived',
  'startWork',
  'completeWork',
  'openCustomerReview',
  'closeWorkOrder',
  'requestScopeChange',
  'approveScopeChange',
  'rejectScopeChange',
  'resumeApprovedWork',
  'resumeAfterRejection',
  'cancelAfterRejection',
  'supersedeWorkOrder',
  // OD-SVC-003-05 option A (founder round 25; amendment of 2026-11-28): the staff close in work
  'cancelAfterAssignmentEnded',
] as const);
export type WorkOrderOperation = (typeof WORK_ORDER_OPERATIONS)[number];

export const SCOPE_CHANGE_OPERATIONS = Object.freeze([
  'approveScopeChange',
  'rejectScopeChange',
] as const);
export type ScopeChangeOperation = (typeof SCOPE_CHANGE_OPERATIONS)[number];

export const EVIDENCE_OPERATIONS = Object.freeze([
  'confirmEvidenceUpload',
  'rejectEvidenceUpload',
] as const);
export type EvidenceOperation = (typeof EVIDENCE_OPERATIONS)[number];

/**
 * OD-SVC-003-01 option N (decided 2026-11-24): the states a work order may be superseded from, all
 * before `IN_PROGRESS`. A work order in `IN_PROGRESS` or later is never superseded.
 */
export const SUPERSEDABLE_STATES = Object.freeze([
  'CREATED',
  'ACCEPTED',
  'TECH_REVIEW',
  'SCOPE_CONFIRMED',
  'SCHEDULED',
  'EN_ROUTE',
  'ARRIVED',
] as const satisfies readonly WorkOrderState[]);

/**
 * OD-SVC-003-05 option A (founder round 25, 2026-11-28): the in-work states the staff close leaves
 * once Fulfillment has ended the assignment; the three arrows of the amendment of 2026-11-28.
 */
export const IN_WORK_CLOSABLE_STATES = Object.freeze([
  'IN_PROGRESS',
  'SCOPE_CHANGE_PENDING',
  'CUSTOMER_APPROVED',
] as const satisfies readonly WorkOrderState[]);

/**
 * OD-SVC-003-02 and OD-SVC-003-05 option A: every non-terminal state before `COMPLETED`, from which
 * the audited staff close moves a work order to `CANCELLED` once its assignment has ended. Each has
 * exactly one table row into `CANCELLED` (one operation per arrow).
 */
export const STAFF_CLOSABLE_STATES = Object.freeze([
  ...SUPERSEDABLE_STATES,
  ...IN_WORK_CLOSABLE_STATES,
  'CUSTOMER_REJECTED',
] as const satisfies readonly WorkOrderState[]);

/**
 * Whether work had started and was never completed (G-FUL-002-1 step 3), also when the work order is
 * `CANCELLED` now. `NOT_KNOWN` is no: that is an old row, and nobody can end its visit any more.
 */
export const isStartedAndUnfinished = (
  workOrder: Pick<WorkOrder, 'state' | 'workStart'>,
): boolean => workOrder.workStart === 'STARTED' && !isWorkCompleted(workOrder);

/** Whether the technician completed the work, whatever the homeowner did since. */
export const isWorkCompleted = (workOrder: Pick<WorkOrder, 'state'>): boolean =>
  ['COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED'].includes(workOrder.state);

const row = <State extends string, Operation extends string>(
  from: State,
  operation: Operation,
  to: State,
): Transition<State, Operation> => Object.freeze({ from, operation, to });

export const WORK_ORDER_TRANSITIONS: readonly Transition<WorkOrderState, WorkOrderOperation>[] =
  Object.freeze([
    // the chain of specification section 5
    row('CREATED', 'acceptWorkOrder', 'ACCEPTED'),
    row('ACCEPTED', 'beginTechnicianReview', 'TECH_REVIEW'),
    row('TECH_REVIEW', 'confirmScope', 'SCOPE_CONFIRMED'),
    row('SCOPE_CONFIRMED', 'recordVisitScheduled', 'SCHEDULED'),
    row('SCHEDULED', 'recordTechnicianEnRoute', 'EN_ROUTE'),
    row('EN_ROUTE', 'recordTechnicianArrived', 'ARRIVED'),
    row('ARRIVED', 'startWork', 'IN_PROGRESS'),
    row('IN_PROGRESS', 'completeWork', 'COMPLETED'),
    row('COMPLETED', 'openCustomerReview', 'CUSTOMER_REVIEW'),
    row('CUSTOMER_REVIEW', 'closeWorkOrder', 'CLOSED'),
    // the scope-change branch of specification section 5
    row('IN_PROGRESS', 'requestScopeChange', 'SCOPE_CHANGE_PENDING'),
    row('SCOPE_CHANGE_PENDING', 'approveScopeChange', 'CUSTOMER_APPROVED'),
    row('SCOPE_CHANGE_PENDING', 'rejectScopeChange', 'CUSTOMER_REJECTED'),
    row('CUSTOMER_APPROVED', 'resumeApprovedWork', 'IN_PROGRESS'),
    row('CUSTOMER_REJECTED', 'resumeAfterRejection', 'IN_PROGRESS'),
    row('CUSTOMER_REJECTED', 'cancelAfterRejection', 'CANCELLED'),
    // supersession on reassignment (OD-SVC-003-01 option N; amendment of 2026-11-24): only before
    // IN_PROGRESS, only once Fulfillment has ended the assignment
    ...SUPERSEDABLE_STATES.map((from) => row(from, 'supersedeWorkOrder', 'CANCELLED')),
    // the staff close after the assignment ended, during work (OD-SVC-003-05 option A; amendment of
    // 2026-11-28): only once Fulfillment has ended the assignment, never a general cancel
    ...IN_WORK_CLOSABLE_STATES.map((from) => row(from, 'cancelAfterAssignmentEnded', 'CANCELLED')),
  ]);

export const SCOPE_CHANGE_TRANSITIONS: readonly Transition<
  ScopeChangeStatus,
  ScopeChangeOperation
>[] = Object.freeze([
  row('PENDING', 'approveScopeChange', 'APPROVED'),
  row('PENDING', 'rejectScopeChange', 'REJECTED'),
]);

export const EVIDENCE_TRANSITIONS: readonly Transition<
  EvidenceProcessingStatus,
  EvidenceOperation
>[] = Object.freeze([
  row('PENDING_UPLOAD', 'confirmEvidenceUpload', 'UPLOADED'),
  row('PENDING_UPLOAD', 'rejectEvidenceUpload', 'REJECTED'),
]);

export interface MachineDefinition<State extends string, Operation extends string> {
  readonly aggregate: string;
  readonly states: readonly State[];
  /** The state a new row starts in; no row enters it. */
  readonly initial: State;
  /** States no row leaves. Declared, not derived, so a new state must be placed on purpose. */
  readonly terminal: readonly State[];
  readonly transitions: readonly Transition<State, Operation>[];
}

export const WORK_ORDER_MACHINE: MachineDefinition<WorkOrderState, WorkOrderOperation> =
  Object.freeze({
    aggregate: 'WorkOrder',
    states: WORK_ORDER_STATES,
    initial: 'CREATED',
    terminal: Object.freeze(['CLOSED', 'CANCELLED'] as const),
    transitions: WORK_ORDER_TRANSITIONS,
  });

export const SCOPE_CHANGE_MACHINE: MachineDefinition<ScopeChangeStatus, ScopeChangeOperation> =
  Object.freeze({
    aggregate: 'ScopeChange',
    states: SCOPE_CHANGE_STATUSES,
    initial: 'PENDING',
    terminal: Object.freeze(['APPROVED', 'REJECTED'] as const),
    transitions: SCOPE_CHANGE_TRANSITIONS,
  });

export const EVIDENCE_MACHINE: MachineDefinition<EvidenceProcessingStatus, EvidenceOperation> =
  Object.freeze({
    aggregate: 'CompletionEvidence',
    states: EVIDENCE_PROCESSING_STATUSES,
    initial: 'PENDING_UPLOAD',
    terminal: Object.freeze(['UPLOADED', 'REJECTED'] as const),
    transitions: EVIDENCE_TRANSITIONS,
  });

export const MACHINES = Object.freeze([
  WORK_ORDER_MACHINE,
  SCOPE_CHANGE_MACHINE,
  EVIDENCE_MACHINE,
] as const);

/** True for `CLOSED` and `CANCELLED`: the work order is over (decision D-6). */
export const isTerminalWorkOrderState = (state: WorkOrderState): boolean =>
  WORK_ORDER_MACHINE.terminal.includes(state);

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

/**
 * The work-order states in which each child record may be written (decision D-12). A confirmation
 * and a technician completion are written only by `confirmScope` and `completeWork`. Tasks and parts
 * only while work is in progress (invariant 3): never while a change is pending or after a rejection
 * before the person confirms the path.
 */
export const CHILD_WRITE_STATES = Object.freeze({
  finding: Object.freeze(['TECH_REVIEW', 'ARRIVED', 'IN_PROGRESS'] as const),
  scopeVersion: Object.freeze(['TECH_REVIEW', 'IN_PROGRESS'] as const),
  workTask: Object.freeze(['IN_PROGRESS'] as const),
  installedPart: Object.freeze(['IN_PROGRESS'] as const),
  serviceOutcome: Object.freeze(['COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED'] as const),
  customerSignoff: Object.freeze(['CUSTOMER_REVIEW'] as const),
  // FIX-HO-014 Part 3 (OD-W7-07 option A): the homeowner's statement of a problem, after completion
  // and until a person closes the work order
  customerConcern: Object.freeze(['COMPLETED', 'CUSTOMER_REVIEW'] as const),
  // OD-W5-06 option A (FIX-SVC-002 review M3): the path is recorded only while the rejection waits
  rejectionPathChoice: Object.freeze(['CUSTOMER_REJECTED'] as const),
  evidence: Object.freeze([
    'ARRIVED',
    'IN_PROGRESS',
    'SCOPE_CHANGE_PENDING',
    'CUSTOMER_APPROVED',
    'CUSTOMER_REJECTED',
  ] as const),
} satisfies Readonly<Record<string, readonly WorkOrderState[]>>);
export type ChildRecord = keyof typeof CHILD_WRITE_STATES;

/**
 * Decision D-3 (outline G-8): the Fulfillment appointment states at which the visit has reached each
 * work-order visit state. Fulfillment owns the visit; the work order follows it, one move at a time.
 */
export const VISIT_REACHED = Object.freeze({
  recordVisitScheduled: Object.freeze(['SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED'] as const),
  recordTechnicianEnRoute: Object.freeze(['EN_ROUTE', 'ARRIVED'] as const),
  recordTechnicianArrived: Object.freeze(['ARRIVED'] as const),
});
export type VisitOperation = keyof typeof VISIT_REACHED;
