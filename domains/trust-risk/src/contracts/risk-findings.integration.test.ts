import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import type { Outbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  declaredJobPolicies,
  inRequest,
  inUnitOfWork,
  newUser,
} from '../application/commands/application.integration.test-support.js';
import { observed, repositoryOutbox } from '../application/commands/operations.test-support.js';
import { RISK_ACTOR_NOT_PERMITTED, RISK_WRITE_REJECTED } from '../domain/errors/risk-errors.js';
import {
  appRejection,
  connectTestDatabase,
  rejection,
} from '../infrastructure/repositories/risk.test-support.js';
import {
  RISK_FINDING_READ,
  RISK_FINDING_RECORD,
  createTrustRiskApplication,
} from './application.js';

/**
 * FIX-RISK-006 `RecordRiskFinding` by an authorised reviewer and `ListRiskQueue` through the
 * composition-root entry against a real PostgreSQL (decisions D-5, D-10): a reviewer's finding is
 * stored with its audit row and its event under the reviewer's own id; a retry by operation id
 * writes nothing; a system actor other than the consumer is `RISK_ACTOR_NOT_PERMITTED` and writes
 * nothing; the queue lists the unfinished findings oldest first and its audited read writes one
 * audit row holding a count and no subject. Each test uses fresh subjects and operation ids.
 */

const CONSUMER_ID = systemActorId('trust-risk.safety-escalated', SYSTEM_ACTORS);
const AI_WORKER = {
  type: 'system' as const,
  id: systemActorId('diagnosis.ai-worker', SYSTEM_ACTORS),
};

describe('FIX-RISK-006 RecordRiskFinding and ListRiskQueue through the application entry', () => {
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

  function application(outbox: Outbox = repositoryOutbox()) {
    const seen = observed();
    const app = createTrustRiskApplication({
      database: db(),
      declared: declaredJobPolicies().declared,
      logger: seen.logger,
      telemetry: seen.telemetry,
      outbox,
    });
    return { app, seen };
  }

  const request = (subjectId = randomUUID()) => ({
    subject: { type: 'diagnostic_case', id: subjectId },
    kind: 'SAFETY_ESCALATION',
    operationId: randomUUID(),
  });
  const count = async (subjectId: string) =>
    (
      await db().transaction((tx) =>
        tx.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM risk.risk_findings WHERE subject_id = $1',
          [subjectId],
        ),
      )
    ).rows[0]?.n;

  test('the two permissions are declared once and named by the entry', () => {
    const { app } = application();
    expect(app.permissions.map((permission) => permission.key)).toEqual(
      expect.arrayContaining(['risk.finding.read', 'risk.finding.record']),
    );
    expect(RISK_FINDING_READ.key).toBe('risk.finding.read');
    expect(RISK_FINDING_RECORD.key).toBe('risk.finding.record');
  });

  test('a reviewer records a finding: stored, audited and published under the reviewer id', async () => {
    const { app } = application();
    const reviewer = newUser();
    const input = request();
    const { finding, replayed } = await inRequest(db(), (tx) =>
      app.commands.recordRiskFinding(tx, { ...input, actor: reviewer }),
    );
    expect(replayed).toBe(false);
    expect(finding).toMatchObject({
      subject: input.subject,
      kind: 'SAFETY_ESCALATION',
      severity: 'unclassified',
      policyVersionId: null,
      sourceEventId: null,
      status: 'OPEN',
      version: 1,
    });
    const audit = (await readAuditEvents(db(), { actorId: reviewer.id })).filter(
      (row) => row.resource_id === finding.id,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_type: 'user',
      action: 'risk.finding.record',
      resource_type: 'risk_finding',
    });
    const events = await readOutboxEvents(db(), { aggregateId: finding.id });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_type: 'fixora.trust_risk.risk_finding_created',
      actor_type: 'user',
      actor_id: reviewer.id,
    });
    expect(events[0]?.payload_json).toMatchObject({ source_event_id: null });
  });

  test('a retry with the same operation id answers the stored finding and writes nothing more', async () => {
    const { app } = application();
    const reviewer = newUser();
    const input = { ...request(), actor: reviewer };
    const first = await inRequest(db(), (tx) => app.commands.recordRiskFinding(tx, input));
    const again = await inRequest(db(), (tx) => app.commands.recordRiskFinding(tx, input));
    expect(again.replayed).toBe(true);
    expect(again.finding.id).toBe(first.finding.id);
    expect(await count(input.subject.id)).toBe(1);
    expect(
      (await readAuditEvents(db(), { actorId: reviewer.id })).filter(
        (row) => row.resource_id === first.finding.id,
      ),
    ).toHaveLength(1);
    expect(await readOutboxEvents(db(), { aggregateId: first.finding.id })).toHaveLength(1);
  });

  test('an operation id reused for another finding is RISK_WRITE_REJECTED and writes nothing', async () => {
    const { app } = application();
    const reviewer = newUser();
    const first = { ...request(), actor: reviewer };
    await inRequest(db(), (tx) => app.commands.recordRiskFinding(tx, first));
    const other = request();
    const error = await appRejection(
      inRequest(db(), (tx) =>
        app.commands.recordRiskFinding(tx, {
          ...other,
          operationId: first.operationId,
          actor: reviewer,
        }),
      ),
    );
    expect(error.code).toBe(RISK_WRITE_REJECTED.code);
    expect(await count(other.subject.id)).toBe(0);
  });

  test('a system actor other than the escalation consumer is refused and nothing is written', async () => {
    const { app } = application();
    const input = request();
    const error = await appRejection(
      inRequest(db(), (tx) => app.commands.recordRiskFinding(tx, { ...input, actor: AI_WORKER })),
    );
    expect(error.code).toBe(RISK_ACTOR_NOT_PERMITTED.code);
    expect(error.details).toEqual({ operation: 'record', actorType: 'system' });
    expect(await count(input.subject.id)).toBe(0);
    expect(
      (await readAuditEvents(db(), { actorId: AI_WORKER.id })).filter(
        (row) => row.action === 'risk.finding.record',
      ),
    ).toEqual([]);
    // the registered consumer actor is admitted
    const admitted = request();
    await inRequest(db(), (tx) =>
      app.commands.recordRiskFinding(tx, {
        ...admitted,
        actor: { type: 'system', id: CONSUMER_ID },
      }),
    );
    expect(await count(admitted.subject.id)).toBe(1);
  });

  test.each([
    ['a severity off the scale', { severity: 'critical' }],
    ['a classification with no policy version', { severity: 'high' }],
    ['an unknown kind', { kind: 'FRAUD_SIGNAL' }],
  ])('%s is refused with a TypeError and writes nothing', async (_name, change) => {
    const { app } = application();
    const input = { ...request(), ...change, actor: newUser() };
    const error = await rejection(
      inRequest(db(), (tx) => app.commands.recordRiskFinding(tx, input)),
    );
    expect(error).toBeInstanceOf(TypeError);
    expect(await count(input.subject.id)).toBe(0);
  });

  test('a failing outbox append leaves no finding and no audit row', async () => {
    const failing: Outbox = { append: () => Promise.reject(new Error('fixture: append failed')) };
    const { app } = application(failing);
    const reviewer = newUser();
    const input = { ...request(), actor: reviewer };
    await expect(
      inRequest(db(), (tx) => app.commands.recordRiskFinding(tx, input)),
    ).rejects.toThrow('fixture: append failed');
    expect(await count(input.subject.id)).toBe(0);
    expect(await readAuditEvents(db(), { actorId: reviewer.id })).toEqual([]);
  });

  test('the command writes one command line of closed facts and never a subject id', async () => {
    const { app, seen } = application();
    const input = { ...request(), actor: newUser() };
    await inRequest(db(), (tx) => app.commands.recordRiskFinding(tx, input));
    const lines = seen.commandLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      operation: 'RecordRiskFinding',
      result: 'ok',
      finding_kind: 'SAFETY_ESCALATION',
      finding_severity: 'unclassified',
      replayed: false,
    });
    expect(JSON.stringify(seen.sink.records)).not.toContain(input.subject.id);
  });

  describe('ListRiskQueue', () => {
    test('lists the findings oldest first with the closed response shape and audits the read with a count', async () => {
      const { app } = application();
      const reviewer = newUser();
      const mine: string[] = [];
      for (let i = 0; i < 2; i += 1) {
        const { finding } = await inRequest(db(), (tx) =>
          app.commands.recordRiskFinding(tx, { ...request(), actor: newUser() }),
        );
        mine.push(finding.id);
      }
      const queue = await inUnitOfWork(() =>
        app.queries.listRiskQueue({ actor: { type: 'user', id: reviewer.id } }),
      );
      expect(queue.truncated).toBe(false);
      const listed = queue.findings.filter((f) => mine.includes(f.finding_id));
      expect(listed.map((f) => f.finding_id)).toEqual(mine);
      expect(Object.keys(listed[0] ?? {}).sort()).toEqual([
        'created_at',
        'finding_id',
        'kind',
        'policy_version_id',
        'severity',
        'source_event_id',
        'status',
        'subject',
        'version',
      ]);
      const audit = (await readAuditEvents(db(), { actorId: reviewer.id })).filter(
        (row) => row.action === 'risk.finding.read',
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actor_type: 'user', resource_type: 'risk_queue' });
      expect(audit[0]?.after_summary).toEqual({ count: queue.findings.length, truncated: false });
      expect(JSON.stringify(audit[0])).not.toContain(listed[0]?.subject.id ?? 'unreachable');
    });

    test('a finding that is not unfinished is not listed', async () => {
      const { app } = application();
      const { finding } = await inRequest(db(), (tx) =>
        app.commands.recordRiskFinding(tx, { ...request(), actor: newUser() }),
      );
      await db().transaction((tx) =>
        tx.query(
          "UPDATE risk.risk_findings SET status = 'CLOSED', version = version + 1 WHERE id = $1",
          [finding.id],
        ),
      );
      const queue = await inUnitOfWork(() =>
        app.queries.listRiskQueue({ actor: { type: 'user', id: newUser().id } }),
      );
      expect(queue.findings.map((f) => f.finding_id)).not.toContain(finding.id);
    });
  });
});
