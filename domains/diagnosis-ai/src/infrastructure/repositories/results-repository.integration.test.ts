import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { humanReviewRepository } from './review-repository.js';
import { resultRepository as repository } from './result-repository.js';
import {
  appRejection,
  constraintOf,
  createCase,
  newId,
  recordAnalysis,
  rejection,
  type TestHandle,
  closeTestDatabase,
  openTestDatabase,
} from './diagnosis.test-support.js';

/**
 * Recommendations, preliminary scopes and the estimate with its versions (FIX-DIAG-001 D-5, D-10,
 * D-11; invariants 1 and 5): a recommendation derives from exactly one of an analysis or a review,
 * matching its source; scopes and estimate versions are versioned, unique per number, non-final by
 * construction, and carry no price.
 */
describe('FIX-DIAG-001: the results repository', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('a recommendation is AI_INFERRED from an analysis or HUMAN_REVIEWED from a review, never both or neither', async () => {
    const c = await inTx((tx) => createCase(tx));
    const analysis = await inTx((tx) => recordAnalysis(tx, c.case.id));
    const review = await inTx((tx) =>
      humanReviewRepository.createReview(tx, {
        diagnosticCaseId: c.case.id,
        requestedAt: new Date(),
      }),
    );
    const base = {
      diagnosticCaseId: c.case.id,
      recommendationCode: 'REQUEST_VISIT',
      recordedAt: new Date(Date.now() - 1000),
    };
    const ai = await inTx((tx) =>
      repository.addRecommendation(tx, {
        ...base,
        aiAnalysisId: analysis.analysis.id,
        sourceType: 'AI_INFERRED',
        confidence: 0.6,
      }),
    );
    const human = await inTx((tx) =>
      repository.addRecommendation(tx, {
        ...base,
        recordedAt: new Date(Date.now() - 500),
        humanReviewId: review.id,
        sourceType: 'HUMAN_REVIEWED',
      }),
    );
    expect(ai).toMatchObject({
      aiAnalysisId: analysis.analysis.id,
      humanReviewId: null,
      sourceType: 'AI_INFERRED',
      confidence: 0.6,
    });
    expect(human).toMatchObject({
      aiAnalysisId: null,
      humanReviewId: review.id,
      sourceType: 'HUMAN_REVIEWED',
    });
    for (const fields of [
      { sourceType: 'AI_INFERRED' as const },
      {
        sourceType: 'AI_INFERRED' as const,
        aiAnalysisId: analysis.analysis.id,
        humanReviewId: review.id,
      },
      { sourceType: 'HUMAN_REVIEWED' as const, aiAnalysisId: analysis.analysis.id },
    ]) {
      const error = await appRejection(
        inTx((tx) => repository.addRecommendation(tx, { ...base, ...fields })),
      );
      expect(constraintOf(error), JSON.stringify(fields)).toBe('recommendations_source_check');
    }
    expect(
      (await inTx((tx) => repository.listRecommendations(tx, c.case.id))).map((r) => r.id),
    ).toEqual([ai.id, human.id]);
  });

  test('a recommendation cannot name an analysis of another case', async () => {
    const one = await inTx((tx) => createCase(tx));
    const two = await inTx((tx) => createCase(tx));
    const analysis = await inTx((tx) => recordAnalysis(tx, one.case.id));
    const error = await appRejection(
      inTx((tx) =>
        repository.addRecommendation(tx, {
          diagnosticCaseId: two.case.id,
          aiAnalysisId: analysis.analysis.id,
          recommendationCode: 'X_CODE',
          sourceType: 'AI_INFERRED',
          recordedAt: new Date(),
        }),
      ),
    );
    expect(constraintOf(error)).toBe('recommendations_analysis_fkey');
  });

  test('preliminary scopes are versioned per case, non-final, and a number is used once', async () => {
    const c = await inTx((tx) => createCase(tx));
    const first = await inTx((tx) =>
      repository.addPreliminaryScope(tx, {
        diagnosticCaseId: c.case.id,
        scopeVersion: 1,
        content: { items: ['a'] },
      }),
    );
    const second = await inTx((tx) =>
      repository.addPreliminaryScope(tx, {
        diagnosticCaseId: c.case.id,
        scopeVersion: 2,
        content: { items: ['a', 'b'] },
      }),
    );
    expect(first).toMatchObject({
      scopeVersion: 1,
      finality: 'NON_FINAL',
      content: { items: ['a'] },
    });
    expect(
      (await inTx((tx) => repository.listPreliminaryScopes(tx, c.case.id))).map((s) => s.id),
    ).toEqual([first.id, second.id]);
    const again = await appRejection(
      inTx((tx) =>
        repository.addPreliminaryScope(tx, {
          diagnosticCaseId: c.case.id,
          scopeVersion: 2,
          content: {},
        }),
      ),
    );
    expect(again.code).toBe('DIAGNOSIS_WRITE_CONFLICT');
    expect(constraintOf(again)).toBe('preliminary_scopes_version_key');
    const array = await rejection(
      inTx((tx) =>
        repository.addPreliminaryScope(tx, {
          diagnosticCaseId: c.case.id,
          scopeVersion: 3,
          content: [] as never,
        }),
      ),
    );
    expect(array).toBeInstanceOf(TypeError);
  });

  test('one estimate per case; its versions append, are non-final and cannot repeat a number', async () => {
    const c = await inTx((tx) => createCase(tx));
    const scope = await inTx((tx) =>
      repository.addPreliminaryScope(tx, {
        diagnosticCaseId: c.case.id,
        scopeVersion: 1,
        content: {},
      }),
    );
    const estimate = await inTx((tx) =>
      repository.createEstimate(tx, { diagnosticCaseId: c.case.id }),
    );
    expect(await inTx((tx) => repository.findEstimate(tx, c.case.id))).toEqual(estimate);
    const second = await appRejection(
      inTx((tx) => repository.createEstimate(tx, { diagnosticCaseId: c.case.id })),
    );
    expect(second.code).toBe('DIAGNOSIS_WRITE_CONFLICT');
    expect(constraintOf(second)).toBe('estimates_case_key');
    const v1 = await inTx((tx) =>
      repository.appendEstimateVersion(tx, {
        estimateId: estimate.id,
        versionNumber: 1,
        preliminaryScopeId: scope.id,
        content: { note: 'range pending' },
      }),
    );
    const v2 = await inTx((tx) =>
      repository.appendEstimateVersion(tx, {
        estimateId: estimate.id,
        versionNumber: 2,
        content: {},
      }),
    );
    expect(v1).toMatchObject({
      estimateId: estimate.id,
      diagnosticCaseId: c.case.id,
      versionNumber: 1,
      finality: 'NON_FINAL',
      preliminaryScopeId: scope.id,
    });
    expect(
      (await inTx((tx) => repository.listEstimateVersions(tx, estimate.id))).map((v) => v.id),
    ).toEqual([v1.id, v2.id]);
    const repeat = await appRejection(
      inTx((tx) =>
        repository.appendEstimateVersion(tx, {
          estimateId: estimate.id,
          versionNumber: 2,
          content: {},
        }),
      ),
    );
    expect(repeat.code).toBe('DIAGNOSIS_WRITE_CONFLICT');
    expect(constraintOf(repeat)).toBe('estimate_versions_version_key');
    const missing = await appRejection(
      inTx((tx) =>
        repository.appendEstimateVersion(tx, {
          estimateId: newId(),
          versionNumber: 1,
          content: {},
        }),
      ),
    );
    expect(missing.code).toBe('DIAGNOSIS_ESTIMATE_NOT_FOUND');
    const foreignScope = await inTx(async (tx) => {
      const other = await createCase(tx);
      return repository.addPreliminaryScope(tx, {
        diagnosticCaseId: other.case.id,
        scopeVersion: 1,
        content: {},
      });
    });
    const crossCase = await appRejection(
      inTx((tx) =>
        repository.appendEstimateVersion(tx, {
          estimateId: estimate.id,
          versionNumber: 3,
          preliminaryScopeId: foreignScope.id,
          content: {},
        }),
      ),
    );
    expect(constraintOf(crossCase)).toBe('estimate_versions_scope_fkey');
  });

  test('a stored version or scope can never be marked final: the table holds NON_FINAL only', async () => {
    const c = await inTx((tx) => createCase(tx));
    const error = await rejection(
      inTx((tx) =>
        tx.query(
          `INSERT INTO diagnosis.preliminary_scopes (diagnostic_case_id, scope_version, content, finality) VALUES ($1, 1, '{}', 'FINAL')`,
          [c.case.id],
        ),
      ),
    );
    expect(constraintOf(error)).toBe('preliminary_scopes_finality_check');
    const estimate = await inTx((tx) =>
      repository.createEstimate(tx, { diagnosticCaseId: c.case.id }),
    );
    const error2 = await rejection(
      inTx((tx) =>
        tx.query(
          `INSERT INTO diagnosis.estimate_versions (estimate_id, diagnostic_case_id, version_number, content, finality) VALUES ($1, $2, 1, '{}', 'FINAL')`,
          [estimate.id, c.case.id],
        ),
      ),
    );
    expect(constraintOf(error2)).toBe('estimate_versions_finality_check');
  });
});
