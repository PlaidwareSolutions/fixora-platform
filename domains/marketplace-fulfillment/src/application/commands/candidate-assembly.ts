import type {
  CandidateAssessment,
  CandidatePoolPort,
  PoolRequest,
} from '../ports/candidate-pool.js';
import type {
  BlockState,
  EligibilitySourcesPort,
  MatchingArea,
  RequirementSet,
  ServiceAreaAnswer,
  TechnicianMatchingFacts,
} from '../ports/eligibility-sources.js';
import type { EligibilityBlock } from '../../domain/state-machines/eligibility.js';

/**
 * The ONE assembly of cross-domain eligibility for Fulfillment (FIX-FUL-009 decision D-1 and review
 * M3; FIX-FUL-002 Part A and the lead ruling of 2026-11-10 on assumption 1). Both deployables compose
 * it: `fixora-api` for the staff-driven commands and the technician's accept, `fixora-worker` for the
 * matching jobs, each through the shared composition module (ADR-0011 S2, P1, P2). It decides only
 * ORDER and FAIL-CLOSED READING: the technician's facts with Supply's coverage answer, then Trust &
 * Risk's requirement set and block state, Home Intelligence's confirmation of a region match, then
 * Supply's own eligibility rule over those inputs; the finding is stamped at compute time, after every
 * read. The rules themselves are their owners': Supply's coverage and eligibility, Trust & Risk's sets
 * and blocks. Fulfillment owns one table, Supply's reason codes onto its blocks, and its own
 * `TRADE` (a skill of the request's trade), `AVAILABILITY` (some window declared) and `OWN_HOUSEHOLD`
 * (no party to the job) blocks.
 */

/**
 * Supply's eligibility reasons onto the blocks of invariant 4: the one place Fulfillment names
 * them. `apps/api/src/composition/fulfillment.test.ts` holds it equal to Supply's `ELIGIBILITY_REASONS`
 * (every Supply reason mapped); a reason not in the table is a `POLICY` refusal, never a pass.
 */
export const ELIGIBILITY_REASON_BLOCKS: Readonly<Record<string, EligibilityBlock>> = Object.freeze({
  NO_ACTIVE_REQUIREMENTS: 'POLICY',
  TECHNICIAN_NOT_ACTIVE: 'POLICY',
  CREDENTIAL_NOT_CURRENT: 'CREDENTIAL',
  SKILL_MISSING: 'TRADE',
  ELIGIBILITY_BLOCKED: 'POLICY',
  BLOCK_STATE_UNKNOWN: 'POLICY',
  OUTSIDE_SERVICE_AREA: 'ZONE',
  SERVICE_AREA_UNKNOWN: 'ZONE',
});

/** The block of one Supply reason; an unknown reason is a refusal (POLICY), never ignored. */
export function blockOfReason(reason: string): EligibilityBlock {
  return (
    (Object.hasOwn(ELIGIBILITY_REASON_BLOCKS, reason)
      ? ELIGIBILITY_REASON_BLOCKS[reason]
      : undefined) ?? 'POLICY'
  );
}

export interface CandidatePoolOptions {
  readonly clock?: () => Date;
  /** Upper bound on the candidate list (input hygiene, not a business value). */
  readonly listLimit: number;
}

/** A source that could not be read, in the matching job's mode (second review item 2). */
class SourceUnavailable extends Error {
  constructor(source: string) {
    super(`eligibility source unavailable: ${source}`);
    this.name = 'SourceUnavailable';
  }
}

async function requirementSetOf(
  sources: EligibilitySourcesPort,
  technicianId: string,
  strict: boolean,
): Promise<RequirementSet | null> {
  try {
    return (await sources.requirementSet(technicianId)) ?? null;
  } catch {
    if (strict) throw new SourceUnavailable('requirement set');
    return null;
  }
}

async function blockStateOf(
  sources: EligibilitySourcesPort,
  facts: TechnicianMatchingFacts,
  strict: boolean,
): Promise<BlockState> {
  let state: string;
  try {
    state = await sources.blockState(facts.technicianId, facts.contractorId);
  } catch {
    state = 'UNKNOWN';
  }
  if (state === 'CLEAR' || state === 'BLOCKED') return state;
  // the block reader answers UNKNOWN for a source it could not read
  if (strict) throw new SourceUnavailable('block state');
  return 'UNKNOWN';
}

/** Supply's coverage answer, a region match confirmed by Home Intelligence; anything else is unknown. */
async function serviceAreaOf(
  sources: EligibilitySourcesPort,
  request: PoolRequest,
  facts: TechnicianMatchingFacts,
): Promise<ServiceAreaAnswer> {
  if (facts.coverage === 'POSTAL_CODE') return 'COVERED';
  if (facts.coverage === 'NONE') return 'NOT_COVERED';
  if (facts.coverage !== 'SERVICE_REGION' || request.serviceRegionId === null) return 'UNKNOWN';
  try {
    return (await sources.regionKnown(request.serviceRegionId)) ? 'COVERED' : 'UNKNOWN';
  } catch {
    if (request.rejectUnavailable === true) throw new SourceUnavailable('service region');
    return 'UNKNOWN';
  }
}

/** Whether the technician is a party to the job could not be read: never a pass, and never "not eligible". */
export class IndependenceUnavailable extends Error {
  constructor() {
    super('eligibility source unavailable: independence');
    this.name = 'IndependenceUnavailable';
  }
}

/**
 * The same meaning of "independent of the job" as OD-SVC-003-04: `false` for the person who asked for
 * the job and for an owner or member of the household of its home. A row without a user is nobody's. A
 * failed or malformed read rejects in every mode: it says nothing about the technician.
 */
async function independentOfJob(
  sources: EligibilitySourcesPort,
  request: PoolRequest,
  userId: string | null,
): Promise<boolean> {
  let properties: unknown;
  try {
    if (userId !== null && typeof userId !== 'string') throw new TypeError('userId');
    if (userId === null) return true;
    if (userId === request.requesterUserId) return false;
    properties = await sources.propertyIdsOfUser(userId);
  } catch {
    throw new IndependenceUnavailable();
  }
  if (!Array.isArray(properties)) throw new IndependenceUnavailable();
  return !properties.includes(request.propertyId);
}

/** The candidate pool over the eligibility sources: the single assembly both deployables compose. */
export function createCandidatePool(
  sources: EligibilitySourcesPort,
  options: CandidatePoolOptions,
): CandidatePoolPort {
  const clock = options.clock ?? (() => new Date());
  if (!Number.isSafeInteger(options.listLimit) || options.listLimit < 1) {
    throw new TypeError('createCandidatePool: listLimit must be a positive integer');
  }

  async function assessWith(
    request: PoolRequest,
    technicianId: string,
    trade: { readonly tradeId: string; readonly skillIds: readonly string[] },
  ): Promise<CandidateAssessment | null> {
    const area: MatchingArea = {
      tradeId: trade.tradeId,
      serviceRegionId: request.serviceRegionId,
      postalCode: request.postalCode,
    };
    // a rejection of Supply's own reads propagates: the command reads it as "undetermined" (S6)
    const facts = await sources.technicianFacts(technicianId, area);
    if (facts === null) return null;
    const strict = request.rejectUnavailable === true;
    const requirements = await requirementSetOf(sources, technicianId, strict);
    const blockState = await blockStateOf(sources, facts, strict);
    const serviceArea = await serviceAreaOf(sources, request, facts);
    const evaluated = await sources.evaluate(technicianId, {
      requirements,
      blockState,
      serviceArea,
      now: clock(),
    });
    if (evaluated === null) return null;
    const blocks = new Set<EligibilityBlock>(evaluated.reasons.map(blockOfReason));
    if (!facts.skillIds.some((id) => trade.skillIds.includes(id))) blocks.add('TRADE');
    if (facts.availability.length === 0) blocks.add('AVAILABILITY');
    // asked last and only of a technician who is eligible otherwise: one read fewer for everybody else
    if (
      blocks.size === 0 &&
      request.availabilityOnly !== true &&
      !(await independentOfJob(sources, request, facts.userId))
    ) {
      blocks.add('OWN_HOUSEHOLD');
    }
    const outcome =
      blocks.size > 0
        ? ('INELIGIBLE' as const)
        : request.availabilityOnly === true
          ? ('UNDETERMINED' as const)
          : ('ELIGIBLE' as const);
    return Object.freeze({
      finding: Object.freeze({
        technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome,
        blocks: Object.freeze([...blocks]),
        // stamped at compute time, after every read above (the freshness policy measures from here)
        evaluatedAt: clock(),
      }),
      availability: facts.availability,
    });
  }

  return Object.freeze({
    async assess(request: PoolRequest) {
      const candidates = await sources.tradeCandidates(request.tradeCode, options.listLimit);
      if (candidates === null) return Object.freeze([]);
      const trade = { tradeId: candidates.tradeId, skillIds: candidates.skillIds };
      const assessed: CandidateAssessment[] = [];
      for (const technicianId of candidates.technicianIds) {
        const one = await assessWith(request, technicianId, trade);
        if (one !== null) assessed.push(one);
      }
      return Object.freeze(assessed);
    },
    // live at the decision: the technician's rows are read again now, never taken from the admission
    async assessOne(request: PoolRequest, technicianId: string) {
      const candidates = await sources.tradeCandidates(request.tradeCode, 1);
      if (candidates === null) return null;
      return assessWith(request, technicianId, {
        tradeId: candidates.tradeId,
        skillIds: candidates.skillIds,
      });
    },
  });
}
