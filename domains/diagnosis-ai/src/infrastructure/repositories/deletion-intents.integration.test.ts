import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { ANONYMISED_USER_ID } from '../../domain/value-objects/deletion.js';
import { deletionRepository } from './deletion-repository.js';
import {
  type TestHandle,
  closeTestDatabase,
  constraintOf,
  newId,
  openTestDatabase,
  rejection,
} from './diagnosis.test-support.js';

/**
 * Migration `0044` (FIX-DIAG-008, ADR-0017) on a real PostgreSQL: the intent table's guard (identity
 * fixed, one-way state moves, final once DELETED, one open intent per asset and per user), the relaxed
 * media guard (the uploader link is erased only by the delete) and the repository statements.
 */
describe('FIX-DIAG-008 deletion intents (migration 0044)', () => {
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

  async function seedAsset(policy = 'DIAGNOSTIC_RAW_MEDIA') {
    const userId = newId();
    const caseId = newId();
    const assetId = randomUUID();
    await sql(
      "INSERT INTO diagnosis.diagnostic_cases (id, user_id, property_id, status) VALUES ($1, $2, $3, 'CLOSED')",
      [caseId, userId, newId()],
    );
    await sql(
      "INSERT INTO diagnosis.media_assets (id, owner_entity_id, bucket, object_key, content_type, size_bytes, retention_policy, uploaded_by) VALUES ($1, $2, 'fixture-bucket', $3, 'video/mp4', 5, $4, $5)",
      [assetId, caseId, `diagnostics/${caseId}/original/${assetId}`, policy, userId],
    );
    return { userId, caseId, assetId };
  }
  const insertIntent = (assetId: string, userId: string, scope = 'MEDIA_ASSET') =>
    sql(
      `INSERT INTO diagnosis.deletion_intents (user_id, scope, media_asset_id, reason, requested_at)
       VALUES ($1, $2, $3, 'ACCOUNT_DELETION', now()) RETURNING id`,
      [userId, scope, scope === 'MEDIA_ASSET' ? assetId : null],
    ).then((r) => (r.rows[0] as { id: string }).id);

  test('one open intent per asset; a second is refused until the first is final', async () => {
    const a = await seedAsset();
    await insertIntent(a.assetId, a.userId);
    expect(constraintOf(await rejection(insertIntent(a.assetId, a.userId)))).toBe(
      'deletion_intents_open_asset_key',
    );
  });

  test('a media intent names its asset and a personal-data intent does not; expiry is a media reason', async () => {
    const a = await seedAsset();
    expect(
      constraintOf(
        await rejection(
          sql(
            "INSERT INTO diagnosis.deletion_intents (user_id, scope, reason, requested_at) VALUES ($1, 'MEDIA_ASSET', 'ACCOUNT_DELETION', now())",
            [a.userId],
          ),
        ),
      ),
    ).toBe('deletion_intents_scope_asset_check');
    expect(
      constraintOf(
        await rejection(
          sql(
            "INSERT INTO diagnosis.deletion_intents (user_id, scope, reason, requested_at) VALUES ($1, 'PERSONAL_DATA', 'RETENTION_EXPIRY', now())",
            [a.userId],
          ),
        ),
      ),
    ).toBe('deletion_intents_expiry_scope_check');
  });

  test('state moves are one-way: no jump to CLEARED without a window, no move out of DELETED, no skipping to DELETED', async () => {
    const a = await seedAsset();
    const id = await insertIntent(a.assetId, a.userId);
    // CLEARED needs the window and the decision instant
    expect(
      constraintOf(
        await rejection(
          sql("UPDATE diagnosis.deletion_intents SET state = 'CLEARED' WHERE id = $1", [id]),
        ),
      ),
    ).toBe('deletion_intents_cleared_window_check');
    // a request cannot be deleted without being cleared
    expect(
      constraintOf(
        await rejection(
          sql(
            "UPDATE diagnosis.deletion_intents SET state = 'DELETED', deleted_at = now(), user_id = NULL WHERE id = $1",
            [id],
          ),
        ),
      ),
    ).toBe('deletion_intents_state_move');
    const cleared = await db().transaction((tx) =>
      deletionRepository.applyClearance(tx, {
        id,
        generation: 1,
        windowEndsAt: new Date(),
        decidedAt: new Date(),
      }),
    );
    expect(cleared?.state).toBe('CLEARED');
    const done = await db().transaction((tx) =>
      deletionRepository.markIntentDeleted(tx, { id, deletedAt: new Date() }),
    );
    expect(done).toMatchObject({ state: 'DELETED', userId: null });
    // final: nothing moves a DELETED intent, and no row is ever deleted
    expect(
      constraintOf(
        await rejection(
          sql('UPDATE diagnosis.deletion_intents SET version = 9 WHERE id = $1', [id]),
        ),
      ),
    ).toBe('deletion_intents_final');
    expect(
      constraintOf(
        await rejection(sql('DELETE FROM diagnosis.deletion_intents WHERE id = $1', [id])),
      ),
    ).toBe('deletion_intents_no_delete');
  });

  test('identity columns are fixed, and the user link is erased only by the delete', async () => {
    const a = await seedAsset();
    const id = await insertIntent(a.assetId, a.userId);
    for (const change of [
      "reason = 'RETENTION_EXPIRY'",
      `user_id = '${newId()}'`,
      "created_at = now() - interval '1 day'",
    ]) {
      expect(
        constraintOf(
          await rejection(
            sql(`UPDATE diagnosis.deletion_intents SET ${change} WHERE id = $1`, [id]),
          ),
        ),
        change,
      ).toBe('deletion_intents_identity_fixed');
    }
  });

  test('a veto freezes the intent, from REQUESTED or CLEARED; only a veto can be re-opened, at the next generation', async () => {
    const a = await seedAsset();
    const id = await insertIntent(a.assetId, a.userId);
    const wrongGeneration = await db().transaction((tx) =>
      deletionRepository.applyVeto(tx, { id, generation: 2 }),
    );
    expect(wrongGeneration).toBeUndefined(); // stale: another generation's decision changes nothing
    const vetoed = await db().transaction((tx) =>
      deletionRepository.applyVeto(tx, { id, generation: 1 }),
    );
    expect(vetoed?.state).toBe('VETOED');
    // a clearance after a veto does not apply
    expect(
      await db().transaction((tx) =>
        deletionRepository.applyClearance(tx, {
          id,
          generation: 1,
          windowEndsAt: new Date(),
          decidedAt: new Date(),
        }),
      ),
    ).toBeUndefined();
    // the guard refuses a re-open that does not advance the generation
    expect(
      constraintOf(
        await rejection(
          sql("UPDATE diagnosis.deletion_intents SET state = 'REQUESTED' WHERE id = $1", [id]),
        ),
      ),
    ).toBe('deletion_intents_state_move');
    const at = new Date();
    const reopened = await db().transaction((tx) =>
      deletionRepository.reopen(tx, { id, generation: 1, requestedAt: at }),
    );
    expect(reopened).toMatchObject({ state: 'REQUESTED', generation: 2, windowEndsAt: null });
    expect(reopened?.requestedAt.getTime()).toBe(at.getTime());
  });

  test('the protocol fields move only on the transitions that move them (generation, requested_at, window, decision instant)', async () => {
    const a = await seedAsset();
    const id = await insertIntent(a.assetId, a.userId);
    const fields = (change: string) =>
      sql(`UPDATE diagnosis.deletion_intents SET ${change} WHERE id = $1`, [id]);
    // within REQUESTED nothing of the protocol moves
    for (const change of [
      'generation = 2',
      "requested_at = now() + interval '1 day'",
      "window_ends_at = now() + interval '1 day'",
      'decided_at = now()',
    ]) {
      expect(constraintOf(await rejection(fields(change))), change).toBe(
        'deletion_intents_fields_fixed',
      );
    }
    // a clearance may set the window and the instant, not the generation or the requested-at
    expect(
      constraintOf(
        await rejection(
          fields("state = 'CLEARED', window_ends_at = now(), decided_at = now(), generation = 2"),
        ),
      ),
    ).toBe('deletion_intents_fields_fixed');
    await db().transaction((tx) =>
      deletionRepository.applyClearance(tx, {
        id,
        generation: 1,
        windowEndsAt: new Date(),
        decidedAt: new Date(),
      }),
    );
    // within CLEARED, and on a veto, none moves
    expect(
      constraintOf(await rejection(fields("window_ends_at = now() + interval '1 year'"))),
    ).toBe('deletion_intents_fields_fixed');
    expect(constraintOf(await rejection(fields("decided_at = now() + interval '1 year'")))).toBe(
      'deletion_intents_fields_fixed',
    );
    expect(constraintOf(await rejection(fields("state = 'VETOED', window_ends_at = NULL")))).toBe(
      'deletion_intents_fields_fixed',
    );
    expect(constraintOf(await rejection(fields("state = 'VETOED', generation = 2")))).toBe(
      'deletion_intents_fields_fixed',
    );
    // the veto itself, which changes none of them, is allowed; so is the re-open that moves them all
    await db().transaction((tx) => deletionRepository.applyVeto(tx, { id, generation: 1 }));
    expect(constraintOf(await rejection(fields('generation = 2')))).toBe(
      'deletion_intents_fields_fixed',
    );
    expect(
      constraintOf(
        await rejection(fields("state = 'REQUESTED', generation = 2, window_ends_at = now()")),
      ),
    ).toBe('deletion_intents_fields_fixed');
    const reopened = await db().transaction((tx) =>
      deletionRepository.reopen(tx, { id, generation: 1, requestedAt: new Date() }),
    );
    expect(reopened).toMatchObject({ generation: 2, state: 'REQUESTED', windowEndsAt: null });
  });

  test('truncating the table is refused', async () => {
    expect(constraintOf(await rejection(sql('TRUNCATE diagnosis.deletion_intents')))).toBe(
      'deletion_intents_no_delete',
    );
  });

  test('the media guard keeps the uploader fixed except when the asset is marked DELETED', async () => {
    const a = await seedAsset();
    expect(
      constraintOf(
        await rejection(
          sql('UPDATE diagnosis.media_assets SET uploaded_by = $2 WHERE id = $1', [
            a.assetId,
            newId(),
          ]),
        ),
      ),
    ).toBe('media_assets_identity_fixed');
    await sql(
      "UPDATE diagnosis.media_assets SET deletion_status = 'DELETION_PENDING' WHERE id = $1",
      [a.assetId],
    );
    await db().transaction((tx) =>
      deletionRepository.markAssetDeleted(tx, {
        id: a.assetId,
        anonymisedUserId: ANONYMISED_USER_ID,
      }),
    );
    const row = await sql(
      'SELECT deletion_status, uploaded_by FROM diagnosis.media_assets WHERE id = $1',
      [a.assetId],
    );
    expect(row.rows[0]).toEqual({ deletion_status: 'DELETED', uploaded_by: ANONYMISED_USER_ID });
  });

  test('retention intents skip derived media, other statuses and young cases, and never a locked row twice', async () => {
    const raw = await seedAsset();
    const derived = await seedAsset('DIAGNOSTIC_DERIVED');
    await sql(
      "UPDATE diagnosis.diagnostic_cases SET status_changed_at = now() - interval '2 days' WHERE id = ANY($1::uuid[])",
      [[raw.caseId, derived.caseId] as unknown as string],
    );
    const cutoff = new Date(Date.now() - 24 * 3_600_000);
    const first = await db().transaction((tx) =>
      deletionRepository.recordRetentionIntents(tx, {
        cutoff,
        batchSize: 1000,
        requestedAt: new Date(),
      }),
    );
    expect(first.map((i) => i.mediaAssetId)).toContain(raw.assetId);
    expect(first.map((i) => i.mediaAssetId)).not.toContain(derived.assetId);
    const again = await db().transaction((tx) =>
      deletionRepository.recordRetentionIntents(tx, {
        cutoff,
        batchSize: 1000,
        requestedAt: new Date(),
      }),
    );
    expect(again.map((i) => i.mediaAssetId)).not.toContain(raw.assetId);
  });

  test('marking an asset deleted changes exactly one row, or throws so the transaction rolls back', async () => {
    const a = await seedAsset();
    // not DELETION_PENDING: nothing to mark
    await expect(
      db().transaction((tx) =>
        deletionRepository.markAssetDeleted(tx, {
          id: a.assetId,
          anonymisedUserId: ANONYMISED_USER_ID,
        }),
      ),
    ).rejects.toThrow(TypeError);
    await expect(
      db().transaction((tx) =>
        deletionRepository.markAssetDeleted(tx, {
          id: randomUUID(),
          anonymisedUserId: ANONYMISED_USER_ID,
        }),
      ),
    ).rejects.toThrow(TypeError);
  });

  test('the media-use flag is recorded once per user and consent type', async () => {
    const userId = newId();
    const record = () =>
      db().transaction((tx) =>
        deletionRepository.recordMediaUseBlock(tx, {
          userId,
          consentType: 'media_capture',
          blockedAt: new Date(),
        }),
      );
    expect(await record()).toBe(true);
    expect(await record()).toBe(false);
    expect(
      await db().transaction((tx) =>
        deletionRepository.isMediaUseBlocked(tx, userId, 'media_capture'),
      ),
    ).toBe(true);
    expect(
      await db().transaction((tx) =>
        deletionRepository.isMediaUseBlocked(tx, userId, 'audio_narration'),
      ),
    ).toBe(false);
  });
});
