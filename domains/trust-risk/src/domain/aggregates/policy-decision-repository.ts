import type { Transaction } from '@fixora/platform-database';

import type { NewPolicyDecision, PolicyDecisionAggregate } from './policy-decision.js';

/**
 * `already-recorded`: a decision with the operation identifier existed (`ON CONFLICT (operation_id)
 * DO NOTHING`); `decision` is the stored one (ADR-0010 PE-22). Whether a repeat with different
 * content is an error is FIX-RISK-002's.
 */
export interface PolicyDecisionAppend {
  readonly outcome: 'recorded' | 'already-recorded';
  readonly decision: PolicyDecisionAggregate;
}

/**
 * The Policy decision repository (FIX-RISK-001, decisions D8 and D11): append and read only; it has
 * no update or delete, and the database refuses both. Conventions of `PolicyDefinitionRepository`.
 */
export interface PolicyDecisionRepository {
  append(tx: Transaction, input: NewPolicyDecision): Promise<PolicyDecisionAppend>;
  load(tx: Transaction, id: string): Promise<PolicyDecisionAggregate | undefined>;
  /**
   * The decision recorded for the operation identifier, or `undefined`: the repeat lookup of
   * `EvaluatePolicy` before it evaluates (FIX-RISK-002 D10). Takes no lock.
   */
  findByOperationId(
    tx: Transaction,
    operationId: string,
  ): Promise<PolicyDecisionAggregate | undefined>;
}
