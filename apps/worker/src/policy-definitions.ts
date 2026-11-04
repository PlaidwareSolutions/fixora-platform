import {
  safetyCheckContextSchema,
  safetyCheckPolicy,
} from '@fixora/domain-diagnosis-ai/application';
import type { DeclaredPolicyEntry } from '@fixora/domain-trust-risk';

/**
 * The code policy definitions this deployable hands to Trust & Risk (ADR-0010 PE-17 and
 * Consequences; FIX-RISK-002 decision D7). The bootstrap passes the list through
 * `createDeclaredPolicies` at startup, so an invalid entry stops `fixora-worker` from starting.
 *
 * Wave 1 declares no business policy (founder decisions OD-0011-1 and OD-HOME-006-01), so the
 * list is empty. To add one: the declaring domain writes the definition with `definePolicy` in its
 * `src/policies/`, exports it with its `contextSchema` from its public contract, commits
 * `contracts/schemas/policy-context/<name>.schema.json` and the snapshot entry in
 * `contracts/schemas/policy-definitions.json` (both checked by `pnpm test:architecture`), and the
 * entry `{ definition, contextSchema }` is appended here and in the other deployable's list, so
 * both composition roots declare the same set.
 */
export const POLICY_DEFINITIONS: readonly DeclaredPolicyEntry[] = Object.freeze([
  { definition: safetyCheckPolicy, contextSchema: safetyCheckContextSchema },
]);
