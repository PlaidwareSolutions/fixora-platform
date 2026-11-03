import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import { DATABASE_UNAVAILABLE, type Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { AppError } from '@fixora/platform-errors';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { SYSTEM_ID, TEST_REGISTRY } from '../../domain/value-objects/fixtures.test-support.js';
import { createTrustRiskFacade } from '../../contracts/public.js';
import { retentionHoldRepository } from '../../infrastructure/repositories/retention-hold-repository.js';
import {
  appRejection,
  connectTestDatabase,
} from '../../infrastructure/repositories/risk.test-support.js';
import { auditReads, inRequest, newUser } from './application.integration.test-support.js';
import { observed, operations } from './operations.test-support.js';

/**
 * The FIX-RISK-002 retention hold commands and the hold query against a real PostgreSQL
 * (decisions D5 and D6; AC-10 and AC-11; FD-14 F-6; ADR-0011 S6): place, query, release and query
 * again through the commands and the facade, each change with its one audit row in the same
 * transaction; a refused release writes nothing; the hold query throws rather than answer "not
 * held" when it cannot read. Reasons appear only on the audit row and the hold, never in a log.
 */

const PLACE_REASON = 'Litigation notice received';
const RELEASE_REASON = 'Matter closed by counsel';

const { auditRowsFor, auditRowsOf } = auditReads(readAuditEvents);

describe('FIX-RISK-002 retention hold commands against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };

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

  const declared = createDeclaredPolicies([]);
  const subject = () => ({ type: 'property', id: randomUUID() });
  const facade = (seen = observed()) =>
    createTrustRiskFacade({
      database: db(),
      declared,
      logger: seen.logger,
      telemetry: seen.telemetry,
      serviceVersion: 'risk002-test',
    });

  test('AC-11: place, query (held), release, query (not held), through the commands and the facade', async () => {
    const seen = observed();
    const ops = operations(seen, { declared });
    const target = subject();
    const placer = newUser();
    const releaser = newUser();

    await expect(
      inRequest(db(), (tx) => ops.getHolds.handle(tx, { subject: target })),
    ).resolves.toEqual({ held: false, holds: [] });

    const placed = await inRequest(db(), (tx) =>
      ops.place.handle(tx, { subject: target, kind: 'legal', reason: PLACE_REASON, actor: placer }),
    );
    expect(placed).toMatchObject({ kind: 'legal', state: 'ACTIVE', version: 1 });
    const held = await inRequest(db(), (tx) => ops.getHolds.handle(tx, { subject: target }));
    expect(held).toEqual({
      held: true,
      holds: [{ id: placed.id, kind: 'legal', placedAt: placed.placedAt, version: 1 }],
    });
    await expect(facade().getRetentionHolds({ subject: target })).resolves.toEqual(held);

    const released = await inRequest(db(), (tx) =>
      ops.release.handle(tx, {
        holdId: placed.id,
        expectedVersion: placed.version,
        reason: RELEASE_REASON,
        actor: releaser,
      }),
    );
    expect(released).toMatchObject({ id: placed.id, state: 'RELEASED', version: 2 });
    await expect(facade().getRetentionHolds({ subject: target })).resolves.toEqual({
      held: false,
      holds: [],
    });

    const rows = await auditRowsFor(db(), placed.id);
    expect(
      rows.map((row) => [
        row.actor_id,
        row.action,
        row.resource_type,
        row.reason,
        row.before_summary,
        row.after_summary,
      ]),
    ).toEqual([
      [
        placer.id,
        'retention-hold.place',
        'retention_hold',
        PLACE_REASON,
        null,
        { state: 'ACTIVE', kind: 'legal' },
      ],
      [
        releaser.id,
        'retention-hold.release',
        'retention_hold',
        RELEASE_REASON,
        { state: 'ACTIVE', kind: 'legal' },
        { state: 'RELEASED', kind: 'legal' },
      ],
    ]);
    const logged = JSON.stringify(seen.sink.records);
    expect(logged).not.toContain(PLACE_REASON);
    expect(logged).not.toContain(RELEASE_REASON);
    expect(logged).not.toContain(target.id);
  });

  test('a subject with two holds stays held until both are released', async () => {
    const ops = operations(observed(), { declared });
    const target = subject();
    const legal = await inRequest(db(), (tx) =>
      ops.place.handle(tx, {
        subject: target,
        kind: 'legal',
        reason: PLACE_REASON,
        actor: newUser(),
      }),
    );
    const claim = await inRequest(db(), (tx) =>
      ops.place.handle(tx, {
        subject: target,
        kind: 'claim',
        reason: PLACE_REASON,
        actor: newUser(),
      }),
    );
    await inRequest(db(), (tx) =>
      ops.release.handle(tx, {
        holdId: legal.id,
        expectedVersion: legal.version,
        reason: RELEASE_REASON,
        actor: newUser(),
      }),
    );
    const result = await facade().getRetentionHolds({ subject: target });
    expect(result.held).toBe(true);
    expect(result.holds.map((hold) => [hold.id, hold.kind])).toEqual([[claim.id, 'claim']]);
  });

  test('a hold placed under an upper-case uuid is found under the canonical id; padded ids are refused', async () => {
    // Review finding: subject ids matched by exact text, so this lookup answered "not held".
    const ops = operations(observed(), { declared });
    const canonical = randomUUID();
    const placed = await inRequest(db(), (tx) =>
      ops.place.handle(tx, {
        subject: { type: 'user', id: canonical.toUpperCase() },
        kind: 'legal',
        reason: PLACE_REASON,
        actor: newUser(),
      }),
    );
    const result = await facade().getRetentionHolds({ subject: { type: 'user', id: canonical } });
    expect(result).toMatchObject({ held: true, holds: [{ id: placed.id }] });
    await expect(
      inRequest(db(), (tx) =>
        ops.getHolds.handle(tx, { subject: { type: 'user', id: canonical.toUpperCase() } }),
      ),
    ).resolves.toMatchObject({ held: true });

    const padded = randomUUID();
    await expect(
      inRequest(db(), (tx) =>
        ops.place.handle(tx, {
          subject: { type: 'user', id: `${padded} ` },
          kind: 'legal',
          reason: PLACE_REASON,
          actor: newUser(),
        }),
      ),
    ).rejects.toThrow(TypeError);
    await expect(
      facade().getRetentionHolds({ subject: { type: 'user', id: ` ${padded}` } }),
    ).rejects.toThrow(TypeError);
  });

  test('a release without a reason, of a released hold or at a stale version writes nothing', async () => {
    const ops = operations(observed(), { declared });
    const target = subject();
    const placed = await inRequest(db(), (tx) =>
      ops.place.handle(tx, {
        subject: target,
        kind: 'claim',
        reason: PLACE_REASON,
        actor: newUser(),
      }),
    );
    for (const reason of [undefined, '   ', 'line\nbreak']) {
      const error = await appRejection(
        inRequest(db(), (tx) =>
          ops.release.handle(tx, {
            holdId: placed.id,
            expectedVersion: placed.version,
            reason,
            actor: newUser(),
          }),
        ),
      );
      expect(error.code).toBe('RISK_TRANSITION_REASON_REQUIRED');
    }
    const stale = await appRejection(
      inRequest(db(), (tx) =>
        ops.release.handle(tx, {
          holdId: placed.id,
          expectedVersion: placed.version + 1,
          reason: RELEASE_REASON,
          actor: newUser(),
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await auditRowsFor(db(), placed.id)).toHaveLength(1);

    const released = await inRequest(db(), (tx) =>
      ops.release.handle(tx, {
        holdId: placed.id,
        expectedVersion: placed.version,
        reason: RELEASE_REASON,
        actor: newUser(),
      }),
    );
    const again = await appRejection(
      inRequest(db(), (tx) =>
        ops.release.handle(tx, {
          holdId: placed.id,
          expectedVersion: released.version,
          reason: RELEASE_REASON,
          actor: newUser(),
        }),
      ),
    );
    expect(again.code).toBe('RETENTION_HOLD_TRANSITION_INVALID');
    expect(await auditRowsFor(db(), placed.id)).toHaveLength(2);
    const unknown = await appRejection(
      inRequest(db(), (tx) =>
        ops.release.handle(tx, {
          holdId: randomUUID(),
          expectedVersion: 1,
          reason: RELEASE_REASON,
          actor: newUser(),
        }),
      ),
    );
    expect(unknown.code).toBe('RETENTION_HOLD_NOT_FOUND');
  });

  test('a hold is placed only by a user with a reason; no system actor places one (FD-14 F-6)', async () => {
    const ops = operations(observed(), {
      declared,
      systemActors: { registry: TEST_REGISTRY, keys: ['test.trust-risk-job'] },
    });
    const target = subject();
    const user = newUser();
    const bySystem = await appRejection(
      inRequest(db(), (tx) =>
        ops.place.handle(tx, {
          subject: target,
          kind: 'legal',
          reason: PLACE_REASON,
          actor: { type: 'system', id: SYSTEM_ID },
        }),
      ),
    );
    expect(bySystem.code).toBe('RISK_ACTOR_NOT_PERMITTED');
    const noReason = await appRejection(
      inRequest(db(), (tx) =>
        ops.place.handle(tx, { subject: target, kind: 'legal', reason: '', actor: user }),
      ),
    );
    expect(noReason.code).toBe('RISK_TRANSITION_REASON_REQUIRED');
    expect(await db().transaction((tx) => retentionHoldRepository.isHeld(tx, target))).toBe(false);
    expect(await auditRowsOf(db(), user.id)).toEqual([]);
    expect(await auditRowsOf(db(), SYSTEM_ID)).toEqual([]);
  });

  test('the hold answer is a snapshot: a hold placed after it returns is not reflected (OD-RISK-002-04)', async () => {
    // Review finding: pins the documented absence of a check-then-act guarantee. The facade's read
    // holds no lock once it returns, so a hold committed while the caller still acts on "not held"
    // is neither blocked nor seen by that answer; only a new query sees it.
    const ops = operations(observed(), { declared });
    const target = subject();
    await db().transaction(async (caller) => {
      const answer = await facade().getRetentionHolds({ subject: target });
      expect(answer.held).toBe(false);
      await inRequest(db(), (tx) =>
        ops.place.handle(tx, {
          subject: target,
          kind: 'legal',
          reason: PLACE_REASON,
          actor: newUser(),
        }),
      );
      expect(answer.held).toBe(false);
      await caller.query('SELECT 1');
    });
    await expect(facade().getRetentionHolds({ subject: target })).resolves.toMatchObject({
      held: true,
    });
  });

  test('AC-10: an audit failure after the place or release leaves neither the change nor a row', async () => {
    const target = subject();
    const ops = operations(observed(), { declared });
    const failing = operations(observed(), {
      declared,
      audit: () => Promise.reject(new Error('audit store down')),
    });
    await expect(
      inRequest(db(), (tx) =>
        failing.place.handle(tx, {
          subject: target,
          kind: 'legal',
          reason: PLACE_REASON,
          actor: newUser(),
        }),
      ),
    ).rejects.toThrow('audit store down');
    expect(await db().transaction((tx) => retentionHoldRepository.isHeld(tx, target))).toBe(false);

    const placed = await inRequest(db(), (tx) =>
      ops.place.handle(tx, {
        subject: target,
        kind: 'legal',
        reason: PLACE_REASON,
        actor: newUser(),
      }),
    );
    await expect(
      inRequest(db(), (tx) =>
        failing.release.handle(tx, {
          holdId: placed.id,
          expectedVersion: placed.version,
          reason: RELEASE_REASON,
          actor: newUser(),
        }),
      ),
    ).rejects.toThrow('audit store down');
    const stored = await db().transaction((tx) => retentionHoldRepository.load(tx, placed.id));
    expect(stored).toMatchObject({ state: 'ACTIVE', version: placed.version });
    expect(await auditRowsFor(db(), placed.id)).toHaveLength(1);
  });

  test('AC-11: the facade hold query throws on a broken database handle, never "not held"', async () => {
    const seen = observed();
    const broken = createTrustRiskFacade({
      database: { transaction: () => Promise.reject(new AppError(DATABASE_UNAVAILABLE)) },
      declared,
      logger: seen.logger,
      telemetry: seen.telemetry,
      serviceVersion: 'risk002-test',
    });
    const error = await appRejection(broken.getRetentionHolds({ subject: subject() }));
    expect(error.code).toBe(DATABASE_UNAVAILABLE.code);
    expect(error.retryable).toBe(true);

    const closing = connectTestDatabase();
    await closing.close();
    const closed = createTrustRiskFacade({
      database: closing,
      declared,
      logger: seen.logger,
      telemetry: seen.telemetry,
      serviceVersion: 'risk002-test',
    });
    await expect(closed.getRetentionHolds({ subject: subject() })).rejects.toBeDefined();
  });
});
