import type { Database } from '@fixora/platform-database';

import type { PolicyDefinitionAggregate } from '../../domain/aggregates/policy-definition.js';
import {
  type PolicyVersionAggregate,
  newPolicyVersionDraft,
} from '../../domain/aggregates/policy-version.js';
import type { PolicyVersionChanges } from '../../domain/aggregates/policy-version-repository.js';
import type { ActorReference } from '../../domain/value-objects/actor-reference.js';
import { SYSTEM_ID, TEST_REGISTRY } from '../../domain/value-objects/fixtures.test-support.js';
import { createPolicyDecisionRepository } from './policy-decision-repository.js';
import { policyDefinitionRepository } from './policy-definition-repository.js';
import { createPolicyVersionRepository } from './policy-version-repository.js';
import { createRetentionHoldRepository } from './retention-hold-repository.js';
import { newId, newPolicyName } from './risk.test-support.js';

/**
 * Policy fixtures of the Trust & Risk repository suites (FIX-RISK-001 decision D13): fresh
 * definitions and versions created through the repositories, and the `PolicyVersionChanges` of a
 * lifecycle step. They move a version through the PE-12 states only as far as a test needs; which
 * transitions are legal is FIX-RISK-003's, and the database admits any state change the guards
 * allow. Test-only, like `risk.test-support.ts`.
 */

export { SYSTEM_ID, TEST_REGISTRY };

/**
 * The repositories the suites write through: built with `TEST_REGISTRY`, so `SYSTEM_ACTOR` is a
 * registered `system` actor (D10). The production instances check against `SYSTEM_ACTORS`, which
 * holds only `anonymous`; the suites use those only to prove the write-boundary actor check.
 */
export const policyVersionRepository = createPolicyVersionRepository({
  systemActors: TEST_REGISTRY,
});
export const policyDecisionRepository = createPolicyDecisionRepository({
  systemActors: TEST_REGISTRY,
});
export const retentionHoldRepository = createRetentionHoldRepository({
  systemActors: TEST_REGISTRY,
});

/** A fresh internal user actor. */
export function newUser(): ActorReference {
  return Object.freeze({ type: 'user' as const, id: newId() });
}

/** The registered `system` actor of the unit-test registry (D10). */
export const SYSTEM_ACTOR: ActorReference = Object.freeze({ type: 'system', id: SYSTEM_ID });

export async function registerPolicy(database: Database): Promise<PolicyDefinitionAggregate> {
  const outcome = await database.transaction((tx) =>
    policyDefinitionRepository.register(tx, { name: newPolicyName(), owner: 'trust-risk' }),
  );
  return outcome.definition;
}

export interface DraftOptions {
  readonly id?: string;
  readonly scope?: unknown;
  readonly conditions?: Readonly<Record<string, unknown>>;
  readonly effectiveFrom?: Date | null;
  readonly effectiveTo?: Date | null;
  readonly createdBy?: ActorReference;
}

/** A `DRAFT` version of the policy, through `newPolicyVersionDraft` and `createDraft`. */
export async function createDraft(
  database: Database,
  policyDefinitionId: string,
  options: DraftOptions = {},
): Promise<PolicyVersionAggregate> {
  const draft = newPolicyVersionDraft(
    {
      ...(options.id === undefined ? {} : { id: options.id }),
      policyDefinitionId,
      scope: options.scope ?? { geography: {} },
      conditions: options.conditions ?? { limit: 3 },
      effectiveFrom: options.effectiveFrom ?? null,
      effectiveTo: options.effectiveTo ?? null,
      createdBy: options.createdBy ?? newUser(),
    },
    TEST_REGISTRY,
  );
  return database.transaction((tx) => policyVersionRepository.createDraft(tx, draft));
}

/** The changes of `version` with `patch` applied: what a lifecycle step would save. */
export function changesOf(
  version: PolicyVersionAggregate,
  patch: Partial<Omit<PolicyVersionChanges, 'id' | 'version'>> = {},
): PolicyVersionChanges {
  return {
    id: version.id,
    version: version.version,
    state: version.state,
    effectiveFrom: version.effectiveFrom,
    effectiveTo: version.effectiveTo,
    approval:
      version.approvedBy === null || version.approvedAt === null
        ? null
        : { approvedBy: version.approvedBy, approvedAt: version.approvedAt },
    stateChangedAt: new Date(),
    activatedAt: version.activatedAt,
    retiredAt: version.retiredAt,
    ...patch,
  };
}

export async function save(
  database: Database,
  version: PolicyVersionAggregate,
  patch: Partial<Omit<PolicyVersionChanges, 'id' | 'version'>>,
): Promise<PolicyVersionAggregate> {
  return database.transaction((tx) => policyVersionRepository.save(tx, changesOf(version, patch)));
}

/** `DRAFT -> VALIDATED -> APPROVED`, approved by a fresh user. */
export async function approve(
  database: Database,
  draft: PolicyVersionAggregate,
): Promise<PolicyVersionAggregate> {
  const validated = await save(database, draft, { state: 'VALIDATED' });
  return save(database, validated, {
    state: 'APPROVED',
    approval: { approvedBy: newUser(), approvedAt: new Date() },
  });
}

/** The changes that activate `approved` for `[from, to)`. */
export function activation(
  approved: PolicyVersionAggregate,
  from: Date,
  to: Date | null = null,
): PolicyVersionChanges {
  const now = new Date();
  return changesOf(approved, {
    state: 'ACTIVE',
    effectiveFrom: from,
    effectiveTo: to,
    activatedAt: now,
    stateChangedAt: now,
  });
}

/** An `APPROVED` version of the policy at `scope`. */
export async function approvedVersion(
  database: Database,
  policyDefinitionId: string,
  scope: unknown = { geography: {} },
): Promise<PolicyVersionAggregate> {
  return approve(database, await createDraft(database, policyDefinitionId, { scope }));
}

/** An `ACTIVE` version of the policy at `scope` for `[from, to)`. */
export async function activeVersion(
  database: Database,
  policyDefinitionId: string,
  scope: unknown,
  from: Date,
  to: Date | null = null,
): Promise<PolicyVersionAggregate> {
  const approved = await approvedVersion(database, policyDefinitionId, scope);
  return database.transaction((tx) =>
    policyVersionRepository.save(tx, activation(approved, from, to)),
  );
}

/** A time `days` days from now (negative for the past), at a whole second. */
export function daysFromNow(days: number): Date {
  const time = Date.now() + days * 86_400_000;
  return new Date(Math.floor(time / 1000) * 1000);
}
