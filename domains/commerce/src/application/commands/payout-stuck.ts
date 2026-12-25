import type { Transaction } from '@fixora/platform-database';

import type { Payout, PayoutReleaseIntent } from '../../domain/aggregates/model.js';
import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import { RECONCILIATION_KINDS, closeItem } from './advance.js';
import { openItemForRelease } from './payout-advance.js';
import type { PayoutRuntime } from './payout-commands.js';
import { requireDatabase } from './runtime.js';

/**
 * G-COM-005-9: a payout whose last release request ended without moving it (not taken, refused,
 * withheld or in conflict). It stays `RELEASE_PENDING`, and release, retry, `READ` and `CONFIRM` are all refused.
 * Until a command moves it, one open item always shows it to a person.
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
