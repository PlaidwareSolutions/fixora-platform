import type { ManualAction } from '../aggregates/model.js';
import type { ManualActionState } from '../value-objects/vocabulary.js';
import type { ManualActionKindDeclaration } from './invariants.js';
import type { Duty } from './separation-of-duties.js';

/** Test-only fixtures for the FIX-OPS-003 machine tests. No value here is a real kind or code. */

export const PROPOSER = '11111111-1111-4111-8111-111111111111';
export const SECOND = '22222222-2222-4222-8222-222222222222';
export const CASE_ID = '33333333-3333-4333-8333-333333333333';
export const TARGET_ID = '44444444-4444-4444-8444-444444444444';
export const ACTION_ID = '55555555-5555-4555-8555-555555555555';
export const OPERATION_ID = '66666666-6666-4666-8666-666666666666';
export const OTHER_OPERATION_ID = '77777777-7777-4777-8777-777777777777';

export const T0 = new Date('2026-11-30T10:00:00.000Z');
export const T1 = new Date('2026-11-30T10:05:00.000Z');
export const T2 = new Date('2026-11-30T10:10:00.000Z');
export const T3 = new Date('2026-11-30T10:15:00.000Z');

/** One test kind per duty, all on one test record type of one domain. */
export const kindFor = (duty: Duty): ManualActionKindDeclaration =>
  Object.freeze({
    kind: `TEST_${duty}`,
    owningDomain: 'marketplace-fulfillment',
    operation: 'testOperation',
    targetType: 'TEST_RECORD',
    duty,
  });

export const TEST_KINDS: readonly ManualActionKindDeclaration[] = Object.freeze(
  (
    [
      'POLICY_VERSION_APPROVAL',
      'STAFF_ROLE_CHANGE',
      'ACCOUNT_CLOSURE',
      'ELIGIBILITY_OVERRIDE',
      'MONEY',
      'STANDARD',
    ] as const
  ).map(kindFor),
);

/** An action in `state` with exactly the steps that state has (the schema's state-steps rule). */
export function action(
  state: ManualActionState,
  overrides: Partial<ManualAction> = {},
): ManualAction {
  const authorized = state !== 'PROPOSED' && state !== 'REJECTED';
  const executing = ['EXECUTING', 'SUCCEEDED', 'FAILED', 'REJECTED'].includes(state);
  const finished = ['SUCCEEDED', 'FAILED', 'REJECTED'].includes(state);
  return Object.freeze({
    id: ACTION_ID,
    opsCaseId: CASE_ID,
    actionKind: 'TEST_STANDARD',
    targetType: 'TEST_RECORD',
    targetId: TARGET_ID,
    reasonCode: 'TEST_REASON',
    recordedInput: Object.freeze({}),
    proposedByUserId: PROPOSER,
    proposedAt: T0,
    state,
    stateChangedAt: T0,
    authorizedByUserId: authorized || executing ? SECOND : null,
    authorizedAt: authorized || executing ? T1 : null,
    executionOperationId: executing ? OPERATION_ID : null,
    executionStartedAt: executing ? T2 : null,
    outcomeCode: finished ? 'TEST_OUTCOME' : null,
    finishedAt: finished ? T3 : null,
    version: 3,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });
}

export const answer = (
  result: 'APPLIED' | 'REFUSED' | 'FAILED',
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  result,
  outcomeCode: 'TEST_OUTCOME',
  executionOperationId: OPERATION_ID,
  ...overrides,
});
