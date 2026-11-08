import type { EligibilityRequirements } from '../../domain/state-machines/eligibility.js';

/**
 * The ports of the eligibility inputs (FIX-SUP-002 decisions D2 and D7). Each answers "unknown" in
 * the shape the pure check already treats as a problem; a rejection is read the same way. None
 * returns a pass by default.
 */

export interface TechnicianRef {
  readonly technicianId: string;
  readonly contractorId: string;
}

/**
 * The credentials and skills the active requirement set demands (OD-W3-02). `null` when no policy
 * supplies one. The production adapter answers `null` until FIX-RISK-013 defines how a requirement
 * set is read, so nobody is eligible and nobody activates (the sequence's stated behaviour).
 */
export interface EligibilityRequirementsPort {
  requirementsFor(subject: TechnicianRef): Promise<EligibilityRequirements | null>;
}

/** Trust & Risk's eligibility block state (FIX-RISK-010). `UNKNOWN` until that feed exists. */
export interface EligibilityBlockPort {
  blockStateOf(subject: TechnicianRef): Promise<'CLEAR' | 'BLOCKED' | 'UNKNOWN'>;
}

/**
 * Whether the zones cover a service region Home Intelligence knows (FIX-HOME-006 geography). Given
 * the region ids of the technician's and the contractor's zones: `COVERED` when one is known,
 * `NOT_COVERED` when there are regions and none is known, `UNKNOWN` otherwise (no region, or the
 * read failed). A ZIP-only zone cannot be resolved here and counts as unknown.
 */
export interface ServiceAreaPort {
  coverageOf(regionIds: readonly string[]): Promise<'COVERED' | 'NOT_COVERED' | 'UNKNOWN'>;
}
