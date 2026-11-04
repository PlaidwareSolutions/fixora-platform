import * as testing from '@fixora/platform-database/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import { createMemorySink } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { analysisRepository } from './analysis-repository.js';
import { diagnosticCaseRepository as repository } from './case-repository.js';
import {
  NEEDLE_ANSWER,
  NEEDLE_NOTES,
  NEEDLE_TRANSCRIPT,
  analysisInput,
  appRejection,
  createCase,
  newId,
  registerVersions,
  rejection,
  type TestHandle,
  closeTestDatabase,
  openTestDatabase,
} from './diagnosis.test-support.js';
import { humanReviewRepository } from './review-repository.js';

/**
 * The failure tests of FIX-DIAG-001: a rolled-back write leaves nothing; a write that fails after
 * the case row was updated rolls the whole save back; a conflicting version is refused with the
 * stable conflict code; and no log line of the handle carries an answer, a transcript or reviewer
 * notes (domain specification section 19, requirement "Observability").
 */
describe('FIX-DIAG-001: rollback and logging', () => {
  const sink = createMemorySink();
  let handle: TestHandle | undefined;
  const db = (): Database => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(work);

  beforeAll(async () => {
    handle = await openTestDatabase(testing, sink);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('a unit of work that throws after writing leaves no case, answer, analysis or review', async () => {
    const ids = { case: newId() };
    const boom = new Error('rollback on purpose');
    const error = await rejection(
      inTx(async (tx) => {
        const created = await repository.createCase(tx, {
          id: ids.case,
          userId: newId(),
          propertyId: newId(),
        });
        await repository.saveCase(tx, {
          case: { id: created.case.id, status: 'SUBMITTED', version: 1 },
          intakeAnswers: [{ questionKey: 'q.one', answer: NEEDLE_ANSWER, answeredAt: new Date() }],
        });
        const versions = await registerVersions(tx);
        await analysisRepository.recordAnalysis(tx, analysisInput(created.case.id, versions));
        await humanReviewRepository.createReview(tx, {
          diagnosticCaseId: created.case.id,
          requestedAt: new Date(),
        });
        throw boom;
      }),
    );
    expect(error).toBe(boom);
    expect(await inTx((tx) => repository.loadCase(tx, ids.case))).toBeUndefined();
    const counts = await inTx((tx) =>
      tx.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM diagnosis.ai_analyses WHERE diagnostic_case_id = $1',
        [ids.case],
      ),
    );
    expect(counts.rows[0]?.n).toBe('0');
  });

  test('a child write that fails after the case row moved rolls the whole save back', async () => {
    const created = await inTx((tx) => createCase(tx));
    const error = await appRejection(
      inTx((tx) =>
        repository.saveCase(tx, {
          case: { id: created.case.id, status: 'SUBMITTED', version: 1 },
          intakeAnswers: [{ questionKey: 'q.one', answer: 'fine', answeredAt: new Date() }],
          mediaAssets: [
            {
              kind: 'new',
              asset: {
                id: newId(),
                objectClass: 'audio',
                bucket: 'fixture-bucket',
                contentType: 'audio/mp4',
                sizeBytes: 5,
                retentionPolicy: 'DIAGNOSTIC_RAW_MEDIA',
                uploadedBy: newId(),
              },
            },
          ],
          transcripts: [
            {
              id: newId(),
              mediaAssetId: newId(),
              revision: 1,
              text: NEEDLE_TRANSCRIPT,
              sourceType: 'HUMAN_REVIEWED',
              modelVersionId: null,
              confidence: null,
              recordedAt: new Date(),
            },
          ],
        }),
      ),
    );
    expect(error.code).toBe('DIAGNOSIS_WRITE_REJECTED');
    const after = await inTx((tx) => repository.loadCase(tx, created.case.id));
    expect(after?.case).toMatchObject({ status: 'DRAFT', version: 1 });
    expect([after?.intakeAnswers, after?.mediaAssets, after?.transcripts]).toEqual([[], [], []]);
  });

  test('a conflicting version is refused with VERSION_CONFLICT (409) and no partial row', async () => {
    const created = await inTx((tx) => createCase(tx));
    await inTx((tx) =>
      repository.saveCase(tx, { case: { id: created.case.id, status: 'SUBMITTED', version: 1 } }),
    );
    const error = await appRejection(
      inTx((tx) =>
        repository.saveCase(tx, {
          case: { id: created.case.id, status: 'SUBMITTED', version: 1 },
          intakeAnswers: [{ questionKey: 'q.x', answer: 'x', answeredAt: new Date() }],
        }),
      ),
    );
    expect(error).toMatchObject({ code: 'VERSION_CONFLICT', status: 409 });
    expect((await inTx((tx) => repository.loadCase(tx, created.case.id)))?.intakeAnswers).toEqual(
      [],
    );
  });

  test('no log line carries an answer, a transcript or reviewer notes, or an object key', async () => {
    const c = await inTx((tx) => createCase(tx));
    const bucketNeedle = 'needle-bucket-name';
    const media = {
      id: newId(),
      objectClass: 'original' as const,
      bucket: bucketNeedle,
      contentType: 'video/mp4',
      sizeBytes: 9,
      retentionPolicy: 'DIAGNOSTIC_RAW_MEDIA' as const,
      uploadedBy: newId(),
    };
    await inTx((tx) =>
      repository.saveCase(tx, {
        case: { id: c.case.id, status: 'DRAFT', version: 1 },
        intakeAnswers: [{ questionKey: 'q.leak', answer: NEEDLE_ANSWER, answeredAt: new Date() }],
        mediaAssets: [{ kind: 'new', asset: media }],
        transcripts: [
          {
            id: newId(),
            mediaAssetId: media.id,
            revision: 1,
            text: NEEDLE_TRANSCRIPT,
            sourceType: 'HUMAN_REVIEWED',
            modelVersionId: null,
            confidence: null,
            recordedAt: new Date(),
          },
        ],
      }),
    );
    const review = await inTx((tx) =>
      humanReviewRepository.createReview(tx, {
        diagnosticCaseId: c.case.id,
        requestedAt: new Date(),
      }),
    );
    await inTx((tx) =>
      humanReviewRepository.saveReview(tx, {
        id: review.id,
        version: 1,
        status: 'IN_PROGRESS',
        reviewerUserId: newId(),
        outcome: null,
        reviewerNotes: NEEDLE_NOTES,
        completedAt: null,
      }),
    );
    // a failing write whose parameters hold the needles
    await rejection(
      inTx((tx) =>
        repository.saveCase(tx, {
          case: { id: c.case.id, status: 'DRAFT', version: 2 },
          transcripts: [
            {
              id: newId(),
              mediaAssetId: newId(),
              revision: 1,
              text: NEEDLE_TRANSCRIPT,
              sourceType: 'HUMAN_REVIEWED',
              modelVersionId: null,
              confidence: null,
              recordedAt: new Date(),
            },
          ],
        }),
      ),
    );
    expect(sink.records.length).toBeGreaterThan(0);
    const text = JSON.stringify(sink.records);
    for (const needle of [
      NEEDLE_ANSWER,
      NEEDLE_TRANSCRIPT,
      NEEDLE_NOTES,
      bucketNeedle,
      `diagnostics/${c.case.id}`,
    ]) {
      expect(text.includes(needle), needle).toBe(false);
    }
  });
});
