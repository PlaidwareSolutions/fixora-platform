import {
  type Authorizer,
  type AuthenticationProvider,
  authenticate,
  authorize,
  definePermission,
} from '@fixora/platform-auth';
import {
  createFakeAuthenticationProvider,
  createFakeAuthorizer,
} from '@fixora/platform-auth/testing';
import { SecretValue } from '@fixora/platform-config';
import {
  type Database,
  type QueryRow,
  type Transaction,
  createDatabase,
  databaseSection,
} from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { recordAuditEvent } from './record.js';
import { readAuditEvents } from './testing.js';

/** The test-only probe table of the sample privileged operation, in a marked approved schema. */
const PROBE_TABLE = 'operations.sec003_probe_case';

/**
 * Real PostgreSQL proof of FIX-SEC-003 (AC-01, AC-03) against the dedicated test database named
 * by `DATABASE_URL`, under the marker guard shared with the database package's suites. Fails
 * closed: no variable, an invalid URL, an unreachable server or an approved schema without the test
 * marker fails the suite; nothing is skipped. Everything the suite creates is removed afterwards.
 */
const UNSET =
  'DATABASE_URL must name the dedicated integration-test database (postgres://...); the FIX-SEC-003 integration suite fails closed without it';

function testDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL;
  if (raw === undefined || raw === '') throw new Error(UNSET);
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(raw);
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}; ${UNSET}`);
  return outcome.value;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

async function appRejection(promise: Promise<unknown>): Promise<AppError> {
  const error = await rejection(promise);
  if (isAppError(error)) return error;
  throw new Error(`expected an AppError, got ${String(error)}`, { cause: error });
}

/** A test-only privileged permission; no business permission is declared anywhere. */
const CLOSE_CASE = definePermission({
  key: 'fixture.probe-case.close',
  owner: 'FIX-SEC-003',
  description: 'Close a probe case in the FIX-SEC-003 integration suite.',
});

const TOKEN = 'fixture-token-operator';
const SUBJECT = 'fixture-operator-subject';
/**
 * The operator's internal User id (ADR-0012 R3). Mapping the subject to it is Customer & Identity's
 * (FIX-ID-002); the sample action stands in with a fixed mapping, and the subject never reaches a row.
 */
const OPERATOR_USER_ID = '4d2c1b1a-0c9e-4a7f-8e2b-00000000a0f1';
const USER_IDS: ReadonlyMap<string, string> = new Map([[SUBJECT, OPERATOR_USER_ID]]);

interface SampleInput {
  readonly authorization: string;
  readonly caseId: string;
  readonly reason: string;
}

interface SampleDeps {
  readonly database: Database;
  readonly provider: AuthenticationProvider;
  readonly authorizer: Authorizer;
  /** Lets a test replace the transaction the audit write sees, to force the audit insert to fail. */
  readonly auditTransaction?: (tx: Transaction) => Transaction;
}

/**
 * The test-only privileged sample action of AC-01: authenticate (FIX-PLAT-004), authorise
 * (FIX-PLAT-005), then change the probe row and record its audit event in ONE transaction. The
 * audit package neither authorises nor opens the transaction; it only writes in the one it is given.
 */
async function closeProbeCase(input: SampleInput, deps: SampleDeps): Promise<string> {
  const principal = await authenticate({ authorization: input.authorization }, deps);
  const action = await authorize(
    { principal, permission: CLOSE_CASE, resource: { type: 'probe_case', id: input.caseId } },
    deps,
  );
  return deps.database.transaction(async (tx) => {
    const changed = await tx.query(
      `UPDATE ${PROBE_TABLE} SET state = 'closed' WHERE id = $1 AND state = 'open'`,
      [input.caseId],
    );
    if (changed.rowCount !== 1) throw new Error('probe case is not open');
    const userId = USER_IDS.get(action.principal.identity.subject);
    if (userId === undefined) throw new Error('fixture: the subject is not mapped to a User');
    const recorded = await recordAuditEvent(deps.auditTransaction?.(tx) ?? tx, {
      actor: { type: 'user', id: userId },
      action: 'probe_case.close',
      resource: { type: 'probe_case', id: input.caseId },
      reason: input.reason,
      before: { state: 'open' },
      after: { state: 'closed' },
    });
    return recorded.auditId;
  });
}

interface AuditRow extends QueryRow {
  readonly audit_id: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly action: string;
  readonly resource_type: string | null;
  readonly resource_id: string | null;
  readonly before_summary: unknown;
  readonly after_summary: unknown;
  readonly reason: string | null;
  readonly request_id: string | null;
  readonly correlation_id: string;
  readonly occurred_at: Date;
}

describe('FIX-SEC-003 audit events against a real PostgreSQL', () => {
  const sink = createMemorySink();
  const logger = createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink,
    level: 'debug',
  });
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const provider = createFakeAuthenticationProvider({
    credentials: { [TOKEN]: { subject: SUBJECT } },
  });

  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not initialised');
    return admin;
  };
  const allowed = (caseId: string) =>
    createFakeAuthorizer({
      grants: [
        {
          provider: 'fake',
          subject: SUBJECT,
          permission: CLOSE_CASE.key,
          resource: { type: 'probe_case', id: caseId },
        },
      ],
    });
  const openCase = (id: string) =>
    adm().rows(`INSERT INTO ${PROBE_TABLE} (id, state) VALUES ($1, 'open') RETURNING id`, [id]);
  const caseState = async (id: string) =>
    (await adm().rows<{ state: string }>(`SELECT state FROM ${PROBE_TABLE} WHERE id = $1`, [id]))[0]
      ?.state;
  const auditRows = (resourceId: string) =>
    adm().rows<AuditRow>(
      'SELECT * FROM platform.audit_events WHERE resource_id = $1 ORDER BY occurred_at, audit_id',
      [resourceId],
    );
  const inRequest = <T>(n: number, fn: () => Promise<T>) =>
    runWithContext(
      {
        correlation_id: `fixture-correlation-${String(n)}`,
        request_id: `fixture-request-${String(n)}`,
      },
      fn,
    );

  beforeAll(async () => {
    const url = testDatabaseUrl();
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(url) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      migrations: [migrationSql('0002_audit-events.sql')],
      probeTables: [{ name: PROBE_TABLE, columns: 'id text PRIMARY KEY, state text NOT NULL' }],
      tables: ['platform.audit_events'],
      functions: ['platform.audit_events_append_only()'],
    });
    await admin.assertDedicated(); // unreachable server or foreign data: rejects here, explicitly
    await admin.tearDown(); // leftovers of an interrupted run, under the marker guard
    await admin.setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('AC-01: the privileged sample action commits its change and its audit record together, with actor, reason and correlation', async () => {
    await openCase('case-ac01');
    const auditId = await inRequest(1, () =>
      closeProbeCase(
        {
          authorization: `Bearer ${TOKEN}`,
          caseId: 'case-ac01',
          reason: 'Customer asked to close.',
        },
        { database: db(), provider, authorizer: allowed('case-ac01') },
      ),
    );
    expect(await caseState('case-ac01')).toBe('closed');
    const rows = await auditRows('case-ac01');
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
      audit_id: auditId,
      actor_type: 'user',
      actor_id: OPERATOR_USER_ID,
      action: 'probe_case.close',
      resource_type: 'probe_case',
      resource_id: 'case-ac01',
      before_summary: { state: 'open' },
      after_summary: { state: 'closed' },
      reason: 'Customer asked to close.',
      request_id: 'fixture-request-1',
      correlation_id: 'fixture-correlation-1',
    });
    expect(row?.audit_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(row?.occurred_at).toBeInstanceOf(Date);
    // the provider subject appears in no column; the actor is the internal User id only
    expect(JSON.stringify(row)).not.toContain(SUBJECT);
    // the test-only reader of ./testing returns the same row by actor
    const byActor = await readAuditEvents(db(), { actorId: OPERATOR_USER_ID });
    expect(byActor.find((candidate) => candidate.audit_id === auditId)).toEqual(row);
  });

  test('AC-03: a forced audit insert failure rolls the business change back with it', async () => {
    await openCase('case-forced');
    const failingAudit = (tx: Transaction): Transaction => ({
      // the audit insert is replaced by a statement that violates NOT NULL in the same transaction
      query: (sql, params) =>
        sql.includes('platform.audit_events')
          ? tx.query(
              "INSERT INTO platform.audit_events (actor_type, actor_id, action, correlation_id) VALUES ('t', 'i', 'a', NULL)",
            )
          : tx.query(sql, params),
    });
    const error = await appRejection(
      inRequest(2, () =>
        closeProbeCase(
          { authorization: `Bearer ${TOKEN}`, caseId: 'case-forced', reason: 'Forced failure.' },
          {
            database: db(),
            provider,
            authorizer: allowed('case-forced'),
            auditTransaction: failingAudit,
          },
        ),
      ),
    );
    expect(error.code).toBe('DATABASE_CONSTRAINT_VIOLATION');
    expect(await caseState('case-forced')).toBe('open');
    expect(await auditRows('case-forced')).toHaveLength(0);
  });

  test('AC-03: an invalid audit input rolls the business change back before any audit statement', async () => {
    await openCase('case-invalid');
    const thrown = await rejection(
      inRequest(3, () =>
        db().transaction(async (tx) => {
          await tx.query(`UPDATE ${PROBE_TABLE} SET state = 'closed' WHERE id = $1`, [
            'case-invalid',
          ]);
          await recordAuditEvent(tx, {
            actor: { type: 'user', id: OPERATOR_USER_ID },
            action: 'Not A Valid Action',
            resource: { type: 'probe_case', id: 'case-invalid' },
          });
        }),
      ),
    );
    expect(thrown).toBeInstanceOf(TypeError);
    expect(await caseState('case-invalid')).toBe('open');
    expect(await auditRows('case-invalid')).toHaveLength(0);
  });

  test("AC-07: an actor ADR-0012 refuses ('homeowner', a provider subject) rolls the change back before any audit statement", async () => {
    await openCase('case-bad-actor');
    for (const actor of [
      { type: 'homeowner', id: OPERATOR_USER_ID },
      { type: 'user', id: SUBJECT },
    ]) {
      const thrown = await rejection(
        inRequest(5, () =>
          db().transaction(async (tx) => {
            await tx.query(`UPDATE ${PROBE_TABLE} SET state = 'closed' WHERE id = $1`, [
              'case-bad-actor',
            ]);
            await recordAuditEvent(tx, {
              actor: actor as never,
              action: 'probe_case.close',
              resource: { type: 'probe_case', id: 'case-bad-actor' },
            });
          }),
        ),
      );
      expect(thrown).toBeInstanceOf(TypeError);
    }
    expect(await caseState('case-bad-actor')).toBe('open');
    expect(await auditRows('case-bad-actor')).toHaveLength(0);
  });

  test('AC-03: outside a unit of work the audit write is refused and the change rolls back', async () => {
    await openCase('case-no-context');
    const thrown = await rejection(
      db().transaction(async (tx) => {
        await tx.query(`UPDATE ${PROBE_TABLE} SET state = 'closed' WHERE id = $1`, [
          'case-no-context',
        ]);
        await recordAuditEvent(tx, {
          actor: { type: 'user', id: OPERATOR_USER_ID },
          action: 'probe_case.close',
        });
      }),
    );
    expect(thrown).toBeInstanceOf(TypeError);
    expect(await caseState('case-no-context')).toBe('open');
  });

  test('a denied action changes nothing and records nothing; authorisation stays with FIX-PLAT-005', async () => {
    await openCase('case-denied');
    const error = await appRejection(
      inRequest(4, () =>
        closeProbeCase(
          { authorization: `Bearer ${TOKEN}`, caseId: 'case-denied', reason: 'Should not happen.' },
          { database: db(), provider, authorizer: allowed('some-other-case') },
        ),
      ),
    );
    expect(error.code).toBe('AUTH_FORBIDDEN');
    expect(await caseState('case-denied')).toBe('open');
    expect(await auditRows('case-denied')).toHaveLength(0);
  });

  test('AC-03: UPDATE, DELETE and TRUNCATE of audit records are rejected by the database', async () => {
    const [before] = await auditRows('case-ac01');
    expect(before).toBeDefined();
    for (const sql of [
      "UPDATE platform.audit_events SET reason = 'tampered' WHERE resource_id = 'case-ac01'",
      "DELETE FROM platform.audit_events WHERE resource_id = 'case-ac01'",
      'TRUNCATE platform.audit_events',
    ]) {
      const error = await appRejection(db().transaction((tx) => tx.query(sql)));
      expect(error.code).toBe('DATABASE_STATEMENT_FAILED');
    }
    expect(await auditRows('case-ac01')).toEqual([before]);
  });

  test('concurrent audited actions record independent rows with their own correlation', async () => {
    await openCase('case-c1');
    await openCase('case-c2');
    await Promise.all([
      inRequest(11, () =>
        closeProbeCase(
          { authorization: `Bearer ${TOKEN}`, caseId: 'case-c1', reason: 'First.' },
          { database: db(), provider, authorizer: allowed('case-c1') },
        ),
      ),
      inRequest(12, () =>
        closeProbeCase(
          { authorization: `Bearer ${TOKEN}`, caseId: 'case-c2', reason: 'Second.' },
          { database: db(), provider, authorizer: allowed('case-c2') },
        ),
      ),
    ]);
    expect((await auditRows('case-c1'))[0]?.correlation_id).toBe('fixture-correlation-11');
    expect((await auditRows('case-c2'))[0]?.correlation_id).toBe('fixture-correlation-12');
  });
});
