import type { Database, Transaction } from '@fixora/platform-database';
import {
  type LogRecord,
  type MemorySink,
  type TelemetryRecord,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import { definePolicy } from '@fixora/platform-policy';

import type { PolicyDefinitionAggregate } from '../../domain/aggregates/policy-definition.js';
import type { PolicyVersionAggregate } from '../../domain/aggregates/policy-version.js';
import type { PolicyVersionRepository } from '../../domain/aggregates/policy-version-repository.js';
import type { ActorReference } from '../../domain/value-objects/actor-reference.js';
import {
  POLICY_TRANSITION_REFUSED,
  REFUSAL_MESSAGE,
} from '../../domain/state-machines/lifecycle-metrics.js';
import type { DeclaredPolicy } from '../../domain/state-machines/policy-values.js';
import {
  type PolicyVersionLifecycle,
  createPolicyVersionLifecycle,
} from '../../domain/state-machines/policy-version-lifecycle.js';
import {
  type RetentionHoldLifecycle,
  createRetentionHoldLifecycle,
} from '../../domain/state-machines/retention-hold-lifecycle.js';
import {
  TEST_REGISTRY,
  newUser,
  policyVersionRepository,
  registerPolicy,
  retentionHoldRepository,
} from './policy-fixtures.test-support.js';
import { policyDefinitionRepository } from './policy-definition-repository.js';

/**
 * Support of the FIX-RISK-003 lifecycle suites (decisions D14 to D16): the lifecycles of
 * `src/domain/state-machines/` built over the real PostgreSQL repositories (with `TEST_REGISTRY`),
 * a memory log sink and a memory telemetry exporter, plus a declared policy per registered
 * definition and helpers that walk a version along the PE-12 path through the lifecycle itself.
 * Test-only, like `risk.test-support.ts`: it imports neither the test runner nor a `/testing`
 * entry.
 */

const IDENTITY = {
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development',
} as const;

export interface LifecycleHarness {
  readonly versions: PolicyVersionLifecycle;
  readonly holds: RetentionHoldLifecycle;
  readonly sink: MemorySink;
  readonly telemetry: readonly TelemetryRecord[];
  /** The refusal lines written so far. */
  refusals(): readonly LogRecord[];
  /** The refusal counter recordings so far, as `operation/error_code` keys. */
  refusalCounts(): readonly string[];
  clear(): void;
}

export interface HarnessOptions {
  /** The version repository the lifecycle writes through (a fault-injecting wrapper). */
  readonly versions?: PolicyVersionRepository;
  readonly retireSystemActors?: readonly string[];
}

export function lifecycleHarness(options: HarnessOptions = {}): LifecycleHarness {
  const sink = createMemorySink();
  const records: TelemetryRecord[] = [];
  const logger = createLogger({ identity: IDENTITY, sink, level: 'debug' });
  const telemetry = createTelemetry({
    identity: IDENTITY,
    exporter: { export: (record) => void records.push(record) },
  });
  const versions = createPolicyVersionLifecycle({
    definitions: policyDefinitionRepository,
    versions: options.versions ?? policyVersionRepository,
    logger,
    telemetry,
    systemActors: TEST_REGISTRY,
    ...(options.retireSystemActors === undefined
      ? {}
      : { retireSystemActors: options.retireSystemActors }),
  });
  const holds = createRetentionHoldLifecycle({
    holds: retentionHoldRepository,
    logger,
    telemetry,
    systemActors: TEST_REGISTRY,
  });
  return {
    versions,
    holds,
    sink,
    telemetry: records,
    refusals: () => sink.records.filter((record) => record.message === REFUSAL_MESSAGE),
    refusalCounts: () =>
      records.flatMap((record) =>
        record.kind === 'metric' && record.name === POLICY_TRANSITION_REFUSED.name
          ? [`${String(record.labels.operation)}/${String(record.labels.error_code)}`]
          : [],
      ),
    clear: () => {
      sink.clear();
      records.length = 0;
    },
  };
}

/** A registered definition and the code definition declaring it, with one `number` parameter. */
export interface DeclaredDefinition {
  readonly stored: PolicyDefinitionAggregate;
  readonly declared: DeclaredPolicy;
}

export async function declaredDefinition(database: Database): Promise<DeclaredDefinition> {
  const stored = await registerPolicy(database);
  const declared = definePolicy({
    name: stored.name,
    owner: 'trust-risk',
    description: 'A policy declared for the FIX-RISK-003 lifecycle suites.',
    parameters: { limit: 'number' },
    reasons: ['WITHIN_LIMIT'],
    evaluate: () => ({ outcome: 'allow', reasons: ['WITHIN_LIMIT'] }),
  });
  return { stored, declared };
}

export const STATE_SCOPE = Object.freeze({ geography: { country: 'US', state: 'US-TX' } });
export const REASON = 'Approved at the policy review';

/** The version's expected-version reference. */
export function expectedOf(version: PolicyVersionAggregate): { id: string; version: number } {
  return { id: version.id, version: version.version };
}

/**
 * Walks a new version of `definition` through the lifecycle to `APPROVED`: created by one user,
 * validated, approved in Staging by another user.
 */
export async function approvedThroughLifecycle(
  database: Database,
  harness: LifecycleHarness,
  definition: DeclaredDefinition,
  options: { readonly scope?: unknown; readonly creator?: ActorReference } = {},
): Promise<PolicyVersionAggregate> {
  const run = <T>(fn: (tx: Transaction) => Promise<T>) => database.transaction(fn);
  const creator = options.creator ?? newUser();
  const created = await run((tx) =>
    harness.versions.createDraft(tx, {
      declared: [definition.declared],
      policyName: definition.declared.name,
      scope: options.scope ?? STATE_SCOPE,
      conditions: { limit: 3 },
      createdBy: creator,
      at: new Date(),
    }),
  );
  const validated = await run((tx) =>
    harness.versions.validate(tx, {
      expected: expectedOf(created.version),
      actor: creator,
      at: new Date(),
      definition: definition.declared,
    }),
  );
  const approved = await run((tx) =>
    harness.versions.approve(tx, {
      expected: expectedOf(validated.version),
      approver: newUser(),
      at: new Date(),
      reason: REASON,
      environment: 'staging',
      approverIsSoleHolder: false,
    }),
  );
  return approved.version;
}

/** An `ACTIVE` version of `definition` for `[from, to)`, activated through the lifecycle. */
export async function activeThroughLifecycle(
  database: Database,
  harness: LifecycleHarness,
  definition: DeclaredDefinition,
  from: Date,
  to: Date | null = null,
  scope: unknown = STATE_SCOPE,
): Promise<PolicyVersionAggregate> {
  const approved = await approvedThroughLifecycle(database, harness, definition, { scope });
  const activated = await database.transaction((tx) =>
    harness.versions.activate(tx, {
      environment: 'development' as const,
      expected: expectedOf(approved),
      actor: newUser(),
      at: new Date(),
      reason: REASON,
      effectiveFrom: from,
      effectiveTo: to,
    }),
  );
  return activated.version;
}
