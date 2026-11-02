import { describe, expect, test } from 'vitest';

import {
  LIFECYCLE_OPERATIONS,
  LIFECYCLE_STATES,
  type LifecycleMachine,
  endLifecycle,
  startLifecycle,
} from './lifecycle.js';

/** FIX-ID-003 AC-01 for the (none) -> active -> ended streams (D1). */

const MACHINES = Object.keys(LIFECYCLE_OPERATIONS) as LifecycleMachine[];

describe('FIX-ID-003 grant, assignment and membership streams', () => {
  test('the operations are the requirement table', () => {
    expect(LIFECYCLE_OPERATIONS).toEqual({
      property_access_grant: { start: 'GrantPropertyAccess', end: 'RevokePropertyAccess' },
      role_assignment: { start: 'AssignRole', end: 'RevokeRole' },
      household_membership: { start: 'AcceptHouseholdInvitation', end: 'CloseAccount' },
    });
  });

  const cases = MACHINES.flatMap((machine) =>
    LIFECYCLE_STATES.flatMap((state) => [
      { machine, state, kind: 'start' as const },
      { machine, state, kind: 'end' as const },
    ]),
  );

  test.each(cases)('AC-01: $kind of $machine from $state', ({ machine, state, kind }) => {
    const [from, to] = kind === 'start' ? ['none', 'active'] : ['active', 'ended'];
    const result = (kind === 'start' ? startLifecycle : endLifecycle)(machine, state, 'row-id');
    if (state === from) {
      expect(result.outcome === 'changed' && result.state).toBe(to);
    } else {
      expect(result.outcome).toBe('refused');
      if (result.outcome !== 'refused') return;
      expect(result.error.details).toEqual({
        machine,
        operation: LIFECYCLE_OPERATIONS[machine][kind],
        current_state: state,
      });
      expect(result.alreadyInState).toBe(state === to);
    }
  });
});
