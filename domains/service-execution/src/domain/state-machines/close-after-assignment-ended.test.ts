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
import { closeAfterAssignmentEnded } from './work-order-operations.js';

/**
 * OD-SVC-003-02 (founder round 21; plan D-2, D-3): the pure rule of the staff close. Only from
 * `CUSTOMER_REJECTED`, only once Fulfillment ended the work order's own assignment, never while a
 * recorded `CANCEL` awaits its confirmation; through the table's one row for the arrow.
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

  test('every other state is refused by the table: no general cancel (OD-SVC-003-01 option N)', () => {
    for (const state of WORK_ORDER_STATES.filter((s) => s !== 'CUSTOMER_REJECTED')) {
      expect(
        codeOf(() =>
          closeAfterAssignmentEnded(workOrder(state), { assignment: ended, awaiting: undefined }),
        ).code,
        state,
      ).toBe('SERVICE_INVALID_STATE_TRANSITION');
    }
  });

  test('a live assignment is not ended: ASSIGNMENT_NOT_ENDED', () => {
    const refused = codeOf(() =>
      closeAfterAssignmentEnded(workOrder('CUSTOMER_REJECTED'), {
        assignment: { ...ended, endedAt: null, endReason: null },
        awaiting: undefined,
      }),
    );
    expect(refused).toEqual({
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
