import { randomUUID } from 'node:crypto';

import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import {
  HOME_KEYS,
  allow,
  createPropertyCall,
  homeRowCounts,
  homeowner,
} from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  activeUser,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-HOME-002 failure tests (requirement, Failure Tests; plan section 1.5) through the real
 * pipeline and PostgreSQL: the database unavailable for the request transaction (503, nothing
 * written), a failure after the audit write (no change, no audit row, no idempotency record; the
 * same key then applies once), and a request that outlives its deadline (`API_REQUEST_TIMEOUT`),
 * whose late commit a retry with the same key replays. The request deadline is shortened here.
 * FIX-HOME-005 (plan D7, section 1.2.4) adds the same failure after the audit write on a privileged
 * geography command and on a waitlist join, each asserting no outbox row either.
 */
describe('FIX-HOME-002 failure paths through the API', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };

  beforeAll(async () => {
    api = await startIdentityApi({ requestTimeoutMs: 1500 });
  });

  afterAll(async () => {
    await api?.close();
  });

  afterEach(() => {
    a().faults.unavailable(undefined);
    a().faults.onStatement(undefined);
    a().faults.beforeCommit(undefined);
  });

  async function owner() {
    const found = await homeowner(a());
    allow(a(), [{ principal: found.principal, keys: HOME_KEYS }]);
    return found;
  }

  test('the request transaction unavailable: 503 DATABASE_UNAVAILABLE, nothing written', async () => {
    const { principal, householdId } = await owner();
    a().faults.onStatement((sql) => {
      if (sql.includes('platform.idempotency_records')) throw new AppError(DATABASE_UNAVAILABLE);
    });
    const before = await homeRowCounts(a().admin);
    const refused = await createPropertyCall(a(), principal, householdId);
    expect([refused.status, refused.code]).toEqual([503, 'DATABASE_UNAVAILABLE']);
    a().faults.onStatement(undefined);
    expect(await homeRowCounts(a().admin)).toEqual(before);
  });

  test('a database failure mid-command (after the audit write) leaves no partial write; the same key then applies once', async () => {
    const { principal, householdId } = await owner();
    const created = await createPropertyCall(a(), principal, householdId);
    const id = created.data.property_id as string;
    let auditWritten = false;
    a().faults.onStatement((sql) => {
      if (sql.includes('INSERT INTO platform.audit_events')) auditWritten = true;
    });
    a().faults.beforeCommit(() => {
      if (auditWritten) throw new Error('injected failure after the audit write');
    });
    const before = await homeRowCounts(a().admin);
    const send = () =>
      a().call({
        operationId: 'addPropertySystem',
        method: 'POST',
        path: `/api/v1/properties/${id}/systems`,
        principal,
        key: 'home-after-audit-0001',
        body: { expected_version: 1, category_key: 'plumbing' },
      });
    const failed = await send();
    expect([failed.status, failed.code]).toEqual([500, 'INTERNAL_UNEXPECTED']);
    expect(auditWritten).toBe(true);
    expect(await homeRowCounts(a().admin)).toEqual(before);
    a().faults.onStatement(undefined);
    a().faults.beforeCommit(undefined);
    const retried = await send();
    expect(retried.status).toBe(201);
    expect(retried.headers.get('idempotency-replayed')).toBeNull();
    const after = await homeRowCounts(a().admin);
    // the system, its provenance row and its fact; one audit row; one idempotency record
    expect(after).toEqual({
      home: before.home + 3,
      audit: before.audit + 1,
      idempotency: before.idempotency + 1,
      // FIX-HOME-004: PROPERTY_SYSTEM_ADDED, once
      outbox: before.outbox + 1,
    });
  });

  test('a request that outlives its deadline answers API_REQUEST_TIMEOUT; its late commit is replayed by a retry with the same key', async () => {
    const { principal, householdId } = await owner();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let armed = true;
    a().faults.onStatement(async (sql) => {
      if (armed && sql.includes('INSERT INTO platform.audit_events')) {
        armed = false;
        await held;
      }
    });
    const key = 'home-deadline-key-0001';
    const timedOut = await createPropertyCall(a(), principal, householdId, { key });
    expect([timedOut.status, timedOut.code]).toEqual([503, 'API_REQUEST_TIMEOUT']);
    release();
    // the transaction outlives the deadline and commits; a retry replays it
    let retried = await createPropertyCall(a(), principal, householdId, { key });
    for (
      let attempt = 0;
      attempt < 50 && retried.code === 'IDEMPOTENCY_REQUEST_IN_PROGRESS';
      attempt += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      retried = await createPropertyCall(a(), principal, householdId, { key });
    }
    expect(retried.status).toBe(201);
    expect(retried.headers.get('idempotency-replayed')).toBe('true');
    const properties = await a().admin.rows<{ id: string }>(
      'SELECT id::text AS id FROM home.properties WHERE household_id = $1',
      [householdId],
    );
    expect(properties.map((row) => row.id)).toEqual([retried.data.property_id]);
  });

  /**
   * FIX-HOME-005 D7: a failure after the audit statement of `send`'s command leaves no `home`,
   * audit, outbox or idempotency row; the same key then applies once (one audit row, no outbox row:
   * FIX-HOME-006 commands append no event).
   */
  async function failsAfterAuditThenAppliesOnce(send: () => Promise<CallResult>): Promise<void> {
    let auditWritten = false;
    a().faults.onStatement((sql) => {
      if (sql.includes('INSERT INTO platform.audit_events')) auditWritten = true;
    });
    a().faults.beforeCommit(() => {
      if (auditWritten) throw new Error('injected failure after the audit write');
    });
    const before = await homeRowCounts(a().admin);
    const failed = await send();
    expect([failed.status, failed.code, auditWritten]).toEqual([500, 'INTERNAL_UNEXPECTED', true]);
    expect(await homeRowCounts(a().admin)).toEqual(before);
    a().faults.onStatement(undefined);
    a().faults.beforeCommit(undefined);
    const retried = await send();
    expect(retried.status).toBeLessThan(300);
    expect(retried.headers.get('idempotency-replayed')).toBeNull();
    const after = await homeRowCounts(a().admin);
    expect([after.audit, after.idempotency, after.outbox]).toEqual([
      before.audit + 1,
      before.idempotency + 1,
      before.outbox,
    ]);
    expect((await send()).headers.get('idempotency-replayed')).toBe('true');
  }

  test('FIX-HOME-005: a geography command failing after its audit write leaves nothing; the same key then applies once', async () => {
    const admin = await activeUser(a());
    allow(a(), [{ principal: admin.principal, keys: ['geography.manage'] }]);
    await failsAfterAuditThenAppliesOnce(() =>
      a().call({
        operationId: 'renameCommunity',
        method: 'POST',
        path: '/api/v1/manage/communities/4d91008d-9742-4c88-b259-c1b701ff7f1b',
        principal: admin.principal,
        key: 'home-geography-after-audit-0001',
        body: { expected_version: 1, display_name: 'Failure fixture community' },
      }),
    );
  });

  test('FIX-HOME-005: a waitlist join failing after its audit write leaves nothing; the same key then applies once', async () => {
    const user = await activeUser(a());
    allow(a(), [{ principal: user.principal, keys: ['waitlist.join'] }]);
    await runWithContext({ correlation_id: `fixture-consent-${randomUUID()}` }, () =>
      a().faults.transaction((tx) =>
        a().application.commands.grantConsent(tx, {
          actor: { type: 'user', userId: user.userId },
          consentType: 'waitlist',
        }),
      ),
    );
    await failsAfterAuditThenAppliesOnce(() =>
      a().call({
        operationId: 'joinWaitlist',
        method: 'POST',
        path: '/api/v1/waitlist-entries',
        principal: user.principal,
        key: 'home-join-after-audit-0001',
        body: { postal_code: '99781' },
      }),
    );
  });
});
