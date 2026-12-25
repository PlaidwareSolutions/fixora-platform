import type { Transaction } from '@fixora/platform-database';
import {
  type PayoutReadBasis,
  latestSilentPayoutRead,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type { Payout, PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import { RECONCILIATION_KINDS } from './advance.js';
import { openItemForRelease } from './payout-advance.js';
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

type Reports = Awaited<ReturnType<PayoutRuntime['providerEvents']['payoutReportsOfCall']>>;

const undeclinedOf = (reports: Reports): number => reports.filter((one) => !one.declined).length;

/** The payout the call itself names, and every report about the request. */
async function reportsOf(
  runtime: Pick<PayoutRuntime, 'providerEvents'>,
  tx: Transaction,
  release: Pick<PayoutReleaseIntent, 'operationId' | 'provider'>,
): Promise<{ readonly own: string | null; readonly reports: Reports }> {
  const { operationId, provider } = release;
  const call = await readPaymentCall(tx, operationId);
  const own =
    call?.status === 'PENDING'
      ? call.providerReference
      : call?.status === 'SUCCEEDED' || call?.status === 'DECLINED'
        ? (call.fact?.providerReference ?? null)
        : null;
  const reports = await runtime.providerEvents.payoutReportsOfCall(tx, {
    provider,
    operationId,
    providerReference: own,
  });
  return { own, reports };
}

/**
 * What a person's `READ` of a stuck payout asks the provider about, and what a `CONFIRM` must still
 * find: every payout reference held for the request, from the call and from the reports. `undefined`,
 * so nothing can be read:
 *
 * - no reference is held;
 * - a report speaks of a payout and names none;
 * - the call's own answer is not in its record: it was lost, or it contradicted a settled record and is
 *   kept beside it (G-COM-002-13). It may name a payout that this read would not ask about;
 * - the operation id belongs to another request (`PROVIDER_CALL_MISMATCH`): its payout is not ours.
 */
export async function stuckBasis(
  runtime: Pick<PayoutRuntime, 'releaseIntents' | 'reconciliation' | 'providerEvents'>,
  tx: Transaction,
  payout: Payout,
  release: PayoutReleaseIntent,
): Promise<PayoutReadBasis | undefined> {
  const { operationId } = release;
  if (!(await isStuck(runtime, tx, payout, release))) return undefined;
  if (((await readPaymentCallStanding(tx, operationId))?.ownAnswer ?? null) === null) {
    return undefined;
  }
  const { reconciliation } = runtime;
  const mismatch = 'PROVIDER_CALL_MISMATCH';
  if ((await reconciliation.findOpenItemOfOperation(tx, operationId, mismatch)) !== undefined) {
    return undefined;
  }
  const { own, reports } = await reportsOf(runtime, tx, release);
  const references = new Set<string>(own === null ? [] : [own]);
  for (const report of reports) {
    if (report.providerReference !== null) references.add(report.providerReference);
    else if (!report.declined) return undefined;
  }
  if (references.size === 0) return undefined;
  return Object.freeze({
    references: [...references].sort(),
    reports: reports.length,
    undeclined: undeclinedOf(reports),
  });
}

/** Whether two bases are the same: no reference and no report was added in between. */
export const sameBasis = (one: PayoutReadBasis, other: PayoutReadBasis): boolean =>
  one.reports === other.reports &&
  one.references.length === other.references.length &&
  one.references.every((reference) => other.references.includes(reference));

type FailureRuntime = Pick<PayoutRuntime, 'reconciliation' | 'providerEvents'>;
type EarlierRelease = Pick<PayoutReleaseIntent, 'operationId' | 'provider' | 'resolution'>;

/**
 * The stored fact that a person confirmed the failure of a stuck request: its latest kept read found
 * every payout failed, none of its items is open, and every report since that read says failed too.
 * While the payout is stuck an item is always open, so a finding that nobody confirmed never counts.
 * A later report that says something else ends the fact for good, also once its item is closed.
 */
export async function payoutFailureConfirmed(
  runtime: FailureRuntime,
  tx: Transaction,
  release: EarlierRelease,
): Promise<boolean> {
  return (await failureFound(runtime, tx, release)) === 'STANDS';
}

/**
 * Whether the failure a read found for this request does not stand: a later report says something
 * else, or an item is open. The payout may have been paid, so nothing is sent again.
 */
export async function payoutFailureInDoubt(
  runtime: FailureRuntime,
  tx: Transaction,
  release: EarlierRelease,
): Promise<boolean> {
  return (await failureFound(runtime, tx, release)) === 'IN_DOUBT';
}

/** `undefined`: no read of this stuck request found that it failed. */
async function failureFound(
  runtime: FailureRuntime,
  tx: Transaction,
  release: EarlierRelease,
): Promise<'STANDS' | 'IN_DOUBT' | undefined> {
  if (release.resolution !== 'RECONCILIATION') return undefined;
  const read = await latestSilentPayoutRead(tx, release.operationId);
  const basis = read?.basis ?? null;
  if (basis === null || read?.finding !== 'FAILED') return undefined;
  if ((await openItemOfRelease(runtime, tx, release.operationId)) !== undefined) return 'IN_DOUBT';
  const { reports } = await reportsOf(runtime, tx, release);
  return undeclinedOf(reports) === basis.undeclined ? 'STANDS' : 'IN_DOUBT';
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
