import { isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import type { ManualAction } from '../aggregates/model.js';
import {
  MANUAL_ACTION_STATES,
  OPS_CASE_STATES,
  type ManualActionState,
  type OpsCaseState,
} from '../value-objects/vocabulary.js';
import {
  CASE_OPERATIONS,
  type CaseOperation,
  OPS_CASE_MACHINE,
  assignCase,
  assignOrReassignCase,
  awaitCustomer,
  awaitExternal,
  closeCase,
  escalateCase,
  noteCase,
  reassignCase,
  resolveCase,
  resumeCaseWork,
  startCaseWork,
} from './case-machine.js';
import {
  OPERATION_ID,
  OTHER_OPERATION_ID,
  PROPOSER,
  SECOND,
  T1,
  T2,
  T3,
  TEST_KINDS,
  action,
  answer,
} from './fixtures.test-support.js';
import type { MachineDefinition } from './machine.js';
import {
  MANUAL_ACTION_MACHINE,
  MANUAL_ACTION_OPERATIONS,
  type ManualActionOperation,
  authorizeAction,
  recordFailed,
  recordRejected,
  recordSucceeded,
  startExecution,
} from './manual-action-machine.js';
import { amendmentEdges, edgesOf, specificationEdges } from './spec-states.test-support.js';

/**
 * The mechanical guards of FIX-OPS-003 (plan sections 3 and 6). Expectations are literal here and
 * cross-checked against specification section 5 and its dated amendments, so a changed drawing, a
 * changed amendment or a changed table each fails a named test:
 *  - the drawn arrows and the amendment's, parsed from the specification, equal literal sets;
 *  - each table's (from, to) pairs equal the drawn arrows (less the one reading not adopted, D-2)
 *    plus the amendment's;
 *  - every (state, operation) pair is driven through the REAL operation with facts that satisfy every
 *    other rule, against a literal matrix: a move exactly where the table has a row, a stay where it
 *    has one, the machine's refusal code (with `details.state`) everywhere else;
 *  - a seeded random walk over each machine never leaves the table.
 */

const sorted = (values: Iterable<string>): string[] => [...values].sort();
const edgesOfMachine = <S extends string, O extends string>(m: MachineDefinition<S, O>): string[] =>
  m.transitions.map((t) => `${t.from}>${t.to}`);

// ---------------------------------------------------------------------------------------------
// The drawing and the amendment
// ---------------------------------------------------------------------------------------------

const CASE_DRAWN = [
  'OPEN>ASSIGNED',
  'ASSIGNED>IN_PROGRESS',
  'IN_PROGRESS>WAITING_EXTERNAL',
  'IN_PROGRESS>WAITING_CUSTOMER',
  'WAITING_EXTERNAL>RESOLVED',
  'WAITING_CUSTOMER>RESOLVED',
  'RESOLVED>CLOSED',
  // the column reading of `\-> ESCALATED` (the backslash sits under RESOLVED)
  'RESOLVED>ESCALATED',
];
/** D-2 (G-OPS-003-1): the column reading the amendment does not adopt. */
const CASE_NOT_ADOPTED = ['RESOLVED>ESCALATED'];
const CASE_AMENDED = [
  'OPEN>ESCALATED',
  'ASSIGNED>ESCALATED',
  'IN_PROGRESS>ESCALATED',
  'WAITING_EXTERNAL>ESCALATED',
  'WAITING_CUSTOMER>ESCALATED',
  'WAITING_EXTERNAL>IN_PROGRESS',
  'WAITING_CUSTOMER>IN_PROGRESS',
  'ASSIGNED>RESOLVED',
  'IN_PROGRESS>RESOLVED',
  'ESCALATED>RESOLVED',
];
const ACTION_DRAWN = [
  'PROPOSED>AUTHORIZED',
  'AUTHORIZED>EXECUTING',
  'EXECUTING>SUCCEEDED',
  'EXECUTING>FAILED',
  'EXECUTING>REJECTED',
];

describe('the OpsCase machine is section 5 as amended on 2026-11-30', () => {
  test('section 5 draws the chain and the ESCALATED branch under RESOLVED', () => {
    expect(sorted(specificationEdges('OpsCase'))).toEqual(sorted(CASE_DRAWN));
  });

  test('the amendment adds exactly the ten arrows of D-2 and D-3', () => {
    expect(sorted(amendmentEdges('OpsCase'))).toEqual(sorted(CASE_AMENDED));
  });

  test('the table moves along exactly the drawn arrows less RESOLVED>ESCALATED, plus the amendment', () => {
    const expected = [...CASE_DRAWN.filter((e) => !CASE_NOT_ADOPTED.includes(e)), ...CASE_AMENDED];
    const table = edgesOfMachine(OPS_CASE_MACHINE);
    expect(new Set(table).size).toBe(table.length);
    expect(sorted(table)).toEqual(sorted(expected));
  });

  test('nothing leaves CLOSED; RESOLVED leads only to CLOSED; nothing enters OPEN; ESCALATED is never re-entered from itself', () => {
    const table = edgesOfMachine(OPS_CASE_MACHINE);
    expect(table.filter((e) => e.startsWith('CLOSED>'))).toEqual([]);
    expect(table.filter((e) => e.startsWith('RESOLVED>'))).toEqual(['RESOLVED>CLOSED']);
    expect(table.filter((e) => e.endsWith('>OPEN'))).toEqual([]);
    expect(table).not.toContain('ESCALATED>ESCALATED');
    // every path into RESOLVED starts from a state someone can hold (D-4 adds the guard)
    expect(table.filter((e) => e.endsWith('>RESOLVED')).map((e) => e.split('>')[0])).not.toContain(
      'OPEN',
    );
  });
});

describe('the ManualAction machine is exactly section 5 as drawn', () => {
  test('section 5 draws five arrows; FAILED and REJECTED branch from EXECUTING', () => {
    expect(sorted(specificationEdges('ManualAction'))).toEqual(sorted(ACTION_DRAWN));
  });

  test('no amendment adds an arrow (D-6)', () => {
    expect(amendmentEdges('ManualAction')).toEqual([]);
  });

  test('the table moves along exactly the drawn arrows', () => {
    expect(sorted(edgesOfMachine(MANUAL_ACTION_MACHINE))).toEqual(sorted(ACTION_DRAWN));
    expect(MANUAL_ACTION_MACHINE.stays).toEqual([]);
  });

  test('the parser reads a branch by the column of its backslash, and fails under no state', () => {
    expect([...edgesOf('A_A -> BB_B\n      \\-> CC')]).toEqual(['A_A>BB_B', 'BB_B>CC']);
    expect([...edgesOf('AA -> BB\n-> CC\n    \\-> DD')]).toEqual(['AA>BB', 'BB>CC', 'CC>DD']);
    expect(() => edgesOf('AA -> BB\n         \\-> CC')).toThrow(/no state above/);
  });
});

describe('both machines are well formed', () => {
  const machines: [string, MachineDefinition<string, string>][] = [
    ['OpsCase', OPS_CASE_MACHINE],
    ['ManualAction', MANUAL_ACTION_MACHINE],
  ];

  test.each(machines)(
    '%s: the states are the vocabulary; every state is initial or entered',
    (_n, m) => {
      for (const state of m.states) {
        expect(m.transitions.some((t) => t.to === state) || state === m.initial, state).toBe(true);
      }
      expect(m.transitions.filter((t) => t.to === m.initial)).toEqual([]);
    },
  );

  test.each(machines)('%s: a state is terminal exactly when no row leaves it', (_n, m) => {
    for (const state of m.states) {
      expect(
        m.transitions.some((t) => t.from === state),
        state,
      ).toBe(!m.terminal.includes(state));
    }
  });

  test.each(machines)(
    '%s: each (from, to) pair has one operation; operations are declared',
    (_n, m) => {
      const pairs = m.transitions.map((t) => `${t.from}>${t.to}`);
      expect(new Set(pairs).size).toBe(pairs.length);
      for (const t of m.transitions) expect(m.operations).toContain(t.operation);
      for (const s of m.stays) expect(m.operations).toContain(s.operation);
    },
  );

  test('the vocabularies are the ones the machines use', () => {
    expect(sorted(OPS_CASE_MACHINE.states)).toEqual(sorted(OPS_CASE_STATES));
    expect(sorted(MANUAL_ACTION_MACHINE.states)).toEqual(sorted(MANUAL_ACTION_STATES));
  });
});

// ---------------------------------------------------------------------------------------------
// The exhaustive matrices
// ---------------------------------------------------------------------------------------------

const MOVE = 'REFUSED';
type CaseCell = OpsCaseState | typeof MOVE;

const CASE_FUNCTIONS: Record<CaseOperation, (state: OpsCaseState) => OpsCaseState> = {
  assignCase,
  reassignCase,
  startCaseWork: (s) => startCaseWork(s, { taken: true }),
  awaitExternal: (s) => awaitExternal(s, { taken: true }),
  awaitCustomer: (s) => awaitCustomer(s, { taken: true }),
  resumeCaseWork: (s) => resumeCaseWork(s, { taken: true }),
  escalateCase,
  resolveCase: (s) => resolveCase(s, { taken: true }),
  closeCase,
  noteCase,
};

const X = MOVE;
// columns: assign, reassign, start, awaitExternal, awaitCustomer, resume, escalate, resolve, close, note
const CASE_MATRIX: Record<OpsCaseState, CaseCell[]> = {
  OPEN: ['ASSIGNED', X, X, X, X, X, 'ESCALATED', X, X, 'OPEN'],
  ASSIGNED: [X, 'ASSIGNED', 'IN_PROGRESS', X, X, X, 'ESCALATED', 'RESOLVED', X, 'ASSIGNED'],
  IN_PROGRESS: [
    X,
    'IN_PROGRESS',
    X,
    'WAITING_EXTERNAL',
    'WAITING_CUSTOMER',
    X,
    'ESCALATED',
    'RESOLVED',
    X,
    'IN_PROGRESS',
  ],
  WAITING_EXTERNAL: [
    X,
    'WAITING_EXTERNAL',
    X,
    X,
    X,
    'IN_PROGRESS',
    'ESCALATED',
    'RESOLVED',
    X,
    'WAITING_EXTERNAL',
  ],
  WAITING_CUSTOMER: [
    X,
    'WAITING_CUSTOMER',
    X,
    X,
    X,
    'IN_PROGRESS',
    'ESCALATED',
    'RESOLVED',
    X,
    'WAITING_CUSTOMER',
  ],
  ESCALATED: [X, 'ESCALATED', X, X, X, X, X, 'RESOLVED', X, 'ESCALATED'],
  RESOLVED: [X, X, X, X, X, X, X, X, 'CLOSED', 'RESOLVED'],
  CLOSED: [X, X, X, X, X, X, X, X, X, X],
};

function caseOutcome(run: () => OpsCaseState, state: OpsCaseState, code: string): CaseCell {
  try {
    return run();
  } catch (error) {
    if (
      isAppError(error) &&
      error.code === code &&
      (error.details as { state?: unknown } | undefined)?.state === state
    ) {
      return MOVE;
    }
    throw error;
  }
}

describe('the OpsCase matrix: every state times every operation, through the real operations', () => {
  test('the matrix covers every state and operation', () => {
    expect(sorted(Object.keys(CASE_MATRIX))).toEqual(sorted(OPS_CASE_STATES));
    expect(sorted(Object.keys(CASE_FUNCTIONS))).toEqual(sorted(CASE_OPERATIONS));
    for (const cells of Object.values(CASE_MATRIX)) expect(cells).toHaveLength(10);
  });

  for (const state of OPS_CASE_STATES) {
    CASE_OPERATIONS.forEach((operation, column) => {
      test(`${operation} on ${state}`, () => {
        const got = caseOutcome(
          () => CASE_FUNCTIONS[operation](state),
          state,
          'OPERATIONS_CASE_MOVE_NOT_ALLOWED',
        );
        expect(got).toBe(CASE_MATRIX[state][column]);
      });
    });
  }

  test('the moves the matrix makes are exactly the table (every (from, to) pair legal or refused)', () => {
    const moved = new Set<string>();
    for (const state of OPS_CASE_STATES) {
      for (const operation of CASE_OPERATIONS) {
        const got = caseOutcome(
          () => CASE_FUNCTIONS[operation](state),
          state,
          'OPERATIONS_CASE_MOVE_NOT_ALLOWED',
        );
        if (got !== MOVE && got !== state) moved.add(`${state}>${got}`);
      }
    }
    expect(sorted(moved)).toEqual(sorted(edgesOfMachine(OPS_CASE_MACHINE)));
    for (const from of OPS_CASE_STATES) {
      for (const to of OPS_CASE_STATES) {
        if (from === to) continue;
        expect(moved.has(`${from}>${to}`), `${from}>${to}`).toBe(
          edgesOfMachine(OPS_CASE_MACHINE).includes(`${from}>${to}`),
        );
      }
    }
  });

  test('D-4: a work move on a case nobody took is OPERATIONS_CASE_NOT_TAKEN exactly where the table allows the move', () => {
    const work = {
      startCaseWork,
      awaitExternal,
      awaitCustomer,
      resumeCaseWork,
      resolveCase,
    } as const;
    for (const state of OPS_CASE_STATES) {
      for (const [operation, fn] of Object.entries(work)) {
        const column = CASE_OPERATIONS.indexOf(operation as CaseOperation);
        const allowed = CASE_MATRIX[state][column] !== MOVE;
        let code: string | undefined;
        try {
          fn(state, { taken: false });
        } catch (error) {
          code = isAppError(error) ? error.code : 'other';
          if (isAppError(error)) expect(error.details).toEqual({ state });
        }
        expect(code, `${operation} on ${state}`).toBe(
          allowed ? 'OPERATIONS_CASE_NOT_TAKEN' : 'OPERATIONS_CASE_MOVE_NOT_ALLOWED',
        );
      }
    }
  });

  test('D-4: the OPEN -> ESCALATED -> RESOLVED path of a case nobody took is refused (FIX-OPS-002 observation a)', () => {
    const escalated = escalateCase('OPEN');
    expect(escalated).toBe('ESCALATED');
    expect(() => resolveCase(escalated, { taken: false })).toThrow(
      expect.objectContaining({ code: 'OPERATIONS_CASE_NOT_TAKEN' }),
    );
    expect(resolveCase(escalated, { taken: true })).toBe('RESOLVED');
  });

  test('FIX-OPS-002 D-4 kept: the five commands answer the interim table unchanged when the case is taken', () => {
    const commands = {
      assign: assignOrReassignCase,
      escalate: escalateCase,
      resolve: (s: OpsCaseState) => resolveCase(s, { taken: true }),
      close: closeCase,
      note: noteCase,
    };
    // the FIX-OPS-002 literal table, verbatim
    const interim: Record<OpsCaseState, Record<keyof typeof commands, CaseCell>> = {
      OPEN: { assign: 'ASSIGNED', escalate: 'ESCALATED', resolve: X, close: X, note: 'OPEN' },
      ASSIGNED: {
        assign: 'ASSIGNED',
        escalate: 'ESCALATED',
        resolve: 'RESOLVED',
        close: X,
        note: 'ASSIGNED',
      },
      IN_PROGRESS: {
        assign: 'IN_PROGRESS',
        escalate: 'ESCALATED',
        resolve: 'RESOLVED',
        close: X,
        note: 'IN_PROGRESS',
      },
      WAITING_EXTERNAL: {
        assign: 'WAITING_EXTERNAL',
        escalate: 'ESCALATED',
        resolve: 'RESOLVED',
        close: X,
        note: 'WAITING_EXTERNAL',
      },
      WAITING_CUSTOMER: {
        assign: 'WAITING_CUSTOMER',
        escalate: 'ESCALATED',
        resolve: 'RESOLVED',
        close: X,
        note: 'WAITING_CUSTOMER',
      },
      ESCALATED: {
        assign: 'ESCALATED',
        escalate: X,
        resolve: 'RESOLVED',
        close: X,
        note: 'ESCALATED',
      },
      RESOLVED: { assign: X, escalate: X, resolve: X, close: 'CLOSED', note: 'RESOLVED' },
      CLOSED: { assign: X, escalate: X, resolve: X, close: X, note: X },
    };
    for (const state of OPS_CASE_STATES) {
      for (const [name, fn] of Object.entries(commands)) {
        expect(
          caseOutcome(() => fn(state), state, 'OPERATIONS_CASE_MOVE_NOT_ALLOWED'),
          `${name} on ${state}`,
        ).toBe(interim[state][name as keyof typeof commands]);
      }
    }
  });
});

type ActionCell = ManualActionState | typeof MOVE;

const ACTION_FUNCTIONS: Record<ManualActionOperation, (a: ManualAction) => ManualActionState> = {
  authorizeAction: (a) =>
    authorizeAction(
      a,
      { authorizerUserId: SECOND, at: T1, signedInRecently: true, caseState: 'ASSIGNED' },
      TEST_KINDS,
    ).change.state,
  startExecution: (a) =>
    startExecution(
      a,
      { executionOperationId: OPERATION_ID, at: T2, caseState: 'ASSIGNED' },
      TEST_KINDS,
    ).change.state,
  recordSucceeded: (a) => recordSucceeded(a, answer('APPLIED'), T3).change.state,
  recordFailed: (a) => recordFailed(a, answer('FAILED'), T3).change.state,
  recordRejected: (a) => recordRejected(a, answer('REFUSED'), T3).change.state,
};

// columns: authorize, startExecution, recordSucceeded, recordFailed, recordRejected
const ACTION_MATRIX: Record<ManualActionState, ActionCell[]> = {
  PROPOSED: ['AUTHORIZED', X, X, X, X],
  AUTHORIZED: [X, 'EXECUTING', X, X, X],
  EXECUTING: [X, X, 'SUCCEEDED', 'FAILED', 'REJECTED'],
  SUCCEEDED: [X, X, X, X, X],
  FAILED: [X, X, X, X, X],
  REJECTED: [X, X, X, X, X],
};

function actionOutcome(operation: ManualActionOperation, state: ManualActionState): ActionCell {
  try {
    return ACTION_FUNCTIONS[operation](action(state));
  } catch (error) {
    if (
      isAppError(error) &&
      error.code === 'OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED' &&
      (error.details as { state?: unknown } | undefined)?.state === state
    ) {
      return MOVE;
    }
    throw error;
  }
}

describe('the ManualAction matrix: every state times every operation, through the real operations', () => {
  test('the matrix covers every state and operation', () => {
    expect(sorted(Object.keys(ACTION_MATRIX))).toEqual(sorted(MANUAL_ACTION_STATES));
    expect(sorted(Object.keys(ACTION_FUNCTIONS))).toEqual(sorted(MANUAL_ACTION_OPERATIONS));
  });

  for (const state of MANUAL_ACTION_STATES) {
    MANUAL_ACTION_OPERATIONS.forEach((operation, column) => {
      test(`${operation} on ${state}`, () => {
        expect(actionOutcome(operation, state)).toBe(ACTION_MATRIX[state][column]);
      });
    });
  }

  test('the moves the matrix makes are exactly the table', () => {
    const moved = new Set<string>();
    for (const state of MANUAL_ACTION_STATES) {
      for (const operation of MANUAL_ACTION_OPERATIONS) {
        const got = actionOutcome(operation, state);
        if (got !== MOVE) moved.add(`${state}>${got}`);
      }
    }
    expect(sorted(moved)).toEqual(sorted(edgesOfMachine(MANUAL_ACTION_MACHINE)));
  });
});

// ---------------------------------------------------------------------------------------------
// The property walks
// ---------------------------------------------------------------------------------------------

/** A small seeded generator (mulberry32), so a failing walk is reproducible. */
function generator(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(random: () => number, values: readonly T[]): T =>
  values[Math.floor(random() * values.length)] as T;

describe('property: random walks never leave the tables', () => {
  test('OpsCase: 400 walks of 40 random operations with random facts', () => {
    const random = generator(20261130);
    const table = new Set(edgesOfMachine(OPS_CASE_MACHINE));
    const work: Partial<
      Record<CaseOperation, (s: OpsCaseState, f: { taken: boolean }) => OpsCaseState>
    > = { startCaseWork, awaitExternal, awaitCustomer, resumeCaseWork, resolveCase };
    for (let walk = 0; walk < 400; walk += 1) {
      let state: OpsCaseState = OPS_CASE_MACHINE.initial;
      for (let step = 0; step < 40; step += 1) {
        const operation = pick(random, CASE_OPERATIONS);
        const taken = random() < 0.7;
        const workMove = work[operation];
        let next: OpsCaseState;
        try {
          next =
            workMove === undefined ? CASE_FUNCTIONS[operation](state) : workMove(state, { taken });
        } catch (error) {
          expect(isAppError(error) ? error.code : error).toMatch(
            /^OPERATIONS_CASE_(MOVE_NOT_ALLOWED|NOT_TAKEN)$/,
          );
          continue;
        }
        if (next !== state) expect(table.has(`${state}>${next}`), `${state}>${next}`).toBe(true);
        if (workMove !== undefined) expect(taken).toBe(true);
        expect(state).not.toBe('CLOSED');
        state = next;
      }
    }
  }, 30_000);

  test('ManualAction: 400 walks with random people and answers; SUCCEEDED only on an exact APPLIED answer', () => {
    const random = generator(4);
    const table = new Set(edgesOfMachine(MANUAL_ACTION_MACHINE));
    const answers: unknown[] = [
      answer('APPLIED'),
      answer('FAILED'),
      answer('REFUSED'),
      undefined,
      null,
      { result: 'TIMEOUT' },
      answer('APPLIED', { executionOperationId: OTHER_OPERATION_ID }),
      answer('APPLIED', { outcomeCode: 'not a code' }),
      'APPLIED',
    ];
    let succeeded = 0;
    for (let walk = 0; walk < 400; walk += 1) {
      let current = action('PROPOSED', { actionKind: pick(random, TEST_KINDS).kind });
      for (let step = 0; step < 12; step += 1) {
        const operation = pick(random, MANUAL_ACTION_OPERATIONS);
        const reply = pick(random, answers);
        let next: ManualAction;
        try {
          const result =
            operation === 'authorizeAction'
              ? authorizeAction(
                  current,
                  {
                    authorizerUserId: pick(random, [PROPOSER, SECOND]),
                    at: T1,
                    signedInRecently: random() < 0.5,
                    caseState: 'ASSIGNED',
                  },
                  TEST_KINDS,
                )
              : operation === 'startExecution'
                ? startExecution(
                    current,
                    { executionOperationId: OPERATION_ID, at: T2, caseState: 'ASSIGNED' },
                    TEST_KINDS,
                  )
                : { recordSucceeded, recordFailed, recordRejected }[operation](current, reply, T3);
          next = { ...current, ...result.change };
          if (operation === 'recordSucceeded') {
            expect(reply).toEqual(answer('APPLIED'));
            succeeded += 1;
          }
        } catch (error) {
          expect(isAppError(error), String(error)).toBe(true);
          continue;
        }
        expect(table.has(`${current.state}>${next.state}`)).toBe(true);
        current = next;
      }
    }
    expect(succeeded).toBeGreaterThan(0);
  }, 30_000);
});
