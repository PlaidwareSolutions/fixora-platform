import type { Transaction } from '@fixora/platform-database';

import type {
  NewPolicyVersionDraft,
  PolicyConditions,
  PolicyVersionAggregate,
  PolicyVersionApproval,
  PolicyVersionState,
} from './policy-version.js';

/** The version a caller read, for `versionedUpdate` (FIX-API-004). */
export interface ExpectedPolicyVersion {
  readonly id: string;
  readonly version: number;
}

/**
 * What `save` writes: only the state, the window, the approval and the lifecycle timestamps. The
 * policy, number, scope, values and creator are never written by `save`; the database refuses a
 * change to them once the version has left `DRAFT` (PE-13). Which changes are legal is
 * FIX-RISK-003's transition methods'.
 */
export interface PolicyVersionChanges extends ExpectedPolicyVersion {
  readonly state: PolicyVersionState;
  readonly effectiveFrom: Date | null;
  readonly effectiveTo: Date | null;
  readonly approval: PolicyVersionApproval | null;
  readonly stateChangedAt: Date;
  readonly activatedAt: Date | null;
  readonly retiredAt: Date | null;
}

/**
 * The Policy version repository (FIX-RISK-001, decisions D4 to D7 and D11; FIX-RISK-003 D9), with
 * the conventions of `PolicyDefinitionRepository`. A stale expected version is the platform
 * `VERSION_CONFLICT`. The exclusive-activation guard (PE-7(a), D7) surfaces as
 * `POLICY_SCOPE_CONFLICT` (`details.rule` `exclusive-scope`, the database error on `cause`),
 * recognisable with the infrastructure's `isExclusiveActivationConflict`. A state change outside
 * the ADR-0010 PE-12 pairs, an `APPROVED` or `ACTIVE` version without an approval, and any other
 * `risk` guard refusal are `RISK_WRITE_REJECTED` with the cause; the lifecycle refuses them first
 * with its own codes.
 */
export interface PolicyVersionRepository {
  /**
   * Allocates the next `v<n>` of the policy in this transaction (D5), then inserts the `DRAFT`
   * version and its values. An unknown policy definition is `RISK_WRITE_REJECTED`.
   */
  createDraft(tx: Transaction, input: NewPolicyVersionDraft): Promise<PolicyVersionAggregate>;
  /**
   * Upserts the values of a `DRAFT` version and increments its version: a value is changed or
   * added, never deleted (invariant 3). A version that has left `DRAFT` is `RISK_WRITE_REJECTED`
   * (`policy_conditions_immutable`).
   */
  replaceDraftConditions(
    tx: Transaction,
    expected: ExpectedPolicyVersion,
    conditions: PolicyConditions,
  ): Promise<PolicyVersionAggregate>;
  /** The version with its values, or `undefined`. Takes no lock. */
  load(tx: Transaction, id: string): Promise<PolicyVersionAggregate | undefined>;
  /** The version labelled `v<n>` of the named policy, or `undefined`. */
  findByLabel(
    tx: Transaction,
    policyName: string,
    label: string,
  ): Promise<PolicyVersionAggregate | undefined>;
  /** Every version of the policy in one of `states`, by version number: the FIX-RISK-002 resolution read. */
  listByPolicyAndState(
    tx: Transaction,
    policyDefinitionId: string,
    states: readonly PolicyVersionState[],
  ): Promise<readonly PolicyVersionAggregate[]>;
  /** Writes `changes` through `versionedUpdate` and returns the saved version. */
  save(tx: Transaction, changes: PolicyVersionChanges): Promise<PolicyVersionAggregate>;
  /**
   * Serialises every activation and retirement of one policy (FIX-RISK-003 D9): increments the
   * definition's `activation_guard`, the row the exclusive-activation guard also bumps. Under READ
   * COMMITTED a concurrent lifecycle change of the policy waits for this transaction; under
   * REPEATABLE READ or SERIALIZABLE it fails with the retryable `DATABASE_SERIALIZATION_FAILURE`.
   * An unknown definition is `RISK_WRITE_REJECTED`.
   */
  serialiseLifecycle(tx: Transaction, policyDefinitionId: string): Promise<void>;
}
