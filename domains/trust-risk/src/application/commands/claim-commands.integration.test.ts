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
  type ClaimResponse,
  type TrustRiskApplication,
  createTrustRiskApplication,
} from '../../contracts/application.js';
import {
  CLAIM_DECISION_SEPARATION_REQUIRED,
  CLAIM_EVIDENCE_ALREADY_RECORDED,
  CLAIM_EVIDENCE_REFERENCE_UNKNOWN,
  CLAIM_INCIDENT_MISMATCH,
  CLAIM_INCIDENT_UNKNOWN,
  CLAIM_NOT_FOUND,
  CLAIM_OUTCOMES_NOT_APPROVED,
  CLAIM_OUTCOME_NOT_LISTED,
  CLAIM_TRANSITION_INVALID,
  CLAIM_WITHDRAWAL_SEPARATION_REQUIRED,
  RISK_ACTOR_NOT_PERMITTED,
  RISK_WRITE_REJECTED,
} from '../../domain/errors/risk-errors.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import {
  appRejection,
  connectTestDatabase,
  rejection,
} from '../../infrastructure/repositories/risk.test-support.js';
import { claimOutcomesPolicy, contextSchema } from '../../policies/claim-outcomes.js';
import {
  contextSchema as incidentContextSchema,
  incidentReasonsPolicy,
} from '../../policies/incident-reasons.js';
import { REASON, inRequest, inUnitOfWork } from './application.integration.test-support.js';
import type { AuditWriter } from './command-support.js';
import { journalingAudit, observed, repositoryOutbox } from './operations.test-support.js';

/**
 * FIX-RISK-009 decisions D-2 to D-11 against a real PostgreSQL, through the composition-root entry:
 * the six claim commands and the two reads.
 *
 * - **Every transition has a command and a test:** `OPEN -> EVIDENCE_GATHERING -> REVIEW ->
 *   DECISION -> REMEDIATION -> CLOSED`, and every out-of-order move is `CLAIM_TRANSITION_INVALID`
 *   with nothing written.
 * - **Fail closed (OD-W6-16):** with no ACTIVE `trust-risk.claim-outcomes` version, a placeholder, an
 *   empty or a malformed list (each asserted ACTIVE first, never swallowed), the decision is
 *   `CLAIM_OUTCOMES_NOT_APPROVED`, so the claim stays in REVIEW.
 * - **Staff only, role separation:** a system actor is `RISK_ACTOR_NOT_PERMITTED` for every command;
 *   the opener cannot decide.
 * - **Idempotent and audited:** one audit row per change; a replay by operation id writes neither
 *   audit row nor event; a reused operation id is `RISK_WRITE_REJECTED`.
 * - **Events in the transaction of the change:** `CLAIM_OPENED`, `CLAIM_DECIDED` and `CLAIM_CLOSED`
 *   only; a failing audit write or outbox rolls the change back.
 * - **No consequence:** no block, override, retention hold, finding or incident change follows.
 */

const ADMIN = Object.freeze({ type: 'user' as const, id: randomUUID() });
const APPROVER = Object.freeze({ type: 'user' as const, id: randomUUID() });
const LIST = ['TEST_OUTCOME_A', 'TEST_OUTCOME_B'];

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

describe('FIX-RISK-009 the claim commands against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const view = observed();
  const declared = createDeclaredPolicies([
    { definition: claimOutcomesPolicy, contextSchema },
    { definition: incidentReasonsPolicy, contextSchema: incidentContextSchema },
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
  const count = async (table: string, where = 'true', params: unknown[] = []) =>
    (
      await inTx((tx) =>
        tx.query<CountRow>(
          `SELECT count(*)::int AS count FROM ${table} WHERE ${where}`,
          params as never,
        ),
      )
    ).rows[0]?.count ?? -1;
  const auditOf = (actorId: string) => readAuditEvents(db(), { actorId });
  const eventsOf = (claimId: string) => readOutboxEvents(db(), { aggregateId: claimId });

  const openInput = (change: Record<string, unknown> = {}) => ({
    workOrderId: randomUUID(),
    serviceRequestId: randomUUID(),
    incidentId: null,
    operationId: randomUUID(),
    actor: person(),
    ...change,
  });
  const open = (input: Record<string, unknown>, application = app()) =>
    inTx((tx) => application.commands.openClaim(tx, input as never));
  const evidence = (
    claim: ClaimResponse,
    change: Record<string, unknown> = {},
    application = app(),
  ) =>
    inTx((tx) =>
      application.commands.recordClaimEvidence(tx, {
        claimId: claim.claim_id,
        kind: 'WORK_ORDER',
        referenceId: randomUUID(),
        operationId: randomUUID(),
        actor: person(),
        ...change,
      } as never),
    );
  type Step = 'submitClaimForReview' | 'startClaimRemediation' | 'closeClaim';
  const step = (
    command: Step,
    claim: ClaimResponse,
    change: Record<string, unknown> = {},
    application = app(),
  ) =>
    inTx((tx) =>
      application.commands[command](tx, {
        claimId: claim.claim_id,
        expectedVersion: claim.version,
        operationId: randomUUID(),
        actor: person(),
        ...change,
      }),
    );
  const decide = (
    claim: ClaimResponse,
    change: Record<string, unknown> = {},
    application = app(),
  ) =>
    inTx((tx) =>
      application.commands.decideClaim(tx, {
        claimId: claim.claim_id,
        expectedVersion: claim.version,
        outcomeCode: 'TEST_OUTCOME_A',
        operationId: randomUUID(),
        actor: person(),
        environment: 'production' as const,
        ...change,
      }),
    );
  /** A claim opened by `opener` and moved to REVIEW. */
  async function inReview(opener = person()): Promise<ClaimResponse> {
    const opened = await open(openInput({ actor: opener }));
    const gathered = await evidence(opened);
    return step('submitClaimForReview', gathered.claim);
  }
  /** Writes nothing new about the claim: same status and version, no new audit row or event. */
  async function expectUnchanged(claim: ClaimResponse, actorId: string): Promise<void> {
    const read = await inUnitOfWork(() =>
      app().queries.getClaim({ claimId: claim.claim_id, actor: person() }),
    );
    expect([read.claim.status, read.claim.version]).toEqual([claim.status, claim.version]);
    expect((await auditOf(actorId)).filter((row) => row.action !== 'risk.claim.read')).toEqual([]);
  }

  async function activateList(values: unknown): Promise<{ id: string; version: number }> {
    const application = app();
    const created = await inTx((tx) =>
      application.commands.createPolicyVersion(tx, {
        policyName: claimOutcomesPolicy.name,
        scope: {},
        values: { outcomeCodes: values },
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

  describe('before any outcome list (the OD-W6-16 placeholder)', () => {
    test('a staff member opens a claim: one row, one audit row, one CLAIM_OPENED', async () => {
      const input = openInput();
      const opened = await open(input);
      expect(opened).toMatchObject({
        work_order_id: input.workOrderId,
        service_request_id: input.serviceRequestId,
        incident_id: null,
        status: 'OPEN',
        outcome_code: null,
        outcome_policy_version: null,
        version: 1,
      });
      expect(opened).not.toHaveProperty('operation_id');
      const audit = await auditOf(input.actor.id);
      expect(audit.map((row) => [row.action, row.resource_type, row.resource_id])).toEqual([
        ['risk.claim.open', 'claim', opened.claim_id],
      ]);
      expect(audit[0]?.after_summary).toEqual({
        status: 'OPEN',
        workOrderId: input.workOrderId,
        incidentId: null,
      });
      const events = await eventsOf(opened.claim_id);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        event_type: 'fixora.trust_risk.claim_opened',
        aggregate_type: 'Claim',
        actor_type: 'user',
        actor_id: input.actor.id,
        market_id: null,
      });
      expect(events[0]?.payload_json).toEqual({
        claim_id: opened.claim_id,
        work_order_id: input.workOrderId,
        service_request_id: input.serviceRequestId,
        incident_id: null,
        status: 'OPEN',
      });
    });

    test('evidence, then review, are possible; with no ACTIVE list the decision is CLAIM_OUTCOMES_NOT_APPROVED and the claim stays in REVIEW', async () => {
      const review = await inReview();
      expect(review.status).toBe('REVIEW');
      const decider = person();
      const error = await appRejection(decide(review, { actor: decider }));
      expect(error.code).toBe(CLAIM_OUTCOMES_NOT_APPROVED.code);
      await expectUnchanged(review, decider.id);
      expect(await eventsOf(review.claim_id)).toHaveLength(1);
    });

    test('a placeholder, an empty or a malformed list is ACTIVE and still no approved list', async () => {
      for (const values of [{ kind: 'unresolved', decision: 'OD-W6-16' }, [], ['lower_case']]) {
        const handle = await activateList(values);
        expect(handle.id, JSON.stringify(values)).toMatch(/^[0-9a-f-]{36}$/);
        const review = await inReview();
        const decider = person();
        const error = await appRejection(decide(review, { actor: decider }));
        expect(error.code, JSON.stringify(values)).toBe(CLAIM_OUTCOMES_NOT_APPROVED.code);
        await expectUnchanged(review, decider.id);
        await retireList(handle);
      }
    });
  });

  test.each([
    ['production', 'production'],
    ['an unset environment', undefined],
  ])(
    'founder round 25 (review of #494): with %s a TEST_ list approved elsewhere is not activated, nothing written',
    async (_name, environment) => {
      const application = app();
      const created = await inTx((tx) =>
        application.commands.createPolicyVersion(tx, {
          policyName: claimOutcomesPolicy.name,
          scope: {},
          values: { outcomeCodes: ['TEST_CLAIM_OUTCOME_HIDDEN'] },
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
      const auditsBefore = (await auditOf(APPROVER.id)).length;
      const eventsBefore = (await eventsOf(created.policy_version_id)).length;
      const error = await appRejection(
        inTx((tx) =>
          application.commands.activatePolicyVersion(tx, {
            versionId: created.policy_version_id,
            expectedVersion: approved.version,
            reason: REASON,
            environment: environment as 'production',
            actor: APPROVER,
          }),
        ),
      );
      expect(error.code).toBe('POLICY_TEST_VALUES_NOT_PERMITTED');
      if (admin === undefined) throw new Error('admin not initialised');
      const [row] = await admin.rows<{ state: string; version: number }>(
        'SELECT state, version FROM risk.policy_versions WHERE id = $1',
        [created.policy_version_id],
      );
      expect(row).toEqual({ state: 'APPROVED', version: approved.version });
      expect((await auditOf(APPROVER.id)).length).toBe(auditsBefore);
      expect((await eventsOf(created.policy_version_id)).length).toBe(eventsBefore);
    },
  );

  describe('with an approved test list in force', () => {
    let list: { id: string; version: number } | undefined;
    beforeAll(async () => {
      list = await activateList(LIST);
    });

    test('the whole path: each step is one change, one audit row, and only the open, the decision and the close publish', async () => {
      const opener = person();
      const types: string[] = [];
      const application = app({ outbox: recordingOutbox(types) });
      const opened = await open(openInput({ actor: opener }), application);
      const gatherer = person();
      const first = await evidence(opened, { actor: gatherer }, application);
      expect(first.claim).toMatchObject({ status: 'EVIDENCE_GATHERING', version: 2 });
      expect(first.evidence).toMatchObject({ kind: 'WORK_ORDER' });
      // a second reference keeps the state and the version
      const second = await evidence(first.claim, { actor: gatherer }, application);
      expect(second.claim).toMatchObject({ status: 'EVIDENCE_GATHERING', version: 2 });
      const reviewer = person();
      const review = await step(
        'submitClaimForReview',
        second.claim,
        { actor: reviewer },
        application,
      );
      expect(review).toMatchObject({ status: 'REVIEW', version: 3 });
      const decider = person();
      const decided = await decide(review, { actor: decider }, application);
      expect(decided).toMatchObject({
        status: 'DECISION',
        version: 4,
        outcome_code: 'TEST_OUTCOME_A',
        outcome_policy_version: expect.stringMatching(/^v\d+$/) as string,
      });
      const remediation = await step(
        'startClaimRemediation',
        decided,
        { actor: reviewer },
        application,
      );
      expect(remediation).toMatchObject({ status: 'REMEDIATION', version: 5 });
      const closed = await step('closeClaim', remediation, { actor: reviewer }, application);
      expect(closed).toMatchObject({
        status: 'CLOSED',
        version: 6,
        outcome_code: 'TEST_OUTCOME_A',
      });
      expect(types).toEqual([
        'fixora.trust_risk.claim_opened',
        'fixora.trust_risk.claim_decided',
        'fixora.trust_risk.claim_closed',
      ]);
      const events = await eventsOf(opened.claim_id);
      expect(events.map((event) => [event.event_type, event.actor_id])).toEqual([
        ['fixora.trust_risk.claim_opened', opener.id],
        ['fixora.trust_risk.claim_decided', decider.id],
        ['fixora.trust_risk.claim_closed', reviewer.id],
      ]);
      expect(events[1]?.payload_json).toEqual({
        claim_id: opened.claim_id,
        work_order_id: opened.work_order_id,
        service_request_id: opened.service_request_id,
        outcome_code: 'TEST_OUTCOME_A',
        policy_version_id: list?.id,
        status: 'DECISION',
      });
      // the withdrawal plan, Part B: every close publishes CLAIM_CLOSED version 2, DECIDED
      expect([events[2]?.event_version, events[2]?.payload_json]).toEqual([
        2,
        {
          claim_id: opened.claim_id,
          work_order_id: opened.work_order_id,
          service_request_id: opened.service_request_id,
          outcome_code: 'TEST_OUTCOME_A',
          policy_version_id: list?.id,
          closed_reason: 'DECIDED',
          status: 'CLOSED',
        },
      ]);
      expect((await auditOf(gatherer.id)).map((row) => row.action)).toEqual([
        'risk.claim.evidence',
        'risk.claim.evidence',
      ]);
      expect(
        (await auditOf(reviewer.id)).map((row) => [
          row.action,
          row.before_summary,
          row.after_summary,
        ]),
      ).toEqual([
        ['risk.claim.review', { status: 'EVIDENCE_GATHERING' }, { status: 'REVIEW' }],
        ['risk.claim.remediation', { status: 'DECISION' }, { status: 'REMEDIATION' }],
        ['risk.claim.close', { status: 'REMEDIATION' }, { status: 'CLOSED' }],
      ]);
      expect((await auditOf(decider.id)).map((row) => row.after_summary)).toEqual([
        {
          status: 'DECISION',
          outcomeCode: 'TEST_OUTCOME_A',
          policyName: 'trust-risk.claim-outcomes',
          policyVersion: decided.outcome_policy_version,
        },
      ]);
      // GetClaim: the claim, its two references oldest first and its five steps, audited with counts
      const reader = person();
      const detail = await inUnitOfWork(() =>
        app().queries.getClaim({ claimId: opened.claim_id.toUpperCase(), actor: reader }),
      );
      expect(detail.claim).toEqual(closed);
      expect(detail.evidence.map((entry) => entry.evidence_id)).toEqual([
        first.evidence.evidence_id,
        second.evidence.evidence_id,
      ]);
      expect(detail.steps.map((entry) => entry.to)).toEqual([
        'EVIDENCE_GATHERING',
        'REVIEW',
        'DECISION',
        'REMEDIATION',
        'CLOSED',
      ]);
      expect(JSON.stringify(detail)).not.toContain(opener.id);
      expect((await auditOf(reader.id)).map((row) => [row.action, row.after_summary])).toEqual([
        ['risk.claim.read', { count: 1, evidenceCount: 2 }],
      ]);
    });

    test('every out-of-order move is CLAIM_TRANSITION_INVALID and writes nothing', async () => {
      const opened = await open(openInput());
      const actor = person();
      for (const command of [
        'submitClaimForReview',
        'startClaimRemediation',
        'closeClaim',
      ] as const) {
        const error = await appRejection(step(command, opened, { actor }));
        expect(error.code, command).toBe(CLAIM_TRANSITION_INVALID.code);
        expect(error.details, command).toMatchObject({ from: 'OPEN' });
      }
      expect((await appRejection(decide(opened, { actor }))).code).toBe(
        CLAIM_TRANSITION_INVALID.code,
      );
      await expectUnchanged(opened, actor.id);
      // no evidence after the review: section 5 has no arrow back
      const review = await inReview();
      const late = await appRejection(evidence(review, { actor }));
      expect([late.code, late.details]).toEqual([
        CLAIM_TRANSITION_INVALID.code,
        { from: 'REVIEW', operation: 'record-evidence' },
      ]);
      await expectUnchanged(review, actor.id);
    });

    test('a stale version is VERSION_CONFLICT and writes nothing', async () => {
      const review = await inReview();
      const actor = person();
      const error = await appRejection(
        step('submitClaimForReview', review, { actor, expectedVersion: 1 }),
      );
      expect(error.code).toBe('VERSION_CONFLICT');
      const decision = await appRejection(decide(review, { actor, expectedVersion: 2 }));
      expect(decision.code).toBe('VERSION_CONFLICT');
      await expectUnchanged(review, actor.id);
    });

    test.each(['development', 'staging'] as const)(
      'founder round 25 (OD-RISK-009-03): in %s the person who opened the claim may decide it',
      async (environment) => {
        const opener = person();
        const review = await inReview(opener);
        const decided = await decide(review, { actor: opener, environment });
        expect(decided).toMatchObject({ status: 'DECISION', outcome_code: 'TEST_OUTCOME_A' });
        expect((await auditOf(opener.id)).map((row) => row.action)).toEqual([
          'risk.claim.open',
          'risk.claim.decide',
        ]);
      },
    );

    test.each([
      ['production', 'production'],
      ['an unset environment', undefined],
      ['an unknown environment', 'preview'],
    ])(
      'founder round 25 (OD-RISK-009-03): with %s the opener is refused and nothing is written',
      async (_name, environment) => {
        const opener = person();
        const review = await inReview(opener);
        const error = await appRejection(decide(review, { actor: opener, environment }));
        expect(error.code).toBe(CLAIM_DECISION_SEPARATION_REQUIRED.code);
        const read = await inUnitOfWork(() =>
          app().queries.getClaim({ claimId: review.claim_id, actor: person() }),
        );
        expect(read.claim).toMatchObject({ status: 'REVIEW', version: review.version });
        expect((await auditOf(opener.id)).map((row) => row.action)).toEqual(['risk.claim.open']);
        expect((await eventsOf(review.claim_id)).map((event) => event.event_type)).toEqual([
          'fixora.trust_risk.claim_opened',
        ]);
      },
    );

    test('the person who opened the claim may not decide it', async () => {
      const opener = person();
      const review = await inReview(opener);
      const error = await appRejection(decide(review, { actor: opener }));
      expect(error.code).toBe(CLAIM_DECISION_SEPARATION_REQUIRED.code);
      const read = await inUnitOfWork(() =>
        app().queries.getClaim({ claimId: review.claim_id, actor: person() }),
      );
      expect(read.claim).toMatchObject({ status: 'REVIEW', version: review.version });
      expect((await auditOf(opener.id)).map((row) => row.action)).toEqual(['risk.claim.open']);
    });

    test('an outcome outside the approved list is CLAIM_OUTCOME_NOT_LISTED and writes nothing', async () => {
      const review = await inReview();
      const actor = person();
      const error = await appRejection(decide(review, { actor, outcomeCode: 'TEST_OUTCOME_Z' }));
      expect([error.code, error.details]).toEqual([
        CLAIM_OUTCOME_NOT_LISTED.code,
        { policy_version: expect.stringMatching(/^v\d+$/) as string },
      ]);
      await expectUnchanged(review, actor.id);
    });

    test('a system actor, registered or not, is RISK_ACTOR_NOT_PERMITTED for every command', async () => {
      const review = await inReview();
      for (const actor of [
        { type: 'system', id: systemActorId('trust-risk.safety-escalated', SYSTEM_ACTORS) },
        { type: 'system', id: randomUUID() },
      ]) {
        const input = openInput({ actor });
        expect((await appRejection(open(input))).code).toBe(RISK_ACTOR_NOT_PERMITTED.code);
        expect(await count('risk.claims', 'work_order_id = $1', [input.workOrderId])).toBe(0);
        expect((await appRejection(evidence(review, { actor }))).code).toBe(
          RISK_ACTOR_NOT_PERMITTED.code,
        );
        for (const command of [
          'submitClaimForReview',
          'startClaimRemediation',
          'closeClaim',
        ] as const) {
          expect((await appRejection(step(command, review, { actor }))).code, command).toBe(
            RISK_ACTOR_NOT_PERMITTED.code,
          );
        }
        expect((await appRejection(decide(review, { actor }))).code).toBe(
          RISK_ACTOR_NOT_PERMITTED.code,
        );
        expect(await auditOf(actor.id)).toEqual([]);
      }
    });

    test('a replay by operation id answers the stored result and writes no audit row and no event, for every command', async () => {
      const opener = person();
      const input = openInput({ actor: opener });
      const opened = await open(input);
      expect(await open(input)).toEqual(opened);
      const gatherer = person();
      const evidenceInput = {
        claimId: opened.claim_id,
        kind: 'WORK_ORDER',
        referenceId: randomUUID(),
        operationId: randomUUID(),
        actor: gatherer,
      };
      const first = await inTx((tx) =>
        app().commands.recordClaimEvidence(tx, evidenceInput as never),
      );
      const again = await inTx((tx) =>
        app().commands.recordClaimEvidence(tx, evidenceInput as never),
      );
      expect(again).toEqual(first);
      const reviewer = person();
      const reviewInput = {
        claimId: opened.claim_id,
        expectedVersion: first.claim.version,
        operationId: randomUUID(),
        actor: reviewer,
      };
      const review = await inTx((tx) => app().commands.submitClaimForReview(tx, reviewInput));
      expect(await inTx((tx) => app().commands.submitClaimForReview(tx, reviewInput))).toEqual(
        review,
      );
      const decider = person();
      const decideInput = {
        claimId: opened.claim_id,
        expectedVersion: review.version,
        outcomeCode: 'TEST_OUTCOME_B',
        operationId: randomUUID(),
        actor: decider,
        environment: 'production' as const,
      };
      const decided = await inTx((tx) => app().commands.decideClaim(tx, decideInput));
      expect(await inTx((tx) => app().commands.decideClaim(tx, decideInput))).toEqual(decided);
      expect((await auditOf(opener.id)).map((row) => row.action)).toEqual(['risk.claim.open']);
      expect((await auditOf(gatherer.id)).map((row) => row.action)).toEqual([
        'risk.claim.evidence',
      ]);
      expect((await auditOf(reviewer.id)).map((row) => row.action)).toEqual(['risk.claim.review']);
      expect((await auditOf(decider.id)).map((row) => row.action)).toEqual(['risk.claim.decide']);
      expect((await eventsOf(opened.claim_id)).map((event) => event.event_type)).toEqual([
        'fixora.trust_risk.claim_opened',
        'fixora.trust_risk.claim_decided',
      ]);
      // the same operation ids for other requests are refused, and nothing changes
      expect((await appRejection(open({ ...input, workOrderId: randomUUID() }))).code).toBe(
        RISK_WRITE_REJECTED.code,
      );
      expect(
        (
          await appRejection(
            inTx((tx) =>
              app().commands.recordClaimEvidence(tx, {
                ...evidenceInput,
                referenceId: randomUUID(),
              } as never),
            ),
          )
        ).code,
      ).toBe(RISK_WRITE_REJECTED.code);
      expect(
        (
          await appRejection(
            inTx((tx) =>
              app().commands.decideClaim(tx, { ...decideInput, outcomeCode: 'TEST_OUTCOME_A' }),
            ),
          )
        ).code,
      ).toBe(RISK_WRITE_REJECTED.code);
      expect(
        (
          await appRejection(
            inTx((tx) =>
              app().commands.startClaimRemediation(tx, {
                ...reviewInput,
                expectedVersion: decided.version,
              }),
            ),
          )
        ).code,
      ).toBe(RISK_WRITE_REJECTED.code);
      expect(await count('risk.claims', 'id = $1 AND version = 4', [opened.claim_id])).toBe(1);
    });

    test('an incident must exist and concern the same work order; so must an incident named as evidence (review NOTE-1)', async () => {
      const incidentApp = app();
      const workOrderId = randomUUID();
      const incidentList = await (async () => {
        const created = await inTx((tx) =>
          incidentApp.commands.createPolicyVersion(tx, {
            policyName: incidentReasonsPolicy.name,
            scope: {},
            values: { reasonCodes: ['TEST_REASON_A'] },
            effectiveFrom: null,
            effectiveTo: null,
            actor: ADMIN,
          }),
        );
        const validated = await inTx((tx) =>
          incidentApp.commands.validatePolicyVersion(tx, {
            versionId: created.policy_version_id,
            expectedVersion: created.version,
            actor: ADMIN,
          }),
        );
        const approved = await inTx((tx) =>
          incidentApp.commands.approvePolicyVersion(tx, {
            versionId: created.policy_version_id,
            expectedVersion: validated.version,
            reason: REASON,
            environment: 'staging',
            approverIsSoleHolder: false,
            actor: APPROVER,
          }),
        );
        return inTx((tx) =>
          incidentApp.commands.activatePolicyVersion(tx, {
            environment: 'development' as const,
            versionId: created.policy_version_id,
            expectedVersion: approved.version,
            reason: REASON,
            actor: APPROVER,
          }),
        );
      })();
      expect(incidentList.state).toBe('ACTIVE');
      const incident = await inTx((tx) =>
        incidentApp.commands.openIncident(tx, {
          workOrderId,
          serviceRequestId: randomUUID(),
          reasonCode: 'TEST_REASON_A',
          occurredAt: new Date(Date.now() - 60_000),
          operationId: randomUUID(),
          actor: person(),
        }),
      );
      const incidentsBefore = await count('risk.incidents');
      const named = await open(openInput({ workOrderId, incidentId: incident.incident_id }));
      expect(named.incident_id).toBe(incident.incident_id);
      for (const [incidentId, code, onWorkOrder] of [
        [randomUUID(), CLAIM_INCIDENT_UNKNOWN.code, workOrderId],
        [incident.incident_id, CLAIM_INCIDENT_MISMATCH.code, randomUUID()],
      ] as const) {
        const input = openInput({ workOrderId: onWorkOrder, incidentId });
        expect((await appRejection(open(input))).code).toBe(code);
        expect(await auditOf(input.actor.id)).toEqual([]);
      }
      // as evidence (review NOTE-1): an incident of the claim's own work order; one of another work
      // order is CLAIM_INCIDENT_MISMATCH; an unknown one is refused; the same reference twice too
      const sameWorkOrder = await open(openInput({ workOrderId }));
      const actor = person();
      const recorded = await evidence(sameWorkOrder, {
        kind: 'INCIDENT',
        referenceId: incident.incident_id,
        actor,
      });
      expect(recorded.evidence).toMatchObject({
        kind: 'INCIDENT',
        reference_id: incident.incident_id,
      });
      const other = await open(openInput());
      const mismatch = await appRejection(
        evidence(other, { kind: 'INCIDENT', referenceId: incident.incident_id, actor }),
      );
      expect(mismatch.code).toBe(CLAIM_INCIDENT_MISMATCH.code);
      const unknown = await appRejection(
        evidence(recorded.claim, { kind: 'INCIDENT', referenceId: randomUUID(), actor }),
      );
      expect([unknown.code, unknown.details]).toEqual([
        CLAIM_EVIDENCE_REFERENCE_UNKNOWN.code,
        { kind: 'INCIDENT' },
      ]);
      const twice = await appRejection(
        evidence(recorded.claim, { kind: 'INCIDENT', referenceId: incident.incident_id, actor }),
      );
      expect(twice.code).toBe(CLAIM_EVIDENCE_ALREADY_RECORDED.code);
      expect((await auditOf(actor.id)).map((row) => row.action)).toEqual(['risk.claim.evidence']);
      // the incident is never changed (OD-RISK-007-02)
      expect(await count('risk.incidents')).toBe(incidentsBefore);
    });

    test('a failing audit write, a failing append, or a failure after the append leaves nothing (one transaction)', async () => {
      const failingAudit: AuditWriter = () => Promise.reject(new Error('audit down'));
      const inner = repositoryOutbox();
      const failingOutbox = {
        ...inner,
        append: () => Promise.reject(new Error('outbox down')),
      } as unknown as Outbox;
      for (const application of [app({ audit: failingAudit }), app({ outbox: failingOutbox })]) {
        const input = openInput();
        await rejection(open(input, application));
        expect(await count('risk.claims', 'work_order_id = $1', [input.workOrderId])).toBe(0);
        const review = await inReview();
        await rejection(decide(review, {}, application));
        const read = await inUnitOfWork(() =>
          app().queries.getClaim({ claimId: review.claim_id, actor: person() }),
        );
        expect([read.claim.status, read.steps.length]).toEqual(['REVIEW', 2]);
        expect(await eventsOf(review.claim_id)).toHaveLength(1);
      }
      const input = openInput();
      let claimId = '';
      await rejection(
        inTx(async (tx) => {
          claimId = (await app().commands.openClaim(tx, input)).claim_id;
          throw new Error('the request failed after the command');
        }),
      );
      expect(await count('risk.claims', 'work_order_id = $1', [input.workOrderId])).toBe(0);
      expect(await eventsOf(claimId)).toEqual([]);
    });

    test('no consequence follows: no block, override, hold, finding or decision record, and only claim events', async () => {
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
      const opened = await open(openInput(), application);
      const gathered = await evidence(opened, {}, application);
      const review = await step('submitClaimForReview', gathered.claim, {}, application);
      const decided = await decide(review, {}, application);
      const remediation = await step('startClaimRemediation', decided, {}, application);
      await step('closeClaim', remediation, {}, application);
      expect(await Promise.all(tables.map((table) => count(table)))).toEqual(before);
      expect(types).toEqual([
        'fixora.trust_risk.claim_opened',
        'fixora.trust_risk.claim_decided',
        'fixora.trust_risk.claim_closed',
      ]);
    });

    test('ListClaims answers a work order oldest first, or one state, audited with a count; an unknown claim is CLAIM_NOT_FOUND', async () => {
      const workOrderId = randomUUID();
      const a = await open(openInput({ workOrderId }));
      const b = await open(openInput({ workOrderId }));
      const reader = person();
      const listed = await inUnitOfWork(() =>
        app().queries.listClaims({ filter: { workOrderId }, actor: reader }),
      );
      expect(listed).toEqual({ claims: [a, b], truncated: false });
      const queue = await inUnitOfWork(() =>
        app().queries.listClaims({ filter: { status: 'OPEN' }, actor: reader }),
      );
      expect(queue.claims.every((claim) => claim.status === 'OPEN')).toBe(true);
      expect(queue.claims.length).toBeGreaterThanOrEqual(2);
      const missing = await appRejection(
        inUnitOfWork(() => app().queries.getClaim({ claimId: randomUUID(), actor: reader })),
      );
      expect(missing.code).toBe(CLAIM_NOT_FOUND.code);
      expect(
        (await auditOf(reader.id)).map((row) => [
          row.resource_type,
          row.resource_id,
          row.after_summary,
        ]),
      ).toEqual([
        ['work_order', workOrderId, { count: 2, truncated: false }],
        ['claim_queue', 'open', { count: queue.claims.length, truncated: queue.truncated }],
      ]);
    });

    test('a list that is retired is no longer in force: the decision is refused, and a replay still answers', async () => {
      if (list === undefined) throw new Error('no list');
      const review = await inReview();
      const decider = person();
      const decideInput = {
        claimId: review.claim_id,
        expectedVersion: review.version,
        outcomeCode: 'TEST_OUTCOME_A',
        operationId: randomUUID(),
        actor: decider,
        environment: 'production' as const,
      };
      const decided = await inTx((tx) => app().commands.decideClaim(tx, decideInput));
      await retireList(list);
      const another = await inReview();
      const actor = person();
      expect((await appRejection(decide(another, { actor }))).code).toBe(
        CLAIM_OUTCOMES_NOT_APPROVED.code,
      );
      await expectUnchanged(another, actor.id);
      expect(await inTx((tx) => app().commands.decideClaim(tx, decideInput))).toEqual(decided);
      expect((await auditOf(decider.id)).map((row) => row.action)).toEqual(['risk.claim.decide']);
      // remediation and close need no list: a decided claim can still be closed after the list ends
      const remediation = await step('startClaimRemediation', decided);
      expect((await step('closeClaim', remediation)).status).toBe('CLOSED');
    });
  });

  /*
   * The withdrawal plan, Part B (founder round 25, OD-RISK-009-04 option A; round 31, OD-RISK-009-05
   * option A): WithdrawClaim over PostgreSQL. OPEN and EVIDENCE_GATHERING -> CLOSED with no outcome,
   * one step row, one audit row with the fixed reason, one CLAIM_CLOSED version 2 WITHDRAWN_IN_ERROR;
   * every refusal writes nothing; the race with the submission for review has one winner.
   */
  describe('withdrawing a claim opened in error', () => {
    const withdraw = (
      claim: ClaimResponse,
      change: Record<string, unknown> = {},
      application = app(),
    ) =>
      inTx((tx) =>
        application.commands.withdrawClaim(tx, {
          claimId: claim.claim_id,
          expectedVersion: claim.version,
          operationId: randomUUID(),
          actor: person(),
          environment: 'production' as const,
          ...change,
        }),
      );
    const stepsOf = (claimId: string) =>
      count('risk.claim_transitions', 'claim_id = $1', [claimId]);
    const closedEventsOf = async (claimId: string) =>
      (await eventsOf(claimId)).filter((e) => e.event_type === 'fixora.trust_risk.claim_closed');

    test.each(['OPEN', 'EVIDENCE_GATHERING'] as const)(
      'from %s: CLOSED with no outcome, one step, one audit row, one CLAIM_CLOSED v2 WITHDRAWN_IN_ERROR',
      async (from) => {
        const opened = await open(openInput());
        const current = from === 'OPEN' ? opened : (await evidence(opened)).claim;
        const before = await stepsOf(opened.claim_id);
        const actor = person();
        const withdrawn = await withdraw(current, { actor });
        expect(withdrawn).toMatchObject({
          status: 'CLOSED',
          version: current.version + 1,
          outcome_code: null,
          outcome_policy_version: null,
        });
        expect(await stepsOf(opened.claim_id)).toBe(before + 1);
        expect(
          (await auditOf(actor.id)).map((row) => [
            row.action,
            row.before_summary,
            row.after_summary,
          ]),
        ).toEqual([
          [
            'risk.claim.withdraw',
            { status: from },
            { status: 'CLOSED', closedReason: 'WITHDRAWN_IN_ERROR' },
          ],
        ]);
        const closed = await closedEventsOf(opened.claim_id);
        expect(closed.map((e) => [e.event_version, e.actor_id, e.payload_json])).toEqual([
          [
            2,
            actor.id,
            {
              claim_id: opened.claim_id,
              work_order_id: opened.work_order_id,
              service_request_id: opened.service_request_id,
              outcome_code: null,
              policy_version_id: null,
              closed_reason: 'WITHDRAWN_IN_ERROR',
              status: 'CLOSED',
            },
          ],
        ]);
        const detail = await inUnitOfWork(() =>
          app().queries.getClaim({ claimId: opened.claim_id, actor: person() }),
        );
        expect(detail.steps.at(-1)).toMatchObject({ from, to: 'CLOSED' });
      },
    );

    test('a claim in REVIEW is CLAIM_TRANSITION_INVALID and nothing is written', async () => {
      const review = await inReview();
      const actor = person();
      const error = await appRejection(withdraw(review, { actor }));
      expect([error.code, error.details]).toEqual([
        CLAIM_TRANSITION_INVALID.code,
        { from: 'REVIEW', operation: 'withdraw' },
      ]);
      await expectUnchanged(review, actor.id);
      expect(await closedEventsOf(review.claim_id)).toEqual([]);
    });

    test('in Production (or an unset environment) the opener may not withdraw; nothing is written', async () => {
      const opener = person();
      const opened = await open(openInput({ actor: opener }));
      for (const environment of ['production', undefined]) {
        const error = await appRejection(withdraw(opened, { actor: opener, environment }));
        expect(error.code).toBe(CLAIM_WITHDRAWAL_SEPARATION_REQUIRED.code);
      }
      expect((await auditOf(opener.id)).map((row) => row.action)).toEqual(['risk.claim.open']);
      expect(await stepsOf(opened.claim_id)).toBe(0);
      expect(await closedEventsOf(opened.claim_id)).toEqual([]);
    });

    test('in Development and Staging the opener may withdraw', async () => {
      for (const environment of ['development', 'staging'] as const) {
        const opener = person();
        const opened = await open(openInput({ actor: opener }));
        expect((await withdraw(opened, { actor: opener, environment })).status).toBe('CLOSED');
      }
    });

    test('a stale version is VERSION_CONFLICT and a system actor RISK_ACTOR_NOT_PERMITTED; nothing is written', async () => {
      const opened = await open(openInput());
      const gathered = (await evidence(opened)).claim;
      expect((await appRejection(withdraw(opened))).code).toBe('VERSION_CONFLICT');
      const system = {
        type: 'system',
        id: systemActorId('trust-risk.safety-escalated', SYSTEM_ACTORS),
      };
      expect((await appRejection(withdraw(gathered, { actor: system }))).code).toBe(
        RISK_ACTOR_NOT_PERMITTED.code,
      );
      expect(await closedEventsOf(opened.claim_id)).toEqual([]);
    });

    test('a replay answers the stored result with no audit row or event; the id reused elsewhere is RISK_WRITE_REJECTED', async () => {
      const opened = await open(openInput());
      const actor = person();
      const input = {
        claimId: opened.claim_id,
        expectedVersion: 1,
        operationId: randomUUID(),
        actor,
        environment: 'production' as const,
      };
      const first = await inTx((tx) => app().commands.withdrawClaim(tx, input));
      expect(await inTx((tx) => app().commands.withdrawClaim(tx, input))).toEqual(first);
      expect((await auditOf(actor.id)).map((row) => row.action)).toEqual(['risk.claim.withdraw']);
      expect(await closedEventsOf(opened.claim_id)).toHaveLength(1);
      const other = await open(openInput());
      expect(
        (
          await appRejection(
            inTx((tx) => app().commands.withdrawClaim(tx, { ...input, claimId: other.claim_id })),
          )
        ).code,
      ).toBe(RISK_WRITE_REJECTED.code);
    });

    test('after a withdrawal, evidence, submission, decision and a second withdrawal are refused; the claim stays CLOSED', async () => {
      const opened = await open(openInput());
      const gathered = (await evidence(opened)).claim;
      const withdrawn = await withdraw(gathered);
      const actor = person();
      expect((await appRejection(evidence(withdrawn, { actor }))).code).toBe(
        CLAIM_TRANSITION_INVALID.code,
      );
      // thunks: each refusal is started only when it is awaited, so none rejects unobserved
      for (const attempt of [
        () => step('submitClaimForReview', withdrawn, { actor }),
        () => decide(withdrawn, { actor }),
        () => withdraw(withdrawn, { actor }),
      ]) {
        expect((await appRejection(attempt())).code).toBe(CLAIM_TRANSITION_INVALID.code);
      }
      await expectUnchanged(withdrawn, actor.id);
      expect(await closedEventsOf(opened.claim_id)).toHaveLength(1);
    });

    test('race: a withdrawal and a submission for review at the same version, on two connections, have exactly one winner', async () => {
      for (let round = 0; round < 6; round += 1) {
        const opened = await open(openInput());
        const gathered = (await evidence(opened)).claim;
        // review B-m1: thunks, started in alternating order, so either transaction may take the lock
        const attempts = [() => withdraw(gathered), () => step('submitClaimForReview', gathered)];
        const ordered = round % 2 === 0 ? attempts : [...attempts].reverse();
        const settled = await Promise.allSettled(ordered.map((start) => start()));
        const won = settled.filter((s) => s.status === 'fulfilled');
        const lost = settled.filter((s) => s.status === 'rejected');
        expect([won.length, lost.length], String(round)).toEqual([1, 1]);
        const [loser] = lost;
        if (loser?.status !== 'rejected') throw new Error('no loser');
        const reason = loser.reason as { code?: string };
        expect(['VERSION_CONFLICT', CLAIM_TRANSITION_INVALID.code]).toContain(reason.code);
        const read = await inUnitOfWork(() =>
          app().queries.getClaim({ claimId: opened.claim_id, actor: person() }),
        );
        expect(['CLOSED', 'REVIEW']).toContain(read.claim.status);
        expect(read.claim.version).toBe(3);
        expect(await closedEventsOf(opened.claim_id)).toHaveLength(
          read.claim.status === 'CLOSED' ? 1 : 0,
        );
      }
    });

    test('race: two withdrawals of one claim have exactly one winner and one CLAIM_CLOSED', async () => {
      const opened = await open(openInput());
      const settled = await Promise.allSettled([withdraw(opened), withdraw(opened)]);
      expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
      expect(await closedEventsOf(opened.claim_id)).toHaveLength(1);
      expect(await stepsOf(opened.claim_id)).toBe(1);
    });
  });
});
