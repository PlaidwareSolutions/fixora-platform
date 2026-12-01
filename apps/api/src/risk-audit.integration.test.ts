import { randomUUID } from 'node:crypto';

import { createTrustRiskFacade } from '@fixora/domain-trust-risk';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import {
  type AuditRow,
  PATHS,
  REASON,
  TEXAS,
  adminUser,
  admins,
  auditRows,
  fixturePolicies,
  placeHold,
  transition,
  walk,
} from './test-support/risk-api.js';

/**
 * FIX-RISK-005 AC-08 (decision D10; ADR-0010 PE-20, PE-22; requirement rules 4 to 6; FD-14
 * statement 3): the coverage test lists every Trust & Risk command and asserts one audit row per
 * committed call through its route, with the actor's type and internal id, the action, the
 * resource, the required reason, before and after summaries, the policy name and version where
 * relevant, and the request and correlation identifiers; `deny` and `review` decisions are audited
 * with the decision id; every administrator hold read is audited. The content test asserts that no
 * row of the suite holds a parameter value, a context value, a hold reason in a summary, the
 * provider subject or anything outside the closed summary keys.
 */

const SUMMARY_KEYS = new Set([
  'state',
  'policyName',
  'policyVersion',
  'operation',
  'selfApproval',
  'placeholders',
  'effectiveFrom',
  'effectiveTo',
  'closedPredecessor',
  'kind',
  'outcome',
  'reasonCodes',
  'held',
  'count',
  'decisionId',
  'policyVersionId',
  'subjectType',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Distinctive values that must never reach an audit summary. */
const LIMIT = 7_919;
const JOB_COUNT = 7_907;
const HOLD_REASON = 'Subpoena 4471-Q received from Harrowgate counsel';

describe('FIX-RISK-005 audit coverage and content (AC-08)', () => {
  let api: IdentityApi | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const { policies, declared } = fixturePolicies(2);
  const [policy, other] = policies;
  if (policy === undefined || other === undefined) throw new Error('no fixture policy');
  let author: Principal;
  let authorId: string;
  let approver: Principal;
  let approverId: string;
  const rows: AuditRow[] = [];
  const subjects = new Set<string>();

  beforeAll(async () => {
    api = await startIdentityApi({ declared, environment: 'staging' });
    const one = await adminUser(a());
    const two = await adminUser(a());
    author = one.principal;
    authorId = one.userId;
    approver = two.principal;
    approverId = two.userId;
    admins(a(), [author, approver]);
  });

  afterAll(async () => {
    await api?.close();
  });

  test('coverage: one audit row per committed command, with actor, action, resource, reason, before, after, policy and trace ids', async () => {
    const created = await walk(a(), author, approver, policy.name, {
      until: 'DRAFT',
      body: { scope: TEXAS, values: { limit: LIMIT } },
    });
    const id = created.policy_version_id as string;
    const validated = await transition(a(), author, 'validate', id, {
      expected_version: created.version,
    });
    const approved = await transition(a(), approver, 'approve', id, {
      expected_version: validated.data.version,
      reason: REASON,
    });
    const activated = await transition(a(), approver, 'activate', id, {
      expected_version: approved.data.version,
      reason: REASON,
    });
    await transition(a(), approver, 'retire', id, {
      expected_version: activated.data.version,
      reason: REASON,
    });
    const versionRows = await auditRows(a(), id);
    rows.push(...versionRows);
    expect(versionRows.map((row) => [row.action, row.actor_id, row.reason])).toEqual([
      ['policy-version.create', authorId, null],
      ['policy-version.validate', authorId, null],
      ['policy-version.approve', approverId, REASON],
      ['policy-version.activate', approverId, REASON],
      ['policy-version.retire', approverId, REASON],
    ]);
    for (const row of versionRows) {
      expect(row).toMatchObject({
        actor_type: 'user',
        resource_type: 'policy_version',
        resource_id: id,
      });
      expect(row.after_summary).toMatchObject({ policyName: policy.name, policyVersion: 'v1' });
      if (row.action !== 'policy-version.create') {
        expect(row.before_summary, row.action).toMatchObject({ policyName: policy.name });
      }
      expect(row.request_id, row.action).toEqual(expect.any(String));
      expect(row.correlation_id, row.action).toEqual(expect.any(String));
    }

    const subject = { type: 'property', id: randomUUID() };
    subjects.add(subject.id);
    const placed = await placeHold(a(), author, subject, HOLD_REASON);
    const holdId = placed.data.hold_id as string;
    await a().call({
      operationId: 'releaseRetentionHold',
      method: 'POST',
      path: PATHS.release(holdId),
      principal: approver,
      body: { expected_version: 1, reason: HOLD_REASON },
    });
    const holdRows = await auditRows(a(), holdId);
    rows.push(...holdRows);
    expect(holdRows.map((row) => [row.action, row.actor_id, row.reason])).toEqual([
      ['retention-hold.place', authorId, HOLD_REASON],
      ['retention-hold.release', approverId, HOLD_REASON],
    ]);
    for (const row of holdRows) {
      expect(row).toMatchObject({ actor_type: 'user', resource_type: 'retention_hold' });
      expect(row.request_id).toEqual(expect.any(String));
    }
  });

  test('coverage: every administrator hold read is audited with the subject reference and the answer shape only', async () => {
    const subject = { type: 'property', id: randomUUID() };
    subjects.add(subject.id);
    await placeHold(a(), author, subject, HOLD_REASON);
    for (let read = 0; read < 2; read += 1) {
      const listed = await a().call({
        operationId: 'getRetentionHolds',
        method: 'GET',
        path: `${PATHS.holds}?subject_type=${subject.type}&subject_id=${subject.id}`,
        principal: approver,
      });
      expect(listed.status).toBe(200);
    }
    const reads = (await auditRows(a(), subject.id)).filter(
      (row) => row.action === 'retention-hold.read',
    );
    rows.push(...reads);
    expect(reads).toHaveLength(2);
    for (const row of reads) {
      expect(row).toMatchObject({
        actor_type: 'user',
        actor_id: approverId,
        resource_type: 'property',
        resource_id: subject.id,
        reason: null,
        after_summary: { held: true, count: 1 },
      });
      expect(row.request_id).toEqual(expect.any(String));
    }
  });

  test('coverage: deny and review decisions are audited with the decision id; allow is not', async () => {
    await walk(a(), author, approver, other.name, {
      body: { scope: TEXAS, values: { limit: LIMIT } },
    });
    const facade = createTrustRiskFacade({
      database: a().database,
      declared,
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
      serviceVersion: 'risk005-test',
    });
    const caller = randomUUID();
    const outcomes: Record<string, string> = {};
    for (const jobCount of [1, LIMIT, JOB_COUNT + LIMIT]) {
      const decision = await runWithContext(
        { correlation_id: randomUUID(), request_id: `req-${randomUUID()}` },
        () =>
          facade.evaluatePolicy({
            policyName: other.name,
            subject: { type: 'property', id: randomUUID() },
            scope: { geography: TEXAS },
            context: { jobCount: jobCount === 1 ? 1 : jobCount },
            operationId: randomUUID(),
            actor: { type: 'user', id: caller },
          }),
      );
      outcomes[decision.outcome] = decision.decisionId;
    }
    expect(Object.keys(outcomes).sort()).toEqual(['allow', 'deny', 'review']);
    const allowRows = await auditRows(a(), outcomes.allow ?? '');
    expect(allowRows).toEqual([]);
    for (const outcome of ['deny', 'review']) {
      const decisionRows = await auditRows(a(), outcomes[outcome] ?? '');
      rows.push(...decisionRows);
      expect(decisionRows, outcome).toHaveLength(1);
      expect(decisionRows[0]).toMatchObject({
        actor_type: 'user',
        actor_id: caller,
        resource_id: outcomes[outcome],
      });
      expect(decisionRows[0]?.after_summary).toMatchObject({ outcome });
    }
  });

  test('content: no row holds a parameter or context value, a reason in a summary, the provider subject, or a key outside the closed set', () => {
    expect(rows.length).toBeGreaterThan(10);
    for (const row of rows) {
      expect(row.actor_id).toMatch(UUID);
      expect(row.actor_id).not.toBe(author.subject);
      expect(row.actor_id).not.toBe(approver.subject);
      for (const summary of [row.before_summary, row.after_summary]) {
        if (summary === null) continue;
        const text = JSON.stringify(summary);
        // a summary carries random UUIDs, which can hold these digits by chance: the number is
        // looked for as a value of its own, not inside a run of hex digits or dashes
        for (const value of [LIMIT, JOB_COUNT]) {
          expect(text, row.action).not.toMatch(
            new RegExp(`(?<![0-9a-f-])${String(value)}(?![0-9a-f-])`, 'i'),
          );
        }
        expect(text, row.action).not.toContain('Subpoena');
        expect(text, row.action).not.toContain(REASON);
        expect(text, row.action).not.toMatch(/subject-\d+-|@/);
        for (const key of Object.keys(summary as Record<string, unknown>)) {
          expect(SUMMARY_KEYS.has(key), `${row.action} summary key ${key}`).toBe(true);
        }
      }
    }
  });
});
