/**
 * @fixora/platform-policy (FIX-PLAT-006).
 *
 * The one platform interface for versioned business policy (Initial Deployment Specification
 * section 39). Server-only and data-free: a policy's logic is declared once in code with
 * `definePolicy`, every threshold is a parameter of a version supplied through the `PolicySource`
 * port, an unresolved founder decision is a governed placeholder that fails closed, and
 * `evaluatePolicy` returns a reproducible decision record. Policy definitions, versions, scopes,
 * conditions and decisions are owned by the Trust & Risk domain in its `risk` schema, which
 * implements the source (FIX-RISK-001); nothing here persists, caches, logs, publishes, audits,
 * resolves scope or manages a version lifecycle. The in-memory source is on `./testing` only.
 */
export {
  MAX_POLICY_NAME_LENGTH,
  PARAMETER_KINDS,
  POLICY_OUTCOMES,
  definePolicy,
  isPolicyDefinition,
} from './definition.js';
export type {
  ParameterKind,
  ParameterKindValue,
  ParameterSpec,
  ParameterValues,
  PolicyDefinition,
  PolicyDefinitionInput,
  PolicyEvaluation,
  PolicyOutcome,
} from './definition.js';
export { isUnresolved, readVersion, unresolved } from './version.js';
export type { ParameterValue, PolicyVersion, UnresolvedValue, VersionReading } from './version.js';
export type { PolicyScope, PolicySource } from './source.js';
export { MAX_POLICY_SNAPSHOT_BYTES } from './json.js';
export { assertPolicyAllows, evaluatePolicy, isPolicyDecisionRecord } from './evaluate.js';
export type {
  EvaluatePolicyDependencies,
  EvaluatePolicyInput,
  PolicyDecisionRecord,
  PolicySubject,
} from './evaluate.js';
export {
  POLICY_BLOCKED,
  POLICY_ERRORS,
  POLICY_REVIEW_REQUIRED,
  POLICY_SOURCE_UNAVAILABLE,
  POLICY_UNRESOLVED,
  POLICY_BASIS_NO_ACTIVE_VERSION,
  isNoActiveVersion,
  noActiveVersionError,
  undecidedVersionError,
  undecidedVersionOf,
} from './errors.js';
