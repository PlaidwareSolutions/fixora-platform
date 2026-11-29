import { randomUUID } from 'node:crypto';

import type { AuditEventInput } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';
import { type PolicyDefinition, definePolicy } from '@fixora/platform-policy';

import {
  type DeclaredPolicies,
  createDeclaredPolicies,
} from '../../domain/value-objects/declared-policies.js';
import type { ActorReference } from '../../domain/value-objects/actor-reference.js';
import { newPolicyName } from '../../infrastructure/repositories/risk.test-support.js';
import type { PolicyVersionDto } from './command-support.js';
import { AUDIT_JOURNAL, type Operations } from './operations.test-support.js';

/**
 * Support of the FIX-RISK-002 application integration suites (the FIX-ID-001 D14 pattern, reusing
 * `risk.test-support.ts` and `lifecycle.test-support.ts` for the database): a request-style unit of
 * work around each transaction (the correlation an audit or decision row needs), the audit rows of
 * a resource, the fixture policy every suite declares (declared here, in a test file, never under
 * `src/policies/`), and a walk of a version to `ACTIVE` through the commands themselves (ADR-0010
 * PE-21). Test-only: it imports neither the test runner nor a `/testing` entry.
 */

export const REASON = 'Reviewed at the policy board';

/** The unit-of-work identifiers of one request-style call. */
export interface RequestIds {
  readonly request_id: string;
  readonly correlation_id: string;
}

export function requestIds(): RequestIds {
  // a uuid correlation: the outbox refuses any other (FIX-EVT-002; FIX-RISK-004 C-1)
  return { request_id: `req-${randomUUID()}`, correlation_id: randomUUID() };
}

/** Runs `fn` inside a unit of work, as the API pipeline would. */
export function inUnitOfWork<T>(fn: () => Promise<T>, ids: RequestIds = requestIds()): Promise<T> {
  return runWithContext({ ...ids }, fn);
}

/** One transaction inside a request-style unit of work. */
export function inRequest<T>(
  database: Database,
  fn: (tx: Transaction) => Promise<T>,
  ids: RequestIds = requestIds(),
): Promise<T> {
  return inUnitOfWork(() => database.transaction(fn), ids);
}

/** One stored audit row, as `readAuditEvents` of `@fixora/platform-audit/testing` returns it. */
export interface AuditRow {
  readonly audit_id: string;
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
  readonly occurred_at: Date;
}

/** `readAuditEvents` of `@fixora/platform-audit/testing`, which a test file passes in. */
export type AuditReader = (
  database: Database,
  filter: { readonly actorId: string },
) => Promise<readonly AuditRow[]>;

/**
 * The audit-row reads of the suites over `read` (the platform's test-only reader, imported by
 * each test file because a `/testing` entry may be imported from test files only; a domain names
 * no `platform` table in its own SQL, `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`).
 *
 * - `auditRowsFor(database, resourceId, actorIds?)`: the rows naming the resource, oldest first,
 *   among the rows of each actor `journalingAudit` noted for it plus `actorIds` (the caller of a
 *   facade call, whose writer is the production one).
 * - `auditRowsOf(database, actorId)`: every row of the actor.
 */
export function auditReads(read: AuditReader) {
  async function auditRowsFor(
    database: Database,
    resourceId: string,
    actorIds: readonly string[] = [],
  ): Promise<AuditRow[]> {
    const actors = new Set([...(AUDIT_JOURNAL.get(resourceId) ?? []), ...actorIds]);
    const rows: AuditRow[] = [];
    for (const actorId of actors) {
      for (const row of await read(database, { actorId })) {
        if (row.resource_id === resourceId) rows.push(row);
      }
    }
    return rows.sort(
      (left, right) =>
        left.occurred_at.getTime() - right.occurred_at.getTime() ||
        (left.audit_id < right.audit_id ? -1 : left.audit_id > right.audit_id ? 1 : 0),
    );
  }

  async function auditRowsOf(database: Database, actorId: string): Promise<AuditRow[]> {
    return [...(await read(database, { actorId }))];
  }

  return { auditRowsFor, auditRowsOf };
}

/** An audit writer that records its input and writes nothing (D5: the system-actor paths). */
export function capturingAudit(): {
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<void>;
  readonly inputs: AuditEventInput[];
} {
  const inputs: AuditEventInput[] = [];
  return {
    inputs,
    audit: (_tx, input) => {
      inputs.push(input);
      return Promise.resolve();
    },
  };
}

/** The fixture policy's context schema (PE-25): an integer count and an optional tier. */
export const JOB_CONTEXT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['jobCount'],
  properties: {
    jobCount: { type: 'integer', minimum: 0 },
    tier: { type: 'string', enum: ['standard', 'priority'] },
  },
});

export type JobPolicy = PolicyDefinition<{ readonly limit: 'integer' }>;

/**
 * A fixture policy with one `integer` parameter `limit`: a context `jobCount` below it is `allow`
 * (`WITHIN_LIMIT`), equal to it `review` (`AT_LIMIT`), above it `deny` (`OVER_LIMIT`).
 */
export function jobPolicy(name: string = newPolicyName()): JobPolicy {
  return definePolicy({
    name,
    owner: 'trust-risk',
    description: 'A fixture policy of the FIX-RISK-002 application suites.',
    parameters: { limit: 'integer' },
    reasons: ['WITHIN_LIMIT', 'AT_LIMIT', 'OVER_LIMIT'],
    evaluate: (context, values) => {
      const { jobCount } = context as { readonly jobCount: number };
      if (jobCount < values.limit) return { outcome: 'allow', reasons: ['WITHIN_LIMIT'] };
      if (jobCount === values.limit) return { outcome: 'review', reasons: ['AT_LIMIT'] };
      return { outcome: 'deny', reasons: ['OVER_LIMIT'] };
    },
  });
}

/** `count` fresh fixture policies, declared together. */
export function declaredJobPolicies(count = 1): {
  readonly policies: readonly JobPolicy[];
  readonly declared: DeclaredPolicies;
} {
  const policies = Array.from({ length: count }, () => jobPolicy());
  return {
    policies,
    declared: createDeclaredPolicies(
      policies.map((definition) => ({ definition, contextSchema: JOB_CONTEXT_SCHEMA })),
    ),
  };
}

export function newUser(): ActorReference {
  return Object.freeze({ type: 'user' as const, id: randomUUID() });
}

export const STATE_SCOPE = Object.freeze({ geography: { country: 'US', state: 'US-TX' } });

export interface WalkOptions {
  readonly scope?: unknown;
  readonly values?: Readonly<Record<string, unknown>>;
  /** Stop at this state; `ACTIVE` by default. */
  readonly until?: 'DRAFT' | 'VALIDATED' | 'APPROVED' | 'ACTIVE';
  readonly creator?: ActorReference;
}

/**
 * A version of `policy` created and moved along PE-12 through the commands, each step in its own
 * request-style transaction: created and validated by one user, approved (Staging) and activated by
 * others. Returns the DTO of the last step.
 */
export async function walk(
  database: Database,
  ops: Operations,
  policy: JobPolicy,
  options: WalkOptions = {},
): Promise<PolicyVersionDto> {
  const until = options.until ?? 'ACTIVE';
  const creator = options.creator ?? newUser();
  let version = await inRequest(database, (tx) =>
    ops.create.handle(tx, {
      policyName: policy.name,
      scope: options.scope ?? STATE_SCOPE,
      values: options.values ?? { limit: 3 },
      actor: creator,
    }),
  );
  if (until === 'DRAFT') return version;
  version = await inRequest(database, (tx) =>
    ops.validate.handle(tx, {
      versionId: version.id,
      expectedVersion: version.version,
      actor: creator,
    }),
  );
  if (until === 'VALIDATED') return version;
  version = await inRequest(database, (tx) =>
    ops.approve.handle(tx, {
      versionId: version.id,
      expectedVersion: version.version,
      reason: REASON,
      environment: 'staging',
      approverIsSoleHolder: false,
      actor: newUser(),
    }),
  );
  if (until === 'APPROVED') return version;
  return inRequest(database, (tx) =>
    ops.activate.handle(tx, {
      environment: 'development' as const,
      versionId: version.id,
      expectedVersion: version.version,
      reason: REASON,
      actor: newUser(),
    }),
  );
}
