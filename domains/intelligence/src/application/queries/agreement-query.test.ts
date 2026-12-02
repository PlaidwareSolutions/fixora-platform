import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import type { EvaluationAgreementCounts } from '../../domain/aggregates/model.js';
import type { IntelligenceRuntime } from '../commands/runtime.js';
import { getModelEvaluationAgreement } from './queries.js';

/**
 * FIX-INT-006 plan D-3 and the OD-W9-15 record, over a scripted repository: each figure of
 * `GetModelEvaluationAgreement` under the composed minimum group size, group by group in people,
 * and the remainder rule of the agreement. The rules themselves are pinned in `suppression.test.ts`.
 */
const SET = {
  modelVersionId: '0b0f6a52-7c7e-4f65-9d3f-5f3a1f2c9a01',
  promptVersionId: '0b0f6a52-7c7e-4f65-9d3f-5f3a1f2c9a02',
  ruleVersionId: '0b0f6a52-7c7e-4f65-9d3f-5f3a1f2c9a03',
};

function runtimeOf(counts: EvaluationAgreementCounts, minimumGroupSize: number | null) {
  const asked: unknown[] = [];
  const logger = createLogger({
    identity: { service_name: 'test', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
    level: 'error',
  });
  const runtime = {
    minimumGroupSize,
    logger,
    counters: { commands: { add: () => undefined } },
    evaluations: {
      countAgreement: (_tx: unknown, versions: unknown) => {
        asked.push(versions);
        return Promise.resolve(counts);
      },
    },
  } as unknown as IntelligenceRuntime;
  return { runtime, asked };
}

const tx = { query: () => Promise.reject(new Error('the query reads only its repository')) };
type Records = Pick<
  EvaluationAgreementCounts,
  'evaluations' | 'reviewed' | 'agreedWithReview' | 'technicianConfirmed'
>;
/** A set in which each record is another homeowner, unless a subject count is stated. */
const countsOf = (
  records: Partial<Records>,
  subjects: Partial<EvaluationAgreementCounts> = {},
): EvaluationAgreementCounts => {
  const r = {
    evaluations: 0,
    reviewed: 0,
    agreedWithReview: 0,
    technicianConfirmed: 0,
    ...records,
  };
  return {
    ...r,
    evaluationSubjects: r.evaluations,
    reviewedSubjects: r.reviewed,
    agreedSubjects: r.agreedWithReview,
    disagreedSubjects: r.reviewed - r.agreedWithReview,
    technicianSubjects: r.technicianConfirmed,
    ...subjects,
  };
};
const read = async (
  records: Partial<Records>,
  minimum: number | null,
  subjects: Partial<EvaluationAgreementCounts> = {},
): Promise<unknown[]> => {
  const { runtime } = runtimeOf(countsOf(records, subjects), minimum);
  const view = await getModelEvaluationAgreement(runtime, tx as never, SET);
  expect(view.minimum_group_size).toBe(minimum);
  expect(view.rounded_to).toBe(minimum);
  return [view.evaluations, view.review_agreement, view.technician_confirmed];
};

const undecided = { status: 'WITHHELD', reason: 'MINIMUM_GROUP_SIZE_UNDECIDED' };
const below = { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' };
const count = (numerator: number) => ({ status: 'SHOWN', numerator, denominator: null });

describe('FIX-INT-006: GetModelEvaluationAgreement under the minimum group size', () => {
  test('no minimum composed: every figure is withheld whatever the counts', async () => {
    for (const counts of [
      {},
      { evaluations: 1, reviewed: 1, agreedWithReview: 1, technicianConfirmed: 1 },
      { evaluations: 9_000, reviewed: 8_000, agreedWithReview: 4_000, technicianConfirmed: 7_000 },
    ]) {
      expect(await read(counts, null)).toEqual([undecided, undecided, undecided]);
    }
  });

  test('N = 10 (OD-W9-15): each figure is shown at ten homeowners and withheld at nine, on its own, rounded down to a multiple of ten', async () => {
    expect(await read({ evaluations: 10 }, 10)).toEqual([count(10), below, below]);
    expect(await read({ evaluations: 9 }, 10)).toEqual([below, below, below]);
    expect(await read({ evaluations: 19, technicianConfirmed: 10 }, 10)).toEqual([
      count(10),
      below,
      count(10),
    ]);
    expect(await read({ evaluations: 19, technicianConfirmed: 9 }, 10)).toEqual([
      count(10),
      below,
      below,
    ]);
    // 25 evaluations of nine homeowners: a group of nine
    expect(await read({ evaluations: 25 }, 10, { evaluationSubjects: 9 })).toEqual([
      below,
      below,
      below,
    ]);
  });

  test('N = 10: the agreement needs the agreeing part and the disagreeing remainder at ten homeowners', async () => {
    const agreement = async (agreedWithReview: number, reviewed: number) =>
      (await read({ evaluations: reviewed, reviewed, agreedWithReview }, 10))[1];
    expect(await agreement(10, 20)).toEqual({ status: 'SHOWN', numerator: 10, denominator: 20 });
    expect(await agreement(37, 52)).toEqual({ status: 'SHOWN', numerator: 40, denominator: 50 });
    // the remainder is nine homeowners, or none
    expect(await agreement(11, 20)).toEqual(below);
    expect(await agreement(20, 20)).toEqual(below);
    // the agreeing part is nine homeowners, or none
    expect(await agreement(9, 20)).toEqual(below);
    expect(await agreement(0, 20)).toEqual(below);
  });

  test('the exact set is what the repository is asked for, and a malformed id is refused before it', async () => {
    const { runtime, asked } = runtimeOf(countsOf({}), null);
    const view = await getModelEvaluationAgreement(runtime, tx as never, SET);
    expect(asked).toEqual([SET]);
    expect([view.model_version_id, view.prompt_version_id, view.rule_version_id]).toEqual([
      SET.modelVersionId,
      SET.promptVersionId,
      SET.ruleVersionId,
    ]);
    await expect(
      getModelEvaluationAgreement(runtime, tx as never, {
        ...SET,
        promptVersionId: 'nope',
        ruleVersionId: undefined,
      }),
    ).rejects.toMatchObject({
      code: 'INTELLIGENCE_REQUEST_INVALID',
      details: { fields: ['prompt_version_id', 'rule_version_id'] },
    });
    expect(asked).toHaveLength(1);
  });
});
