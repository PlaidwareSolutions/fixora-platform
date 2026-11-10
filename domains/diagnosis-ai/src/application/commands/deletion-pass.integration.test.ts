import { randomUUID } from 'node:crypto';

import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import * as testing from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type DeletionRepository,
  deletionRepository,
} from '../../infrastructure/repositories/deletion-repository.js';
import {
  type TestHandle,
  closeTestDatabase,
  newId,
  openTestDatabase,
  testOutbox,
} from '../../infrastructure/repositories/diagnosis.test-support.js';
import { runHardDeletePass } from './deletion-operations.js';

/**
 * FIX-DIAG-008 on a real PostgreSQL: a crash between the storage delete and the commit (the
 * transaction that marks the intent DELETED fails after the object is gone). The intent and the
 * asset are untouched by the rollback, the next pass finds the object absent, counts that as
 * success and ends the intent DELETED exactly once (one event, one audit record).
 */
const HARD = { type: 'system' as const, id: systemActorId('diagnosis.hard-delete', SYSTEM_ACTORS) };
const NOW = new Date('2027-03-01T12:00:00Z');

describe('FIX-DIAG-008 the hard-delete pass survives a crash after the storage delete', () => {
  let handle: TestHandle | undefined;
  const db = () => {
    if (handle === undefined) throw new Error('database not initialised');
    return handle.database;
  };
  const sql = (text: string, params: readonly (string | number | Date | null)[] = []) =>
    db().transaction((tx) => tx.query(text, params));
  beforeAll(async () => {
    handle = await openTestDatabase(testing);
  });
  afterAll(async () => {
    await closeTestDatabase(handle);
  });

  test('the object is gone, the rollback keeps the intent CLEARED, the retry completes once', async () => {
    const store = createMemoryObjectStore();
    const userId = newId();
    const caseId = newId();
    const assetId = randomUUID();
    const key = `diagnostics/${caseId}/original/${assetId}`;
    await sql(
      "INSERT INTO diagnosis.diagnostic_cases (id, user_id, property_id, status) VALUES ($1, $2, $3, 'CLOSED')",
      [caseId, userId, newId()],
    );
    await sql(
      "INSERT INTO diagnosis.media_assets (id, owner_entity_id, bucket, object_key, content_type, size_bytes, retention_policy, uploaded_by, deletion_status) VALUES ($1, $2, $3, $4, 'video/mp4', 5, 'DIAGNOSTIC_RAW_MEDIA', $5, 'DELETION_PENDING')",
      [assetId, caseId, store.bucket, key, userId],
    );
    store.put(key, { contentType: 'video/mp4', sizeBytes: 5 });
    const intentId = (
      (
        await sql(
          "INSERT INTO diagnosis.deletion_intents (user_id, scope, media_asset_id, reason, requested_at) VALUES ($1, 'MEDIA_ASSET', $2, 'ACCOUNT_DELETION', $3) RETURNING id",
          [userId, assetId, new Date(NOW.getTime() - 48 * 3_600_000)],
        )
      ).rows[0] as { id: string }
    ).id;
    await db().transaction((tx) =>
      deletionRepository.applyClearance(tx, {
        id: intentId,
        generation: 1,
        windowEndsAt: new Date(NOW.getTime() - 3_600_000),
        decidedAt: new Date(NOW.getTime() - 3_600_000),
      }),
    );

    let crash = true;
    const crashing: DeletionRepository = {
      ...deletionRepository,
      async markIntentDeleted(tx, input) {
        if (crash) throw new Error('simulated crash after the storage delete');
        return deletionRepository.markIntentDeleted(tx, input);
      },
    };
    const pass = () =>
      runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
        runHardDeletePass(
          { outbox: testOutbox(), repository: crashing, database: db(), clock: () => NOW },
          { actor: HARD, store, storageTimeoutMs: 5000, batchSize: 10 },
        ),
      );
    const state = async () =>
      (
        await sql(
          'SELECT i.state, m.deletion_status FROM diagnosis.deletion_intents i JOIN diagnosis.media_assets m ON m.id = i.media_asset_id WHERE i.id = $1',
          [intentId],
        )
      ).rows[0] as { state: string; deletion_status: string };
    const events = async () =>
      Number(
        (
          (
            await sql(
              "SELECT count(*)::text AS n FROM platform.outbox_events WHERE aggregate_id = $1 AND event_type = 'fixora.diagnosis_ai.diagnosis_media_deleted'",
              [intentId],
            )
          ).rows[0] as { n: string }
        ).n,
      );
    const audits = async () =>
      Number(
        (
          (
            await sql(
              "SELECT count(*)::text AS n FROM platform.audit_events WHERE action = 'diagnosis.deletion.completed'",
            )
          ).rows[0] as { n: string }
        ).n,
      );

    const first = await pass();
    expect(first).toMatchObject({ deleted: 0, retained: 1 });
    expect(
      (await store.inspect(key, { correlationId: randomUUID(), cancellation: NEVER_CANCELLED }))
        .exists,
    ).toBe(false);
    expect(await state()).toEqual({ state: 'CLEARED', deletion_status: 'DELETION_PENDING' });
    expect(await events()).toBe(0);
    const auditsBefore = await audits();

    crash = false;
    const second = await pass();
    expect(second).toMatchObject({ deleted: 1, retained: 0 });
    expect(await state()).toEqual({ state: 'DELETED', deletion_status: 'DELETED' });
    expect(await events()).toBe(1);
    expect(await audits()).toBe(auditsBefore + 1);
    // the object was asked for twice and absent counted as success
    expect(store.deleted()).toEqual([key, key]);
    // a third pass has nothing to do
    expect(await pass()).toMatchObject({ examined: 0, deleted: 0 });
    expect(await events()).toBe(1);
  });
});
