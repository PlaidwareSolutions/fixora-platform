import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import { type AssignmentWork, VISIT_WORK_STATES } from '../../domain/value-objects/visit-work.js';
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

interface Faults {
  /** The answer of Service Execution, or its failure. */
  readonly work?: () => Promise<readonly AssignmentWork[]>;
  readonly address?: () => Promise<string | null>;
  /** The n-th read of the technicians in good standing fails. */
  readonly standingFailsAt?: number;
  readonly auditFails?: true;
}

function world(assignee: string, faults: Faults = {}) {
  const down = () => Promise.reject(new Error('no answer'));
  let standingReads = 0;
  /** A connection of the request is held while `read` runs. */
  let held = 0;
  const whileHeld: string[] = [];
  const outside = (name: string) => {
    if (held > 0) whileHeld.push(name);
  };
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
    technicians: {
      activeTechniciansOfUser: () => {
        outside('standing');
        standingReads += 1;
        return standingReads === faults.standingFailsAt
          ? down()
          : Promise.resolve([ids.mine, ids.other]);
      },
    },
    logger: { warn: () => undefined },
    audit: (_tx: unknown, row: unknown) => {
      if (faults.auditFails) return down();
      audited.push(row);
      return Promise.resolve();
    },
  } as unknown as FulfillmentRuntime;
  const addresses = {
    addressOf: (propertyId: string) => {
      outside('address');
      asked.push(propertyId);
      return faults.address?.() ?? Promise.resolve('a line');
    },
  };
  const inTransaction = async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    held += 1;
    try {
      return await work({} as never);
    } finally {
      held -= 1;
    }
  };
  const ask = (port: typeof addresses | undefined = addresses) =>
    discloseCustomer(runtime, inTransaction, port, {
      userId: ids.user,
      appointmentId: ids.appointment,
      technicianId: ids.mine,
      readWork: () => {
        outside('work');
        return faults.work?.() ?? Promise.resolve([]);
      },
    });
  return { ask, audited, asked, runtime, whileHeld };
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

  const UNAVAILABLE = { status: 'UNAVAILABLE' };
  const working = (work: unknown, cancelled?: unknown) => () =>
    Promise.resolve([{ assignmentId: ids.assignment, work, cancelled } as AssignmentWork]);

  test('only work that has not started or has started and is not cancelled: every other word tells nothing, a new one too', async () => {
    for (const word of [...VISIT_WORK_STATES, 'A_NEW_WORD']) {
      const w = world(ids.mine, { work: working(word, false) });
      const told = word === 'NOT_STARTED' || word === 'STARTED';
      expect([word, await w.ask()]).toEqual([word, told ? { address: 'a line' } : undefined]);
      expect([word, w.asked.length, w.audited.length]).toEqual([word, ...(told ? [1, 1] : [0, 0])]);
      // cancelled, or not said to be uncancelled, whatever the word is
      for (const cancelled of [true, undefined, 'no']) {
        const over = world(ids.mine, { work: working(word, cancelled) });
        expect([word, await over.ask(), over.asked]).toEqual([word, undefined, []]);
      }
    }
  });

  test('a fact or a record that fails after the technician was proved is "unavailable", without an address or a row', async () => {
    const down = () => Promise.reject(new Error('no answer'));
    const cases: Readonly<Record<string, Faults>> = {
      work: { work: down },
      address: { address: down },
      record: { auditFails: true },
      'second proof': { standingFailsAt: 2 },
    };
    for (const [label, faults] of Object.entries(cases)) {
      const w = world(ids.mine, faults);
      expect([label, await w.ask(), w.audited]).toEqual([label, UNAVAILABLE, []]);
    }
  });

  test('a technician whose standing cannot be read is not proved: nothing is told, not even "unavailable"', async () => {
    const w = world(ids.mine, { standingFailsAt: 1 });
    expect([await w.ask(), w.asked, w.audited]).toEqual([undefined, [], []]);
  });

  test('no other domain is asked while a connection of the request is held', async () => {
    const w = world(ids.mine);
    await w.ask();
    expect([w.asked.length, w.whileHeld]).toEqual([1, []]);
  });
});
