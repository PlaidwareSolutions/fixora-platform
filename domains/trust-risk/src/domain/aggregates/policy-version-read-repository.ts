import type { Transaction } from '@fixora/platform-database';

import type { PolicyVersionAggregate, PolicyVersionState } from './policy-version.js';

/**
 * The reads of the Policy version repository (FIX-RISK-001 decisions D4 to D7 and D11; FIX-RISK-002
 * decision D9), with the conventions of `PolicyDefinitionRepository`. Every method runs inside the
 * caller's `Transaction`, takes no lock, checks its input before any statement, logs nothing and
 * returns frozen aggregates with their values. The PostgreSQL implementation is
 * `policy-version-read-repository.ts`, the one module queries, the `PolicySource` adapter and
 * `EvaluatePolicy` import; it holds no write statement, so none of them can change a version
 * (ADR-0010 PE-12). `PolicyVersionRepository` extends this interface with the writes.
 */
export interface PolicyVersionReadRepository {
  /** The version with its values, or `undefined`. */
  load(tx: Transaction, id: string): Promise<PolicyVersionAggregate | undefined>;
  /** The version labelled `v<n>` of the named policy, or `undefined`. */
  findByLabel(
    tx: Transaction,
    policyName: string,
    label: string,
  ): Promise<PolicyVersionAggregate | undefined>;
  /** Every version of the policy in one of `states`, by version number: the resolution read. */
  listByPolicyAndState(
    tx: Transaction,
    policyDefinitionId: string,
    states: readonly PolicyVersionState[],
  ): Promise<readonly PolicyVersionAggregate[]>;
  /** Every version of the policy, whatever its state, by version number (`ListPolicyVersions`). */
  listByPolicy(
    tx: Transaction,
    policyDefinitionId: string,
  ): Promise<readonly PolicyVersionAggregate[]>;
  /**
   * Every `ACTIVE` version, of any policy, whose window holds `at` (`effective_from <= at <
   * effective_to`, a null end open) and that stores a governed placeholder among its values, by
   * policy name (`COLLATE "C"`) then version number: the business-health read (FIX-RISK-002 D19).
   */
  listActiveWithPlaceholders(tx: Transaction, at: Date): Promise<readonly PolicyVersionAggregate[]>;
}

/** An `ACTIVE` version whose window has closed: what the effective-date job retires (FIX-RISK-004). */
export interface WindowClosedVersionRef {
  readonly id: string;
  /** The optimistic-concurrency version the retirement expects. */
  readonly version: number;
  readonly effectiveTo: Date;
}

/**
 * The reads of the PE-16 effective-date job (FIX-RISK-004 decisions D8 and D11), apart from
 * `PolicyVersionReadRepository` so its implementers and test wrappers are unchanged. Inside the
 * caller's `Transaction`, no lock, `SELECT` only.
 */
export interface PolicyWindowReadRepository {
  /**
   * At most `limit` `ACTIVE` versions, of any policy, whose `effective_to` is at or before `at`, the
   * oldest end first, then by id: the job's selection.
   */
  listWindowClosed(
    tx: Transaction,
    at: Date,
    limit: number,
  ): Promise<readonly WindowClosedVersionRef[]>;
  /** How many `ACTIVE` versions have an `effective_to` at or before `at`: the business-health gauge. */
  countWindowClosed(tx: Transaction, at: Date): Promise<number>;
}
