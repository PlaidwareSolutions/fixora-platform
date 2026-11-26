import { describe, expect, test } from 'vitest';

import { workOrder } from '../../domain/state-machines/fixtures.test-support.js';
import { isLiveAssignmentOf } from './runtime.js';

/**
 * G-TECH-009-1: the live-assignment test `requireLiveAssignment` applies, shared with the staff list
 * of rejection paths awaiting a person (a `RESUME` whose assignment is not live is frozen there).
 */
describe('isLiveAssignmentOf', () => {
  const wo = workOrder('CUSTOMER_REJECTED');
  const live = {
    assignmentId: wo.assignmentId,
    serviceRequestId: wo.serviceRequestId,
    technicianId: wo.technicianId,
    endedAt: null,
  };

  test("an assignment that has not ended and is still the work order's is live", () => {
    expect(isLiveAssignmentOf(live as never, wo)).toBe(true);
  });

  test('missing, ended, another technician row or another request: not live', () => {
    expect(isLiveAssignmentOf(null, wo)).toBe(false);
    expect(isLiveAssignmentOf(undefined, wo)).toBe(false);
    expect(isLiveAssignmentOf({ ...live, endedAt: new Date() } as never, wo)).toBe(false);
    expect(
      isLiveAssignmentOf(
        { ...live, technicianId: '00000000-0000-4000-8000-00000000ffff' } as never,
        wo,
      ),
    ).toBe(false);
    expect(
      isLiveAssignmentOf(
        { ...live, serviceRequestId: '00000000-0000-4000-8000-00000000fffe' } as never,
        wo,
      ),
    ).toBe(false);
  });
});
