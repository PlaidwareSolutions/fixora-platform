import { zero } from '@fixora/money';
import { NEVER_CANCELLED, isProviderFailure } from '@fixora/platform-adapters';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';
import {
  type PayoutListAnswer,
  type PayoutListItem,
  type RegisteredPaymentProviders,
  listCallsOfAnswer,
  listOwnAnswers,
  readAccountPayouts,
} from '@fixora/platform-payments';

import type {
  AccountToCompare,
  PayoutComparisonRepository,
} from '../../domain/aggregates/model.js';
import { RECONCILE_PROVIDER_FACTS_ACTOR } from './actors.js';
import { openItemForRelease } from './payout-advance.js';
import type { PayoutRuntime } from './payout-commands.js';
import { lockPayoutRelease } from './payout-facts.js';
import { handOver, requireDatabase } from './runtime.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Engineering settings; none is a rule about money. */
export const COMPARE_PAYOUTS_SETTINGS = Object.freeze({
  /** The list of a company is read again after this long, and sooner when the last look proved nothing. */
  everyMs: DAY_MS,
  retryMs: HOUR_MS,
  /** A payout made up to this long after the last request of its company is seen. */
  lookAfterMs: 35 * DAY_MS,
  /** A list never begins earlier than this: the adapter reads a list of at most 1,000 payouts. */
  furthestBackMs: 90 * DAY_MS,
  /** A payout made in the last hour may still be reported; the next look sees it. */
  settlesAfterMs: HOUR_MS,
  /** The provider's clock may be behind Fixora's: the list begins this much earlier. */
  clockToleranceMs: 5 * 60 * 1000,
  /** Staff are told when no list of a company was read to its end for this long. */
  tellAfterMs: 3 * DAY_MS,
  /** Each such company has a record of its own, up to this many; one more record says that there are more. */
  tellApart: 20,
  /** Companies in one run. */
  batch: 20,
});

export interface PayoutComparisonRun {
  readonly now?: Date;
  readonly batch?: number;
  readonly shouldStop?: () => boolean;
}

/** Counts, and the records of the companies that staff are told of: never an id of a company. */
export interface PayoutComparisonSummary {
  readonly examined: number;
  readonly outcomes: Readonly<Record<string, number>>;
  readonly interrupted: boolean;
  /** `listNotCompared`; empty while the provider is not composed. */
  readonly recordIds: readonly string[];
  /** More companies are not compared than `recordIds` has; `outcomes.payouts_not_compared` counts them all. */
  readonly more: boolean;
}

export interface PayoutComparisonRuntime extends PayoutRuntime {
  readonly payoutComparisons: PayoutComparisonRepository;
}

type Judged = 'known' | 'waits' | 'found';

/**
 * Compares the provider's whole list of payouts of each company that was asked to be paid lately with what
 * Fixora knows (FIX-COM-005 box 4, row 17). The provider may have made a second payout and never reported it;
 * then nothing else in Fixora shows it. This finds it afterwards. It cannot prevent it.
 *
 * A payout of the list is known when an answer to Fixora's own request, a report of the provider or a payout of
 * Fixora names it, and not only as one that failed. Any other one that did not fail is told to staff once, with
 * an alert that two people end:
 *
 * - one whose own data names a request of this company: on that payout, as an answer in conflict;
 * - any other one, for example one made by hand: as a payout that matches no payment. It also holds back a
 *   payout to that company that would be sent again, as an unmatched report does (G-COM-002-20, part 3).
 *
 * Not told: a payout that names the request which still waits for its outcome, because that request has an alert
 * of its own and the next look comes back to it; one made in the last hour; money that the provider took from the
 * company, or that is in another currency. A list that was not read to its end proves nothing.
 *
 * It sends nothing that moves money, moves no payout and changes no amount. Outside any transaction it only asks
 * the provider; each payout is then told in a transaction of its own.
 */
export function createComparePayoutsJob(
  runtime: PayoutComparisonRuntime,
): (run?: PayoutComparisonRun) => Promise<PayoutComparisonSummary> {
  const settings = COMPARE_PAYOUTS_SETTINGS;

  async function compare(run: PayoutComparisonRun): Promise<PayoutComparisonSummary> {
    const outcomes: Record<string, number> = {};
    const count = (key: string, by = 1): void => {
      if (by > 0) outcomes[key] = (outcomes[key] ?? 0) + by;
    };
    const summary = (
      examined: number,
      interrupted: boolean,
      recordIds: readonly string[] = [],
      more = false,
    ): PayoutComparisonSummary =>
      Object.freeze({ examined, outcomes: Object.freeze(outcomes), interrupted, recordIds, more });
    const { providers } = runtime;
    if (providers === undefined) return summary(0, false);
    const database = requireDatabase(runtime);
    const now = run.now ?? runtime.clock();
    const before = (ms: number): Date => new Date(now.getTime() - ms);
    const { provider } = providers;
    // a look sees nothing of its last hour, so it covers a request only when it began that much later
    const coverMs = settings.lookAfterMs + settings.settlesAfterMs;
    const accounts = await database.transaction((tx) =>
      runtime.payoutComparisons.listAccountsToCompare(tx, {
        provider,
        coverMs,
        settlesAfterMs: settings.settlesAfterMs,
        earliest: before(settings.furthestBackMs),
        wholeBefore: before(settings.everyMs),
        triedBefore: before(settings.retryMs),
        limit: run.batch ?? settings.batch,
      }),
    );
    let examined = 0;
    let interrupted = false;
    for (const account of accounts) {
      if (run.shouldStop?.() === true) {
        interrupted = true;
        break;
      }
      examined += 1;
      try {
        await compareAccount(runtime, providers, account, now, count);
      } catch (error) {
        // what was told is told; the rest is found at the next look
        count('payout_compare_failed');
        log(runtime, isAppError(error) ? error.code : 'INTERNAL');
      }
    }
    const notCompared = await database.transaction((tx) =>
      runtime.payoutComparisons.listNotCompared(tx, {
        provider,
        coverMs,
        wholeBefore: before(settings.tellAfterMs),
        limit: settings.tellApart,
      }),
    );
    const { recordIds, total } = notCompared;
    count('payouts_not_compared', total);
    return summary(examined, interrupted, recordIds, total > recordIds.length);
  }

  return (run: PayoutComparisonRun = {}) =>
    getContext() !== undefined
      ? compare(run)
      : runWithContext({ correlation_id: runtime.newId() }, () => compare(run));
}

async function compareAccount(
  runtime: PayoutComparisonRuntime,
  providers: RegisteredPaymentProviders,
  account: AccountToCompare,
  now: Date,
  count: (key: string) => void,
): Promise<void> {
  const settings = COMPARE_PAYOUTS_SETTINGS;
  const database = requireDatabase(runtime);
  const keep = (whole: boolean): Promise<void> =>
    database.transaction((tx) =>
      runtime.payoutComparisons.recordCheck(tx, {
        payeeProviderReferenceId: account.payeeProviderReferenceId,
        whole,
        startedAt: now,
      }),
    );
  // the try is kept first: a list so slow that the worker's time ends does not keep the others waiting
  await keep(false);
  let answer: PayoutListAnswer = Object.freeze({ complete: false });
  try {
    answer = await readAccountPayouts(
      providers,
      {
        payeeReference: account.providerPayeeReference,
        notBefore: new Date(account.readFrom.getTime() - settings.clockToleranceMs),
      },
      {
        correlationId: getContext()?.correlation_id ?? runtime.newId(),
        cancellation: NEVER_CANCELLED,
      },
    );
  } catch (error) {
    if (!isProviderFailure(error)) throw error;
    log(runtime, error.code);
  }
  if (!answer.complete) {
    count('payout_list_not_whole');
    return;
  }
  const settled = now.getTime() - settings.settlesAfterMs;
  let failure: unknown;
  for (const { status, amount, occurredAt, ...rest } of answer.payouts) {
    if (status === 'DECLINED' || amount === null || occurredAt.getTime() > settled) continue;
    const payout: Unknown = { ...rest, amount, occurredAt, shown: status };
    try {
      const judged = await database.transaction((tx) =>
        tellIfUnknown(runtime, tx, account, providers.provider, payout),
      );
      if (judged !== 'known') count(`payout_${judged}`);
    } catch (error) {
      // the others are told all the same
      failure ??= error;
    }
  }
  // somebody may not have been told: the look is not whole, and the list is read again soon
  if (failure !== undefined) throw failure as Error;
  await keep(true);
  count('payout_list_compared');
}

interface Unknown extends Omit<PayoutListItem, 'status' | 'amount'> {
  readonly amount: NonNullable<PayoutListItem['amount']>;
  readonly shown: 'PENDING' | 'SUCCEEDED';
}

async function tellIfUnknown(
  runtime: PayoutComparisonRuntime,
  tx: Transaction,
  account: AccountToCompare,
  provider: string,
  payout: Unknown,
): Promise<Judged> {
  const { providerReference } = payout;
  // the request first and the provider's object after it, as for a report
  const named =
    payout.operationId === null
      ? undefined
      : await lockPayoutRelease(runtime, tx, payout.operationId);
  await runtime.reconciliation.lockProviderObject(tx, provider, providerReference);
  if (
    (await runtime.payoutComparisons.isPayoutNamed(tx, { provider, providerReference })) ||
    (await isAnswered(tx, provider, providerReference))
  ) {
    return 'known';
  }
  // the payout's own data can be edited at the provider: a request of another company is not believed
  const release =
    named?.intent.payeeProviderReferenceId === account.payeeProviderReferenceId ? named : undefined;
  if (release?.payout.state === 'RELEASE_PENDING') {
    const requests = await runtime.releaseIntents.listReleaseIntents(tx, release.payout.id);
    if (requests.at(-1)?.operationId === release.intent.operationId) return 'waits';
  }
  const itemId =
    release === undefined
      ? await openUnmatched(runtime, tx)
      : await openItemForRelease(runtime, tx, release, 'PROVIDER_ANSWER_CONFLICT', {
          actor: RECONCILE_PROVIDER_FACTS_ACTOR,
        });
  await runtime.payoutComparisons.recordFound(tx, {
    provider,
    providerReference,
    payeeProviderReferenceId: account.payeeProviderReferenceId,
    operationId: release?.intent.operationId ?? null,
    shown: payout.shown,
    amount: payout.amount,
    occurredAt: payout.occurredAt,
    reconciliationItemId: itemId,
  });
  return 'found';
}

/** Whether an own answer to a request of Fixora names it, and not as one that failed. */
async function isAnswered(
  tx: Transaction,
  provider: string,
  providerReference: string,
): Promise<boolean> {
  const query = { provider, operation: 'createPayout', providerReference } as const;
  for (const operationId of await listCallsOfAnswer(tx, query)) {
    const answers = await listOwnAnswers(tx, operationId);
    if (answers.some((a) => a.providerReference === providerReference && a.state !== 'DECLINED')) {
      return true;
    }
  }
  return false;
}

async function openUnmatched(runtime: PayoutComparisonRuntime, tx: Transaction): Promise<string> {
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind: 'UNMATCHED_PAYOUT',
    // nothing is compared: Fixora has no amount for it
    difference: zero('USD'),
    detectedAt: runtime.clock(),
  });
  await handOver(runtime, tx, 'ComparePayouts', [], RECONCILE_PROVIDER_FACTS_ACTOR, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return item.id;
}

/** The code only: never a company, its account or a payout. */
function log(runtime: PayoutComparisonRuntime, code: string): void {
  try {
    runtime.logger.warn('commerce: a list of payouts was not compared', {
      operation: 'ComparePayouts',
      outcome: code,
    });
  } catch {
    // telemetry never fails the work
  }
}
