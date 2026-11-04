import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { analysisRepository as repository } from './analysis-repository.js';
import {
  analysisInput,
  appRejection,
  columnOf,
  constraintOf,
  createCase,
  newId,
  recordAnalysis,
  registerVersions,
  rejection,
  type TestHandle,
  closeTestDatabase,
  openTestDatabase,
} from './diagnosis.test-support.js';

/**
 * AC-3 and AC-5 of FIX-DIAG-001 (invariants 1 and 2): an AIAnalysis cannot be stored without the
 * provider, the model, prompt and rule versions, the input references and the property-context
 * version, whether the write comes through the repository or straight to the table; and an analysis
 * round trips with its hypotheses and safety findings as one aggregate.
 */
describe('FIX-DIAG-001 AC-3: the AIAnalysis repository and table', () => {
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

  test('an analysis with hypotheses and findings round trips, ordered, with every version recorded', async () => {
    const c = await inTx((tx) => createCase(tx));
    const versions = await inTx(registerVersions);
    const recordedAt = new Date(Date.now() - 1000);
    const input = analysisInput(c.case.id, versions, {
      outcome: 'SAFETY_ESCALATION',
      confidence: 0.91,
      recordedAt,
      hypotheses: [
        { rank: 2, hypothesisCode: 'SECOND_CAUSE', confidence: 0.2 },
        { rank: 1, hypothesisCode: 'FIRST_CAUSE', confidence: 0.7123456 },
      ],
      safetyFindings: [
        {
          findingCode: 'HAZARD_B',
          sourceType: 'SYSTEM_DERIVED',
          ruleVersionId: versions.ruleVersionId,
        },
        { findingCode: 'HAZARD_A', sourceType: 'AI_INFERRED', confidence: 0.5 },
      ],
    });
    const stored = await inTx((tx) => repository.recordAnalysis(tx, input));
    expect(stored.analysis).toMatchObject({
      diagnosticCaseId: c.case.id,
      ...versions,
      propertyContextVersion: 3,
      outcome: 'SAFETY_ESCALATION',
      sourceType: 'AI_INFERRED',
      confidence: 0.91,
    });
    expect(stored.analysis.inputReferences).toEqual(input.inputReferences);
    expect(stored.hypotheses.map((h) => [h.rank, h.hypothesisCode, h.confidence])).toEqual([
      [1, 'FIRST_CAUSE', 0.7123456],
      [2, 'SECOND_CAUSE', 0.2],
    ]);
    expect(stored.safetyFindings.map((f) => f.findingCode)).toEqual(['HAZARD_A', 'HAZARD_B']);
    expect(stored.safetyFindings[1]).toMatchObject({
      sourceType: 'SYSTEM_DERIVED',
      ruleVersionId: versions.ruleVersionId,
    });
    expect(await inTx((tx) => repository.loadAnalysis(tx, stored.analysis.id))).toEqual(stored);
    expect(await inTx((tx) => repository.loadAnalysis(tx, newId()))).toBeUndefined();
  });

  test('listAnalyses returns the case analyses oldest first', async () => {
    const c = await inTx((tx) => createCase(tx));
    const later = await inTx((tx) =>
      recordAnalysis(tx, c.case.id, { recordedAt: new Date(Date.now() - 1000) }),
    );
    const earlier = await inTx((tx) =>
      recordAnalysis(tx, c.case.id, { recordedAt: new Date(Date.now() - 90_000) }),
    );
    const listed = await inTx((tx) => repository.listAnalyses(tx, c.case.id));
    expect(listed.map((a) => a.analysis.id)).toEqual([earlier.analysis.id, later.analysis.id]);
  });

  test("the repository refuses a missing version, input or context version as the caller's TypeError", async () => {
    const c = await inTx((tx) => createCase(tx));
    const versions = await inTx(registerVersions);
    const bad: Record<string, unknown>[] = [
      { providerKey: undefined },
      { modelVersionId: undefined },
      { promptVersionId: undefined },
      { ruleVersionId: undefined },
      { inputReferences: [] },
      { inputReferences: undefined },
      { propertyContextVersion: undefined },
      { propertyContextVersion: 0 },
      { outcome: 'MAYBE' },
      { hypotheses: [{ rank: 1, hypothesisCode: 'lower' }] },
    ];
    for (const fields of bad) {
      const error = await rejection(
        inTx((tx) =>
          repository.recordAnalysis(tx, { ...analysisInput(c.case.id, versions), ...fields }),
        ),
      );
      expect(error, JSON.stringify(fields)).toBeInstanceOf(TypeError);
    }
  });

  test('the table refuses, by name or column, a row written without any of them (a write that bypasses the repository)', async () => {
    const c = await inTx((tx) => createCase(tx));
    const versions = await inTx(registerVersions);
    const full: Record<string, unknown> = {
      id: newId(),
      diagnostic_case_id: c.case.id,
      provider_key: versions.providerKey,
      model_version_id: versions.modelVersionId,
      prompt_version_id: versions.promptVersionId,
      rule_version_id: versions.ruleVersionId,
      input_references: JSON.stringify([{ kind: 'media_asset', id: newId() }]),
      property_context_version: 2,
      outcome: 'RESULT_READY',
      recorded_at: new Date(),
    };
    const insert = (row: Record<string, unknown>) => {
      const keys = Object.keys(row);
      return inTx((tx) =>
        tx.query(
          `INSERT INTO diagnosis.ai_analyses (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
          keys.map((k) => row[k] as never),
        ),
      );
    };
    await insert({ ...full, id: newId() });
    for (const column of [
      'provider_key',
      'model_version_id',
      'prompt_version_id',
      'rule_version_id',
      'input_references',
      'property_context_version',
    ]) {
      const without = Object.fromEntries(Object.entries(full).filter(([key]) => key !== column));
      const error = await rejection(insert({ ...without, id: newId() }));
      expect(columnOf(error), column).toBe(column);
    }
    const checks: [Record<string, unknown>, string][] = [
      [{ input_references: '[]' }, 'ai_analyses_input_references_check'],
      [{ input_references: '{}' }, 'ai_analyses_input_references_check'],
      [{ property_context_version: 0 }, 'ai_analyses_property_context_version_check'],
      [{ outcome: 'DIAGNOSED' }, 'ai_analyses_outcome_check'],
      [{ provider_key: 'Vendor Name' }, 'ai_analyses_provider_key_check'],
      [{ model_version_id: newId() }, 'ai_analyses_model_provider_fkey'],
      // the analysis's provider must be the provider of its model version
      [{ provider_key: 'another-provider' }, 'ai_analyses_model_provider_fkey'],
      [{ source_type: 'HUMAN_REVIEWED' }, 'ai_analyses_source_type_check'],
    ];
    for (const [change, name] of checks) {
      const error = await rejection(insert({ ...full, id: newId(), ...change }));
      expect(constraintOf(error), JSON.stringify(change)).toBe(name);
    }
  });

  test('a system-derived finding needs its rule version, and two hypotheses cannot share a rank', async () => {
    const c = await inTx((tx) => createCase(tx));
    const versions = await inTx(registerVersions);
    const noRule = await appRejection(
      inTx((tx) =>
        repository.recordAnalysis(
          tx,
          analysisInput(c.case.id, versions, {
            safetyFindings: [{ findingCode: 'HAZARD_X', sourceType: 'SYSTEM_DERIVED' }],
          }),
        ),
      ),
    );
    expect(constraintOf(noRule)).toBe('safety_findings_system_rule_check');
    const sameRank = await appRejection(
      inTx((tx) =>
        repository.recordAnalysis(
          tx,
          analysisInput(c.case.id, versions, {
            hypotheses: [
              { rank: 1, hypothesisCode: 'A_CAUSE' },
              { rank: 1, hypothesisCode: 'B_CAUSE' },
            ],
          }),
        ),
      ),
    );
    expect(constraintOf(sameRank)).toBe('ai_hypotheses_rank_key');
    // both failures rolled the whole analysis back
    expect(await inTx((tx) => repository.listAnalyses(tx, c.case.id))).toEqual([]);
  });

  test('the repository has no update or delete method (an analysis is append-only)', () => {
    expect(Object.keys(repository).sort()).toEqual([
      'listAnalyses',
      'loadAnalysis',
      'recordAnalysis',
    ]);
  });
});
