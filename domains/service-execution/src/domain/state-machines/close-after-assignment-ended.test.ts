import { describe, expect, test } from 'vitest';

import type { RejectionPathChoice } from '../aggregates/model.js';
import { WORK_ORDER_STATES } from '../value-objects/vocabulary.js';
import {
  ASSIGNMENT_ID,
  CHANGE_ID,
  OTHER_WORK_ORDER_ID,
  T0,
  T1,
  TECH_ID,
  WORK_ORDER_ID,
  codeOf,
  workOrder,
} from './fixtures.test-support.js';
import {
  IN_WORK_CLOSABLE_STATES,
  STAFF_CLOSABLE_STATES,
  SUPERSEDABLE_STATES,
} from './transitions.js';
import { cancelAfterAssignmentEnded, closeAfterAssignmentEnded } from './work-order-operations.js';

/**
 * OD-SVC-003-02 (founder round 21; plan D-2, D-3), widened by OD-SVC-003-05 option A (founder round
 * 25; plan section 8, D-R4): the pure rule of the staff close. From any non-terminal state before
 * `COMPLETED`, only once Fulfillment ended the work order's own assignment, never while a recorded
 * `CANCEL` awaits its confirmation; through the table's one row for the arrow.
 */
const ended = { assignmentId: ASSIGNMENT_ID, endedAt: T1, endReason: 'REQUEST_CANCELLED' };
const choice = (path: 'RESUME' | 'CANCEL', workOrderId = WORK_ORDER_ID): RejectionPathChoice =>
  Object.freeze({
    id: '00000000-0000-4000-8000-000000000401',
    workOrderId,
    scopeChangeId: CHANGE_ID,
    choice: path,
    chosenByTechnicianId: TECH_ID,
    chosenAt: T0,
    confirmedByUserId: null,
    confirmedAt: null,
    createdAt: T0,
  });

describe('closeAfterAssignmentEnded', () => {
  test('a stranded work order with no recorded path closes as CANCELLED through cancelAfterRejection, under the version read', () => {
    const wo = workOrder('CUSTOMER_REJECTED', { version: 7 });
    const closed = closeAfterAssignmentEnded(wo, { assignment: ended, awaiting: undefined });
    expect(closed.change).toEqual({ id: WORK_ORDER_ID, state: 'CANCELLED', version: 7 });
    expect(closed.transition).toMatchObject({
      aggregate: 'WorkOrder',
      operation: 'cancelAfterRejection',
      from: 'CUSTOMER_REJECTED',
      to: 'CANCELLED',
    });
    expect(closed.assignmentEndedAt).toBe(T1);
  });

  test('a frozen RESUME (nobody can confirm it once the assignment ended) may be closed', () => {
    const wo = workOrder('CUSTOMER_REJECTED');
    expect(
      closeAfterAssignmentEnded(wo, { assignment: ended, awaiting: choice('RESUME') }).change.state,
    ).toBe('CANCELLED');
  });

  test('OD-SVC-003-05 option A: each state before completion closes through the one row of its arrow into CANCELLED', () => {
    const expected: Record<string, string> = {
      CUSTOMER_REJECTED: 'cancelAfterRejection',
      ...Object.fromEntries(SUPERSEDABLE_STATES.map((s) => [s, 'supersedeWorkOrder'])),
      ...Object.fromEntries(IN_WORK_CLOSABLE_STATES.map((s) => [s, 'cancelAfterAssignmentEnded'])),
    };
    expect(Object.keys(expected).sort()).toEqual([...STAFF_CLOSABLE_STATES].sort());
    expect(STAFF_CLOSABLE_STATES).toHaveLength(11);
    for (const state of STAFF_CLOSABLE_STATES) {
      const closed = closeAfterAssignmentEnded(workOrder(state, { version: 4 }), {
        assignment: ended,
        awaiting: undefined,
      });
      expect(closed.change, state).toEqual({ id: WORK_ORDER_ID, state: 'CANCELLED', version: 4 });
      expect(closed.transition, state).toMatchObject({
        operation: expected[state],
        from: state,
        to: 'CANCELLED',
        // G-COM-004-1 step 1: its own cause, whichever arrow it takes
        cancellationCause: 'ASSIGNMENT_ENDED',
      });
    }
  });

  test('from COMPLETED on the table refuses: a completed job is never cancelled, and no general cancel', () => {
    const others = WORK_ORDER_STATES.filter(
      (s) => !(STAFF_CLOSABLE_STATES as readonly string[]).includes(s),
    );
    expect([...others].sort()).toEqual(['CANCELLED', 'CLOSED', 'COMPLETED', 'CUSTOMER_REVIEW']);
    for (const state of others) {
      expect(
        codeOf(() =>
          closeAfterAssignmentEnded(workOrder(state), { assignment: ended, awaiting: undefined }),
        ).code,
        state,
      ).toBe('SERVICE_INVALID_STATE_TRANSITION');
    }
  });

  test('a live assignment is not ended, in every state the close may leave: ASSIGNMENT_NOT_ENDED', () => {
    for (const state of STAFF_CLOSABLE_STATES) {
      const refused = codeOf(() =>
        closeAfterAssignmentEnded(workOrder(state), {
          assignment: { ...ended, endedAt: null, endReason: null },
          awaiting: undefined,
        }),
      );
      expect(refused, state).toEqual({
        code: 'SERVICE_PRECONDITION_NOT_MET',
        details: { precondition: 'ASSIGNMENT_NOT_ENDED' },
      });
    }
  });

  test('the supersession row is taken without supersession: any end reason, no reassignment', () => {
    const closed = closeAfterAssignmentEnded(workOrder('SCHEDULED'), {
      assignment: { ...ended, endReason: 'UNRECORDED' },
      awaiting: undefined,
    });
    expect(closed.transition.operation).toBe('supersedeWorkOrder');
    expect(closed.change.state).toBe('CANCELLED');
  });

  test('the strict in-work operation leaves only its three states, and only once the assignment ended', () => {
    for (const state of WORK_ORDER_STATES) {
      const run = () =>
        cancelAfterAssignmentEnded(workOrder(state), { assignment: ended, awaiting: undefined });
      if ((IN_WORK_CLOSABLE_STATES as readonly string[]).includes(state)) {
        expect(run().change.state, state).toBe('CANCELLED');
        expect(run().transition.cancellationCause, state).toBe('ASSIGNMENT_ENDED');
      } else {
        expect(codeOf(run).code, state).toBe('SERVICE_INVALID_STATE_TRANSITION');
      }
    }
    expect(
      codeOf(() =>
        cancelAfterAssignmentEnded(workOrder('IN_PROGRESS'), {
          assignment: { ...ended, endedAt: null },
          awaiting: undefined,
        }),
      ),
    ).toEqual({
      code: 'SERVICE_PRECONDITION_NOT_MET',
      details: { precondition: 'ASSIGNMENT_NOT_ENDED' },
    });
  });

  test('a recorded CANCEL awaiting confirmation is refused: its confirmation closes it', () => {
    const refused = codeOf(() =>
      closeAfterAssignmentEnded(workOrder('CUSTOMER_REJECTED'), {
        assignment: ended,
        awaiting: choice('CANCEL'),
      }),
    );
    expect(refused).toEqual({
      code: 'SERVICE_PRECONDITION_NOT_MET',
      details: { precondition: 'REJECTION_PATH_AWAITING_CONFIRMATION' },
    });
  });

  test("another assignment, a malformed fact or another work order's choice is a caller defect (TypeError)", () => {
    const wo = workOrder('CUSTOMER_REJECTED');
    expect(() =>
      closeAfterAssignmentEnded(wo, {
        assignment: { ...ended, assignmentId: OTHER_WORK_ORDER_ID },
        awaiting: undefined,
      }),
    ).toThrow(TypeError);
    expect(() =>
      closeAfterAssignmentEnded(wo, { assignment: undefined as never, awaiting: undefined }),
    ).toThrow(TypeError);
    expect(() =>
      closeAfterAssignmentEnded(wo, {
        assignment: { ...ended, endedAt: 'yesterday' as never },
        awaiting: undefined,
      }),
    ).toThrow(TypeError);
    expect(() =>
      closeAfterAssignmentEnded(wo, {
        assignment: ended,
        awaiting: choice('RESUME', OTHER_WORK_ORDER_ID),
      }),
    ).toThrow(TypeError);
  });
});
