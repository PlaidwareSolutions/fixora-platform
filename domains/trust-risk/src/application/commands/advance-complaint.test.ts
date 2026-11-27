import { VERSION_CONFLICT, type Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import type { ComplaintAggregate, ComplaintTransition } from '../../domain/aggregates/complaint.js';
import type { ComplaintRepository } from '../../domain/aggregates/complaint-repository.js';
import {
  COMPLAINT_NOT_FOUND,
  COMPLAINT_TRANSITION_INVALID,
  RISK_WRITE_REJECTED,
} from '../../domain/errors/risk-errors.js';
import {
  COMPLAINT_STEPS,
  type ComplaintOperation,
  type ComplaintStatus,
} from '../../domain/state-machines/complaint-state-machine.js';
import { createAdvanceComplaint } from './advance-complaint.js';
import { observed } from './operations.test-support.js';

/*
 * FIX-RISK-008 decision D-8 over a stub repository (review MINOR-2 and NOTE-2): the step rules of
 * the five complaint commands without a database. An operation id stored for another complaint,
 * another step or another person is RISK_WRITE_REJECTED and nothing is loaded; an unknown complaint
 * is COMPLAINT_NOT_FOUND; a stale version is VERSION_CONFLICT with the current version; a step from
 * any state but its own source is COMPLAINT_TRANSITION_INVALID; none of these advances, audits or
 * appends. COMPLAINT_RESOLVED is appended by the resolution only, exactly once.
 */

const AT = new Date('2026-11-27T15:00:00.000Z');
const COMPLAINT = '8a1b2c3d-4e5f-4a6b-8c9d-000000080201';
const OTHER = '8a1b2c3d-4e5f-4a6b-8c9d-000000080299';
const STAFF = '3f2a1b0c-9d8e-4f7a-8b6c-000000080301';
const SOMEONE_ELSE = '3f2a1b0c-9d8e-4f7a-8b6c-000000080399';
const OPERATION = '0f6a9a3e-6c2b-4f0e-9b1a-000000080001';
const TX = Object.freeze({}) as Transaction;

function complaint(status: ComplaintStatus, version: number): ComplaintAggregate {
  return Object.freeze({
    id: COMPLAINT,
    workOrderId: '5e7d1c2b-3a4f-4b6c-9d8e-000000080101',
    serviceRequestId: '5e7d1c2b-3a4f-4b6c-9d8e-000000080102',
    subjectKind: 'TECHNICIAN' as const,
    categoryCode: 'TEST_CATEGORY_A',
    categoryPolicyVersionId: '9b8a7c6d-5e4f-4a3b-8c2d-000000080401',
    status,
    openedBy: Object.freeze({ type: 'user' as const, id: STAFF }),
    operationId: '0f6a9a3e-6c2b-4f0e-9b1a-000000080000',
    version,
    createdAt: AT,
    updatedAt: AT,
  });
}

function transition(change: Partial<ComplaintTransition> = {}): ComplaintTransition {
  return Object.freeze({
    id: '1a1a1a1a-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
    complaintId: COMPLAINT,
    fromStatus: 'OPEN' as const,
    toStatus: 'TRIAGED' as const,
    actor: Object.freeze({ type: 'user' as const, id: STAFF }),
    operationId: OPERATION,
    createdAt: AT,
    ...change,
  });
}

/** A repository whose calls are counted; `loaded` is the row under the lock, `stored` a prior step. */
function stub(loaded: ComplaintAggregate | undefined, stored?: ComplaintTransition) {
  const calls: string[] = [];
  const repository: ComplaintRepository = {
    open: () => Promise.reject(new Error('open must not be reached')),
    findByOperation: () => Promise.reject(new Error('findByOperation must not be reached')),
    findTransitionByOperation: () => {
      calls.push('findTransitionByOperation');
      return Promise.resolve(stored);
    },
    load: () => {
      calls.push('load');
      return Promise.resolve(loaded);
    },
    loadForUpdate: () => {
      calls.push('loadForUpdate');
      return Promise.resolve(loaded);
    },
    advance: (_tx, input) => {
      calls.push('advance');
      const moved = complaint(input.to, input.expectedVersion + 1);
      return Promise.resolve({
        complaint: moved,
        transition: transition({
          fromStatus: input.from,
          toStatus: input.to,
          actor: input.actor,
          operationId: input.operationId,
        }),
      });
    },
    listByWorkOrder: () => Promise.reject(new Error('listByWorkOrder must not be reached')),
  };
  return { repository, calls };
}

function command(operation: ComplaintOperation, repository: ComplaintRepository) {
  const audits: unknown[] = [];
  const appended: OutboxEventInput[] = [];
  const outbox = {
    append: (_tx: Transaction, event: OutboxEventInput) => {
      appended.push(event);
      return Promise.resolve();
    },
  } as unknown as Outbox;
  const seen = observed();
  const handle = createAdvanceComplaint(operation, {
    logger: seen.logger,
    telemetry: seen.telemetry,
    clock: () => AT,
    audit: (_tx, input) => {
      audits.push(input);
      return Promise.resolve();
    },
    outbox,
    complaints: repository,
    versionLabel: () => Promise.resolve('v1'),
  });
  return { handle, audits, appended };
}

const input = (change: Record<string, unknown> = {}) => ({
  complaintId: COMPLAINT,
  expectedVersion: 1,
  operationId: OPERATION,
  actor: { type: 'user', id: STAFF },
  ...change,
});

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isAppError(error)) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('FIX-RISK-008 the complaint steps over a stub repository', () => {
  test.each(COMPLAINT_STEPS.map((step) => [step.operation, step.from, step.to] as const))(
    '%s from its source moves one step, audits once, and appends COMPLAINT_RESOLVED only on resolve',
    async (operation, from, to) => {
      const { repository, calls } = stub(complaint(from, 3));
      const { handle, audits, appended } = command(operation, repository);
      const result = await handle.handle(TX, input({ expectedVersion: 3 }));
      expect(result).toMatchObject({ replayed: false, complaint: { status: to, version: 4 } });
      expect(calls).toEqual(['findTransitionByOperation', 'loadForUpdate', 'advance']);
      expect(audits).toHaveLength(1);
      expect(appended.map((event) => event.event_type)).toEqual(
        to === 'RESOLVED' ? ['fixora.trust_risk.complaint_resolved'] : [],
      );
    },
  );

  test.each(
    COMPLAINT_STEPS.flatMap((step) =>
      (['OPEN', 'TRIAGED', 'INVESTIGATING', 'RESOLUTION_PENDING', 'RESOLVED', 'CLOSED'] as const)
        .filter((status) => status !== step.from)
        .map((status) => [step.operation, status] as const),
    ),
  )(
    '%s from %s is COMPLAINT_TRANSITION_INVALID and nothing is written',
    async (operation, from) => {
      const { repository, calls } = stub(complaint(from, 2));
      const { handle, audits, appended } = command(operation, repository);
      const error = await refusal(handle.handle(TX, input({ expectedVersion: 2 })));
      expect(error.code).toBe(COMPLAINT_TRANSITION_INVALID.code);
      expect(error.details).toEqual({ from, operation });
      expect(calls).not.toContain('advance');
      expect([audits, appended]).toEqual([[], []]);
    },
  );

  test('a stale expected version is VERSION_CONFLICT with the current version, checked before the state', async () => {
    // the row is in another state too: the version answers first
    const { repository, calls } = stub(complaint('INVESTIGATING', 5));
    const { handle, audits, appended } = command('triage', repository);
    const error = await refusal(handle.handle(TX, input({ expectedVersion: 1 })));
    expect(error.code).toBe(VERSION_CONFLICT.code);
    expect(error.details).toEqual({ current_version: 5 });
    expect(calls).toEqual(['findTransitionByOperation', 'loadForUpdate']);
    expect([audits, appended]).toEqual([[], []]);
  });

  test('an unknown complaint is COMPLAINT_NOT_FOUND and nothing is written', async () => {
    const { repository, calls } = stub(undefined);
    const { handle, audits, appended } = command('triage', repository);
    expect((await refusal(handle.handle(TX, input()))).code).toBe(COMPLAINT_NOT_FOUND.code);
    expect(calls).toEqual(['findTransitionByOperation', 'loadForUpdate']);
    expect([audits, appended]).toEqual([[], []]);
  });

  test.each([
    ['another complaint', transition({ complaintId: OTHER })],
    ['another step', transition({ fromStatus: 'TRIAGED', toStatus: 'INVESTIGATING' })],
    ['another person (review NOTE-2)', transition({ actor: { type: 'user', id: SOMEONE_ELSE } })],
  ])(
    'an operation id stored for %s is RISK_WRITE_REJECTED and nothing is loaded',
    async (_label, stored) => {
      const { repository, calls } = stub(complaint('OPEN', 1), stored);
      const { handle, audits, appended } = command('triage', repository);
      expect((await refusal(handle.handle(TX, input()))).code).toBe(RISK_WRITE_REJECTED.code);
      expect(calls).toEqual(['findTransitionByOperation']);
      expect([audits, appended]).toEqual([[], []]);
    },
  );

  test('the same step by the same person is a replay: the complaint as it is now, nothing written', async () => {
    const { repository, calls } = stub(complaint('INVESTIGATING', 3), transition());
    const { handle, audits, appended } = command('triage', repository);
    const result = await handle.handle(TX, input());
    expect(result).toMatchObject({ replayed: true, complaint: { status: 'INVESTIGATING' } });
    expect(calls).toEqual(['findTransitionByOperation', 'load']);
    expect([audits, appended]).toEqual([[], []]);
  });

  test('a resolution replayed appends nothing more: COMPLAINT_RESOLVED exactly once', async () => {
    const { repository } = stub(complaint('RESOLUTION_PENDING', 4));
    const { handle, appended } = command('resolve', repository);
    await handle.handle(TX, input({ expectedVersion: 4 }));
    expect(appended).toHaveLength(1);
    const replay = stub(
      complaint('RESOLVED', 5),
      transition({ fromStatus: 'RESOLUTION_PENDING', toStatus: 'RESOLVED' }),
    );
    const again = command('resolve', replay.repository);
    await again.handle.handle(TX, input({ expectedVersion: 4 }));
    expect(again.appended).toEqual([]);
  });
});
