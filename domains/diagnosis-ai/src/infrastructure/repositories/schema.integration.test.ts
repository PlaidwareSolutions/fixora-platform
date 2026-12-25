import * as testing from '@fixora/platform-database/testing';
import type { Database } from '@fixora/platform-database';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  ANALYSIS_OUTCOMES,
  CASE_STATUSES,
  MEDIA_DELETION_STATUSES,
  MEDIA_PROCESSING_STATUSES,
  MEDIA_RETENTION_POLICIES,
  REVIEW_STATUSES,
} from '../../domain/value-objects/vocabulary.js';
import { humanReviewRepository } from './review-repository.js';
import {
  constraintOf,
  createCase,
  newId,
  rejection,
  type TestHandle,
  closeTestDatabase,
  openTestDatabase,
} from './diagnosis.test-support.js';

/**
 * AC-1, AC-2, AC-5 and AC-6 of FIX-DIAG-001 against a real PostgreSQL: migration `0021` creates all
 * fifteen entities, no foreign key crosses a schema, the AI analysis and the human review share no
 * column, `media_assets` carries the Data Architecture section 17 columns with a unique object key,
 * and every vocabulary of the domain equals its named CHECK.
 */
const ENTITY_TABLES = Object.freeze({
  DiagnosticCase: 'diagnostic_cases',
  IntakeAnswer: 'intake_answers',
  MediaAsset: 'media_assets',
  Transcript: 'transcripts',
  AIAnalysis: 'ai_analyses',
  AIHypothesis: 'ai_hypotheses',
  SafetyFinding: 'safety_findings',
  Recommendation: 'recommendations',
  HumanReview: 'human_reviews',
  PreliminaryScope: 'preliminary_scopes',
  Estimate: 'estimates',
  EstimateVersion: 'estimate_versions',
  ModelVersion: 'model_versions',
  PromptVersion: 'prompt_versions',
  RuleVersion: 'rule_versions',
} as const);

describe('FIX-DIAG-001 AC-1, AC-2, AC-5, AC-6: the diagnosis schema', () => {
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const rows = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    db().transaction(
      async (tx) =>
        (await tx.query<T & Record<string, never>>(sql, params as never[])).rows as unknown as T[],
    );
  const columnsOf = async (table: string): Promise<string[]> =>
    (
      await rows<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'diagnosis' AND table_name = $1 ORDER BY column_name COLLATE "C"`,
        [table],
      )
    ).map((r) => r.column_name);
  const literalsOf = async (constraint: string): Promise<string[]> => {
    const [row] = await rows<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1 AND connamespace = 'diagnosis'::regnamespace`,
      [constraint],
    );
    if (row === undefined) throw new Error(`no constraint ${constraint}`);
    return [...new Set([...row.def.matchAll(/'([A-Z_]+)'::text/g)].map((m) => m[1] ?? ''))];
  };

  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('AC-1: every one of the fifteen entities of specification section 3 has a table, plus the operation key', async () => {
    const tables = (
      await rows<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'diagnosis' AND table_type = 'BASE TABLE'`,
      )
    ).map((r) => r.table_name);
    for (const table of Object.values(ENTITY_TABLES)) expect(tables, table).toContain(table);
    expect([...tables].sort()).toEqual(
      [
        ...Object.values(ENTITY_TABLES),
        'case_operations',
        // 0023 (FIX-DIAG-002)
        'case_openings',
        'safety_checks',
        // 0044 (FIX-DIAG-008)
        'deletion_intents',
        'media_use_blocks',
        // 0105 (FIX-DIAG-011): the AI rollout record
        'ai_rollouts',
        // FIX-DIAG-012: the AI provider cost record
        'ai_provider_calls',
        // FIX-DIAG-013: the label reads about to be sent
        'label_read_calls',
      ].sort(),
    );
  });

  test('AC-2: no foreign key crosses a schema, in or out of diagnosis', async () => {
    const crossing = await rows<{ conname: string }>(
      `SELECT c.conname FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid JOIN pg_class r ON r.oid = c.confrelid
       WHERE c.contype = 'f' AND (t.relnamespace = 'diagnosis'::regnamespace) <> (r.relnamespace = 'diagnosis'::regnamespace)`,
    );
    expect(crossing).toEqual([]);
    const own = await rows<{ n: string }>(
      `SELECT count(*)::text AS n FROM pg_constraint WHERE contype = 'f' AND connamespace = 'diagnosis'::regnamespace`,
    );
    expect(Number(own[0]?.n)).toBeGreaterThan(10);
  });

  test('AC-6: media_assets carries the section 17 columns and a unique object key', async () => {
    const columns = await columnsOf('media_assets');
    for (const column of [
      'id',
      'owner_domain',
      'owner_entity_type',
      'owner_entity_id',
      'bucket',
      'object_key',
      'content_type',
      'size_bytes',
      'checksum',
      'classification',
      'retention_policy',
      'deletion_status',
      'uploaded_by',
      'uploaded_at',
      'verified_at',
      'processing_status',
    ])
      expect(columns, column).toContain(column);
    const unique = await rows<{ conname: string }>(
      `SELECT conname FROM pg_constraint WHERE conrelid = 'diagnosis.media_assets'::regclass AND contype = 'u' AND conname = 'media_assets_object_key_key'`,
    );
    expect(unique).toHaveLength(1);
    // the key must carry the case and the asset id, and the class must be one of the four prefixes
    const caseId = newId();
    const error = await rejection(
      db().transaction(async (tx) => {
        await tx.query(
          'INSERT INTO diagnosis.diagnostic_cases (id, user_id, property_id, status) VALUES ($1, $2, $3, $4)',
          [caseId, newId(), newId(), 'DRAFT'],
        );
        await tx.query(
          `INSERT INTO diagnosis.media_assets (id, owner_entity_id, bucket, object_key, content_type, size_bytes, retention_policy, uploaded_by)
         VALUES ($1, $2, 'bucket-x', 'diagnostics/other/original/x', 'video/mp4', 10, 'DIAGNOSTIC_RAW_MEDIA', $3)`,
          [newId(), caseId, newId()],
        );
      }),
    );
    expect(constraintOf(error)).toBe('media_assets_object_key_check');
  });

  test('AC-5: the AI analysis and the human review share no column and neither holds a technician or final-outcome column', async () => {
    const analysis = await columnsOf('ai_analyses');
    const review = await columnsOf('human_reviews');
    const shared = analysis.filter(
      (c) =>
        review.includes(c) &&
        ![
          'id',
          'diagnostic_case_id',
          'outcome',
          'source_type',
          'created_at',
          'confidence',
        ].includes(c),
    );
    expect(shared).toEqual([]);
    expect(analysis).not.toContain('reviewer_user_id');
    expect(analysis).not.toContain('reviewer_notes');
    expect(review).not.toContain('provider_key');
    expect(review).not.toContain('model_version_id');
    const all = await rows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'diagnosis'`,
    );
    expect(
      all.filter((r) => /technician|final_outcome|price|amount|currency/.test(r.column_name)),
    ).toEqual([]);
  });

  test('no column stores bytes, and the classification comments are recorded', async () => {
    const bytes = await rows<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'diagnosis' AND data_type = 'bytea'`,
    );
    expect(bytes).toEqual([]);
    const comments = await rows<{ c: string }>(
      `SELECT col_description('diagnosis.transcripts'::regclass, ordinal_position) AS c FROM information_schema.columns WHERE table_schema = 'diagnosis' AND table_name = 'transcripts' AND column_name = 'transcript_text'`,
    );
    expect(comments[0]?.c).toMatch(/^CONFIDENTIAL/);
  });

  test('the domain vocabularies equal their named CHECK constraints (D-1, D-9, D-13)', async () => {
    const same = async (constraint: string, list: readonly string[]) => {
      expect((await literalsOf(constraint)).sort(), constraint).toEqual([...list].sort());
    };
    await same('diagnostic_cases_status_check', CASE_STATUSES);
    await same('ai_analyses_outcome_check', ANALYSIS_OUTCOMES);
    await same('human_reviews_outcome_check', ANALYSIS_OUTCOMES);
    await same('human_reviews_status_check', REVIEW_STATUSES);
    await same('media_assets_retention_policy_check', MEDIA_RETENTION_POLICIES);
    await same('media_assets_deletion_status_check', MEDIA_DELETION_STATUSES);
    await same('media_assets_processing_status_check', MEDIA_PROCESSING_STATUSES);
  });

  test('the case status has no default and an unknown value is refused by name', async () => {
    const error = await rejection(
      db().transaction((tx) =>
        tx.query(
          'INSERT INTO diagnosis.diagnostic_cases (id, user_id, property_id, status) VALUES ($1, $2, $3, $4)',
          [newId(), newId(), newId(), 'SERVICE_REQUESTED'],
        ),
      ),
    );
    expect(constraintOf(error)).toBe('diagnostic_cases_status_check');
  });

  test('FIX-DIAG-005 decision 3: DIY_RESOLVED is refused by the database too (no do-it-yourself outcome in Wave 2)', async () => {
    for (const value of ['DIY_RESOLVED', 'ESCALATED']) {
      const error = await rejection(
        db().transaction((tx) =>
          tx.query(
            'INSERT INTO diagnosis.diagnostic_cases (id, user_id, property_id, status) VALUES ($1, $2, $3, $4)',
            [newId(), newId(), newId(), value],
          ),
        ),
      );
      expect(constraintOf(error), value).toBe('diagnostic_cases_status_check');
    }
    expect(CASE_STATUSES as readonly string[]).not.toContain('DIY_RESOLVED');
  });

  test('FIX-DIAG-005 migration 0028: a guidance reference is both-or-none and only on a completed safety review', async () => {
    const make = async (): Promise<string> =>
      db().transaction(async (tx) => {
        const c = await createCase(tx);
        const review = await humanReviewRepository.createReview(tx, {
          diagnosticCaseId: c.case.id,
          requestedAt: new Date(),
        });
        return review.id;
      });
    const update = (id: string, set: string, params: unknown[] = []) =>
      db().transaction((tx) =>
        tx.query(`UPDATE diagnosis.human_reviews SET ${set} WHERE id = $1`, [
          id,
          ...params,
        ] as never[]),
      );
    const complete =
      "status = 'COMPLETED', outcome = 'SAFETY_ESCALATION', completed_at = now(), reviewer_user_id = gen_random_uuid()";
    // one half alone, a malformed id, a negative version, a review that is not completed, and a
    // completed review with another outcome are each refused by name
    const cases: readonly [string, string, unknown[]][] = [
      ['id only', `${complete}, safety_guidance_id = 'TEST_GUIDANCE'`, []],
      ['version only', `${complete}, safety_guidance_version = 1`, []],
      ['bad id', `${complete}, safety_guidance_id = 'lower', safety_guidance_version = 1`, []],
      [
        'negative version',
        `${complete}, safety_guidance_id = 'TEST_GUIDANCE', safety_guidance_version = -1`,
        [],
      ],
      ['not completed', "safety_guidance_id = 'TEST_GUIDANCE', safety_guidance_version = 1", []],
      [
        'another outcome',
        "status = 'COMPLETED', outcome = 'RESULT_READY', completed_at = now(), reviewer_user_id = gen_random_uuid(), safety_guidance_id = 'TEST_GUIDANCE', safety_guidance_version = 1",
        [],
      ],
    ];
    for (const [label, set, params] of cases) {
      const id = await make();
      const error = await rejection(update(id, set, params));
      expect(constraintOf(error), label).toMatch(/human_reviews_(safety_guidance|completed)_check/);
    }
    const ok = await make();
    await update(
      ok,
      `${complete}, safety_guidance_id = 'TEST_GUIDANCE', safety_guidance_version = 0`,
    );
    const [row] = await rows<{ safety_guidance_id: string; safety_guidance_version: number }>(
      'SELECT safety_guidance_id, safety_guidance_version FROM diagnosis.human_reviews WHERE id = $1',
      [ok],
    );
    expect(row).toEqual({ safety_guidance_id: 'TEST_GUIDANCE', safety_guidance_version: 0 });
  });
});
