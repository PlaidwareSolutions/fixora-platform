import type { JsonObject } from '@fixora/shared-types';

import type { PolicyVersion } from './version.js';

/**
 * An opaque scope reference supplied by the caller and interpreted by the source, for example the
 * market and trade of an action. No scope hierarchy or tie-breaking rule is decided here
 * (FIX-PLAT-006 D-6, finding P-4).
 */
export type PolicyScope = JsonObject;

/**
 * The policy source port (FIX-PLAT-006 D-2). Trust & Risk owns policy definitions, versions,
 * scopes, conditions and decisions in its `risk` schema (FIX-RISK-001) and implements this port
 * with its adapter `createTrustRiskPolicySource` (FIX-RISK-002), which resolves the scope
 * precedence, effective dating and lifecycle state that ADR-0010 PE-3 to PE-6 fix; a platform
 * package never reads those tables or imports the domain, so the data arrives only through an
 * implementation the bootstrap composes.
 *
 * Contract for an implementation: return the one active, effective version of `policy` for
 * `scope` at `at`, or `undefined` when there is none; resolve scope precedence, effective dating
 * and lifecycle state itself; answer from authoritative server-side data; throw on any
 * operational failure. Nothing here caches a version (ADR-0010 PE-23: Wave 1 has no version
 * cache). The port-level part of this contract is `policySourceContractCases` of
 * `@fixora/platform-policy/testing`, which every implementation passes (ADR-0010).
 */
export interface PolicySource {
  readonly name: string;
  activeVersion(policy: string, scope: PolicyScope, at: Date): Promise<PolicyVersion | undefined>;
}
