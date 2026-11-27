import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import type { Outbox } from '@fixora/platform-outbox';
import { POLICY_UNRESOLVED, unresolved } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import type { ComplaintAggregate } from '../../domain/aggregates/complaint.js';
import type { ComplaintRepository } from '../../domain/aggregates/complaint-repository.js';
import {
  COMPLAINT_CATEGORIES_NOT_APPROVED,
  COMPLAINT_CATEGORY_NOT_LISTED,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_INPUT_SOURCE_UNAVAILABLE,
  RISK_WRITE_REJECTED,
} from '../../domain/errors/risk-errors.js';
import { COMPLAINT_CATEGORIES_POLICY_NAME } from '../../policies/complaint-categories.js';
import { createAdvanceComplaint } from './advance-complaint.js';
import { type CategoryListReads, createOpenComplaint, readCategoryList } from './open-complaint.js';
import { observed } from './operations.test-support.js';
import { readComplaintQuery, readComplaintStep, readOpenComplaint } from './request-bodies.js';

/*
 * FIX-RISK-008 decisions D-4, D-7 and D-8 over stubs (the FIX-RISK-007 review lessons from the
 * start): every refusing branch of the category list read; the open and step commands refuse a
 * system actor before any read, look a replay up by operation id before the list is read, and never
 * write, audit or append on a refusal. The database paths are `complaint-commands.integration.test.ts`.
 */

const AT = new Date('2026-11-27T15:00:00.000Z');
const VERSION_ID = '9b8a7c6d-5e4f-4a3b-8c2d-000000080401';
const WORK_ORDER = '5e7d1c2b-3a4f-4b6c-9d8e-000000080101';
const SERVICE_REQUEST = '5e7d1c2b-3a4f-4b6c-9d8e-000000080102';
const STAFF = '3f2a1b0c-9d8e-4f7a-8b6c-000000080301';
const OPERATION = '0f6a9a3e-6c2b-4f0e-9b1a-000000080001';
const COMPLAINT = '8a1b2c3d-4e5f-4a6b-8c9d-000000080201';
const TX = Object.freeze({}) as Transaction;

function version(values: Record<string, unknown>, policy = COMPLAINT_CATEGORIES_POLICY_NAME) {
  return { policy, version: 'v3', values };
}

function reads(
  active: () => Promise<unknown>,
  versionIdOf: (label: string) => Promise<string | undefined> = () => Promise.resolve(VERSION_ID),
): CategoryListReads & { readonly lookups: string[]; readonly actives: Date[] } {
  const lookups: string[] = [];
  const actives: Date[] = [];
  return {
    lookups,
    actives,
    activeVersion: (at) => {
      actives.push(at);
      return active();
    },
    versionIdOf: (label) => {
      lookups.push(label);
      return versionIdOf(label);
    },
  };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('FIX-RISK-008 readCategoryList: the approved list in force, or a refusal', () => {
  test('an approved list answers its codes, the version row id and its label', async () => {
    const stub = reads(() => Promise.resolve(version({ categoryCodes: ['TEST_CATEGORY_A'] })));
    expect(await readCategoryList(stub, AT)).toEqual({
      codes: ['TEST_CATEGORY_A'],
      policyVersionId: VERSION_ID,
      label: 'v3',
    });
    expect(stub.lookups).toEqual(['v3']);
    expect(stub.actives).toEqual([AT]);
  });

  test.each([
    ['no ACTIVE version', () => Promise.resolve(undefined)],
    [
      'an ambiguity of resolution (POLICY_UNRESOLVED)',
      () => Promise.reject(new AppError(POLICY_UNRESOLVED)),
    ],
    [
      'a governed placeholder',
      () => Promise.resolve(version({ categoryCodes: unresolved('OD-W6-15') })),
    ],
    [
      'a value that is not a list',
      () => Promise.resolve(version({ categoryCodes: 'TEST_CATEGORY_A' })),
    ],
    ['a list holding a non-string', () => Promise.resolve(version({ categoryCodes: ['A', 7] }))],
    ['an empty list', () => Promise.resolve(version({ categoryCodes: [] }))],
    ['a malformed entry', () => Promise.resolve(version({ categoryCodes: ['lower_case'] }))],
    [
      'a version of another policy',
      () => Promise.resolve(version({ categoryCodes: ['A'] }, 'trust-risk.incident-reasons')),
    ],
    ['a version with an undeclared parameter', () => Promise.resolve(version({ other: ['A'] }))],
  ])('%s is COMPLAINT_CATEGORIES_NOT_APPROVED and no row is looked up', async (_label, active) => {
    const stub = reads(active);
    expect(await codeOf(readCategoryList(stub, AT))).toBe(COMPLAINT_CATEGORIES_NOT_APPROVED.code);
    expect(stub.lookups).toEqual([]);
  });

  test('a version row that cannot be found is COMPLAINT_CATEGORIES_NOT_APPROVED', async () => {
    const stub = reads(
      () => Promise.resolve(version({ categoryCodes: ['TEST_CATEGORY_A'] })),
      () => Promise.resolve(undefined),
    );
    expect(await codeOf(readCategoryList(stub, AT))).toBe(COMPLAINT_CATEGORIES_NOT_APPROVED.code);
  });

  test('any other failed read is the retryable RISK_INPUT_SOURCE_UNAVAILABLE, never a list', async () => {
    const stub = reads(() => Promise.reject(new Error('database down')));
    const error = await readCategoryList(stub, AT).catch((caught: unknown) => caught);
    expect(isAppError(error) && error.code).toBe(RISK_INPUT_SOURCE_UNAVAILABLE.code);
    expect(isAppError(error) && error.details).toEqual({ source: 'category-list' });
    expect(isAppError(error) && error.retryable).toBe(true);
  });
});

/** A complaint repository whose every call is counted; `stored` answers `findByOperation`. */
function stubRepository(stored?: ComplaintAggregate) {
  const calls: string[] = [];
  const fail = (name: string) => () => {
    calls.push(name);
    return Promise.reject(new Error(`${name} must not be reached`));
  };
  const repository: ComplaintRepository = {
    open: fail('open'),
    findByOperation: () => {
      calls.push('findByOperation');
      return Promise.resolve(stored);
    },
    findTransitionByOperation: () => {
      calls.push('findTransitionByOperation');
      return Promise.resolve(undefined);
    },
    load: fail('load'),
    loadForUpdate: fail('loadForUpdate'),
    advance: fail('advance'),
    listByWorkOrder: fail('listByWorkOrder'),
  };
  return { repository, calls };
}

function recordingOutbox() {
  const appended: unknown[] = [];
  const outbox = {
    append: (_tx: Transaction, event: unknown) => {
      appended.push(event);
      return Promise.resolve();
    },
  } as unknown as Outbox;
  return { outbox, appended };
}

function storedComplaint(overrides: Partial<ComplaintAggregate> = {}): ComplaintAggregate {
  return {
    id: COMPLAINT,
    workOrderId: WORK_ORDER,
    serviceRequestId: SERVICE_REQUEST,
    subjectKind: 'TECHNICIAN',
    categoryCode: 'TEST_CATEGORY_A',
    categoryPolicyVersionId: VERSION_ID,
    status: 'OPEN',
    openedBy: { type: 'user', id: STAFF },
    operationId: OPERATION,
    version: 1,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

function openCommand(
  repository: ComplaintRepository,
  categoryReads: CategoryListReads,
  audits: unknown[],
  outbox: Outbox,
) {
  const seen = observed();
  return createOpenComplaint({
    logger: seen.logger,
    telemetry: seen.telemetry,
    clock: () => AT,
    audit: (_tx, input) => {
      audits.push(input);
      return Promise.resolve();
    },
    outbox,
    complaints: repository,
    categoryReads: () => categoryReads,
  });
}

const OPEN_INPUT = {
  workOrderId: WORK_ORDER,
  serviceRequestId: SERVICE_REQUEST,
  subjectKind: 'TECHNICIAN',
  categoryCode: 'TEST_CATEGORY_A',
  operationId: OPERATION,
  actor: { type: 'user', id: STAFF },
};

describe('FIX-RISK-008 OpenComplaint over stubs', () => {
  test.each([
    ['a system actor', { type: 'system', id: STAFF }],
    ['an actor without an id', { type: 'user' }],
    ['no actor', undefined],
  ])('%s is RISK_ACTOR_NOT_PERMITTED before any read or write', async (_label, actor) => {
    const { repository, calls } = stubRepository();
    const list = reads(() => Promise.resolve(version({ categoryCodes: ['TEST_CATEGORY_A'] })));
    const audits: unknown[] = [];
    const { outbox, appended } = recordingOutbox();
    const command = openCommand(repository, list, audits, outbox);
    expect(await codeOf(command.handle(TX, { ...OPEN_INPUT, actor }))).toBe(
      RISK_ACTOR_NOT_PERMITTED.code,
    );
    expect(calls).toEqual([]);
    expect(list.actives).toEqual([]);
    expect(audits).toEqual([]);
    expect(appended).toEqual([]);
  });

  test('an operation id stored for another complaint is RISK_WRITE_REJECTED before the list is read', async () => {
    const { repository, calls } = stubRepository(storedComplaint({ categoryCode: 'OTHER' }));
    const list = reads(() => Promise.resolve(version({ categoryCodes: ['TEST_CATEGORY_A'] })));
    const audits: unknown[] = [];
    const { outbox, appended } = recordingOutbox();
    const command = openCommand(repository, list, audits, outbox);
    expect(await codeOf(command.handle(TX, OPEN_INPUT))).toBe(RISK_WRITE_REJECTED.code);
    expect(calls).toEqual(['findByOperation']);
    expect(list.actives).toEqual([]);
    expect(audits).toEqual([]);
    expect(appended).toEqual([]);
  });

  test('no approved list refuses the open after the replay lookup, and nothing is written', async () => {
    const { repository, calls } = stubRepository();
    const list = reads(() => Promise.resolve(undefined));
    const audits: unknown[] = [];
    const { outbox, appended } = recordingOutbox();
    const command = openCommand(repository, list, audits, outbox);
    expect(await codeOf(command.handle(TX, OPEN_INPUT))).toBe(
      COMPLAINT_CATEGORIES_NOT_APPROVED.code,
    );
    expect(calls).toEqual(['findByOperation']);
    expect(list.actives).toEqual([AT]);
    expect(audits).toEqual([]);
    expect(appended).toEqual([]);
  });

  test('a code outside the list is COMPLAINT_CATEGORY_NOT_LISTED naming the version, nothing written', async () => {
    const { repository, calls } = stubRepository();
    const list = reads(() => Promise.resolve(version({ categoryCodes: ['TEST_CATEGORY_B'] })));
    const audits: unknown[] = [];
    const { outbox, appended } = recordingOutbox();
    const command = openCommand(repository, list, audits, outbox);
    const error = await command.handle(TX, OPEN_INPUT).catch((caught: unknown) => caught);
    expect(isAppError(error) && error.code).toBe(COMPLAINT_CATEGORY_NOT_LISTED.code);
    expect(isAppError(error) && error.details).toEqual({ policy_version: 'v3' });
    expect(calls).toEqual(['findByOperation']);
    expect(audits).toEqual([]);
    expect(appended).toEqual([]);
  });
});

describe('FIX-RISK-008 the complaint steps over stubs', () => {
  test.each(['triage', 'investigate', 'propose-resolution', 'resolve', 'close'] as const)(
    '%s refuses a system actor before any read or write',
    async (operation) => {
      const { repository, calls } = stubRepository();
      const { outbox, appended } = recordingOutbox();
      const audits: unknown[] = [];
      const seen = observed();
      const command = createAdvanceComplaint(operation, {
        logger: seen.logger,
        telemetry: seen.telemetry,
        clock: () => AT,
        audit: (_tx, input) => {
          audits.push(input);
          return Promise.resolve();
        },
        outbox,
        complaints: repository,
      });
      expect(
        await codeOf(
          command.handle(TX, {
            complaintId: COMPLAINT,
            expectedVersion: 1,
            operationId: OPERATION,
            actor: { type: 'system', id: STAFF },
          }),
        ),
      ).toBe(RISK_ACTOR_NOT_PERMITTED.code);
      expect(calls).toEqual([]);
      expect(audits).toEqual([]);
      expect(appended).toEqual([]);
    },
  );
});

describe('FIX-RISK-008 the complaint request readers', () => {
  test('the open body: every field required and checked, values never echoed', () => {
    expect(
      readOpenComplaint({
        work_order_id: WORK_ORDER.toUpperCase(),
        subject_kind: 'CONTRACTOR',
        category_code: 'TEST_CATEGORY_A',
      }),
    ).toEqual({
      workOrderId: WORK_ORDER,
      subjectKind: 'CONTRACTOR',
      categoryCode: 'TEST_CATEGORY_A',
    });
    const fields = (body: unknown) => {
      try {
        readOpenComplaint(body);
      } catch (error) {
        return isAppError(error) ? error.details : error;
      }
      return undefined;
    };
    expect(fields(undefined)).toEqual({ fields: ['body'] });
    expect(fields({ work_order_id: WORK_ORDER, subject_kind: 'X', category_code: 'a b' })).toEqual({
      fields: ['category_code', 'subject_kind'],
    });
    expect(
      fields({
        work_order_id: WORK_ORDER,
        subject_kind: 'WORK_ORDER',
        category_code: 'A',
        description: 'free text',
      }),
    ).toEqual({ fields: ['body'] });
  });

  test('a step body holds the expected version only; the list query names exactly one work order', () => {
    expect(() => {
      readComplaintStep(undefined);
    }).not.toThrow();
    expect(() => {
      readComplaintStep({ expected_version: 3 });
    }).not.toThrow();
    expect(() => {
      readComplaintStep({ severity: 'HIGH' });
    }).toThrow(AppError);
    expect(readComplaintQuery(new URLSearchParams({ work_order_id: WORK_ORDER }))).toBe(WORK_ORDER);
    expect(() => readComplaintQuery(new URLSearchParams())).toThrow(AppError);
    expect(() => readComplaintQuery(new URLSearchParams({ work_order_id: 'x' }))).toThrow(AppError);
  });
});
