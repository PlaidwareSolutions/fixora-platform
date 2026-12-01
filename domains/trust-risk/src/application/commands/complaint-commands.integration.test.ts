import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import {
  type Database,
  type QueryRow,
  type Transaction,
  VERSION_CONFLICT,
} from '@fixora/platform-database';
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
  type ComplaintResponse,
  type TrustRiskApplication,
  createTrustRiskApplication,
} from '../../contracts/application.js';
import {
  COMPLAINT_CATEGORIES_NOT_APPROVED,
  COMPLAINT_CATEGORY_NOT_LISTED,
  COMPLAINT_NOT_FOUND,
  COMPLAINT_TRANSITION_INVALID,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_WRITE_REJECTED,
} from '../../domain/errors/risk-errors.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import {
  appRejection,
  connectTestDatabase,
  rejection,
} from '../../infrastructure/repositories/risk.test-support.js';
import { complaintCategoriesPolicy, contextSchema } from '../../policies/complaint-categories.js';
import { REASON, inRequest, inUnitOfWork } from './application.integration.test-support.js';
import type { AuditWriter } from './command-support.js';
import { journalingAudit, observed, repositoryOutbox } from './operations.test-support.js';

/**
 * FIX-RISK-008 decisions D-4 to D-9 and D-12 against a real PostgreSQL, through the composition-root
 * entry: `OpenComplaint`, the five steps of section 5, `GetComplaint` and `ListComplaints`.
 *
 * - **Fail closed (OD-W6-15):** with no ACTIVE `trust-risk.complaint-categories` version, a version
 *   that names the governed placeholder, an empty list or a malformed one, every open is
 *   `COMPLAINT_CATEGORIES_NOT_APPROVED` and nothing is written.
 * - **Staff only:** a system actor, registered or not, is `RISK_ACTOR_NOT_PERMITTED` on the open and
 *   on every step.
 * - **Every transition has a command:** each moves one step with one step row and one audit row; any
 *   other step is `COMPLAINT_TRANSITION_INVALID`, a stale version `VERSION_CONFLICT`, an unknown id
 *   `COMPLAINT_NOT_FOUND`; a replay by operation id writes nothing.
 * - **In the transaction of the state change:** `COMPLAINT_OPENED` with the open and
 *   `COMPLAINT_RESOLVED` with the resolution; a failing audit or append leaves nothing.
 * - **No consequence:** from OPEN to CLOSED, no block, override, hold, finding or decision is written
 *   and the only events are the two complaint events.
 *
 * The suite runs in order: the fail-closed cases first, then one approved test list (opaque codes of
 * the test database only; no real category exists), which the last case retires.
 */

const ADMIN = Object.freeze({ type: 'user' as const, id: randomUUID() });
const APPROVER = Object.freeze({ type: 'user' as const, id: randomUUID() });
const LIST = ['TEST_CATEGORY_A', 'TEST_CATEGORY_B'];
const STEPS = [
  ['triageComplaint', 'TRIAGED', 'risk.complaint.triage'],
  ['startComplaintInvestigation', 'INVESTIGATING', 'risk.complaint.investigate'],
  ['proposeComplaintResolution', 'RESOLUTION_PENDING', 'risk.complaint.propose-resolution'],
  ['resolveComplaint', 'RESOLVED', 'risk.complaint.resolve'],
  ['closeComplaint', 'CLOSED', 'risk.complaint.close'],
] as const;
type StepCommand = (typeof STEPS)[number][0];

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

const person = () => Object.freeze({ type: 'user' as const, id: randomUUID() });

describe('FIX-RISK-008 the complaint commands against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const view = observed();
  const declared = createDeclaredPolicies([
    { definition: complaintCategoriesPolicy, contextSchema },
  ]);
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const app = (options: { outbox?: Outbox; audit?: AuditWriter } = {}): TrustRiskApplication =>
    createTrustRiskApplication({
      database: db(),
      declared,
      logger: view.logger,
      telemetry: view.telemetry,
      outbox: options.outbox ?? repositoryOutbox(),
      audit: options.audit ?? journalingAudit,
    });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>) => inRequest(db(), work);

  const request = (change: Record<string, unknown> = {}) => ({
    workOrderId: randomUUID(),
    serviceRequestId: randomUUID(),
    subjectKind: 'TECHNICIAN',
    categoryCode: 'TEST_CATEGORY_A',
    operationId: randomUUID(),
    actor: person(),
    ...change,
  });
  const open = (input: Record<string, unknown>, application = app()) =>
    inTx((tx) => application.commands.openComplaint(tx, input as never));
  const step = (
    command: StepCommand,
    complaint: { complaint_id: string; version: number },
    change: Record<string, unknown> = {},
    application = app(),
  ): Promise<ComplaintResponse> =>
    inTx((tx) =>
      application.commands[command](tx, {
        complaintId: complaint.complaint_id,
        expectedVersion: complaint.version,
        operationId: randomUUID(),
        actor: person(),
        ...change,
      }),
    );
  const count = async (table: string, where = 'true', params: unknown[] = []) =>
    (
      await inTx((tx) =>
        tx.query<CountRow>(
          `SELECT count(*)::int AS count FROM ${table} WHERE ${where}`,
          params as never,
        ),
      )
    ).rows[0]?.count ?? -1;
  const complaintsOf = (workOrderId: string) =>
    count('risk.complaints', 'work_order_id = $1', [workOrderId]);
  const stepsOf = (complaintId: string) =>
    count('risk.complaint_transitions', 'complaint_id = $1', [complaintId]);
  const statusOf = async (complaintId: string) =>
    (
      await inTx((tx) =>
        tx.query<{ status: string; version: number } & QueryRow>(
          'SELECT status, version FROM risk.complaints WHERE id = $1',
          [complaintId],
        ),
      )
    ).rows[0];
  const auditOf = (actorId: string) => readAuditEvents(db(), { actorId });

  /** Writes nothing: no complaint for the work order, no audit row by the actor. */
  async function expectNothingWritten(input: {
    workOrderId: string;
    actor: { id: string };
  }): Promise<void> {
    expect(await complaintsOf(input.workOrderId)).toBe(0);
    expect(await auditOf(input.actor.id)).toEqual([]);
  }

  /** Walks a complaint to `target` through the commands, answering the last response. */
  async function walkTo(opened: ComplaintResponse, target: string): Promise<ComplaintResponse> {
    let current = opened;
    for (const [command, to] of STEPS) {
      if (current.status === target) break;
      current = await step(command, current);
      if (to === target) break;
    }
    expect(current.status).toBe(target);
    return current;
  }

  async function activateList(values: unknown): Promise<{ id: string; version: number }> {
    const application = app();
    const created = await inTx((tx) =>
      application.commands.createPolicyVersion(tx, {
        policyName: complaintCategoriesPolicy.name,
        scope: {},
        values: { categoryCodes: values },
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
    // never swallowed: the version really is ACTIVE before a test relies on it
    expect(active.state).toBe('ACTIVE');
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

  describe('fail closed until the founder and counsel approve a list (OD-W6-15)', () => {
    test('with no ACTIVE list version every open is COMPLAINT_CATEGORIES_NOT_APPROVED and nothing is written', async () => {
      const input = request();
      const error = await appRejection(open(input));
      expect(error.code).toBe(COMPLAINT_CATEGORIES_NOT_APPROVED.code);
      await expectNothingWritten(input);
    });

    test('a list that names the governed placeholder, an empty list, or a malformed one is ACTIVE and still no approved list', async () => {
      for (const values of [{ kind: 'unresolved', decision: 'OD-W6-15' }, [], ['lower_case']]) {
        const handle = await activateList(values);
        const input = request();
        const error = await appRejection(open(input));
        expect(error.code, JSON.stringify(values)).toBe(COMPLAINT_CATEGORIES_NOT_APPROVED.code);
        await expectNothingWritten(input);
        await retireList(handle);
      }
    });

    test('a list ACTIVE only at a narrower scope does not apply: the open reads the global scope (review NOTE-3)', async () => {
      const application = app();
      const created = await inTx((tx) =>
        application.commands.createPolicyVersion(tx, {
          policyName: complaintCategoriesPolicy.name,
          scope: { geography: { country: 'US' } },
          values: { categoryCodes: LIST },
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
      expect(active.state).toBe('ACTIVE');
      const input = request();
      const error = await appRejection(open(input));
      expect(error.code).toBe(COMPLAINT_CATEGORIES_NOT_APPROVED.code);
      await expectNothingWritten(input);
      await retireList({ id: created.policy_version_id, version: active.version });
    });

    test('a value that is not a list never reaches ACTIVE: validation refuses it', async () => {
      const error = await appRejection(activateList('TEST_CATEGORY_A'));
      expect(error.code).toBe('POLICY_VERSION_VALUES_INVALID');
    });
  });

  describe('with an approved test list in force', () => {
    let list: { id: string; version: number } | undefined;
    beforeAll(async () => {
      list = await activateList(LIST);
    });

    test('a staff member opens a complaint: one row, one audit row, one COMPLAINT_OPENED', async () => {
      const input = request();
      const opened = await open(input);
      expect(opened).toMatchObject({
        work_order_id: input.workOrderId,
        service_request_id: input.serviceRequestId,
        subject_kind: 'TECHNICIAN',
        category_code: 'TEST_CATEGORY_A',
        status: 'OPEN',
        version: 1,
      });
      expect(opened.policy_version).toMatch(/^v\d+$/);
      expect(opened).not.toHaveProperty('operation_id');
      expect(await complaintsOf(input.workOrderId)).toBe(1);
      const audit = await auditOf(input.actor.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actor_type: 'user',
        action: 'risk.complaint.open',
        resource_type: 'complaint',
        resource_id: opened.complaint_id,
        reason: null,
      });
      expect(audit[0]?.after_summary).toEqual({
        status: 'OPEN',
        subjectKind: 'TECHNICIAN',
        categoryCode: 'TEST_CATEGORY_A',
        policyName: 'trust-risk.complaint-categories',
        policyVersion: opened.policy_version,
        workOrderId: input.workOrderId,
      });
      const events = await readOutboxEvents(db(), { aggregateId: opened.complaint_id });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event_type: 'fixora.trust_risk.complaint_opened',
        aggregate_type: 'Complaint',
        actor_type: 'user',
        actor_id: input.actor.id,
        market_id: null,
      });
      expect(events[0]?.payload_json).toEqual({
        complaint_id: opened.complaint_id,
        work_order_id: input.workOrderId,
        service_request_id: input.serviceRequestId,
        subject_kind: 'TECHNICIAN',
        category_code: 'TEST_CATEGORY_A',
        policy_version_id: list?.id,
        status: 'OPEN',
      });
    });

    test('a replay by operation id returns the stored complaint and writes no audit row and no event', async () => {
      const input = request();
      const first = await open(input);
      const again = await open(input);
      expect(again).toEqual(first);
      expect(await complaintsOf(input.workOrderId)).toBe(1);
      expect(await auditOf(input.actor.id)).toHaveLength(1);
      expect(await readOutboxEvents(db(), { aggregateId: first.complaint_id })).toHaveLength(1);
    });

    test('an operation id reused for a different complaint is RISK_WRITE_REJECTED', async () => {
      const input = request();
      await open(input);
      const error = await appRejection(open({ ...input, categoryCode: 'TEST_CATEGORY_B' }));
      expect(error.code).toBe(RISK_WRITE_REJECTED.code);
      expect(await complaintsOf(input.workOrderId)).toBe(1);
      expect(await auditOf(input.actor.id)).toHaveLength(1);
    });

    test('a system actor, registered or not, is RISK_ACTOR_NOT_PERMITTED: nothing opens a complaint by itself', async () => {
      for (const actor of [
        { type: 'system', id: systemActorId('trust-risk.safety-escalated', SYSTEM_ACTORS) },
        { type: 'system', id: randomUUID() },
      ]) {
        const input = request({ actor });
        const error = await appRejection(open(input));
        expect(error.code).toBe(RISK_ACTOR_NOT_PERMITTED.code);
        expect(error.details).toMatchObject({ operation: 'open-complaint', actorType: 'system' });
        await expectNothingWritten(input);
      }
    });

    test('a category outside the approved list is COMPLAINT_CATEGORY_NOT_LISTED and nothing is written', async () => {
      const input = request({ categoryCode: 'TEST_CATEGORY_Z' });
      const error = await appRejection(open(input));
      expect(error.code).toBe(COMPLAINT_CATEGORY_NOT_LISTED.code);
      expect(error.details).toEqual({ policy_version: expect.stringMatching(/^v\d+$/) as string });
      await expectNothingWritten(input);
    });

    test('every transition has its command: OPEN to CLOSED, one step row and one audit row each', async () => {
      const opened = await open(request());
      let current = opened;
      for (const [command, to, action] of STEPS) {
        const actor = person();
        const before = current.status;
        current = await step(command, current, { actor });
        expect(current, command).toMatchObject({
          complaint_id: opened.complaint_id,
          status: to,
          version: STEPS.findIndex(([name]) => name === command) + 2,
          category_code: opened.category_code,
          policy_version: opened.policy_version,
        });
        const audit = await auditOf(actor.id);
        expect(audit, command).toHaveLength(1);
        expect(audit[0]).toMatchObject({
          action,
          resource_type: 'complaint',
          resource_id: opened.complaint_id,
          before_summary: { status: before },
          after_summary: { status: to },
        });
      }
      expect(await stepsOf(opened.complaint_id)).toBe(5);
    });

    test('every step out of order is COMPLAINT_TRANSITION_INVALID, nothing written; CLOSED is terminal', async () => {
      const opened = await open(request());
      // from OPEN, only triage is a step
      for (const [command] of STEPS.slice(1)) {
        const actor = person();
        const error = await appRejection(step(command, opened, { actor }));
        expect(error.code, command).toBe(COMPLAINT_TRANSITION_INVALID.code);
        expect(error.details, command).toMatchObject({ from: 'OPEN' });
        expect(await auditOf(actor.id)).toEqual([]);
      }
      const closed = await walkTo(opened, 'CLOSED');
      for (const [command] of STEPS) {
        const error = await appRejection(step(command, closed));
        expect(error.code, command).toBe(COMPLAINT_TRANSITION_INVALID.code);
        expect(error.details, command).toMatchObject({ from: 'CLOSED' });
      }
      expect(await stepsOf(opened.complaint_id)).toBe(5);
      expect(await statusOf(opened.complaint_id)).toEqual({ status: 'CLOSED', version: 6 });
    });

    test('a stale expected version is VERSION_CONFLICT with the current version; an unknown id is COMPLAINT_NOT_FOUND', async () => {
      const opened = await open(request());
      const triaged = await step('triageComplaint', opened);
      const stale = await appRejection(
        step('startComplaintInvestigation', { ...triaged, version: 1 }),
      );
      expect(stale.code).toBe(VERSION_CONFLICT.code);
      expect(stale.details).toEqual({ current_version: 2 });
      const missing = await appRejection(
        step('triageComplaint', { complaint_id: randomUUID(), version: 1 }),
      );
      expect(missing.code).toBe(COMPLAINT_NOT_FOUND.code);
      expect(await statusOf(opened.complaint_id)).toEqual({ status: 'TRIAGED', version: 2 });
    });

    test('a step replayed by operation id answers the complaint and writes nothing; reused elsewhere is RISK_WRITE_REJECTED', async () => {
      const opened = await open(request());
      const actor = person();
      const operationId = randomUUID();
      const triaged = await step('triageComplaint', opened, { actor, operationId });
      const again = await step('triageComplaint', opened, { actor, operationId });
      expect(again).toEqual(triaged);
      expect(await stepsOf(opened.complaint_id)).toBe(1);
      expect(await auditOf(actor.id)).toHaveLength(1);
      // the same operation id for another step or another complaint is refused
      const otherStep = await appRejection(
        step('startComplaintInvestigation', triaged, { operationId }),
      );
      expect(otherStep.code).toBe(RISK_WRITE_REJECTED.code);
      // review NOTE-2: the same step under the same operation id by another person is refused
      const otherPerson = await appRejection(step('triageComplaint', opened, { operationId }));
      expect(otherPerson.code).toBe(RISK_WRITE_REJECTED.code);
      expect(await stepsOf(opened.complaint_id)).toBe(1);
      const other = await open(request());
      const otherComplaint = await appRejection(step('triageComplaint', other, { operationId }));
      expect(otherComplaint.code).toBe(RISK_WRITE_REJECTED.code);
      expect(await statusOf(other.complaint_id)).toEqual({ status: 'OPEN', version: 1 });
    });

    test('a system actor cannot make any step', async () => {
      const opened = await open(request());
      for (const [command] of STEPS) {
        const error = await appRejection(
          step(command, opened, { actor: { type: 'system', id: randomUUID() } }),
        );
        expect(error.code, command).toBe(RISK_ACTOR_NOT_PERMITTED.code);
      }
      expect(await statusOf(opened.complaint_id)).toEqual({ status: 'OPEN', version: 1 });
    });

    test('COMPLAINT_RESOLVED is appended with the resolution only, by the resolver, in its transaction', async () => {
      const opened = await open(request());
      const pending = await walkTo(opened, 'RESOLUTION_PENDING');
      expect(await readOutboxEvents(db(), { aggregateId: opened.complaint_id })).toHaveLength(1);
      const resolver = person();
      const resolved = await step('resolveComplaint', pending, { actor: resolver });
      const events = await readOutboxEvents(db(), { aggregateId: opened.complaint_id });
      expect(events.map((event) => event.event_type)).toEqual([
        'fixora.trust_risk.complaint_opened',
        'fixora.trust_risk.complaint_resolved',
      ]);
      expect(events[1]).toMatchObject({ actor_type: 'user', actor_id: resolver.id });
      expect(events[1]?.payload_json).toMatchObject({
        complaint_id: opened.complaint_id,
        status: 'RESOLVED',
        policy_version_id: list?.id,
      });
      await step('closeComplaint', resolved);
      expect(await readOutboxEvents(db(), { aggregateId: opened.complaint_id })).toHaveLength(2);
    });

    test('a failing audit write or a failing append leaves nothing, on the open and on the resolution (one transaction)', async () => {
      const failingAudit: AuditWriter = () => Promise.reject(new Error('audit down'));
      const failingOutbox = {
        ...repositoryOutbox(),
        append: () => Promise.reject(new Error('outbox down')),
      } as unknown as Outbox;
      for (const application of [app({ audit: failingAudit }), app({ outbox: failingOutbox })]) {
        const input = request();
        await rejection(open(input, application));
        await expectNothingWritten(input);
        const pending = await walkTo(await open(request()), 'RESOLUTION_PENDING');
        await rejection(step('resolveComplaint', pending, {}, application));
        expect(await statusOf(pending.complaint_id)).toEqual({
          status: 'RESOLUTION_PENDING',
          version: 4,
        });
        expect(await stepsOf(pending.complaint_id)).toBe(3);
        expect(await readOutboxEvents(db(), { aggregateId: pending.complaint_id })).toHaveLength(1);
      }
      // a failure after the command rolls the step and its event back too
      const pending = await walkTo(await open(request()), 'RESOLUTION_PENDING');
      await rejection(
        inTx(async (tx) => {
          await app().commands.resolveComplaint(tx, {
            complaintId: pending.complaint_id,
            expectedVersion: pending.version,
            operationId: randomUUID(),
            actor: person(),
          });
          throw new Error('the request failed after the command');
        }),
      );
      expect(await statusOf(pending.complaint_id)).toEqual({
        status: 'RESOLUTION_PENDING',
        version: 4,
      });
      expect(await readOutboxEvents(db(), { aggregateId: pending.complaint_id })).toHaveLength(1);
    });

    test('no consequence follows from OPEN to CLOSED: no block, override, hold, finding or decision; only the two complaint events', async () => {
      const tables = [
        'risk.eligibility_blocks',
        'risk.manual_overrides',
        'risk.retention_holds',
        'risk.risk_findings',
        'risk.policy_decisions',
        'risk.deletion_decisions',
        'risk.incidents',
      ];
      const before = await Promise.all(tables.map((table) => count(table)));
      const types: string[] = [];
      const application = app({ outbox: recordingOutbox(types) });
      const opened = await open(request(), application);
      let current = opened;
      for (const [command] of STEPS) current = await step(command, current, {}, application);
      expect(current.status).toBe('CLOSED');
      expect(await Promise.all(tables.map((table) => count(table)))).toEqual(before);
      expect(types).toEqual([
        'fixora.trust_risk.complaint_opened',
        'fixora.trust_risk.complaint_resolved',
      ]);
    });

    test('GetComplaint answers the complaint as it is now and audits the read; an unknown id is COMPLAINT_NOT_FOUND', async () => {
      const opened = await open(request());
      const triaged = await step('triageComplaint', opened);
      const reader = person();
      const read = await inUnitOfWork(() =>
        app().queries.getComplaint({
          complaintId: opened.complaint_id.toUpperCase(),
          actor: reader,
        }),
      );
      expect(read).toEqual(triaged);
      const audit = await auditOf(reader.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        action: 'risk.complaint.read',
        resource_type: 'complaint',
        resource_id: opened.complaint_id,
        after_summary: { count: 1 },
      });
      const missing = await appRejection(
        inUnitOfWork(() =>
          app().queries.getComplaint({ complaintId: randomUUID(), actor: reader }),
        ),
      );
      expect(missing.code).toBe(COMPLAINT_NOT_FOUND.code);
      expect(await auditOf(reader.id)).toHaveLength(1);
    });

    test('ListComplaints answers one work order’s complaints newest first and audits the count', async () => {
      const first = request();
      const a = await open(first);
      const b = await open({ ...first, operationId: randomUUID(), subjectKind: 'CONTRACTOR' });
      await open(request());
      const reader = person();
      const listed = await inUnitOfWork(() =>
        app().queries.listComplaints({ workOrderId: first.workOrderId, actor: reader }),
      );
      expect(listed.truncated).toBe(false);
      // created_at is the database clock to the millisecond and the tiebreak a random UUID, so two
      // quick opens can share a tick: the expected order is the documented key, read back
      const keyed = await inTx((tx) =>
        tx.query<{ id: string } & QueryRow>(
          'SELECT id FROM risk.complaints WHERE id = ANY($1::uuid[]) ORDER BY created_at DESC, id DESC',
          [[a.complaint_id, b.complaint_id]] as never,
        ),
      );
      expect(keyed.rows.map((row) => row.id)).toHaveLength(2);
      expect(listed.complaints.map((complaint) => complaint.complaint_id)).toEqual(
        keyed.rows.map((row) => row.id),
      );
      const empty = await inUnitOfWork(() =>
        app().queries.listComplaints({ workOrderId: randomUUID(), actor: reader }),
      );
      expect(empty).toEqual({ complaints: [], truncated: false });
      const audit = await auditOf(reader.id);
      expect(audit.map((row) => [row.resource_type, row.after_summary])).toEqual([
        ['work_order', { count: 2, truncated: false }],
        ['work_order', { count: 0, truncated: false }],
      ]);
    });

    test('a retired list is no longer in force: every open is refused, a replay still answers, steps still work', async () => {
      if (list === undefined) throw new Error('no list');
      const earlier = request();
      const first = await open(earlier);
      await retireList(list);
      const input = request();
      const error = await appRejection(open(input));
      expect(error.code).toBe(COMPLAINT_CATEGORIES_NOT_APPROVED.code);
      await expectNothingWritten(input);
      // the same operation, retried after the list was retired, is answered from the stored complaint
      const again = await open(earlier);
      expect(again).toEqual(first);
      expect(await complaintsOf(earlier.workOrderId)).toBe(1);
      expect(await auditOf(earlier.actor.id)).toHaveLength(1);
      expect(await readOutboxEvents(db(), { aggregateId: first.complaint_id })).toHaveLength(1);
      // an operation id reused for another complaint is still refused, before the list is read
      const reused = await appRejection(open({ ...earlier, categoryCode: 'TEST_CATEGORY_B' }));
      expect(reused.code).toBe(RISK_WRITE_REJECTED.code);
      // a complaint already open is worked to closure: the list governs opening only
      expect((await walkTo(first, 'CLOSED')).policy_version).toBe(first.policy_version);
    });
  });
});
