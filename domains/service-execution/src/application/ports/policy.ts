/**
 * The policy port (FIX-SVC-002 review M4; ADR-0010 PE-22; ADR-0011 S2, S3), the FIX-FUL-002 shape:
 * the composition root implements it over Trust & Risk's facade on the decision pool. `evaluate` is
 * `EvaluatePolicy` (the decision is recorded by Trust & Risk with its id); `valuesOf` is
 * `readDecidedPolicyValues` for the exact version a decision named (allowlisted by the composition).
 * A rejection carries the facade's error: `POLICY_UNRESOLVED` with the basis `NO_ACTIVE_VERSION`
 * means no active version (the command answers "not configured", a person resolves it); any other
 * rejection is unavailable and fails closed (S6). Nothing here has a default that allows.
 */
export interface ServicePolicyRequest {
  readonly policyName: string;
  readonly subject: { readonly type: string; readonly id: string };
  /** The PE-3 subject path; the global scope until a market narrows it. */
  readonly scope: unknown;
  /** Closed facts matching the policy's committed context schema (PE-25). */
  readonly context: unknown;
  /** A fresh uuid per run of the handler (S3). */
  readonly operationId: string;
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
}

export interface ServicePolicyDecision {
  readonly decisionId: string;
  readonly policyName: string;
  /** Trust & Risk's version label, `v<n>`. */
  readonly policyVersion: string;
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reasonCodes: readonly string[];
}

export type ServicePolicyValues = Readonly<
  Record<string, number | boolean | string | readonly string[]>
>;

export interface ServicePolicyPort {
  evaluate(request: ServicePolicyRequest): Promise<ServicePolicyDecision>;
  valuesOf(
    decision: Pick<ServicePolicyDecision, 'policyName' | 'policyVersion'>,
  ): Promise<ServicePolicyValues>;
}
