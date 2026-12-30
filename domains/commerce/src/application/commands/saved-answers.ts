import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';
import {
  type UncomparedAnswer,
  hasUncomparedRecord,
  listUncomparedAnswers,
  listUncomparedRecords,
  markAnswerCompared,
  readPaymentCall,
  readUncomparedAnswer,
} from '@fixora/platform-payments';

import type {
  CustomerReferenceIntentRepository,
  PayeeOnboardingIntentRepository,
  PayoutReleaseIntent,
  ProviderCallIntent,
} from '../../domain/aggregates/model.js';
import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import { applyOutcome, compareOnResolvedIntent, openUnlinkedItem } from './advance.js';
import { hasOpenConflict, openHeldItem } from './held-asks.js';
import {
  applyPayoutOutcome,
  compareOnResolvedRelease,
  openItemForRelease,
} from './payout-advance.js';
import { type PayoutRuntime, closedAfterAnswer } from './payout-commands.js';
import { requireDatabase } from './runtime.js';
import { RECONCILE_PAYMENTS_SETTINGS, type SweepRun, type SweepSummary } from './sweep.js';

/**
 * `ReconcilePayments`, the saved answers (G-COM-002-13; ADR-0019 PC-9, clarification 2026-12-24): the
 * provider's own answer that nobody compared with what Commerce recorded, because the process stopped
 * or the database failed after the answer was saved. Each is compared once, under its request's lock,
 * exactly as the advance would have done; a contradiction opens one item for a person. No provider is
 * called, no money moves and no state changes.
 *
 * The mark and what is done about the answer commit together. So two sweeps, or a sweep and the call's
 * own advance, deal with an answer once, and an item a person closed is not opened again for it.
 *
 * A request that is still open is left alone unless its answer is a contradiction: the sweep of open
 * requests, or the person who holds its item, applies the answer.
 */
export const SAVED_ANSWERS_SETTINGS = Object.freeze({
  /** Pages one run reads for payments and for payouts, each of the sweep's batch. */
  pages: 10,
  /** An answer that still cannot be compared this long after it was saved goes to a person. */
  givingUpMs: 60 * 60 * 1000,
});

const PAYMENT_CALLS = [
  'authorize',
  'adjustAuthorization',
  'replaceAuthorization',
  'capture',
  'refund',
  'releaseAuthorization',
] as const;
const PAYOUT_CALLS = ['createPayout'] as const;

export interface SavedAnswersRuntime extends PayoutRuntime {
  readonly customerReferences: CustomerReferenceIntentRepository;
  readonly onboardingIntents: PayeeOnboardingIntentRepository;
}

type Page = Parameters<typeof listUncomparedAnswers>[1];
const answersOf =
  (operations: Page['operations']) => (tx: Transaction, page: Omit<Page, 'operations'>) =>
    listUncomparedAnswers(tx, { operations, ...page });

export async function compareSavedAnswersSweep(
  runtime: SavedAnswersRuntime,
  run: SweepRun = {},
): Promise<SweepSummary> {
  if (getContext() !== undefined) return sweep(runtime, run);
  return runWithContext({ correlation_id: runtime.newId() }, () => sweep(runtime, run));
}

async function sweep(runtime: SavedAnswersRuntime, run: SweepRun): Promise<SweepSummary> {
  const database = requireDatabase(runtime);
  const now = run.now ?? runtime.clock();
  const savedBefore = new Date(
    now.getTime() - (run.marginMs ?? RECONCILE_PAYMENTS_SETTINGS.marginMs),
  );
  const limit = run.batch ?? RECONCILE_PAYMENTS_SETTINGS.batch;
  const outcomes: Record<string, number> = {};
  const count = (key: string): void => {
    outcomes[key] = (outcomes[key] ?? 0) + 1;
  };
  const codes = new Set<string>();
  let examined = 0;
  let interrupted = false;
  const parts = [
    [answersOf(PAYMENT_CALLS), comparePaymentAnswer, handPaymentAnswerToPerson],
    [answersOf(PAYOUT_CALLS), comparePayoutAnswer, handPayoutAnswerToPerson],
    [recordsOf('createCustomerReference'), tellCustomerRecord, undefined],
    [recordsOf('onboardPayee'), tellPayeeAccount, undefined],
  ] as const;
  for (const [list, compare, handToPerson] of parts) {
    let after: string | null = null;
    for (let page = 0; page < SAVED_ANSWERS_SETTINGS.pages && !interrupted; page += 1) {
      let listed: Awaited<ReturnType<typeof listUncomparedAnswers>>;
      try {
        const from: string | null = after;
        listed = await database.transaction((tx) => list(tx, { savedBefore, limit, after: from }));
      } catch (error) {
        // the rest of the run still takes place: this step comes first and must not stop it
        count('answer_failed');
        codes.add(isAppError(error) ? error.code : 'INTERNAL');
        break;
      }
      for (const answer of listed.answers) {
        if (run.shouldStop?.() === true) {
          interrupted = true;
          break;
        }
        try {
          const done = await database.transaction((tx) => compare(runtime, tx, answer.operationId));
          count(done);
          // the sweep of open requests counts the one left to it
          if (done !== 'answer_request_open') examined += 1;
        } catch (error) {
          // counted and left for the next run; the rows after it are still compared
          examined += 1;
          count('answer_failed');
          codes.add(isAppError(error) ? error.code : 'INTERNAL');
          if (
            // telling a person is all there is to do about a record: there is nothing else to try
            handToPerson === undefined ||
            now.getTime() - answer.savedAt.getTime() < SAVED_ANSWERS_SETTINGS.givingUpMs
          ) {
            continue;
          }
          try {
            const told = await database.transaction((tx) =>
              handToPerson(runtime, tx, answer.operationId),
            );
            if (told) count('answer_item_not_compared');
          } catch {
            // no request to name, or the database is away: the run stays `partial` until it works
            count('answer_handoff_failed');
          }
        }
      }
      after = listed.next;
      if (after === null) break;
    }
  }
  if (codes.size > 0) {
    try {
      // counts and stable codes only, never an id
      runtime.logger.warn('commerce reconcile-payments: saved answers were not compared', {
        operation: 'ReconcilePayments',
        failed: outcomes.answer_failed ?? 0,
        error_codes: [...codes].sort().join(','),
      });
    } catch {
      // telemetry never fails the work it observes
    }
  }
  return Object.freeze({ examined, outcomes: Object.freeze(outcomes), interrupted });
}

const CONFLICT_KIND = 'PROVIDER_ANSWER_CONFLICT';

const recordsOf =
  (operation: Parameters<typeof listUncomparedRecords>[1]['operation']) =>
  (tx: Transaction, page: Omit<Page, 'operations'>) =>
    listUncomparedRecords(tx, { operation, ...page });

/**
 * G-COM-002-28: the provider named a second, different customer record or company account, and the
 * server stopped before a person was told. One item now, under the ask's lock, whether the ask ended
 * or not. Nothing is chosen between the two: what is stored stays, and nothing new is stored.
 */
async function tellRecord(
  runtime: SavedAnswersRuntime,
  tx: Transaction,
  ask: { readonly operationId: string; readonly paymentId: string | null } | undefined,
): Promise<string> {
  if (ask === undefined) throw new Error('saved answers: a record call without its request');
  // read under the lock: the call's own step, a person or another sweep may have told them since
  if (!(await hasUncomparedRecord(tx, ask.operationId))) return 'answer_already_compared';
  const known = await hasOpenConflict(runtime, tx, ask.operationId);
  await openHeldItem(
    runtime,
    tx,
    ask,
    CONFLICT_KIND,
    'ReconcilePayments',
    RECONCILE_PAYMENTS_ACTOR,
  );
  return itemOr(!known);
}

const tellCustomerRecord = async (
  runtime: SavedAnswersRuntime,
  tx: Transaction,
  operationId: string,
): Promise<string> =>
  tellRecord(runtime, tx, await runtime.customerReferences.lockIntent(tx, operationId));

async function tellPayeeAccount(
  runtime: SavedAnswersRuntime,
  tx: Transaction,
  operationId: string,
): Promise<string> {
  const ask = await runtime.onboardingIntents.lockOnboardingIntent(tx, operationId);
  return tellRecord(runtime, tx, ask && { operationId, paymentId: null });
}

/**
 * An answer from before answers were kept carries no mark, although Commerce may have dealt with it:
 * it did when the request was closed after the answer was saved (by the answer itself, or by a report
 * that was compared with it), and it told a person when a conflict item exists, open or closed.
 */
async function dealtWithBefore(
  runtime: PayoutRuntime,
  tx: Transaction,
  answer: UncomparedAnswer,
  intent: ProviderCallIntent | PayoutReleaseIntent,
): Promise<boolean> {
  if (!answer.carriedOver) return false;
  if (closedAfterAnswer(intent, answer)) return true;
  return runtime.reconciliation.hasItemOfOperation(tx, intent.operationId, CONFLICT_KIND);
}

/** The recorded result as the advance would hold it, or `undefined` when it was compared meanwhile. */
async function savedOutcome(tx: Transaction, operationId: string) {
  const answer = await readUncomparedAnswer(tx, operationId);
  if (answer === undefined) return undefined;
  const result = await readPaymentCall(tx, operationId);
  if (result === undefined) throw new Error('saved answers: an answer without its call record');
  const outcome = { kind: 'RESULT', result, replayed: true, conflict: answer.conflict } as const;
  return { answer, outcome };
}

/**
 * An answer that cannot be compared, run after run, is treated as a contradiction: one item for a
 * person, who compares at the provider, and the mark, so that it is told once. Until that item is
 * closed nothing new is sent. A request that is still open is left to the sweep of open requests.
 */
async function handPaymentAnswerToPerson(
  runtime: PayoutRuntime,
  tx: Transaction,
  operationId: string,
): Promise<boolean> {
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent === undefined) throw new Error('saved answers: a payment call without its request');
  if (intent.resolution === null) return false;
  if ((await markAnswerCompared(tx, operationId)) !== 'MARKED') return false;
  await openUnlinkedItem(runtime, tx, intent, CONFLICT_KIND, { actor: RECONCILE_PAYMENTS_ACTOR });
  return true;
}

async function handPayoutAnswerToPerson(
  runtime: PayoutRuntime,
  tx: Transaction,
  operationId: string,
): Promise<boolean> {
  const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
  if (intent === undefined) throw new Error('saved answers: a payout call without its request');
  if (intent.resolution === null) return false;
  if ((await markAnswerCompared(tx, operationId)) !== 'MARKED') return false;
  const { reconciliation } = runtime;
  const open = await reconciliation.findOpenItemOfOperation(tx, operationId, CONFLICT_KIND);
  if (open !== undefined) return false;
  const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
  if (payout === undefined) throw new Error('saved answers: the request names no payout');
  await openItemForRelease(runtime, tx, { intent, payout }, CONFLICT_KIND, {
    actor: RECONCILE_PAYMENTS_ACTOR,
  });
  return true;
}

const itemOr = (opened: boolean): string => (opened ? 'answer_item_conflict' : 'answer_compared');

async function comparePaymentAnswer(
  runtime: PayoutRuntime,
  tx: Transaction,
  operationId: string,
): Promise<string> {
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent === undefined) throw new Error('saved answers: a payment call without its request');
  // read under the lock: the call's own advance, or another sweep, may have compared it since the list
  const saved = await savedOutcome(tx, operationId);
  if (saved === undefined) return 'answer_already_compared';
  const run = { actor: RECONCILE_PAYMENTS_ACTOR, recordOnly: true };
  if (intent.resolution === null) {
    if (!saved.outcome.conflict) return 'answer_request_open';
    await applyOutcome(runtime, tx, operationId, saved.outcome, run);
    return itemOr(true);
  }
  const dealtWith = await dealtWithBefore(runtime, tx, saved.answer, intent);
  await markAnswerCompared(tx, operationId);
  if (dealtWith) return 'answer_marked_only';
  return itemOr(await compareOnResolvedIntent(runtime, tx, intent, saved.outcome, run));
}

async function comparePayoutAnswer(
  runtime: PayoutRuntime,
  tx: Transaction,
  operationId: string,
): Promise<string> {
  const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
  if (intent === undefined) throw new Error('saved answers: a payout call without its request');
  const saved = await savedOutcome(tx, operationId);
  if (saved === undefined) return 'answer_already_compared';
  const actor = RECONCILE_PAYMENTS_ACTOR;
  if (intent.resolution === null) {
    if (!saved.outcome.conflict) return 'answer_request_open';
    await applyPayoutOutcome(runtime, tx, operationId, saved.outcome, actor, true);
    return itemOr(true);
  }
  const dealtWith = await dealtWithBefore(runtime, tx, saved.answer, intent);
  await markAnswerCompared(tx, operationId);
  if (dealtWith) return 'answer_marked_only';
  return itemOr(await compareOnResolvedRelease(runtime, tx, intent, saved.outcome, actor));
}
