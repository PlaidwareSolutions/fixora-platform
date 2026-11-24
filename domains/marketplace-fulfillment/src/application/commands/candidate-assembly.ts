import type {
  CandidateAssessment,
  CandidatePoolPort,
  PoolRequest,
} from '../ports/candidate-pool.js';
import type {
  BlockState,
  EligibilityRuleReason,
  EligibilitySourcesPort,
  RequirementSet,
  ServiceAreaAnswer,
  TechnicianFacts,
} from '../ports/eligibility-sources.js';
import type { EligibilityBlock } from '../../domain/state-machines/eligibility.js';

/**
 * The ONE assembly of cross-domain eligibility for Fulfillment (FIX-FUL-009 decision D-1, moved here
 * from `apps/api/src/composition/fulfillment.ts`; FIX-FUL-002 Part A and the lead ruling of 2026-11-10
 * on assumption 1). Both deployables compose it: `fixora-api` for the staff-driven commands and the
 * technician's accept, `fixora-worker` for the matching jobs, each over its own forwarding of the
 * eligibility sources (ADR-0011 S2, P1, P2). It reads Marketplace Supply's plain facts, Trust & Risk's
 * requirement set and block state, and the request's own area, evaluates Supply's pure rule over inputs
 * it built itself, and stamps `evaluatedAt` at compute time, after every read. Every unknown is a
 * refusal: an unreadable block state, an absent requirement set, a zone that does not match, a region
 * Home Intelligence cannot confirm. Nothing here decides who is eligible beyond mapping the rule's
 * reasons onto the blocks of invariant 4.
 */

/** Supply's reasons onto the six blocks of invariant 4; no reason maps to nothing. */
const BLOCK_OF: Readonly<Record<EligibilityRuleReason, EligibilityBlock>> = Object.freeze({
  NO_ACTIVE_REQUIREMENTS: 'POLICY',
  TECHNICIAN_NOT_ACTIVE: 'POLICY',
  CREDENTIAL_NOT_CURRENT: 'CREDENTIAL',
  SKILL_MISSING: 'TRADE',
  ELIGIBILITY_BLOCKED: 'POLICY',
  BLOCK_STATE_UNKNOWN: 'POLICY',
  OUTSIDE_SERVICE_AREA: 'ZONE',
  SERVICE_AREA_UNKNOWN: 'ZONE',
});

/** A reason outside the vocabulary is a refusal too (POLICY), never ignored. */
const blockOf = (reason: string): EligibilityBlock =>
  Object.hasOwn(BLOCK_OF, reason) ? BLOCK_OF[reason as EligibilityRuleReason] : 'POLICY';

export interface CandidatePoolOptions {
  readonly clock?: () => Date;
  /** Upper bound on the candidate list (input hygiene, not a business value). */
  readonly listLimit: number;
}

interface TradeSkills {
  readonly tradeId: string;
  readonly skillIds: readonly string[];
}

async function requirementSetOf(
  sources: EligibilitySourcesPort,
  technicianId: string,
): Promise<RequirementSet | null> {
  try {
    const answer = await sources.requirementSet(technicianId);
    return answer ?? null;
  } catch {
    return null;
  }
}

async function blockStateOf(
  sources: EligibilitySourcesPort,
  facts: TechnicianFacts,
): Promise<BlockState> {
  try {
    const state = await sources.blockState([
      { type: 'technician', id: facts.technicianId },
      { type: 'contractor', id: facts.contractorId },
    ]);
    return state === 'CLEAR' || state === 'BLOCKED' ? state : 'UNKNOWN';
  } catch {
    return 'UNKNOWN';
  }
}

/**
 * The zone must cover THIS request's area (a region the zone names, or the exact ZIP), for this trade
 * or every trade; a matched region is confirmed with Home Intelligence.
 */
async function serviceAreaOf(
  sources: EligibilitySourcesPort,
  request: PoolRequest,
  facts: TechnicianFacts,
  trade: TradeSkills,
): Promise<ServiceAreaAnswer> {
  const covering = facts.zones.filter(
    (zone) =>
      (zone.tradeId === null || zone.tradeId === trade.tradeId) &&
      ((request.serviceRegionId !== null && zone.serviceRegionId === request.serviceRegionId) ||
        (request.postalCode !== null && zone.postalCode === request.postalCode)),
  );
  if (covering.length === 0) return 'NOT_COVERED';
  if (covering.some((zone) => zone.postalCode !== null && zone.postalCode === request.postalCode)) {
    return 'COVERED';
  }
  try {
    return (await sources.regionKnown(request.serviceRegionId ?? '')) ? 'COVERED' : 'UNKNOWN';
  } catch {
    return 'UNKNOWN';
  }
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
    trade: TradeSkills,
  ): Promise<CandidateAssessment | null> {
    // a rejection of the facts read propagates: the command reads it as "undetermined" (S6)
    const facts = await sources.technicianFacts(technicianId);
    if (facts === null) return null;
    const requirements = await requirementSetOf(sources, technicianId);
    const blockState = await blockStateOf(sources, facts);
    const serviceArea = await serviceAreaOf(sources, request, facts, trade);

    const result = sources.evaluate(facts.status, {
      credentials: facts.credentials,
      skillIds: facts.skillIds,
      requirements,
      blockState,
      serviceArea,
      now: clock(),
    });
    const blocks = new Set<EligibilityBlock>(result.reasons.map(blockOf));
    if (!facts.skillIds.some((id) => trade.skillIds.includes(id))) blocks.add('TRADE');
    if (facts.availability.length === 0) blocks.add('AVAILABILITY');
    const eligible = blocks.size === 0;
    return Object.freeze({
      finding: Object.freeze({
        technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome: eligible ? ('ELIGIBLE' as const) : ('INELIGIBLE' as const),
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
