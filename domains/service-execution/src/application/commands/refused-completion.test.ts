import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import type { RefusedCompletion } from '../../domain/aggregates/exception-records.js';
import {
  SERVICE_COMPLETION_CONDITIONS_NOT_MET,
  SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED,
} from '../../domain/errors/service-rule-errors.js';
import {
  completionUnconfigured,
  recordingRefusedCompletion,
  withRefusalAttempt,
} from './refused-completion.js';
import type { ServiceRuntime } from './runtime.js';

/**
 * FIX-SVC-007 D-4 to D-7 over stubs: which refusals are recorded, with which basis and id, in a
 * transaction of the composed database; that the refusal is rethrown as the same error; and that a
 * record that cannot be written is logged and changes nothing.
 */
const WORK_ORDER = {
  id: '00000000-0000-4000-8000-00000000d001',
  serviceRequestId: '00000000-0000-4000-8000-00000000d002',
  technicianId: '00000000-0000-4000-8000-00000000d003',
  version: 7,
};
const ACTOR = '00000000-0000-4000-8000-00000000d004';
const DECISION = '00000000-0000-4000-8000-00000000d005';
const AT = new Date('2026-11-28T10:00:00Z');

function harness() {
  const written: RefusedCompletion[] = [];
  const logged: { message: string; fields: unknown }[] = [];
  const runtime = {
    exceptions: {
      recordRefusedCompletion: (_tx: unknown, record: RefusedCompletion) => {
        written.push(record);
        return Promise.resolve({ recorded: true });
      },
    },
    logger: { error: (message: string, fields: unknown) => logged.push({ message, fields }) },
    clock: () => AT,
  } as unknown as ServiceRuntime;
  let transactions = 0;
  const database = {
    transaction: <T>(work: (tx: never) => Promise<T>) => {
      transactions += 1;
      return work({} as never);
    },
  };
  return { written, logged, runtime, database, transactions: () => transactions };
}

const attempt = { workOrder: WORK_ORDER, actorUserId: ACTOR, attemptedAt: AT };

async function refusalOf(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error('expected a refusal');
}

describe('FIX-SVC-007: recording a completion refused for unconfigured conditions', () => {
  test('each gate basis is recorded once, in a transaction of its own, and the SAME error is rethrown unchanged', async () => {
    for (const basis of [
      'POLICY_NOT_COMPOSED',
      'NO_ACTIVE_VERSION',
      'POLICY_OUTCOME_NOT_DECIDED',
      'DENY_WITHOUT_SHORTFALL',
    ] as const) {
      const h = harness();
      const decision = basis === 'POLICY_OUTCOME_NOT_DECIDED' ? DECISION : null;
      const error = withRefusalAttempt(completionUnconfigured(basis, decision), {
        ...attempt,
        allowedDecisionId: null,
      });
      const thrown = await refusalOf(() =>
        recordingRefusedCompletion(h.runtime, h.database, { attemptKey: 'k' }, () =>
          Promise.reject(error as Error),
        ),
      );
      expect(thrown).toBe(error);
      expect(thrown).toMatchObject({
        code: SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED.code,
        details: { ops_review: true },
      });
      // nothing server-side reaches the client's error body
      expect(JSON.stringify((thrown as AppError).details)).not.toContain(basis);
      expect(h.transactions()).toBe(1);
      expect(h.written).toEqual([
        expect.objectContaining({
          workOrderId: WORK_ORDER.id,
          serviceRequestId: WORK_ORDER.serviceRequestId,
          technicianId: WORK_ORDER.technicianId,
          workOrderVersion: 7,
          refusalCode: SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED.code,
          basis,
          policyDecisionId: decision,
          attemptedAt: AT,
          recordedAt: AT,
        }),
      ]);
    }
  });

  test("the domain rule's own unmarked refusal over decided values is CONDITIONS_INVALID with the decision that allowed", async () => {
    const h = harness();
    const error = withRefusalAttempt(
      new AppError(SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED, { details: { ops_review: true } }),
      { ...attempt, allowedDecisionId: DECISION },
    );
    await refusalOf(() =>
      recordingRefusedCompletion(h.runtime, h.database, { attemptKey: 'k' }, () =>
        Promise.reject(error as Error),
      ),
    );
    expect(h.written).toEqual([
      expect.objectContaining({ basis: 'CONDITIONS_INVALID', policyDecisionId: DECISION }),
    ]);
  });

  test('the id is derived from the actor, the work order and the attempt key: the same key the same id, another key another; without a key the operation id', async () => {
    const ids = async (input: unknown) => {
      const h = harness();
      const error = withRefusalAttempt(completionUnconfigured('NO_ACTIVE_VERSION'), {
        ...attempt,
        allowedDecisionId: null,
      });
      await refusalOf(() =>
        recordingRefusedCompletion(h.runtime, h.database, input, () =>
          Promise.reject(error as Error),
        ),
      );
      return h.written[0]?.id;
    };
    const operationId = '00000000-0000-4000-8000-00000000d006';
    const a = await ids({ attemptKey: 'key-a', operationId });
    expect(
      await ids({ attemptKey: 'key-a', operationId: '00000000-0000-4000-8000-00000000d007' }),
    ).toBe(a);
    expect(await ids({ attemptKey: 'key-b', operationId })).not.toBe(a);
    const byOperation = await ids({ operationId });
    expect(byOperation).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(byOperation).not.toBe(a);
    expect(await ids({ operationId })).toBe(byOperation);
  });

  test('not recorded: a shortfall, a refusal without the attempt facts, a plain error, a success', async () => {
    const h = harness();
    const shortfall = withRefusalAttempt(new AppError(SERVICE_COMPLETION_CONDITIONS_NOT_MET), {
      ...attempt,
      allowedDecisionId: null,
    });
    const unattached = completionUnconfigured('NO_ACTIVE_VERSION');
    for (const error of [shortfall, unattached, new Error('boom')]) {
      expect(
        await refusalOf(() =>
          recordingRefusedCompletion(h.runtime, h.database, { attemptKey: 'k' }, () =>
            Promise.reject(error as Error),
          ),
        ),
      ).toBe(error);
    }
    expect(
      await recordingRefusedCompletion(h.runtime, h.database, {}, () => Promise.resolve('done')),
    ).toBe('done');
    expect(h.transactions()).toBe(0);
    expect(h.written).toEqual([]);
  });

  test('no database composed, or a write that fails: logged at error level for a person, and the refusal answers as before', async () => {
    for (const database of [
      undefined,
      { transaction: () => Promise.reject(new Error('pool exhausted')) },
    ]) {
      const h = harness();
      const error = withRefusalAttempt(completionUnconfigured('NO_ACTIVE_VERSION'), {
        ...attempt,
        allowedDecisionId: null,
      });
      expect(
        await refusalOf(() =>
          recordingRefusedCompletion(h.runtime, database, { attemptKey: 'k' }, () =>
            Promise.reject(error as Error),
          ),
        ),
      ).toBe(error);
      expect(h.written).toEqual([]);
      expect(h.logged).toEqual([
        {
          message: 'service refused completion not recorded',
          fields: expect.objectContaining({
            aggregate_id: WORK_ORDER.id,
            ops_review: true,
          }) as unknown,
        },
      ]);
    }
  });
});
