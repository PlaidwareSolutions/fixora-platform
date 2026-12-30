import { SYSTEM_ACTORS } from '@fixora/platform-events';
import { describe, expect, test } from 'vitest';

import type { RejectionPathChoice, ScopeChange, WorkOrder } from '../../domain/aggregates/model.js';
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
import type { AssignmentContext } from '../ports/fulfillment.js';
import {
  PROVISIONAL_CLOSE_REASONS,
  SERVICE_CLOSE_REASONS_PROVISIONAL,
  type ServiceCloseReasons,
} from '../ports/governed-configuration.js';
import {
  CLOSE_AFTER_ASSIGNMENT_ENDED,
  closeWorkOrderAfterAssignmentEndedCommand,
} from './ended-assignment-close.js';
import type { ServiceRuntime } from './runtime.js';

/**
 * OD-SVC-003-02 (plan D-4 to D-7; the FIX-RISK-007 review rule: the refusing branches over stubs):
 * the command over stubbed repositories and ports, so each refusal is proved in isolation, in the
 * command's order, with nothing written. The integration suite proves the same over PostgreSQL.
 */
const STAFF = '00000000-0000-4000-8000-00000000a001';
const TECH_USER = '00000000-0000-4000-8000-00000000a002';
const CREATOR = '00000000-0000-4000-8000-00000000a003';
const CONTRACTOR = '00000000-0000-4000-8000-00000000a004';
const OP = '00000000-0000-4000-8000-00000000a006';
const PROPERTY = '00000000-0000-4000-8000-00000000a007';
const OTHER_PROPERTY = '00000000-0000-4000-8000-00000000a008';
const REASONS: ServiceCloseReasons = {
  listName: 'test',
  listVersion: 'test-3',
  codes: ['TEST_REASON_A'],
};

const rejected: ScopeChange = Object.freeze({
  id: CHANGE_ID,
  workOrderId: WORK_ORDER_ID,
  baseScopeVersionId: '00000000-0000-4000-8000-000000000101',
  proposedScopeVersionId: '00000000-0000-4000-8000-000000000102',
  requestedByTechnicianId: TECH_ID,
  requestedAt: T0,
  status: 'REJECTED',
  statusChangedAt: T1,
  decidedByUserId: CREATOR,
  decidedAt: T1,
  version: 2,
  createdAt: T0,
  updatedAt: T1,
});
const choiceOf = (path: 'RESUME' | 'CANCEL'): RejectionPathChoice =>
  Object.freeze({
    id: '00000000-0000-4000-8000-000000000401',
    workOrderId: WORK_ORDER_ID,
    scopeChangeId: CHANGE_ID,
    choice: path,
    chosenByTechnicianId: TECH_ID,
    chosenAt: T1,
    confirmedByUserId: null,
    confirmedAt: null,
    createdAt: T1,
  });

interface Stage {
  workOrder: WorkOrder | undefined;
  earlier: string | undefined;
  choice: RejectionPathChoice | undefined;
  assignment: AssignmentContext | null | 'fail';
  owner: { userId: string | null; contractorId: string } | null | 'fail';
  creator: string | null;
  requestFails: boolean;
  /** What Supply's `isTechnicianOfContractor` answers for (owner's contractor, actor). */
  colleague: boolean | 'fail';
  reasons: ServiceCloseReasons | null | 'fail';
  /** OD-SVC-003-04 option D: the properties the actor may access (Customer & Identity). */
  access: readonly string[] | 'fail' | 'absent' | 'not-a-list';
  /** The companies the actor is a member of (Customer & Identity). */
  companies: readonly string[] | 'fail' | 'not-a-list';
}

function stage(overrides: Partial<Stage> = {}): Stage {
  return {
    workOrder: workOrder('CUSTOMER_REJECTED', { version: 4 }),
    earlier: undefined,
    choice: undefined,
    assignment: {
      assignmentId: ASSIGNMENT_ID,
      serviceRequestId: REQUEST_ID,
      technicianId: TECH_ID,
      assignedAt: T0,
      endedAt: T1,
      endReason: 'REQUEST_CANCELLED',
      serviceRequestState: 'CANCELLED',
      liveAppointment: null,
    },
    owner: { userId: TECH_USER, contractorId: CONTRACTOR },
    creator: CREATOR,
    requestFails: false,
    colleague: false,
    reasons: REASONS,
    access: [OTHER_PROPERTY],
    companies: [OTHER_PROPERTY],
    ...overrides,
  };
}

/** A runtime over the stage; `log` records every read and write in order. */
function runtimeOf(s: Stage) {
  const log: string[] = [];
  const answer = <T>(name: string, value: T | 'fail'): Promise<T> => {
    log.push(name);
    return value === 'fail' ? Promise.reject(new Error(`${name} down`)) : Promise.resolve(value);
  };
  const runtime = {
    workOrders: {
      loadWorkOrder: () => answer('load', s.workOrder),
      listScopeVersions: () => answer('versions', []),
      listScopeConfirmations: () => answer('confirmations', []),
      loadRejectionPathChoice: () => answer('choice', s.choice),
      saveWorkOrder: (_tx: unknown, change: { state: string; version: number }) => {
        log.push('WRITE save');
        return Promise.resolve({
          ...s.workOrder,
          state: change.state,
          version: change.version + 1,
        });
      },
    },
    scopeChanges: { listScopeChanges: () => answer('changes', [rejected]) },
    operations: {
      commandOf: () => answer('commandOf', s.earlier),
      recordOperation: () => {
        log.push('WRITE claim');
        return Promise.resolve({ recorded: true });
      },
    },
    fulfillment: {
      assignment: () => answer('assignment', s.assignment),
      request: () =>
        answer(
          'request',
          s.requestFails
            ? 'fail'
            : s.creator === null
              ? null
              : {
                  serviceRequestId: REQUEST_ID,
                  propertyId: PROPERTY,
                  requesterUserId: s.creator,
                },
        ),
    },
    technicians: {
      ownerOfTechnician: () => answer('owner', s.owner),
      // review MAJOR-1: the working-rows read is never the independence test
      techniciansOfUser: () => {
        log.push('WRONG techniciansOfUser');
        return Promise.resolve([]);
      },
      isTechnicianOfContractor: (contractorId: string, userId: string) => {
        log.push(`colleague ${contractorId} ${userId}`);
        return answer('colleague', s.colleague);
      },
    },
    closeReasons: { current: () => answer('reasons', s.reasons) },
    propertyAccess:
      s.access === 'absent'
        ? undefined
        : {
            propertyIdsOfUser: (userId: string) => {
              log.push(`access ${userId}`);
              return answer(
                'access',
                s.access === 'not-a-list' ? ({ propertyIds: [] } as never) : s.access,
              );
            },
            organizationIdsOfUser: (userId: string) => {
              log.push(`companies ${userId}`);
              return answer(
                'companies',
                s.companies === 'not-a-list' ? ({ organizationIds: [] } as never) : s.companies,
              );
            },
          },
    transitions: {
      record: () => {
        log.push('WRITE transition');
        return Promise.resolve();
      },
    },
    audit: (_tx: unknown, input: unknown) => {
      log.push(`WRITE audit ${JSON.stringify(input)}`);
      return Promise.resolve();
    },
    logger: {
      info: () => undefined,
      warn: (message: string, fields: unknown) => {
        log.push(`warn ${message} ${JSON.stringify(fields)}`);
      },
    },
    counter: { add: () => undefined },
    clock: () => T1,
    newId: () => OP,
    systemActors: SYSTEM_ACTORS,
  } as unknown as ServiceRuntime;
  return { runtime, log };
}

const TX = {} as never;
const input = (extra: Record<string, unknown> = {}) => ({
  actor: { type: 'user', userId: STAFF },
  operationId: OP,
  workOrderId: WORK_ORDER_ID,
  expectedVersion: 4,
  reasonCode: 'TEST_REASON_A',
  ...extra,
});

async function run(s: Stage, extra: Record<string, unknown> = {}) {
  const { runtime, log } = runtimeOf(s);
  try {
    const result = await closeWorkOrderAfterAssignmentEndedCommand(runtime, TX, input(extra));
    return { code: 'OK', result, log };
  } catch (error) {
    const e = error as { code?: string; details?: unknown };
    return {
      code: e.code ?? (error instanceof TypeError ? 'TypeError' : 'ERROR'),
      details: e.details,
      log,
    };
  }
}
const writes = (log: readonly string[]) => log.filter((entry) => entry.startsWith('WRITE'));

describe('CloseWorkOrderAfterAssignmentEnded over stubs', () => {
  test('the stranded work order closes: claim, save, transition, one audit row naming the reason', async () => {
    const { code, result, log } = await run(stage({ choice: choiceOf('RESUME') }));
    expect(code).toBe('OK');
    expect(result?.outcome).toBe('changed');
    expect((result?.data.work_order as { state: string }).state).toBe('CANCELLED');
    const w = writes(log);
    expect(w.slice(0, 3)).toEqual(['WRITE claim', 'WRITE save', 'WRITE transition']);
    expect(w).toHaveLength(4);
    const audit = JSON.parse(w[3]?.slice('WRITE audit '.length) ?? '{}') as Record<string, unknown>;
    expect(audit).toMatchObject({
      actor: { type: 'user', id: STAFF },
      action: 'work-order.ended-assignment.close',
      reason: 'TEST_REASON_A',
      resource: { type: 'work_order', id: WORK_ORDER_ID },
      before: { state: 'CUSTOMER_REJECTED', version: 4 },
      after: {
        state: 'CANCELLED',
        reason_list_name: 'test',
        reason_list_version: 'test-3',
        assignment_end_reason: 'REQUEST_CANCELLED',
        assignment_ended_at: T1.toISOString(),
        rejection_path_choice_id: choiceOf('RESUME').id,
      },
    });
    // every port read happens before the first write
    const firstWrite = log.findIndex((entry) => entry.startsWith('WRITE'));
    // the affiliation is asked for the technician row's OWN contractor and the person closing
    expect(log).toContain(`colleague ${CONTRACTOR} ${STAFF}`);
    expect(log).not.toContain('WRONG techniciansOfUser');
    // OD-SVC-003-04 option D: the household test reads the ACTOR's property access
    expect(log).toContain(`access ${STAFF}`);
    expect(log).toContain(`companies ${STAFF}`);
    for (const read of [
      'owner',
      'request',
      'access',
      'colleague',
      'companies',
      'assignment',
      'reasons',
    ]) {
      expect(log.indexOf(read), read).toBeGreaterThanOrEqual(0);
      expect(log.indexOf(read), read).toBeLessThan(firstWrite);
    }
  });

  test('the technician and the request of the job are read once, however many people are behind it', async () => {
    const others = ['00000000-0000-4000-8000-00000000d001', '00000000-0000-4000-8000-00000000d002'];
    const { code, log } = await run(stage(), { alsoDecidedBy: others });
    expect(code).toBe('OK');
    const times = (read: string) => log.filter((entry) => entry === read).length;
    expect([times('owner'), times('request')]).toEqual([1, 1]);
    expect([times('access'), times('companies'), times('colleague')]).toEqual([3, 3, 3]);
  });

  test('a request Fulfillment does not know refuses everybody: the log says so once, with the work order', async () => {
    const { code, log } = await run(stage({ creator: null }), {
      alsoDecidedBy: ['00000000-0000-4000-8000-00000000d001'],
    });
    expect(code).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    const warned = log.filter((entry) => entry.startsWith('warn '));
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain(WORK_ORDER_ID);
    // a person who is refused for a tie of their own is no such case
    expect((await run(stage({ creator: STAFF }))).log.join()).not.toContain('warn ');
  });

  test('never a system actor, nor a malformed one: the caller error, before any read', async () => {
    for (const actor of [
      { type: 'system', id: '00000000-0000-4000-8000-00000000a0aa' },
      { type: 'system', id: 'service-execution.technician-assigned' },
      { type: 'user', userId: 'not-a-uuid' },
      undefined,
    ]) {
      const { code, log } = await run(stage(), { actor });
      expect(code).toBe('TypeError');
      expect(log).toEqual([]);
    }
  });

  test('a stored operation of this command answers first: nothing re-checked, nothing written', async () => {
    // every other fact would refuse: the replay still answers the work order as it now is
    const { code, result, log } = await run(
      stage({
        earlier: CLOSE_AFTER_ASSIGNMENT_ENDED,
        owner: 'fail',
        assignment: 'fail',
        reasons: null,
      }),
      { reasonCode: 'nonsense', expectedVersion: 99 },
    );
    expect(code).toBe('OK');
    expect(result?.outcome).toBe('unchanged');
    expect(log).toEqual(['commandOf', 'load']);
  });

  test('the same operation id of another command is SERVICE_IDEMPOTENCY_MISMATCH, before the load', async () => {
    const { code, log } = await run(stage({ earlier: 'ConfirmRejectionPath' }));
    expect(code).toBe('SERVICE_IDEMPOTENCY_MISMATCH');
    expect(log).toEqual(['commandOf']);
  });

  test.each([
    ['an unknown work order', stage({ workOrder: undefined }), {}, 'SERVICE_WORK_ORDER_NOT_FOUND'],
    [
      'a reason that is not a code',
      stage(),
      { reasonCode: 'lower case' },
      'SERVICE_REQUEST_INVALID',
    ],
    ['no reason', stage(), { reasonCode: undefined }, 'SERVICE_REQUEST_INVALID'],
    [
      "the work order's own technician",
      stage({ owner: { userId: STAFF, contractorId: CONTRACTOR } }),
      {},
      'SERVICE_ACTOR_NOT_PERMITTED',
    ],
    [
      'a technician row Supply does not know',
      stage({ owner: null }),
      {},
      'SERVICE_ACTOR_NOT_PERMITTED',
    ],
    ["the request's creator", stage({ creator: STAFF }), {}, 'SERVICE_ACTOR_NOT_PERMITTED'],
    [
      'a request Fulfillment does not know',
      stage({ creator: null }),
      {},
      'SERVICE_ACTOR_NOT_PERMITTED',
    ],
    [
      "OD-SVC-003-04 option D: an owner or member of the request's household (may access its property)",
      stage({ access: [OTHER_PROPERTY, PROPERTY] }),
      {},
      'SERVICE_ACTOR_NOT_PERMITTED',
    ],
    [
      'Customer & Identity unreachable (property access)',
      stage({ access: 'fail' }),
      {},
      'SERVICE_PORT_UNAVAILABLE',
    ],
    [
      'no property-access port composed',
      stage({ access: 'absent' }),
      {},
      'SERVICE_PORT_UNAVAILABLE',
    ],
    [
      'a property-access answer that is not a list',
      stage({ access: 'not-a-list' }),
      {},
      'SERVICE_ACTOR_NOT_PERMITTED',
    ],
    [
      "a holder of a technician row at the technician's contractor (Supply's affiliation test)",
      stage({ colleague: true }),
      {},
      'SERVICE_ACTOR_NOT_PERMITTED',
    ],
    [
      "a member of the technician's company without a technician row (OD-SVC-003-04, 2026-12-30)",
      stage({ companies: [CONTRACTOR] }),
      {},
      'SERVICE_ACTOR_NOT_PERMITTED',
    ],
    [
      'Customer & Identity unreachable (companies)',
      stage({ companies: 'fail' }),
      {},
      'SERVICE_PORT_UNAVAILABLE',
    ],
    [
      'a companies answer that is not a list',
      stage({ companies: 'not-a-list' }),
      {},
      'SERVICE_ACTOR_NOT_PERMITTED',
    ],
    [
      'a known company tie, while the homes and the technician row cannot be read',
      stage({ companies: [CONTRACTOR], access: 'fail', colleague: 'fail' }),
      {},
      'SERVICE_ACTOR_NOT_PERMITTED',
    ],
    [
      "the request's creator, while Supply is unreachable",
      stage({ creator: STAFF, owner: 'fail' }),
      {},
      'SERVICE_ACTOR_NOT_PERMITTED',
    ],
    ['Supply unreachable (owner)', stage({ owner: 'fail' }), {}, 'SERVICE_PORT_UNAVAILABLE'],
    [
      'Fulfillment unreachable (request)',
      stage({ requestFails: true }),
      {},
      'SERVICE_PORT_UNAVAILABLE',
    ],
    [
      'an affiliation answer that is not a plain false',
      stage({ colleague: undefined as never }),
      {},
      'SERVICE_ACTOR_NOT_PERMITTED',
    ],
    [
      'Supply unreachable (affiliation)',
      stage({ colleague: 'fail' }),
      {},
      'SERVICE_PORT_UNAVAILABLE',
    ],
    ['a stale version', stage(), { expectedVersion: 3 }, 'VERSION_CONFLICT'],
    [
      'a completed work order (no close from COMPLETED on)',
      stage({ workOrder: workOrder('COMPLETED', { version: 4 }) }),
      {},
      'SERVICE_INVALID_STATE_TRANSITION',
    ],
    [
      'a work order already cancelled',
      stage({ workOrder: workOrder('CANCELLED', { version: 4 }) }),
      {},
      'SERVICE_INVALID_STATE_TRANSITION',
    ],
    ['an unknown assignment', stage({ assignment: null }), {}, 'SERVICE_ASSIGNMENT_NOT_FOUND'],
    [
      'Fulfillment unreachable (assignment)',
      stage({ assignment: 'fail' }),
      {},
      'SERVICE_PORT_UNAVAILABLE',
    ],
    [
      'a live assignment',
      stage({
        assignment: {
          assignmentId: ASSIGNMENT_ID,
          serviceRequestId: REQUEST_ID,
          technicianId: TECH_ID,
          assignedAt: T0,
          endedAt: null,
          endReason: null,
          serviceRequestState: 'SCHEDULED',
          liveAppointment: null,
        },
      }),
      {},
      'SERVICE_PRECONDITION_NOT_MET',
    ],
    [
      'a CANCEL awaiting confirmation',
      stage({ choice: choiceOf('CANCEL') }),
      {},
      'SERVICE_PRECONDITION_NOT_MET',
    ],
    [
      'no reason list configured',
      stage({ reasons: null }),
      {},
      'SERVICE_CLOSE_REASONS_UNCONFIGURED',
    ],
    [
      'a code not on the list',
      stage(),
      { reasonCode: 'TEST_REASON_Z' },
      'SERVICE_CLOSE_REASONS_UNCONFIGURED',
    ],
    ['the list unreadable', stage({ reasons: 'fail' }), {}, 'SERVICE_PORT_UNAVAILABLE'],
  ] as const)('%s is refused and nothing is written', async (_name, s, extra, expected) => {
    const { code, log } = await run(s, extra);
    expect(code).toBe(expected);
    expect(writes(log)).toEqual([]);
  });

  test('the refusals come in the command order: independence before the version, the version before the state, the state before the reasons', async () => {
    // all three wrong at once: the person is the technician, the version stale, the state wrong
    const first = await run(
      stage({
        owner: { userId: STAFF, contractorId: CONTRACTOR },
        workOrder: workOrder('COMPLETED', { version: 4 }),
        reasons: null,
      }),
      { expectedVersion: 3 },
    );
    expect(first.code).toBe('SERVICE_ACTOR_NOT_PERMITTED');
    const second = await run(
      stage({ workOrder: workOrder('COMPLETED', { version: 4 }), reasons: null }),
      { expectedVersion: 3 },
    );
    expect(second.code).toBe('VERSION_CONFLICT');
    const third = await run(
      stage({ workOrder: workOrder('COMPLETED', { version: 4 }), reasons: null }),
    );
    expect(third.code).toBe('SERVICE_INVALID_STATE_TRANSITION');
    expect(third.log).not.toContain('reasons');
  });

  test('OD-SVC-003-05 option A: a work order in progress, with a change pending or approved, or before the visit closes once the assignment ended', async () => {
    for (const state of [
      'IN_PROGRESS',
      'SCOPE_CHANGE_PENDING',
      'CUSTOMER_APPROVED',
      'SCHEDULED',
      'CREATED',
    ] as const) {
      const { code, result, log } = await run(
        stage({ workOrder: workOrder(state, { version: 4 }) }),
      );
      expect(code, state).toBe('OK');
      expect((result?.data.work_order as { state: string }).state, state).toBe('CANCELLED');
      const audit = JSON.parse(writes(log)[3]?.slice('WRITE audit '.length) ?? '{}') as {
        before: { state: string };
        after: { rejection_path_choice_id: unknown };
      };
      expect(audit.before.state, state).toBe(state);
      expect(audit.after.rejection_path_choice_id, state).toBeNull();
    }
  });

  test('OD-SVC-003-03 option D: the provisional list is exactly the five accepted reasons, labelled provisional', async () => {
    expect([...SERVICE_CLOSE_REASONS_PROVISIONAL]).toEqual([
      'HOMEOWNER_CANCELLED_MID_VISIT',
      'TECHNICIAN_COULD_NOT_CONTINUE',
      'DUPLICATE_WORK_ORDER',
      'OPENED_IN_ERROR',
      'OTHER',
    ]);
    const list = await PROVISIONAL_CLOSE_REASONS.current();
    expect(list?.listName).toBe('service.work-order-close-reasons');
    expect(list?.listVersion).toMatch(/^provisional-/);
    for (const code of SERVICE_CLOSE_REASONS_PROVISIONAL) {
      const { code: answer, log } = await run(stage({ reasons: list }), { reasonCode: code });
      expect(answer, code).toBe('OK');
      const audit = JSON.parse(writes(log)[3]?.slice('WRITE audit '.length) ?? '{}') as {
        reason: string;
        after: Record<string, unknown>;
      };
      expect(audit.reason).toBe(code);
      expect(audit.after.reason_list_version).toBe('provisional-2026-11-28');
    }
    // a code not on it, the old example codes included, is refused and nothing is written
    for (const code of [
      'TEST_REASON_A',
      'ASSIGNMENT_TAKEN_OVER',
      'HOMEOWNER_CANCELLED_DURING_VISIT',
    ]) {
      const refused = await run(stage({ reasons: list }), { reasonCode: code });
      expect(refused.code, code).toBe('SERVICE_CLOSE_REASONS_UNCONFIGURED');
      expect(writes(refused.log)).toEqual([]);
    }
  });

  test('the details name the precondition that refused', async () => {
    expect((await run(stage({ choice: choiceOf('CANCEL') }))).details).toEqual({
      precondition: 'REJECTION_PATH_AWAITING_CONFIRMATION',
    });
    expect((await run(stage({ reasons: null }))).details).toEqual({ ops_review: true });
  });
});
