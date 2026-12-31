import type { Transaction } from '@fixora/platform-database';
import { listCallsOfAnswer, listOwnAnswers, payoutReadOfId } from '@fixora/platform-payments';

import type { PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import type { PayoutRuntime } from './payout-commands.js';

/**
 * Whose a provider payout is when what names it does not agree (G-COM-005-56). A name is taken from a
 * report's call, its key, or the payout's own data, and from a call's own answer. No rule picks one of two
 * names: such a report proves nothing about any of the requests, and each of them waits for the provider's
 * own record (`payout-outcome.ts`). Two people who confirmed there which request the payout belongs to
 * settle it, for as long as nobody names it once more.
 */
export type ClaimRuntime = Pick<
  PayoutRuntime,
  'releaseIntents' | 'providerEvents' | 'payoutReviews'
>;

/** Every request that something names for this provider payout, oldest first. */
export async function requestsOfPayout(
  runtime: Pick<PayoutRuntime, 'releaseIntents' | 'providerEvents'>,
  tx: Transaction,
  input: { readonly provider: string; readonly providerReference: string },
): Promise<{
  readonly requests: readonly PayoutReleaseIntent[];
  /** Those whose own calls answered with this payout: one, unless the answers contradict each other. */
  readonly answered: readonly string[];
  /** The order of the last report or own answer that names a request for it; `null` when none does. */
  readonly namedLast: number | null;
}> {
  const { operationIds, namedLast } = await runtime.providerEvents.payoutClaims(tx, input);
  const answered = await listCallsOfAnswer(tx, { ...input, operation: 'createPayout' });
  const requests = await requestsInOrder(runtime, tx, [...operationIds, ...answered]);
  const orders = namedLast === null ? [] : [namedLast];
  for (const operationId of answered) {
    for (const answer of await listOwnAnswers(tx, operationId)) {
      if (answer.providerReference === input.providerReference) orders.push(answer.savedOrder);
    }
  }
  return { requests, answered, namedLast: orders.length === 0 ? null : Math.max(...orders) };
}

/** The release requests among these ids, in the order they were asked, as `lockReleaseRequests` takes them. */
export async function requestsInOrder(
  runtime: Pick<PayoutRuntime, 'releaseIntents'>,
  tx: Transaction,
  operationIds: readonly (string | null | undefined)[],
): Promise<readonly PayoutReleaseIntent[]> {
  const requests: PayoutReleaseIntent[] = [];
  for (const operationId of new Set(operationIds)) {
    if (operationId === null || operationId === undefined) continue;
    const request = await runtime.releaseIntents.loadReleaseIntent(tx, operationId);
    if (request !== undefined) requests.push(request);
  }
  return requests.sort(
    (one, other) =>
      one.askedAt.getTime() - other.askedAt.getTime() ||
      one.createdAt.getTime() - other.createdAt.getTime() ||
      (one.operationId < other.operationId ? -1 : 1),
  );
}

interface Claim {
  /** Something else than the request in question is named for the payout, and nobody has settled it. */
  readonly contested: boolean;
  /** Two people confirmed that the payout is another request's, so it says nothing about this one. */
  readonly aside: boolean;
  /** Two people confirmed that it is this request's. */
  readonly settledHere: boolean;
  /** Another request's own call answered with it. */
  readonly ofOtherCall: boolean;
  readonly namedLast: number | null;
}

async function claimOn(
  runtime: ClaimRuntime,
  tx: Transaction,
  operationId: string,
  payout: { readonly provider: string; readonly providerReference: string },
): Promise<Claim> {
  const { requests, answered, namedLast } = await requestsOfPayout(runtime, tx, payout);
  const settled = await settledFor(runtime, tx, requests, payout.providerReference, namedLast);
  return {
    contested: settled === undefined && requests.some((one) => one.operationId !== operationId),
    aside: settled !== undefined && settled !== operationId,
    settledHere: settled === operationId,
    ofOtherCall: answered.some((other) => other !== operationId),
    namedLast,
  };
}

/**
 * The request for which two people confirmed this payout at the provider, by a read that began after the last
 * report or answer that names a request for it; the newest one, when there are several.
 */
async function settledFor(
  runtime: ClaimRuntime,
  tx: Transaction,
  requests: readonly PayoutReleaseIntent[],
  providerReference: string,
  namedLast: number | null,
): Promise<string | undefined> {
  let newest: { readonly operationId: string; readonly readOrder: number } | undefined;
  for (const { operationId, payoutId } of requests) {
    const review = (await runtime.payoutReviews.listReads(tx, payoutId)).find(
      (one) => one.operationId === operationId && one.confirmed,
    );
    if (review === undefined || review.finding === 'NOTHING') continue;
    const { readOrder, providerReadId } = review;
    if (namedLast !== null && readOrder <= namedLast) continue;
    const read = await payoutReadOfId(tx, operationId, providerReadId);
    if (read?.basis?.references.includes(providerReference) !== true) continue;
    if (newest === undefined || readOrder > newest.readOrder) newest = { operationId, readOrder };
  }
  return newest?.operationId;
}

/** A report as it counts for one request. */
export interface Claimed {
  /** It names two requests, or its payout is named for another one too: it proves nothing about this one. */
  readonly doubted: boolean;
  readonly ofOtherCall: boolean;
}

/**
 * The reports about a request, without those of a payout that two people found to be another request's. `own`:
 * the payouts that the request's own call names. Such a payout is this request's whatever a report says; but not
 * when another request's own call names it too, and a report that itself names two requests is doubted all the same.
 */
export async function claimedReports<
  T extends { readonly providerReference: string | null; readonly namesTwo: boolean },
>(
  runtime: ClaimRuntime,
  tx: Transaction,
  request: { readonly operationId: string; readonly provider: string },
  own: readonly string[],
  reports: readonly T[],
): Promise<readonly (T & Claimed)[]> {
  const { operationId, provider } = request;
  const claims = new Map<string, Claim>();
  const counted: (T & Claimed)[] = [];
  for (const report of reports) {
    const { providerReference, namesTwo } = report;
    if (providerReference === null) {
      counted.push({ ...report, doubted: namesTwo, ofOtherCall: false });
      continue;
    }
    const claim =
      claims.get(providerReference) ??
      (await claimOn(runtime, tx, operationId, { provider, providerReference }));
    claims.set(providerReference, claim);
    const isOwn = own.includes(providerReference);
    if (claim.aside && !isOwn) continue;
    counted.push({
      ...report,
      doubted:
        !claim.settledHere && (namesTwo || (claim.contested && (!isOwn || claim.ofOtherCall))),
      ofOtherCall: claim.ofOtherCall && !isOwn,
    });
  }
  return counted;
}

/**
 * Whether the own calls of this request and of another one name the same payout, and nobody settled whose it is.
 * Then the request's own answer proves nothing about it either, also when no report ever comes.
 */
export async function isOwnAnswerDoubted(
  runtime: ClaimRuntime,
  tx: Transaction,
  request: { readonly operationId: string; readonly provider: string },
  own: readonly string[],
): Promise<boolean> {
  const { operationId, provider } = request;
  for (const providerReference of new Set(own)) {
    const claim = await claimOn(runtime, tx, operationId, { provider, providerReference });
    if (claim.contested && claim.ofOtherCall) return true;
  }
  return false;
}

/**
 * Whether one of these payouts, all named for this request, is named for another one too and nobody settled it at
 * the provider, and the order of the last report or answer that names a request for any of them.
 */
export async function contestOf(
  runtime: ClaimRuntime,
  tx: Transaction,
  request: { readonly operationId: string; readonly provider: string },
  providerReferences: Iterable<string>,
): Promise<{ readonly contested: boolean; readonly namedLast: number | null }> {
  const { operationId, provider } = request;
  let contested = false;
  let last: number | null = null;
  for (const providerReference of new Set(providerReferences)) {
    const claim = await claimOn(runtime, tx, operationId, { provider, providerReference });
    contested ||= claim.contested;
    if (claim.namedLast !== null) last = Math.max(last ?? 0, claim.namedLast);
  }
  return { contested, namedLast: last };
}
