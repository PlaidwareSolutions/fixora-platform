import { describe, expect, test } from 'vitest';

import { createIncidentWorkOrderReader } from './incident-work-order.js';

/*
 * FIX-RISK-007 decision D-7: the adapter over Service Execution's facade hands the incident route the
 * work order and service request ids only; an unknown work order is `undefined` and a failed read
 * rejects unchanged, so the route fails closed.
 */

const WORK_ORDER = '5e7d1c2b-3a4f-4b6c-9d8e-000000070101';
const REQUEST = '5e7d1c2b-3a4f-4b6c-9d8e-000000070102';

describe('FIX-RISK-007 the incident work order reader', () => {
  test('answers the two ids of a known work order and nothing else', async () => {
    const read = createIncidentWorkOrderReader({
      getApprovedScopeVersion: () =>
        Promise.resolve({
          workOrderId: WORK_ORDER,
          serviceRequestId: REQUEST,
          assignmentId: '5e7d1c2b-3a4f-4b6c-9d8e-000000070103',
          workOrderState: 'IN_PROGRESS',
          workStart: 'STARTED',
          current: null,
          changePending: false,
        }),
    });
    expect(await read(WORK_ORDER)).toEqual({ workOrderId: WORK_ORDER, serviceRequestId: REQUEST });
  });

  test('an unknown work order is undefined', async () => {
    const read = createIncidentWorkOrderReader({
      getApprovedScopeVersion: () => Promise.resolve(undefined),
    });
    expect(await read(WORK_ORDER)).toBeUndefined();
  });

  test('a failed read rejects unchanged (never read as unknown)', async () => {
    const failure = new Error('database down');
    const read = createIncidentWorkOrderReader({
      getApprovedScopeVersion: () => Promise.reject(failure),
    });
    await expect(read(WORK_ORDER)).rejects.toBe(failure);
  });

  test('a facade without the read is a TypeError at composition', () => {
    expect(() => createIncidentWorkOrderReader({} as never)).toThrow(TypeError);
  });
});
