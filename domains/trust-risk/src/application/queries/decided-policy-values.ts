import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED } from '@fixora/platform-policy';

import { inForce } from '../../domain/state-machines/policy-resolution.js';
import { PolicyScope } from '../../domain/value-objects/policy-scope.js';
import { policyDefinitionRepository } from '../../infrastructure/repositories/policy-definition-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';

/**
 * `readDecidedPolicyValues` (FIX-FUL-002 Part A; lead ruling 2026-11-10, the isTechnicianOfContractor
 * facade precedent): the parameter values of the exact version a recorded policy decision named, for
 * a policy on the caller's allowlist. Read only. Fails closed with `POLICY_UNRESOLVED`: a policy not
 * on the list, a label that names no version, a version that was never active (only `ACTIVE` and
 * `RETIRED` versions can have been decided), or any value that is still a governed placeholder.
 * A version's content is fixed once it leaves `DRAFT` (ADR-0010 PE-13), so the values returned are
 * the ones the decision was made with.
 */
type Value = number | boolean | string | readonly string[];

export async function readDecidedPolicyValues(
  tx: Transaction,
  request: { readonly policyName: string; readonly policyVersion: string },
  allowlist: readonly string[],
): Promise<{
  readonly policyName: string;
  readonly policyVersion: string;
  readonly values: Readonly<Record<string, Value>>;
}> {
  const refuse = (): never => {
    throw new AppError(POLICY_UNRESOLVED);
  };
  const candidate = request as Partial<typeof request> | null;
  if (
    typeof candidate?.policyName !== 'string' ||
    typeof candidate.policyVersion !== 'string' ||
    !allowlist.includes(candidate.policyName)
  ) {
    return refuse();
  }
  const version = await policyVersionReadRepository.findByLabel(
    tx,
    request.policyName,
    request.policyVersion,
  );
  if (
    version?.label !== request.policyVersion ||
    (version.state !== 'ACTIVE' && version.state !== 'RETIRED')
  ) {
    return refuse();
  }
  return Object.freeze({
    policyName: request.policyName,
    policyVersion: request.policyVersion,
    values: decidedValues(version.conditions) ?? refuse(),
  });
}

/** The values, or `undefined` while one of them is still a governed placeholder. */
function decidedValues(
  conditions: Readonly<Record<string, unknown>>,
): Readonly<Record<string, Value>> | undefined {
  const values: Record<string, Value> = {};
  for (const [name, value] of Object.entries(conditions)) {
    if (typeof value === 'object' && !Array.isArray(value)) return undefined;
    values[name] = value as Value;
  }
  return Object.freeze(values);
}

/**
 * `listActivePolicyValues` (G-SVC-006-1): every version of an allowlisted policy in force at `at`,
 * whatever its area, by version number; `values` is `null` while one of them waits for a decision. For
 * a caller that must know whether a version exists at all, never to choose one: that is
 * `EvaluatePolicy` (ADR-0010 PE-22). An unlisted policy is `POLICY_UNRESOLVED`.
 */
export async function listActivePolicyValues(
  tx: Transaction,
  request: { readonly policyName: string },
  at: Date,
  allowlist: readonly string[],
): Promise<
  readonly {
    readonly policyVersion: string;
    readonly values: Readonly<Record<string, Value>> | null;
    /** How far the scope is narrowed: levels of geography (0 to 4), and whether to one trade. */
    readonly scope: { readonly levels: number; readonly trade: boolean };
  }[]
> {
  if (!allowlist.includes(request.policyName)) throw new AppError(POLICY_UNRESOLVED);
  const definition = await policyDefinitionRepository.findByName(tx, request.policyName);
  if (definition === undefined) return Object.freeze([]);
  const versions = await policyVersionReadRepository.listByPolicyAndState(tx, definition.id, [
    'ACTIVE',
  ]);
  return Object.freeze(
    versions
      .filter((version) => inForce(version, at.getTime()))
      .map((version) =>
        Object.freeze({
          policyVersion: version.label,
          values: decidedValues(version.conditions) ?? null,
          scope: Object.freeze({
            levels: PolicyScope.geographyPath(version.scope).length,
            trade: version.scope.trade !== undefined,
          }),
        }),
      ),
  );
}
