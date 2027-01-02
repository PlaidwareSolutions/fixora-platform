import type { Transaction } from '@fixora/platform-database';
import {
  type EventOrder,
  closedCallShowedCharge,
  listHoldReads,
  listOwnAnswers,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type {
  Payment,
  PaymentAuthorization,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * The holds of one payment (ADR-0023 RH-14). A payment has more than one when a new hold took the place of an
 * earlier one, or when the provider made a new one for another amount than asked. What is said about one of them
 * says nothing about the other, so each is asked about at the provider, and each doubt is settled, by itself.
 */
export interface PaymentHold {
  /** The provider's reference of the hold; a raise keeps it. */
  readonly reference: string | null;
  /** What Fixora recorded of it: the hold, and one row for each raise. Empty: it was never recorded. */
  readonly rows: readonly PaymentAuthorization[];
  /** The requests that made it. */
  readonly madeBy: readonly ProviderCallIntent[];
  /** Every request about it: those that made it, and those to charge or to free it. */
  readonly requests: readonly ProviderCallIntent[];
}

/** Whether the request asks for a hold of its own; a raise changes one that stands. */
export const makesHold = (intent: Pick<ProviderCallIntent, 'providerOperation'>): boolean =>
  intent.providerOperation === 'authorize' || intent.providerOperation === 'replaceAuthorization';

/** What the provider's reports call the hold of this request. */
export const holdSubjectOf = (
  intent: Pick<ProviderCallIntent, 'providerOperation'>,
): 'AUTHORIZATION' | 'AUTHORIZATION_REPLACEMENT' =>
  intent.providerOperation === 'replaceAuthorization'
    ? 'AUTHORIZATION_REPLACEMENT'
    : 'AUTHORIZATION';

/**
 * Whether what is recorded of the call of an open request leaves the request open: its answer was lost, it is
 * "pending", or it was found later, by a look or in a report, so that a person must confirm it. An answer of the
 * call's own settles the request (G-COM-005-48, G-COM-005-51).
 */
export const leavesOpen = (
  call: NonNullable<Awaited<ReturnType<typeof readPaymentCall>>>,
): boolean =>
  call.status === 'UNKNOWN' ||
  call.status === 'PENDING' ||
  ('fact' in call && call.fact?.needsConfirmation === true);

/** Every hold that an answer to this request, a report about it, or a list that staff asked for names. */
export async function namedHolds(
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'intents'>,
  tx: Transaction,
  payment: Pick<Payment, 'provider'>,
  intent: ProviderCallIntent,
): Promise<readonly string[]> {
  const call = await readPaymentCall(tx, intent.operationId);
  const named = [
    call !== undefined && 'fact' in call ? call.fact : null,
    ...(await listOwnAnswers(tx, intent.operationId)),
    ...(await runtime.providerEvents.listRequestReports(tx, {
      provider: payment.provider,
      subject: holdSubjectOf(intent),
      operationIds: [intent.operationId],
      providerReference: null,
    })),
  ];
  return [
    ...named.flatMap((n) => {
      const reference = n?.providerReference ?? null;
      return reference === null ? [] : [reference];
    }),
    ...(await runtime.intents.listShownHolds(tx, intent.operationId)),
  ];
}

/**
 * Whether anything but a decline names another hold for this request than the one its call is recorded with
 * (G-COM-005-51). What became of the recorded one says nothing about that one, so it may stand on the card.
 */
export async function isOtherHoldNamed(
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'intents'>,
  tx: Transaction,
  payment: Pick<Payment, 'provider'>,
  intent: ProviderCallIntent,
): Promise<boolean> {
  const call = await readPaymentCall(tx, intent.operationId);
  const own = (call !== undefined && 'fact' in call ? call.fact?.providerReference : null) ?? null;
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: holdSubjectOf(intent),
    operationIds: [intent.operationId],
    providerReference: null,
  });
  const answers = await listOwnAnswers(tx, intent.operationId);
  const named = [
    ...reports.filter((report) => report.outcome !== 'DECLINED'),
    ...answers.filter(({ state }) => state === 'SUCCEEDED' || state === 'PENDING'),
  ].map((one) => one.providerReference);
  const shown = await runtime.intents.listShownHolds(tx, intent.operationId);
  return [...named, ...shown].some((reference) => reference !== null && reference !== own);
}

/**
 * Every hold of the payment that Fixora knows, the recorded ones first and in their order. The first one was made
 * by the request for a hold; every other recorded one by the applied request for a new hold, which names the row
 * it took the place of: its own row is the next one, because nothing else is recorded in between. A hold that was
 * not recorded is known only by what the answers and reports of its request name.
 */
export async function holdsOf(
  runtime: Pick<CommerceRuntime, 'providerEvents' | 'payments' | 'intents'>,
  tx: Transaction,
  payment: Payment,
): Promise<readonly PaymentHold[]> {
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  const rows = [...(await runtime.payments.listAuthorizations(tx, payment.id))].sort(
    (a, b) => a.sequenceNumber - b.sequenceNumber,
  );
  const holds = new Map<
    string | null,
    { rows: PaymentAuthorization[]; madeBy: ProviderCallIntent[]; requests: ProviderCallIntent[] }
  >();
  const holdOf = (reference: string | null) => {
    const known = holds.get(reference) ?? { rows: [], madeBy: [], requests: [] };
    holds.set(reference, known);
    return known;
  };
  for (const row of rows) holdOf(row.providerReference).rows.push(row);
  for (const intent of intents) {
    const { providerOperation, paymentAuthorizationId } = intent;
    if (makesHold(intent)) {
      const recorded =
        providerOperation === 'authorize'
          ? rows[0]
          : intent.resolution === 'APPLIED'
            ? rows[rows.findIndex((row) => row.id === paymentAuthorizationId) + 1]
            : undefined;
      const references =
        recorded === undefined
          ? [...new Set(await namedHolds(runtime, tx, payment, intent))].filter(
              (reference) => !rows.some((row) => row.providerReference === reference),
            )
          : [recorded.providerReference];
      for (const reference of references) {
        const hold = holdOf(reference);
        hold.madeBy.push(intent);
        hold.requests.push(intent);
      }
    } else if (providerOperation === 'capture' || providerOperation === 'releaseAuthorization') {
      const row = rows.find((r) => r.id === paymentAuthorizationId);
      if (row !== undefined) holdOf(row.providerReference).requests.push(intent);
    }
  }
  return Object.freeze(
    [...holds].map(([reference, hold]) => Object.freeze({ reference, ...hold })),
  );
}

/** Whether both are the same hold of the payment. */
const sameHold = (a: PaymentHold, b: PaymentHold): boolean => a.reference === b.reference;

/** The references of these holds, without the one given. */
export const referencesOf = (
  holds: readonly PaymentHold[],
  except?: PaymentHold,
): readonly string[] =>
  holds.flatMap((hold) =>
    hold.reference === null || (except !== undefined && sameHold(hold, except))
      ? []
      : [hold.reference],
  );

/** The start of a read: its order, and its time for what the clock measures. */
export interface CountsFrom {
  readonly order: EventOrder;
  readonly at: Date;
}

/**
 * From when on what is said about a charge of this hold counts: the start of the last read of it that showed no
 * charge and that two people confirmed (FIX-COM-005 box 4). `null`: always. A finding about one hold sets
 * nothing aside that was said about another, also when one request made both (`reference`, RH-16).
 */
export async function reportsCountFrom(
  runtime: Pick<CommerceRuntime, 'keptHolds'>,
  tx: Transaction,
  paymentId: string,
  requests: readonly Pick<ProviderCallIntent, 'operationId' | 'providerOperation'>[],
  reference: string | null = null,
): Promise<CountsFrom | null> {
  let from: CountsFrom | null = null;
  for (const {
    operationId,
    readAt,
    readOrder,
    providerReadId,
  } of await runtime.keptHolds.listFalseChargeReads(tx, paymentId)) {
    const about = requests.find((request) => request.operationId === operationId);
    if (about === undefined) continue;
    if (reference !== null && makesHold(about)) {
      const read = (await listHoldReads(tx, operationId)).find(({ id }) => id === providerReadId);
      if ((read?.reference ?? reference) !== reference) continue;
    }
    if (from === null || readOrder > from.order) from = { order: readOrder, at: readAt };
  }
  return from;
}

/**
 * Whether the provider said about the release itself that the hold was charged ("declined", ADR-0023). `since`:
 * two people found that to be false by a read that began then, so only what was said later counts.
 */
export async function releaseSaidCharged(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'provider'>,
  release: Pick<ProviderCallIntent, 'operationId'>,
  since: CountsFrom | null = null,
): Promise<boolean> {
  const { operationId } = release;
  const answers =
    since === null ||
    // the call could still answer when that read began
    ((await readPaymentCallStanding(tx, operationId))?.answerPossibleUntil ?? since.at) > since.at;
  if (answers) {
    if ((await readPaymentCall(tx, operationId))?.status === 'DECLINED') return true;
    if ((await listOwnAnswers(tx, operationId)).some((own) => own.state === 'DECLINED'))
      return true;
  }
  const reports = await runtime.providerEvents.listRequestReports(tx, {
    provider: payment.provider,
    subject: 'AUTHORIZATION_RELEASE',
    operationIds: [operationId],
    providerReference: null,
  });
  return reports.some(
    (report) =>
      report.outcome === 'DECLINED' && (since === null || report.storedOrder >= since.order),
  );
}

/**
 * G-COM-005-12: whether the provider's own record showed a hold of the payment as charged when a person
 * asked, for whatever amount and under whichever request. It counts until a newer read of that request shows
 * the hold gone, or two people found it to be false for that hold.
 */
export async function isHoldShownCharged(
  runtime: Pick<CommerceRuntime, 'intents' | 'payments' | 'providerEvents' | 'keptHolds'>,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  const holds = await holdsOf(runtime, tx, payment);
  for (const intent of await runtime.intents.listIntentsForPayment(tx, payment.id)) {
    if (intent.providerOperation === 'refund' || intent.providerOperation === 'adjustAuthorization')
      continue;
    const about = holds.filter((h) => h.requests.some((r) => r.operationId === intent.operationId));
    // each hold of a request that made more than one was read, and settled, by itself
    for (const hold of about.length === 0 ? [undefined] : about) {
      const reference = about.length > 1 ? (hold?.reference ?? null) : null;
      const requests = hold?.requests ?? [intent];
      const since = await reportsCountFrom(runtime, tx, payment.id, requests, reference);
      if (await closedCallShowedCharge(tx, intent.operationId, since?.order, reference)) {
        return true;
      }
    }
  }
  return false;
}

type Records = Pick<
  CommerceRuntime,
  'providerEvents' | 'payments' | 'intents' | 'keptHolds' | 'reconciliation'
>;

/**
 * Whether the provider's own answer to a charge of this hold says that it worked. The answer counts from when it is
 * saved, before anything compared it: a charge that stalled can answer after a person looked, or after two people
 * ended the payment, and then nothing else says it yet. The answer to another request under the same number is not
 * this charge (`isOwnHoldSaidChargedByOther`). An answer that names another known hold of the payment is about that
 * one, whichever hold the charge was asked for.
 *
 * The answer of the recorded charge raises no doubt: it is left out when that answer was applied. When two people
 * recorded the charge from the provider's record it still counts, as that record does (`closedCallShowedCharge`):
 * who asks about a charged payment leaves the hold of its recorded charge out. "It never arrived" is refused while
 * such an answer is saved, so one that is there after that confirmation always counts.
 */
async function isAnsweredCharged(
  runtime: Records,
  tx: Transaction,
  hold: PaymentHold,
  holds: readonly PaymentHold[],
  attempts: readonly ProviderCallIntent[],
  since: CountsFrom | null,
): Promise<boolean> {
  for (const { operationId, resolution } of attempts) {
    if (resolution === 'APPLIED') continue;
    const isAsked = hold.requests.some((request) => request.operationId === operationId);
    const said = (await listOwnAnswers(tx, operationId)).some(
      ({ state, savedOrder, providerReference: named }) =>
        state === 'SUCCEEDED' &&
        (since === null || savedOrder >= since.order) &&
        (named === null || !holds.some((one) => one.reference === named)
          ? isAsked
          : named === hold.reference),
    );
    if (!said) continue;
    const items = await runtime.reconciliation.listItemsOfOperation(tx, operationId);
    if (!items.some((item) => item.kind === 'PROVIDER_CALL_MISMATCH')) return true;
  }
  return false;
}

/**
 * Whether this charge says only what two people found to be false: every answer of its own that it worked was saved
 * before the look that they confirmed. It is compared late then, and tells nobody anything new. A look says nothing
 * about another hold, so an answer that names one counts as judged only after a look at that very hold.
 */
export async function isAnswerSetAside(
  runtime: Records,
  tx: Transaction,
  charge: ProviderCallIntent,
): Promise<boolean> {
  const payment = await runtime.payments.loadPayment(tx, charge.paymentId);
  if (payment === undefined) return false;
  const holds = await holdsOf(runtime, tx, payment);
  const asked = holds.find((h) => h.requests.some((r) => r.operationId === charge.operationId));
  const worked = (await listOwnAnswers(tx, charge.operationId)).filter(
    (own) => own.state === 'SUCCEEDED',
  );
  for (const { providerReference: named, savedOrder } of worked) {
    const about = named === null ? asked : holds.find((h) => h.reference === named);
    if (about === undefined) return false;
    const { requests, reference } = about;
    const since = await reportsCountFrom(runtime, tx, payment.id, requests, reference);
    if (since === null || savedOrder >= since.order) return false;
  }
  return worked.length > 0;
}

export interface SaidOfHolds {
  /** The payment's requests to charge that count (`isCaptureAttempt`), without one that is being sent. */
  readonly attempts: readonly ProviderCallIntent[];
  /** The items in which an answer to one of them disagreed with its record (PC-9), each with its request. */
  readonly conflicts: readonly {
    readonly item: ReconciliationItem;
    readonly operationId: string;
  }[];
  /** Also what two people found to be false. */
  readonly ever?: boolean;
  /** Only what names this very hold: another hold of the payment is recorded as charged. */
  readonly namedOnly?: boolean;
}

/**
 * Whether the regular look at the card holds found this hold charged at the provider (G-COM-006-1). It counts as a
 * report about the hold does, also while a charge of it is on its way: the check of that request settles it then.
 */
function isLookedAtCharged(hold: PaymentHold, since: CountsFrom | null): boolean {
  const order = hold.rows.at(-1)?.holdChargedOrder ?? null;
  return order !== null && (since === null || order >= since.order);
}

/**
 * Whether anything ever said that this hold was charged: the provider's record, a report, an answer, or a
 * dispute, because only a charge can be disputed; that one is never set aside. A report that names another known
 * hold of the payment is about that one. One that names none of them counts for each.
 */
export async function isHoldSaidCharged(
  runtime: Records,
  tx: Transaction,
  payment: Payment,
  hold: PaymentHold,
  holds: readonly PaymentHold[],
  said: SaidOfHolds,
): Promise<boolean> {
  const since =
    said.ever === true
      ? null
      : await reportsCountFrom(runtime, tx, payment.id, hold.requests, hold.reference);
  for (const request of hold.requests) {
    const named = makesHold(request) ? hold.reference : null;
    if (await closedCallShowedCharge(tx, request.operationId, since?.order, named)) return true;
    if (
      request.command === 'ReleaseReplacedHold' &&
      (await releaseSaidCharged(runtime, tx, payment, request, since))
    ) {
      return true;
    }
  }
  if (isLookedAtCharged(hold, since)) return true;
  const { provider } = payment;
  const own = hold.reference === null ? [] : [hold.reference];
  // never set aside, not even by two people
  if (await runtime.providerEvents.isDisputedCharge(tx, { provider, references: own })) return true;
  if (await isAnsweredCharged(runtime, tx, hold, holds, said.attempts, since)) return true;
  if (said.namedOnly === true) {
    if (hold.reference === null) return false;
    const reports = await runtime.providerEvents.listRequestReports(tx, {
      provider,
      subject: 'CAPTURE',
      operationIds: [],
      providerReference: hold.reference,
    });
    return reports.some(
      (r) => r.outcome !== 'DECLINED' && (since === null || r.storedOrder >= since.order),
    );
  }
  if (
    await runtime.providerEvents.hasReportedCharge(tx, {
      paymentId: payment.id,
      provider,
      operationIds: said.attempts.map((attempt) => attempt.operationId),
      holdReferences: own,
      otherHolds: referencesOf(holds, hold),
      since: since?.order ?? null,
    })
  ) {
    return true;
  }
  return said.conflicts.some(
    ({ item, operationId }) =>
      hold.requests.some((request) => request.operationId === operationId) &&
      (since === null || item.openedOrder >= since.order),
  );
}
