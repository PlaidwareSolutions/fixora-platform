import type { Transaction } from '@fixora/platform-database';
import {
  type HoldListItem,
  type HoldsRead,
  type PaymentProviderFact,
  latestClosedCallRead,
  listHoldReads,
  listOwnAnswers,
  readPaymentCall,
  readUncomparedAnswer,
} from '@fixora/platform-payments';

import type {
  NotTakenCheck,
  Payment,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { holdSubjectOf, leavesOpen, makesHold, namedHolds, reportsCountFrom } from './holds.js';
import { holdInDoubt, holdReadForGone, isHoldReportedCharged } from './provider-record.js';
import type { CommerceRuntime } from './runtime.js';
import { severalHoldsOf, unsettledHoldsOf } from './several-holds.js';

/**
 * The way out for a first hold when no single hold can be asked about (FIX-COM-005 box 4; G-COM-005-15): two
 * different ones were named, one was reported without a reference, or the provider reported another one that names
 * no request of Fixora. One that is gone says nothing about the others, so the homeowner's whole list of holds
 * since the request is read. It counts only when it was read to its end and every hold in it that can be of
 * this request is gone and was never charged. One staff member asks, another one confirms
 * (`ReconcilePayment READ`, `CONFIRM_NOT_TAKEN`), and the payment ends. Nothing is sent and no money moves.
 *
 * The list is that of this homeowner. A request whose number had carried another one is therefore never served:
 * that one may have been for somebody else, whose holds are not in it (G-COM-005-29).
 */

type Records = Pick<
  CommerceRuntime,
  'payments' | 'providerEvents' | 'reconciliation' | 'intents' | 'keptHolds'
>;

/** The reports about the hold of this request, whether or not they name it. */
const reportsOf = (
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'provider'>,
  intent: Pick<ProviderCallIntent, 'operationId' | 'providerOperation'>,
) =>
  runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: holdSubjectOf(intent),
    operationIds: [intent.operationId],
    providerReference: null,
  });

/**
 * Whether the provider reported, since this request, a hold that names neither a request of Fixora nor a hold
 * of this one. Nobody can say whose it is, so one person's look at the one known hold does not end the payment.
 */
export const isStrayHoldReported = async (
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'intents'>,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
): Promise<boolean> =>
  runtime.providerEvents.hasUnplacedHoldReport(tx, {
    provider: payment.provider,
    since: intent.askedOrder,
    except: await namedHolds(runtime, tx, payment, intent),
  });

/** Whether this request can only be ended by a look at every hold of the homeowner. */
export async function needsEveryHold(
  runtime: Records,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (intent.providerOperation !== 'authorize' || intent.notTakenAt !== null) return false;
  if (intent.resolution === 'APPLIED') return false;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  if (payment?.state !== 'AUTHORIZATION_PENDING') return false;
  const call = await readPaymentCall(tx, intent.operationId);
  if (call?.operation !== 'authorize') return false;
  // an open one that was answered is settled by that answer. "Pending" settles nothing, and neither does an answer
  // that was lost and found later: with one hold that one is asked about by its name, or confirmed as it was found.
  // With more of them, or with "pending" and a reported one that names no request, what became of it says nothing
  // about the others, and the list shows them all (G-COM-005-48, G-COM-005-51)
  if (intent.resolution === null && call.status !== 'UNKNOWN') {
    if (!leavesOpen(call)) return false;
    const named = new Set(await namedHolds(runtime, tx, payment, intent));
    const isBesideStray = async () =>
      call.status === 'PENDING' && (await isStrayHoldReported(runtime, tx, payment, intent));
    if (named.size < 2 && !(await isBesideStray())) return false;
  }
  const doubt = await holdInDoubt(runtime, tx, intent);
  if (doubt === 'NUMBER_USED') return false;
  // something said that one of its holds was charged: each is asked about by itself first (`several-holds.ts`)
  if ((await unsettledHoldsOf(runtime, tx, payment, intent)).length > 0) return false;
  const said =
    doubt === 'DISAGREE' ||
    (await listOwnAnswers(tx, intent.operationId)).some(
      ({ state }) => state === 'SUCCEEDED' || state === 'PENDING',
    ) ||
    // one without an amount tells of a hold too (G-COM-005-51)
    (await reportsOf(runtime, tx, payment, intent)).some(({ outcome }) => outcome !== 'DECLINED');
  // nothing ever told of a hold: whether the request arrived at all is another question (`not-taken.ts`)
  if (!said) return false;
  return (
    (await holdReadForGone(runtime, tx, intent)) === undefined ||
    isStrayHoldReported(runtime, tx, payment, intent)
  );
}

/**
 * Whether the lost answer to this open request for a hold was found later while more than one hold is named for it
 * (G-COM-005-51). What was found is about one of them, so no one person confirms it: two people look at every hold,
 * or at each by itself.
 */
export async function isFoundBesideAnother(
  runtime: Records,
  tx: Transaction,
  intent: ProviderCallIntent,
): Promise<boolean> {
  if (!makesHold(intent) || intent.resolution !== null) return false;
  const call = await readPaymentCall(tx, intent.operationId);
  if (call === undefined || !('fact' in call) || call.fact?.needsConfirmation !== true)
    return false;
  if (call.status === 'UNKNOWN') return false;
  const payment = await runtime.payments.loadPayment(tx, intent.paymentId);
  return (
    (await severalHoldsOf(runtime, tx, payment, intent)).length > 0 ||
    needsEveryHold(runtime, tx, intent)
  );
}

export interface EveryHoldShown {
  readonly allGone: boolean;
  /** The list shows a hold that may be this request's, and that may still stand or was charged. */
  readonly showsRequest: boolean;
  /** The holds of this request in it, kept with the read: a charge may be reported of one that nothing else named. */
  readonly ofRequest: readonly string[];
}

/**
 * What the homeowner's list says about this request. Read under the locks of the request and the payment, so that
 * every hold that was named meanwhile counts:
 *
 * - every hold that something named is in it, and gone. One that is not in it is somewhere Fixora did not look;
 * - every hold in it that carries the request's number is gone;
 * - every other hold in it carries the number of another request of Fixora, which has its own rules. One that
 *   carries none stops it, also when it is gone: nobody can say what it was for;
 * - it shows at least one hold of this request. Something told of one, so a list without any is not the right one.
 */
export async function judgeEveryHold(
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'intents' | 'keptHolds'>,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  { listed }: Pick<HoldsRead, 'listed'>,
): Promise<EveryHoldShown> {
  if (!listed.complete) return { allGone: false, showsRequest: false, ofRequest: [] };
  const { holds } = listed;
  const named = new Set(await namedHolds(runtime, tx, payment, intent));
  const isOurs = (hold: HoldListItem): boolean =>
    hold.operationId === intent.operationId || named.has(hold.providerReference);
  const unknown: HoldListItem[] = [];
  for (const hold of holds) {
    if (!isOurs(hold) && !(await isOfOtherRequest(runtime, tx, hold))) unknown.push(hold);
  }
  const ours = holds.filter(isOurs);
  const provider = payment.provider;
  const references = ours.map((hold) => hold.providerReference);
  // a first request: the payment has no other hold than these. What two people set aside about one of them does
  // not count for that one (`several-holds.ts`)
  const isReported = async (reference: string): Promise<boolean> =>
    runtime.providerEvents.hasReportedCharge(tx, {
      paymentId: payment.id,
      provider,
      operationIds: [intent.operationId],
      holdReferences: [reference],
      otherHolds: references.filter((other) => other !== reference),
      since: (await reportsCountFrom(runtime, tx, payment.id, [intent], reference))?.order ?? null,
    });
  let saidCharged =
    references.length > 0 &&
    (await runtime.providerEvents.isDisputedCharge(tx, { provider, references }));
  for (const reference of references) saidCharged ||= await isReported(reference);
  const shown = new Set(references);
  return {
    allGone:
      ours.length > 0 &&
      ours.every((hold) => hold.gone) &&
      [...named].every((reference) => shown.has(reference)) &&
      unknown.length === 0 &&
      !saidCharged,
    showsRequest: [...ours, ...unknown].some((hold) => !hold.gone) || saidCharged,
    ofRequest: references,
  };
}

/**
 * For a request of which nothing ever told, while a hold was reported that names no request: whether the
 * homeowner's list, read to its end, shows only holds of other requests of Fixora. The reported one is then
 * somebody else's, or it is `goneHold`: the one of this request that was just seen cancelled (G-COM-005-46).
 */
export async function isListWithoutDoubt(
  runtime: Pick<CommerceRuntime, 'intents'>,
  tx: Transaction,
  { operationId }: Pick<ProviderCallIntent, 'operationId'>,
  { listed }: Pick<HoldsRead, 'listed'>,
  goneHold: string | null,
): Promise<boolean> {
  if (!listed.complete) return false;
  for (const hold of listed.holds) {
    if (hold.gone && hold.providerReference === goneHold) continue;
    if (hold.operationId === operationId || !(await isOfOtherRequest(runtime, tx, hold))) {
      return false;
    }
  }
  return true;
}

type EndedRequest = Pick<
  ProviderCallIntent,
  'operationId' | 'paymentId' | 'providerOperation' | 'resolution' | 'notTakenAt'
>;
type EndRecords = Pick<CommerceRuntime, 'providerEvents' | 'intents' | 'payments' | 'keptHolds'>;

/**
 * Whether this check showed the hold gone that the request itself made, or every one of them. For a new hold in place
 * of an earlier one it is told by the hold that the check kept, never by `holdGone`: that says that the payment has no
 * hold any more, and the earlier one still counts (G-COM-005-46).
 */
export const showsOwnHoldGone = (
  { providerOperation }: Pick<ProviderCallIntent, 'providerOperation'>,
  check: Pick<NotTakenCheck, 'nothingTaken' | 'holdGone' | 'shownHolds'>,
): boolean =>
  check.holdGone ||
  (providerOperation === 'replaceAuthorization' &&
    check.nothingTaken &&
    check.shownHolds.length > 0);

/**
 * Whether this report only repeats what two people settled the request with: that this very hold is gone
 * (G-COM-005-46). It failed, or it is told of without an amount. With an amount it stands, and that is news.
 */
export async function isKnownGone(
  runtime: Pick<CommerceRuntime, 'intents'>,
  tx: Transaction,
  intent: ProviderCallIntent | undefined,
  fact: Pick<PaymentProviderFact, 'subject' | 'outcome' | 'amount' | 'providerReference'>,
): Promise<boolean> {
  const { subject, providerReference } = fact;
  if (intent === undefined || !makesHold(intent) || intent.notTakenAt === null) return false;
  if (subject !== 'AUTHORIZATION' && subject !== holdSubjectOf(intent)) return false;
  if (fact.outcome !== 'DECLINED' && fact.amount !== null) return false;
  const check = await runtime.intents.latestNotTakenCheck(tx, intent.operationId);
  return (
    check !== undefined &&
    showsOwnHoldGone(intent, check) &&
    providerReference !== null &&
    check.shownHolds.includes(providerReference)
  );
}

/**
 * The holds of an ended request that were seen gone when it ended, when that read was made, and what the
 * provider reported about the request; `undefined` when no such read ended it. A raise never ends this way. A new
 * hold in place of an earlier one only by two people who saw it cancelled (G-COM-005-46); the earlier one stays.
 */
async function goneAtTheEnd(runtime: EndRecords, tx: Transaction, request: EndedRequest) {
  if (request.resolution !== 'RECONCILIATION') return undefined;
  if (
    request.providerOperation !== 'authorize' &&
    (request.providerOperation !== 'replaceAuthorization' || request.notTakenAt === null)
  ) {
    return undefined;
  }
  const payment = await runtime.payments.loadPayment(tx, request.paymentId);
  if (payment === undefined) return undefined;
  const reports = (await reportsOf(runtime, tx, payment, request)).filter(
    (report) => report.outcome !== 'DECLINED',
  );
  if (request.notTakenAt !== null) {
    const read = await runtime.intents.latestNotTakenCheck(tx, request.operationId);
    if (read === undefined || !showsOwnHoldGone(request, read)) return undefined;
    return { since: read.startedOrder, seen: new Set(read.shownHolds), reports };
  }
  // one hold was read by its reference: the only one that anything had named by then, so an answer's, or else
  // that of the first report
  const read = await latestClosedCallRead(tx, request.operationId);
  if (read?.finding !== 'DECLINED') return undefined;
  const named = (list: readonly { readonly providerReference: string | null }[]): string[] =>
    list.flatMap(({ providerReference }) =>
      providerReference === null ? [] : [providerReference],
    );
  const answered = named(await listOwnAnswers(tx, request.operationId));
  const seen = new Set(answered.length > 0 ? answered : named(reports).slice(0, 1));
  // or each was read by itself, and two people confirmed that it is gone (`several-holds.ts`)
  const byTwo = new Set(
    (await runtime.keptHolds.listFalseChargeReads(tx, payment.id)).map((r) => r.providerReadId),
  );
  for (const { id, reference, gone } of await listHoldReads(tx, request.operationId)) {
    if (reference !== null && gone && byTwo.has(id)) seen.add(reference);
  }
  return { since: read.readOrder, seen, reports };
}

/**
 * What the provider told of a hold of an ended request since the read that ended its payment (G-COM-005-15):
 * `NONE`; `OPEN`, news that no person has dealt with; `CLOSED`, a person closed the item about it since. News is
 * a hold that the read did not show, whenever its report was saved, and any later one without its name.
 * `undefined` when no such read ended it.
 *
 * When no item about the news is open, the regular check opens one of its own kind, and closing that one counts as
 * well. One from before the read does not: the confirmation closed it.
 */
export async function holdNewsAfterTheEnd(
  runtime: EndRecords,
  tx: Transaction,
  request: EndedRequest,
  items: readonly ReconciliationItem[],
): Promise<'NONE' | 'OPEN' | 'CLOSED' | undefined> {
  const end = await goneAtTheEnd(runtime, tx, request);
  if (end === undefined) return undefined;
  const news = end.reports.filter(({ providerReference, storedOrder }) =>
    providerReference === null ? storedOrder >= end.since : !end.seen.has(providerReference),
  );
  if (news.length === 0) return 'NONE';
  // closing began after it by both: the clock knows when the closing's transaction began, the counter whether
  // the clock was set back (G-COM-005-39)
  const lastAt = Math.max(...news.map((report) => report.storedAt.getTime()));
  const last = Math.max(...news.map((report) => report.storedOrder));
  return items.some(
    (item) =>
      (item.kind === 'PROVIDER_ANSWER_CONFLICT' ||
        (item.kind === 'PROVIDER_OUTCOME_UNKNOWN' && item.openedOrder >= end.since)) &&
      item.status === 'RESOLVED' &&
      item.updatedAt.getTime() >= lastAt &&
      item.closedOrder !== null &&
      item.closedOrder > last,
  )
    ? 'CLOSED'
    : 'OPEN';
}

/**
 * Whether this item was closed too early: something was told of a hold after the closing began, and a closing that
 * begins now would count for it. The person has not seen that report, so they look and close again. The item is
 * closed in this transaction already, under the lock of the request.
 */
export async function isClosedBeforeNews(
  runtime: EndRecords & Pick<CommerceRuntime, 'reconciliation'>,
  tx: Transaction,
  request: EndedRequest,
  itemId: string,
): Promise<boolean> {
  const items = await runtime.reconciliation.listItemsOfOperation(tx, request.operationId);
  if ((await holdNewsAfterTheEnd(runtime, tx, request, items)) !== 'OPEN') return false;
  const last = new Date(8.64e15);
  const later = items.map((item) =>
    item.id === itemId ? { ...item, updatedAt: last, closedOrder: Number.MAX_SAFE_INTEGER } : item,
  );
  return (await holdNewsAfterTheEnd(runtime, tx, request, later)) === 'CLOSED';
}

async function isOfOtherRequest(
  runtime: Pick<CommerceRuntime, 'intents'>,
  tx: Transaction,
  { operationId }: HoldListItem,
): Promise<boolean> {
  if (operationId === null || !isUuid(operationId)) return false;
  const other = (await runtime.intents.loadIntent(tx, operationId))?.providerOperation;
  // a new hold in place of an earlier one is asked for under a number of its own
  return other === 'authorize' || other === 'replaceAuthorization';
}

/**
 * Whether anything came since that read began, or says that a hold of the request was charged. The read is then
 * older news, and another one is needed. The caller holds the locks of the request and the payment.
 */
export async function isHoldNewsSince(
  runtime: Pick<CommerceRuntime, 'payments' | 'providerEvents' | 'keptHolds' | 'intents'>,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
  read: Pick<NotTakenCheck, 'startedOrder' | 'shownHolds'>,
): Promise<boolean> {
  if (await isHoldReportedCharged(runtime, tx, intent)) return true;
  // by its name, not by its time: a report can be saved after the read by a transaction that began before it
  const shown = new Set(read.shownHolds);
  const named = await namedHolds(runtime, tx, payment, intent);
  if (named.some((reference) => !shown.has(reference))) return true;
  if ((await readUncomparedAnswer(tx, intent.operationId))?.conflict === true) return true;
  if (await runtime.providerEvents.hasReportOfCall(tx, intent.operationId, read.startedOrder)) {
    return true;
  }
  // one that names no request counts too, also when it names only a hold of this one
  return runtime.providerEvents.hasUnplacedHoldReport(tx, {
    provider: payment.provider,
    since: read.startedOrder,
    except: [],
  });
}
