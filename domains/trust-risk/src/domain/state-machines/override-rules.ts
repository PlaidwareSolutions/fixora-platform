import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  OVERRIDE_CONTRACTOR_PERSON_REFUSED,
  OVERRIDE_ELIGIBILITY_CHECK_FAILED,
  OVERRIDE_NEW_ONBOARDING_REQUIRED,
  OVERRIDE_REINSTATEMENT_STATE_INVALID,
  OVERRIDE_SCOPE_UNKNOWN,
} from '../errors/risk-errors.js';
import { isUuid } from '../value-objects/identifiers.js';

/**
 * The pure rules of a manual override (FIX-RISK-012 decisions D-7 and D-8). Everything they read is
 * an input: the route reads the caller's organizations and the subject's contractor and user (ADR-0011
 * S4) and the reinstatement's facts, and passes them in. Nothing here names a role, so every rule
 * holds under every answer to OD-W3-07, and nothing reads a database.
 */

/** The subject types an override names (the block subjects of FIX-RISK-010). */
export type OverrideSubjectType = 'technician' | 'contractor';

/**
 * What the route established, server-side, about who is acting for whom. `actorContractorIds` is
 * `null` when the caller's memberships could not be read; `subjectUserId` is the technician's own
 * user when the subject is a technician with a user, else `null`.
 */
export interface OverrideScope {
  readonly subject: { readonly type: OverrideSubjectType; readonly id: string };
  /** The contractor concerned: the subject itself for a contractor, the technician's contractor otherwise. */
  readonly contractorId: string;
  readonly actorContractorIds: readonly string[] | null;
  readonly subjectUserId: string | null;
  /**
   * Whether the actor is a technician of the contractor concerned (Supply's `isTechnicianOf`, the G-3
   * colleague test): a technician is a Supply row, not necessarily an Identity member (SEC-1). `null`
   * or missing means it could not be read.
   */
  readonly actorIsTechnicianOfContractor: boolean;
}

function scopeUnknown(reason: string): AppError {
  return new AppError(OVERRIDE_SCOPE_UNKNOWN, { details: { reason } });
}

/**
 * Invariant 4, never a contractor for themselves (acceptance criterion 3). Throws
 * `OVERRIDE_SCOPE_UNKNOWN` unless the scope is well formed, complete and for `expected`; then
 * `OVERRIDE_CONTRACTOR_PERSON_REFUSED` when the actor belongs to the contractor concerned (whatever
 * their role) or is the technician concerned. A scope that cannot be shown fails closed.
 */
export function requireIndependentOverrider(
  actorId: string,
  scope: unknown,
  expected: { readonly type: string; readonly id: string },
): OverrideScope {
  if (!isRecord(scope)) throw scopeUnknown('missing');
  const subject = scope.subject;
  if (
    !isRecord(subject) ||
    (subject.type !== 'technician' && subject.type !== 'contractor') ||
    !isUuid(subject.id) ||
    subject.type !== expected.type ||
    subject.id.toLowerCase() !== expected.id.toLowerCase()
  ) {
    throw scopeUnknown('subject');
  }
  if (!isUuid(scope.contractorId)) throw scopeUnknown('contractor');
  const actorContractorIds = scope.actorContractorIds;
  if (!Array.isArray(actorContractorIds) || !actorContractorIds.every(isUuid)) {
    throw scopeUnknown('actor-scope');
  }
  const subjectUserId = scope.subjectUserId;
  if (subjectUserId !== null && !isUuid(subjectUserId)) throw scopeUnknown('subject-user');
  if (typeof scope.actorIsTechnicianOfContractor !== 'boolean')
    throw scopeUnknown('actor-technician');
  const contractorId = scope.contractorId.toLowerCase();
  if (subject.type === 'contractor' && subject.id.toLowerCase() !== contractorId) {
    throw scopeUnknown('contractor');
  }
  if (
    scope.actorIsTechnicianOfContractor ||
    actorContractorIds.some((id) => id.toLowerCase() === contractorId) ||
    (subjectUserId !== null && subjectUserId.toLowerCase() === actorId.toLowerCase())
  ) {
    throw new AppError(OVERRIDE_CONTRACTOR_PERSON_REFUSED);
  }
  return Object.freeze({
    subject: Object.freeze({
      type: subject.type,
      id: subject.id.toLowerCase(),
    }),
    contractorId,
    actorContractorIds: Object.freeze(actorContractorIds.map((id) => id.toLowerCase())),
    subjectUserId: subjectUserId === null ? null : subjectUserId.toLowerCase(),
    actorIsTechnicianOfContractor: scope.actorIsTechnicianOfContractor,
  });
}

/** The one verdict that lets a reinstatement through ("after the same eligibility check"). */
export const ELIGIBILITY_CHECK_PASSED = 'ELIGIBLE';

const STATUS_TOKEN = /^[A-Z][A-Z_]{0,31}$/;

/** The technician statuses OD-SUP-003-02 says start a new onboarding instead of returning. */
export const NEW_ONBOARDING_STATUSES = Object.freeze(['INACTIVE', 'REJECTED'] as const);

/** The facts of a reinstatement, as the server-side caller read them from Supply (D-8). */
export interface ReinstatementFacts {
  readonly technicianStatus: 'SUSPENDED';
  readonly eligibilityCheck: typeof ELIGIBILITY_CHECK_PASSED;
}

/**
 * OD-SUP-003-02 (lead-adopted 2026-11-07): a suspended technician returns through a person with a
 * recorded reason, after the same eligibility check; an inactive or rejected one starts a new
 * onboarding. Fails closed: a missing or unreadable status is not suspended, and any verdict but the
 * literal `ELIGIBLE` (including an unknown one) is a failed check. The status is judged first, so a
 * rejected technician is told to start again rather than that a check failed.
 */
export function requireReinstatable(facts: unknown): ReinstatementFacts {
  const status = isRecord(facts) ? facts.technicianStatus : undefined;
  if (status === 'SUSPENDED') {
    if (
      facts !== undefined &&
      isRecord(facts) &&
      facts.eligibilityCheck === ELIGIBILITY_CHECK_PASSED
    ) {
      return Object.freeze({
        technicianStatus: 'SUSPENDED',
        eligibilityCheck: ELIGIBILITY_CHECK_PASSED,
      });
    }
    throw new AppError(OVERRIDE_ELIGIBILITY_CHECK_FAILED);
  }
  if (
    typeof status === 'string' &&
    (NEW_ONBOARDING_STATUSES as readonly string[]).includes(status)
  ) {
    throw new AppError(OVERRIDE_NEW_ONBOARDING_REQUIRED, {
      details: { technician_status: status },
    });
  }
  throw new AppError(OVERRIDE_REINSTATEMENT_STATE_INVALID, {
    details: {
      technician_status:
        typeof status === 'string' && STATUS_TOKEN.test(status) ? status : 'UNKNOWN',
    },
  });
}
