import type { Transaction } from '@fixora/platform-database';

import type { JobOffer, MatchCandidate, ServiceRequest } from '../../domain/aggregates/model.js';
import { eligible } from '../../domain/state-machines/fixtures.test-support.js';
import {
  acceptOffer,
  createJobOffer,
  sendOffer,
} from '../../domain/state-machines/job-offer-operations.js';
import {
  beginOffering,
  startMatching,
} from '../../domain/state-machines/service-request-operations.js';
import { jobOfferRepository } from './job-offer-repository.js';
import { matchCandidateRepository } from './match-candidate-repository.js';
import { serviceRequestRepository } from './service-request-repository.js';
import { evaluatedAt } from './fulfillment.test-support.js';

/**
 * Test-only glue between the FIX-FUL-003 pure rules and the FIX-FUL-001 repositories. It plays the
 * part FIX-FUL-002's command layer will: load, run the rule, save what the rule returned. It is not
 * the application layer and is excluded from the build.
 */

export const loadRequest = async (tx: Transaction, id: string): Promise<ServiceRequest> => {
  const found = await serviceRequestRepository.loadServiceRequest(tx, id);
  if (found === undefined) throw new Error('request missing');
  return found;
};

export const loadCandidate = async (tx: Transaction, id: string): Promise<MatchCandidate> => {
  const found = await matchCandidateRepository.loadCandidate(tx, id);
  if (found === undefined) throw new Error('candidate missing');
  return found;
};

export const loadOffer = async (tx: Transaction, id: string): Promise<JobOffer> => {
  const found = await jobOfferRepository.loadJobOffer(tx, id);
  if (found === undefined) throw new Error('offer missing');
  return found;
};

/** CREATED -> MATCHING -> OFFERING through the rules; returns the request as saved. */
export async function toOffering(tx: Transaction, requestId: string): Promise<ServiceRequest> {
  const created = await loadRequest(tx, requestId);
  await serviceRequestRepository.saveServiceRequest(tx, startMatching(created).change);
  const matching = await loadRequest(tx, requestId);
  await serviceRequestRepository.saveServiceRequest(tx, beginOffering(matching).change);
  return loadRequest(tx, requestId);
}

/** The moment the glue evaluates a candidate at: never before the admission's own evaluation. */
const evaluationTime = (candidate: MatchCandidate): Date =>
  candidate.eligibilityEvaluatedAt.getTime() > evaluatedAt.getTime()
    ? candidate.eligibilityEvaluatedAt
    : evaluatedAt;

const findingFor = (candidate: MatchCandidate) => ({
  ...eligible(candidate.technicianId, candidate.serviceRequestId),
  evaluatedAt: evaluationTime(candidate),
});

/**
 * Makes an offer (`CREATED`) through the rules: the request claim FIRST (invariant 3: it serialises
 * creation against a concurrent acceptance), then the row.
 */
export async function createOfferThroughRules(
  tx: Transaction,
  requestId: string,
  candidateId: string,
  pause?: () => Promise<void>,
): Promise<JobOffer> {
  const request = await loadRequest(tx, requestId);
  const candidate = await loadCandidate(tx, candidateId);
  const existingOffers = await jobOfferRepository.listOffersForRequest(tx, requestId);
  await pause?.();
  const made = createJobOffer({
    request,
    candidate,
    finding: findingFor(candidate),
    existingOffers,
    now: evaluationTime(candidate),
  });
  await serviceRequestRepository.saveServiceRequest(tx, made.requestClaim);
  return jobOfferRepository.createJobOffer(tx, made.offer);
}

/** Sends an offer (`CREATED -> OFFERED`) through the rules, claim first. */
export async function sendOfferThroughRules(
  tx: Transaction,
  offerId: string,
  expiresAt: Date,
  pause?: () => Promise<void>,
): Promise<JobOffer> {
  const created = await loadOffer(tx, offerId);
  const request = await loadRequest(tx, created.serviceRequestId);
  const candidate = await loadCandidate(tx, created.matchCandidateId);
  const siblingOffers = await jobOfferRepository.listOffersForRequest(tx, created.serviceRequestId);
  await pause?.();
  const sent = sendOffer(created, {
    request,
    candidate,
    finding: findingFor(candidate),
    siblingOffers,
    offeredAt: evaluationTime(candidate),
    expiresAt,
  });
  await serviceRequestRepository.saveServiceRequest(tx, sent.requestClaim);
  return jobOfferRepository.saveJobOffer(tx, sent.change);
}

/** Makes and sends an offer in one transaction (the claim is re-read between the two steps). */
export async function makeOffer(
  tx: Transaction,
  requestId: string,
  candidateId: string,
  expiresAt: Date,
): Promise<JobOffer> {
  const created = await createOfferThroughRules(tx, requestId, candidateId);
  return sendOfferThroughRules(tx, created.id, expiresAt);
}

/**
 * The acceptance a command will run: the request claim FIRST (a compare-and-set on its version, so
 * two simultaneous acceptances cannot both pass), then the offer, then the withdrawals.
 */
export async function acceptThroughRules(
  tx: Transaction,
  offerId: string,
  now: Date,
  pause?: () => Promise<void>,
): Promise<JobOffer> {
  const offer = await loadOffer(tx, offerId);
  const request = await loadRequest(tx, offer.serviceRequestId);
  const candidate = await loadCandidate(tx, offer.matchCandidateId);
  const siblingOffers = await jobOfferRepository.listOffersForRequest(tx, offer.serviceRequestId);
  await pause?.();
  const result = acceptOffer(offer, {
    actor: { kind: 'TECHNICIAN', technicianId: offer.technicianId },
    request,
    candidate,
    finding: findingFor(candidate),
    siblingOffers,
    now,
  });
  await serviceRequestRepository.saveServiceRequest(tx, result.requestClaim);
  const accepted = await jobOfferRepository.saveJobOffer(tx, result.change);
  for (const withdrawal of result.withdrawals) {
    await jobOfferRepository.saveJobOffer(tx, withdrawal.change);
  }
  return accepted;
}
