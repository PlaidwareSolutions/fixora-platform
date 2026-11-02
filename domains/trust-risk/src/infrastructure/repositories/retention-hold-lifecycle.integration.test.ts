import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { RESERVED_LOG_KEYS } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { RetentionHoldAggregate } from '../../domain/aggregates/retention-hold.js';
import type { SubjectReference } from '../../domain/value-objects/identifiers.js';
import { type LifecycleHarness, lifecycleHarness } from './lifecycle.test-support.js';
import { SYSTEM_ACTOR, newUser, retentionHoldRepository } from './policy-fixtures.test-support.js';
import {
  appRejection,
  connectTestDatabase,
  newId,
  recordingTransaction,
} from './risk.test-support.js';

/**
 * The `RetentionHold` lifecycle against a real PostgreSQL (FIX-RISK-003 decisions D10, D11, D14
 * and D15; AC-08): a hold is placed with a kind, a subject and a reason and released with a
 * reason; `RELEASED` is terminal, so a second release is `RETENTION_HOLD_TRANSITION_INVALID` and
 * leaves the release record as it was; a missing reason is refused before any write; no hold
 * expires. Each refusal logs one `warn` line with `hold_id` and `hold_kind` only, never the
 * subject or a reason, and counts once.
 */

const PLACE_REASON = 'Claim reference recorded by the claims team';
const RELEASE_REASON = 'Claim closed and the litigation period ended';
const HOLD_FIELDS = new Set(['error_code', 'operation', 'hold_id', 'hold_kind']);

describe('FIX-RISK-003 RetentionHold lifecycle against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const inTx = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> => db().transaction(fn);
  const loadHold = (id: string) => inTx((tx) => retentionHoldRepository.load(tx, id));
  const newSubject = (): SubjectReference => ({ type: 'work-order', id: newId() });

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const place = (harness: LifecycleHarness, subject: SubjectReference, kind = 'legal') =>
    inTx((tx) =>
      harness.holds.place(tx, {
        subject,
        kind,
        reason: PLACE_REASON,
        placedBy: newUser(),
        at: new Date(),
      }),
    );

  const release = (
    harness: LifecycleHarness,
    hold: RetentionHoldAggregate,
    reason: unknown = RELEASE_REASON,
  ) =>
    inTx((tx) =>
      harness.holds.release(tx, {
        expected: { id: hold.id, version: hold.version },
        releasedBy: newUser(),
        at: new Date(),
        reason,
      }),
    );

  const expectOneRefusal = (
    harness: LifecycleHarness,
    operation: string,
    code: string,
    subject: SubjectReference,
    fields: { hold_id?: string; hold_kind?: string } = {},
  ) => {
    const lines = harness.refusals();
    expect(lines).toHaveLength(1);
    const line = lines[0];
    if (line === undefined) throw new Error('no refusal line');
    expect(line).toMatchObject({ level: 'warn', error_code: code, operation, ...fields });
    for (const key of Object.keys(line)) {
      if (!RESERVED_LOG_KEYS.has(key)) expect(HOLD_FIELDS.has(key)).toBe(true);
    }
    const text = JSON.stringify(line);
    expect(text).not.toContain(subject.id);
    expect(text).not.toContain(PLACE_REASON);
    expect(text).not.toContain(RELEASE_REASON);
    expect(harness.refusalCounts()).toEqual([`${operation}/${code}`]);
  };

  test('place with kind, subject and reason, then release with a reason: both records', async () => {
    const harness = lifecycleHarness();
    const subject = newSubject();
    const placer = newUser();
    const placed = await inTx((tx) =>
      harness.holds.place(tx, {
        subject,
        kind: 'claim',
        reason: PLACE_REASON,
        placedBy: placer,
        at: new Date(),
      }),
    );
    expect(placed.hold).toMatchObject({
      state: 'ACTIVE',
      kind: 'claim',
      subject,
      reason: PLACE_REASON,
    });
    expect(placed.record).toMatchObject({
      operation: 'place',
      holdId: placed.hold.id,
      kind: 'claim',
      subject,
      before: null,
      after: 'ACTIVE',
      reason: PLACE_REASON,
      actor: placer,
    });
    expect(await inTx((tx) => retentionHoldRepository.isHeld(tx, subject))).toBe(true);
    const released = await release(harness, placed.hold);
    expect(released.hold.state).toBe('RELEASED');
    expect(released.hold.release?.reason).toBe(RELEASE_REASON);
    expect(released.record).toMatchObject({
      operation: 'release',
      before: 'ACTIVE',
      after: 'RELEASED',
    });
    expect(await inTx((tx) => retentionHoldRepository.isHeld(tx, subject))).toBe(false);
    expect(harness.refusals()).toEqual([]);
  });

  test('a release stamped before the placement (clock skew) succeeds at the placement instant', async () => {
    const harness = lifecycleHarness();
    const placedAt = new Date();
    const placed = await inTx((tx) =>
      harness.holds.place(tx, {
        subject: newSubject(),
        kind: 'claim',
        reason: PLACE_REASON,
        placedBy: newUser(),
        at: placedAt,
      }),
    );
    expect(placed.hold.placedAt).toEqual(placedAt);
    const released = await inTx((tx) =>
      harness.holds.release(tx, {
        expected: { id: placed.hold.id, version: placed.hold.version },
        releasedBy: newUser(),
        at: new Date(placedAt.getTime() - 50),
        reason: RELEASE_REASON,
      }),
    );
    expect(released.hold.state).toBe('RELEASED');
    expect(released.hold.release?.releasedAt).toEqual(placedAt);
    expect(released.record.at).toEqual(placedAt);
    expect((await loadHold(placed.hold.id))?.release?.releasedAt).toEqual(placedAt);
    expect(harness.refusals()).toEqual([]);
    expect(harness.refusalCounts()).toEqual([]);
  });

  test('a placement without a reason is RISK_TRANSITION_REASON_REQUIRED before any statement', async () => {
    const harness = lifecycleHarness();
    const subject = newSubject();
    const statements: string[] = [];
    const error = await appRejection(
      inTx((tx) =>
        harness.holds.place(recordingTransaction(tx, statements), {
          subject,
          kind: 'legal',
          reason: '   ',
          placedBy: newUser(),
          at: new Date(),
        }),
      ),
    );
    expect(error.code).toBe('RISK_TRANSITION_REASON_REQUIRED');
    expect(statements).toEqual([]);
    expect(await inTx((tx) => retentionHoldRepository.isHeld(tx, subject))).toBe(false);
    expectOneRefusal(harness, 'place', 'RISK_TRANSITION_REASON_REQUIRED', subject, {
      hold_kind: 'legal',
    });
  });

  test('a system actor may neither place nor release a hold (D11)', async () => {
    const harness = lifecycleHarness();
    const subject = newSubject();
    const placeError = await appRejection(
      inTx((tx) =>
        harness.holds.place(tx, {
          subject,
          kind: 'legal',
          reason: PLACE_REASON,
          placedBy: SYSTEM_ACTOR,
          at: new Date(),
        }),
      ),
    );
    expect(placeError.code).toBe('RISK_ACTOR_NOT_PERMITTED');
    const { hold } = await place(harness, subject);
    const releaseError = await appRejection(
      inTx((tx) =>
        harness.holds.release(tx, {
          expected: { id: hold.id, version: hold.version },
          releasedBy: SYSTEM_ACTOR,
          at: new Date(),
          reason: RELEASE_REASON,
        }),
      ),
    );
    expect(releaseError.code).toBe('RISK_ACTOR_NOT_PERMITTED');
    expect((await loadHold(hold.id))?.state).toBe('ACTIVE');
  });

  test('a release without a reason is refused and the hold stays ACTIVE', async () => {
    const harness = lifecycleHarness();
    const subject = newSubject();
    const { hold } = await place(harness, subject);
    const error = await appRejection(release(harness, hold, ''));
    expect(error.code).toBe('RISK_TRANSITION_REASON_REQUIRED');
    expect(await loadHold(hold.id)).toEqual(hold);
    expectOneRefusal(harness, 'release', 'RISK_TRANSITION_REASON_REQUIRED', subject, {
      hold_id: hold.id,
      hold_kind: 'legal',
    });
  });

  test('a second release is RETENTION_HOLD_TRANSITION_INVALID and the release record is intact', async () => {
    const harness = lifecycleHarness();
    const subject = newSubject();
    const { hold } = await place(harness, subject, 'claim');
    const released = await release(harness, hold);
    const stored = await loadHold(hold.id);
    const error = await appRejection(release(harness, released.hold, 'Released again'));
    expect(error.code).toBe('RETENTION_HOLD_TRANSITION_INVALID');
    expect(error.details).toEqual({ from: 'RELEASED', operation: 'release' });
    expect(await loadHold(hold.id)).toEqual(stored);
    expectOneRefusal(harness, 'release', 'RETENTION_HOLD_TRANSITION_INVALID', subject, {
      hold_id: hold.id,
      hold_kind: 'claim',
    });
  });

  test('a stale expected version is VERSION_CONFLICT and an unknown hold RETENTION_HOLD_NOT_FOUND', async () => {
    const harness = lifecycleHarness();
    const subject = newSubject();
    const { hold } = await place(harness, subject);
    const stale = await appRejection(release(harness, { ...hold, version: hold.version + 1 }));
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(stale.details).toEqual({ current_version: hold.version });
    expect((await loadHold(hold.id))?.state).toBe('ACTIVE');
    const missing = await appRejection(release(harness, { ...hold, id: newId() }));
    expect(missing.code).toBe('RETENTION_HOLD_NOT_FOUND');
    expect(harness.refusalCounts()).toEqual([
      'release/VERSION_CONFLICT',
      'release/RETENTION_HOLD_NOT_FOUND',
    ]);
  });

  test('no hold expires: the lifecycle has place and release only, and a hold has no expiry field', async () => {
    const harness = lifecycleHarness();
    expect(Object.keys(harness.holds).sort()).toEqual(['place', 'release']);
    const { hold } = await place(harness, newSubject());
    for (const key of Object.keys(hold)) expect(key).not.toMatch(/expir|duration|until|ttl/i);
  });
});
