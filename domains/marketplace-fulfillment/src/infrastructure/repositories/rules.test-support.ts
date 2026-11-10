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

/** Makes and sends an offer to the technician's current admission, through the rules. */
export async function makeOffer(
  tx: Transaction,
  requestId: string,
  candidateId: string,
  expiresAt: Date,
): Promise<JobOffer> {
  const request = await loadRequest(tx, requestId);
  const candidate = await loadCandidate(tx, candidateId);
  const existingOffers = await jobOfferRepository.listOffersForRequest(tx, requestId);
  const created = await jobOfferRepository.createJobOffer(
    tx,
    createJobOffer({
      request,
      candidate,
      finding: eligible(candidate.technicianId),
      existingOffers,
    }),
  );
  return jobOfferRepository.saveJobOffer(
    tx,
    sendOffer(created, {
      request,
      candidate,
      finding: eligible(candidate.technicianId),
      offeredAt: evaluatedAt,
      expiresAt,
    }).change,
  );
}

/**
 * The acceptance a command will run: the request claim FIRST (a compare-and-set on its version, so
 * two simultaneous acceptances cannot both pass), then the offer, then the withdrawals.
 */
export async function acceptThroughRules(
  tx: Transaction,
  offerId: string,
  now: Date,
): Promise<JobOffer> {
  const offer = await loadOffer(tx, offerId);
  const request = await loadRequest(tx, offer.serviceRequestId);
  const candidate = await loadCandidate(tx, offer.matchCandidateId);
  const siblingOffers = await jobOfferRepository.listOffersForRequest(tx, offer.serviceRequestId);
  const result = acceptOffer(offer, {
    actor: { kind: 'TECHNICIAN', technicianId: offer.technicianId },
    request,
    candidate,
    finding: eligible(offer.technicianId),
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
