import { describe, expect, test } from 'vitest';

import { WORK_ORDER_STATES } from '../value-objects/vocabulary.js';
import {
  APPOINTMENT_ID,
  ASSIGNMENT_ID,
  CHANGE_ID,
  HOMEOWNER,
  HOMEOWNER_ID,
  OTHER_TECH,
  OTHER_WORK_ORDER_ID,
  REQUEST_ID,
  STAFF,
  STAFF_ID,
  T0,
  T1,
  T2,
  TECH,
  TECH_ID,
  V1,
  V2,
  V3,
  WORK_ORDER_ID,
  change,
  codeOf,
  completion,
  confirmation,
  confirmedScope,
  history,
  proposalAppended,
  signoff,
  version,
  withChange,
  workOrder,
} from './fixtures.test-support.js';
import {
  acceptWorkOrder,
  mayAcceptWorkOrder,
  approveScopeChange,
  beginTechnicianReview,
  cancelAfterRejection,
  closeWorkOrder,
  openCustomerReview,
  prepareWorkOrder,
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
import { SUPERSEDABLE_STATES } from './transitions.js';

/** The guards of each work-order operation beyond the table (plan sections 3 and 4). */

describe('a legal move returns the change under the version read and one transition record', () => {
  test('acceptWorkOrder', () => {
    expect(acceptWorkOrder(workOrder('CREATED'), { actor: TECH })).toEqual({
      change: { id: WORK_ORDER_ID, state: 'ACCEPTED', version: 7 },
      transition: {
        aggregate: 'WorkOrder',
        operation: 'acceptWorkOrder',
        aggregateId: WORK_ORDER_ID,
        versionRead: 7,
        from: 'CREATED',
        to: 'ACCEPTED',
      },
    });
  });

  test('results are frozen', () => {
    const result = beginTechnicianReview(workOrder('ACCEPTED'));
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.change)).toBe(true);
  });
});

describe('technician operations need the work order own technician (D-9)', () => {
  test.each([
    ['acceptWorkOrder', () => acceptWorkOrder(workOrder('CREATED'), { actor: OTHER_TECH })],
    ['startWork', () => startWork(workOrder('ARRIVED'), { actor: STAFF })],
    [
      'requestScopeChange',
      () =>
        requestScopeChange(workOrder('IN_PROGRESS'), {
          actor: OTHER_TECH,
          proposedScopeVersionId: V2,
          scope: proposalAppended(),
          requestedAt: T1,
        }),
    ],
  ])('%s: another actor is refused', (_name, work) => {
    expect(codeOf(work).code).toBe('SERVICE_ACTOR_NOT_PERMITTED');
  });

  test('the actor is checked before the state, so a wrong actor learns nothing about it (review m5b)', () => {
    for (const state of WORK_ORDER_STATES) {
      expect(codeOf(() => startWork(workOrder(state), { actor: OTHER_TECH })).code).toBe(
        'SERVICE_ACTOR_NOT_PERMITTED',
      );
      expect(
        codeOf(() =>
          approveScopeChange(workOrder(state), change('PENDING', V1, V2), {
            actor: TECH,
            expectedChangeVersion: 3,
            proposedScopeVersionId: V2,
            scope: withChange('PENDING'),
            decidedAt: T1,
          }),
        ).code,
      ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    }
  });

  test('a malformed actor is the caller fault (TypeError)', () => {
    expect(() => acceptWorkOrder(workOrder('CREATED'), { actor: { kind: 'AI' } as never })).toThrow(
      TypeError,
    );
    expect(() => startWork(workOrder('ARRIVED'), undefined as never)).toThrow(TypeError);
  });
});

describe('the visit moves follow the Fulfillment appointment (D-3, outline G-8)', () => {
  const APPOINTMENT_STATES = [
    'UNSCHEDULED',
    'SCHEDULED',
    'CONFIRMED',
    'EN_ROUTE',
    'ARRIVED',
    'RESCHEDULED',
    'CANCELLED',
    'NO_SHOW',
    'UNKNOWN',
  ];
  const fact = (appointmentState: string) => ({
    visit: { assignmentId: ASSIGNMENT_ID, appointmentId: APPOINTMENT_ID, appointmentState },
  });

  test.each([
    [
      'recordVisitScheduled',
      'SCOPE_CONFIRMED',
      recordVisitScheduled,
      ['SCHEDULED', 'CONFIRMED', 'EN_ROUTE', 'ARRIVED'],
    ],
    ['recordTechnicianEnRoute', 'SCHEDULED', recordTechnicianEnRoute, ['EN_ROUTE', 'ARRIVED']],
    ['recordTechnicianArrived', 'EN_ROUTE', recordTechnicianArrived, ['ARRIVED']],
  ] as const)(
    '%s moves only once the appointment has reached it',
    (_name, from, operation, reached) => {
      for (const appointment of APPOINTMENT_STATES) {
        const run = () => operation(workOrder(from), fact(appointment));
        if ((reached as readonly string[]).includes(appointment))
          expect(run().change.state).not.toBe(from);
        else expect(codeOf(run).details).toEqual({ precondition: 'VISIT_NOT_REACHED' });
      }
    },
  );

  test('an appointment that ran ahead lets the work order catch up one move at a time', () => {
    let current = workOrder('SCOPE_CONFIRMED');
    const states: string[] = [];
    for (const operation of [
      recordVisitScheduled,
      recordTechnicianEnRoute,
      recordTechnicianArrived,
    ]) {
      const result = operation(current, fact('ARRIVED'));
      states.push(result.transition.to);
      current = workOrder(result.change.state, { version: current.version + 1 });
    }
    expect(states).toEqual(['SCHEDULED', 'EN_ROUTE', 'ARRIVED']);
  });

  test("a fact of another assignment is the caller's error", () => {
    expect(() =>
      recordVisitScheduled(workOrder('SCOPE_CONFIRMED'), {
        visit: {
          assignmentId: REQUEST_ID,
          appointmentId: APPOINTMENT_ID,
          appointmentState: 'SCHEDULED',
        },
      }),
    ).toThrow(TypeError);
  });
});

describe('requestScopeChange (OD-W5-06, D-8)', () => {
  test('proposes the latest version, based on the authorised one', () => {
    const result = requestScopeChange(workOrder('IN_PROGRESS'), {
      actor: TECH,
      proposedScopeVersionId: V2,
      scope: proposalAppended(),
      requestedAt: T1,
      id: CHANGE_ID,
    });
    expect(result.scopeChange).toEqual({
      id: CHANGE_ID,
      workOrderId: WORK_ORDER_ID,
      baseScopeVersionId: V1,
      proposedScopeVersionId: V2,
      requestedByTechnicianId: TECH_ID,
      requestedAt: T1,
    });
  });

  test('no proposal appended, a proposal not based on the authorised scope, or not the latest, is stale', () => {
    const cases = [
      confirmedScope(),
      history([version(V1, 1, null), version(V2, 2, null)], [confirmation(V1)]),
      history([version(V1, 1, null), version(V2, 2, V1), version(V3, 3, V1)], [confirmation(V1)]),
    ];
    for (const scope of cases) {
      expect(
        codeOf(() =>
          requestScopeChange(workOrder('IN_PROGRESS'), {
            actor: TECH,
            proposedScopeVersionId: V2,
            scope,
            requestedAt: T1,
          }),
        ).code,
      ).toBe('SERVICE_SCOPE_VERSION_STALE');
    }
  });

  test('no authorised scope, or a version already proposed in a decided change, is refused', () => {
    expect(
      codeOf(() =>
        requestScopeChange(workOrder('IN_PROGRESS'), {
          actor: TECH,
          proposedScopeVersionId: V2,
          scope: history([version(V1, 1, null), version(V2, 2, V1)]),
          requestedAt: T1,
        }),
      ).details,
    ).toEqual({ precondition: 'NO_AUTHORISED_SCOPE' });
    expect(
      codeOf(() =>
        requestScopeChange(workOrder('IN_PROGRESS'), {
          actor: TECH,
          proposedScopeVersionId: V2,
          scope: withChange('REJECTED'),
          requestedAt: T1,
        }),
      ).details,
    ).toEqual({ precondition: 'SCOPE_VERSION_ALREADY_PROPOSED' });
  });

  test("rows of another work order are the caller's error", () => {
    expect(() =>
      requestScopeChange(workOrder('IN_PROGRESS'), {
        actor: TECH,
        proposedScopeVersionId: V2,
        scope: history([version(V1, 1, null, { workOrderId: OTHER_WORK_ORDER_ID })]),
        requestedAt: T1,
      }),
    ).toThrow(TypeError);
  });
});

describe('approveScopeChange and rejectScopeChange move the change and the work order together', () => {
  const input = {
    actor: HOMEOWNER,
    expectedChangeVersion: 3,
    proposedScopeVersionId: V2,
    scope: withChange('PENDING'),
    decidedAt: T1,
  };

  test('two records, the work order first; the decision names the person and the version seen', () => {
    const result = rejectScopeChange(
      workOrder('SCOPE_CHANGE_PENDING'),
      change('PENDING', V1, V2),
      input,
    );
    expect(result.change.state).toBe('CUSTOMER_REJECTED');
    expect(result.decision).toEqual({
      id: CHANGE_ID,
      status: 'REJECTED',
      decidedByUserId: HOMEOWNER_ID,
      decidedAt: T1,
      version: 3,
    });
    expect(result.transitions.map((t) => [t.aggregate, t.from, t.to])).toEqual([
      ['WorkOrder', 'SCOPE_CHANGE_PENDING', 'CUSTOMER_REJECTED'],
      ['ScopeChange', 'PENDING', 'REJECTED'],
    ]);
  });

  test('a decision before the request is refused', () => {
    expect(
      codeOf(() =>
        approveScopeChange(
          workOrder('SCOPE_CHANGE_PENDING'),
          change('PENDING', V1, V2, { requestedAt: T1 }),
          { ...input, decidedAt: T0 },
        ),
      ).details,
    ).toEqual({ precondition: 'DECISION_BEFORE_REQUEST' });
  });

  test("a change of another work order is the caller's error", () => {
    expect(() =>
      approveScopeChange(
        workOrder('SCOPE_CHANGE_PENDING'),
        change('PENDING', V1, V2, { workOrderId: OTHER_WORK_ORDER_ID }),
        input,
      ),
    ).toThrow(TypeError);
  });
});

describe('after the decision (OD-W5-06)', () => {
  test('resumeApprovedWork refuses while a change is still pending', () => {
    expect(
      codeOf(() =>
        resumeApprovedWork(workOrder('CUSTOMER_APPROVED'), { scope: withChange('PENDING') }),
      ).details,
    ).toEqual({ precondition: 'SCOPE_CHANGE_STILL_PENDING' });
  });

  test.each([
    ['resumeAfterRejection', resumeAfterRejection, 'IN_PROGRESS'],
    ['cancelAfterRejection', cancelAfterRejection, 'CANCELLED'],
  ] as const)(
    '%s needs the technician choice and a person confirming it',
    (_name, operation, to) => {
      const scope = withChange('REJECTED');
      const result = operation(workOrder('CUSTOMER_REJECTED'), {
        chosenBy: TECH,
        confirmedBy: STAFF,
        scope,
      });
      expect(result.change.state).toBe(to);
      // G-COM-004-1 step 1: only the move into CANCELLED states a cause
      expect(result.transition.cancellationCause).toBe(
        to === 'CANCELLED' ? 'REJECTED_SCOPE_CHANGE' : undefined,
      );
      expect([result.chosenByTechnicianId, result.confirmedByUserId]).toEqual([TECH_ID, STAFF_ID]);
      // the choice must be the work order's own technician
      expect(
        codeOf(() =>
          operation(workOrder('CUSTOMER_REJECTED'), {
            chosenBy: OTHER_TECH,
            confirmedBy: STAFF,
            scope,
          }),
        ).code,
      ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
      // the technician cannot confirm their own choice
      expect(
        codeOf(() =>
          operation(workOrder('CUSTOMER_REJECTED'), { chosenBy: TECH, confirmedBy: TECH, scope }),
        ).code,
      ).toBe('SERVICE_ACTOR_NOT_PERMITTED');
      // and nothing is chosen while a change is still pending
      expect(
        codeOf(() =>
          operation(workOrder('CUSTOMER_REJECTED'), {
            chosenBy: TECH,
            confirmedBy: STAFF,
            scope: withChange('PENDING'),
          }),
        ).details,
      ).toEqual({ precondition: 'SCOPE_CHANGE_STILL_PENDING' });
    },
  );

  test('CANCELLED is reached from no other state (OD-SVC-003-01)', () => {
    for (const state of WORK_ORDER_STATES.filter((s) => s !== 'CUSTOMER_REJECTED')) {
      expect(
        codeOf(() =>
          cancelAfterRejection(workOrder(state), {
            chosenBy: TECH,
            confirmedBy: STAFF,
            scope: withChange('REJECTED'),
          }),
        ).code,
      ).toBe('SERVICE_INVALID_STATE_TRANSITION');
    }
  });
});

describe('customer review and closure (OD-W5-09)', () => {
  test('the review opens only on a technician completion of this work order', () => {
    expect(
      codeOf(() => openCustomerReview(workOrder('COMPLETED'), { completion: undefined })).details,
    ).toEqual({
      precondition: 'NO_TECHNICIAN_COMPLETION',
    });
    expect(() =>
      openCustomerReview(workOrder('COMPLETED'), {
        completion: completion({ workOrderId: OTHER_WORK_ORDER_ID }),
      }),
    ).toThrow(TypeError);
  });

  test('closure needs a recorded sign-off of this work order; an unsigned work order is not closed', () => {
    expect(closeWorkOrder(workOrder('CUSTOMER_REVIEW'), { signoff: signoff() }).change.state).toBe(
      'CLOSED',
    );
    expect(
      codeOf(() => closeWorkOrder(workOrder('CUSTOMER_REVIEW'), { signoff: undefined })).details,
    ).toEqual({
      precondition: 'NO_CUSTOMER_SIGNOFF',
    });
    expect(() =>
      closeWorkOrder(workOrder('CUSTOMER_REVIEW'), {
        signoff: signoff({ workOrderId: OTHER_WORK_ORDER_ID }),
      }),
    ).toThrow(TypeError);
  });
});

describe('prepareWorkOrder (D-6)', () => {
  test("another request's work order in the list is the caller's error", () => {
    expect(() =>
      prepareWorkOrder(
        { serviceRequestId: REQUEST_ID, assignmentId: ASSIGNMENT_ID, technicianId: TECH_ID },
        [workOrder('CLOSED', { serviceRequestId: ASSIGNMENT_ID })],
      ),
    ).toThrow(TypeError);
  });
});

describe('supersedeWorkOrder: OD-SVC-003-01 option N (FIX-SVC-002 D-3)', () => {
  const NEW_ASSIGNMENT = '00000000-0000-4000-8000-000000000022';
  const reassignment = {
    assignmentId: NEW_ASSIGNMENT,
    serviceRequestId: REQUEST_ID,
    assignedAt: T1,
  };
  const takenOver = { assignmentId: ASSIGNMENT_ID, endedAt: T1, endReason: 'STAFF_TAKEOVER' };
  const ended = { assignment: takenOver, reassignment };

  test.each([...SUPERSEDABLE_STATES])(
    'from %s, an ended assignment closes the work order as CANCELLED',
    (state) => {
      const result = supersedeWorkOrder(workOrder(state), ended);
      expect(result).toEqual({
        change: { id: WORK_ORDER_ID, state: 'CANCELLED', version: 7 },
        transition: {
          aggregate: 'WorkOrder',
          operation: 'supersedeWorkOrder',
          aggregateId: WORK_ORDER_ID,
          versionRead: 7,
          from: state,
          to: 'CANCELLED',
          cancellationCause: 'SUPERSEDED',
        },
        assignmentEndedAt: T1,
      });
    },
  );

  test('a live assignment is no reason: ASSIGNMENT_NOT_ENDED, whatever the state', () => {
    for (const endedAt of [null, undefined]) {
      expect(
        codeOf(() =>
          supersedeWorkOrder(workOrder('ARRIVED'), {
            assignment: {
              assignmentId: ASSIGNMENT_ID,
              endedAt: endedAt as unknown as null,
              endReason: null,
            },
            reassignment,
          }),
        ),
      ).toEqual({
        code: 'SERVICE_PRECONDITION_NOT_MET',
        details: { precondition: 'ASSIGNMENT_NOT_ENDED' },
      });
    }
  });

  test('IN_PROGRESS and every later state stay refused even with an ended assignment', () => {
    const later = WORK_ORDER_STATES.filter(
      (s) => !(SUPERSEDABLE_STATES as readonly string[]).includes(s),
    );
    expect(later).toContain('IN_PROGRESS');
    for (const state of later) {
      expect(codeOf(() => supersedeWorkOrder(workOrder(state), ended)).code, state).toBe(
        'SERVICE_INVALID_STATE_TRANSITION',
      );
    }
  });

  test("the fact must be the work order's own assignment and a valid instant", () => {
    expect(() =>
      supersedeWorkOrder(workOrder('CREATED'), {
        assignment: { ...takenOver, assignmentId: APPOINTMENT_ID },
        reassignment,
      }),
    ).toThrow(TypeError);
    expect(() =>
      supersedeWorkOrder(workOrder('CREATED'), {
        assignment: { ...takenOver, endedAt: new Date('x') },
        reassignment,
      }),
    ).toThrow(TypeError);
    expect(() => supersedeWorkOrder(workOrder('CREATED'), {} as unknown as typeof ended)).toThrow(
      TypeError,
    );
  });

  test('FIX-FUL-008 D-11: only an end through the staff takeover supersedes; a cancellation, an unrecorded end or no reason never does', () => {
    for (const endReason of ['REQUEST_CANCELLED', 'UNRECORDED', null, 'staff_takeover']) {
      expect(
        codeOf(() =>
          supersedeWorkOrder(workOrder('ARRIVED'), {
            assignment: { ...takenOver, endReason },
            reassignment,
          }),
        ),
        String(endReason),
      ).toEqual({
        code: 'SERVICE_PRECONDITION_NOT_MET',
        details: { precondition: 'ASSIGNMENT_NOT_TAKEN_OVER' },
      });
    }
  });

  test('the takeover must have been followed by a reassignment after the end (round 17: assignTechnician then creates the new assignment)', () => {
    const refusal = (next: typeof reassignment) =>
      codeOf(() =>
        supersedeWorkOrder(workOrder('ARRIVED'), {
          assignment: takenOver,
          reassignment: next,
        }),
      );
    const notReassigned = {
      code: 'SERVICE_PRECONDITION_NOT_MET',
      details: { precondition: 'NOT_REASSIGNED' },
    };
    // the same assignment, another request, or an assignment made before the end
    expect(refusal({ ...reassignment, assignmentId: ASSIGNMENT_ID })).toEqual(notReassigned);
    expect(refusal({ ...reassignment, serviceRequestId: OTHER_WORK_ORDER_ID })).toEqual(
      notReassigned,
    );
    expect(refusal({ ...reassignment, assignedAt: T0 })).toEqual(notReassigned);
    // made at or after the end: superseded
    expect(
      supersedeWorkOrder(workOrder('ARRIVED'), {
        assignment: takenOver,
        reassignment: { ...reassignment, assignedAt: T2 },
      }).change.state,
    ).toBe('CANCELLED');
  });
});

describe('FIX-TECH-007 (G-TECH-007-1): the read states what AcceptWorkOrder accepts, by its own steps', () => {
  test('mayAcceptWorkOrder is exactly the states in which accept then review both move', () => {
    for (const state of WORK_ORDER_STATES) {
      let accepted = true;
      try {
        const first = acceptWorkOrder(workOrder(state), { actor: TECH });
        beginTechnicianReview({ ...workOrder(state), state: first.change.state });
      } catch {
        accepted = false;
      }
      expect(mayAcceptWorkOrder(workOrder(state)), state).toBe(accepted);
    }
    expect(WORK_ORDER_STATES.filter((s) => mayAcceptWorkOrder(workOrder(s)))).toEqual(['CREATED']);
  });

  test('anything but a state refusal is a defect, not an answer', () => {
    expect(() => mayAcceptWorkOrder({ ...workOrder('CREATED'), technicianId: 'x' })).toThrow();
  });
});
