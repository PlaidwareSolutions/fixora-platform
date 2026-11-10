import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED } from '@fixora/platform-policy';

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
  const values: Record<string, Value> = {};
  for (const [name, value] of Object.entries(version.conditions)) {
    if (typeof value === 'object' && !Array.isArray(value)) return refuse(); // a placeholder
    values[name] = value as Value;
  }
  return Object.freeze({
    policyName: request.policyName,
    policyVersion: request.policyVersion,
    values: Object.freeze(values),
  });
}
