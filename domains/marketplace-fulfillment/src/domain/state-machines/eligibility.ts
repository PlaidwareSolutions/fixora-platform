import { AppError } from '@fixora/platform-errors';

import type { MatchCandidate } from '../aggregates/model.js';
import {
  FULFILLMENT_ELIGIBILITY_UNDETERMINED,
  FULFILLMENT_NOT_ELIGIBLE,
  FULFILLMENT_OVERRIDE_NOT_AUTHORIZED,
} from '../errors/fulfillment-rule-errors.js';
import { assertThat, isDate, isRecord, isUuid } from '../value-objects/checks.js';
import { OVERRIDE_PATH_AUTHORIZED } from './override-path.js';

/**
 * Invariants 1, 4 and 6 as checks that take their inputs as arguments (FIX-FUL-003 plan section 4),
 * as FIX-SUP-003 took the decider scope. The eligibility finding comes from Marketplace Supply and
 * Trust & Risk through FIX-FUL-002; this module reads it and decides nothing about what makes a
 * technician eligible. Ranking is an input too: no ordering rule is decided (OD-W4-03).
 */

export const ELIGIBILITY_OUTCOMES = Object.freeze([
  'ELIGIBLE',
  'INELIGIBLE',
  'UNDETERMINED',
] as const);
export type EligibilityOutcome = (typeof ELIGIBILITY_OUTCOMES)[number];

/**
 * The blocks of invariant 4: credential, insurance, policy, trade, zone, availability; and own household
 * ("independent" as in OD-SVC-003-04): the technician asked for the job or belongs to the household of its home.
 */
export const ELIGIBILITY_BLOCKS = Object.freeze([
  'CREDENTIAL',
  'INSURANCE',
  'POLICY',
  'TRADE',
  'ZONE',
  'AVAILABILITY',
  'OWN_HOUSEHOLD',
] as const);
export type EligibilityBlock = (typeof ELIGIBILITY_BLOCKS)[number];

/**
 * The finding as a technician may be told it: the own-household block is named as the general policy
 * block, so a refusal says nothing about who asked for the job or where it is.
 */
export function findingForTechnician(finding: EligibilityFinding): EligibilityFinding {
  // read with doubt, as `outcomeOf` does: a malformed finding passes through and stays undetermined
  const blocks: readonly unknown[] = Array.isArray(finding.blocks) ? finding.blocks : [];
  if (!blocks.includes('OWN_HOUSEHOLD')) return finding;
  const told = new Set(finding.blocks.filter((block) => block !== 'OWN_HOUSEHOLD'));
  return Object.freeze({ ...finding, blocks: Object.freeze([...told.add('POLICY')]) });
}

/** One technician's eligibility for one request, evaluated by the application layer. */
export interface EligibilityFinding {
  readonly technicianId: string;
  /** The request it was evaluated for: a finding opens nothing else (FIX-FUL-003 F3). */
  readonly serviceRequestId: string;
  readonly outcome: EligibilityOutcome;
  readonly blocks: readonly EligibilityBlock[];
  readonly evaluatedAt: Date;
}

const isBlock = (value: unknown): value is EligibilityBlock =>
  (ELIGIBILITY_BLOCKS as readonly unknown[]).includes(value);

/**
 * What a finding is read against: the technician and request it must be for, the moment of the
 * operation (`now`: a finding cannot be from the future) and, where an admission exists, the
 * admission's own evaluation time (`notBefore`: a finding older than the admission is not a re-check).
 * NO maximum age is decided here: how stale an eligibility answer may be is a policy value for
 * FIX-FUL-002 or a founder decision row; until one exists only the ordering above is enforced.
 */
export interface FindingContext {
  readonly technicianId: string;
  readonly serviceRequestId: string;
  readonly now: Date;
  readonly notBefore?: Date | undefined;
}

/** The context of a re-check against a loaded admission. */
export const findingContextOf = (candidate: MatchCandidate, now: Date): FindingContext => ({
  technicianId: candidate.technicianId,
  serviceRequestId: candidate.serviceRequestId,
  now,
  notBefore: candidate.eligibilityEvaluatedAt,
});

/**
 * The outcome of a finding, read with every doubt resolved against the technician: a finding that is
 * missing, malformed, for another technician or request, from the future, older than the admission,
 * unknown in outcome, or contradicting itself (ELIGIBLE with blocks, INELIGIBLE with none) is
 * `UNDETERMINED`.
 */
export function outcomeOf(finding: unknown, context: FindingContext): EligibilityOutcome {
  if (
    !isRecord(finding) ||
    finding.technicianId !== context.technicianId ||
    finding.serviceRequestId !== context.serviceRequestId ||
    !isDate(finding.evaluatedAt) ||
    !isDate(context.now) ||
    finding.evaluatedAt.getTime() > context.now.getTime() ||
    (context.notBefore !== undefined &&
      finding.evaluatedAt.getTime() < context.notBefore.getTime()) ||
    !Array.isArray(finding.blocks) ||
    !finding.blocks.every(isBlock)
  ) {
    return 'UNDETERMINED';
  }
  if (finding.outcome === 'ELIGIBLE')
    return finding.blocks.length === 0 ? 'ELIGIBLE' : 'UNDETERMINED';
  if (finding.outcome === 'INELIGIBLE') {
    return finding.blocks.length > 0 ? 'INELIGIBLE' : 'UNDETERMINED';
  }
  return 'UNDETERMINED';
}

function refusal(outcome: EligibilityOutcome, finding: unknown): AppError {
  if (outcome === 'INELIGIBLE') {
    const blocks = (finding as EligibilityFinding).blocks;
    return new AppError(FULFILLMENT_NOT_ELIGIBLE, { details: { reason_codes: [...blocks] } });
  }
  return new AppError(FULFILLMENT_ELIGIBILITY_UNDETERMINED, { details: { ops_review: true } });
}

/** Invariant 1: only a well-formed ELIGIBLE finding for this technician and request passes. */
export function requireEligible(finding: unknown, context: FindingContext): void {
  const outcome = outcomeOf(finding, context);
  if (outcome !== 'ELIGIBLE') throw refusal(outcome, finding);
}

export interface RankedFinding {
  readonly finding: EligibilityFinding;
  /** Null: no ordering rule applies (OD-W4-03); input order stands. */
  readonly rank: number | null;
}

export interface SelectedCandidate {
  readonly technicianId: string;
  readonly rank: number | null;
  readonly evaluatedAt: Date;
}

export interface RefusedCandidate {
  readonly technicianId: string;
  readonly outcome: 'INELIGIBLE' | 'UNDETERMINED';
  readonly reasonCodes: readonly string[];
}

export interface Selection {
  readonly admitted: readonly SelectedCandidate[];
  readonly refused: readonly RefusedCandidate[];
}

/**
 * Invariants 1 and 4: eligibility first, ranking second. Each entry's eligibility is decided before
 * its rank is read; a refused entry's rank is never read, so no rank can lift a block. Only the
 * eligible are ordered, by rank ascending (a null rank after every number, input order within ties).
 */
export function selectCandidates(
  entries: readonly RankedFinding[],
  scope: { readonly serviceRequestId: string; readonly now: Date },
): Selection {
  assertThat(Array.isArray(entries), 'selectCandidates', 'entries', 'an array');
  const eligible: { selected: SelectedCandidate; index: number }[] = [];
  const refused: RefusedCandidate[] = [];
  entries.forEach((entry, index) => {
    const technicianId = (entry as { finding?: { technicianId?: unknown } }).finding?.technicianId;
    if (!isUuid(technicianId)) {
      throw new TypeError('selectCandidates: finding.technicianId must be a lowercase uuid');
    }
    const outcome = outcomeOf(entry.finding, { technicianId, ...scope });
    if (outcome === 'ELIGIBLE') {
      const rank = entry.rank;
      assertThat(
        rank === null || (typeof rank === 'number' && Number.isFinite(rank)),
        'selectCandidates',
        'rank',
        'a finite number or null',
      );
      eligible.push({
        selected: { technicianId, rank, evaluatedAt: entry.finding.evaluatedAt },
        index,
      });
    } else {
      refused.push({
        technicianId,
        outcome,
        reasonCodes: outcome === 'INELIGIBLE' ? [...entry.finding.blocks] : [],
      });
    }
  });
  eligible.sort((a, b) => {
    const ar = a.selected.rank;
    const br = b.selected.rank;
    if (ar !== null && br !== null && ar !== br) return ar - br;
    if (ar === null && br !== null) return 1;
    if (ar !== null && br === null) return -1;
    return a.index - b.index;
  });
  return Object.freeze({
    admitted: Object.freeze(eligible.map((e) => Object.freeze(e.selected))),
    refused: Object.freeze(refused.map((r) => Object.freeze(r))),
  });
}

/** An override a caller says authorises an `OVERRIDDEN` admission. Shape only: see `override-path.ts`. */
export interface PolicyOverride {
  readonly overrideId: string;
}

/**
 * Invariant 6: a manual dispatch passes the same eligibility check as an automated one. An
 * `OVERRIDDEN` admission is refused while `OVERRIDE_PATH_AUTHORIZED` is false, and even when it is
 * true the override named must be the admission's own. An `ELIGIBLE` admission is re-checked against
 * a fresh finding: eligibility can lapse between admission and dispatch.
 */
export function requireDispatchEligibility(input: {
  readonly candidate: MatchCandidate;
  readonly finding: unknown;
  readonly override?: PolicyOverride | null | undefined;
  readonly now: Date;
}): void {
  const { candidate } = input;
  if (candidate.eligibilityResult === 'OVERRIDDEN') {
    if (!OVERRIDE_PATH_AUTHORIZED) throw new AppError(FULFILLMENT_OVERRIDE_NOT_AUTHORIZED);
    const override = input.override;
    if (
      !isRecord(override) ||
      !isUuid(override.overrideId) ||
      override.overrideId !== candidate.overrideId
    ) {
      throw new AppError(FULFILLMENT_OVERRIDE_NOT_AUTHORIZED);
    }
    return;
  }
  requireEligible(input.finding, findingContextOf(candidate, input.now));
}
