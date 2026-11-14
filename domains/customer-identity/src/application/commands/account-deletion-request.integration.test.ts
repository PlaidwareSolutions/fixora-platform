import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  assertSingleDomainWrites,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { IDENTITY } from './application.test-support.js';
import {
  EVENT_CONTRACTS,
  type Harness,
  codeOf,
  createHarness,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import {
  UNRESOLVED_RETENTION_HOLDS,
  createCustomerIdentityWorker,
} from '../../contracts/application.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-ID-006 Part A against a real PostgreSQL: `RequestAccountDeletion`, `CancelAccountDeletion`,
 * `GetAccountDeletionStatus`, `GetConsentHistory` and the workflow's selection predicate (plan D2,
 * D5, D7 and D8; AC-02 to AC-03, AC-08, AC-09). Nothing here is a reading of OD-0011-2: the
 * workflow's fixture rule is test-only.
 */

describe('FIX-ID-006 Part A deletion requests and consent history against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let recording: RecordingDatabase | undefined;
  let harness: Harness | undefined;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const as = (userId: string) => ({ type: 'user' as const, userId });
  const states = async (userId: string): Promise<readonly string[]> =>
    (
      await db().transaction((tx) =>
        tx.query<{ state: string }>(
          'SELECT state FROM identity.deletion_requests WHERE user_id = $1 ORDER BY requested_at, id',
          [userId],
        ),
      )
    ).rows.map((row) => row.state);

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
    recording = recordTransactionWrites(database);
    harness = createHarness(recording);
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('a request is recorded with one audit row and one event, writes only identity, platform audit and outbox, and a repeat returns the earlier one', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const first = await h().run((tx) =>
      h().app.commands.requestAccountDeletion(tx, { actor: as(user.userId) }),
    );
    const created = valueOf(first);
    expect(created.outcome).toBe('created');
    expect(created.data.state).toBe('REQUESTED');
    expect(first.tables).toEqual([
      'identity.deletion_requests',
      'platform.audit_events',
      'platform.outbox_events',
    ]);
    assertSingleDomainWrites(recording?.writes ?? [], { domain: 'identity' });

    const again = await h().run((tx) =>
      h().app.commands.requestAccountDeletion(tx, { actor: as(user.userId) }),
    );
    expect(valueOf(again).outcome).toBe('unchanged');
    expect(valueOf(again).data.deletion_request_id).toBe(created.data.deletion_request_id);
    expect(again.tables).toEqual([]);
    expect(await states(user.userId)).toEqual(['REQUESTED']);

    const audit = await readAuditEvents(db(), { actorId: user.userId });
    expect(
      audit
        .filter((row) => row.action.startsWith('identity.deletion_request'))
        .map((r) => r.action),
    ).toEqual(['identity.deletion_request.request']);
    const events = await readOutboxEvents(db(), { aggregateId: created.data.deletion_request_id });
    expect(events.map((event) => event.event_type)).toEqual([
      'fixora.customer_identity.account_deletion_requested',
    ]);
    // AC-09: no content anywhere in the event
    expect(JSON.stringify(events[0]?.payload_json)).not.toMatch(/@|name|address/i);
    // the user is untouched: a request closes nothing and erases nothing
    const after = await db().transaction((tx) =>
      tx.query<{ status: string; erased_at: Date | null }>(
        'SELECT status, erased_at FROM identity.users WHERE id = $1',
        [user.userId],
      ),
    );
    expect(after.rows[0]).toMatchObject({ status: 'ACTIVE', erased_at: null });
  });

  test('closing opens a deletion request (origin CLOSURE, event origin CLOSURE); a closed holder who cancels it can ask again; a cancel with no open request is NOT_FOUND', async () => {
    const closed = await userAt(h(), 'CLOSED');
    expect(await states(closed.userId)).toEqual(['REQUESTED']);
    // a request while one is open returns the earlier one and writes nothing
    const again = await h().run((tx) =>
      h().app.commands.requestAccountDeletion(tx, { actor: as(closed.userId) }),
    );
    expect(valueOf(again).outcome).toBe('unchanged');
    expect(await states(closed.userId)).toEqual(['REQUESTED']);
    valueOf(
      await h().run((tx) =>
        h().app.commands.cancelAccountDeletion(tx, { actor: as(closed.userId) }),
      ),
    );
    const reasked = valueOf(
      await h().run((tx) =>
        h().app.commands.requestAccountDeletion(tx, { actor: as(closed.userId) }),
      ),
    );
    expect(reasked.outcome).toBe('created');
    expect(await states(closed.userId)).toEqual(['CANCELLED', 'REQUESTED']);
    const events = await readOutboxEvents(db(), { aggregateId: reasked.data.deletion_request_id });
    expect(events.map((event) => (event.payload_json as { origin?: string }).origin)).toEqual([
      'REQUEST',
    ]);
    const active = await userAt(h(), 'ACTIVE');
    const none = await h().run((tx) =>
      h().app.commands.cancelAccountDeletion(tx, { actor: as(active.userId) }),
    );
    expect(codeOf(none)).toBe('IDENTITY_DELETION_REQUEST_NOT_FOUND');
  });

  test('HIGH review: closing while an explicit request is open keeps exactly one request, writes no second audit row and no second event', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const made = valueOf(
      await h().run((tx) =>
        h().app.commands.requestAccountDeletion(tx, { actor: as(user.userId) }),
      ),
    );
    const requestAudits = async () =>
      (await readAuditEvents(db(), { actorId: user.userId })).filter(
        (row) => row.action === 'identity.deletion_request.request',
      ).length;
    const requestEvents = async () =>
      (await readOutboxEvents(db(), { aggregateId: made.data.deletion_request_id })).length;
    expect([await requestAudits(), await requestEvents()]).toEqual([1, 1]);
    valueOf(
      await h().run((tx) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: as(user.userId),
          body: { expected_version: user.version },
        }),
      ),
    );
    expect(await states(user.userId)).toEqual(['REQUESTED']);
    expect([await requestAudits(), await requestEvents()]).toEqual([1, 1]);
    const origin = await db().transaction((tx) =>
      tx.query<{ origin: string }>(
        'SELECT origin FROM identity.deletion_requests WHERE user_id = $1',
        [user.userId],
      ),
    );
    expect(origin.rows).toEqual([{ origin: 'REQUEST' }]);
  });

  test('a request can be cancelled before it is due, then asked for again; the body must be empty', async () => {
    const user = await userAt(h(), 'ACTIVE');
    valueOf(
      await h().run((tx) =>
        h().app.commands.requestAccountDeletion(tx, { actor: as(user.userId) }),
      ),
    );
    const bad = await h().run((tx) =>
      h().app.commands.cancelAccountDeletion(tx, { actor: as(user.userId), body: { x: 1 } }),
    );
    expect(codeOf(bad)).toBe('IDENTITY_REQUEST_INVALID');
    const cancelled = valueOf(
      await h().run((tx) => h().app.commands.cancelAccountDeletion(tx, { actor: as(user.userId) })),
    );
    expect(cancelled.data.state).toBe('CANCELLED');
    expect(cancelled.data.version).toBe(2);
    const events = await readOutboxEvents(db(), {
      aggregateId: cancelled.data.deletion_request_id,
    });
    expect(events.map((event) => event.event_type).sort()).toEqual([
      'fixora.customer_identity.account_deletion_cancelled',
      'fixora.customer_identity.account_deletion_requested',
    ]);
    const second = valueOf(
      await h().run((tx) =>
        h().app.commands.requestAccountDeletion(tx, { actor: as(user.userId) }),
      ),
    );
    expect(second.outcome).toBe('created');
    expect(second.data.deletion_request_id).not.toBe(cancelled.data.deletion_request_id);
    expect(await states(user.userId)).toEqual(['CANCELLED', 'REQUESTED']);
  });

  test('AC-08: the status read is the acting user only; another user sees none', async () => {
    const a = await userAt(h(), 'ACTIVE');
    const b = await userAt(h(), 'ACTIVE');
    valueOf(
      await h().run((tx) => h().app.commands.requestAccountDeletion(tx, { actor: as(a.userId) })),
    );
    const own = await h().app.queries.getAccountDeletionStatus(a.userId);
    expect(own.request?.state).toBe('REQUESTED');
    expect(await h().app.queries.getAccountDeletionStatus(b.userId)).toEqual({ request: null });
  });

  test('the database guard refuses a forbidden move, a rewrite of the identity columns and a delete; a held request reads as due', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const made = valueOf(
      await h().run((tx) =>
        h().app.commands.requestAccountDeletion(tx, { actor: as(user.userId) }),
      ),
    );
    const id = made.data.deletion_request_id;
    const attempt = (sql: string): Promise<unknown> =>
      db()
        .transaction((tx) => tx.query(sql, [id]))
        .then(
          () => 'accepted',
          () => 'refused',
        );
    expect(
      await attempt(
        "UPDATE identity.deletion_requests SET state = 'COMPLETED', completed_at = now() WHERE id = $1",
      ),
    ).toBe('refused');
    expect(
      await attempt(
        'UPDATE identity.deletion_requests SET user_id = gen_random_uuid() WHERE id = $1',
      ),
    ).toBe('refused');
    expect(await attempt('DELETE FROM identity.deletion_requests WHERE id = $1')).toBe('refused');
    // Part B's moves are legal at the database: REQUESTED -> DUE -> HELD, shown to the person as DUE
    expect(
      await attempt(
        "UPDATE identity.deletion_requests SET state = 'DUE', due_at = now() WHERE id = $1",
      ),
    ).toBe('accepted');
    expect(
      await attempt("UPDATE identity.deletion_requests SET state = 'HELD' WHERE id = $1"),
    ).toBe('accepted');
    expect((await h().app.queries.getAccountDeletionStatus(user.userId)).request?.state).toBe(
      'DUE',
    );
    const cancel = await h().run((tx) =>
      h().app.commands.cancelAccountDeletion(tx, { actor: as(user.userId) }),
    );
    expect(codeOf(cancel)).toBe('IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE');
  });

  test('AC-03 and plan D7: with no rule the workflow publishes nothing; with the fixture rule only a closed user with an open request, whether asked for or opened by closing, becomes due, and the request moves to DUE', async () => {
    const worker = (rule?: { delayMs: number }) =>
      createCustomerIdentityWorker({
        database: db(),
        logger: createLogger({ identity: IDENTITY, sink: createMemorySink() }),
        telemetry: NOOP_TELEMETRY,
        outbox: createOutbox({ contracts: EVENT_CONTRACTS }),
        retentionHolds: UNRESOLVED_RETENTION_HOLDS,
        accountDeletion: { intervalMs: 3_600_000, runBoundMs: 60_000 },
        ...(rule === undefined ? {} : { fixtureDeletionRule: rule }),
      });
    const run = (rule?: { delayMs: number }) =>
      runWithContext({ correlation_id: randomUUID() }, () =>
        worker(rule).accountDeletionJob.run({
          signal: new AbortController().signal,
          correlationId: randomUUID(),
          runBoundMs: 60_000,
          boundReached: () => false,
        }),
      );
    const due = async (userId: string) =>
      (await readOutboxEvents(db(), { aggregateId: userId })).filter((event) =>
        event.event_type.endsWith('user_deletion_due'),
      );
    const requestThenClose = async (): Promise<string> => {
      const u = await userAt(h(), 'ACTIVE');
      valueOf(
        await h().run((tx) => h().app.commands.requestAccountDeletion(tx, { actor: as(u.userId) })),
      );
      valueOf(
        await h().run((tx) =>
          h().app.commands.closeOwnAccount(tx, {
            actor: as(u.userId),
            body: { expected_version: u.version },
          }),
        ),
      );
      return u.userId;
    };
    const requested = await requestThenClose();
    const openNotClosed = (await userAt(h(), 'ACTIVE')).userId;
    valueOf(
      await h().run((tx) =>
        h().app.commands.requestAccountDeletion(tx, { actor: as(openNotClosed) }),
      ),
    );
    // counsel round 14: closing alone opens the request (origin CLOSURE)
    const closureOnly = (await userAt(h(), 'CLOSED')).userId;
    // a closed holder cancels the request their closure opened: the account stays closed, never due
    const closedThenCancelled = (await userAt(h(), 'CLOSED')).userId;
    valueOf(
      await h().run((tx) =>
        h().app.commands.cancelAccountDeletion(tx, { actor: as(closedThenCancelled) }),
      ),
    );

    const deferred = await run();
    expect(deferred.summary).toEqual({ deferred: 'OD-0011-2' });
    expect(await due(requested)).toEqual([]);

    const published = await run({ delayMs: 0 });
    expect(published.outcome).toBe('succeeded');
    expect(await due(requested)).toHaveLength(1);
    expect(await states(requested)).toEqual(['DUE']);
    expect(await due(closureOnly)).toHaveLength(1);
    expect(await states(closureOnly)).toEqual(['DUE']);
    for (const other of [openNotClosed, closedThenCancelled]) {
      expect(await due(other)).toEqual([]);
    }
    expect(await states(openNotClosed)).toEqual(['REQUESTED']);
    expect(await states(closedThenCancelled)).toEqual(['CANCELLED']);
    const origins = async (userId: string) =>
      (
        await db().transaction((tx) =>
          tx.query<{ origin: string }>(
            'SELECT origin FROM identity.deletion_requests WHERE user_id = $1',
            [userId],
          ),
        )
      ).rows.map((row) => row.origin);
    expect(await origins(requested)).toEqual(['REQUEST']);
    expect(await origins(closureOnly)).toEqual(['CLOSURE']);
    // a second run publishes nothing more: the request is no longer REQUESTED
    await run({ delayMs: 0 });
    expect(await due(requested)).toHaveLength(1);
    // too late to cancel
    const late = await h().run((tx) =>
      h().app.commands.cancelAccountDeletion(tx, { actor: as(requested) }),
    );
    expect(codeOf(late)).toBe('IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE');
  });

  test('AC-01: the consent history lists every grant and withdrawal, oldest first, for the acting user only', async () => {
    const user = await userAt(h(), 'ACTIVE');
    const other = await userAt(h(), 'ACTIVE');
    const consent = (type: string, verb: 'grantConsent' | 'withdrawConsent', who = user.userId) =>
      h().run((tx) => h().app.commands[verb](tx, { actor: as(who), consentType: type }));
    valueOf(await consent('media_capture', 'grantConsent'));
    valueOf(await consent('marketing', 'grantConsent'));
    valueOf(await consent('media_capture', 'withdrawConsent'));
    valueOf(await consent('waitlist', 'grantConsent', other.userId));
    const history = (await h().app.queries.getConsentHistory(user.userId)).history;
    expect(history.map((row) => [row.consent_type, row.status])).toEqual([
      ['media_capture', 'GRANTED'],
      ['marketing', 'GRANTED'],
      ['media_capture', 'WITHDRAWN'],
    ]);
    const effective = (await h().app.queries.getEffectiveConsent(user.userId)).consents;
    expect(effective.find((row) => row.consent_type === 'media_capture')?.status).toBe('WITHDRAWN');
  });
});
