import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import type { Database, QueryParam } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { NewRiskFinding } from '../../domain/aggregates/risk-finding.js';
import { RISK_WRITE_REJECTED } from '../../domain/errors/risk-errors.js';
import { createDraft, registerPolicy } from './policy-fixtures.test-support.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  rejection,
} from './risk.test-support.js';
import {
  OPERATION_ID_CONSTRAINT,
  riskFindingRepository as findings,
} from './risk-finding-repository.js';

/**
 * FIX-RISK-006 decisions D-1 to D-4 and D-10 against a real PostgreSQL: the repository stores one
 * `OPEN` unclassified finding, answers a retry (same operation id, or same kind, subject and cause)
 * with the stored one, refuses an operation id reused for another finding, and lists the queue
 * oldest first; the table refuses a value outside each closed set with its own named constraint,
 * keeps the content of a finding fixed, and never deletes a row. Each test uses fresh subjects and
 * asserts only over them.
 */

const CONSUMER = {
  type: 'system' as const,
  id: systemActorId('trust-risk.safety-escalated', SYSTEM_ACTORS),
};

function finding(change: Partial<NewRiskFinding> = {}): NewRiskFinding {
  return {
    subject: { type: 'diagnostic_case', id: newId() },
    kind: 'SAFETY_ESCALATION',
    severity: 'unclassified',
    policyVersionId: null,
    sourceEvent: { id: newId(), type: 'fixora.diagnosis_ai.safety_escalated' },
    causeId: newId(),
    operationId: newId(),
    createdBy: CONSUMER,
    ...change,
  };
}

describe('FIX-RISK-006 the risk finding table and repository against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const record = (input: NewRiskFinding) => db().transaction((tx) => findings.record(tx, input));
  const run = (sql: string, params: readonly QueryParam[] = []) =>
    db().transaction((tx) => tx.query(sql, params));

  /** A raw INSERT with every column bound, so a constraint can be provoked one at a time. */
  const rawInsert = (values: Record<string, QueryParam>) => {
    const row: Record<string, QueryParam> = {
      subject_type: 'diagnostic_case',
      subject_id: newId(),
      kind: 'SAFETY_ESCALATION',
      operation_id: newId(),
      created_by_actor_type: 'system',
      created_by_actor_id: CONSUMER.id,
      ...values,
    };
    // the fixture version exists only after beforeAll, so a table of cases names it by this token
    if (row.policy_version_id === 'the-fixture-version') row.policy_version_id = versionId;
    const columns = Object.keys(row);
    return run(
      `INSERT INTO risk.risk_findings (${columns.join(', ')}) VALUES (${columns.map((_c, i) => `$${String(i + 1)}`).join(', ')})`,
      columns.map((c) => row[c] ?? null),
    );
  };

  let versionId = '';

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
    versionId = (await createDraft(database, (await registerPolicy(database)).id)).id;
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  describe('record', () => {
    test('stores an OPEN, unclassified, version 1 finding and reads it back', async () => {
      const input = finding();
      const { finding: stored, replayed } = await record(input);
      expect(replayed).toBe(false);
      expect(stored).toMatchObject({
        subject: input.subject,
        kind: 'SAFETY_ESCALATION',
        severity: 'unclassified',
        policyVersionId: null,
        sourceEvent: input.sourceEvent,
        causeId: input.causeId,
        operationId: input.operationId,
        status: 'OPEN',
        createdBy: CONSUMER,
        version: 1,
      });
      expect(stored.createdAt).toBeInstanceOf(Date);
      expect(await db().transaction((tx) => findings.load(tx, stored.id))).toEqual(stored);
      expect(await db().transaction((tx) => findings.load(tx, newId()))).toBeUndefined();
    });

    test('the same operation id for the same finding answers the stored one and writes no row', async () => {
      const input = finding();
      const first = await record(input);
      const again = await record(input);
      expect(again.replayed).toBe(true);
      expect(again.finding).toEqual(first.finding);
      const count = await run(
        'SELECT count(*)::int AS n FROM risk.risk_findings WHERE subject_id = $1',
        [input.subject.id],
      );
      expect(count.rows[0]).toEqual({ n: 1 });
    });

    test('a new operation id for a recorded kind, subject and cause answers the recorded finding', async () => {
      const input = finding();
      const first = await record(input);
      const again = await record({ ...input, operationId: newId(), sourceEvent: null });
      expect(again.replayed).toBe(true);
      expect(again.finding.id).toBe(first.finding.id);
    });

    test('a new cause for the same subject is a new finding', async () => {
      const input = finding();
      const first = await record(input);
      const later = await record({ ...input, operationId: newId(), causeId: newId() });
      expect(later.replayed).toBe(false);
      expect(later.finding.id).not.toBe(first.finding.id);
    });

    test('findings with no cause are not merged by the cause key', async () => {
      const subject = { type: 'diagnostic_case', id: newId() };
      const one = await record(finding({ subject, causeId: null, sourceEvent: null }));
      const two = await record(finding({ subject, causeId: null, sourceEvent: null }));
      expect(two.finding.id).not.toBe(one.finding.id);
    });

    test('an operation id reused for a different finding is RISK_WRITE_REJECTED naming the key', async () => {
      const input = finding();
      await record(input);
      const error = await appRejection(
        record({ ...input, subject: { type: 'diagnostic_case', id: newId() }, causeId: newId() }),
      );
      expect(error.code).toBe(RISK_WRITE_REJECTED.code);
      expect(constraintOf(error)).toBe(OPERATION_ID_CONSTRAINT);
    });

    test('an actor outside the registry is a TypeError before any statement', async () => {
      const subject = { type: 'diagnostic_case', id: newId() };
      const error = await rejection(
        record(finding({ subject, createdBy: { type: 'system', id: newId() } })),
      );
      expect(error).toBeInstanceOf(TypeError);
      const rows = await run('SELECT 1 FROM risk.risk_findings WHERE subject_id = $1', [
        subject.id,
      ]);
      expect(rows.rows).toEqual([]);
    });

    test('a severity off the scale is refused by the domain before any statement', async () => {
      const subject = { type: 'diagnostic_case', id: newId() };
      const error = await rejection(
        record(finding({ subject, severity: 'high', policyVersionId: versionId })),
      );
      expect(error).toBeInstanceOf(TypeError);
      expect(
        (await run('SELECT 1 FROM risk.risk_findings WHERE subject_id = $1', [subject.id])).rows,
      ).toEqual([]);
    });
  });

  describe('closed columns: each refused value names its constraint', () => {
    test.each([
      ['an unknown kind', { kind: 'FRAUD_SIGNAL' }, 'risk_findings_kind_check'],
      ['an unknown status', { status: 'RESOLVED' }, 'risk_findings_status_check'],
      ['a lower-case status', { status: 'open' }, 'risk_findings_status_check'],
      [
        'a severity that is not a token',
        { severity: 'High Risk', policy_version_id: 'the-fixture-version' },
        'risk_findings_severity_check',
      ],
      [
        'a subject type with upper case',
        { subject_type: 'Case' },
        'risk_findings_subject_type_check',
      ],
      ['a blank subject id', { subject_id: '   ' }, 'risk_findings_subject_id_check'],
      [
        'a source event id without its type',
        { source_event_id: newId() },
        'risk_findings_source_event_check',
      ],
      [
        'a source event type without its id',
        { source_event_type: 'fixora.a.b' },
        'risk_findings_source_event_check',
      ],
      [
        'a source event type that is not an event type',
        { source_event_id: newId(), source_event_type: 'safety' },
        'risk_findings_source_event_type_check',
      ],
      [
        'an actor type outside user and system',
        { created_by_actor_type: 'anonymous' },
        'risk_findings_created_by_actor_type_check',
      ],
      ['a version below 1', { version: 0 }, 'risk_findings_version_check'],
    ])('%s', async (_name, change, constraint) => {
      const error = await rejection(rawInsert(change));
      expect(constraintOf(error)).toBe(constraint);
    });

    test('a classified severity without a policy version, and an unclassified one with a version, are refused', async () => {
      expect(constraintOf(await rejection(rawInsert({ severity: 'high' })))).toBe(
        'risk_findings_classification_check',
      );
      expect(
        constraintOf(
          await rejection(rawInsert({ severity: 'unclassified', policy_version_id: versionId })),
        ),
      ).toBe('risk_findings_classification_check');
      // the control: a token severity that names its policy version is stored
      await rawInsert({ severity: 'high', policy_version_id: versionId });
    });

    test('a policy version that does not exist is refused by the foreign key', async () => {
      const error = await rejection(rawInsert({ severity: 'high', policy_version_id: newId() }));
      expect(constraintOf(error)).toBe('risk_findings_policy_version_id_fkey');
    });
  });

  describe('guards: content is fixed and rows are never deleted', () => {
    test('status and version may change; any content column may not', async () => {
      const { finding: stored } = await record(finding());
      await run(
        "UPDATE risk.risk_findings SET status = 'ACKNOWLEDGED', version = version + 1, updated_at = now() WHERE id = $1",
        [stored.id],
      );
      const after = await db().transaction((tx) => findings.load(tx, stored.id));
      expect(after).toMatchObject({ status: 'ACKNOWLEDGED', version: 2 });
      for (const [column, value] of [
        ['severity', 'high'],
        ['subject_id', newId()],
        ['cause_id', newId()],
        ['source_event_id', newId()],
        ['operation_id', newId()],
        ['created_by_actor_id', newId()],
        ['created_at', new Date('2020-01-01T00:00:00Z')],
      ] as const) {
        const error = await rejection(
          run(`UPDATE risk.risk_findings SET ${column} = $2 WHERE id = $1`, [stored.id, value]),
        );
        expect(constraintOf(error), column).toBe('risk_findings_immutable');
      }
      expect(await db().transaction((tx) => findings.load(tx, stored.id))).toEqual(after);
    });

    test('a row cannot be deleted and the table cannot be truncated', async () => {
      const { finding: stored } = await record(finding());
      expect(
        constraintOf(
          await rejection(run('DELETE FROM risk.risk_findings WHERE id = $1', [stored.id])),
        ),
      ).toBe('risk_findings_no_delete');
      expect(constraintOf(await rejection(run('TRUNCATE risk.risk_findings')))).toBe(
        'risk_findings_no_delete',
      );
      expect(await db().transaction((tx) => findings.load(tx, stored.id))).toEqual(stored);
    });
  });

  describe('listQueue and countQueueBySeverity', () => {
    test('lists the unfinished findings oldest first, without the closed ones', async () => {
      const subject = (): NewRiskFinding['subject'] => ({ type: 'queue_probe', id: newId() });
      const probes: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const { finding: stored } = await record(finding({ subject: subject() }));
        probes.push(stored.id);
        // distinct, increasing creation times regardless of the clock resolution
        await run('ALTER TABLE risk.risk_findings DISABLE TRIGGER risk_findings_guard_update');
        await run(
          'UPDATE risk.risk_findings SET created_at = now() - make_interval(secs => $2) WHERE id = $1',
          [stored.id, 100 - i],
        );
        await run('ALTER TABLE risk.risk_findings ENABLE TRIGGER risk_findings_guard_update');
      }
      const closed = probes[1];
      await run(
        "UPDATE risk.risk_findings SET status = 'CLOSED', version = version + 1 WHERE id = $1",
        [closed ?? ''],
      );
      const queue = await db().transaction((tx) => findings.listQueue(tx, 1000));
      const mine = queue.filter((f) => probes.includes(f.id)).map((f) => f.id);
      expect(mine).toEqual([probes[0], probes[2]]);
      expect(queue.every((f) => f.status === 'OPEN' || f.status === 'ACKNOWLEDGED')).toBe(true);
      const times = queue.map((f) => f.createdAt.getTime());
      expect(times).toEqual([...times].sort((a, b) => a - b));
    });

    test('the limit bounds the answer and a non-positive limit is a TypeError', async () => {
      await record(finding());
      await record(finding());
      expect(await db().transaction((tx) => findings.listQueue(tx, 1))).toHaveLength(1);
      await expect(db().transaction((tx) => findings.listQueue(tx, 0))).rejects.toThrow(TypeError);
    });

    test('counts the queue by severity and the findings by status', async () => {
      const before = await db().transaction((tx) => findings.countQueueBySeverity(tx));
      const unclassified = before.find((c) => c.severity === 'unclassified')?.count ?? 0;
      await record(finding());
      const after = await db().transaction((tx) => findings.countQueueBySeverity(tx));
      expect(after.find((c) => c.severity === 'unclassified')?.count).toBe(unclassified + 1);
      expect(await db().transaction((tx) => findings.countByStatus(tx, 'OPEN'))).toBeGreaterThan(0);
    });
  });
});
