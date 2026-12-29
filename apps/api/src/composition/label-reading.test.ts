import { readFileSync } from 'node:fs';

import { TECHNICIAN_WORK_ORDER_RECORD } from '@fixora/domain-service-execution/application';
import { AppError, defineError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { type WorkOrderLabelDeps, composeWorkOrderLabels } from './label-reading.js';

const NOT_PERMITTED = defineError({
  code: 'SERVICE_ACTOR_NOT_PERMITTED',
  category: 'AUTH',
  status: 403,
  retryable: false,
  message: 'no',
  owner: 'FIX-SVC-002',
});
const compose = (over: Partial<WorkOrderLabelDeps> = {}) =>
  composeWorkOrderLabels({
    permission: TECHNICIAN_WORK_ORDER_RECORD.permission,
    workOrderFacts: () => Promise.resolve({ serviceRequestId: 'request', technicianId: 'tech' }),
    contractorOfTechnician: () => Promise.resolve('company'),
    getWorkOrder: () => Promise.resolve({}),
    requestFacts: () => Promise.resolve({ requesterUserId: 'homeowner', propertyId: 'home' }),
    ...over,
  });

describe('the facts of a technician label read (FIX-DIAG-013)', () => {
  test('come from their owners; an unknown work order or request has none', async () => {
    const facts = compose();
    expect(await facts.organizationOf('order')).toBe('company');
    expect(await facts.homeownerOf('order')).toBe('homeowner');
    expect(await facts.propertyOf('order')).toBe('home');
    const unknown = compose({ workOrderFacts: () => Promise.resolve(undefined) });
    expect(await unknown.organizationOf('order')).toBeUndefined();
    expect(await unknown.homeownerOf('order')).toBeUndefined();
    expect(await unknown.propertyOf('order')).toBeUndefined();
    const noRequest = compose({ requestFacts: () => Promise.resolve(undefined) });
    expect(await noRequest.homeownerOf('order')).toBeUndefined();
    expect(await noRequest.propertyOf('order')).toBeUndefined();
  });

  test('the technician is the one Service Execution shows the work order to; any other failure is unknown', async () => {
    const asked: unknown[] = [];
    const facts = compose({
      getWorkOrder: (...input) => {
        asked.push(input);
        return Promise.resolve({});
      },
    });
    expect(await facts.isAssignedTechnician('user', 'order')).toBe(true);
    expect(asked).toEqual([[{ kind: 'TECHNICIAN', userId: 'user' }, 'order']]);
    const refused = compose({ getWorkOrder: () => Promise.reject(new AppError(NOT_PERMITTED)) });
    expect(await refused.isAssignedTechnician('user', 'order')).toBe(false);
    const down = compose({ getWorkOrder: () => Promise.reject(new Error('down')) });
    await expect(down.isAssignedTechnician('user', 'order')).rejects.toThrow('down');
  });

  test('OD-W12-04: no composition asks for a synthetic read, so a technician’s read stays refused', () => {
    for (const file of ['../bootstrap.ts', './diagnosis.ts', '../label-reading/index.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source).not.toContain('syntheticWorkOrderReads');
    }
    // the instance that carries the technicians port: the lookups instance would answer "unknown"
    const bootstrap = readFileSync(new URL('../bootstrap.ts', import.meta.url), 'utf8');
    expect(bootstrap).toContain(
      'getWorkOrder: (viewer, id) => serviceExecution.queries.getWorkOrder(viewer, id)',
    );
  });
});
