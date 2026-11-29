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
import { definePolicy, unresolved } from '@fixora/platform-policy';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import { createComplianceRequirementsReader as publicReader } from '../../contracts/public.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { connectTestDatabase } from '../../infrastructure/repositories/risk.test-support.js';
import { contextSchema, technicianCompliancePolicy } from '../../policies/technician-compliance.js';
import {
  REASON,
  auditReads,
  inRequest,
  inUnitOfWork,
  newUser,
} from '../commands/application.integration.test-support.js';
import { observed, operations } from '../commands/operations.test-support.js';
import { isRequirementSet } from './compliance-requirements.js';

/**
 * FIX-RISK-013 decisions D-1, D-5 and D-6 against a real PostgreSQL, through the public entry
 * Supply's adapters use. The two acceptance criteria are proven directly: (1) a recorded decision
 * carries the policy name, the version, the reason codes and the time; (2) with no active policy
 * nothing ever passes, whatever else is true. The credential tokens below are opaque test fixtures,
 * not credentials: no real value exists (OD-W3-02, OD-W3-03).
 */

const POLICY = technicianCompliancePolicy.name;
const ACTOR_ID = systemActorId('trust-risk.compliance-requirements', SYSTEM_ACTORS);
const CODES = Object.freeze(['FIXTURE_CODE_ALPHA', 'FIXTURE_CODE_BETA']);
const SKILLS = Object.freeze([randomUUID()]);
const GLOBAL = Object.freeze({});

interface DecisionRow {
  readonly id: string;
  readonly outcome: string;
  readonly reason_codes: readonly string[];
  readonly evaluated_at: Date;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly inputs_scope: unknown;
  readonly inputs_context: unknown;
  readonly policy_name: string;
  readonly policy_version: string;
  readonly service_version: string;
}

const { auditRowsFor } = auditReads(readAuditEvents);

describe('FIX-RISK-013 the requirement-set read against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const view = observed();
  const declared = createDeclaredPolicies([
    { definition: technicianCompliancePolicy, contextSchema },
  ]);
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const ops = () => operations(view, { declared });
  const readerOn = (on: Database, clock?: () => Date) =>
    publicReader({
      database: on,
      declared,
      logger: view.logger,
      telemetry: view.telemetry,
      serviceVersion: 'risk013-test',
      ...(clock === undefined ? {} : { clock }),
    });
  const read = (technicianId: string, clock?: () => Date) =>
    inUnitOfWork(() => readerOn(db(), clock).requirementsFor({ technicianId }));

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

  /** Retires every ACTIVE version so that the next test starts with no active policy. */
  afterEach(async () => {
    const rows = await db().transaction((tx) =>
      tx.query<{ id: string; version: number }>(
        "SELECT id, version FROM risk.policy_versions WHERE state = 'ACTIVE'",
      ),
    );
    for (const row of rows.rows) {
      await inRequest(db(), (tx) =>
        ops().retire.handle(tx, {
          versionId: row.id,
          expectedVersion: row.version,
          reason: REASON,
          actor: newUser(),
        }),
      );
    }
  });

  async function withdrawActive(): Promise<void> {
    const rows = await db().transaction((tx) =>
      tx.query<{ id: string; version: number }>(
        "SELECT id, version FROM risk.policy_versions WHERE state = 'ACTIVE'",
      ),
    );
    for (const row of rows.rows) {
      await inRequest(db(), (tx) =>
        ops().retire.handle(tx, {
          versionId: row.id,
          expectedVersion: row.version,
          reason: REASON,
          actor: newUser(),
        }),
      );
    }
  }

  interface Publish {
    readonly values?: Readonly<Record<string, unknown>>;
    readonly until?: 'DRAFT' | 'VALIDATED' | 'APPROVED' | 'ACTIVE';
    readonly effectiveFrom?: Date;
    readonly effectiveTo?: Date;
  }

  /** A version of the compliance policy at the global scope, walked along PE-12 through the commands. */
  async function publish(options: Publish = {}): Promise<void> {
    const until = options.until ?? 'ACTIVE';
    const creator = newUser();
    let version = await inRequest(db(), (tx) =>
      ops().create.handle(tx, {
        policyName: POLICY,
        scope: GLOBAL,
        values: options.values ?? {
          requiredCredentialCodes: [...CODES],
          requiredSkillIds: [...SKILLS],
        },
        ...(options.effectiveFrom === undefined ? {} : { effectiveFrom: options.effectiveFrom }),
        ...(options.effectiveTo === undefined ? {} : { effectiveTo: options.effectiveTo }),
        actor: creator,
      }),
    );
    if (until === 'DRAFT') return;
    version = await inRequest(db(), (tx) =>
      ops().validate.handle(tx, {
        versionId: version.id,
        expectedVersion: version.version,
        actor: creator,
      }),
    );
    if (until === 'VALIDATED') return;
    version = await inRequest(db(), (tx) =>
      ops().approve.handle(tx, {
        versionId: version.id,
        expectedVersion: version.version,
        reason: REASON,
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: newUser(),
      }),
    );
    if (until === 'APPROVED') return;
    await inRequest(db(), (tx) =>
      ops().activate.handle(tx, {
        environment: 'development' as const,
        versionId: version.id,
        expectedVersion: version.version,
        reason: REASON,
        actor: newUser(),
      }),
    );
  }

  async function decisionsOf(technicianId: string): Promise<DecisionRow[]> {
    const result = await db().transaction((tx) =>
      tx.query<DecisionRow & Record<string, unknown>>(
        'SELECT r.id, r.outcome, r.reason_codes, r.evaluated_at, r.actor_type, r.actor_id, r.subject_type, r.subject_id, r.inputs_scope, r.inputs_context, r.service_version, d.name AS policy_name, v.policy_version FROM risk.policy_decisions AS r JOIN risk.policy_definitions AS d ON d.id = r.policy_definition_id JOIN risk.policy_versions AS v ON v.id = r.policy_version_id WHERE r.subject_id = $1 ORDER BY r.evaluated_at',
        [technicianId],
      ),
    );
    return [...result.rows];
  }

  /** The label and number of the one ACTIVE version. */
  async function activeLabel(): Promise<{ label: string; number: number }> {
    const result = await db().transaction((tx) =>
      tx.query<{ policy_version: string; version_number: number }>(
        "SELECT policy_version, version_number FROM risk.policy_versions WHERE state = 'ACTIVE'",
      ),
    );
    const [row] = result.rows;
    if (row === undefined || result.rows.length !== 1)
      throw new Error('expected one ACTIVE version');
    return { label: row.policy_version, number: row.version_number };
  }

  async function decisionCount(): Promise<number> {
    const result = await db().transaction((tx) =>
      tx.query<{ n: string }>('SELECT count(*)::text AS n FROM risk.policy_decisions'),
    );
    return Number(result.rows[0]?.n);
  }

  describe('acceptance criterion 1: a decision records policy name, version, reason codes and time', () => {
    test('an ACTIVE version is published as data with a recorded allow decision', async () => {
      await publish();
      const active = await activeLabel();
      const technicianId = randomUUID();
      const before = Date.now();
      const answer = await read(technicianId);
      const after = Date.now();
      if (!isRequirementSet(answer))
        throw new Error(`expected a set, got ${JSON.stringify(answer)}`);
      expect(answer).toMatchObject({
        kind: 'REQUIREMENT_SET',
        policyName: POLICY,
        policyVersion: active.number,
        policyVersionLabel: active.label,
        requiredCredentialCodes: CODES,
        requiredSkillIds: SKILLS,
      });
      const rows = await decisionsOf(technicianId);
      expect(rows).toHaveLength(1);
      const [row] = rows;
      expect(row).toMatchObject({
        policy_name: POLICY,
        policy_version: active.label,
        outcome: 'allow',
        reason_codes: ['REQUIREMENT_SET_PUBLISHED'],
        actor_type: 'system',
        actor_id: ACTOR_ID,
        subject_type: 'technician',
        subject_id: technicianId,
        inputs_scope: { geography: {} },
        inputs_context: { subjectKind: 'technician' },
        service_version: 'risk013-test',
      });
      expect(row?.evaluated_at.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(row?.evaluated_at.getTime()).toBeLessThanOrEqual(after + 1000);
    });

    test('each read is evaluated again (no cache): two decisions, and a new version is seen at once', async () => {
      await publish();
      const first = await activeLabel();
      const technicianId = randomUUID();
      await read(technicianId);
      await read(technicianId);
      expect(await decisionsOf(technicianId)).toHaveLength(2);
      // supersede v1 by v2 with other values (the afterEach of the test retires, here by hand)
      const active = await db().transaction((tx) =>
        tx.query<{ id: string; version: number }>(
          "SELECT id, version FROM risk.policy_versions WHERE state = 'ACTIVE'",
        ),
      );
      for (const row of active.rows) {
        await inRequest(db(), (tx) =>
          ops().retire.handle(tx, {
            versionId: row.id,
            expectedVersion: row.version,
            reason: REASON,
            actor: newUser(),
          }),
        );
      }
      await publish({
        values: { requiredCredentialCodes: ['FIXTURE_CODE_GAMMA'], requiredSkillIds: [] },
      });
      const answer = await read(technicianId);
      expect(answer).toMatchObject({
        kind: 'REQUIREMENT_SET',
        policyVersion: first.number + 1,
        policyVersionLabel: `v${String(first.number + 1)}`,
        requiredCredentialCodes: ['FIXTURE_CODE_GAMMA'],
        requiredSkillIds: [],
      });
      const rows = await decisionsOf(technicianId);
      expect(rows.map((row) => row.policy_version)).toEqual([
        first.label,
        first.label,
        `v${String(first.number + 1)}`,
      ]);
    });

    test('an empty credential list is a recorded deny with its reason code and an audit row', async () => {
      await publish({ values: { requiredCredentialCodes: [], requiredSkillIds: [] } });
      const active = await activeLabel();
      const technicianId = randomUUID();
      const answer = await read(technicianId);
      expect(answer).toEqual({ kind: 'NO_REQUIREMENT_SET', reason: 'EMPTY_REQUIREMENT_SET' });
      const rows = await decisionsOf(technicianId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        policy_name: POLICY,
        policy_version: active.label,
        outcome: 'deny',
        reason_codes: ['REQUIREMENT_SET_EMPTY'],
      });
      const audit = await auditRowsFor(db(), rows[0]?.id ?? '', [ACTOR_ID]);
      expect(audit.map((row) => row.action)).toEqual(['policy-decision.record']);
    });
  });

  describe('acceptance criterion 2: no active policy never yields a pass', () => {
    async function expectNoSet(
      reason: string,
      technicianId = randomUUID(),
      clock?: () => Date,
    ): Promise<void> {
      const before = await decisionCount();
      const answer = await read(technicianId, clock);
      expect(answer).toEqual({ kind: 'NO_REQUIREMENT_SET', reason });
      expect(isRequirementSet(answer)).toBe(false);
      // a failed evaluation commits no decision (ADR-0010 PE-22)
      expect(await decisionCount()).toBe(before);
    }

    test('no version of the policy exists', async () => {
      await expectNoSet('NO_ACTIVE_POLICY');
    });

    test('a version that is only DRAFT, VALIDATED or APPROVED does not apply', async () => {
      for (const until of ['DRAFT', 'VALIDATED', 'APPROVED'] as const) {
        await publish({ until });
        await expectNoSet('NO_ACTIVE_POLICY');
      }
    });

    test('a RETIRED version does not apply', async () => {
      await publish();
      expect(isRequirementSet(await read(randomUUID()))).toBe(true);
      const active = await db().transaction((tx) =>
        tx.query<{ id: string; version: number }>(
          "SELECT id, version FROM risk.policy_versions WHERE state = 'ACTIVE'",
        ),
      );
      for (const row of active.rows) {
        await inRequest(db(), (tx) =>
          ops().retire.handle(tx, {
            versionId: row.id,
            expectedVersion: row.version,
            reason: REASON,
            actor: newUser(),
          }),
        );
      }
      await expectNoSet('NO_ACTIVE_POLICY');
    });

    test('an ACTIVE version outside its effective window does not apply (before and after)', async () => {
      const from = new Date(Date.now() + 3_600_000);
      await publish({ effectiveFrom: from });
      // the clock is before the window opens
      await expectNoSet('NO_ACTIVE_POLICY', randomUUID(), () => new Date());
      // a window that has closed while the state is still ACTIVE (PE-4: resolution uses the window)
      const active = await db().transaction((tx) =>
        tx.query<{ id: string; version: number }>(
          "SELECT id, version FROM risk.policy_versions WHERE state = 'ACTIVE'",
        ),
      );
      for (const row of active.rows) {
        await inRequest(db(), (tx) =>
          ops().retire.handle(tx, {
            versionId: row.id,
            expectedVersion: row.version,
            reason: REASON,
            actor: newUser(),
          }),
        );
      }
      const opens = new Date(Date.now() + 60_000);
      const closes = new Date(Date.now() + 3_600_000);
      await publish({ effectiveFrom: opens, effectiveTo: closes });
      await expectNoSet('NO_ACTIVE_POLICY', randomUUID(), () => new Date(Date.now() + 7_200_000));
    });

    test('a version that names a governed placeholder (OD-W3-02) is unresolved, never a set', async () => {
      await publish({
        values: {
          requiredCredentialCodes: unresolved('OD-W3-02'),
          requiredSkillIds: unresolved('OD-W3-02'),
        },
      });
      await expectNoSet('POLICY_UNRESOLVED');
    });

    test('a database that is closed is not a pass', async () => {
      await publish();
      const closed = connectTestDatabase();
      await closed.close();
      const answer = await inUnitOfWork(() =>
        readerOn(closed).requirementsFor({ technicianId: randomUUID() }),
      );
      expect(answer).toMatchObject({ kind: 'NO_REQUIREMENT_SET', reason: 'POLICY_UNAVAILABLE' });
    });

    test('a read outside a unit of work is not a pass', async () => {
      await publish();
      const answer = await readerOn(db()).requirementsFor({ technicianId: randomUUID() });
      expect(answer).toMatchObject({ kind: 'NO_REQUIREMENT_SET', reason: 'POLICY_UNAVAILABLE' });
    });

    test('a malformed technician id is not a pass and records nothing', async () => {
      await publish();
      const before = await decisionCount();
      const answer = await read('not-a-uuid');
      expect(answer).toEqual({ kind: 'NO_REQUIREMENT_SET', reason: 'INVALID_SUBJECT' });
      expect(await decisionCount()).toBe(before);
    });

    test('a lower-case code or a non-uuid skill id is a recorded deny and VALUES_INVALID, never a set', async () => {
      for (const values of [
        { requiredCredentialCodes: ['lower_case'], requiredSkillIds: [] },
        { requiredCredentialCodes: ['FIXTURE_CODE_ALPHA'], requiredSkillIds: ['not-a-uuid'] },
      ]) {
        await publish({ values });
        const technicianId = randomUUID();
        expect(await read(technicianId)).toEqual({
          kind: 'NO_REQUIREMENT_SET',
          reason: 'VALUES_INVALID',
        });
        expect(await decisionsOf(technicianId)).toMatchObject([
          { outcome: 'deny', reason_codes: ['REQUIREMENT_SET_INVALID'] },
        ]);
        await withdrawActive();
      }
    });

    test('the reader revalidates the grammar when a policy wrongly allows (second line)', async () => {
      await publish({ values: { requiredCredentialCodes: ['lower_case'], requiredSkillIds: [] } });
      const permissive = definePolicy({
        name: technicianCompliancePolicy.name,
        owner: 'trust-risk',
        description: 'A fixture that allows everything, to reach the reader revalidation.',
        parameters: { requiredCredentialCodes: 'string-list', requiredSkillIds: 'string-list' },
        reasons: ['REQUIREMENT_SET_PUBLISHED'],
        evaluate: () => ({ outcome: 'allow', reasons: ['REQUIREMENT_SET_PUBLISHED'] }),
      });
      const loose = publicReader({
        database: db(),
        declared: createDeclaredPolicies([{ definition: permissive, contextSchema }]),
        logger: view.logger,
        telemetry: view.telemetry,
        serviceVersion: 'risk013-test',
      });
      const answer = await inUnitOfWork(() =>
        loose.requirementsFor({ technicianId: randomUUID() }),
      );
      expect(answer).toEqual({ kind: 'NO_REQUIREMENT_SET', reason: 'VALUES_INVALID' });
    });

    test('blank credential text in a version is a recorded deny and VALUES_INVALID, never a set', async () => {
      await publish({ values: { requiredCredentialCodes: ['  '], requiredSkillIds: [] } });
      const technicianId = randomUUID();
      const answer = await read(technicianId);
      expect(answer).toEqual({ kind: 'NO_REQUIREMENT_SET', reason: 'VALUES_INVALID' });
      expect(await decisionsOf(technicianId)).toMatchObject([
        { outcome: 'deny', reason_codes: ['REQUIREMENT_SET_INVALID'] },
      ]);
    });
  });
});
