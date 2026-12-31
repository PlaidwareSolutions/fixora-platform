import type { Transaction } from '@fixora/platform-database';
import {
  type PayoutReadBasis,
  type SilentPayoutRead,
  latestPayoutFailureRead,
  latestSilentPayoutRead,
  listOwnAnswers,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type { Payout, PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import { RECONCILIATION_KINDS, closeItem } from './advance.js';
import { openItemForRelease } from './payout-advance.js';
import { type Claimed, claimedReports, isOwnAnswerDoubted } from './payout-claims.js';
import type { PayoutRuntime } from './payout-commands.js';
import { requireDatabase } from './runtime.js';

/**
 * G-COM-005-9: a payout whose last release request ended without moving it (not taken, refused,
 * withheld or in conflict). It stays `RELEASE_PENDING`, and release and retry are refused. Until a
 * command moves it, one open item always shows it to a person. `READ` and `CONFIRM` can move it when
 * the provider named a payout for the request (`stuckBasis`).
 */

/** Read under the release's lock: the payout's last release is handed over and nothing moved it. */
export async function isStuck(
  runtime: Pick<PayoutRuntime, 'releaseIntents'>,
  tx: Transaction,
  payout: Payout,
  release: PayoutReleaseIntent,
): Promise<boolean> {
  if (payout.state !== 'RELEASE_PENDING' || release.resolution !== 'RECONCILIATION') return false;
  const attempts = await runtime.releaseIntents.listReleaseIntents(tx, payout.id);
  return attempts.at(-1)?.operationId === release.operationId;
}

/** The payouts the call's own answers named, also in an answer kept beside its record (G-COM-002-13). */
async function namedByOwnAnswers(tx: Transaction, operationId: string): Promise<readonly string[]> {
  return (await listOwnAnswers(tx, operationId)).flatMap(({ providerReference }) =>
    providerReference === null ? [] : [providerReference],
  );
}

export type Reports = readonly (Awaited<
  ReturnType<PayoutRuntime['providerEvents']['payoutReportsOfCall']>
>[number] &
  Claimed)[];

/** What the reports about a request, and what they prove, are read with. */
export type ReportRuntime = Pick<
  PayoutRuntime,
  'reconciliation' | 'providerEvents' | 'releaseIntents' | 'payoutReviews'
>;

const undeclinedOf = (reports: Reports): number => reports.filter((one) => !one.declined).length;

/** The payouts the call itself names, and every report about the request, as it counts for it. */
export async function reportsOf(
  runtime: Omit<ReportRuntime, 'reconciliation'>,
  tx: Transaction,
  release: Pick<PayoutReleaseIntent, 'operationId' | 'provider'>,
): Promise<{
  readonly own: readonly string[];
  /** Another request's own call names one of them too, and nobody settled whose it is. */
  readonly ownDoubted: boolean;
  readonly reports: Reports;
}> {
  const { operationId, provider } = release;
  const call = await readPaymentCall(tx, operationId);
  const recorded =
    call?.status === 'PENDING'
      ? call.providerReference
      : call?.status === 'SUCCEEDED' || call?.status === 'DECLINED'
        ? (call.fact?.providerReference ?? null)
        : null;
  const own = [...(await namedByOwnAnswers(tx, operationId))];
  if (recorded !== null) own.push(recorded);
  const reports = await runtime.providerEvents.payoutReportsOfCall(tx, {
    provider,
    operationId,
    providerReferences: own,
  });
  return {
    own,
    ownDoubted: await isOwnAnswerDoubted(runtime, tx, release, own),
    reports: await claimedReports(runtime, tx, release, own, reports),
  };
}

/**
 * What a person's `READ` of a stuck payout asks the provider about, and what a `CONFIRM` must still
 * find: every payout reference held for the request, from the call and from the reports. `undefined`,
 * so nothing can be read:
 *
 * - no reference is held;
 * - a report speaks of a payout and names none;
 * - a report that did not fail names the request only in the payout's own data (G-COM-002-20). Such a
 *   report never moves a payout, and a read that left it out could confirm a failure around it;
 * - a report names two requests, or its payout is named for another request too (G-COM-005-56), whatever it
 *   says, or its own payout is named by another request's own call too: the account's whole list says whose the
 *   payout is;
 * - the call's own answer is not in its record: it was lost, or it contradicted a settled record and is
 *   kept beside it (G-COM-002-13). It may name a payout that this read would not ask about;
 * - an earlier attempt of the call was never answered: it may have made a payout nobody named;
 * - more payouts than one are named and the call was sent more often than that (G-COM-005-19);
 * - the operation id belongs to another request (`PROVIDER_CALL_MISMATCH`): its payout is not ours.
 */
export async function stuckBasis(
  runtime: ReportRuntime,
  tx: Transaction,
  payout: Payout,
  release: PayoutReleaseIntent,
): Promise<PayoutReadBasis | undefined> {
  const { operationId } = release;
  if (!(await isStuck(runtime, tx, payout, release))) return undefined;
  const call = await readPaymentCallStanding(tx, operationId);
  const answered = call?.ownAnswer ?? null;
  if (call === undefined || answered === null) return undefined;
  if ((await listOwnAnswers(tx, operationId)).length < call.attempts) return undefined;
  const basis = await namedPayoutsOf(runtime, tx, release);
  return basis !== undefined && mayMissPayout(basis, call.attempts) ? undefined : basis;
}

/**
 * Whether a request sent `attempts` times may have made a payout that is not among the named ones. One
 * request number stands for one payout at the provider; two different payouts show that this did not hold.
 */
export const mayMissPayout = (basis: PayoutReadBasis, attempts: number): boolean =>
  basis.references.length > 1 && attempts > basis.references.length;

/** Every payout named for the request, unless none is or one may exist that nobody named (`stuckBasis`). */
export async function namedPayoutsOf(
  runtime: ReportRuntime,
  tx: Transaction,
  release: PayoutReleaseIntent,
): Promise<PayoutReadBasis | undefined> {
  const basis = await whatIsNamed(runtime, tx, release);
  return basis?.references.length === 0 ? undefined : basis;
}

/**
 * What a read of the account's whole payout list rests on (G-COM-005-19): the payouts named for the request,
 * if any, and how often it was sent. The list shows also a payout that nobody named, by the request's id. So a
 * "paid" report that names the request only in the payout's own data (G-COM-002-20) does not stop this read: its
 * payout is one that the list must show.
 */
export async function wholeListBasis(
  runtime: ReportRuntime,
  tx: Transaction,
  release: PayoutReleaseIntent,
): Promise<ListBasis | undefined> {
  const call = await readPaymentCallStanding(tx, release.operationId);
  if (call?.answerExpected !== false) return undefined;
  const basis = await whatIsNamed(runtime, tx, release, true);
  if (basis === undefined) return undefined;
  return Object.freeze({ ...basis, listedAttempts: call.attempts });
}

export type ListBasis = PayoutReadBasis & { readonly listedAttempts: number };
export const readsWholeList = (basis: PayoutReadBasis): basis is ListBasis =>
  basis.listedAttempts !== null;

async function whatIsNamed(
  runtime: ReportRuntime,
  tx: Transaction,
  release: PayoutReleaseIntent,
  forWholeList = false,
): Promise<PayoutReadBasis | undefined> {
  const { operationId } = release;
  const { reconciliation } = runtime;
  const mismatch = 'PROVIDER_CALL_MISMATCH';
  if ((await reconciliation.findOpenItemOfOperation(tx, operationId, mismatch)) !== undefined) {
    return undefined;
  }
  const { own, ownDoubted, reports } = await reportsOf(runtime, tx, release);
  // only the account's whole list says whose the payout is
  if (ownDoubted && !forWholeList) return undefined;
  const references = new Set<string>(own);
  for (const report of reports) {
    // another request's own call answered with it: that one is read first, and settles whose it is
    if (report.ofOtherCall && report.doubted) return undefined;
    if (report.namedOnly || report.doubted) {
      if (report.declined && !report.doubted) continue;
      if (!forWholeList || report.providerReference === null) return undefined;
      references.add(report.providerReference);
      continue;
    }
    if (report.providerReference !== null) references.add(report.providerReference);
    else if (!report.declined) return undefined;
  }
  return Object.freeze({
    references: [...references].sort(),
    reports: reports.length,
    undeclined: undeclinedOf(reports),
    listedAttempts: null,
  });
}

/** Whether two bases are the same: no reference and no report was added in between. */
export const sameBasis = (one: PayoutReadBasis, other: PayoutReadBasis): boolean =>
  one.reports === other.reports &&
  one.references.length === other.references.length &&
  one.references.every((reference) => other.references.includes(reference));

/**
 * Whether what a read of a stuck payout found may still be confirmed: nothing was added since. A read of the
 * whole list may have found payouts that nobody named; it stands while every named one is among them and the
 * request was not sent once more.
 */
export const readStands = (
  read: Pick<SilentPayoutRead, 'basis'>,
  basis: PayoutReadBasis,
): boolean => {
  const then = read.basis;
  if (then?.listedAttempts !== basis.listedAttempts) return false;
  if (!readsWholeList(basis)) return sameBasis(then, basis);
  return (
    then.reports === basis.reports &&
    basis.references.every((reference) => then.references.includes(reference))
  );
};

/**
 * What the staff view says about reading a stuck payout (`stuck_step`), from what `ReconcilePayout` asks
 * itself: `CONFIRM_FOUND` when the latest read found it paid or failed and still stands, `ASK_PROVIDER`
 * when it can be read, `null` when it cannot.
 */
export async function stuckReadStep(
  runtime: ReportRuntime,
  tx: Transaction,
  payout: Payout,
  release: PayoutReleaseIntent | undefined,
): Promise<'ASK_PROVIDER' | 'CONFIRM_FOUND' | null> {
  if (release === undefined) return null;
  const basis = await stuckBasis(runtime, tx, payout, release);
  if (basis === undefined) return null;
  const read = await latestSilentPayoutRead(tx, release.operationId);
  // nothing established, or something added since: the person asks (again)
  if ((read?.fact ?? null) === null || read === undefined) return 'ASK_PROVIDER';
  return readStands(read, basis) ? 'CONFIRM_FOUND' : 'ASK_PROVIDER';
}

type EarlierRelease = Pick<
  PayoutReleaseIntent,
  'operationId' | 'payoutId' | 'provider' | 'resolution'
>;

/**
 * The stored fact that a person confirmed the failure of a stuck request: a kept read found every
 * payout failed, no later read showed one pending or paid, none of its items is open, every report since that read says failed too, and no
 * answer of the call names a payout that the read did not ask about.
 * While the payout is stuck an item is always open, so a finding that nobody confirmed never counts.
 * A later report that says something else ends the fact for good, also once its item is closed.
 *
 * A read of a request whose reports contradict each other counts only once another person confirmed it,
 * also when the request itself was applied (G-COM-005-19).
 */
export async function payoutFailureConfirmed(
  runtime: ReportRuntime,
  tx: Transaction,
  release: EarlierRelease,
  itemsAside = false,
): Promise<boolean> {
  return (await failureFound(runtime, tx, release, itemsAside))?.standing === 'STANDS';
}

/** Whether that failure was found on the account's whole payout list: then no payout of it was missed. */
export async function failureCoversEveryPayout(
  runtime: ReportRuntime,
  tx: Transaction,
  release: EarlierRelease,
  itemsAside = false,
): Promise<boolean> {
  const found = await failureFound(runtime, tx, release, itemsAside);
  return found?.standing === 'STANDS' && found.wholeList;
}

/**
 * Whether the failure a read found for this request does not stand: a later report says something
 * else, or an item is open. The payout may have been paid, so nothing is sent again.
 */
export async function payoutFailureInDoubt(
  runtime: ReportRuntime,
  tx: Transaction,
  release: EarlierRelease,
  itemsAside = false,
): Promise<boolean> {
  return (await failureFound(runtime, tx, release, itemsAside))?.standing === 'IN_DOUBT';
}

/** `undefined`: no read of this request that counts found that it failed. */
async function failureFound(
  runtime: ReportRuntime,
  tx: Transaction,
  release: EarlierRelease,
  itemsAside: boolean,
): Promise<{ readonly standing: 'STANDS' | 'IN_DOUBT'; readonly wholeList: boolean } | undefined> {
  const reviews = await runtime.payoutReviews.listReads(tx, release.payoutId);
  const unconfirmed = reviews.filter((one) => !one.confirmed).map((one) => one.providerReadId);
  const read = await latestPayoutFailureRead(tx, release.operationId, unconfirmed);
  if (read === undefined) return undefined;
  if (
    release.resolution !== 'RECONCILIATION' &&
    !reviews.some((one) => one.confirmed && one.providerReadId === read.id)
  ) {
    return undefined;
  }
  const { basis } = read;
  const wholeList = readsWholeList(basis);
  const inDoubt = Object.freeze({ standing: 'IN_DOUBT' as const, wholeList });
  if (read.contradicted) return inDoubt;
  if (!itemsAside && (await openItemOfRelease(runtime, tx, release.operationId)) !== undefined) {
    return inDoubt;
  }
  const { own, ownDoubted, reports } = await reportsOf(runtime, tx, release);
  if (undeclinedOf(reports) !== basis.undeclined) return inDoubt;
  if (ownDoubted || reports.some((report) => report.doubted)) return inDoubt;
  // an own answer that landed since may name a payout the read did not ask about
  if (!own.every((reference) => basis.references.includes(reference))) return inDoubt;
  if (wholeList) {
    // sent once more since: the list could not show what that made
    const call = await readPaymentCallStanding(tx, release.operationId);
    if (call?.attempts !== basis.listedAttempts) return inDoubt;
  }
  return Object.freeze({ standing: 'STANDS' as const, wholeList });
}

/** An open item that names this release, whoever opened it; `undefined` when none is open. */
export async function openItemOfRelease(
  runtime: Pick<PayoutRuntime, 'reconciliation'>,
  tx: Transaction,
  operationId: string,
): Promise<string | undefined> {
  for (const kind of RECONCILIATION_KINDS) {
    const open = await runtime.reconciliation.findOpenItemOfOperation(tx, operationId, kind);
    if (open !== undefined) return open;
  }
  return undefined;
}

/**
 * The sweep: a stuck payout whose items were all closed (possible before the refusal above) gets a
 * new one, of the kind and difference the release's own item had. `undefined`: nothing to show.
 */
export async function showStuckPayout(
  runtime: PayoutRuntime,
  operationId: string,
): Promise<string | undefined> {
  return requireDatabase(runtime).transaction(async (tx) => {
    const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
    if (intent === undefined) throw new Error('payout sweep: the intent vanished');
    const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
    if (payout === undefined) throw new Error('payout sweep: the intent names no payout');
    if (!(await isStuck(runtime, tx, payout, intent))) return undefined;
    const { reconciliation } = runtime;
    if ((await openItemOfRelease(runtime, tx, operationId)) !== undefined) return undefined;
    const own =
      intent.reconciliationItemId === null
        ? undefined
        : await reconciliation.loadReconciliationItem(tx, intent.reconciliationItemId);
    const kind = RECONCILIATION_KINDS.find((known) => known === own?.kind);
    if (own === undefined || kind === undefined) {
      throw new Error('payout sweep: a release handed over without its item');
    }
    await openItemForRelease(runtime, tx, { intent, payout }, kind, {
      actor: RECONCILE_PAYMENTS_ACTOR,
      difference: own.difference,
    });
    return 'payout_item_stuck_shown_again';
  });
}

/**
 * The release request is applied. A repeat the provider took settles the item it was asked from, under
 * the person who repeated (G-COM-005-9). A repeat that ended with a person holds that item already: a
 * later report applied by itself leaves it for a person to close (G-COM-004-8).
 */
export async function resolveApplied(
  runtime: PayoutRuntime,
  tx: Transaction,
  intent: PayoutReleaseIntent,
): Promise<void> {
  await runtime.releaseIntents.resolveReleaseIntent(tx, intent.operationId, {
    resolution: 'APPLIED',
    resolvedAt: runtime.clock(),
  });
  if (intent.reconciliationItemId === null) await closeRepeatedItem(runtime, tx, intent);
}

/** Closes the item a repeat was asked from, under the person who repeated. */
export async function closeRepeatedItem(
  runtime: PayoutRuntime,
  tx: Transaction,
  intent: PayoutReleaseIntent,
): Promise<void> {
  if (intent.repeat === null) return;
  const item = await runtime.reconciliation.findOpenItemOfOperation(
    tx,
    intent.operationId,
    'PROVIDER_NOT_APPLIED',
  );
  if (item !== undefined) await closeItem(runtime, tx, item, intent.repeat.askedByUserId);
}
