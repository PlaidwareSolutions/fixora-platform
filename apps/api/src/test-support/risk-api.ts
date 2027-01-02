/**
 * Test support of the FIX-RISK-005 API integration suites (plan section 1.5, decision D12): over the
 * real pipeline and PostgreSQL of `identity-api.ts` (which composes the Trust & Risk routes too), a
 * fixture policy declared in this test file only (never under `src/policies/`, ADR-0010 PE-21), an
 * authoriser in the shape ADR-0012 gives `platform_admin` in Wave 1 (platform scope: a key is
 * allowed on a request that names a resource exactly when the key has that resource type, R17),
 * the version walk through the routes themselves, and the row counts the access suites compare.
 * The matrix runs against this authoriser now and against the composed Customer & Identity
 * `Authorizer` once FIX-ID-005 merges ("partly met until FIX-ID-005", founder 2026-11-03).
 * Test-only: excluded from the build.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { PERMISSION_TABLE } from '@fixora/domain-trust-risk/application';
import type {
  AuthorizationDecision,
  AuthorizationRequest,
  Authorizer,
} from '@fixora/platform-auth';

import {
  type CallResult,
  type IdentityApi,
  type Principal,
  type RowCounts,
  activeUser,
  rowCounts,
} from './identity-api.js';
export {
  FIXTURE_CONTEXT_SCHEMA,
  type FixturePolicy,
  fixturePolicies,
  fixturePolicy,
} from './risk-fixture-policy.test-support.js';

/** The seeded placeholder market and service region of migration 0017 (FIX-HOME-006). */
export const PLACEHOLDER_MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
export const PLACEHOLDER_REGION = 'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd';

export const REASON = 'Reviewed at the policy board';

/** Every Trust & Risk permission key with its resource type (the plan's section 1.2.2). */
export const RISK_KEYS: readonly string[] = Object.freeze(PERMISSION_TABLE.map((row) => row.key));
const RESOURCE_TYPE = new Map(PERMISSION_TABLE.map((row) => [row.key, row.resourceType]));

const ALLOW: AuthorizationDecision = Object.freeze({ kind: 'allow' });
const DENY: AuthorizationDecision = Object.freeze({ kind: 'deny' });

/**
 * A platform-scope authoriser (ADR-0012 R9, R12, R17): each listed principal is allowed exactly the
 * listed keys, a key with a resource type only on a request naming a resource of that type and a
 * key without one only on a request naming none; a role in provider claims grants nothing (R1).
 */
export function platformAuthorizer(
  holders: readonly { readonly principal: Principal; readonly keys: readonly string[] }[],
): Authorizer {
  return Object.freeze({
    name: 'risk-test-platform-authorizer',
    decide(request: AuthorizationRequest): Promise<AuthorizationDecision> {
      const { subject } = request.principal.identity;
      const key = request.permission.key;
      const allowed = holders.some((holder) => {
        if (holder.principal.subject !== subject || !holder.keys.includes(key)) return false;
        const type = RESOURCE_TYPE.get(key) ?? null;
        return type === null ? request.resource === undefined : request.resource?.type === type;
      });
      return Promise.resolve(allowed ? ALLOW : DENY);
    },
  });
}

/** Lets each principal hold every Trust & Risk key, as `platform_admin`; others hold nothing. */
export function admins(api: IdentityApi, principals: readonly Principal[]): void {
  api.authorizer.use(
    platformAuthorizer(principals.map((principal) => ({ principal, keys: RISK_KEYS }))),
  );
}

/** A registered, verified user. */
export async function adminUser(
  api: IdentityApi,
): Promise<{ readonly principal: Principal; readonly userId: string }> {
  const user = await activeUser(api);
  return { principal: user.principal, userId: user.userId };
}

const PATHS = Object.freeze({
  create: (policyName: string) =>
    `/api/v1/manage/policies/${encodeURIComponent(policyName)}/versions`,
  version: (id: string) => `/api/v1/manage/policy-versions/${id}`,
  transition: (id: string, step: string) => `/api/v1/manage/policy-versions/${id}/${step}`,
  decision: (id: string) => `/api/v1/manage/policy-decisions/${id}`,
  holds: '/api/v1/manage/retention-holds',
  release: (id: string) => `/api/v1/manage/retention-holds/${id}/release`,
});
export { PATHS };

export const TEXAS = Object.freeze({ country: 'US', state: 'US-TX' });

export function createVersion(
  api: IdentityApi,
  principal: Principal,
  policyName: string,
  body: Readonly<Record<string, unknown>> = { scope: TEXAS, values: { limit: 3 } },
  key?: string,
): Promise<CallResult> {
  return api.call({
    operationId: 'createPolicyVersion',
    method: 'POST',
    path: PATHS.create(policyName),
    principal,
    body,
    ...(key === undefined ? {} : { key }),
  });
}

const OPERATION = Object.freeze({
  validate: 'validatePolicyVersion',
  approve: 'approvePolicyVersion',
  activate: 'activatePolicyVersion',
  retire: 'retirePolicyVersion',
});

export function transition(
  api: IdentityApi,
  principal: Principal,
  step: keyof typeof OPERATION,
  versionId: string,
  body: Readonly<Record<string, unknown>>,
  key?: string,
): Promise<CallResult> {
  return api.call({
    operationId: OPERATION[step],
    method: 'POST',
    path: PATHS.transition(versionId, step),
    principal,
    body,
    ...(key === undefined ? {} : { key }),
  });
}

function expectStatus(result: CallResult, status: number, step: string): void {
  if (result.status !== status) {
    throw new Error(`${step} answered ${String(result.status)} ${String(result.code)}`);
  }
}

/**
 * A version of `policyName` walked through the routes (PE-21): created and validated by `author`,
 * approved by `approver` (another administrator), activated by `approver`, up to `until`.
 */
export async function walk(
  api: IdentityApi,
  author: Principal,
  approver: Principal,
  policyName: string,
  options: {
    readonly until?: 'DRAFT' | 'VALIDATED' | 'APPROVED' | 'ACTIVE';
    readonly body?: Readonly<Record<string, unknown>>;
  } = {},
): Promise<Record<string, unknown>> {
  const until = options.until ?? 'ACTIVE';
  const created = await createVersion(api, author, policyName, options.body);
  expectStatus(created, 201, 'create');
  let data = created.data;
  const id = data.policy_version_id as string;
  if (until === 'DRAFT') return data;
  const validated = await transition(api, author, 'validate', id, {
    expected_version: data.version,
  });
  expectStatus(validated, 200, 'validate');
  data = validated.data;
  if (until === 'VALIDATED') return data;
  const approved = await transition(api, approver, 'approve', id, {
    expected_version: data.version,
    reason: REASON,
  });
  expectStatus(approved, 200, 'approve');
  data = approved.data;
  if (until === 'APPROVED') return data;
  const activated = await transition(api, approver, 'activate', id, {
    expected_version: data.version,
    reason: REASON,
  });
  expectStatus(activated, 200, 'activate');
  return activated.data;
}

/** Stores a home with this id, so a hold can name it; returns the id. */
export async function knownHome(api: IdentityApi, id: string = randomUUID()): Promise<string> {
  await api.admin.rows(
    "INSERT INTO home.properties (id, status) VALUES ($1, 'DRAFT') ON CONFLICT (id) DO NOTHING",
    [id],
  );
  return id;
}

/** Places a hold; a home it names is stored first. */
export async function placeHold(
  api: IdentityApi,
  principal: Principal,
  subject: { readonly type: string; readonly id: string } = {
    type: 'property',
    id: randomUUID(),
  },
  reason = 'Litigation notice received for this property',
): Promise<CallResult> {
  if (subject.type === 'property') await knownHome(api, subject.id);
  return api.call({
    operationId: 'placeRetentionHold',
    method: 'POST',
    path: PATHS.holds,
    principal,
    body: { subject_type: subject.type, subject_id: subject.id, kind: 'legal', reason },
  });
}

/** The row counts the access suites compare: identity, risk, audit, outbox, idempotency. */
export async function counts(api: IdentityApi): Promise<RowCounts> {
  return rowCounts(api.admin);
}

/** Asserts a refused request wrote nothing anywhere the matrix watches (AC-01). */
export async function expectNothingWritten(api: IdentityApi, before: RowCounts): Promise<void> {
  assert.deepEqual(await counts(api), before);
}

/** The audit rows of a resource, oldest first (`platform.audit_events`, read by the test admin). */
export interface AuditRow {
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
}

export function auditRows(api: IdentityApi, resourceId: string): Promise<AuditRow[]> {
  return api.admin.rows<AuditRow & Record<string, unknown>>(
    'SELECT actor_type, actor_id, action, resource_type, resource_id, before_summary, after_summary, reason, request_id, correlation_id FROM platform.audit_events WHERE resource_id = $1 ORDER BY occurred_at, audit_id',
    [resourceId],
  );
}

export function outboxRows(
  api: IdentityApi,
  aggregateId: string,
): Promise<{ event_type: string }[]> {
  return api.admin.rows<{ event_type: string }>(
    'SELECT event_type FROM platform.outbox_events WHERE aggregate_id = $1 ORDER BY recorded_at, id',
    [aggregateId],
  );
}
