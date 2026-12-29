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

/** A version in force, whatever its area; `values` is `null` while one waits for a decision. */
export interface ActivePolicyValues {
  readonly policyVersion: string;
  readonly values: ServicePolicyValues | null;
  /** How far the version is narrowed: levels of geography (0 to 4), and whether to one trade. */
  readonly scope: { readonly levels: number; readonly trade: boolean };
}

/** A preview's answer (ADR-0010 PE-22): the outcome of the active version, with nothing recorded. */
export type ServicePolicyPreview = Omit<ServicePolicyDecision, 'decisionId'>;

/** What a preview is asked: an evaluation request with no operation id and no actor. */
export type ServicePolicyPreviewRequest = Omit<ServicePolicyRequest, 'operationId' | 'actor'>;

export interface ServicePolicyPort {
  evaluate(request: ServicePolicyRequest): Promise<ServicePolicyDecision>;
  /**
   * Trust & Risk `previewPolicy` (FIX-TECH-012 D-3; the FIX-FUL-007 D-2 shape): the same resolution
   * and evaluation as `evaluate`, WITHOUT persistence, for a read that gates nothing (the completion
   * statement of `GetCompletionEvidence`). The same rejections as `evaluate`. Absent: the read states
   * `UNAVAILABLE` (fail closed). `CompleteWork` always evaluates again.
   */
  preview?(request: ServicePolicyPreviewRequest): Promise<ServicePolicyPreview>;
  valuesOf(
    decision: Pick<ServicePolicyDecision, 'policyName' | 'policyVersion'>,
  ): Promise<ServicePolicyValues>;
  /**
   * Trust & Risk `listActivePolicyValues` (G-SVC-006-1): the versions of a policy in force anywhere, to
   * learn whether one exists, never to choose one. Absent: the caller cannot know (fail closed).
   */
  activeValues?(policyName: string): Promise<readonly ActivePolicyValues[]>;
}
