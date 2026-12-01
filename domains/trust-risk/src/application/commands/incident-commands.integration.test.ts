import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, QueryRow, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type TrustRiskApplication,
  createTrustRiskApplication,
} from '../../contracts/application.js';
import {
  INCIDENT_NOT_FOUND,
  INCIDENT_OCCURRED_AT_INVALID,
  INCIDENT_REASONS_NOT_APPROVED,
  INCIDENT_REASON_NOT_LISTED,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_WRITE_REJECTED,
} from '../../domain/errors/risk-errors.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import {
  appRejection,
  connectTestDatabase,
  rejection,
} from '../../infrastructure/repositories/risk.test-support.js';
import { contextSchema, incidentReasonsPolicy } from '../../policies/incident-reasons.js';
import { REASON, inRequest, inUnitOfWork } from './application.integration.test-support.js';
import type { AuditWriter } from './command-support.js';
import { journalingAudit, observed, repositoryOutbox } from './operations.test-support.js';
import { INCIDENT_OPEN, INCIDENT_READ } from './permissions.js';

/**
 * FIX-RISK-007 decisions D-3 to D-6 and D-9 against a real PostgreSQL, through the composition-root
 * entry: `OpenIncident`, `GetIncident` and `ListIncidents`.
 *
 * - **Fail closed (OD-W5-14):** with no ACTIVE `trust-risk.incident-reasons` version, a version that
 *   names the governed placeholder, an empty list or a malformed one, every open is
 *   `INCIDENT_REASONS_NOT_APPROVED` and nothing is written.
 * - **Staff only:** a system actor, registered or not, is `RISK_ACTOR_NOT_PERMITTED`.
 * - **Idempotent and audited:** one row, one audit row `risk.incident.open`, one `INCIDENT_OPENED`;
 *   a replay by operation id writes neither; an operation id reused for another incident is refused.
 * - **In the transaction of the state change:** a failing audit write, a failing append or a failure
 *   after the append leaves no incident, no audit row and no event.
 * - **No consequence:** no block, override, hold or finding is written, and the only event appended
 *   is `INCIDENT_OPENED`.
 *
 * The suite runs in order: the fail-closed cases first, then one approved test list (opaque codes
 * of the test database only; no real reason code exists), which the last case retires.
 */

const ADMIN = Object.freeze({ type: 'user' as const, id: randomUUID() });
const APPROVER = Object.freeze({ type: 'user' as const, id: randomUUID() });
const LIST = ['TEST_REASON_A', 'TEST_REASON_B'];
const HOUR = 3_600_000;

interface CountRow extends QueryRow {
  readonly count: number;
}

/** An outbox that records the type of every appended event before appending it. */
function recordingOutbox(types: string[], inner: Outbox = repositoryOutbox()): Outbox {
  return {
    ...inner,
    append: (tx: Transaction, input: OutboxEventInput) => {
      types.push(input.event_type);
      return inner.append(tx, input);
    },
  };
}

describe('FIX-RISK-007 the incident commands against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const view = observed();
  const declared = createDeclaredPolicies([{ definition: incidentReasonsPolicy, contextSchema }]);
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const app = (
    options: { outbox?: Outbox; audit?: AuditWriter; clock?: () => Date } = {},
  ): TrustRiskApplication =>
    createTrustRiskApplication({
      database: db(),
      declared,
      logger: view.logger,
      telemetry: view.telemetry,
      outbox: options.outbox ?? repositoryOutbox(),
      audit: options.audit ?? journalingAudit,
      ...(options.clock === undefined ? {} : { clock: options.clock }),
    });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>) => inRequest(db(), work);

  const request = (change: Record<string, unknown> = {}) => ({
    workOrderId: randomUUID(),
    serviceRequestId: randomUUID(),
    reasonCode: 'TEST_REASON_A',
    occurredAt: new Date(Date.now() - HOUR),
    operationId: randomUUID(),
    actor: Object.freeze({ type: 'user' as const, id: randomUUID() }),
    ...change,
  });
  const open = (input: Record<string, unknown>, application = app()) =>
    inTx((tx) => application.commands.openIncident(tx, input as never));
  const count = async (table: string, where = 'true', params: unknown[] = []) =>
    (
      await inTx((tx) =>
        tx.query<CountRow>(
          `SELECT count(*)::int AS count FROM ${table} WHERE ${where}`,
          params as never,
        ),
      )
    ).rows[0]?.count ?? -1;
  const incidentsOf = (workOrderId: string) =>
    count('risk.incidents', 'work_order_id = $1', [workOrderId]);
  const auditOf = (actorId: string) => readAuditEvents(db(), { actorId });

  /** Writes nothing: no incident for the work order, no audit row by the actor. */
  async function expectNothingWritten(input: {
    workOrderId: string;
    actor: { id: string };
  }): Promise<void> {
    expect(await incidentsOf(input.workOrderId)).toBe(0);
    expect(await auditOf(input.actor.id)).toEqual([]);
  }

  async function activateList(values: unknown): Promise<{ id: string; version: number }> {
    const application = app();
    const created = await inTx((tx) =>
      application.commands.createPolicyVersion(tx, {
        policyName: incidentReasonsPolicy.name,
        scope: {},
        values: { reasonCodes: values },
        effectiveFrom: null,
        effectiveTo: null,
        actor: ADMIN,
      }),
    );
    const validated = await inTx((tx) =>
      application.commands.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: ADMIN,
      }),
    );
    const approved = await inTx((tx) =>
      application.commands.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: REASON,
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: APPROVER,
      }),
    );
    const active = await inTx((tx) =>
      application.commands.activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: created.policy_version_id,
        expectedVersion: approved.version,
        reason: REASON,
        actor: APPROVER,
      }),
    );
    return { id: created.policy_version_id, version: active.version };
  }
  async function retireList(handle: { id: string; version: number }): Promise<void> {
    await inTx((tx) =>
      app().commands.retirePolicyVersion(tx, {
        versionId: handle.id,
        expectedVersion: handle.version,
        reason: 'Withdrawn by the test',
        actor: APPROVER,
      }),
    );
  }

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

  describe('fail closed until the founder and counsel approve a list (OD-W5-14)', () => {
    test('with no ACTIVE list version every open is INCIDENT_REASONS_NOT_APPROVED and nothing is written', async () => {
      const input = request();
      const error = await appRejection(open(input));
      expect(error.code).toBe(INCIDENT_REASONS_NOT_APPROVED.code);
      await expectNothingWritten(input);
    });

    test('a list that names the governed placeholder, an empty list, or a malformed one is ACTIVE and still no approved list', async () => {
      // review MINOR-2: the lifecycle checks kinds only, so each of these versions really is ACTIVE
      // (asserted, never swallowed); the refusal is the command's own reading of it
      for (const values of [{ kind: 'unresolved', decision: 'OD-W5-14' }, [], ['lower_case']]) {
        const handle = await activateList(values);
        expect(handle.id, JSON.stringify(values)).toMatch(/^[0-9a-f-]{36}$/);
        const input = request();
        const error = await appRejection(open(input));
        expect(error.code, JSON.stringify(values)).toBe(INCIDENT_REASONS_NOT_APPROVED.code);
        await expectNothingWritten(input);
        await retireList(handle);
      }
    });

    test('a value that is not a list never reaches ACTIVE: validation refuses it', async () => {
      const error = await appRejection(activateList('TEST_REASON_A'));
      expect(error.code).toBe('POLICY_VERSION_VALUES_INVALID');
    });
  });

  describe('with an approved test list in force', () => {
    let list: { id: string; version: number } | undefined;
    beforeAll(async () => {
      list = await activateList(LIST);
    });

    test('the descriptors name their permissions and no resource', () => {
      expect(INCIDENT_OPEN.key).toBe('risk.incident.open');
      expect(INCIDENT_READ.key).toBe('risk.incident.read');
    });

    test('a staff member opens an incident: one row, one audit row, one INCIDENT_OPENED', async () => {
      const input = request();
      const opened = await open(input);
      expect(opened).toMatchObject({
        work_order_id: input.workOrderId,
        service_request_id: input.serviceRequestId,
        reason_code: 'TEST_REASON_A',
        status: 'OPEN',
        version: 1,
        occurred_at: input.occurredAt.toISOString(),
      });
      expect(opened.policy_version).toMatch(/^v\d+$/);
      expect(opened).not.toHaveProperty('operation_id');
      expect(await incidentsOf(input.workOrderId)).toBe(1);
      const audit = await auditOf(input.actor.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actor_type: 'user',
        action: 'risk.incident.open',
        resource_type: 'incident',
        resource_id: opened.incident_id,
        reason: null,
      });
      expect(audit[0]?.after_summary).toEqual({
        status: 'OPEN',
        reasonCode: 'TEST_REASON_A',
        policyName: 'trust-risk.incident-reasons',
        policyVersion: opened.policy_version,
        workOrderId: input.workOrderId,
      });
      const events = await readOutboxEvents(db(), { aggregateId: opened.incident_id });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event_type: 'fixora.trust_risk.incident_opened',
        aggregate_type: 'Incident',
        actor_type: 'user',
        actor_id: input.actor.id,
        market_id: null,
      });
      expect(events[0]?.payload_json).toEqual({
        incident_id: opened.incident_id,
        work_order_id: input.workOrderId,
        service_request_id: input.serviceRequestId,
        reason_code: 'TEST_REASON_A',
        policy_version_id: list?.id,
        status: 'OPEN',
        incident_occurred_at: input.occurredAt.toISOString(),
      });
    });

    test('a replay by operation id returns the stored incident and writes no audit row and no event', async () => {
      const input = request();
      const first = await open(input);
      const again = await open(input);
      expect(again).toEqual(first);
      expect(await incidentsOf(input.workOrderId)).toBe(1);
      expect(await auditOf(input.actor.id)).toHaveLength(1);
      expect(await readOutboxEvents(db(), { aggregateId: first.incident_id })).toHaveLength(1);
    });

    test('an operation id reused for a different incident is RISK_WRITE_REJECTED', async () => {
      const input = request();
      await open(input);
      const error = await appRejection(open({ ...input, reasonCode: 'TEST_REASON_B' }));
      expect(error.code).toBe(RISK_WRITE_REJECTED.code);
      expect(await incidentsOf(input.workOrderId)).toBe(1);
      expect(await auditOf(input.actor.id)).toHaveLength(1);
    });

    test('two incidents with the same work order and reason are two incidents (no natural key)', async () => {
      const input = request();
      await open(input);
      await open({ ...input, operationId: randomUUID() });
      expect(await incidentsOf(input.workOrderId)).toBe(2);
    });

    test('a system actor, registered or not, is RISK_ACTOR_NOT_PERMITTED: nothing opens an incident by itself', async () => {
      for (const actor of [
        { type: 'system', id: systemActorId('trust-risk.safety-escalated', SYSTEM_ACTORS) },
        { type: 'system', id: systemActorId('trust-risk.credential-expired', SYSTEM_ACTORS) },
        { type: 'system', id: randomUUID() },
      ]) {
        const input = request({ actor });
        const error = await appRejection(open(input));
        expect(error.code).toBe(RISK_ACTOR_NOT_PERMITTED.code);
        expect(error.details).toMatchObject({ operation: 'open-incident', actorType: 'system' });
        await expectNothingWritten(input);
      }
    });

    test('a reason outside the approved list is INCIDENT_REASON_NOT_LISTED and nothing is written', async () => {
      const input = request({ reasonCode: 'TEST_REASON_Z' });
      const error = await appRejection(open(input));
      expect(error.code).toBe(INCIDENT_REASON_NOT_LISTED.code);
      expect(error.details).toEqual({ policy_version: expect.stringMatching(/^v\d+$/) as string });
      await expectNothingWritten(input);
    });

    test('an incident stated to occur after the command instant is INCIDENT_OCCURRED_AT_INVALID', async () => {
      const input = request({ occurredAt: new Date(Date.now() + HOUR) });
      const error = await appRejection(open(input));
      expect(error.code).toBe(INCIDENT_OCCURRED_AT_INVALID.code);
      await expectNothingWritten(input);
      // the command's own clock decides: at its instant the same time is in the past
      const later = new Date(Date.now() + 2 * HOUR);
      await open(input, app({ clock: () => later }));
      expect(await incidentsOf(input.workOrderId)).toBe(1);
    });

    test('a failing audit write, a failing append, or a failure after the append leaves nothing (one transaction)', async () => {
      const failingAudit: AuditWriter = () => Promise.reject(new Error('audit down'));
      const inner = repositoryOutbox();
      const failingOutbox = {
        ...inner,
        append: () => Promise.reject(new Error('outbox down')),
      } as unknown as Outbox;
      for (const application of [app({ audit: failingAudit }), app({ outbox: failingOutbox })]) {
        const input = request();
        await rejection(open(input, application));
        await expectNothingWritten(input);
      }
      const input = request();
      let incidentId = '';
      await rejection(
        inTx(async (tx) => {
          incidentId = (await app().commands.openIncident(tx, input)).incident_id;
          throw new Error('the request failed after the command');
        }),
      );
      await expectNothingWritten(input);
      expect(await readOutboxEvents(db(), { aggregateId: incidentId })).toEqual([]);
    });

    test('no consequence follows: no block, override, hold or finding, and the only event is INCIDENT_OPENED', async () => {
      const tables = [
        'risk.eligibility_blocks',
        'risk.manual_overrides',
        'risk.retention_holds',
        'risk.risk_findings',
        'risk.policy_decisions',
        'risk.deletion_decisions',
      ];
      const before = await Promise.all(tables.map((table) => count(table)));
      const types: string[] = [];
      const input = request();
      await open(input, app({ outbox: recordingOutbox(types) }));
      expect(await Promise.all(tables.map((table) => count(table)))).toEqual(before);
      expect(types).toEqual(['fixora.trust_risk.incident_opened']);
      expect((await auditOf(input.actor.id)).map((row) => row.action)).toEqual([
        'risk.incident.open',
      ]);
    });

    test('GetIncident answers the incident with its list version and audits the read; an unknown id is INCIDENT_NOT_FOUND', async () => {
      const input = request();
      const opened = await open(input);
      const reader = Object.freeze({ type: 'user' as const, id: randomUUID() });
      const read = await inUnitOfWork(() =>
        app().queries.getIncident({ incidentId: opened.incident_id.toUpperCase(), actor: reader }),
      );
      expect(read).toEqual(opened);
      const audit = await auditOf(reader.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        action: 'risk.incident.read',
        resource_type: 'incident',
        resource_id: opened.incident_id,
        after_summary: { count: 1 },
      });
      const missing = await appRejection(
        inUnitOfWork(() => app().queries.getIncident({ incidentId: randomUUID(), actor: reader })),
      );
      expect(missing.code).toBe(INCIDENT_NOT_FOUND.code);
      expect(await auditOf(reader.id)).toHaveLength(1);
    });

    test('ListIncidents answers one work order’s incidents newest first and audits the count', async () => {
      const first = request();
      const a = await open(first);
      const b = await open({ ...first, operationId: randomUUID(), reasonCode: 'TEST_REASON_B' });
      await open(request());
      const reader = Object.freeze({ type: 'user' as const, id: randomUUID() });
      const listed = await inUnitOfWork(() =>
        app().queries.listIncidents({ workOrderId: first.workOrderId, actor: reader }),
      );
      expect(listed.truncated).toBe(false);
      // created_at is the database clock to the millisecond and the tiebreak a random UUID, so two
      // quick opens can share a tick: the expected order is the documented key, read back
      const keyed = await inTx((tx) =>
        tx.query<{ id: string } & QueryRow>(
          'SELECT id FROM risk.incidents WHERE id = ANY($1::uuid[]) ORDER BY created_at DESC, id DESC',
          [[a.incident_id, b.incident_id]] as never,
        ),
      );
      expect(keyed.rows.map((row) => row.id)).toHaveLength(2);
      expect(listed.incidents.map((incident) => incident.incident_id)).toEqual(
        keyed.rows.map((row) => row.id),
      );
      const empty = await inUnitOfWork(() =>
        app().queries.listIncidents({ workOrderId: randomUUID(), actor: reader }),
      );
      expect(empty).toEqual({ incidents: [], truncated: false });
      const audit = await auditOf(reader.id);
      expect(audit.map((row) => [row.resource_type, row.after_summary])).toEqual([
        ['work_order', { count: 2, truncated: false }],
        ['work_order', { count: 0, truncated: false }],
      ]);
    });

    test('a list that is retired is no longer in force: every open is refused, and a replay still answers (review NOTE-1)', async () => {
      if (list === undefined) throw new Error('no list');
      const earlier = request();
      const first = await open(earlier);
      await retireList(list);
      const input = request();
      const error = await appRejection(open(input));
      expect(error.code).toBe(INCIDENT_REASONS_NOT_APPROVED.code);
      await expectNothingWritten(input);
      // the same operation, retried after the list was retired, is answered from the stored incident
      const again = await open(earlier);
      expect(again).toEqual(first);
      expect(await incidentsOf(earlier.workOrderId)).toBe(1);
      expect(await auditOf(earlier.actor.id)).toHaveLength(1);
      expect(await readOutboxEvents(db(), { aggregateId: first.incident_id })).toHaveLength(1);
      // and an operation id reused for another incident is still refused, before the list is read
      const reused = await appRejection(open({ ...earlier, reasonCode: 'TEST_REASON_B' }));
      expect(reused.code).toBe(RISK_WRITE_REJECTED.code);
    });
  });
});
