import type { Transaction } from '@fixora/platform-database';
import {
  type HoldListItem,
  type HoldsRead,
  latestClosedCallRead,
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
import {
  holdInDoubt,
  holdReadForGone,
  isHoldReportedCharged,
  namedHolds,
} from './provider-record.js';
import type { CommerceRuntime } from './runtime.js';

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

type Records = Pick<CommerceRuntime, 'payments' | 'providerEvents' | 'reconciliation' | 'intents'>;

/** The reports about the hold of this request, whether or not they name it. */
const reportsOf = (
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  payment: Payment,
  intent: ProviderCallIntent,
) =>
  runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'AUTHORIZATION',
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
    since: intent.createdAt,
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
  // an open one that was answered is settled by that answer
  if (intent.resolution === null && call.status !== 'UNKNOWN') return false;
  const doubt = await holdInDoubt(runtime, tx, intent);
  if (doubt === 'NUMBER_USED') return false;
  const said =
    doubt === 'DISAGREE' ||
    (await listOwnAnswers(tx, intent.operationId)).some(
      ({ state }) => state === 'SUCCEEDED' || state === 'PENDING',
    ) ||
    (await reportsOf(runtime, tx, payment, intent)).some(({ outcome }) => outcome === 'CONFIRMED');
  // nothing ever told of a hold: whether the request arrived at all is another question (`not-taken.ts`)
  if (!said) return false;
  return (
    (await holdReadForGone(runtime, tx, intent)) === undefined ||
    isStrayHoldReported(runtime, tx, payment, intent)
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
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'intents'>,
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
  const saidCharged =
    references.length > 0 &&
    ((await runtime.providerEvents.hasReportedCharge(tx, {
      paymentId: payment.id,
      provider,
      operationIds: [intent.operationId],
      holdReferences: references,
      since: null,
    })) ||
      (await runtime.providerEvents.isDisputedCharge(tx, { provider, references })));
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
 * somebody else's.
 */
export async function isListWithoutDoubt(
  runtime: Pick<CommerceRuntime, 'intents'>,
  tx: Transaction,
  { operationId }: Pick<ProviderCallIntent, 'operationId'>,
  { listed }: Pick<HoldsRead, 'listed'>,
): Promise<boolean> {
  if (!listed.complete) return false;
  for (const hold of listed.holds) {
    if (hold.operationId === operationId || !(await isOfOtherRequest(runtime, tx, hold))) {
      return false;
    }
  }
  return true;
}

/**
 * What the provider told of a hold of an ended request since the read that ended its payment (G-COM-005-15):
 * `NONE`; `OPEN`, news that no person has dealt with; `CLOSED`, a person closed the item about it since. News is
 * a hold that the read did not show, whenever its report was saved, and any later one without its name. A repeat
 * about a hold that was seen gone is none: such a hold never comes back. `undefined` when no such read ended it.
 */
export async function holdNewsAfterTheEnd(
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'intents' | 'payments'>,
  tx: Transaction,
  request: Pick<
    ProviderCallIntent,
    'operationId' | 'paymentId' | 'providerOperation' | 'resolution' | 'notTakenAt'
  >,
  items: readonly ReconciliationItem[],
): Promise<'NONE' | 'OPEN' | 'CLOSED' | undefined> {
  if (request.providerOperation !== 'authorize' || request.resolution === 'APPLIED') {
    return undefined;
  }
  const payment = await runtime.payments.loadPayment(tx, request.paymentId);
  if (payment === undefined) return undefined;
  const reports = (
    await runtime.providerEvents.listRequestReports(tx, {
      provider: payment.provider,
      subject: 'AUTHORIZATION',
      operationIds: [request.operationId],
      providerReference: null,
    })
  ).filter((report) => report.outcome !== 'DECLINED');
  const seen = new Set<string | null>();
  let since: Date;
  if (request.notTakenAt !== null) {
    const read = await runtime.intents.latestNotTakenCheck(tx, request.operationId);
    if (read?.holdGone !== true) return undefined;
    since = read.startedAt;
    for (const reference of read.shownHolds) seen.add(reference);
  } else {
    // one hold was read by its reference: the only one that anything had named by then, so an answer's, or
    // else that of the first report
    const read = await latestClosedCallRead(tx, request.operationId);
    if (read?.finding !== 'DECLINED') return undefined;
    since = read.readAt;
    for (const { providerReference } of await listOwnAnswers(tx, request.operationId)) {
      if (providerReference !== null) seen.add(providerReference);
    }
    if (seen.size === 0) {
      const [first] = reports
        .filter(({ providerReference }) => providerReference !== null)
        .sort((a, b) => a.storedAt.getTime() - b.storedAt.getTime());
      if (first !== undefined) seen.add(first.providerReference);
    }
  }
  const news = reports.filter(({ providerReference, storedAt }) =>
    providerReference === null ? storedAt >= since : !seen.has(providerReference),
  );
  if (news.length === 0) return 'NONE';
  const last = Math.max(...news.map((report) => report.storedAt.getTime()));
  return items.some(
    (item) =>
      item.kind === 'PROVIDER_ANSWER_CONFLICT' &&
      item.status === 'RESOLVED' &&
      item.updatedAt.getTime() >= last,
  )
    ? 'CLOSED'
    : 'OPEN';
}

async function isOfOtherRequest(
  runtime: Pick<CommerceRuntime, 'intents'>,
  tx: Transaction,
  { operationId }: HoldListItem,
): Promise<boolean> {
  if (operationId === null || !isUuid(operationId)) return false;
  return (await runtime.intents.loadIntent(tx, operationId))?.providerOperation === 'authorize';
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
  read: Pick<NotTakenCheck, 'startedAt' | 'shownHolds'>,
): Promise<boolean> {
  if (await isHoldReportedCharged(runtime, tx, intent)) return true;
  // by its name, not by its time: a report can be saved after the read by a transaction that began before it
  const shown = new Set(read.shownHolds);
  const named = await namedHolds(runtime, tx, payment, intent);
  if (named.some((reference) => !shown.has(reference))) return true;
  if ((await readUncomparedAnswer(tx, intent.operationId))?.conflict === true) return true;
  if (await runtime.providerEvents.hasReportOfCall(tx, intent.operationId, read.startedAt)) {
    return true;
  }
  // one that names no request counts too, also when it names only a hold of this one
  return runtime.providerEvents.hasUnplacedHoldReport(tx, {
    provider: payment.provider,
    since: read.startedAt,
    except: [],
  });
}
