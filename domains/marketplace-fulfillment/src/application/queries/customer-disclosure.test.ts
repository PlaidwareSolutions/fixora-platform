import { randomUUID } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import type { FulfillmentRuntime } from '../commands/runtime.js';
import { discloseCustomer } from './customer-disclosure.js';

/**
 * OD-W4-09, recommendation A: the query on its own, for what the route cannot show because it proves the
 * caller first. The rules over a real database are `apps/api/src/customer-disclosure.integration.test.ts`.
 */
const ids = {
  user: randomUUID(),
  mine: randomUUID(),
  other: randomUUID(),
  appointment: randomUUID(),
  assignment: randomUUID(),
  request: randomUUID(),
  property: randomUUID(),
};

function world(assignee: string) {
  const audited: unknown[] = [];
  const asked: string[] = [];
  const found = <T>(value: T) => ({ value: () => Promise.resolve(value) });
  const runtime = {
    appointments: {
      loadAppointment: found({
        id: ids.appointment,
        assignmentId: ids.assignment,
        serviceRequestId: ids.request,
        state: 'CONFIRMED',
      }).value,
    },
    assignments: {
      loadAssignment: found({ id: ids.assignment, technicianId: assignee, endedAt: null }).value,
    },
    requests: {
      loadServiceRequest: found({ id: ids.request, propertyId: ids.property }).value,
    },
    // both rows are active rows of this user: only the assignment tells them apart
    technicians: { activeTechniciansOfUser: found([ids.mine, ids.other]).value },
    audit: (_tx: unknown, row: unknown) => {
      audited.push(row);
      return Promise.resolve();
    },
  } as unknown as FulfillmentRuntime;
  const addresses = {
    addressOf: (propertyId: string) => {
      asked.push(propertyId);
      return Promise.resolve('a line');
    },
  };
  const ask = (port: typeof addresses | undefined = addresses) =>
    discloseCustomer(runtime, (work) => work({} as never), port, {
      userId: ids.user,
      appointmentId: ids.appointment,
      technicianId: ids.mine,
      readWork: () => Promise.resolve([]),
    });
  return { ask, audited, asked, runtime };
}

describe('OD-W4-09: discloseCustomer', () => {
  test('the technician of the assignment is told, with one row', async () => {
    const w = world(ids.mine);
    expect(await w.ask()).toEqual({ address: 'a line' });
    expect([w.asked, w.audited.length]).toEqual([[ids.property], 1]);
  });

  test('a technician row that is not the one of the assignment is told nothing, whoever holds it', async () => {
    const w = world(ids.other);
    expect(await w.ask()).toBeUndefined();
    expect([w.asked, w.audited]).toEqual([[], []]);
  });

  test('without the port nothing is read: not even the visit', async () => {
    const w = world(ids.mine);
    const untouched = discloseCustomer(
      w.runtime,
      () => Promise.reject(new Error('read')),
      undefined,
      {
        userId: ids.user,
        appointmentId: ids.appointment,
        technicianId: ids.mine,
        readWork: () => Promise.reject(new Error('read')),
      },
    );
    expect(await untouched).toBeUndefined();
    expect([w.asked, w.audited]).toEqual([[], []]);
  });
});
