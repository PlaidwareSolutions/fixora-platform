import type { Database, QueryParam } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { ClaimAggregate, NewClaim } from '../../domain/aggregates/claim.js';
import { RISK_WRITE_REJECTED } from '../../domain/errors/risk-errors.js';
import { CLAIM_OPERATION_ID_CONSTRAINT, claimRepository } from './claim-repository.js';
import { incidentRepository } from './incident-repository.js';
import { createDraft, registerPolicy } from './policy-fixtures.test-support.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  rejection,
} from './risk.test-support.js';

/**
 * FIX-RISK-009 decisions D-1, D-2 and D-7 against a real PostgreSQL: the repository stores one `OPEN`
 * claim and answers a retry of the same operation with it; it moves a claim one step at a time,
 * version-checked, with its step row; the outcome is fixed at the decision. The schema guards hold
 * even when a statement bypasses the repository: a claim is born `OPEN` at version 1 with no outcome;
 * an update may only advance one step with the version plus one; the identity columns, and the
 * outcome after the decision, never change; evidence and steps are append only; nothing is ever
 * deleted or truncated; a step outside section 5, a second step to the same state, a step row the
 * claim has not made, and evidence once the claim is in review are refused (review MINOR-1).
 */

const STAFF = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d19' };
const OTHER = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d20' };

describe('FIX-RISK-009 the claim tables and repository against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let policyVersionId = '';
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const claimInput = (change: Partial<NewClaim> = {}): NewClaim => ({
    workOrderId: newId(),
    serviceRequestId: newId(),
    incidentId: null,
    openedBy: STAFF,
    operationId: newId(),
    ...change,
  });
  const open = (input: NewClaim) => db().transaction((tx) => claimRepository.open(tx, input));
  const run = (sql: string, params: readonly QueryParam[] = []) =>
    db().transaction((tx) => tx.query(sql, params));
  const advance = (
    stored: ClaimAggregate,
    to: ClaimAggregate['status'],
    outcome: { code: string; policyVersionId: string } | null = null,
    expectedVersion = stored.version,
  ) =>
    db().transaction((tx) =>
      claimRepository.advance(tx, {
        claimId: stored.id,
        from: stored.status,
        to,
        expectedVersion,
        outcome,
        actor: OTHER,
        operationId: newId(),
      }),
    );
  /** A claim moved to `status` through the repository. */
  async function claimAt(status: ClaimAggregate['status']): Promise<ClaimAggregate> {
    let current = (await open(claimInput())).claim;
    const path = ['EVIDENCE_GATHERING', 'REVIEW', 'DECISION', 'REMEDIATION', 'CLOSED'] as const;
    for (const next of path) {
      if (current.status === status) break;
      const moved = await advance(
        current,
        next,
        next === 'DECISION' ? { code: 'TEST_OUTCOME_A', policyVersionId } : null,
      );
      if (moved === undefined) throw new Error('did not move');
      current = moved.claim;
    }
    return current;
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
    const definition = await registerPolicy(database);
    policyVersionId = (await createDraft(database, definition.id)).id;
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('open stores an OPEN, version 1 claim with no outcome, and a retry answers it', async () => {
    const input = claimInput();
    const { claim, replayed } = await open(input);
    expect(replayed).toBe(false);
    expect(claim).toMatchObject({
      workOrderId: input.workOrderId,
      status: 'OPEN',
      outcome: null,
      incidentId: null,
      version: 1,
      openedBy: STAFF,
    });
    expect(await open(input)).toEqual({ claim, replayed: true });
    const error = await appRejection(open({ ...input, workOrderId: newId() }));
    expect([error.code, constraintOf(error)]).toEqual([
      RISK_WRITE_REJECTED.code,
      CLAIM_OPERATION_ID_CONSTRAINT,
    ]);
  });

  test('an incident of this schema may be named; an unknown incident id is refused by the foreign key', async () => {
    const incident = await db().transaction((tx) =>
      incidentRepository.open(tx, {
        workOrderId: newId(),
        serviceRequestId: newId(),
        reasonCode: 'TEST_REASON_A',
        reasonPolicyVersionId: policyVersionId,
        occurredAt: new Date('2026-11-27T14:30:00.000Z'),
        openedBy: STAFF,
        operationId: newId(),
      }),
    );
    const { claim } = await open(
      claimInput({ workOrderId: incident.incident.workOrderId, incidentId: incident.incident.id }),
    );
    expect(claim.incidentId).toBe(incident.incident.id);
    expect(constraintOf(await appRejection(open(claimInput({ incidentId: newId() }))))).toBe(
      'claims_incident_fkey',
    );
  });

  test('advance moves one step with its step row; a stale version or a wrong state matches nothing', async () => {
    const { claim } = await open(claimInput());
    const moved = await advance(claim, 'EVIDENCE_GATHERING');
    expect(moved?.claim).toMatchObject({ status: 'EVIDENCE_GATHERING', version: 2 });
    expect(moved?.transition).toMatchObject({
      claimId: claim.id,
      from: 'OPEN',
      to: 'EVIDENCE_GATHERING',
      actor: OTHER,
    });
    expect(await advance(claim, 'EVIDENCE_GATHERING')).toBeUndefined();
    if (moved === undefined) throw new Error('no move');
    expect(await advance(moved.claim, 'REVIEW', null, 1)).toBeUndefined();
    expect(
      await db().transaction((tx) => claimRepository.listTransitions(tx, claim.id)),
    ).toHaveLength(1);
  });

  test('the outcome is set at the decision and kept to CLOSED', async () => {
    const closed = await claimAt('CLOSED');
    expect(closed).toMatchObject({
      status: 'CLOSED',
      version: 6,
      outcome: { code: 'TEST_OUTCOME_A', policyVersionId },
    });
    const steps = await db().transaction((tx) => claimRepository.listTransitions(tx, closed.id));
    expect(steps.map((step) => step.to)).toEqual([
      'EVIDENCE_GATHERING',
      'REVIEW',
      'DECISION',
      'REMEDIATION',
      'CLOSED',
    ]);
  });

  describe('the guards refuse what the repository never sends', () => {
    test.each([
      ['a claim born in another state', { status: 'REVIEW' }, 'claims_born_open'],
      ['a claim born at another version', { version: 2 }, 'claims_born_open'],
      ['a claim born with an outcome', { outcome_code: 'A' }, 'claims_born_open'],
      ['a system opener', { opened_by_actor_type: 'system' }, 'claims_opened_by_actor_type_check'],
    ])('%s is refused', async (_label, values, constraint) => {
      const row: Record<string, QueryParam> = {
        work_order_id: newId(),
        service_request_id: newId(),
        opened_by_actor_type: 'user',
        opened_by_actor_id: STAFF.id,
        operation_id: newId(),
        ...values,
      };
      const columns = Object.keys(row);
      const error = await rejection(
        run(
          `INSERT INTO risk.claims (${columns.join(', ')}) VALUES (${columns.map((_c, i) => `$${String(i + 1)}`).join(', ')})`,
          columns.map((c) => row[c] ?? null),
        ),
      );
      expect(constraintOf(error)).toBe(constraint);
    });

    test('an update that skips a step, goes back, keeps the version or touches an identity column is refused', async () => {
      const review = await claimAt('REVIEW');
      const attempts: [string, readonly QueryParam[], string][] = [
        [
          "UPDATE risk.claims SET status = 'CLOSED', version = version + 1 WHERE id = $1",
          [review.id],
          'claims_transition',
        ],
        [
          "UPDATE risk.claims SET status = 'OPEN', version = version + 1 WHERE id = $1",
          [review.id],
          'claims_transition',
        ],
        [
          "UPDATE risk.claims SET status = 'DECISION', outcome_code = 'A', outcome_policy_version_id = $2 WHERE id = $1",
          [review.id, policyVersionId],
          'claims_transition',
        ],
        [
          'UPDATE risk.claims SET work_order_id = $2 WHERE id = $1',
          [review.id, newId()],
          'claims_immutable',
        ],
        [
          'UPDATE risk.claims SET opened_by_actor_id = $2 WHERE id = $1',
          [review.id, OTHER.id],
          'claims_immutable',
        ],
        [
          "UPDATE risk.claims SET status = 'DECISION', version = version + 1 WHERE id = $1",
          [review.id],
          'claims_outcome_fixed',
        ],
      ];
      for (const [sql, params, constraint] of attempts) {
        expect(constraintOf(await rejection(run(sql, params))), sql).toBe(constraint);
      }
      const decided = await claimAt('REMEDIATION');
      expect(
        constraintOf(
          await rejection(
            run(
              "UPDATE risk.claims SET status = 'CLOSED', version = version + 1, outcome_code = 'B' WHERE id = $1",
              [decided.id],
            ),
          ),
        ),
      ).toBe('claims_outcome_fixed');
    });

    test('a step outside section 5, a second step to the same state, or a step the claim has not made is refused', async () => {
      const claim = await claimAt('EVIDENCE_GATHERING');
      const step = (from: string, to: string) =>
        run(
          "INSERT INTO risk.claim_transitions (claim_id, from_status, to_status, actor_type, actor_id, operation_id) VALUES ($1, $2, $3, 'user', $4, $5)",
          [claim.id, from, to, OTHER.id, newId()],
        );
      // the target matches the claim's status, so the CHECK decides
      expect(constraintOf(await rejection(step('REVIEW', 'EVIDENCE_GATHERING')))).toBe(
        'claim_transitions_step_check',
      );
      expect(constraintOf(await rejection(step('OPEN', 'EVIDENCE_GATHERING')))).toBe(
        'claim_transitions_claim_step_key',
      );
      // review MINOR-1: a step row for a step the claim has not made (it is still EVIDENCE_GATHERING)
      expect(constraintOf(await rejection(step('EVIDENCE_GATHERING', 'REVIEW')))).toBe(
        'claim_transitions_matches_claim',
      );
      expect(
        await db().transaction((tx) => claimRepository.listTransitions(tx, claim.id)),
      ).toHaveLength(1);
    });

    test('evidence is refused once the claim is in REVIEW or later (review MINOR-1)', async () => {
      for (const status of ['REVIEW', 'DECISION', 'CLOSED'] as const) {
        const claim = await claimAt(status);
        const error = await rejection(
          run(
            "INSERT INTO risk.claim_evidence (claim_id, kind, reference_id, recorded_by_actor_type, recorded_by_actor_id, operation_id) VALUES ($1, 'WORK_ORDER', $2, 'user', $3, $4)",
            [claim.id, claim.workOrderId, STAFF.id, newId()],
          ),
        );
        expect(constraintOf(error), status).toBe('claim_evidence_before_review');
        expect(await db().transaction((tx) => claimRepository.listEvidence(tx, claim.id))).toEqual(
          [],
        );
      }
      // the repository's own path is refused by the same guard
      const review = await claimAt('REVIEW');
      expect(
        constraintOf(
          await appRejection(
            db().transaction((tx) =>
              claimRepository.appendEvidence(tx, {
                claimId: review.id,
                kind: 'WORK_ORDER',
                referenceId: review.workOrderId,
                recordedBy: STAFF,
                operationId: newId(),
              }),
            ),
          ),
        ),
      ).toBe('claim_evidence_before_review');
    });

    test('evidence and steps never change; nothing in the three tables is deleted or truncated', async () => {
      const { claim } = await open(claimInput());
      const evidence = await db().transaction((tx) =>
        claimRepository.appendEvidence(tx, {
          claimId: claim.id,
          kind: 'WORK_ORDER',
          referenceId: claim.workOrderId,
          recordedBy: STAFF,
          operationId: newId(),
        }),
      );
      expect(
        constraintOf(
          await rejection(
            run(
              "INSERT INTO risk.claim_evidence (claim_id, kind, reference_id, recorded_by_actor_type, recorded_by_actor_id, operation_id) VALUES ($1, 'WORK_ORDER', $2, 'user', $3, $4)",
              [claim.id, claim.workOrderId, STAFF.id, newId()],
            ),
          ),
        ),
      ).toBe('claim_evidence_reference_key');
      expect(
        constraintOf(
          await rejection(
            run(
              "INSERT INTO risk.claim_evidence (claim_id, kind, reference_id, recorded_by_actor_type, recorded_by_actor_id, operation_id) VALUES ($1, 'MEDIA', $2, 'user', $3, $4)",
              [claim.id, newId(), STAFF.id, newId()],
            ),
          ),
        ),
      ).toBe('claim_evidence_kind_check');
      await advance(claim, 'EVIDENCE_GATHERING');
      for (const sql of [
        'UPDATE risk.claim_evidence SET reference_id = reference_id WHERE id = $1',
        'DELETE FROM risk.claim_evidence WHERE id = $1',
      ]) {
        await rejection(run(sql, [evidence.id]));
      }
      for (const sql of [
        'UPDATE risk.claim_transitions SET actor_id = actor_id WHERE claim_id = $1',
        'DELETE FROM risk.claim_transitions WHERE claim_id = $1',
        'DELETE FROM risk.claims WHERE id = $1',
      ]) {
        await rejection(run(sql, [claim.id]));
      }
      for (const table of ['risk.claims', 'risk.claim_evidence', 'risk.claim_transitions']) {
        await rejection(run(`TRUNCATE ${table} CASCADE`));
      }
      expect(await db().transaction((tx) => claimRepository.listEvidence(tx, claim.id))).toEqual([
        evidence,
      ]);
      expect(await db().transaction((tx) => claimRepository.load(tx, claim.id))).toMatchObject({
        status: 'EVIDENCE_GATHERING',
      });
    });
  });

  test('listByWorkOrder and listByStatus answer oldest first; summarizeOpen counts each waiting state', async () => {
    const workOrderId = newId();
    const a = (await open(claimInput({ workOrderId }))).claim;
    const b = (await open(claimInput({ workOrderId }))).claim;
    // Oldest first, and by id when two claims share a creation instant (the query's own order:
    // created_at, id). Two claims opened one after the other can share that instant, so the
    // expectation is built by the same rule and never by the order of the calls alone.
    const oldestFirst = [a, b].sort(
      (x, y) => x.createdAt.getTime() - y.createdAt.getTime() || (x.id < y.id ? -1 : 1),
    );
    expect(
      (await db().transaction((tx) => claimRepository.listByWorkOrder(tx, workOrderId, 10))).map(
        (c) => c.id,
      ),
    ).toEqual(oldestFirst.map((c) => c.id));
    const open_ = await db().transaction((tx) => claimRepository.listByStatus(tx, 'OPEN', 1000));
    expect(open_.map((c) => c.id)).toEqual(expect.arrayContaining([a.id, b.id]) as string[]);
    expect(open_.every((c) => c.status === 'OPEN')).toBe(true);
    const summary = await db().transaction((tx) => claimRepository.summarizeOpen(tx));
    expect(summary.find((row) => row.status === 'OPEN')?.count).toBe(open_.length);
    expect(summary.some((row) => (row.status as string) === 'CLOSED')).toBe(false);
  });
});
