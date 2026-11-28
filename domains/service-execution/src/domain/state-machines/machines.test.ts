import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import {
  EVIDENCE_PROCESSING_STATUSES,
  SCOPE_CHANGE_STATUSES,
  WORK_ORDER_STATES,
  type EvidenceProcessingStatus,
  type ScopeChangeStatus,
  type WorkOrderState,
} from '../value-objects/vocabulary.js';
import { confirmEvidenceUpload, rejectEvidenceUpload } from './evidence-operations.js';
import {
  APPOINTMENT_ID,
  ASSIGNMENT_ID,
  HOMEOWNER,
  REQUEST_ID,
  STAFF,
  T1,
  T2,
  TECH,
  V1,
  V2,
  change,
  completion,
  conditions,
  confirmedScope,
  enoughEvidence,
  evidence,
  proposalAppended,
  signoff,
  withChange,
  workOrder,
} from './fixtures.test-support.js';
import {
  amendedSpecificationEdges,
  amendmentEdges,
  fulfillmentStates,
  specificationEdges,
} from './spec-states.test-support.js';
import {
  EVIDENCE_MACHINE,
  EVIDENCE_OPERATIONS,
  type EvidenceOperation,
  MACHINES,
  type MachineDefinition,
  SCOPE_CHANGE_MACHINE,
  SCOPE_CHANGE_OPERATIONS,
  type ScopeChangeOperation,
  VISIT_REACHED,
  WORK_ORDER_MACHINE,
  WORK_ORDER_OPERATIONS,
  IN_WORK_CLOSABLE_STATES,
  STAFF_CLOSABLE_STATES,
  SUPERSEDABLE_STATES,
  type WorkOrderOperation,
  isLegalMove,
} from './transitions.js';
import {
  acceptWorkOrder,
  approveScopeChange,
  beginTechnicianReview,
  cancelAfterAssignmentEnded,
  cancelAfterRejection,
  closeWorkOrder,
  completeWork,
  confirmScope,
  openCustomerReview,
  recordTechnicianArrived,
  recordTechnicianEnRoute,
  recordVisitScheduled,
  rejectScopeChange,
  requestScopeChange,
  resumeAfterRejection,
  resumeApprovedWork,
  startWork,
  supersedeWorkOrder,
} from './work-order-operations.js';

/**
 * The mechanical guards of FIX-SVC-003 (plan section 6, AC-1). Derived from specification section 5,
 * not from a list in this file:
 *  - the work-order table's (from, to) pairs EQUAL the arrows of section 5: nothing added or missing;
 *  - every (state, operation) pair is driven through the REAL operation, with context that satisfies
 *    every other rule, so a refusal can only be the table's: it must succeed exactly where the table
 *    has a row and refuse with `SERVICE_INVALID_STATE_TRANSITION` everywhere else;
 *  - every (from, to) state pair is asserted legal or refused.
 */

const SECTION_5_EDGES = specificationEdges();
/** Section 5 with its dated amendments (FIX-SVC-002: the supersession of OD-SVC-003-01 option N). */
const SPEC_EDGES = amendedSpecificationEdges();

describe('the work-order machine is exactly specification section 5 as amended', () => {
  test('the section 5 arrows are parsed: 16 edges, the branch from SCOPE_CHANGE_PENDING included', () => {
    expect(SECTION_5_EDGES).toHaveLength(16);
    expect(SECTION_5_EDGES).toContain('SCOPE_CHANGE_PENDING>CUSTOMER_REJECTED');
    expect(SECTION_5_EDGES).toContain('CUSTOMER_REJECTED>CANCELLED');
    expect(SECTION_5_EDGES).toContain('SCHEDULED>EN_ROUTE');
  });

  test('the amendments add exactly the seven supersession arrows (2026-11-24, OD-SVC-003-01 option N) and the three in-work staff-close arrows (2026-11-28, OD-SVC-003-05 option A), all into CANCELLED', () => {
    expect([...amendmentEdges()].sort()).toEqual(
      [...SUPERSEDABLE_STATES, ...IN_WORK_CLOSABLE_STATES]
        .map((from) => `${from}>CANCELLED`)
        .sort(),
    );
    expect([...IN_WORK_CLOSABLE_STATES]).toEqual([
      'IN_PROGRESS',
      'SCOPE_CHANGE_PENDING',
      'CUSTOMER_APPROVED',
    ]);
    expect(SPEC_EDGES).toHaveLength(26);
    // completion is never undone by a cancel: no arrow into CANCELLED from COMPLETED on
    for (const later of ['COMPLETED', 'CUSTOMER_REVIEW', 'CLOSED']) {
      expect(SPEC_EDGES).not.toContain(`${later}>CANCELLED`);
    }
  });

  test('the staff close may leave exactly the non-terminal states before COMPLETED, each by its one row into CANCELLED (OD-SVC-003-05 option A)', () => {
    const into = WORK_ORDER_MACHINE.transitions.filter((t) => t.to === 'CANCELLED');
    expect(into.map((t) => t.from).sort()).toEqual([...STAFF_CLOSABLE_STATES].sort());
    expect(new Set(into.map((t) => t.from)).size).toBe(into.length);
    expect([...STAFF_CLOSABLE_STATES].sort()).toEqual(
      WORK_ORDER_MACHINE.states
        .filter(
          (s) =>
            !WORK_ORDER_MACHINE.terminal.includes(s as 'CLOSED') &&
            s !== 'COMPLETED' &&
            s !== 'CUSTOMER_REVIEW',
        )
        .sort(),
    );
  });

  test('the table moves along exactly the specification arrows, one operation per arrow', () => {
    const table = WORK_ORDER_MACHINE.transitions.map((t) => `${t.from}>${t.to}`);
    expect(new Set(table).size).toBe(table.length);
    expect([...table].sort()).toEqual([...SPEC_EDGES].sort());
  });

  test('the states are the specification states; CANCELLED is entered only after a rejection, by supersession before IN_PROGRESS (OD-SVC-003-01 option N) or by the staff close during work (OD-SVC-003-05 option A)', () => {
    const states = new Set(SPEC_EDGES.flatMap((e) => e.split('>')));
    expect([...WORK_ORDER_MACHINE.states].sort()).toEqual([...states].sort());
    expect(WORK_ORDER_MACHINE.transitions.filter((t) => t.to === 'CANCELLED')).toEqual([
      { from: 'CUSTOMER_REJECTED', operation: 'cancelAfterRejection', to: 'CANCELLED' },
      ...SUPERSEDABLE_STATES.map((from) => ({
        from,
        operation: 'supersedeWorkOrder',
        to: 'CANCELLED',
      })),
      ...IN_WORK_CLOSABLE_STATES.map((from) => ({
        from,
        operation: 'cancelAfterAssignmentEnded',
        to: 'CANCELLED',
      })),
    ]);
  });

  test('the visit moves name only Fulfillment appointment states, in the order of its chain (D-3)', () => {
    const appointment = fulfillmentStates('Appointment');
    const chain = ['SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED'];
    for (const state of chain) expect(appointment).toContain(state);
    expect([...VISIT_REACHED.recordVisitScheduled]).toEqual(chain);
    expect([...VISIT_REACHED.recordTechnicianEnRoute]).toEqual(chain.slice(2));
    expect([...VISIT_REACHED.recordTechnicianArrived]).toEqual(chain.slice(3));
  });
});

describe('every machine is well formed', () => {
  test.each(MACHINES.map((m) => [m.aggregate, m] as [string, MachineDefinition<string, string>]))(
    '%s: every state is initial or entered; the initial state is entered by none',
    (_name, machine) => {
      for (const state of machine.states) {
        const entered = machine.transitions.some((t) => t.to === state);
        expect(entered || state === machine.initial, state).toBe(true);
      }
      expect(machine.transitions.filter((t) => t.to === machine.initial)).toEqual([]);
    },
  );

  test.each(MACHINES.map((m) => [m.aggregate, m] as [string, MachineDefinition<string, string>]))(
    '%s: every state is exactly one of left-by-a-row and terminal',
    (_name, machine) => {
      for (const state of machine.states) {
        const left = machine.transitions.some((t) => t.from === state);
        expect(left !== machine.terminal.includes(state), state).toBe(true);
      }
      for (const state of machine.terminal) expect(machine.states).toContain(state);
    },
  );

  test.each(MACHINES.map((m) => [m.aggregate, m] as [string, MachineDefinition<string, string>]))(
    '%s: no row repeats a (state, operation) pair, none loops, every state is known',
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

  test('the machines hold the FIX-SVC-001 vocabularies; terminal sets are as planned', () => {
    expect(WORK_ORDER_MACHINE.states).toBe(WORK_ORDER_STATES);
    expect(SCOPE_CHANGE_MACHINE.states).toBe(SCOPE_CHANGE_STATUSES);
    expect(EVIDENCE_MACHINE.states).toBe(EVIDENCE_PROCESSING_STATUSES);
    expect([...WORK_ORDER_MACHINE.terminal]).toEqual(['CLOSED', 'CANCELLED']);
    expect([...SCOPE_CHANGE_MACHINE.terminal]).toEqual(['APPROVED', 'REJECTED']);
    expect([...EVIDENCE_MACHINE.terminal]).toEqual(['UPLOADED', 'REJECTED']);
  });

  test('the open-work-order index of migration 0054 treats exactly the terminal states as closed (D-6)', () => {
    const migration = readFileSync(
      new URL(
        '../../../../../platform/database/migrations/0054_service-open-work-order.sql',
        import.meta.url,
      ),
      'utf8',
    );
    const notIn = /WHERE state NOT IN \(([^)]*)\)/.exec(migration)?.[1] ?? '';
    const listed = [...notIn.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
    expect(listed.sort()).toEqual([...WORK_ORDER_MACHINE.terminal].sort());
  });

  test('every scope-change row runs in the same operation as a work-order row of the branch', () => {
    for (const t of SCOPE_CHANGE_MACHINE.transitions) {
      const paired = WORK_ORDER_MACHINE.transitions.filter((w) => w.operation === t.operation);
      expect(paired, t.operation).toHaveLength(1);
      expect(paired[0]?.from).toBe('SCOPE_CHANGE_PENDING');
    }
  });
});

// Drivers: every operation with context that satisfies every other rule. A Record keyed by the
// operation union fails to compile when an operation is added without a driver.

const arrived = {
  visit: {
    assignmentId: ASSIGNMENT_ID,
    appointmentId: APPOINTMENT_ID,
    appointmentState: 'ARRIVED',
  },
};
const decision = {
  actor: HOMEOWNER,
  expectedChangeVersion: 3,
  proposedScopeVersionId: V2,
  scope: withChange('PENDING'),
  decidedAt: T1,
};
const afterRejection = { chosenBy: TECH, confirmedBy: STAFF, scope: withChange('REJECTED') };

const driveWorkOrder: Record<WorkOrderOperation, (s: WorkOrderState) => { state: string }> = {
  acceptWorkOrder: (s) => acceptWorkOrder(workOrder(s), { actor: TECH }).change,
  beginTechnicianReview: (s) => beginTechnicianReview(workOrder(s)).change,
  confirmScope: (s) =>
    confirmScope(workOrder(s), {
      actor: TECH,
      scopeVersionId: V1,
      scope: { versions: confirmedScope().versions, confirmations: [], changes: [] },
      confirmedAt: T1,
    }).change,
  recordVisitScheduled: (s) => recordVisitScheduled(workOrder(s), arrived).change,
  recordTechnicianEnRoute: (s) => recordTechnicianEnRoute(workOrder(s), arrived).change,
  recordTechnicianArrived: (s) => recordTechnicianArrived(workOrder(s), arrived).change,
  startWork: (s) => startWork(workOrder(s), { actor: TECH }).change,
  completeWork: (s) =>
    completeWork(workOrder(s), {
      actor: TECH,
      conditions: conditions(),
      evidence: enoughEvidence(),
      completedAt: T1,
    }).change,
  openCustomerReview: (s) => openCustomerReview(workOrder(s), { completion: completion() }).change,
  closeWorkOrder: (s) => closeWorkOrder(workOrder(s), { signoff: signoff() }).change,
  requestScopeChange: (s) =>
    requestScopeChange(workOrder(s), {
      actor: TECH,
      proposedScopeVersionId: V2,
      scope: proposalAppended(),
      requestedAt: T1,
    }).change,
  approveScopeChange: (s) =>
    approveScopeChange(workOrder(s), change('PENDING', V1, V2), decision).change,
  rejectScopeChange: (s) =>
    rejectScopeChange(workOrder(s), change('PENDING', V1, V2), decision).change,
  resumeApprovedWork: (s) =>
    resumeApprovedWork(workOrder(s), { scope: withChange('APPROVED') }).change,
  resumeAfterRejection: (s) => resumeAfterRejection(workOrder(s), afterRejection).change,
  cancelAfterRejection: (s) => cancelAfterRejection(workOrder(s), afterRejection).change,
  supersedeWorkOrder: (s) =>
    supersedeWorkOrder(workOrder(s), {
      assignment: { assignmentId: ASSIGNMENT_ID, endedAt: T1, endReason: 'STAFF_TAKEOVER' },
      reassignment: { assignmentId: APPOINTMENT_ID, serviceRequestId: REQUEST_ID, assignedAt: T2 },
    }).change,
  cancelAfterAssignmentEnded: (s) =>
    cancelAfterAssignmentEnded(workOrder(s), {
      assignment: { assignmentId: ASSIGNMENT_ID, endedAt: T1, endReason: 'REQUEST_CANCELLED' },
      awaiting: undefined,
    }).change,
};

const driveScopeChange: Record<ScopeChangeOperation, (s: ScopeChangeStatus) => string> = {
  approveScopeChange: (s) =>
    approveScopeChange(workOrder('SCOPE_CHANGE_PENDING'), change(s, V1, V2), decision)
      .transitions[1].to,
  rejectScopeChange: (s) =>
    rejectScopeChange(workOrder('SCOPE_CHANGE_PENDING'), change(s, V1, V2), decision).transitions[1]
      .to,
};

const driveEvidence: Record<EvidenceOperation, (s: EvidenceProcessingStatus) => string> = {
  confirmEvidenceUpload: (s) =>
    confirmEvidenceUpload(evidence('BEFORE', {}, s), { verifiedAt: T2 }).transition.to,
  rejectEvidenceUpload: (s) => rejectEvidenceUpload(evidence('BEFORE', {}, s)).transition.to,
};

function outcome(work: () => string): string {
  try {
    return work();
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === undefined) throw error;
    return code;
  }
}

function driveAll<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  operations: readonly Operation[],
  drivers: Record<Operation, (s: State) => string>,
): { legal: number; refused: number } {
  expect(Object.keys(drivers).sort()).toEqual([...operations].sort());
  let legal = 0;
  let refused = 0;
  for (const state of machine.states) {
    for (const operation of operations) {
      const row = machine.transitions.find((t) => t.from === state && t.operation === operation);
      const result = outcome(() => drivers[operation](state));
      if (row === undefined) {
        expect(result, `${state} x ${operation} must be refused`).toBe(
          'SERVICE_INVALID_STATE_TRANSITION',
        );
        refused += 1;
      } else {
        expect(result, `${state} x ${operation} must move to ${row.to}`).toBe(row.to);
        legal += 1;
      }
    }
  }
  expect(legal).toBe(machine.transitions.length);
  expect(legal + refused).toBe(machine.states.length * operations.length);
  return { legal, refused };
}

describe('every (state, operation) pair is driven through the real operation', () => {
  test('WorkOrder: 15 states x 18 operations, 26 legal, 244 refused', () => {
    const drivers = Object.fromEntries(
      Object.entries(driveWorkOrder).map(([op, drive]) => [
        op,
        (s: WorkOrderState) => drive(s).state,
      ]),
    ) as Record<WorkOrderOperation, (s: WorkOrderState) => string>;
    expect(driveAll(WORK_ORDER_MACHINE, WORK_ORDER_OPERATIONS, drivers)).toEqual({
      legal: 26,
      refused: 244,
    });
  });

  test('ScopeChange: 3 statuses x 2 operations, 2 legal, 4 refused (on a pending work order)', () => {
    expect(driveAll(SCOPE_CHANGE_MACHINE, SCOPE_CHANGE_OPERATIONS, driveScopeChange)).toEqual({
      legal: 2,
      refused: 4,
    });
  });

  test('CompletionEvidence: 3 statuses x 2 operations, 2 legal, 4 refused', () => {
    expect(driveAll(EVIDENCE_MACHINE, EVIDENCE_OPERATIONS, driveEvidence)).toEqual({
      legal: 2,
      refused: 4,
    });
  });

  test('every state pair of every machine is legal exactly where an independent source says (review m7)', () => {
    // WorkOrder: the arrows of specification section 5 and its dated amendments, parsed from the
    // specification itself;
    // ScopeChange and CompletionEvidence: the pairs written out here from plan section 3
    const expected: Record<string, ReadonlySet<string>> = {
      WorkOrder: new Set(SPEC_EDGES),
      ScopeChange: new Set(['PENDING>APPROVED', 'PENDING>REJECTED']),
      CompletionEvidence: new Set(['PENDING_UPLOAD>UPLOADED', 'PENDING_UPLOAD>REJECTED']),
    };
    let seen = 0;
    let legal = 0;
    for (const machine of MACHINES as readonly MachineDefinition<string, string>[]) {
      const pairs = expected[machine.aggregate];
      if (pairs === undefined) throw new Error(`no source for ${machine.aggregate}`);
      for (const from of machine.states) {
        for (const to of machine.states) {
          const isExpected = pairs.has(`${from}>${to}`);
          expect(isLegalMove(machine, from, to), `${machine.aggregate} ${from}>${to}`).toBe(
            isExpected,
          );
          seen += 1;
          if (isExpected) legal += 1;
        }
      }
    }
    expect(seen).toBe(15 ** 2 + 3 ** 2 + 3 ** 2);
    expect(legal).toBe(26 + 2 + 2);
  });

  test('a refusal names the machine, the state and the operation, and nothing else', () => {
    try {
      startWork(workOrder('CLOSED'), { actor: TECH });
      expect.unreachable();
    } catch (error) {
      expect((error as { details?: unknown }).details).toEqual({
        aggregate: 'WorkOrder',
        from: 'CLOSED',
        operation: 'startWork',
      });
    }
  });
});
