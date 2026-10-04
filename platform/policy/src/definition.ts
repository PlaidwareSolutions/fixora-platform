import type { JsonValue } from '@fixora/shared-types';
import { isRecord } from '@fixora/shared-types';

/**
 * The closed outcome set of a policy evaluation (FIX-PLAT-006 D-4): the action may proceed, it is
 * blocked, or it routes to human review ("Ambiguity routes to human review", Trust & Risk
 * specification section 17). Conditional outcomes are deferred until a concrete policy needs them.
 */
export const POLICY_OUTCOMES = Object.freeze(['allow', 'deny', 'review'] as const);
export type PolicyOutcome = (typeof POLICY_OUTCOMES)[number];

/** The kinds a policy parameter may take. Every threshold is a parameter, never a code constant. */
export const PARAMETER_KINDS = Object.freeze([
  'number',
  'integer',
  'boolean',
  'string',
  'string-list',
] as const);
export type ParameterKind = (typeof PARAMETER_KINDS)[number];

/** The TypeScript value of each parameter kind, as evaluation receives it. */
export interface ParameterKindValue {
  readonly number: number;
  readonly integer: number;
  readonly boolean: boolean;
  readonly string: string;
  readonly 'string-list': readonly string[];
}

export type ParameterSpec = Readonly<Record<string, ParameterKind>>;
export type ParameterValues<P extends ParameterSpec> = {
  readonly [K in keyof P]: ParameterKindValue[P[K]];
};

/** What a policy's logic returns: an outcome and at least one of its declared reason codes. */
export interface PolicyEvaluation {
  readonly outcome: PolicyOutcome;
  readonly reasons: readonly string[];
}

export interface PolicyDefinitionInput<P extends ParameterSpec = ParameterSpec> {
  /** Lowercase dotted segments, at least two, for example `fixture.sample-limit`. */
  readonly name: string;
  /** The owning requirement or domain label. */
  readonly owner: string;
  readonly description: string;
  /** The values every version must supply, by name and kind. */
  readonly parameters: P;
  /** The closed set of reason codes the policy may return: its machine-readable rationale. */
  readonly reasons: readonly string[];
  /**
   * The policy's logic: a pure function of the context snapshot and the version's values. It must
   * read nothing else, hold no threshold of its own and return a declared outcome and reasons.
   */
  readonly evaluate: (context: JsonValue, values: ParameterValues<P>) => PolicyEvaluation;
}

/** A declared, frozen policy: the input `definePolicy` validated and copied. */
export type PolicyDefinition<P extends ParameterSpec = ParameterSpec> = PolicyDefinitionInput<P>;

/** Implementation safety bounds, not policy. */
export const MAX_POLICY_NAME_LENGTH = 128;
const MAX_OWNER_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 512;
const MAX_REASON_LENGTH = 64;
const MAX_PARAMETER_NAME_LENGTH = 64;

const POLICY_NAME = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const REASON_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
const PARAMETER_NAME = /^[a-z][a-zA-Z0-9_]*$/;
const CONTROL_CHARACTER = /\p{Cc}/u;

const declared = new WeakSet<object>();

export function isPolicyName(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_POLICY_NAME_LENGTH && POLICY_NAME.test(value)
  );
}

function isBoundedText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= max &&
    !CONTROL_CHARACTER.test(value)
  );
}

function isParameterKind(value: unknown): value is ParameterKind {
  return PARAMETER_KINDS.some((kind) => kind === value);
}

/**
 * Declares a policy once, in the package of the domain or requirement that owns it (FIX-PLAT-006).
 * The logic is code; every value it compares against is a version parameter supplied by the
 * `PolicySource`, so no threshold is ever a constant here (Architecture Constitution section
 * 13.5). A mistaken declaration fails at module load with a `TypeError` naming the rule broken.
 */
export function definePolicy<P extends ParameterSpec>(
  input: PolicyDefinitionInput<P>,
): PolicyDefinition<P> {
  if (!isRecord(input)) throw new TypeError('definePolicy: input must be an object');
  if (!isPolicyName(input.name)) {
    throw new TypeError(
      `definePolicy: name must be lowercase dotted segments, at least two, of at most ${String(MAX_POLICY_NAME_LENGTH)} characters`,
    );
  }
  if (!isBoundedText(input.owner, MAX_OWNER_LENGTH)) {
    throw new TypeError('definePolicy: owner must be non-blank text of at most 64 characters');
  }
  if (!isBoundedText(input.description, MAX_DESCRIPTION_LENGTH)) {
    throw new TypeError(
      'definePolicy: description must be non-blank text of at most 512 characters',
    );
  }
  const parameters: unknown = input.parameters;
  if (!isRecord(parameters)) throw new TypeError('definePolicy: parameters must be an object');
  const parameterCopy: Record<string, ParameterKind> = {};
  for (const [name, kind] of Object.entries(parameters)) {
    if (
      name.length > MAX_PARAMETER_NAME_LENGTH ||
      !PARAMETER_NAME.test(name) ||
      !isParameterKind(kind)
    ) {
      throw new TypeError(
        `definePolicy: parameter "${name.slice(0, MAX_PARAMETER_NAME_LENGTH)}" must be a camel-case name with a kind among ${PARAMETER_KINDS.join(', ')}`,
      );
    }
    parameterCopy[name] = kind;
  }
  const reasons: unknown = input.reasons;
  if (
    !Array.isArray(reasons) ||
    reasons.length === 0 ||
    !reasons.every(
      (reason: unknown) =>
        typeof reason === 'string' &&
        reason.length <= MAX_REASON_LENGTH &&
        REASON_CODE.test(reason),
    ) ||
    new Set(reasons).size !== reasons.length
  ) {
    throw new TypeError(
      'definePolicy: reasons must be a non-empty list of distinct upper-snake-case reason codes',
    );
  }
  if (typeof input.evaluate !== 'function') {
    throw new TypeError('definePolicy: evaluate must be a function');
  }
  const definition: PolicyDefinition<P> = Object.freeze({
    name: input.name,
    owner: input.owner,
    description: input.description,
    parameters: Object.freeze(parameterCopy) as P,
    reasons: Object.freeze([...(reasons as string[])]),
    evaluate: input.evaluate,
  });
  declared.add(definition);
  return definition;
}

/** True only for a definition `definePolicy` produced. */
export function isPolicyDefinition(value: unknown): value is PolicyDefinition {
  return typeof value === 'object' && value !== null && declared.has(value);
}
