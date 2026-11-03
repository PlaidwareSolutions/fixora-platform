import type { Transaction } from '@fixora/platform-database';

import type { NewPolicyDefinition, PolicyDefinitionAggregate } from './policy-definition.js';

/**
 * `already-registered`: a definition with that name existed (`ON CONFLICT (name) DO NOTHING`);
 * `definition` is the stored row, and the caller compares its owner.
 */
export interface PolicyDefinitionRegistration {
  readonly outcome: 'registered' | 'already-registered';
  readonly definition: PolicyDefinitionAggregate;
}

/**
 * The Policy definition repository (FIX-RISK-001, decision D11). Every method runs inside the
 * caller's `Transaction`, checks its input before any statement, logs nothing and returns frozen
 * values. A refused write is `RISK_WRITE_REJECTED` with the database error on `cause`;
 * serialization and availability failures pass through unchanged. An absent row is `undefined`,
 * never an error: the not-found codes are FIX-RISK-003's.
 */
export interface PolicyDefinitionRepository {
  register(tx: Transaction, input: NewPolicyDefinition): Promise<PolicyDefinitionRegistration>;
  findByName(tx: Transaction, name: string): Promise<PolicyDefinitionAggregate | undefined>;
  /**
   * Every registered definition, by name in byte order (`COLLATE "C"`, the order of a JavaScript
   * sort of the names whatever the database's collation): `ListPolicies` (FIX-RISK-002 D9).
   */
  list(tx: Transaction): Promise<readonly PolicyDefinitionAggregate[]>;
}
