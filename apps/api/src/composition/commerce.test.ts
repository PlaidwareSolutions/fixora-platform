import { WORK_ORDER_STATES_KNOWN } from '@fixora/domain-commerce/application';
import { WORK_ORDER_STATES, WORK_STARTS } from '@fixora/domain-service-execution';
import { money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import {
  createApprovedScopeAdapter,
  createPaymentPartiesAdapter,
  createStaffStandingAdapter,
  createWorkOrderClaimsAdapter,
  createWorkRecordsAdapter,
} from './commerce.js';

/**
 * FIX-COM-004 review MAJOR-1: the approved-scope adapter carries Service Execution's work-order state
 * to Commerce as the facade returns it (it dropped it before), with the price `Money` unchanged.
 */
describe('createApprovedScopeAdapter', () => {
  const view = (workOrderState: string, workStart = 'STARTED') => ({
    workOrderId: '11111111-1111-4111-8111-111111111111',
    serviceRequestId: '22222222-2222-4222-8222-222222222222',
    assignmentId: '44444444-4444-4444-8444-444444444444',
    workOrderState,
    workStart,
    current: {
      scopeVersionId: '33333333-3333-4333-8333-333333333333',
      versionNumber: 1,
      price: { total: money(12_550n, 'USD'), lines: [] },
    },
    changePending: false,
  });

  test.each(['CANCELLED', 'IN_PROGRESS', 'CLOSED'])('carries the state %s', async (state) => {
    const adapter = createApprovedScopeAdapter({
      getApprovedScopeVersion: () => Promise.resolve(view(state) as never),
    });
    const read = await adapter.approvedScope('11111111-1111-4111-8111-111111111111');
    expect(read?.workOrderState).toBe(state);
    expect(read?.assignmentId).toBe('44444444-4444-4444-8444-444444444444');
    expect(read?.current?.total).toEqual(money(12_550n, 'USD'));
  });

  // G-FUL-002-1 step 2: never turned into a yes or a no here
  test.each(WORK_STARTS)('carries whether work had started: %s', async (workStart) => {
    const adapter = createApprovedScopeAdapter({
      getApprovedScopeVersion: () => Promise.resolve(view('CANCELLED', workStart) as never),
    });
    expect(await adapter.approvedScope('11111111-1111-4111-8111-111111111111')).toMatchObject({
      workOrderState: 'CANCELLED',
      workStart,
    });
  });

  test('an unknown work order stays undefined', async () => {
    const adapter = createApprovedScopeAdapter({
      getApprovedScopeVersion: () => Promise.resolve(undefined),
    });
    expect(await adapter.approvedScope('x')).toBeUndefined();
  });
});

/** G-COM-002-21: whose company is paid, from the work order's own assignment. */
describe('createPaymentPartiesAdapter', () => {
  const ended = new Date('2026-12-25T10:00:00.000Z');
  const partiesWith = (
    endedAt: Date | null,
    endReason: string | null,
    serviceRequestId = 'request',
    workCompleted = false,
  ) => {
    const asked: string[] = [];
    const adapter = createPaymentPartiesAdapter({
      requestFacts: () => Promise.resolve({ requesterUserId: 'payer' }),
      assignmentContext: (id) => {
        asked.push(id);
        return Promise.resolve({ serviceRequestId, technicianId: 'tech', endedAt, endReason });
      },
      supply: {
        technicianAffiliation: (id) =>
          Promise.resolve(id === 'tech' ? { contractorId: 'company', userId: null } : null),
      },
    });
    return { asked, read: () => adapter.partiesOfRequest('request', 'assignment', workCompleted) };
  };

  test.each([
    ['a live assignment', null, null, 'LIVE'],
    ['one ended by the completion', ended, 'WORK_COMPLETED', 'COMPLETED'],
  ])('%s names its company', async (_, endedAt, reason, assignmentStanding) => {
    const { asked, read } = partiesWith(endedAt, reason);
    expect(await read()).toEqual({
      serviceRequestId: 'request',
      payerUserId: 'payer',
      payeeOrganizationId: 'company',
      assignmentStanding,
      assignmentEndedAt: endedAt,
    });
    expect(asked).toEqual(['assignment']);
  });

  test.each([
    ['STAFF_TAKEOVER', 'TAKEN_BACK'],
    ['REQUEST_CANCELLED', 'TAKEN_BACK'],
    ['UNRECORDED', 'UNKNOWN'],
    [null, 'UNKNOWN'],
  ])(
    'one ended by %s names nobody, and the payer is still known',
    async (reason, assignmentStanding) => {
      expect(await partiesWith(ended, reason).read()).toMatchObject({
        payerUserId: 'payer',
        payeeOrganizationId: null,
        assignmentStanding,
        assignmentEndedAt: ended,
      });
    },
  );

  test.each(['STAFF_TAKEOVER', 'REQUEST_CANCELLED'])(
    'G-COM-002-22: one ended by %s after the work was completed names its company',
    async (reason) => {
      expect(await partiesWith(ended, reason, 'request', true).read()).toMatchObject({
        payeeOrganizationId: 'company',
        assignmentStanding: 'COMPLETED',
      });
    },
  );

  test('an assignment of another request, and an unknown one, name nobody', async () => {
    expect(await partiesWith(null, null, 'another', true).read()).toMatchObject({
      payeeOrganizationId: null,
      assignmentStanding: 'UNKNOWN',
      assignmentEndedAt: null,
    });
    const unknown = createPaymentPartiesAdapter({
      requestFacts: () => Promise.resolve({ requesterUserId: 'payer' }),
      assignmentContext: () => Promise.resolve(undefined),
      supply: { technicianAffiliation: () => Promise.reject(new Error('never asked')) },
    });
    expect(await unknown.partiesOfRequest('request', 'gone', true)).toMatchObject({
      payeeOrganizationId: null,
      assignmentStanding: 'UNKNOWN',
    });
  });
});

/** G-COM-004-3: Trust & Risk's answer about the asked work order reaches Commerce unchanged. */
describe('createWorkOrderClaimsAdapter', () => {
  test.each(['NONE', 'OPEN', 'UNKNOWN'] as const)('passes %s on', async (state) => {
    const asked: string[] = [];
    const adapter = createWorkOrderClaimsAdapter({
      stateOf: (id) => {
        asked.push(id);
        return Promise.resolve(state);
      },
    });
    expect(await adapter.openClaimState('w')).toBe(state);
    expect(asked).toEqual(['w']);
  });
});

/** FIX-COM-005 box 4: a job's records reach Commerce with their kind and id; a failed read is never "none". */
describe('createWorkRecordsAdapter', () => {
  const at = new Date('2026-12-28T10:00:00.000Z');
  const photo = { kind: 'PHOTO', id: 'p', recordedAt: at, label: 'BEFORE' } as const;

  test('asks each owner about its own id and passes the records on', async () => {
    const asked: string[] = [];
    const adapter = createWorkRecordsAdapter({
      jobRecords: {
        recordsOfWorkOrder: (id) => {
          asked.push(id);
          return Promise.resolve([photo]);
        },
      },
      arrivedVisits: (id) => {
        asked.push(id);
        return Promise.resolve([{ appointmentId: 'v', arrivedAt: at }]);
      },
    });
    expect(await adapter.recordsOf({ workOrderId: 'job', assignmentId: 'crew' })).toEqual([
      photo,
      { kind: 'VISIT', id: 'v', recordedAt: at, label: null },
    ]);
    expect(asked).toEqual(['job', 'crew']);
  });

  test.each(['jobRecords', 'arrivedVisits'] as const)(
    'a failed %s read rejects',
    async (failing) => {
      const fail = () => Promise.reject(new Error('pool exhausted'));
      const adapter = createWorkRecordsAdapter({
        jobRecords: {
          recordsOfWorkOrder: failing === 'jobRecords' ? fail : () => Promise.resolve([photo]),
        },
        arrivedVisits: failing === 'arrivedVisits' ? fail : () => Promise.resolve([]),
      });
      await expect(adapter.recordsOf({ workOrderId: 'w', assignmentId: 'a' })).rejects.toThrow(
        'pool exhausted',
      );
    },
  );
});

/**
 * Re-review N-4: a work-order state added to Service Execution's code must be known to Commerce,
 * or every payment of a work order in it would be refused as WORK_ORDER_STATE_UNKNOWN.
 */
describe('Commerce knows every work-order state Service Execution exports', () => {
  test('the two lists are equal', () => {
    expect([...WORK_ORDER_STATES_KNOWN].sort()).toEqual([...WORK_ORDER_STATES].sort());
  });
});

/** FIX-COM-005 box 4: who stated how an alert ended must still be allowed to when another person confirms it. */
describe('createStaffStandingAdapter', () => {
  test('asks for the permission to settle, in the transaction of the command', async () => {
    const asked: unknown[] = [];
    const adapter = createStaffStandingAdapter({
      lockActiveStaffGrant: (tx, userId, permission) => {
        asked.push([tx, userId, permission]);
        return Promise.resolve(false);
      },
    });
    const tx = {} as Parameters<typeof adapter.maySettleAlerts>[0];
    expect(await adapter.maySettleAlerts(tx, 'somebody')).toBe(false);
    expect(asked).toMatchObject([[tx, 'somebody', { key: 'payment.reconcile' }]]);
  });
});
