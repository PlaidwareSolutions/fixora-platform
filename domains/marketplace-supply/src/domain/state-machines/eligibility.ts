import type { Credential } from '../aggregates/model.js';
import { isCode, isDate, isRecord, isUuid } from '../value-objects/checks.js';
import type { TechnicianStatus } from '../value-objects/vocabulary.js';

/**
 * The eligibility check of invariants 1 and 3 (FIX-SUP-003 decisions D-5, D-6). Pure: FIX-SUP-002
 * reads the inputs from their owners. Which credentials and skills are required is the policy's
 * (OD-W3-02), so a missing requirement set is a problem, not a pass. Every unknown input is a
 * problem: eligibility ambiguity fails closed (specification section 17).
 */

export const ELIGIBILITY_REASONS = Object.freeze([
  'NO_ACTIVE_REQUIREMENTS',
  'TECHNICIAN_NOT_ACTIVE',
  'CREDENTIAL_NOT_CURRENT',
  'SKILL_MISSING',
  'ELIGIBILITY_BLOCKED',
  'BLOCK_STATE_UNKNOWN',
  'OUTSIDE_SERVICE_AREA',
  'SERVICE_AREA_UNKNOWN',
] as const);
export type EligibilityReason = (typeof ELIGIBILITY_REASONS)[number];

export interface EligibilityRequirements {
  readonly policyName: string;
  readonly policyVersion: number;
  readonly requiredCredentialCodes: readonly string[];
  readonly requiredSkillIds: readonly string[];
}

export interface EligibilityInput {
  /** The technician's and its contractor's credentials, read from the aggregate, not a projection. */
  readonly credentials: readonly Pick<Credential, 'credentialCode' | 'status' | 'expiresAt'>[];
  readonly skillIds: readonly string[];
  /** `null` when no active policy supplies a requirement set. */
  readonly requirements: EligibilityRequirements | null;
  /** Trust & Risk's answer (FIX-RISK-010); `UNKNOWN` until it can be read. */
  readonly blockState: 'CLEAR' | 'BLOCKED' | 'UNKNOWN';
  readonly serviceArea: 'COVERED' | 'NOT_COVERED' | 'UNKNOWN';
  readonly now: Date;
}

/**
 * Invariant 3: the status and the time together. A credential whose expiry has passed counts as
 * expired even while its status still says `VERIFIED`, so a late scan or a stale read cannot keep a
 * technician eligible. No expiry is not current (OD-SUP-003-03).
 */
export function isCredentialCurrent(
  credential: Pick<Credential, 'status' | 'expiresAt'>,
  now: Date,
): boolean {
  if (!isDate(now)) throw new TypeError('isCredentialCurrent: now must be a Date');
  return (
    (credential.status === 'VERIFIED' || credential.status === 'EXPIRING') &&
    credential.expiresAt !== null &&
    credential.expiresAt.getTime() > now.getTime()
  );
}

/**
 * An array whose every element, holes included, passes `test`. `every` and `some` skip a hole
 * (`new Array(1)`), so a list is copied first: `Array.from` turns a hole into `undefined`, which fails.
 */
function isEveryElement(
  list: unknown,
  test: (element: unknown) => boolean,
  minimum: number,
): boolean {
  if (!Array.isArray(list) || list.length < minimum) return false;
  for (const element of Array.from(list as readonly unknown[])) {
    if (!test(element)) return false;
  }
  return true;
}

/**
 * A usable requirement set names its policy and at least one credential. An empty set is not "nothing
 * is required": it is what a mapping fault looks like, so it counts as no requirements (fail closed;
 * a trade with truly no required credential is a question for OD-W3-02).
 */
/**
 * The grammar of `platform/policy` (`POLICY_NAME`, at most 128 characters), which the event contract of
 * `TECHNICIAN_ACTIVATED` also holds: a name outside it must refuse here, at prepare time, never reach
 * the outbox and fail the activation as a server error (FIX-SUP-004 m-3).
 */
const POLICY_NAME = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const isPolicyName = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 128 && POLICY_NAME.test(value);

function isUsableRequirementSet(value: unknown): value is EligibilityRequirements {
  return (
    isRecord(value) &&
    isPolicyName(value.policyName) &&
    typeof value.policyVersion === 'number' &&
    Number.isSafeInteger(value.policyVersion) &&
    value.policyVersion >= 1 &&
    isEveryElement(value.requiredCredentialCodes, isCode, 1) &&
    isEveryElement(value.requiredSkillIds, isUuid, 0)
  );
}

/** Everything that keeps a technician from eligibility, apart from the account status. */
export function eligibilityProblems(input: EligibilityInput): readonly EligibilityReason[] {
  if (!isDate(input.now)) throw new TypeError('eligibilityProblems: now must be a Date');
  const problems = new Set<EligibilityReason>();
  if (input.blockState === 'BLOCKED') problems.add('ELIGIBILITY_BLOCKED');
  else if (input.blockState !== 'CLEAR') problems.add('BLOCK_STATE_UNKNOWN');
  if (input.serviceArea === 'NOT_COVERED') problems.add('OUTSIDE_SERVICE_AREA');
  else if (input.serviceArea !== 'COVERED') problems.add('SERVICE_AREA_UNKNOWN');
  const { requirements } = input;
  if (!isUsableRequirementSet(requirements)) {
    problems.add('NO_ACTIVE_REQUIREMENTS');
  } else {
    const current = new Set(
      input.credentials
        .filter((credential) => isCredentialCurrent(credential, input.now))
        .map((credential) => credential.credentialCode),
    );
    if (requirements.requiredCredentialCodes.some((code) => !current.has(code))) {
      problems.add('CREDENTIAL_NOT_CURRENT');
    }
    if (requirements.requiredSkillIds.some((id) => !input.skillIds.includes(id))) {
      problems.add('SKILL_MISSING');
    }
  }
  return Object.freeze(ELIGIBILITY_REASONS.filter((reason) => problems.has(reason)));
}

export interface EligibilityResult {
  readonly eligible: boolean;
  readonly reasons: readonly EligibilityReason[];
  readonly policyName: string | null;
  readonly policyVersion: number | null;
}

/** The answer for a working technician: the account must be `ACTIVE` as well (invariant 1). */
export function evaluateEligibility(
  status: TechnicianStatus,
  input: EligibilityInput,
): EligibilityResult {
  const problems = new Set<EligibilityReason>(eligibilityProblems(input));
  if (status !== 'ACTIVE') problems.add('TECHNICIAN_NOT_ACTIVE');
  const reasons = ELIGIBILITY_REASONS.filter((reason) => problems.has(reason));
  return Object.freeze({
    eligible: reasons.length === 0,
    reasons: Object.freeze(reasons),
    policyName: input.requirements?.policyName ?? null,
    policyVersion: input.requirements?.policyVersion ?? null,
  });
}
