import { type PolicyDefinition, isPolicyDefinition } from '@fixora/platform-policy';
import { isRecord } from '@fixora/shared-types';

import { type PolicyContextSchema, readPolicyContextSchema } from './policy-context-schema.js';

/**
 * The code-definition intake (ADR-0010 PE-17 and PE-25; FIX-RISK-002 decision D7): the policies
 * declared in code, each with its policy-context schema, as every composition root passes them to
 * Trust & Risk. Each deployable builds the set once at startup with `createDeclaredPolicies`, so a
 * malformed entry stops it from starting; the commands, queries, the `PolicySource` adapter and the
 * facade take the frozen result. A version or an evaluation for a name outside it is
 * `POLICY_NOT_DECLARED`. Wave 1 declares no business policy, so every deployable passes an empty
 * list (OD-0011-1, OD-HOME-006-01).
 */

/** One declared policy as a domain's public contract hands it to a composition root. */
export interface DeclaredPolicyEntry {
  /**
   * The policy, declared with `definePolicy` in the declaring domain's `src/policies/`; typed as an
   * object because a `PolicyDefinition<P>` of a specific parameter set is not assignable to the
   * general one, and checked with `isPolicyDefinition` at intake.
   */
  readonly definition: object;
  /** The policy-context schema: the object committed as `contracts/schemas/policy-context/<name>.schema.json`. */
  readonly contextSchema: unknown;
  /**
   * `true` when every caller passes the trade of the subject, so that a version may be scoped to a
   * trade (ADR-0010 PE-2 as amended 2026-12-28). Absent: a trade scope is refused, because a version
   * nobody asks for would look active and never apply.
   */
  readonly tradeScopes?: true;
  /**
   * The declared parameters whose value no version may hold, although its kind is right (a minimum of
   * zero); empty when every value is allowed. Validating, approving and activating each refuse such a
   * version (ADR-0010 PE-15 as amended 2026-12-29); retiring it stays possible. A value that waits
   * for a decision is not a wrong one. Absent: only the kinds are checked.
   */
  readonly wrongValues?: (values: Readonly<Record<string, unknown>>) => readonly string[];
}

/** A declared policy after intake: its definition and its read context schema. */
export interface DeclaredPolicyRecord {
  readonly definition: PolicyDefinition;
  readonly contextSchema: PolicyContextSchema;
  readonly tradeScopes: boolean;
  readonly wrongValues?: DeclaredPolicyEntry['wrongValues'];
}

/** The frozen set of declared policies. */
export interface DeclaredPolicies {
  /** The declared names, in intake order. */
  readonly names: readonly string[];
  /** Every declared definition, in intake order (the lifecycle's `declared` list). */
  readonly definitions: readonly PolicyDefinition[];
  /** The declared policy of that name, or `undefined`. */
  get(name: string): DeclaredPolicyRecord | undefined;
  has(name: string): boolean;
}

const intakes = new WeakSet<object>();

/**
 * Checks the declared entries and returns them frozen, or throws a `TypeError` naming the entry by
 * position and the rule: the list must be an array; each entry `{ definition, contextSchema }`;
 * `wrongValues`, when given, a function; each definition one `definePolicy` returned (`isPolicyDefinition`); the names distinct; each
 * context schema of the allowed PE-25 shape (`readPolicyContextSchema`, whose faults are listed).
 */
export function createDeclaredPolicies(entries: readonly DeclaredPolicyEntry[]): DeclaredPolicies {
  const owner = 'createDeclaredPolicies';
  if (!Array.isArray(entries)) throw new TypeError(`${owner}: entries must be an array`);
  const byName = new Map<string, DeclaredPolicyRecord>();
  entries.forEach((entry: unknown, index) => {
    const position = `entry ${String(index + 1)}`;
    if (!isRecord(entry)) {
      throw new TypeError(`${owner}: ${position} must be { definition, contextSchema }`);
    }
    const definition: unknown = entry.definition;
    if (!isPolicyDefinition(definition)) {
      throw new TypeError(`${owner}: ${position} definition must be declared with definePolicy`);
    }
    if (byName.has(definition.name)) {
      throw new TypeError(`${owner}: ${position} declares the policy "${definition.name}" again`);
    }
    const { wrongValues } = entry;
    if (wrongValues !== undefined && typeof wrongValues !== 'function') {
      throw new TypeError(`${owner}: ${position} wrongValues must be a function`);
    }
    let contextSchema: PolicyContextSchema;
    try {
      contextSchema = readPolicyContextSchema(entry.contextSchema);
    } catch (error) {
      throw new TypeError(
        `${owner}: ${position} ("${definition.name}") has a context schema outside the ADR-0010 PE-25 subset`,
        { cause: error },
      );
    }
    byName.set(
      definition.name,
      Object.freeze({
        definition,
        contextSchema,
        tradeScopes: entry.tradeScopes === true,
        ...(wrongValues === undefined
          ? {}
          : { wrongValues: wrongValues as NonNullable<DeclaredPolicyEntry['wrongValues']> }),
      }),
    );
  });
  const records = [...byName.values()];
  const declared: DeclaredPolicies = Object.freeze({
    names: Object.freeze(records.map((record) => record.definition.name)),
    definitions: Object.freeze(records.map((record) => record.definition)),
    get: (name: string) => byName.get(name),
    has: (name: string) => byName.has(name),
  });
  intakes.add(declared);
  return declared;
}

/** True for a set `createDeclaredPolicies` returned. */
export function isDeclaredPolicies(value: unknown): value is DeclaredPolicies {
  return typeof value === 'object' && value !== null && intakes.has(value);
}
