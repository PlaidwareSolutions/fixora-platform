import type { ManualActionCall } from '@fixora/domain-operations/application';
import { endedWith } from '@fixora/platform-database/testing';
import { AppError, defineError } from '@fixora/platform-errors';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { type ManualActionOwners, createManualActionPorts } from './bootstrap.js';

/**
 * FIX-OPS-002 Part 2 plan D-23, D-24: each adapter calls exactly its owning command, in a
 * transaction of its own, with the action's operation id; the answer class follows what the owning
 * command did. Only a non-retryable 4xx is a refusal; anything else is rethrown (unresolved).
 */
const REFUSED_409 = defineError({
  code: 'TEST_OWNING_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The owning record moved.',
  owner: 'TEST',
});
const RETRYABLE_409 = defineError({
  code: 'TEST_OWNING_RETRY',
  category: 'CONFLICT',
  status: 409,
  retryable: true,
  message: 'Try again.',
  owner: 'TEST',
});
const UNAVAILABLE_503 = defineError({
  code: 'TEST_OWNING_UNAVAILABLE',
  category: 'INTERNAL',
  status: 503,
  retryable: true,
  message: 'Unavailable.',
  owner: 'TEST',
});

const TX = { tx: true };

function owners(behaviour: () => unknown = () => undefined) {
  const seen: { command: string; tx: unknown; input: Record<string, unknown> }[] = [];
  let transactions = 0;
  const record = (command: string) => (tx: unknown, input: Record<string, unknown>) => {
    seen.push({ command, tx, input });
    return Promise.resolve(behaviour());
  };
  const value = {
    database: {
      transaction: async (work: (tx: unknown) => Promise<unknown>) => {
        transactions += 1;
        return work(TX);
      },
    },
    fulfillment: {
      commands: {
        takeOverServiceRequest: record('takeOverServiceRequest'),
        assignTechnician: record('assignTechnician'),
      },
      queries: { getServiceRequest: () => Promise.resolve({ version: 7 }) },
    },
    serviceExecution: {
      commands: {
        confirmRejectionPath: record('confirmRejectionPath'),
        closeWorkOrderAfterAssignmentEnded: record('closeWorkOrderAfterAssignmentEnded'),
      },
    },
    supply: {
      commands: {
        verifyCredential: record('verifyCredential'),
        rejectCredential: record('rejectCredential'),
      },
    },
  } as unknown as ManualActionOwners;
  return { value, seen, transactions: () => transactions };
}

const TECHNICIAN = '00000000-0000-4000-8000-0000000000aa';
/** The input each kind's proposal recorded (FIX-OPS-006 D-2); none for the three first kinds. */
const INPUTS: Readonly<Record<string, Readonly<Record<string, string | number>>>> = {
  DISPATCH_ASSIGN: { assignee_technician_id: TECHNICIAN },
  CREDENTIAL_VERIFY: { credential_version: 4 },
  CREDENTIAL_REJECT: { credential_version: 4 },
};

const call = (kind: string, input = INPUTS[kind] ?? {}): ManualActionCall => ({
  kind,
  input,
  owningDomain: 'service-execution',
  operation: 'x',
  targetType: 'WORK_ORDER',
  targetId: 'target-1',
  actorUserId: 'user-1',
  proposedByUserId: 'user-2',
  authorizedByUserId: 'user-3',
  reasonCode: 'REASON_1',
  idempotencyKey: 'op-1',
});

describe('G-COM-005-62: a lock that is not free in time', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  /** One whole wait of the API's 3 seconds, then rolled back. */
  const waited = (sqlstate = '55P03') => {
    vi.advanceTimersByTime(3000);
    return endedWith(sqlstate);
  };

  test('the same call with the same key is made again, and the answer is the one that came', async () => {
    vi.useFakeTimers();
    let tries = 0;
    const o = owners(() => {
      tries += 1;
      if (tries < 3) throw waited();
    });
    const ports = createManualActionPorts(o.value);
    expect(await ports.CREDENTIAL_VERIFY?.(call('CREDENTIAL_VERIFY'))).toMatchObject({
      result: 'APPLIED',
    });
    expect(o.seen).toHaveLength(3);
    expect(new Set(o.seen.map((s) => JSON.stringify(s.input))).size).toBe(1);
    expect(o.transactions()).toBe(3);
  });

  test('no try begins that could not end inside the ten seconds; the last one rolled back is FAILED', async () => {
    vi.useFakeTimers();
    const began = performance.now();
    const o = owners(() => {
      throw waited();
    });
    const ports = createManualActionPorts(o.value);
    expect(await ports.CREDENTIAL_VERIFY?.(call('CREDENTIAL_VERIFY'))).toEqual({
      result: 'FAILED',
      outcomeCode: 'DATABASE_SERIALIZATION_FAILURE',
      executionOperationId: 'op-1',
    });
    expect(o.seen).toHaveLength(3);
    expect(performance.now() - began).toBeLessThan(10_000);
  });

  test('another end with the same code is not repeated and stays unresolved', async () => {
    vi.useFakeTimers();
    const o = owners(() => {
      throw waited('40P01');
    });
    const ports = createManualActionPorts(o.value);
    await expect(ports.CREDENTIAL_VERIFY?.(call('CREDENTIAL_VERIFY'))).rejects.toMatchObject({
      code: 'DATABASE_SERIALIZATION_FAILURE',
    });
    expect(o.seen).toHaveLength(1);
  });
});

describe('FIX-OPS-002 Part 2: the manual-action adapters', () => {
  test('each kind calls its own command once, in its own transaction, with the operation id', async () => {
    const o = owners();
    const ports = createManualActionPorts(o.value);
    expect(Object.keys(ports).sort()).toEqual([
      'CREDENTIAL_REJECT',
      'CREDENTIAL_VERIFY',
      'DISPATCH_ASSIGN',
      'DISPATCH_TAKEOVER',
      'REJECTION_PATH_CONFIRM',
      'WORK_ORDER_STAFF_CLOSE',
    ]);
    const applied = {
      result: 'APPLIED',
      outcomeCode: 'APPLIED',
      executionOperationId: 'op-1',
    };
    for (const kind of Object.keys(ports)) {
      expect(await ports[kind]?.(call(kind))).toEqual(applied);
    }
    expect(o.transactions()).toBe(6);
    const actor = { type: 'user', userId: 'user-1' };
    expect(o.seen).toEqual([
      {
        command: 'takeOverServiceRequest',
        tx: TX,
        input: {
          actor,
          operationId: 'op-1',
          requestId: 'target-1',
          expectedVersion: 7,
          reasonCode: 'REASON_1',
          alsoDecidedBy: ['user-2', 'user-3'],
        },
      },
      {
        command: 'confirmRejectionPath',
        tx: TX,
        input: {
          actor,
          operationId: 'op-1',
          workOrderId: 'target-1',
          alsoDecidedBy: ['user-2', 'user-3'],
        },
      },
      {
        command: 'closeWorkOrderAfterAssignmentEnded',
        tx: TX,
        input: {
          actor,
          operationId: 'op-1',
          workOrderId: 'target-1',
          reasonCode: 'REASON_1',
          alsoDecidedBy: ['user-2', 'user-3'],
        },
      },
      // FIX-OPS-006 D-3, D-4: exactly the recorded input, nothing read again
      {
        command: 'assignTechnician',
        tx: TX,
        input: {
          actor,
          operationId: 'op-1',
          requestId: 'target-1',
          assigneeTechnicianId: TECHNICIAN,
          alsoDecidedBy: ['user-2', 'user-3'],
        },
      },
      {
        command: 'verifyCredential',
        tx: TX,
        input: {
          actor,
          operationId: 'op-1',
          credentialId: 'target-1',
          body: { expected_version: 4 },
          alsoDecidedBy: ['user-2', 'user-3'],
        },
      },
      {
        command: 'rejectCredential',
        tx: TX,
        input: {
          actor,
          operationId: 'op-1',
          credentialId: 'target-1',
          body: { expected_version: 4, reason_code: 'REASON_1' },
          alsoDecidedBy: ['user-2', 'user-3'],
        },
      },
    ]);
  });

  test("FIX-OPS-006 D-7: a call whose recorded input lacks the kind's field makes no owning call and is unresolved", async () => {
    for (const kind of ['DISPATCH_ASSIGN', 'CREDENTIAL_VERIFY', 'CREDENTIAL_REJECT']) {
      const o = owners();
      const ports = createManualActionPorts(o.value);
      await expect(ports[kind]?.(call(kind, {}))).rejects.toBeInstanceOf(TypeError);
      await expect(
        ports[kind]?.(call(kind, { assignee_technician_id: 9, credential_version: '4' })),
      ).rejects.toBeInstanceOf(TypeError);
      expect(o.seen).toEqual([]);
    }
  });

  test('FIX-OPS-006 D-4: a credential that changed since the proposal is the owning refusal, never a re-read', async () => {
    const ports = createManualActionPorts(
      owners(() => {
        throw new AppError(REFUSED_409);
      }).value,
    );
    for (const kind of ['CREDENTIAL_VERIFY', 'CREDENTIAL_REJECT', 'DISPATCH_ASSIGN']) {
      expect(await ports[kind]?.(call(kind))).toEqual({
        result: 'REFUSED',
        outcomeCode: 'TEST_OWNING_CONFLICT',
        executionOperationId: 'op-1',
      });
    }
  });

  test('a non-retryable 4xx is REFUSED with the owning code', async () => {
    const ports = createManualActionPorts(
      owners(() => {
        throw new AppError(REFUSED_409);
      }).value,
    );
    expect(await ports.WORK_ORDER_STAFF_CLOSE?.(call('WORK_ORDER_STAFF_CLOSE'))).toEqual({
      result: 'REFUSED',
      outcomeCode: 'TEST_OWNING_CONFLICT',
      executionOperationId: 'op-1',
    });
  });

  test('a retryable error, a 5xx or a non-AppError is rethrown (unresolved), never an answer', async () => {
    for (const thrown of [
      new AppError(RETRYABLE_409),
      new AppError(UNAVAILABLE_503),
      new Error('boom'),
    ]) {
      const ports = createManualActionPorts(
        owners(() => {
          throw thrown;
        }).value,
      );
      await expect(ports.REJECTION_PATH_CONFIRM?.(call('REJECTION_PATH_CONFIRM'))).rejects.toBe(
        thrown,
      );
    }
  });
});
