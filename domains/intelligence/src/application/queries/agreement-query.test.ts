import { createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import type { EvaluationAgreementCounts } from '../../domain/aggregates/model.js';
import type { IntelligenceRuntime } from '../commands/runtime.js';
import { getModelEvaluationAgreement } from './queries.js';

/**
 * FIX-INT-006 plan D-3, over a scripted repository: each figure of `GetModelEvaluationAgreement`
 * under the composed minimum group size, term by term, and the remainder rule of the agreement.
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
const read = async (
  counts: Partial<EvaluationAgreementCounts>,
  minimum: number | null,
): Promise<unknown[]> => {
  const { runtime } = runtimeOf(
    { evaluations: 0, reviewed: 0, agreedWithReview: 0, technicianConfirmed: 0, ...counts },
    minimum,
  );
  const view = await getModelEvaluationAgreement(runtime, tx as never, SET);
  expect(view.minimum_group_size).toBe(minimum);
  return [view.evaluations, view.review_agreement, view.technician_confirmed];
};

const undecided = { status: 'WITHHELD', reason: 'MINIMUM_GROUP_SIZE_UNDECIDED' };
const below = { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' };
const count = (numerator: number) => ({ status: 'SHOWN', numerator, denominator: null });

describe('FIX-INT-006: GetModelEvaluationAgreement under the minimum group size', () => {
  test('no minimum named: every figure is withheld whatever the counts', async () => {
    for (const counts of [
      {},
      { evaluations: 1, reviewed: 1, agreedWithReview: 1, technicianConfirmed: 1 },
      { evaluations: 9_000, reviewed: 8_000, agreedWithReview: 4_000, technicianConfirmed: 7_000 },
    ]) {
      expect(await read(counts, null)).toEqual([undecided, undecided, undecided]);
    }
  });

  test('N = 5: each count is shown at N and withheld at N - 1, on its own', async () => {
    expect(await read({ evaluations: 5 }, 5)).toEqual([count(5), below, below]);
    expect(await read({ evaluations: 4 }, 5)).toEqual([below, below, below]);
    expect(await read({ evaluations: 9, technicianConfirmed: 5 }, 5)).toEqual([
      count(9),
      below,
      count(5),
    ]);
    expect(await read({ evaluations: 9, technicianConfirmed: 4 }, 5)).toEqual([
      count(9),
      below,
      below,
    ]);
  });

  test('N = 5: the agreement needs the agreeing part and the disagreeing remainder at N', async () => {
    const agreement = async (agreedWithReview: number, reviewed: number) =>
      (await read({ evaluations: reviewed, reviewed, agreedWithReview }, 5))[1];
    expect(await agreement(5, 10)).toEqual({ status: 'SHOWN', numerator: 5, denominator: 10 });
    expect(await agreement(6, 11)).toEqual({ status: 'SHOWN', numerator: 6, denominator: 11 });
    // the remainder is four households
    expect(await agreement(6, 10)).toEqual(below);
    expect(await agreement(10, 10)).toEqual(below);
    // the agreeing part is four households
    expect(await agreement(4, 10)).toEqual(below);
    expect(await agreement(0, 10)).toEqual(below);
  });

  test('the exact set is what the repository is asked for, and a malformed id is refused before it', async () => {
    const { runtime, asked } = runtimeOf(
      { evaluations: 0, reviewed: 0, agreedWithReview: 0, technicianConfirmed: 0 },
      null,
    );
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
