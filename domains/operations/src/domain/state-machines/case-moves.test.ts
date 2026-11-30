import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { OPS_CASE_STATES, type OpsCaseState } from '../value-objects/vocabulary.js';
import { assignMove, closeMove, escalateMove, noteMove, resolveMove } from './case-moves.js';

/**
 * FIX-OPS-002 plan D-4 (G-OPS-002-2): every state times every Part 1 command, against a literal
 * table written here, so a changed move fails a named cell. `REFUSED` is
 * `OPERATIONS_CASE_MOVE_NOT_ALLOWED` naming the state.
 */
const REFUSED = 'REFUSED';
type Cell = OpsCaseState | typeof REFUSED;

const TABLE: Record<OpsCaseState, Record<string, Cell>> = {
  OPEN: {
    assign: 'ASSIGNED',
    escalate: 'ESCALATED',
    resolve: REFUSED,
    close: REFUSED,
    note: 'OPEN',
  },
  ASSIGNED: {
    assign: 'ASSIGNED',
    escalate: 'ESCALATED',
    resolve: 'RESOLVED',
    close: REFUSED,
    note: 'ASSIGNED',
  },
  IN_PROGRESS: {
    assign: 'IN_PROGRESS',
    escalate: 'ESCALATED',
    resolve: 'RESOLVED',
    close: REFUSED,
    note: 'IN_PROGRESS',
  },
  WAITING_EXTERNAL: {
    assign: 'WAITING_EXTERNAL',
    escalate: 'ESCALATED',
    resolve: 'RESOLVED',
    close: REFUSED,
    note: 'WAITING_EXTERNAL',
  },
  WAITING_CUSTOMER: {
    assign: 'WAITING_CUSTOMER',
    escalate: 'ESCALATED',
    resolve: 'RESOLVED',
    close: REFUSED,
    note: 'WAITING_CUSTOMER',
  },
  ESCALATED: {
    assign: 'ESCALATED',
    escalate: REFUSED,
    resolve: 'RESOLVED',
    close: REFUSED,
    note: 'ESCALATED',
  },
  RESOLVED: {
    assign: REFUSED,
    escalate: REFUSED,
    resolve: REFUSED,
    close: 'CLOSED',
    note: 'RESOLVED',
  },
  CLOSED: { assign: REFUSED, escalate: REFUSED, resolve: REFUSED, close: REFUSED, note: REFUSED },
};

const MOVES = {
  assign: assignMove,
  escalate: escalateMove,
  resolve: resolveMove,
  close: closeMove,
  note: noteMove,
} as const;

function outcome(move: (state: OpsCaseState) => OpsCaseState, state: OpsCaseState): Cell {
  try {
    return move(state);
  } catch (error) {
    if (
      isAppError(error) &&
      error.code === 'OPERATIONS_CASE_MOVE_NOT_ALLOWED' &&
      (error.details as { state?: unknown } | undefined)?.state === state
    ) {
      return REFUSED;
    }
    throw error;
  }
}

describe('FIX-OPS-002 D-4: the interim case moves', () => {
  test('the table covers every state of specification section 5', () => {
    expect(Object.keys(TABLE).sort()).toEqual([...OPS_CASE_STATES].sort());
  });

  for (const state of OPS_CASE_STATES) {
    for (const [name, move] of Object.entries(MOVES)) {
      test(`${name} on ${state}`, () => {
        expect(outcome(move, state)).toBe(TABLE[state][name]);
      });
    }
  }

  test('no command moves a case into IN_PROGRESS or a waiting state it was not already in', () => {
    for (const state of OPS_CASE_STATES) {
      for (const move of Object.values(MOVES)) {
        const next = outcome(move, state);
        if (['IN_PROGRESS', 'WAITING_EXTERNAL', 'WAITING_CUSTOMER'].includes(next)) {
          expect(next).toBe(state);
        }
      }
    }
  });
});
