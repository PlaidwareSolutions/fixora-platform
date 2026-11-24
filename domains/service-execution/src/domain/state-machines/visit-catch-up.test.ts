import { describe, expect, test } from 'vitest';

import { WORK_ORDER_STATES, type WorkOrderState } from '../value-objects/vocabulary.js';
import {
  APPOINTMENT_ID,
  ASSIGNMENT_ID,
  REQUEST_ID,
  codeOf,
  workOrder,
} from './fixtures.test-support.js';
import { fulfillmentStates } from './spec-states.test-support.js';
import { WORK_ORDER_MACHINE } from './transitions.js';
import {
  VISIT_MOVES,
  dueVisitMoves,
  recordTechnicianArrived,
  recordTechnicianEnRoute,
  recordVisitScheduled,
} from './work-order-operations.js';

/**
 * Review M1: `dueVisitMoves` tells a caller which visit moves are due, and why none are. Driven
 * across all 15 work-order states x every Fulfillment appointment state (plus an unknown one), with
 * the expected answer derived from the transition table, not from the helper's own level map.
 */

const APPOINTMENT_STATES = [...fulfillmentStates('Appointment'), 'UNKNOWN'];
const fact = (appointmentState: string) => ({
  assignmentId: ASSIGNMENT_ID,
  appointmentId: APPOINTMENT_ID,
  appointmentState,
});

/** States reachable from `from` through the table (including `from`). */
function reachable(from: WorkOrderState): Set<WorkOrderState> {
  const seen = new Set<WorkOrderState>([from]);
  let frontier = [from];
  while (frontier.length > 0) {
    const next: WorkOrderState[] = [];
    for (const s of frontier) {
      for (const t of WORK_ORDER_MACHINE.transitions) {
        if (t.from === s && !seen.has(t.to)) {
          seen.add(t.to);
          next.push(t.to);
        }
      }
    }
    frontier = next;
  }
  return seen;
}

/** The work-order level, derived from the table: how many visit moves lie behind the state. */
function tableLevel(state: WorkOrderState): number {
  if (reachable('ARRIVED').has(state)) return 3;
  if (state === 'EN_ROUTE') return 2;
  if (state === 'SCHEDULED') return 1;
  if (state === 'SCOPE_CONFIRMED') return 0;
  expect(reachable(state).has('SCOPE_CONFIRMED'), state).toBe(true);
  return -1;
}

const VISIT_LEVEL: Record<string, number> = {
  SCHEDULED: 1,
  CONFIRMED: 1,
  EN_ROUTE: 2,
  ARRIVED: 3,
};

const OPERATIONS = {
  recordVisitScheduled,
  recordTechnicianEnRoute,
  recordTechnicianArrived,
} as const;

describe('dueVisitMoves: every work-order state x every appointment state', () => {
  test('the answer and its reason match the table; the due moves really run, in order', () => {
    let cells = 0;
    const reasons = new Map<string, number>();
    for (const state of WORK_ORDER_STATES) {
      for (const appointment of APPOINTMENT_STATES) {
        const visitLevel = VISIT_LEVEL[appointment] ?? 0;
        const level = tableLevel(state);
        const due = dueVisitMoves(workOrder(state), fact(appointment));
        const expectedReason =
          visitLevel === 0
            ? 'VISIT_NOT_REACHED'
            : level < 0
              ? 'WORK_ORDER_BEHIND'
              : level >= visitLevel
                ? 'ALREADY_DONE'
                : 'DUE';
        expect(due.reason, `${state} x ${appointment}`).toBe(expectedReason);
        expect(due.moves, `${state} x ${appointment}`).toEqual(
          expectedReason === 'DUE' ? VISIT_MOVES.slice(level, visitLevel) : [],
        );
        // the moves returned are exactly the ones the operations accept, one after the other
        let current = workOrder(state);
        for (const move of due.moves) {
          const result = OPERATIONS[move](current, { visit: fact(appointment) });
          current = workOrder(result.change.state, { version: current.version + 1 });
        }
        if (due.reason === 'DUE') {
          expect(VISIT_LEVEL[appointment]).toBe(tableLevel(current.state));
        }
        reasons.set(due.reason, (reasons.get(due.reason) ?? 0) + 1);
        cells += 1;
      }
    }
    expect(cells).toBe(15 * APPOINTMENT_STATES.length);
    expect([...reasons.keys()].sort()).toEqual([
      'ALREADY_DONE',
      'DUE',
      'VISIT_NOT_REACHED',
      'WORK_ORDER_BEHIND',
    ]);
  });

  test('a work order behind the visit is not "already done": it is WORK_ORDER_BEHIND (the M1 case)', () => {
    const due = dueVisitMoves(workOrder('TECH_REVIEW'), fact('ARRIVED'));
    expect(due).toEqual({ moves: [], reason: 'WORK_ORDER_BEHIND' });
    // while the single operation refuses with the same code either way
    expect(
      codeOf(() => recordTechnicianArrived(workOrder('TECH_REVIEW'), { visit: fact('ARRIVED') }))
        .code,
    ).toBe('SERVICE_INVALID_STATE_TRANSITION');
    expect(
      codeOf(() => recordTechnicianArrived(workOrder('IN_PROGRESS'), { visit: fact('ARRIVED') }))
        .code,
    ).toBe('SERVICE_INVALID_STATE_TRANSITION');
  });

  test('after the scope is confirmed, the three moves are due at once for an arrived technician', () => {
    expect(dueVisitMoves(workOrder('SCOPE_CONFIRMED'), fact('ARRIVED')).moves).toEqual([
      'recordVisitScheduled',
      'recordTechnicianEnRoute',
      'recordTechnicianArrived',
    ]);
  });

  test('a visit move records the live appointment it followed (review m6)', () => {
    const result = recordVisitScheduled(workOrder('SCOPE_CONFIRMED'), { visit: fact('SCHEDULED') });
    expect(result.transition.appointmentId).toBe(APPOINTMENT_ID);
  });

  test("a malformed fact or one of another assignment is the caller's error", () => {
    expect(() =>
      dueVisitMoves(workOrder('SCOPE_CONFIRMED'), { ...fact('ARRIVED'), assignmentId: REQUEST_ID }),
    ).toThrow(TypeError);
    expect(() =>
      dueVisitMoves(workOrder('SCOPE_CONFIRMED'), { ...fact('ARRIVED'), appointmentId: 'x' }),
    ).toThrow(TypeError);
  });
});
