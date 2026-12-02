import type { Money } from '@fixora/money';

import {
  type PaymentDisputeDetail,
  type PaymentFactSubject,
  isFixoraInitiatedSubject,
} from './ports.js';

/**
 * Provider facts (FIX-COM-006 plan D-6; ADR-0019 PC-7). A fact is the provider's statement about one
 * object, frozen and registered here when this package creates it; `isPaymentProviderFact` recognises
 * only registered values, so a fact cannot be built by hand, copied (a spread is a new object) or
 * altered (it is frozen). The owning domain's rules accept only such facts.
 *
 * Pure on purpose (review minor): this module imports nothing at run time but the port constants, so
 * the `@fixora/platform-payments/facts` entry the pure Commerce rules read pulls in no SQL and no
 * `node:crypto`.
 *
 * `mintPaymentFact` is internal: it is not exported from any package entry, and
 * `src/sources.test.ts` holds that no production source outside this package's own minting modules
 * (`record.ts`, `reads.ts`, `webhook-facts.ts`) and the test-only entry (`testing.ts`) names it.
 */

export const FACT_OUTCOMES = Object.freeze(['CONFIRMED', 'DECLINED', 'UNKNOWN'] as const);
export type PaymentFactOutcome = (typeof FACT_OUTCOMES)[number];

/** Where the fact came from: the record of Fixora's own call, a verified webhook, or a status read. */
export type PaymentFactOrigin =
  | { readonly kind: 'PROVIDER_RESPONSE'; readonly operationId: string }
  | { readonly kind: 'PROVIDER_EVENT'; readonly source: string; readonly eventId: string }
  | { readonly kind: 'PROVIDER_READ'; readonly operationId: string | null };
export type PaymentFactOriginKind = PaymentFactOrigin['kind'];

/**
 * What Fixora asked for (ADR-0019 PC-7, review A1 and second review M3). A fact about an object Fixora
 * asked for is joined to the provider-call record of that ask, whatever its origin, and carries the ask
 * (`RECORDED`). One that cannot be joined yet is `HELD`: not applicable now; the owning domain keeps
 * it and joins it again once the call's completion has committed (`rejoinPaymentFact`); only one still
 * unjoined after the call is settled, or disagreeing with it, becomes a reconciliation item. A fact
 * about the provider's own initiative (a dispute) has no ask (`NONE`).
 */
export type PaymentFactAsk =
  | {
      readonly kind: 'RECORDED';
      readonly operationId: string;
      readonly amount: Money;
      /**
       * How a webhook or a read was matched (final check): by the operation id the provider echoed,
       * or by the provider reference the record holds. Absent on a fact rebuilt from the record.
       */
      readonly joinedBy?: 'OPERATION_ID' | 'REFERENCE';
    }
  | { readonly kind: 'HELD' }
  | { readonly kind: 'NONE' };

export interface PaymentProviderFact {
  readonly subject: PaymentFactSubject;
  readonly outcome: PaymentFactOutcome;
  /** The provider's reference of the object the fact is about; `null` when it named none. */
  readonly providerReference: string | null;
  /** The provider's amount; always present on a `CONFIRMED` fact. */
  readonly amount: Money | null;
  readonly ask: PaymentFactAsk;
  /** The provider's own time of the fact; `null` only on an `UNKNOWN` fact. */
  readonly occurredAt: Date | null;
  readonly origin: PaymentFactOrigin;
  /**
   * ADR-0019 PC-5a (option B): true when the fact settles a call whose answer was lost (a
   * provider read, or a verified webhook joined to an unknown call, and every replay of such a
   * settlement). The owning domain applies it only with a person's confirmation.
   */
  readonly needsConfirmation: boolean;
  /**
   * ADR-0021 SC-3 item 6 (FIX-COM-006 P2-D3): on a `DISPUTE` fact whose provider stated it, the
   * dispute's stage and the disputed charge. Absent on every other fact.
   */
  readonly dispute?: PaymentDisputeDetail;
}

const MINTED = new WeakSet<object>();

export function mintPaymentFact(fact: PaymentProviderFact): PaymentProviderFact {
  if (fact.outcome === 'CONFIRMED' && (fact.amount === null || fact.occurredAt === null)) {
    // ADR-0019 PC-7: a confirmed fact without the provider's amount or time cannot exist
    throw new TypeError('mintPaymentFact: a confirmed fact needs the provider amount and time');
  }
  if (fact.outcome !== 'UNKNOWN' && fact.occurredAt === null) {
    throw new TypeError('mintPaymentFact: a confirmed or declined fact needs the provider time');
  }
  // review A1: a Fixora-initiated subject is joined to its ask or marked unjoined; a dispute has none
  if (isFixoraInitiatedSubject(fact.subject) === (fact.ask.kind === 'NONE')) {
    throw new TypeError('mintPaymentFact: the ask does not fit the subject');
  }
  if (fact.dispute !== undefined && fact.subject !== 'DISPUTE') {
    throw new TypeError('mintPaymentFact: only a dispute fact carries a dispute stage');
  }
  // a Date is mutable even when the object holding it is frozen: each read gets a fresh copy
  const time = fact.occurredAt === null ? null : fact.occurredAt.getTime();
  const frozen: PaymentProviderFact = Object.freeze(
    Object.defineProperties(
      {
        subject: fact.subject,
        outcome: fact.outcome,
        providerReference: fact.providerReference,
        amount: fact.amount,
        ask: Object.freeze({ ...fact.ask }),
        origin: Object.freeze({ ...fact.origin }),
        // a read is never applied without a person (PC-5a option B), whatever the caller says
        needsConfirmation: fact.needsConfirmation || fact.origin.kind === 'PROVIDER_READ',
        ...(fact.dispute === undefined ? {} : { dispute: Object.freeze({ ...fact.dispute }) }),
      },
      {
        occurredAt: {
          enumerable: true,
          get: (): Date | null => (time === null ? null : new Date(time)),
        },
      },
    ) as PaymentProviderFact,
  );
  MINTED.add(frozen);
  return frozen;
}

/** True only for a fact this package created, unchanged. */
export function isPaymentProviderFact(value: unknown): value is PaymentProviderFact {
  return typeof value === 'object' && value !== null && MINTED.has(value);
}
