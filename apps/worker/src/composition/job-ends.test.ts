import { describe, expect, test } from 'vitest';

import { type JobEndSources, createJobEndPorts } from './job-ends.js';

/** G-COM-004-1 step 3: what the check of the card holds reads of the other two domains. */
const ENDED = new Date('2026-12-25T10:00:00.000Z');
const portsOf = (
  assignments: Awaited<ReturnType<JobEndSources['assignmentContext']>> extends infer A
    ? Readonly<Record<string, A>>
    : never,
) =>
  createJobEndPorts({
    serviceExecution: {
      getApprovedScopeVersion: (id) =>
        Promise.resolve(
          id === 'known'
            ? ({
                workOrderId: id,
                serviceRequestId: 'request',
                assignmentId: 'first',
                workOrderState: 'CANCELLED',
                workStart: 'STARTED',
                current: null,
                changePending: false,
              } as never)
            : undefined,
        ),
    },
    requestFacts: (id) =>
      Promise.resolve(id === 'request' ? { requesterUserId: 'payer' } : undefined),
    assignmentContext: (id) => Promise.resolve(assignments[id]),
  });
const taken = { serviceRequestId: 'request', endedAt: ENDED, endReason: 'STAFF_TAKEOVER' };

describe('createJobEndPorts', () => {
  test('carries the state of the work order, whether work was started, and its own assignment; an unknown one stays undefined', async () => {
    const { approvedScope } = portsOf({});
    expect(await approvedScope.approvedScope('known')).toMatchObject({
      workOrderState: 'CANCELLED',
      workStart: 'STARTED',
      assignmentId: 'first',
    });
    expect(await approvedScope.approvedScope('other')).toBeUndefined();
  });

  test('a job given back to the same company a moment later: the first assignment stays taken back', async () => {
    const { parties } = portsOf({
      first: taken,
      second: { serviceRequestId: 'request', endedAt: null, endReason: null },
    });
    expect(await parties.partiesOfRequest('request', 'first', false)).toEqual({
      serviceRequestId: 'request',
      payerUserId: 'payer',
      payeeOrganizationId: null,
      assignmentStanding: 'TAKEN_BACK',
      assignmentEndedAt: ENDED,
    });
    expect(await parties.partiesOfRequest('request', 'second', false)).toMatchObject({
      assignmentStanding: 'LIVE',
      assignmentEndedAt: null,
      payeeOrganizationId: null,
    });
  });

  test('an assignment nobody knows, or of another request, says nothing', async () => {
    const { parties } = portsOf({ first: { ...taken, serviceRequestId: 'another' } });
    for (const id of ['first', 'missing']) {
      expect(await parties.partiesOfRequest('request', id, false)).toMatchObject({
        assignmentStanding: 'UNKNOWN',
        assignmentEndedAt: null,
      });
    }
    expect(await parties.partiesOfRequest('another', 'first', false)).toBeNull();
  });
});
