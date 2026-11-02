import { APP_ENVIRONMENTS, type AppEnvironment } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { SYSTEM } from '../value-objects/fixtures.test-support.js';
import { APPROVER, CREATOR, appError } from './lifecycle-fixtures.test-support.js';
import {
  SEPARATION_OF_DUTIES_FAULTS,
  type SeparationOfDutiesFault,
  separationOfDuties,
} from './separation-of-duties.js';

type Expected =
  | { readonly selfApproval: boolean }
  | { readonly code: 'RISK_TRANSITION_REASON_REQUIRED' }
  | {
      readonly code: 'POLICY_APPROVAL_SEPARATION_REQUIRED';
      readonly reason: SeparationOfDutiesFault;
    };

/** OD-0010-1 as a table: what each environment x creator x sole holder x reason row must give. */
function expected(
  environment: AppEnvironment,
  isCreator: boolean,
  soleHolder: boolean,
  hasReason: boolean,
): Expected {
  if (!hasReason) return { code: 'RISK_TRANSITION_REASON_REQUIRED' };
  if (!isCreator) return { selfApproval: false };
  if (environment !== 'development') {
    return { code: 'POLICY_APPROVAL_SEPARATION_REQUIRED', reason: 'self-approval-environment' };
  }
  if (!soleHolder) {
    return { code: 'POLICY_APPROVAL_SEPARATION_REQUIRED', reason: 'self-approval-not-sole-holder' };
  }
  return { selfApproval: true };
}

const ROWS = APP_ENVIRONMENTS.flatMap((environment) =>
  [true, false].flatMap((isCreator) =>
    [true, false].flatMap((soleHolder) =>
      [true, false].map((hasReason) => [environment, isCreator, soleHolder, hasReason] as const),
    ),
  ),
);

describe('AC-04 (PE-19, OD-0010-1): separation of duties', () => {
  test('the table covers 3 environments x creator-or-not x sole holder x reason: 24 rows', () => {
    expect(APP_ENVIRONMENTS).toEqual(['development', 'staging', 'production']);
    expect(ROWS).toHaveLength(24);
    expect(SEPARATION_OF_DUTIES_FAULTS).toEqual([
      'self-approval-environment',
      'self-approval-not-sole-holder',
    ]);
  });

  test.each(ROWS)(
    'environment %s, creator approves %s, sole holder %s, reason given %s',
    (environment, isCreator, soleHolder, hasReason) => {
      const run = () =>
        separationOfDuties({
          creator: CREATOR,
          approver: isCreator ? { ...CREATOR } : APPROVER,
          environment,
          approverIsSoleHolder: soleHolder,
          reason: hasReason ? 'Reviewed against the rollout checklist' : '',
        });
      const want = expected(environment, isCreator, soleHolder, hasReason);
      if ('selfApproval' in want) {
        const result = run();
        expect(result).toEqual({
          selfApproval: want.selfApproval,
          reason: 'Reviewed against the rollout checklist',
        });
        expect(Object.isFrozen(result)).toBe(true);
        return;
      }
      const error = appError(run);
      expect(error.code).toBe(want.code);
      expect(error.status).toBe(want.code === 'RISK_TRANSITION_REASON_REQUIRED' ? 400 : 409);
      if (want.code === 'POLICY_APPROVAL_SEPARATION_REQUIRED') {
        expect(error.details).toEqual({ reason: want.reason });
      }
    },
  );

  test('the only self-approval that passes is Development, sole holder, with a reason, marked selfApproval', () => {
    const passing = ROWS.filter(([environment, isCreator, soleHolder, hasReason]) => {
      const want = expected(environment, isCreator, soleHolder, hasReason);
      return 'selfApproval' in want && want.selfApproval;
    });
    expect(passing).toEqual([['development', true, true, true]]);
  });

  test('the creator is matched by type and id, case-insensitively', () => {
    const error = appError(() =>
      separationOfDuties({
        creator: CREATOR,
        approver: { type: 'user', id: CREATOR.id.toUpperCase() },
        environment: 'production',
        approverIsSoleHolder: true,
        reason: 'r',
      }),
    );
    expect(error.details).toEqual({ reason: 'self-approval-environment' });
  });

  test('a system approver is RISK_ACTOR_NOT_PERMITTED, even with every other condition met', () => {
    const error = appError(() =>
      separationOfDuties({
        creator: CREATOR,
        approver: SYSTEM,
        environment: 'development',
        approverIsSoleHolder: true,
        reason: 'r',
      }),
    );
    expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
    expect(error.details).toEqual({ operation: 'approve', actorType: 'system' });
  });

  test.each(['test', 'preview', 'Development', '', undefined])(
    'an unknown environment %j is a TypeError (fail closed)',
    (environment) => {
      expect(() =>
        separationOfDuties({
          creator: CREATOR,
          approver: CREATOR,
          environment: environment as AppEnvironment,
          approverIsSoleHolder: true,
          reason: 'r',
        }),
      ).toThrow(TypeError);
    },
  );

  test('a sole-holder flag that is not a boolean is a TypeError', () => {
    expect(() =>
      separationOfDuties({
        creator: CREATOR,
        approver: CREATOR,
        environment: 'development',
        approverIsSoleHolder: 'true' as unknown as boolean,
        reason: 'r',
      }),
    ).toThrow(TypeError);
  });
});
