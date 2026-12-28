import type { EligibilityFinding } from '../../domain/state-machines/eligibility.js';

/**
 * The candidate-pool port (FIX-FUL-002 plan section 8; lead ruling 2026-11-10 on assumption 1).
 * Fulfillment declares what it needs in its own vocabulary. Since FIX-FUL-009 (decision D-1) the ONE
 * assembly behind it is Fulfillment's own `createCandidatePool` (`application/commands/
 * candidate-assembly.ts`), over the eligibility sources each deployable's composition forwards to
 * Supply's pure eligibility check and data read, Trust & Risk's block state and requirement set and
 * Home Intelligence's coverage, each at depth 1 (ADR-0011 S2, S4, P2); it stamps `evaluatedAt` itself
 * at compute time. No domain facade composes another domain's answer for Fulfillment (mechanical
 * guard: `ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY`).
 *
 * Every answer is "unknown" unless proven: a rejection, a timeout, a missing technician, a finding
 * for another request or an `UNDETERMINED` outcome is read as not eligible (ADR-0011 S6). The list
 * source is a superset source: the per-technician finding is the hard filter, so a stale list can
 * only add names the finding then refuses.
 */
export interface PoolRequest {
  readonly serviceRequestId: string;
  readonly tradeCode: string;
  readonly serviceRegionId: string | null;
  readonly postalCode: string | null;
  /** Who asked for the job and the home it is for: a party to the job is never its technician. */
  readonly requesterUserId: string;
  readonly propertyId: string;
  /**
   * FIX-FUL-009 second review item 2: the matching job's mode. A source that could not be READ (Trust &
   * Risk's requirement set or block state, Home Intelligence's region check) makes the assessment
   * REJECT, so the job's step rolls back and retries; absent or false, it is read as "not eligible"
   * (`POLICY` or `ZONE`), as before. Never, in either mode, is an unreadable source a pass.
   */
  readonly rejectUnavailable?: boolean;
  /**
   * The caller reads only the technician's availability (moving a visit that is already agreed): whether
   * they are a party to the job is not asked, and a finding that would be `ELIGIBLE` without that answer
   * is `UNDETERMINED`, so it can never pass as one.
   */
  readonly availabilityOnly?: boolean;
}

export interface TimeSpan {
  readonly startsAt: Date;
  readonly endsAt: Date;
}

/** One technician's finding (bound to the request and the compute time) and own availability. */
export interface CandidateAssessment {
  readonly finding: EligibilityFinding;
  /** The windows the technician set (OD-W4-11 A). None: nobody is available (placeholder). */
  readonly availability: readonly TimeSpan[];
}

export interface CandidatePoolPort {
  /** Every technician Supply lists for the trade and area, assessed now. */
  assess(request: PoolRequest): Promise<readonly CandidateAssessment[]>;
  /** One named technician, assessed now; `null` when unknown to the source. */
  assessOne(request: PoolRequest, technicianId: string): Promise<CandidateAssessment | null>;
}

/** The fail-closed composition until an adapter exists: every call rejects (S6). */
export const UNAVAILABLE_CANDIDATE_POOL: CandidatePoolPort = Object.freeze({
  assess: () => Promise.reject(new Error('no candidate pool is composed')),
  assessOne: () => Promise.reject(new Error('no candidate pool is composed')),
});
