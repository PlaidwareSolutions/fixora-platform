import { describe, expect, test } from 'vitest';

import type { RejectionPathChoice, WorkOrder } from '../../domain/aggregates/model.js';
import {
  ASSIGNMENT_ID,
  CHANGE_ID,
  REQUEST_ID,
  T0,
  T1,
  TECH_ID,
  WORK_ORDER_ID,
  workOrder,
} from '../../domain/state-machines/fixtures.test-support.js';
import type { ServiceRuntime } from '../commands/runtime.js';
import type { AssignmentContext } from '../ports/fulfillment.js';
import { type CloseCandidatePage, withEndedAssignmentStatus } from './ended-assignment.js';

/**
 * OD-SVC-003-02 review MINOR-1: the after-transaction half of the staff list over stubbed ports.
 * A row the close's rule refuses is HIDDEN (never shown as UNKNOWN); a fact that cannot be read, a
 * technician row Supply does not know and a request Fulfillment does not know are UNKNOWN (never
 * CLOSABLE); only when every fact the close needs is known is a row CLOSABLE.
 */
const ended: AssignmentContext = Object.freeze({
  assignmentId: ASSIGNMENT_ID,
  serviceRequestId: REQUEST_ID,
  technicianId: TECH_ID,
  assignedAt: T0,
  endedAt: T1,
  endReason: 'REQUEST_CANCELLED',
  serviceRequestState: 'CANCELLED',
  liveAppointment: null,
});
const choice = (path: 'RESUME' | 'CANCEL'): RejectionPathChoice =>
  Object.freeze({
    id: '00000000-0000-4000-8000-000000000401',
    workOrderId: WORK_ORDER_ID,
    scopeChangeId: CHANGE_ID,
    choice: path,
    chosenByTechnicianId: TECH_ID,
    chosenAt: T0,
    confirmedByUserId: null,
    confirmedAt: null,
    createdAt: T0,
  });

interface Facts {
  assignment?: AssignmentContext | null | 'fail';
  owner?: { userId: string | null; contractorId: string } | null | 'fail';
  request?: 'known' | null | 'fail';
  reasons?: { listName: string; listVersion: string; codes: string[] } | null;
}

function runtimeOf(f: Facts): ServiceRuntime {
  const of = <T>(value: T | 'fail'): Promise<T> =>
    value === 'fail' ? Promise.reject(new Error('down')) : Promise.resolve(value);
  return {
    fulfillment: {
      assignment: () => of(f.assignment === undefined ? ended : f.assignment),
      request: () =>
        of(
          f.request === undefined || f.request === 'known'
            ? { serviceRequestId: REQUEST_ID, propertyId: REQUEST_ID, requesterUserId: TECH_ID }
            : f.request,
        ),
    },
    technicians: {
      ownerOfTechnician: () =>
        of(
          f.owner === undefined
            ? { userId: '00000000-0000-4000-8000-00000000c001', contractorId: REQUEST_ID }
            : f.owner,
        ),
      techniciansOfUser: () => Promise.resolve([]),
      isTechnicianOfContractor: () => Promise.resolve(false),
    },
    closeReasons: { current: () => Promise.resolve(f.reasons ?? null) },
  } as unknown as ServiceRuntime;
}

const pageOf = (
  wo: WorkOrder = workOrder('CUSTOMER_REJECTED', { version: 6 }),
  awaiting?: RejectionPathChoice,
): CloseCandidatePage => ({ rows: [{ workOrder: wo, awaiting }], nextAfter: null });

const statusOf = async (f: Facts, page: CloseCandidatePage = pageOf()) =>
  (await withEndedAssignmentStatus(runtimeOf(f), page)).work_orders.map((r) => r.status);

describe('withEndedAssignmentStatus', () => {
  test('a stranded work order with every fact known is CLOSABLE, with the end facts and the frozen path', async () => {
    const list = await withEndedAssignmentStatus(
      runtimeOf({}),
      pageOf(undefined, choice('RESUME')),
    );
    expect(list.work_orders).toEqual([
      {
        work_order_id: WORK_ORDER_ID,
        service_request_id: REQUEST_ID,
        work_order_version: 6,
        state: 'CUSTOMER_REJECTED',
        state_changed_at: T0.toISOString(),
        rejected_at: T0.toISOString(),
        recorded_path: 'RESUME',
        assignment_ended_at: T1.toISOString(),
        assignment_end_reason: 'REQUEST_CANCELLED',
        status: 'CLOSABLE',
      },
    ]);
    expect(list.reason_codes).toBeNull();
  });

  test('rows the close refuses are hidden, never UNKNOWN: a live assignment, a CANCEL awaiting confirmation, a state from COMPLETED on', async () => {
    expect(await statusOf({ assignment: { ...ended, endedAt: null, endReason: null } })).toEqual(
      [],
    );
    expect(
      await statusOf(
        { assignment: { ...ended, endedAt: null, endReason: null } },
        pageOf(workOrder('IN_PROGRESS')),
      ),
    ).toEqual([]);
    expect(await statusOf({}, pageOf(undefined, choice('CANCEL')))).toEqual([]);
    expect(await statusOf({}, pageOf(workOrder('COMPLETED')))).toEqual([]);
    expect(await statusOf({}, pageOf(workOrder('CUSTOMER_REVIEW')))).toEqual([]);
  });

  test('OD-SVC-003-05 option A: an ended assignment in progress, with a change pending or approved, or before the visit is CLOSABLE and states its state', async () => {
    for (const state of [
      'IN_PROGRESS',
      'SCOPE_CHANGE_PENDING',
      'CUSTOMER_APPROVED',
      'SCHEDULED',
      'ACCEPTED',
    ] as const) {
      const list = await withEndedAssignmentStatus(runtimeOf({}), pageOf(workOrder(state)));
      expect(
        list.work_orders.map((r) => [r.state, r.status, r.recorded_path]),
        state,
      ).toEqual([[state, 'CLOSABLE', null]]);
    }
  });

  test('an unknown technician row or request is UNKNOWN, never CLOSABLE (nobody can be proved independent)', async () => {
    expect(await statusOf({ owner: null })).toEqual(['UNKNOWN']);
    expect(await statusOf({ request: null })).toEqual(['UNKNOWN']);
  });

  test('a fact that cannot be read is UNKNOWN, never a guess', async () => {
    expect(await statusOf({ assignment: 'fail' })).toEqual(['UNKNOWN']);
    expect(await statusOf({ assignment: null })).toEqual(['UNKNOWN']);
    expect(await statusOf({ owner: 'fail' })).toEqual(['UNKNOWN']);
    expect(await statusOf({ request: 'fail' })).toEqual(['UNKNOWN']);
    const list = await withEndedAssignmentStatus(runtimeOf({ assignment: 'fail' }), pageOf());
    expect(list.work_orders[0]?.assignment_ended_at).toBeNull();
  });

  test('the page states the codes the close accepts now and passes the cursor through', async () => {
    const list = await withEndedAssignmentStatus(
      runtimeOf({ reasons: { listName: 'x', listVersion: 'x-2', codes: ['TEST_REASON_A'] } }),
      { rows: [], nextAfter: WORK_ORDER_ID },
    );
    expect(list).toEqual({
      work_orders: [],
      reason_codes: ['TEST_REASON_A'],
      next_after: WORK_ORDER_ID,
    });
  });
});
