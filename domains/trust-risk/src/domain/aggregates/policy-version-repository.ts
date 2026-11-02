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
 * The Policy version repository (FIX-RISK-001, decisions D4 to D7 and D11), with the conventions of
 * `PolicyDefinitionRepository`. A stale expected version is the platform `VERSION_CONFLICT`. The
 * exclusive-activation guard (PE-7(a), D7) surfaces as `RISK_WRITE_REJECTED`, recognisable with the
 * infrastructure's `isExclusiveActivationConflict`; FIX-RISK-003 maps it to `POLICY_SCOPE_CONFLICT`.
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
}
