import { AppError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED } from '@fixora/platform-policy';

import { isUuid } from '../../domain/value-objects/checks.js';

/**
 * The safety-policy port (FIX-DIAG-002 decision D-2; ADR-0011 S2, S3; ADR-0010 PE-3, PE-22): the
 * one synchronous command Diagnosis & AI makes, `EvaluatePolicy` of Trust & Risk (a `kind: command`
 * port on the S3 allowlist). The composition root implements it over the Trust & Risk facade on the
 * decision pool. Trust & Risk commits its decision before it returns, so the caller never joins its
 * transaction (T2). A rejection carries the facade's error: `POLICY_UNRESOLVED` means no active
 * version (the command records a `review` with no policy), any other rejection is "unavailable" and
 * refuses the submit with nothing written (S6).
 */
export interface SafetyPolicyRequest {
  readonly policyName: string;
  readonly subject: { readonly type: string; readonly id: string };
  /** The subject path `{ geography: {...} }` the route built from the property context. */
  readonly scope: unknown;
  /** Facts only, matching the declared context schema. */
  readonly context: unknown;
  /** A fresh uuid per run of the handler (S3). */
  readonly operationId: string;
  readonly actor: { readonly type: 'user'; readonly id: string };
}

export interface SafetyPolicyDecision {
  readonly decisionId: string;
  readonly policyName: string;
  /** Trust & Risk's version label, `v<n>`. */
  readonly policyVersion: string;
  readonly outcome: 'allow' | 'deny' | 'review';
  readonly reasonCodes: readonly string[];
}

export interface SafetyPolicyPort {
  evaluateSafetyCheck(request: SafetyPolicyRequest): Promise<SafetyPolicyDecision>;
}

export function isSafetyPolicyPort(value: unknown): value is SafetyPolicyPort {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { evaluateSafetyCheck?: unknown }).evaluateSafetyCheck === 'function'
  );
}

/** The consumer's fake: records each request and answers a scripted decision or failure. */
export interface StaticSafetyPolicy extends SafetyPolicyPort {
  /** What the next evaluations answer: a decision, or an error to reject with. */
  script(next: Omit<SafetyPolicyDecision, 'decisionId'> | Error): void;
  /** What the real system answers until a policy is active: the following checks store `review`, no policy. */
  scriptNoActivePolicy(): void;
  readonly requests: readonly SafetyPolicyRequest[];
}

export function createStaticSafetyPolicy(): StaticSafetyPolicy {
  // unscripted, the fake answers as the real system does until a policy is active: no active version
  let next: Omit<SafetyPolicyDecision, 'decisionId'> | Error = new AppError(POLICY_UNRESOLVED);
  const requests: SafetyPolicyRequest[] = [];
  return {
    get requests() {
      return requests;
    },
    script(value) {
      next = value;
    },
    scriptNoActivePolicy() {
      next = new AppError(POLICY_UNRESOLVED);
    },
    evaluateSafetyCheck(request) {
      requests.push(request);
      if (!isUuid(request.operationId)) {
        return Promise.reject(new TypeError('evaluateSafetyCheck: operationId must be a uuid'));
      }
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve({ ...next, decisionId: crypto.randomUUID() });
    },
  };
}
