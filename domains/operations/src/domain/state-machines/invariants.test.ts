import { describe, expect, test } from 'vitest';

import { MANUAL_ACTION_STATES } from '../value-objects/vocabulary.js';
import {
  OPERATION_ID,
  SECOND,
  T2,
  T3,
  TEST_KINDS,
  action,
  answer,
  kindFor,
} from './fixtures.test-support.js';
import {
  MANUAL_ACTION_KINDS,
  checkRecordedInput,
  type ManualActionKindDeclaration,
  OWNING_DOMAINS,
  caseSubjectReference,
  declaredKind,
  effectivePermissions,
  requireAccountable,
  validateKindDeclarations,
} from './invariants.js';
import {
  authorizeAction,
  recordFailed,
  recordRejected,
  recordSucceeded,
  startExecution,
} from './manual-action-machine.js';
import { checkAuthorizationDuty } from './separation-of-duties.js';

/** Specification section 6, invariants 1 to 6, as pure rules (FIX-OPS-003 plan D-11, section 5). */

const SUBJECT = '88888888-8888-4888-8888-888888888888';
const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).name;
  }
  return undefined;
};

describe('invariant 1: Operations owns the case, not the underlying entity', () => {
  test('a subject is one of its kind record kinds and an id, by reference only', () => {
    const ref = caseSubjectReference('SERVICE_RECOVERY', 'WORK_ORDER', SUBJECT);
    expect(ref.entry.kind).toBe('SERVICE_RECOVERY');
    expect(ref.subjectType).toBe('WORK_ORDER');
    expect(ref.subjectId).toBe(SUBJECT);
    expect(Object.isFrozen(ref)).toBe(true);
  });

  test('an unknown kind, a record kind the kind does not allow, or a non-id is refused', () => {
    expect(code(() => caseSubjectReference('ANYTHING', 'WORK_ORDER', SUBJECT))).toBe(
      'OPERATIONS_CASE_KIND_UNKNOWN',
    );
    expect(code(() => caseSubjectReference('DISPATCH', 'WORK_ORDER', SUBJECT))).toBe(
      'OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED',
    );
    expect(() => caseSubjectReference('DISPATCH', 'SERVICE_REQUEST', 'job-1')).toThrow(TypeError);
  });
});

describe('invariants 2 and 6: one declared owning-domain operation per kind', () => {
  test('the kinds on main are the three of FIX-OPS-002 Part 2 (D-21) and the three of FIX-OPS-006 (D-3, D-4), each a STANDARD duty, well formed', () => {
    // the literal list: a kind added or changed here is a reviewed change of this test too
    expect(MANUAL_ACTION_KINDS).toEqual([
      {
        kind: 'DISPATCH_TAKEOVER',
        owningDomain: 'marketplace-fulfillment',
        operation: 'takeOverServiceRequest',
        targetType: 'SERVICE_REQUEST',
        duty: 'STANDARD',
      },
      {
        kind: 'REJECTION_PATH_CONFIRM',
        owningDomain: 'service-execution',
        operation: 'confirmRejectionPath',
        targetType: 'WORK_ORDER',
        duty: 'STANDARD',
      },
      {
        kind: 'WORK_ORDER_STAFF_CLOSE',
        owningDomain: 'service-execution',
        operation: 'closeWorkOrderAfterAssignmentEnded',
        targetType: 'WORK_ORDER',
        duty: 'STANDARD',
      },
      {
        kind: 'DISPATCH_ASSIGN',
        owningDomain: 'marketplace-fulfillment',
        operation: 'assignTechnician',
        targetType: 'SERVICE_REQUEST',
        duty: 'STANDARD',
        input: { assignee_technician_id: 'uuid' },
      },
      {
        kind: 'CREDENTIAL_VERIFY',
        owningDomain: 'marketplace-supply',
        operation: 'verifyCredential',
        targetType: 'CREDENTIAL',
        duty: 'STANDARD',
        input: { credential_version: 'version' },
      },
      {
        kind: 'CREDENTIAL_REJECT',
        owningDomain: 'marketplace-supply',
        operation: 'rejectCredential',
        targetType: 'CREDENTIAL',
        duty: 'STANDARD',
        input: { credential_version: 'version' },
      },
    ]);
    expect(
      MANUAL_ACTION_KINDS.every((k) => k.input === undefined || Object.isFrozen(k.input)),
    ).toBe(true);
    expect(Object.isFrozen(MANUAL_ACTION_KINDS)).toBe(true);
    expect(MANUAL_ACTION_KINDS.every((k) => Object.isFrozen(k))).toBe(true);
    expect(validateKindDeclarations(MANUAL_ACTION_KINDS)).toBe(MANUAL_ACTION_KINDS);
    // no money kind exists (FIX-OPS-003 D-8) and none needs a second person yet
    expect(MANUAL_ACTION_KINDS.map((k) => k.duty)).not.toContain('MONEY');
  });

  describe('the recorded input (FIX-OPS-006 D-2)', () => {
    const ID = '00000000-0000-4000-8000-0000000000aa';
    const assign = { ...kindFor('STANDARD'), input: { technician_id: 'uuid' as const } };
    const versioned = { ...kindFor('STANDARD'), input: { record_version: 'version' as const } };

    test('exactly the declared fields, each of its type, is answered frozen', () => {
      const checked = checkRecordedInput(assign, { technician_id: ID });
      expect(checked).toEqual({ technician_id: ID });
      expect(Object.isFrozen(checked)).toBe(true);
      expect(checkRecordedInput(versioned, { record_version: 4 })).toEqual({ record_version: 4 });
    });

    test('a kind that declares none takes nothing, sent or not', () => {
      expect(checkRecordedInput(kindFor('STANDARD'), undefined)).toEqual({});
      expect(checkRecordedInput(kindFor('STANDARD'), {})).toEqual({});
      expect(checkRecordedInput(kindFor('STANDARD'), { technician_id: ID })).toBeUndefined();
    });

    test.each([
      ['nothing', undefined],
      ['null', null],
      ['an array', [ID]],
      ['text', ID],
      ['an empty object', {}],
      ['an extra field', { technician_id: ID, note: 'x' }],
      ['another field', { other_id: ID }],
      ['an upper-case uuid', { technician_id: ID.toUpperCase() }],
      ['a number', { technician_id: 7 }],
      ['an object with a prototype', Object.create({ technician_id: ID }) as unknown],
      [
        'a class instance',
        new (class {
          technician_id = ID;
        })(),
      ],
    ])('a uuid field refuses %s', (_name, input) => {
      expect(checkRecordedInput(assign, input)).toBeUndefined();
    });

    test.each([0, -1, 1.5, '3', Number.NaN, Number.MAX_SAFE_INTEGER + 1, null])(
      'a version field refuses %s',
      (value) => {
        expect(checkRecordedInput(versioned, { record_version: value })).toBeUndefined();
      },
    );

    test('a declaration with a malformed input is a programming error', () => {
      for (const input of [
        { Technician: 'uuid' },
        { technician_id: 'text' },
        // the name says what the value is (the audit summary's key rule)
        { technician: 'uuid' },
        { technician_id: 'version' },
        { record_version: 'uuid' },
        Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${String(i)}_id`, 'uuid'])),
      ]) {
        expect(() =>
          validateKindDeclarations([{ ...kindFor('STANDARD'), input: input as never }]),
        ).toThrow(TypeError);
      }
      // eight well-named fields are the most a kind may declare
      const eight = Object.fromEntries(
        Array.from({ length: 8 }, (_, i) => [`f${String(i)}_id`, 'uuid']),
      );
      expect(() =>
        validateKindDeclarations([{ ...kindFor('STANDARD'), input: eight as never }]),
      ).not.toThrow();
    });
  });

  test('Operations is never an owning domain of a manual action', () => {
    expect(OWNING_DOMAINS).not.toContain('operations');
    expect(() =>
      validateKindDeclarations([{ ...kindFor('STANDARD'), owningDomain: 'operations' as never }]),
    ).toThrow(TypeError);
  });

  test('a kind declared twice, a generic operation name or a malformed field is a programming error', () => {
    expect(() => validateKindDeclarations([kindFor('STANDARD'), kindFor('STANDARD')])).toThrow(
      /twice/,
    );
    const bad: Partial<ManualActionKindDeclaration>[] = [
      { operation: 'run any SQL' },
      { operation: '' },
      { kind: 'lower' },
      { targetType: '' },
      { duty: 'ALL' as never },
    ];
    for (const patch of bad) {
      expect(() => validateKindDeclarations([{ ...kindFor('STANDARD'), ...patch }])).toThrow(
        TypeError,
      );
    }
  });

  test('declaredKind answers exactly one declaration, or KIND_UNKNOWN', () => {
    expect(declaredKind(TEST_KINDS, 'TEST_STANDARD')).toBe(TEST_KINDS[5]);
    expect(code(() => declaredKind(TEST_KINDS, 'TEST_OTHER'))).toBe(
      'OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN',
    );
  });

  test('a kind removed after authorization cannot be executed; the call is always the declared one', () => {
    const authorized = action('AUTHORIZED');
    expect(
      code(() =>
        startExecution(
          authorized,
          { executionOperationId: OPERATION_ID, at: T2, caseState: 'OPEN' },
          [],
        ),
      ),
    ).toBe('OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN');
    const other = action('AUTHORIZED', { targetType: 'OTHER_RECORD' });
    expect(
      code(() =>
        startExecution(
          other,
          { executionOperationId: OPERATION_ID, at: T2, caseState: 'OPEN' },
          TEST_KINDS,
        ),
      ),
    ).toBe('OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED');
  });
});

describe('invariant 3: every finished action records actor, reason, authorization and result', () => {
  test('every path to a terminal state yields an accountable record', () => {
    const executing = action('EXECUTING');
    for (const step of [
      recordSucceeded(executing, answer('APPLIED'), T3),
      recordFailed(executing, answer('FAILED'), T3),
      recordRejected(executing, answer('REFUSED'), T3),
    ]) {
      expect(() => {
        requireAccountable({ ...executing, ...step.change });
      }).not.toThrow();
    }
  });

  test('a record missing any one step is not accountable', () => {
    const done = action('SUCCEEDED');
    expect(() => {
      requireAccountable(done);
    }).not.toThrow();
    for (const field of [
      'reasonCode',
      'authorizedByUserId',
      'authorizedAt',
      'executionOperationId',
      'executionStartedAt',
      'outcomeCode',
      'finishedAt',
    ] as const) {
      expect(() => {
        requireAccountable({ ...done, [field]: null });
      }, field).toThrow(TypeError);
    }
  });

  test('the fixture covers every state the schema allows', () => {
    for (const state of MANUAL_ACTION_STATES) expect(action(state).state).toBe(state);
  });
});

describe('invariant 5: an assignment grants nothing', () => {
  test('the keys an actor may use are their roles keys, assignee or not', () => {
    expect(effectivePermissions({ roleKeys: [], isCurrentAssignee: true })).toEqual([]);
    expect(effectivePermissions({ roleKeys: ['ops-case.read'], isCurrentAssignee: true })).toEqual([
      'ops-case.read',
    ]);
    expect(effectivePermissions({ roleKeys: ['ops-case.read'], isCurrentAssignee: false })).toEqual(
      ['ops-case.read'],
    );
  });

  test('the separation-of-duties check takes no assignment: its inputs are fixed', () => {
    const input = {
      duty: 'STANDARD' as const,
      proposedByUserId: SECOND,
      authorizerUserId: SECOND,
      reasonCode: 'TEST_REASON',
      signedInRecently: true,
    };
    expect(checkAuthorizationDuty(input)).toBe('ONE_PERSON_WITH_REASON');
    expect(checkAuthorizationDuty.length).toBe(1);
    expect(authorizeAction.length).toBe(3);
    // an extra "assignee" fact changes nothing
    expect(checkAuthorizationDuty({ ...input, isCurrentAssignee: true } as typeof input)).toBe(
      'ONE_PERSON_WITH_REASON',
    );
    // the assignee of the case is still not a second person
    expect(
      code(() =>
        checkAuthorizationDuty({
          ...input,
          duty: 'STAFF_ROLE_CHANGE',
          isCurrentAssignee: true,
        } as unknown as typeof input),
      ),
    ).toBe('OPERATIONS_SECOND_PERSON_REQUIRED');
  });
});
