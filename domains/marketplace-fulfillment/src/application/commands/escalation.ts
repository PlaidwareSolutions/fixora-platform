import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { FULFILLMENT_OPEN_OFFER_EXISTS } from '../../domain/errors/fulfillment-rule-errors.js';
import type { ServiceRequest } from '../../domain/aggregates/model.js';
import type { TransitionRecord } from '../../domain/state-machines/common.js';
import { isOpenOffer, withdrawOffer } from '../../domain/state-machines/job-offer-operations.js';
import { escalateToManualDispatch } from '../../domain/state-machines/service-request-operations.js';
import { type Actor, type FulfillmentRuntime, recordUnpolicied } from './runtime.js';

/** The refusal that leaves a live offer alone. */
export const openOfferExists = (): AppError =>
  new AppError(FULFILLMENT_OPEN_OFFER_EXISTS, { details: { other_admission: false } });

/**
 * Sends a request to manual dispatch (specification section 17: automation could not match safely,
 * so a person decides; eligibility is never relaxed). The request is saved FIRST under the version
 * the caller read (the claim, plan section 5.2), then every open offer is withdrawn, then the
 * attempt and the decision are recorded. `reasonCode` is a closed, opaque code recorded against the
 * decision. Used by `EscalateManualDispatch` and by every fail-closed routing, so there is one way
 * into `MANUAL_DISPATCH` (event `MANUAL_DISPATCH_REQUIRED` for FIX-FUL-004).
 */
export async function escalateRequest(
  runtime: FulfillmentRuntime,
  tx: Transaction,
  request: ServiceRequest,
  input: { readonly reasonCode: string; readonly actor: Actor; readonly at: Date },
): Promise<readonly TransitionRecord[]> {
  const move = escalateToManualDispatch(request);
  await runtime.requests.saveServiceRequest(tx, move.change);
  const records: TransitionRecord[] = [move.transition];
  for (const offer of await runtime.offers.listOffersForRequest(tx, request.id)) {
    if (!isOpenOffer(offer)) continue;
    const withdrawal = withdrawOffer(offer, { reasonCode: 'REQUEST_ESCALATED' });
    await runtime.offers.saveJobOffer(tx, withdrawal.change);
    records.push(withdrawal.transition);
  }
  await runtime.attempts.appendAttempt(tx, {
    serviceRequestId: request.id,
    mode: input.actor.type === 'user' ? 'MANUAL' : 'AUTOMATED',
    outcomeCode: `ESCALATED_${input.reasonCode}`.slice(0, 64),
    attemptedAt: input.at,
    ...(input.actor.type === 'user' ? { actorUserId: input.actor.userId } : {}),
  });
  await recordUnpolicied(runtime, tx, request.id, 'MANUAL_DISPATCH', [input.reasonCode], input.at);
  return records;
}
