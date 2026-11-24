/**
 * The policy port (FIX-FUL-002 plan section 6; ADR-0011 S2, S3; ADR-0010 PE-22). The composition
 * root implements it over Trust & Risk's facade on the decision pool: `evaluate` is `EvaluatePolicy`,
 * `valuesOf` is `readDecidedPolicyValues`. A rejection carries the facade's error:
 * `POLICY_UNRESOLVED` with the basis `NO_ACTIVE_VERSION` means no active version; any other rejection
 * is "unavailable" and fails closed (S6). Nothing here has a default that allows.
 */
export interface PolicyRequest {
  readonly policyName: string;
  readonly subject: { readonly type: string; readonly id: string };
  /** The PE-3 subject path the caller read from Home Intelligence (ADR-0011 S4). */
  readonly scope: unknown;
  /** Closed facts matching the policy's committed context schema (PE-25). */
  readonly context: unknown;
  /** A fresh uuid per run of the handler (S3); never derived from the HTTP idempotency key. */
  readonly operationId: string;
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
}

export interface PolicyDecision {
  readonly decisionId: string;
  readonly policyName: string;
  /** Trust & Risk's version label, `v<n>`. */
  readonly policyVersion: string;
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reasonCodes: readonly string[];
}

export type PolicyValues = Readonly<Record<string, number | boolean | string | readonly string[]>>;

/** A preview's answer (ADR-0010 PE-22): the outcome of the active version, with nothing recorded. */
export type PolicyPreview = Omit<PolicyDecision, 'decisionId'>;

/** What a preview is asked: an evaluation request with no operation id and no actor (nothing is recorded). */
export type PolicyPreviewRequest = Omit<PolicyRequest, 'operationId' | 'actor'>;

export interface FulfillmentPolicyPort {
  evaluate(request: PolicyRequest): Promise<PolicyDecision>;
  /**
   * Trust & Risk `previewPolicy` (FIX-FUL-007 D-2; FIX-RISK-002 hand-off H-12): the same resolution
   * and evaluation as `evaluate`, WITHOUT persistence, for a read that gates nothing (the visit
   * allowance). The same rejections as `evaluate`. Absent: every preview is "unavailable" and the
   * allowance it would feed is not offered (fail closed). A later mutation evaluates again.
   */
  preview?(request: PolicyPreviewRequest): Promise<PolicyPreview>;
  /** The values of the exact version a decision named; rejects for a placeholder or unknown version. */
  valuesOf(decision: Pick<PolicyDecision, 'policyName' | 'policyVersion'>): Promise<PolicyValues>;
}
