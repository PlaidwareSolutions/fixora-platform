import type { Transaction } from '@fixora/platform-database';
import {
  type ClosedCallReadOfObject,
  type EventOrder,
  listHoldReads,
  readPaymentCall,
  readPaymentCallStanding,
} from '@fixora/platform-payments';

import type { Payment, ProviderCallIntent } from '../../domain/aggregates/model.js';
import { isReplacedHoldRelease } from './capture-attempts.js';
import { isHoldEverSaidCharged, saidOfHolds } from './ended-payments.js';
import {
  type PaymentHold,
  holdSubjectOf,
  holdsOf,
  isHoldSaidCharged,
  leavesOpen,
  makesHold,
  referencesOf,
} from './holds.js';
import { keylessReportsOfNewHold } from './provider-record.js';
import type { CommerceRuntime } from './runtime.js';

/**
 * One request for a hold about which two or more holds were named (FIX-COM-005 box 4; ADR-0023 RH-16). One that is
 * gone says nothing about the other, so each is asked about at the provider by its own reference, one at a time, and
 * two people settle each. The server picks the hold: first one that something says was charged, then the others. The
 * request ends once every one is settled: seen gone, or recorded as the charge of the payment.
 *
 * It serves every request for a new hold in place of an earlier one, and a first hold once something said that one
 * of its holds was charged; also an open one that the provider answered with "pending" (G-COM-005-48), or whose lost
 * answer was found later (G-COM-005-51). For a first hold without such a word the homeowner's whole list is read
 * (`every-hold.ts`).
 */
type Records = Pick<
  CommerceRuntime,
  'payments' | 'intents' | 'providerEvents' | 'keptHolds' | 'reconciliation'
>;

const isMadeBy = (hold: PaymentHold, { operationId }: Pick<ProviderCallIntent, 'operationId'>) =>
  hold.madeBy.some((request) => request.operationId === operationId);

/** The holds of such a request; empty for every other one, which the ordinary rules serve. */
export async function severalHoldsOf(
  runtime: Records,
  tx: Transaction,
  payment: Payment | undefined,
  intent: ProviderCallIntent,
): Promise<readonly PaymentHold[]> {
  if (payment === undefined || !makesHold(intent)) return [];
  if (intent.resolution === 'APPLIED' || intent.notTakenAt !== null) return [];
  const holds = await holdsOf(runtime, tx, payment);
  const made = holds.filter((hold) => isMadeBy(hold, intent));
  if (made.length < 2) return [];
  const call = await readPaymentCall(tx, intent.operationId);
  // the number had carried a request of another kind (G-COM-005-29)
  if (call?.operation !== intent.providerOperation) return [];
  // an open one that was answered is settled by that answer, and by nothing else that is recorded of it
  if (intent.resolution === null && !leavesOpen(call)) return [];
  if (intent.providerOperation === 'replaceAuthorization') return made;
  for (const hold of made) {
    const ever = { attempts: [], conflicts: [], ever: true };
    if (await isHoldSaidCharged(runtime, tx, payment, hold, holds, ever)) return made;
  }
  return [];
}

/**
 * Whether the provider reported anything about these holds, or about their request, since then: a read counts only
 * when it is newer than the latest report about any of them. A report about a new hold that names only the hold, and
 * not its request, counts too. What is said about the recorded charge of the payment (`recorded`) is about that one
 * alone.
 */
export async function isAnyReportedSince(
  runtime: Pick<CommerceRuntime, 'providerEvents'>,
  tx: Transaction,
  payment: Pick<Payment, 'provider'>,
  intent: ProviderCallIntent,
  holds: readonly PaymentHold[],
  since: EventOrder,
  recorded: readonly (string | null)[] = [],
): Promise<boolean> {
  const { provider } = payment;
  for (const { reference } of holds) {
    if (recorded.includes(reference)) continue;
    const ofRequest = (subject: 'CAPTURE' | ReturnType<typeof holdSubjectOf>) =>
      runtime.providerEvents.listRequestReports(tx, {
        provider,
        subject,
        operationIds: [intent.operationId],
        providerReference: reference,
      });
    for (const reports of [
      await ofRequest('CAPTURE'),
      await ofRequest(holdSubjectOf(intent)),
      await keylessReportsOfNewHold(runtime, tx, provider, intent, reference),
    ]) {
      const counts = reports.some(
        (r) =>
          r.storedOrder >= since &&
          !(r.providerReference !== null && recorded.includes(r.providerReference)),
      );
      if (counts) return true;
    }
  }
  return false;
}

/**
 * Of the holds of such a request, those that nobody settled yet, the next one to ask about first. A hold is settled
 * when its charge is recorded, or when the newest read that names it showed it gone, two people confirmed that, and
 * nothing was reported about any of the holds since, nor anything said that this one was charged. A dispute always
 * says it. After a look that settles nothing the one after it comes next, so that such a hold does not keep the others
 * from being asked about: it showed the hold neither gone nor charged, its charge still pending, or the hold gone
 * although its charge was disputed.
 */
export async function unsettledHoldsOf(
  runtime: Records,
  tx: Transaction,
  payment: Payment | undefined,
  intent: ProviderCallIntent,
): Promise<readonly PaymentHold[]> {
  const several = await severalHoldsOf(runtime, tx, payment, intent);
  if (several.length === 0 || payment === undefined) return [];
  const holds = await holdsOf(runtime, tx, payment);
  const recorded = (await runtime.payments.listCaptures(tx, payment.id)).map(
    (charge) => charge.providerReference,
  );
  const reads = await listHoldReads(tx, intent.operationId);
  const confirmed = new Set(
    (await runtime.keptHolds.listFalseChargeReads(tx, payment.id)).map((r) => r.providerReadId),
  );
  const said = await saidOfHolds(runtime, tx, payment);
  const first: PaymentHold[] = [];
  const next: PaymentHold[] = [];
  /** A second charge beside a recorded one: no command records it, so it never stands before another hold. */
  const last: PaymentHold[] = [];
  /** The holds with a disputed charge: nobody confirms that one of them is gone. */
  const disputed = new Set<string | null>();
  for (const hold of several) {
    if (recorded.includes(hold.reference)) continue;
    const newest = reads.find((read) => read.reference === hold.reference);
    const isSaid = await isHoldEverSaidCharged(runtime, tx, payment, hold, holds, said);
    const settled =
      newest?.gone === true &&
      confirmed.has(newest.id) &&
      !isSaid &&
      !(await isAnyReportedSince(
        runtime,
        tx,
        payment,
        intent,
        several,
        newest.readOrder,
        recorded,
      ));
    if (settled) continue;
    const dispute = { provider: payment.provider, references: referencesOf([hold]) };
    if (await runtime.providerEvents.isDisputedCharge(tx, dispute)) disputed.add(hold.reference);
    if (newest?.charged === true && recorded.length > 0) last.push(hold);
    else if (isSaid) first.push(hold);
    else next.push(hold);
  }
  const order = [...first, ...next];
  let looks = 0;
  for (const { reference, gone, charged, readOrder } of reads) {
    // two people can settle its hold with this one, so that hold stays the first
    if (reference !== null && (charged || (gone && !disputed.has(reference)))) continue;
    // a report since then says anew which one comes first
    if (await isAnyReportedSince(runtime, tx, payment, intent, several, readOrder, recorded)) break;
    looks += 1;
  }
  const from = order.length === 0 ? 0 : looks % order.length;
  return Object.freeze([...order.slice(from), ...order.slice(0, from), ...last]);
}

/** Whether a person may ask the provider about the next hold; as `providerReadStanding`. */
export async function severalHoldsStanding(
  runtime: Records,
  tx: Transaction,
  payment: Payment | undefined,
  intent: ProviderCallIntent,
): Promise<'ASK' | 'ANSWER_EXPECTED' | 'NO'> {
  if (payment === undefined) return 'NO';
  const [next] = await unsettledHoldsOf(runtime, tx, payment, intent);
  const call = await readPaymentCallStanding(tx, intent.operationId);
  if (next === undefined || call === undefined) return 'NO';
  if (call.answerExpected) return 'ANSWER_EXPECTED';
  // another request about the money settles first; the freeing of the hold that this one replaces is none
  const open = (await runtime.intents.listIntentsForPayment(tx, payment.id)).some(
    (other) =>
      other.resolution === null &&
      other.operationId !== intent.operationId &&
      other.providerOperation !== 'refund' &&
      !isReplacedHoldRelease(other),
  );
  return open ? 'ANSWER_EXPECTED' : 'ASK';
}

/** Which hold of the request this kept read was about, and when it began; `undefined`: it showed neither end. */
export async function readOfHold(
  tx: Transaction,
  intent: Pick<ProviderCallIntent, 'operationId'>,
  readId: string,
): Promise<ClosedCallReadOfObject | undefined> {
  return (await listHoldReads(tx, intent.operationId)).find(
    (read) => read.id === readId && read.reference !== null,
  );
}
