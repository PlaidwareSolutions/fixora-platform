import type { Transaction } from '@fixora/platform-database';

import type { Payment, ProviderCallIntent } from '../../domain/aggregates/model.js';
import { readOnce } from '../commands/read-once.js';
import type { CommerceRuntime } from '../commands/runtime.js';
import type { PaymentFacts, StaffPaymentFacts } from './dto.js';
import { type StaffPaymentRuntime, readPaymentFacts, readStaffPaymentFacts } from './facts.js';

/** What every read of a payment is compared by at its end. */
interface Shown {
  readonly payment: Payment;
  readonly intents: readonly ProviderCallIntent[];
}

/** What can change of a request once it was asked. */
const standOf = (intents: readonly ProviderCallIntent[]): string =>
  JSON.stringify(
    intents.map((intent) => [
      intent.operationId,
      intent.resolution,
      intent.reconciliationItemId,
      intent.withdrawnAt,
      intent.notTakenAt,
    ]),
  );

/**
 * What a query shows of a payment, as of one moment. The facts are read by one statement after the other, and
 * the provider's answer may be recorded in between: the state from before it beside the hold or the finished
 * request from after it reads as a payment that a person has to check. So the payment and its requests are read
 * once more at the end. When they moved, everything is read again under the payment's lock, where they cannot
 * move any more: a query never answers with a mix, and it reads at most twice.
 *
 * Every hold, charge, refund, take-back and dispute moves the payment's version. What moves neither the version
 * nor a request stands by itself: an item (compared for staff), a kept-hold decision, a provider's report or
 * read, a look at a card hold, a dispute check. An older or a newer one of those is what the same query shows a moment earlier or later.
 *
 * For the queries, and for the commands that only ask the provider something and so neither lock nor save the
 * payment. Every other command reads after it did one of the two, so nothing moves under it.
 */
async function atOneMoment<F extends Shown>(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  how: {
    readonly read: () => Promise<F>;
    /** Refuses a viewer who may not see the payment, before anything is locked. */
    readonly admit?: (facts: F) => void;
    readonly alsoStands?: (facts: F) => Promise<boolean>;
  },
): Promise<F> {
  const facts = await how.read();
  how.admit?.(facts);
  const stands =
    (await runtime.payments.loadPayment(tx, paymentId))?.version === facts.payment.version &&
    standOf(await runtime.intents.listIntentsForPayment(tx, paymentId)) ===
      standOf(facts.intents) &&
    (await (how.alsoStands?.(facts) ?? true));
  if (stands) return facts;
  await runtime.payments.lockPayment(tx, paymentId);
  return how.read();
}

/** `readPaymentFacts` for a query; `admit` refuses who may not see it. */
export const paymentFactsNow = (
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  admit?: (facts: PaymentFacts) => void,
): Promise<PaymentFacts> =>
  atOneMoment(runtime, tx, paymentId, {
    read: () => readPaymentFacts(runtime, tx, paymentId),
    ...(admit === undefined ? {} : { admit }),
  });

/**
 * `readStaffPaymentFacts` for a query: the items of the payment are compared too, because staff decide by them. One
 * that names no payment is not: the page only says that it waits. The parts of the page
 * ask for the same rows many times over, so each read of the page asks for a row once (`readOnce`). What is compared at
 * the end is always read from the database.
 */
export const staffPaymentFactsNow = (
  runtime: StaffPaymentRuntime,
  tx: Transaction,
  paymentId: string,
): Promise<StaffPaymentFacts> => {
  const itemsOf = (items: StaffPaymentFacts['items']) =>
    items.map((item) => `${item.id} ${String(item.version)}`).join();
  return atOneMoment(runtime, tx, paymentId, {
    read: () => readStaffPaymentFacts(runtime, readOnce(tx), paymentId),
    alsoStands: async (facts) =>
      itemsOf(await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId)) ===
      itemsOf(facts.items),
  });
};

/** A held payment with something that is worked out from its holds and its requests. */
export const heldPaymentNow = async <T>(
  runtime: CommerceRuntime,
  tx: Transaction,
  held: Payment,
  workOut: (payment: Payment) => Promise<T>,
): Promise<{ readonly payment: Payment; readonly result: T }> =>
  atOneMoment(runtime, tx, held.id, {
    read: async () => {
      const intents = await runtime.intents.listIntentsForPayment(tx, held.id);
      const payment = (await runtime.payments.loadPayment(tx, held.id)) ?? held;
      return { payment, intents, result: await workOut(payment) };
    },
  });
