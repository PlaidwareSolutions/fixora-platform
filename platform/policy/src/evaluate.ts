import { AppError, isAppError } from '@fixora/platform-errors';
import { type JsonObject, type JsonValue, isRecord } from '@fixora/shared-types';

import {
  POLICY_OUTCOMES,
  type ParameterSpec,
  type PolicyDefinition,
  type PolicyOutcome,
  isPolicyDefinition,
} from './definition.js';
import {
  POLICY_BLOCKED,
  POLICY_REVIEW_REQUIRED,
  POLICY_SOURCE_UNAVAILABLE,
  POLICY_UNRESOLVED,
} from './errors.js';
import { MAX_POLICY_SNAPSHOT_BYTES, frozenJsonCopy, jsonBytes } from './json.js';
import type { PolicyScope, PolicySource } from './source.js';
import { readVersion } from './version.js';

/** Who or what the decision is about, as references only. */
export interface PolicySubject {
  readonly type: string;
  readonly id: string;
}

export interface EvaluatePolicyInput<P extends ParameterSpec = ParameterSpec> {
  readonly policy: PolicyDefinition<P>;
  readonly scope: PolicyScope;
  readonly subject: PolicySubject;
  /** The snapshot of facts the policy evaluates: references and facts, never secrets. */
  readonly context: JsonValue;
}

export interface EvaluatePolicyDependencies {
  /** The one source the bootstrap composed; Trust & Risk implements it (FIX-RISK-001). */
  readonly source: PolicySource;
  /** The evaluation clock; the system clock by default. Injected for deterministic tests. */
  readonly clock?: () => Date;
}

/**
 * Everything needed to reproduce a decision (Architecture Constitution section 12.6; FIX-PLAT-006
 * D-5): the policy, the exact version, the subject, the inputs, the outcome, the reason codes as
 * its rationale, and the evaluation time. Built here, deeply frozen, and persisted by the owning
 * command (Trust & Risk `EvaluatePolicy`), never by this package.
 */
export interface PolicyDecisionRecord {
  readonly policyName: string;
  readonly policyVersion: string;
  readonly subject: PolicySubject;
  readonly inputs: { readonly scope: PolicyScope; readonly context: JsonValue };
  readonly outcome: PolicyOutcome;
  readonly reasonCodes: readonly string[];
  readonly evaluatedAt: Date;
}

const SUBJECT_TYPE = /^[a-z][a-z0-9_-]*$/;
const CONTROL_CHARACTER = /\p{Cc}/u;
const SAFE_NAME = /^[A-Za-z_$][\w$]{0,63}$/;
const SOURCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const produced = new WeakSet<object>();

function readSubject(value: unknown): PolicySubject | undefined {
  if (!isRecord(value)) return undefined;
  const { type, id } = value;
  if (typeof type !== 'string' || type.length > 64 || !SUBJECT_TYPE.test(type)) return undefined;
  if (typeof id !== 'string' || id.trim() === '' || id.length > 256 || CONTROL_CHARACTER.test(id)) {
    return undefined;
  }
  return Object.freeze({ type, id });
}

function snapshot(value: unknown, field: 'scope' | 'context'): JsonValue {
  const copy = frozenJsonCopy(value);
  if (
    copy === undefined ||
    (field === 'scope' && (copy === null || typeof copy !== 'object' || Array.isArray(copy)))
  ) {
    throw new TypeError(
      `evaluatePolicy: input.${field} must be ${field === 'scope' ? 'a plain JSON object' : 'plain JSON'}`,
    );
  }
  if (jsonBytes(copy) > MAX_POLICY_SNAPSHOT_BYTES) {
    throw new TypeError(
      `evaluatePolicy: input.${field} must be at most ${String(MAX_POLICY_SNAPSHOT_BYTES)} bytes`,
    );
  }
  return copy;
}

function isSource(value: unknown): value is PolicySource {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    SOURCE_NAME.test(value.name) &&
    typeof value.activeVersion === 'function'
  );
}

function describeThrown(value: unknown): string {
  try {
    if (value instanceof Error && SAFE_NAME.test(value.name)) return value.name;
  } catch {
    // a hostile value is described by its type alone
  }
  return typeof value;
}

function sourceUnavailable(source: PolicySource, reason: string): AppError {
  return new AppError(POLICY_SOURCE_UNAVAILABLE, {
    cause: new Error(`policy source "${source.name}" ${reason}`),
  });
}

/**
 * Evaluates a declared policy against the version its source supplies (FIX-PLAT-006). Pure and
 * deterministic given the version, the inputs and the clock: it reads no repository, writes
 * nothing, caches nothing and logs nothing. Each step fails closed before the next:
 *
 * 1. invalid input or dependencies -> `TypeError`, before the source is asked anything;
 * 2. the source throws an `AppError` -> that error unchanged; any other throw ->
 *    `POLICY_SOURCE_UNAVAILABLE`; no active version -> `POLICY_UNRESOLVED`;
 * 3. a value that is not exactly a version of this policy -> `POLICY_SOURCE_UNAVAILABLE`;
 * 4. a governed placeholder among the values -> `POLICY_UNRESOLVED` (never a default);
 * 5. the policy's logic runs on deeply frozen copies; a throw propagates unchanged; a result that
 *    is not a declared outcome with declared reason codes -> `TypeError`;
 * 6. a deeply frozen `PolicyDecisionRecord` is returned, whatever the outcome: a `deny` or
 *    `review` is a decision, and `assertPolicyAllows` turns it into a refusal.
 */
export async function evaluatePolicy<P extends ParameterSpec>(
  input: EvaluatePolicyInput<P>,
  deps: EvaluatePolicyDependencies,
): Promise<PolicyDecisionRecord> {
  if (!isRecord(input)) throw new TypeError('evaluatePolicy: input must be an object');
  if (!isRecord(deps)) throw new TypeError('evaluatePolicy: deps must be an object');
  const definition: unknown = input.policy;
  if (!isPolicyDefinition(definition)) {
    throw new TypeError('evaluatePolicy: input.policy must be a policy declared with definePolicy');
  }
  const subject = readSubject(input.subject);
  if (subject === undefined) {
    throw new TypeError(
      'evaluatePolicy: input.subject must be { type, id } with a lowercase type and a non-blank id within the bounds',
    );
  }
  const scope = snapshot(input.scope, 'scope') as JsonObject;
  const context = snapshot(input.context, 'context');
  const source: unknown = deps.source;
  if (!isSource(source)) {
    throw new TypeError(
      'evaluatePolicy: deps.source must be a PolicySource with a valid name and an activeVersion function',
    );
  }
  const clock = deps.clock ?? (() => new Date());
  if (typeof clock !== 'function')
    throw new TypeError('evaluatePolicy: deps.clock must be a function');
  const at: unknown = clock();
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
    throw new TypeError('evaluatePolicy: deps.clock must return a valid Date');
  }
  const evaluatedAt = new Date(at.getTime());

  let returned: unknown;
  try {
    returned = await source.activeVersion(definition.name, scope, new Date(at.getTime()));
  } catch (thrown) {
    if (isAppError(thrown)) throw thrown;
    throw sourceUnavailable(source, `threw ${describeThrown(thrown)} while resolving a version`);
  }
  if (returned === undefined) {
    throw new AppError(POLICY_UNRESOLVED, {
      cause: new Error(`no active version of policy "${definition.name}"`),
    });
  }
  const reading = readVersion(returned, definition);
  if (reading.kind === 'invalid') {
    throw sourceUnavailable(source, `returned a version that ${reading.reason}`);
  }
  if (reading.kind === 'unresolved') {
    throw new AppError(POLICY_UNRESOLVED, {
      cause: new Error(
        `policy "${definition.name}" version "${reading.version}" awaits ${reading.decisions.join(', ')}`,
      ),
    });
  }

  const result: unknown = definition.evaluate(context, reading.values);
  if (!isRecord(result)) {
    throw new TypeError(`evaluatePolicy: policy "${definition.name}" returned no evaluation`);
  }
  const outcome: unknown = result.outcome;
  const reasons: unknown = result.reasons;
  if (
    !POLICY_OUTCOMES.some((known) => known === outcome) ||
    !Array.isArray(reasons) ||
    reasons.length === 0 ||
    !reasons.every(
      (reason: unknown) => typeof reason === 'string' && definition.reasons.includes(reason),
    )
  ) {
    throw new TypeError(
      `evaluatePolicy: policy "${definition.name}" must return an outcome among ${POLICY_OUTCOMES.join(', ')} and at least one declared reason code`,
    );
  }

  const record: PolicyDecisionRecord = Object.freeze({
    policyName: definition.name,
    policyVersion: reading.version,
    subject,
    inputs: Object.freeze({ scope, context }),
    outcome: outcome as PolicyOutcome,
    reasonCodes: Object.freeze([...new Set(reasons as string[])]),
    evaluatedAt,
  });
  produced.add(record);
  return record;
}

/** True only for a record `evaluatePolicy` produced. */
export function isPolicyDecisionRecord(value: unknown): value is PolicyDecisionRecord {
  return typeof value === 'object' && value !== null && produced.has(value);
}

/**
 * Turns a decision into a refusal where the action must not proceed: `allow` returns the record;
 * `deny` throws `POLICY_BLOCKED`; `review` throws `POLICY_REVIEW_REQUIRED`. The errors carry no
 * details; the reason codes stay on the record for the server side.
 */
export function assertPolicyAllows(record: PolicyDecisionRecord): PolicyDecisionRecord {
  if (!isPolicyDecisionRecord(record)) {
    throw new TypeError('assertPolicyAllows: record must be a decision produced by evaluatePolicy');
  }
  if (record.outcome === 'allow') return record;
  throw new AppError(record.outcome === 'deny' ? POLICY_BLOCKED : POLICY_REVIEW_REQUIRED);
}
