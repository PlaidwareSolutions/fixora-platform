import { AppError } from '@fixora/platform-errors';
import type { JsonObject, JsonValue } from '@fixora/shared-types';
import { isRecord } from '@fixora/shared-types';

import { policySnapshot } from '../../domain/aggregates/policy-decision.js';
import { POLICY_NOT_DECLARED } from '../../domain/errors/risk-errors.js';
import { checkPolicyContext } from '../../domain/value-objects/policy-context-schema.js';
import type {
  DeclaredPolicies,
  DeclaredPolicyRecord,
} from '../../domain/value-objects/declared-policies.js';
import { type SubjectReference, subjectReference } from '../../domain/value-objects/identifiers.js';
import { type SubjectPath, assertSubjectPath } from '../../domain/value-objects/subject-path.js';

/**
 * The checks an evaluation request passes before any statement is sent (FIX-RISK-002 decision D10;
 * ADR-0010 PE-3, PE-17 and PE-25), shared by `EvaluatePolicy` and `previewPolicy`, in this order: a
 * policy name that is not text is a `TypeError`; an undeclared name `POLICY_NOT_DECLARED`; a
 * malformed subject or subject path a `TypeError` (PE-3); a scope or context that is not plain
 * JSON or is above the snapshot bound a `TypeError`; a context outside the declared policy's
 * context schema `POLICY_CONTEXT_INVALID` with a closed `details.violation` and no value (PE-25).
 */

/** What a caller asks Trust & Risk to evaluate. */
export interface EvaluationRequest {
  readonly policyName: string;
  /** Who or what the decision is about, as a reference (`{ type, id }`). */
  readonly subject: { readonly type: string; readonly id: string };
  /** The subject path, `{ geography: { country?, state?, market?, serviceRegion? }, trade? }` (PE-3). */
  readonly scope: unknown;
  /** The context snapshot, matching the declared policy's context schema (PE-25). */
  readonly context: unknown;
}

/** A request that passed every check, with frozen snapshots of its scope and context. */
export interface CheckedEvaluationRequest {
  readonly declared: DeclaredPolicyRecord;
  readonly subject: SubjectReference;
  readonly path: SubjectPath;
  readonly scope: JsonObject;
  readonly context: JsonValue;
}

export function checkEvaluationRequest(
  declared: DeclaredPolicies,
  input: unknown,
  owner: string,
): CheckedEvaluationRequest {
  if (!isRecord(input) || Array.isArray(input)) {
    throw new TypeError(`${owner}: input must be an object`);
  }
  if (typeof input.policyName !== 'string') {
    throw new TypeError(`${owner}: policyName must be a string`);
  }
  const record = declared.get(input.policyName);
  if (record === undefined) throw new AppError(POLICY_NOT_DECLARED);
  const subject = subjectReference(input.subject, `${owner}: subject`);
  const path = assertSubjectPath(input.scope, owner);
  const scope = policySnapshot(input.scope, 'scope');
  const context = policySnapshot(input.context, 'context');
  checkPolicyContext(record.contextSchema, context);
  return Object.freeze({ declared: record, subject, path, scope, context });
}
