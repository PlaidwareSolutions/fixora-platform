import { randomUUID } from 'node:crypto';

import { createServiceWorker } from '@fixora/domain-service-execution/application';
import { createDeclaredPolicies } from '@fixora/domain-trust-risk';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import type { Transaction } from '@fixora/platform-database';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { SERVICE_POLICY_DEFINITIONS } from './service-policy-definitions.js';
import { createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import { type Person, SupplyWorld } from './test-support/supply-world.js';
import { SAMPLE_MINIMUM_PRICE } from './test-support/minimum-price.js';

/**
 * FIX-SVC-002 review M4 (ADR-0010 PE-22; OD-W5-08): `CompleteWork` evaluates the declared policy
 * `service.completion-evidence` through the REAL Trust & Risk machinery, as the deployables declare
 * it. Declaring opens nothing: with no active version completion is refused and reaches a person;
 * a version authored, approved by a second person and activated through Trust & Risk's own commands
 * (the values here are test values: OD-W5-08's list is not supplied) gates it, and the recorded
 * decision's id is kept with the completion.
 */
const REASON = 'Reviewed at the policy board';
const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1f' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e30' };

describe('FIX-SVC-002 review M4: completion behind the real completion evidence policy', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  let world: SupplyWorld;
  let technician: Person;
  let technicianId = '';
  let staff: Person;
  let owner: { principal: Principal; userId: string; householdId: string };
  let propertyId = '';
  const store = createMemoryObjectStore({ ttlSeconds: 900 });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );

  async function activate(
    values: Record<string, unknown>,
    policyName = 'service.completion-evidence',
  ): Promise<void> {
    const risk = a().risk.commands;
    const created = await inTx((tx) =>
      risk.createPolicyVersion(tx, {
        policyName,
        scope: {},
        values,
        effectiveFrom: null,
        effectiveTo: null,
        actor: creator,
      }),
    );
    const validated = await inTx((tx) =>
      risk.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: creator,
      }),
    );
    const approved = await inTx((tx) =>
      risk.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: REASON,
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: approver,
      }),
    );
    const active = await inTx((tx) =>
      risk.activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: approved.policy_version_id,
        expectedVersion: approved.version,
        reason: REASON,
        actor: approver,
      }),
    );
    expect(active.state).toBe('ACTIVE');
  }

  beforeAll(async () => {
    api = await startIdentityApi({
      declared: createDeclaredPolicies([...SERVICE_POLICY_DEFINITIONS]),
      serviceExecution: {
        policy: 'real',
        objectStore: store,
        evidenceLimits: { allowedContentTypes: ['image/jpeg'], maxSizeBytes: 20_971_520 },
        // FIX-HO-014 Part 2 (OD-W7-13): the interim statement, as Development and Staging serve it
        signoffStatementVersion: 'INTERIM_TEST',
      },
    });
    world = new SupplyWorld(a());
    await world.start();
    staff = world.reviewer;
    const company = await world.company();
    technician = company.tech;
    technicianId = randomUUID();
    await world.sql(
      "INSERT INTO supply.technicians (id, contractor_id, user_id, status) VALUES ($1, $2, $3, 'ACTIVE')",
      [technicianId, company.id, technician.userId],
    );
    owner = await homeowner(a());
    const property = await createPropertyCall(a(), owner.principal, owner.householdId);
    propertyId = String(property.data.property_id);
    await grantHousehold(a(), propertyId, owner.householdId);
  }, 180_000);
  afterAll(async () => {
    await api?.close();
  });

  const call = (operationId: string, path: string, principal: Principal, body: unknown = {}) =>
    a().call({
      operationId,
      method: 'POST',
      path: `/api/v1${path}`,
      principal,
      key: randomUUID(),
      body,
    });
  const data = (response: { body: unknown }) =>
    (response.body as { data: Record<string, { id: string; version: number; state: string }> })
      .data;

  test('no active version refuses for a person; an active version allows once its evidence is met and the decision id is kept', async () => {
    const requestId = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.service_requests
         (id, requested_at, requester_user_id, property_id, diagnostic_case_id, trade_code, postal_code, state)
       VALUES ($1, now(), $2, $3, $4, 'PLUMBING', '77406', 'ASSIGNED')`,
      [requestId, owner.userId, propertyId, randomUUID()],
    );
    const candidateId = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
       VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
      [candidateId, requestId, technicianId],
    );
    const assignmentId = randomUUID();
    await world.sql(
      `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
       VALUES ($1, $2, $3, $4, now())`,
      [assignmentId, candidateId, requestId, technicianId],
    );
    await world.sql(
      `INSERT INTO fulfillment.appointments
         (id, service_request_id, assignment_id, technician_id, state, window_starts_at, window_ends_at, en_route_at, arrived_at)
       VALUES ($1, $2, $3, $4, 'ARRIVED', now(), now() + interval '2 hours', now(), now())`,
      [randomUUID(), requestId, assignmentId, technicianId],
    );
    const made = data(
      await call('createWorkOrder', '/manage/work-orders', staff.principal, {
        assignment_id: assignmentId,
      }),
    ).work_order;
    const id = made?.id ?? '';
    let version = made?.version ?? 0;
    const step = async (
      operationId: string,
      suffix: string,
      body: Record<string, unknown> = {},
    ) => {
      const response = await call(
        operationId,
        `/technician/work-orders/${id}${suffix}`,
        technician.principal,
        { expected_version: version, ...body },
      );
      expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
      version = data(response).work_order?.version ?? version;
      return response;
    };
    await step('acceptWorkOrder', '/accept');
    // G-SVC-006-1 (OD-W6-05) through the real Trust & Risk: with no minimum in force no price is
    // accepted; one cent below a sample minimum is refused with the reason; nothing was written
    const price = (minor: number) => ({
      work_description: 'Clear the line.',
      price: {
        lines: [{ kind: 'LABOR', amount: { amount_minor: minor, currency: 'USD' } }],
        total: { amount_minor: minor, currency: 'USD' },
      },
    });
    const confirmAt = (minor: number) =>
      call(
        'confirmScopeV2',
        `/technician/work-orders/${id}/scope/confirm/v2`,
        technician.principal,
        {
          expected_version: version,
          ...price(minor),
        },
      );
    const unset = await confirmAt(12_550);
    expect([unset.status, unset.body]).toMatchObject([
      422,
      { error: { code: 'SERVICE_MINIMUM_PRICE_NOT_SET', details: { ops_review: true } } },
    ]);
    await activate({ ...SAMPLE_MINIMUM_PRICE }, 'service.minimum-job-price');
    const below = await confirmAt(SAMPLE_MINIMUM_PRICE.minimumAmountMinor - 1);
    expect([below.status, below.body]).toMatchObject([
      422,
      {
        error: {
          code: 'SERVICE_PRICE_BELOW_MINIMUM',
          details: {
            minimum: { amount_minor: SAMPLE_MINIMUM_PRICE.minimumAmountMinor, currency: 'USD' },
            placeholder: true,
          },
        },
      },
    ]);
    // the recorded decision holds no amount: staff may read decisions, never a price
    const decided = await world.sql(
      'SELECT d.* FROM risk.policy_decisions d WHERE d.subject_id = $1',
      [id],
    );
    expect(JSON.stringify(decided)).not.toContain(
      String(SAMPLE_MINIMUM_PRICE.minimumAmountMinor - 1),
    );
    // FIX-TECH-021 D-1, D-2: every scope carries a price (TEST DATA); exactly the minimum is accepted
    await step('confirmScopeV2', '/scope/confirm/v2', {
      ...price(SAMPLE_MINIMUM_PRICE.minimumAmountMinor),
    });
    await step('startWork', '/start');
    // FIX-HO-014 D-2: a finding and a part, read by the creator once the work is completed
    // review MINOR-1: a first finding the technician then corrects; the household reads the correction only
    const loose = await step('recordTechnicianFinding', '/findings', {
      description: 'The trap looked loose.',
      observed_at: new Date().toISOString(),
    });
    await step('recordTechnicianFinding', '/findings', {
      description: 'The trap was cracked.',
      observed_at: new Date().toISOString(),
      supersedes_finding_id: (data(loose) as unknown as { finding: { id: string } }).finding.id,
    });
    await step('recordInstalledPart', '/parts', {
      description: 'P-trap',
      quantity: 1,
      installed_at: new Date().toISOString(),
    });
    const read = (operationId: string, suffix: string, principal: Principal) =>
      a().call({
        operationId,
        method: 'GET',
        path: `/api/v1/work-orders/${id}${suffix}`,
        principal,
      });
    const completedWork = [
      ['getTechnicianFindingsAsHomeowner', '/findings'],
      ['getInstalledPartsAsHomeowner', '/parts'],
    ] as const;
    // before completion even the creator is refused, as a caller who may not view the property
    for (const [operationId, suffix] of completedWork) {
      const early = await read(operationId, suffix, owner.principal);
      expect([early.status, (early.body as { error: { code: string } }).error.code]).toEqual([
        403,
        'AUTH_FORBIDDEN',
      ]);
    }
    const complete = () =>
      call('completeWork', `/technician/work-orders/${id}/complete`, technician.principal, {
        expected_version: version,
      });
    // FIX-TECH-012 D-3: the read states what completeWork answers, step by step, recording nothing
    const check = async () => {
      const read = await a().call({
        operationId: 'getCompletionEvidence',
        method: 'GET',
        path: `/api/v1/technician/work-orders/${id}/evidence`,
        principal: technician.principal,
      });
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      const body = (read.body as { data: Record<string, unknown> }).data;
      // the statement names the version completeWork compares, read in the same transaction
      expect(body.work_order_version).toBe(version);
      return { can: body.can_complete_work, check: body.completion_check };
    };
    expect(await check()).toEqual({
      can: false,
      check: { status: 'CONDITIONS_UNCONFIGURED', missing_kinds: [], required_evidence: [] },
    });
    const refusedNone = await complete();
    expect([
      refusedNone.status,
      (refusedNone.body as { error: { code: string } }).error.code,
    ]).toEqual([422, 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED']);
    // FIX-SVC-007 D-4 to D-6: the refusal left one record, read by staff through the audited list;
    // the same Idempotency-Key retried is one attempt (one more record), and only staff may read
    const refusedRecords = async () => {
      const rows: Record<string, unknown>[] = [];
      let after: string | null = null;
      do {
        const page = await a().call({
          operationId: 'listRefusedCompletions',
          method: 'GET',
          path: `/api/v1/manage/refused-completions${after === null ? '' : `?after=${after}`}`,
          principal: staff.principal,
        });
        expect(page.status, JSON.stringify(page.body)).toBe(200);
        const body = (
          page.body as {
            data: { refused_completions: Record<string, unknown>[]; next_after: string | null };
          }
        ).data;
        rows.push(...body.refused_completions);
        after = body.next_after;
      } while (after !== null);
      return rows.filter((row) => row.work_order_id === id);
    };
    expect(await refusedRecords()).toEqual([
      expect.objectContaining({
        service_request_id: requestId,
        work_order_version: version,
        work_order_state: 'IN_PROGRESS',
        refusal_code: 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
        basis: 'NO_ACTIVE_VERSION',
        policy_decision_id: null,
      }),
    ]);
    // FIX-SVC-002 D-19: no answer names the technician row or the assignment
    expect(JSON.stringify(await refusedRecords())).not.toContain(technicianId);
    expect(JSON.stringify(await refusedRecords())).not.toContain(assignmentId);
    const attemptKey = randomUUID();
    for (let i = 0; i < 2; i += 1) {
      const retried = await a().call({
        operationId: 'completeWork',
        method: 'POST',
        path: `/api/v1/technician/work-orders/${id}/complete`,
        principal: technician.principal,
        key: attemptKey,
        body: { expected_version: version },
      });
      expect(retried.status).toBe(422);
    }
    expect(await refusedRecords()).toHaveLength(2);
    for (const principal of [technician.principal, owner.principal]) {
      const denied = await a().call({
        operationId: 'listRefusedCompletions',
        method: 'GET',
        path: '/api/v1/manage/refused-completions',
        principal,
      });
      expect(denied.status).toBe(403);
    }
    await activate({
      minimumBeforeCount: 0,
      minimumAfterCount: 1,
      minimumScopeChangeCount: 0,
      minimumCompletionCount: 0,
    });
    expect(await check()).toEqual({
      can: false,
      check: {
        status: 'CONDITIONS_NOT_MET',
        missing_kinds: ['AFTER'],
        required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 0 }],
      },
    });
    const short = await complete();
    expect(short.body).toMatchObject({
      error: {
        code: 'SERVICE_COMPLETION_CONDITIONS_NOT_MET',
        details: { missing_kinds: ['AFTER'] },
      },
    });
    // FIX-SVC-005 review m7 (specification section 15, policy-driven blocks): the deny is recorded
    // as a Trust & Risk decision, which the refused command's rollback does not remove; the refusal
    // with no active version above left no decision (and no audit row) anywhere
    const completionDecisions = `SELECT d.outcome, d.reason_codes FROM risk.policy_decisions d
        JOIN risk.policy_definitions p ON p.id = d.policy_definition_id
       WHERE p.name = 'service.completion-evidence' AND d.subject_type = 'work_order' AND d.subject_id = $1
       ORDER BY d.evaluated_at`;
    const decisions = await world.sql<{ outcome: string; reason_codes: string[] }>(
      completionDecisions,
      [id],
    );
    expect(decisions).toEqual([{ outcome: 'deny', reason_codes: ['AFTER_EVIDENCE_SHORT'] }]);
    const asked = await call(
      'requestCompletionEvidenceUpload',
      `/technician/work-orders/${id}/evidence`,
      technician.principal,
      { evidence_kind: 'AFTER', content_type: 'image/jpeg', size_bytes: 10 },
    );
    const evidenceId = data(asked).evidence?.id ?? '';
    store.put(`work-orders/${id}/after/${evidenceId}`, {
      contentType: 'image/jpeg',
      sizeBytes: 10,
    });
    await call(
      'attachCompletionEvidence',
      `/technician/work-orders/${id}/evidence/${evidenceId}/attach`,
      technician.principal,
    );
    expect(await check()).toEqual({
      can: true,
      check: {
        status: 'READY',
        missing_kinds: [],
        required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 1 }],
      },
    });
    // the reads recorded no decision: only the refused command's deny is held
    expect(await world.sql(completionDecisions, [id])).toEqual(decisions);
    const done = await complete();
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(data(done).work_order?.state).toBe('COMPLETED');
    const rows = await world.sql(
      `SELECT c.policy_decision_id::text AS stored, d.id::text AS decided
         FROM service.technician_completions c
         JOIN risk.policy_decisions d ON d.id = c.policy_decision_id
        WHERE c.work_order_id = $1`,
      [id],
    );
    expect(rows).toHaveLength(1);

    // FIX-HO-014 D-2 (OD-W7-09 placeholder C): the creator reads the completed work; a co-owner
    // and a member of the same household who did not book are refused alike, as is a stranger
    const findings = await read('getTechnicianFindingsAsHomeowner', '/findings', owner.principal);
    expect(findings.status, JSON.stringify(findings.body)).toBe(200);
    // review MINOR-1: exactly the current finding, not the one it corrects
    expect(
      (findings.body as { data: { findings: { description: string }[] } }).data.findings.map(
        (f) => f.description,
      ),
    ).toEqual(['The trap was cracked.']);
    expect(findings.body).toMatchObject({
      data: {
        work_order_id: id,
        findings: [{ description: 'The trap was cracked.', source_type: 'TECHNICIAN_CONFIRMED' }],
        can_record_finding: false,
        can_accept_work_order: false,
      },
    });
    const parts = await read('getInstalledPartsAsHomeowner', '/parts', owner.principal);
    expect(parts.status, JSON.stringify(parts.body)).toBe(200);
    expect(parts.body).toMatchObject({
      data: { parts: [{ description: 'P-trap', quantity: 1 }], can_record_part: false },
    });
    const outcome = await read('getServiceOutcome', '/outcome', owner.principal);
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ data: { work_order_id: id, outcome: null } });
    const coOwner = await world.user();
    const member = await world.user();
    for (const [who, role] of [
      [coOwner, 'owner'],
      [member, 'member'],
    ] as const) {
      await world.sql(
        'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
        [owner.householdId, who.userId, role],
      );
    }
    const stranger = await world.user();
    // review MINOR-3: a former member, the work order's own technician and staff. A membership row
    // is never deleted and ends only when its account closes (migration 0012 guards), so the former
    // member is one whose account closed and whose membership then ended
    const former = await world.user();
    await world.sql(
      'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
      [owner.householdId, former.userId, 'member'],
    );
    await world.sql("UPDATE identity.users SET status = 'CLOSED' WHERE id = $1", [former.userId]);
    await world.sql(
      'UPDATE identity.household_members SET ended_at = now() WHERE household_id = $1 AND user_id = $2',
      [owner.householdId, former.userId],
    );
    for (const principal of [
      coOwner.principal,
      member.principal,
      stranger.principal,
      former.principal,
      technician.principal,
      staff.principal,
    ]) {
      for (const [operationId, suffix] of [
        ...completedWork,
        ['getServiceOutcome', '/outcome'],
      ] as const) {
        const refused = await read(operationId, suffix, principal);
        expect([
          operationId,
          refused.status,
          (refused.body as { error: { code: string } }).error.code,
        ]).toEqual([operationId, 403, 'AUTH_FORBIDDEN']);
      }
    }
    // FIX-HO-014 Part 3 (G-HO-014-1 option A): the creator reports a problem over HTTP; a co-owner,
    // a member and a stranger are refused, a stale version conflicts, the work order stays
    // COMPLETED at the next version, nothing reaches the outbox, and staff read the statement
    const reportedVersion = data(done).work_order?.version ?? 0;
    // H-8: the creator's read states the statement may be recorded now, at the version it sends back
    const offered = await read('getServiceOutcome', '/outcome', owner.principal);
    expect(offered.body).toMatchObject({
      data: { work_order_version: reportedVersion, can_report_problem: true },
    });
    const concern = (principal: Principal, expected: number) =>
      call('recordCustomerConcern', `/work-orders/${id}/concerns`, principal, {
        expected_version: expected,
        statement: 'The trap drips again since the visit.',
      });
    for (const principal of [coOwner.principal, member.principal, stranger.principal]) {
      const refused = await concern(principal, reportedVersion);
      expect([refused.status, (refused.body as { error: { code: string } }).error.code]).toEqual([
        403,
        'AUTH_FORBIDDEN',
      ]);
    }
    const staleConcern = await concern(owner.principal, reportedVersion - 1);
    expect([
      staleConcern.status,
      (staleConcern.body as { error: { code: string } }).error.code,
    ]).toEqual([409, 'VERSION_CONFLICT']);
    const outboxBefore = await world.sql(
      'SELECT count(*)::int AS n FROM platform.outbox_events WHERE aggregate_id = $1',
      [id],
    );
    const reported = await concern(owner.principal, reportedVersion);
    expect(reported.status, JSON.stringify(reported.body)).toBe(200);
    expect(reported.body).toMatchObject({
      data: {
        work_order: { state: 'COMPLETED', version: reportedVersion + 1 },
        customer_concern: { work_order_id: id, statement: 'The trap drips again since the visit.' },
      },
    });
    expect(
      await world.sql(
        'SELECT count(*)::int AS n FROM platform.outbox_events WHERE aggregate_id = $1',
        [id],
      ),
    ).toEqual(outboxBefore);
    const open: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    do {
      const page = await a().call({
        operationId: 'listOpenCustomerConcerns',
        method: 'GET',
        path: `/api/v1/manage/customer-concerns${cursor === null ? '' : `?after=${cursor}`}`,
        principal: staff.principal,
      });
      expect(page.status, JSON.stringify(page.body)).toBe(200);
      const body = (
        page.body as { data: { concerns: Record<string, unknown>[]; next_after: string | null } }
      ).data;
      open.push(...body.concerns);
      cursor = body.next_after;
    } while (cursor !== null);
    expect(open.filter((row) => row.work_order_id === id)).toEqual([
      expect.objectContaining({
        work_order_state: 'COMPLETED',
        work_order_version_read: reportedVersion,
        statement: 'The trap drips again since the visit.',
      }),
    ]);
    expect(JSON.stringify(open)).not.toContain(owner.userId);
    for (const principal of [technician.principal, owner.principal]) {
      const denied = await a().call({
        operationId: 'listOpenCustomerConcerns',
        method: 'GET',
        path: '/api/v1/manage/customer-concerns',
        principal,
      });
      expect(denied.status).toBe(403);
    }
    // FIX-HO-014 Part 2 (G-HO-014-2 option A): the creator signs off over HTTP; the read states it
    // first, a co-owner and a member are refused, a stale version conflicts, and the real outbox
    // carries CUSTOMER_SIGNED_OFF with recorded_for_homeowner false
    const stated = await read('getServiceOutcome', '/outcome', owner.principal);
    // FIX-HO-014 Part 3: the statement above moved the version on
    const completedVersion = reportedVersion + 1;
    expect(stated.body).toMatchObject({
      data: { work_order_version: completedVersion, can_sign_off: true },
    });
    const signoff = (principal: Principal, expected: number) =>
      call('recordCustomerSignoffAsHomeowner', `/work-orders/${id}/signoff`, principal, {
        expected_version: expected,
      });
    for (const principal of [coOwner.principal, member.principal, stranger.principal]) {
      const refused = await signoff(principal, completedVersion);
      expect([refused.status, (refused.body as { error: { code: string } }).error.code]).toEqual([
        403,
        'AUTH_FORBIDDEN',
      ]);
    }
    const stale = await signoff(owner.principal, completedVersion - 1);
    expect([stale.status, (stale.body as { error: { code: string } }).error.code]).toEqual([
      409,
      'VERSION_CONFLICT',
    ]);
    const signed = await signoff(owner.principal, completedVersion);
    expect(signed.status, JSON.stringify(signed.body)).toBe(200);
    expect(data(signed).work_order?.state).toBe('CUSTOMER_REVIEW');
    expect(
      await world.sql(
        "SELECT payload_json->>'recorded_for_homeowner' AS recorded_for_homeowner, payload_json->>'signed_off_by_user_id' AS signer FROM platform.outbox_events WHERE event_type = 'fixora.service_execution.customer_signed_off' AND payload_json->>'work_order_id' = $1",
        [id],
      ),
    ).toEqual([{ recorded_for_homeowner: 'false', signer: owner.userId }]);
    const after = await read('getServiceOutcome', '/outcome', owner.principal);
    // H-8: in CUSTOMER_REVIEW the creator may still report a problem, never sign off again
    expect(after.body).toMatchObject({ data: { can_sign_off: false, can_report_problem: true } });
    // FIX-SVC-007 D-4: the shortfall and the completion recorded nothing more
    expect(await refusedRecords()).toHaveLength(2);
  });

  test('FIX-SVC-007 D-2, D-14: a consumer refusal is listed for staff by its request, never by its assignment or technician row; only staff may read it', async () => {
    const root = findRepositoryRoot(process.cwd());
    if (root === undefined) throw new Error('no repository root');
    // the real consumer over a Fulfillment port that does not know the assignment: a person must act
    const worker = createServiceWorker({
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) }),
      fulfillment: {
        assignment: () => Promise.resolve(null),
        request: () => Promise.resolve(null),
      },
    });
    const consumer = worker.consumers.find(
      (c) => c.name === 'service-execution.technician-assigned',
    );
    if (consumer === undefined) throw new Error('no consumer');
    const requestId = randomUUID();
    const assignmentId = randomUUID();
    const ghostTechnicianId = randomUUID();
    const event: Parameters<EventConsumer['handle']>[1] = {
      event_id: randomUUID(),
      event_type: 'fixora.marketplace_fulfillment.technician_assigned',
      event_version: 1,
      aggregate_type: 'Assignment',
      aggregate_id: assignmentId,
      occurred_at: new Date().toISOString(),
      recorded_at: new Date().toISOString(),
      actor_type: 'user',
      actor_id: randomUUID(),
      market_id: null,
      correlation_id: randomUUID(),
      causation_id: null,
      payload: {
        assignment_id: assignmentId,
        service_request_id: requestId,
        technician_id: ghostTechnicianId,
        job_offer_id: null,
        assignment_source: 'MANUAL_DISPATCH',
        assigned_at: new Date().toISOString(),
      },
      metadata: { producer: 'marketplace-fulfillment', schema: 'technician_assigned.v1' },
    };
    await runWithContext({ correlation_id: event.correlation_id }, () =>
      a().database.transaction((tx) =>
        consumeOnce(tx, { consumer: consumer.name, event }, (inner) =>
          consumer.handle(inner, event),
        ),
      ),
    );
    const listed: Record<string, unknown>[] = [];
    let after: string | null = null;
    do {
      const page = await a().call({
        operationId: 'listNeedsPersonRecords',
        method: 'GET',
        path: `/api/v1/manage/needs-person-records${after === null ? '' : `?after=${after}`}`,
        principal: staff.principal,
      });
      expect(page.status, JSON.stringify(page.body)).toBe(200);
      const body = (
        page.body as { data: { records: Record<string, unknown>[]; next_after: string | null } }
      ).data;
      listed.push(...body.records);
      after = body.next_after;
    } while (after !== null);
    const mine = listed.filter((row) => row.service_request_id === requestId);
    expect(mine).toEqual([
      expect.objectContaining({
        kind: 'CREATION_NEEDS_PERSON',
        error_code: 'SERVICE_ASSIGNMENT_NOT_FOUND',
        work_order_id: null,
        work_order_state: null,
        source_event_id: event.event_id,
      }),
    ]);
    const text = JSON.stringify(listed);
    expect(text).not.toContain(assignmentId);
    expect(text).not.toContain(ghostTechnicianId);
    expect(text).not.toContain(technicianId);
    for (const row of listed) {
      expect(Object.keys(row).some((k) => /assignment|technician|user/.test(k))).toBe(false);
    }
    for (const principal of [technician.principal, owner.principal]) {
      const denied = await a().call({
        operationId: 'listNeedsPersonRecords',
        method: 'GET',
        path: '/api/v1/manage/needs-person-records',
        principal,
      });
      expect(denied.status).toBe(403);
    }
  });
});
