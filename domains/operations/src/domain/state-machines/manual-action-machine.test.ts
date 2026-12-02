import { describe, expect, test } from 'vitest';

import type { ManualAction } from '../aggregates/model.js';
import { MANUAL_ACTION_STATES, OPS_CASE_STATES } from '../value-objects/vocabulary.js';
import {
  CASE_ID,
  OPERATION_ID,
  OTHER_OPERATION_ID,
  PROPOSER,
  SECOND,
  T0,
  T1,
  T2,
  T3,
  TARGET_ID,
  TEST_KINDS,
  kindFor,
  action,
  answer,
} from './fixtures.test-support.js';
import {
  type ManualActionStep,
  authorizeAction,
  classifyExecutionAnswer,
  executionAnswerStep,
  proposeAction,
  recordFailed,
  recordRejected,
  recordSucceeded,
  startExecution,
} from './manual-action-machine.js';

/**
 * FIX-OPS-003 plan D-6 to D-10 and D-14: the ManualAction operations beyond the matrix of
 * `machines.test.ts`. Section 17: an answer that is not exactly known leaves the action EXECUTING;
 * REJECTED and FAILED change nothing in the owning domain.
 */

const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).name;
  }
  return undefined;
};

/** Every answer that is not exactly a known answer to this action's own call. */
const UNRESOLVED_ANSWERS: [string, unknown][] = [
  ['no answer (a timeout)', undefined],
  ['null', null],
  ['a bare string', 'APPLIED'],
  ['an unknown result', { ...answer('APPLIED'), result: 'TIMEOUT' }],
  ['a lower-case result', { ...answer('APPLIED'), result: 'applied' }],
  ['no outcome code', { result: 'APPLIED', executionOperationId: OPERATION_ID }],
  ['a malformed outcome code', answer('APPLIED', { outcomeCode: 'done!' })],
  ['an answer to another call', answer('APPLIED', { executionOperationId: OTHER_OPERATION_ID })],
  ['no operation id', { result: 'APPLIED', outcomeCode: 'TEST_OUTCOME' }],
  ['an array', [answer('APPLIED')]],
];

describe('section 17 (D-9): an unknown execution answer leaves the action EXECUTING, never SUCCEEDED', () => {
  const executing = action('EXECUTING');

  test.each(UNRESOLVED_ANSWERS)('%s is UNRESOLVED and refused by every finish', (_name, reply) => {
    expect(classifyExecutionAnswer(executing, reply)).toBe('UNRESOLVED');
    expect(executionAnswerStep(executing, reply)).toEqual({
      operation: 'AWAIT_RECONCILIATION',
      escalate: true,
    });
    for (const finish of [recordSucceeded, recordFailed, recordRejected]) {
      expect(code(() => finish(executing, reply, T3))).toBe(
        'OPERATIONS_EXECUTION_ANSWER_UNRESOLVED',
      );
    }
  });

  test('an answer before the execution started has nothing to match', () => {
    const authorized = action('AUTHORIZED');
    expect(classifyExecutionAnswer(authorized, answer('APPLIED'))).toBe('UNRESOLVED');
  });

  test('only an exact APPLIED answer reaches SUCCEEDED, with its outcome and finish', () => {
    const step = recordSucceeded(executing, answer('APPLIED'), T3);
    expect(step.change).toMatchObject({
      state: 'SUCCEEDED',
      outcomeCode: 'TEST_OUTCOME',
      finishedAt: T3,
    });
    expect(step.transition).toMatchObject({ from: 'EXECUTING', to: 'SUCCEEDED', versionRead: 3 });
  });

  test('a known answer of another kind is a mismatch, and the action stays EXECUTING', () => {
    expect(code(() => recordSucceeded(executing, answer('FAILED'), T3))).toBe(
      'OPERATIONS_EXECUTION_ANSWER_MISMATCH',
    );
    expect(code(() => recordSucceeded(executing, answer('REFUSED'), T3))).toBe(
      'OPERATIONS_EXECUTION_ANSWER_MISMATCH',
    );
    expect(code(() => recordFailed(executing, answer('REFUSED'), T3))).toBe(
      'OPERATIONS_EXECUTION_ANSWER_MISMATCH',
    );
    expect(code(() => recordRejected(executing, answer('FAILED'), T3))).toBe(
      'OPERATIONS_EXECUTION_ANSWER_MISMATCH',
    );
  });

  test('executionAnswerStep names the due operation for each known answer', () => {
    expect(executionAnswerStep(executing, answer('APPLIED'))).toEqual({
      operation: 'recordSucceeded',
    });
    expect(executionAnswerStep(executing, answer('FAILED'))).toEqual({ operation: 'recordFailed' });
    expect(executionAnswerStep(executing, answer('REFUSED'))).toEqual({
      operation: 'recordRejected',
    });
  });
});

describe('D-10: REJECTED and FAILED change nothing in the owning domain', () => {
  const executing = action('EXECUTING');
  const own = new Set(['state', 'outcomeCode', 'finishedAt']);
  const changedFields = (before: ManualAction, step: ManualActionStep): string[] =>
    Object.entries(step.change)
      .filter(([key, value]) => before[key as keyof ManualAction] !== value)
      .map(([key]) => key);

  test.each([
    ['recordFailed', () => recordFailed(executing, answer('FAILED'), T3), 'FAILED'],
    ['recordRejected', () => recordRejected(executing, answer('REFUSED'), T3), 'REJECTED'],
  ] as const)(
    '%s answers no call and writes only its own state, outcome and finish',
    (_n, run, to) => {
      const step = run();
      expect(step.change.state).toBe(to);
      expect(step.call).toBeUndefined();
      expect('call' in step).toBe(false);
      for (const field of changedFields(executing, step)) expect(own.has(field), field).toBe(true);
      // the steps already written are carried unchanged
      expect(step.change).toMatchObject({
        authorizedByUserId: SECOND,
        authorizedAt: T1,
        executionOperationId: OPERATION_ID,
        executionStartedAt: T2,
      });
    },
  );

  test('an APPLIED answer (the owning domain committed) is never recorded as FAILED or REJECTED', () => {
    expect(code(() => recordFailed(executing, answer('APPLIED'), T3))).toBe(
      'OPERATIONS_EXECUTION_ANSWER_MISMATCH',
    );
    expect(code(() => recordRejected(executing, answer('APPLIED'), T3))).toBe(
      'OPERATIONS_EXECUTION_ANSWER_MISMATCH',
    );
  });

  test('startExecution is the only operation that answers a call: exactly the declared one, keyed by the operation id', () => {
    const step = startExecution(
      action('AUTHORIZED'),
      { executionOperationId: OPERATION_ID, at: T2, caseState: 'IN_PROGRESS' },
      TEST_KINDS,
    );
    expect(step.call).toEqual({
      owningDomain: 'marketplace-fulfillment',
      operation: 'testOperation',
      targetType: 'TEST_RECORD',
      targetId: TARGET_ID,
      idempotencyKey: OPERATION_ID,
    });
    expect(step.change).toMatchObject({
      state: 'EXECUTING',
      executionOperationId: OPERATION_ID,
      executionStartedAt: T2,
    });
    const others = [
      authorizeAction(
        action('PROPOSED'),
        { authorizerUserId: SECOND, at: T1, signedInRecently: true, caseState: 'OPEN' },
        TEST_KINDS,
      ),
      recordSucceeded(executing, answer('APPLIED'), T3),
      recordFailed(executing, answer('FAILED'), T3),
      recordRejected(executing, answer('REFUSED'), T3),
    ];
    for (const other of others) expect(other.call).toBeUndefined();
  });

  test('REJECTED is reached only from EXECUTING (D-6): a proposal or an authorization cannot be rejected', () => {
    for (const state of MANUAL_ACTION_STATES.filter((s) => s !== 'EXECUTING')) {
      expect(code(() => recordRejected(action(state), answer('REFUSED'), T3))).toBe(
        'OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED',
      );
    }
  });
});

describe('invariant 3 and the schema: each step is written once, in order', () => {
  test('authorize writes the authorizer and time, nothing later', () => {
    const step = authorizeAction(
      action('PROPOSED'),
      { authorizerUserId: SECOND, at: T1, signedInRecently: false, caseState: 'OPEN' },
      TEST_KINDS,
    );
    expect(step.change).toEqual({
      id: action('PROPOSED').id,
      version: 3,
      state: 'AUTHORIZED',
      authorizedByUserId: SECOND,
      authorizedAt: T1,
      executionOperationId: null,
      executionStartedAt: null,
      outcomeCode: null,
      finishedAt: null,
    });
    expect(step.transition).toMatchObject({ basis: 'ONE_PERSON_WITH_REASON' });
  });

  test('a time before the step it follows is a TypeError, never a save', () => {
    expect(() =>
      authorizeAction(
        action('PROPOSED'),
        {
          authorizerUserId: SECOND,
          at: new Date(T0.getTime() - 1),
          signedInRecently: true,
          caseState: 'OPEN',
        },
        TEST_KINDS,
      ),
    ).toThrow(TypeError);
    expect(() =>
      startExecution(
        action('AUTHORIZED'),
        { executionOperationId: OPERATION_ID, at: T0, caseState: 'OPEN' },
        TEST_KINDS,
      ),
    ).toThrow(TypeError);
    expect(() => recordSucceeded(action('EXECUTING'), answer('APPLIED'), T1)).toThrow(TypeError);
    expect(() =>
      startExecution(
        action('AUTHORIZED'),
        { executionOperationId: 'not-a-uuid', at: T2, caseState: 'OPEN' },
        TEST_KINDS,
      ),
    ).toThrow(TypeError);
  });

  test('a finished record lacking a step is refused (requireAccountable)', () => {
    const broken = action('EXECUTING', { authorizedByUserId: null });
    expect(() => recordSucceeded(broken, answer('APPLIED'), T3)).toThrow(TypeError);
  });
});

describe('D-14: a manual action serves an open case only', () => {
  const closedOrResolved = ['RESOLVED', 'CLOSED'] as const;
  const working = OPS_CASE_STATES.filter(
    (s) => !(closedOrResolved as readonly string[]).includes(s),
  );

  test.each(closedOrResolved)(
    'propose, authorize and execute are refused on a %s case',
    (state) => {
      expect(
        code(() =>
          proposeAction(
            {
              opsCaseId: CASE_ID,
              actionKind: 'TEST_STANDARD',
              targetType: 'TEST_RECORD',
              targetId: TARGET_ID,
              reasonCode: 'TEST_REASON',
              proposedByUserId: PROPOSER,
              proposedAt: T0,
              caseState: state,
            },
            TEST_KINDS,
          ),
        ),
      ).toBe('OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN');
      expect(
        code(() =>
          authorizeAction(
            action('PROPOSED'),
            { authorizerUserId: SECOND, at: T1, signedInRecently: true, caseState: state },
            TEST_KINDS,
          ),
        ),
      ).toBe('OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN');
      expect(
        code(() =>
          startExecution(
            action('AUTHORIZED'),
            { executionOperationId: OPERATION_ID, at: T2, caseState: state },
            TEST_KINDS,
          ),
        ),
      ).toBe('OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN');
    },
  );

  test('every working state allows them; the answer of an executing action is always recorded', () => {
    for (const state of working) {
      expect(
        authorizeAction(
          action('PROPOSED'),
          { authorizerUserId: SECOND, at: T1, signedInRecently: true, caseState: state },
          TEST_KINDS,
        ).change.state,
      ).toBe('AUTHORIZED');
    }
    // record* takes no case state at all
    expect(recordSucceeded(action('EXECUTING'), answer('APPLIED'), T3).change.state).toBe(
      'SUCCEEDED',
    );
  });

  test('an action serving no case needs no case state; one serving a case must be given it', () => {
    const free = action('PROPOSED', { opsCaseId: null });
    expect(
      authorizeAction(
        free,
        { authorizerUserId: SECOND, at: T1, signedInRecently: true, caseState: undefined },
        TEST_KINDS,
      ).change.state,
    ).toBe('AUTHORIZED');
    expect(() =>
      authorizeAction(
        action('PROPOSED'),
        { authorizerUserId: SECOND, at: T1, signedInRecently: true, caseState: undefined },
        TEST_KINDS,
      ),
    ).toThrow(TypeError);
  });
});

describe('proposeAction (invariants 2 and 3)', () => {
  const base = {
    opsCaseId: CASE_ID,
    actionKind: 'TEST_STANDARD',
    targetType: 'TEST_RECORD',
    targetId: TARGET_ID,
    reasonCode: 'TEST_REASON',
    proposedByUserId: PROPOSER,
    proposedAt: T0,
    caseState: 'ASSIGNED' as const,
  };

  test('a declared kind on its record type with a reason is a proposal', () => {
    expect(proposeAction(base, TEST_KINDS)).toEqual({
      opsCaseId: CASE_ID,
      actionKind: 'TEST_STANDARD',
      targetType: 'TEST_RECORD',
      targetId: TARGET_ID,
      reasonCode: 'TEST_REASON',
      recordedInput: {},
      proposedByUserId: PROPOSER,
      proposedAt: T0,
    });
  });

  test("FIX-OPS-006 D-2: the proposal carries the kind's checked input; a wrong shape is never proposed", () => {
    const ID = '00000000-0000-4000-8000-0000000000aa';
    const kind = { ...kindFor('STANDARD'), input: { technician_id: 'uuid' as const } };
    const kinds = [kind];
    const input = { ...base, actionKind: kind.kind };
    const proposal = proposeAction({ ...input, recordedInput: { technician_id: ID } }, kinds);
    expect(proposal.recordedInput).toEqual({ technician_id: ID });
    expect(Object.isFrozen(proposal.recordedInput)).toBe(true);
    for (const wrong of [undefined, {}, { technician_id: 'x' }, { technician_id: ID, more: 1 }]) {
      expect(() => proposeAction({ ...input, recordedInput: wrong }, kinds)).toThrow(TypeError);
    }
    // a kind that declares none refuses an input it was sent
    expect(() =>
      proposeAction({ ...base, recordedInput: { technician_id: ID } }, TEST_KINDS),
    ).toThrow(TypeError);
  });

  test('each refusal has its code', () => {
    expect(code(() => proposeAction({ ...base, actionKind: 'TEST_UNDECLARED' }, TEST_KINDS))).toBe(
      'OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN',
    );
    expect(code(() => proposeAction({ ...base, targetType: 'OTHER_RECORD' }, TEST_KINDS))).toBe(
      'OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED',
    );
    expect(code(() => proposeAction({ ...base, reasonCode: '' }, TEST_KINDS))).toBe(
      'OPERATIONS_MANUAL_ACTION_REASON_REQUIRED',
    );
  });

  test('on main a kind outside the declared list is refused (FIX-OPS-002 Part 2 D-21)', async () => {
    const { MANUAL_ACTION_KINDS } = await import('./invariants.js');
    expect(code(() => proposeAction(base, MANUAL_ACTION_KINDS))).toBe(
      'OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN',
    );
  });
});
