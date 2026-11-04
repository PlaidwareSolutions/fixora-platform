import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { resultRepository } from './result-repository.js';
import { analysisRepository } from './analysis-repository.js';
import { humanReviewRepository } from './review-repository.js';
import { versionRecordRepository as repository } from './version-repository.js';
import {
  OTHER_SHA,
  SHA,
  appRejection,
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
 * AC-4 of FIX-DIAG-001: version records and estimate versions have no update path. The repository
 * exposes none, and the database refuses an UPDATE, a DELETE and a TRUNCATE whoever sends it
 * (Data Architecture section 7). Analyses, hypotheses, findings and scopes refuse UPDATE too.
 */
describe('FIX-DIAG-001 AC-4: append-only records', () => {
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

  test('no repository exposes an update or delete method for an append-only record', () => {
    const verbs = /^(update|delete|remove|save|set|patch|replace|truncate)/;
    for (const repo of [repository, analysisRepository, resultRepository]) {
      expect(Object.keys(repo).filter((name) => verbs.test(name))).toEqual([]);
    }
    expect(Object.keys(humanReviewRepository)).toContain('saveReview');
  });

  test('registration is idempotent for identical content and refuses different content under one identity', async () => {
    const prompt = {
      promptKey: `p-${newId().slice(0, 8)}`,
      versionNumber: 1,
      contentChecksum: SHA,
    };
    const first = await inTx((tx) => repository.registerPromptVersion(tx, prompt));
    expect(await inTx((tx) => repository.registerPromptVersion(tx, prompt))).toEqual(first);
    const clash = await appRejection(
      inTx((tx) => repository.registerPromptVersion(tx, { ...prompt, contentChecksum: OTHER_SHA })),
    );
    expect(clash.code).toBe('DIAGNOSIS_VERSION_RECORD_CONFLICT');
    expect(await inTx((tx) => repository.getPromptVersion(tx, first.id))).toEqual(first);
    const rule = { ruleKey: `r-${newId().slice(0, 8)}`, versionNumber: 1, contentChecksum: SHA };
    const storedRule = await inTx((tx) => repository.registerRuleVersion(tx, rule));
    expect(
      (
        await appRejection(
          inTx((tx) => repository.registerRuleVersion(tx, { ...rule, contentChecksum: OTHER_SHA })),
        )
      ).code,
    ).toBe('DIAGNOSIS_VERSION_RECORD_CONFLICT');
    expect(await inTx((tx) => repository.getRuleVersion(tx, storedRule.id))).toEqual(storedRule);
    const model = {
      providerKey: 'fixture-provider',
      modelKey: `m-${newId().slice(0, 8)}`,
      versionLabel: '1',
    };
    const storedModel = await inTx((tx) => repository.registerModelVersion(tx, model));
    expect(await inTx((tx) => repository.registerModelVersion(tx, model))).toEqual(storedModel);
    expect(await inTx((tx) => repository.getModelVersion(tx, storedModel.id))).toEqual(storedModel);
    expect(await inTx((tx) => repository.getModelVersion(tx, newId()))).toBeUndefined();
  });

  const VERSION_TABLES: readonly [string, string, string][] = [
    ['model_versions', 'version_label', "'9'"],
    ['prompt_versions', 'content_checksum', `'${OTHER_SHA}'`],
    ['rule_versions', 'content_checksum', `'${OTHER_SHA}'`],
  ];

  test.each(VERSION_TABLES)(
    '%s refuses UPDATE, DELETE and TRUNCATE',
    async (table, column, value) => {
      await inTx(registerVersions);
      const update = await rejection(
        inTx((tx) => tx.query(`UPDATE diagnosis.${table} SET ${column} = ${value}`)),
      );
      expect(constraintOf(update)).toBe(`${table}_no_update`);
      const del = await rejection(inTx((tx) => tx.query(`DELETE FROM diagnosis.${table}`)));
      expect(constraintOf(del)).toBe(`${table}_no_delete`);
      const truncate = await rejection(
        inTx((tx) => tx.query(`TRUNCATE diagnosis.${table} CASCADE`)),
      );
      expect(constraintOf(truncate)).toBe(`${table}_no_delete`);
    },
  );

  test('estimate versions refuse UPDATE, DELETE and TRUNCATE; scopes refuse UPDATE', async () => {
    const c = await inTx((tx) => createCase(tx));
    const estimate = await inTx((tx) =>
      resultRepository.createEstimate(tx, { diagnosticCaseId: c.case.id }),
    );
    await inTx((tx) =>
      resultRepository.appendEstimateVersion(tx, {
        estimateId: estimate.id,
        versionNumber: 1,
        content: {},
      }),
    );
    await inTx((tx) =>
      resultRepository.addPreliminaryScope(tx, {
        diagnosticCaseId: c.case.id,
        scopeVersion: 1,
        content: {},
      }),
    );
    const cases: [string, string][] = [
      [
        'UPDATE diagnosis.estimate_versions SET content = \'{"x":1}\'',
        'estimate_versions_no_update',
      ],
      ['DELETE FROM diagnosis.estimate_versions', 'estimate_versions_no_delete'],
      ['TRUNCATE diagnosis.estimate_versions', 'estimate_versions_no_delete'],
      [
        'UPDATE diagnosis.preliminary_scopes SET content = \'{"x":1}\'',
        'preliminary_scopes_no_update',
      ],
    ];
    for (const [sql, name] of cases) {
      expect(constraintOf(await rejection(inTx((tx) => tx.query(sql)))), sql).toBe(name);
    }
  });

  test('an analysis, its hypotheses and its findings refuse UPDATE, DELETE and TRUNCATE; so do preliminary scopes', async () => {
    const c = await inTx((tx) => createCase(tx));
    await inTx((tx) =>
      recordAnalysis(tx, c.case.id, {
        hypotheses: [{ rank: 1, hypothesisCode: 'A_CAUSE' }],
        safetyFindings: [{ findingCode: 'HAZARD_A', sourceType: 'AI_INFERRED' }],
      }),
    );
    const cases: [string, string][] = [
      ["UPDATE diagnosis.ai_analyses SET outcome = 'RESULT_READY'", 'ai_analyses_no_update'],
      ['UPDATE diagnosis.ai_hypotheses SET rank = rank + 10', 'ai_hypotheses_no_update'],
      [
        "UPDATE diagnosis.safety_findings SET finding_code = 'HAZARD_Z'",
        'safety_findings_no_update',
      ],
    ];
    for (const table of ['ai_analyses', 'ai_hypotheses', 'safety_findings', 'preliminary_scopes']) {
      cases.push(
        [`DELETE FROM diagnosis.${table}`, `${table}_no_delete`],
        [`TRUNCATE diagnosis.${table} CASCADE`, `${table}_no_delete`],
      );
    }
    for (const [sql, name] of cases) {
      expect(constraintOf(await rejection(inTx((tx) => tx.query(sql)))), sql).toBe(name);
    }
  });

  test('a version record cannot be stored with a non-hex checksum', async () => {
    const error = await rejection(
      inTx((tx) =>
        tx.query(
          "INSERT INTO diagnosis.prompt_versions (prompt_key, version_number, content_checksum) VALUES ('k', 1, 'nothex')",
        ),
      ),
    );
    expect(constraintOf(error)).toBe('prompt_versions_content_checksum_check');
  });
});
