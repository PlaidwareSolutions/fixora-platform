import type { Money } from '@fixora/money';

import type { PaymentFactSubject } from './ports.js';

/**
 * Provider facts (FIX-COM-006 plan D-6; ADR-0019 PC-7). A fact is the provider's statement about one
 * object, frozen and registered here when this package creates it; `isPaymentProviderFact` recognises
 * only registered values, so a fact cannot be built by hand, copied (a spread is a new object) or
 * altered (it is frozen). The owning domain's rules accept only such facts.
 *
 * `mintPaymentFact` is internal: it is not exported from the package entry, and
 * `src/sources.test.ts` holds that no production source outside this package's own minting modules
 * (`calls.ts`, `reads.ts`, `webhook-facts.ts`) and the test-only entry (`testing.ts`) names it.
 */

export const FACT_OUTCOMES = Object.freeze(['CONFIRMED', 'DECLINED', 'UNKNOWN'] as const);
export type PaymentFactOutcome = (typeof FACT_OUTCOMES)[number];

/** Where the fact came from: the record of Fixora's own call, a verified webhook, or a status read. */
export type PaymentFactOrigin =
  | { readonly kind: 'PROVIDER_RESPONSE'; readonly operationId: string }
  | { readonly kind: 'PROVIDER_EVENT'; readonly source: string; readonly eventId: string }
  | { readonly kind: 'PROVIDER_READ'; readonly operationId: string | null };
export type PaymentFactOriginKind = PaymentFactOrigin['kind'];

export interface PaymentProviderFact {
  readonly subject: PaymentFactSubject;
  readonly outcome: PaymentFactOutcome;
  /** The provider's reference of the object the fact is about; `null` when it named none. */
  readonly providerReference: string | null;
  /** The provider's amount; always present on a `CONFIRMED` fact. */
  readonly amount: Money | null;
  /** The amount Fixora asked for, from the provider-call record; `null` for a webhook or a read. */
  readonly askedAmount: Money | null;
  /** The provider's own time of the fact; `null` only on an `UNKNOWN` fact. */
  readonly occurredAt: Date | null;
  readonly origin: PaymentFactOrigin;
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
  // a Date is mutable even when the object holding it is frozen: each read gets a fresh copy
  const time = fact.occurredAt === null ? null : fact.occurredAt.getTime();
  const frozen: PaymentProviderFact = Object.freeze(
    Object.defineProperties(
      {
        subject: fact.subject,
        outcome: fact.outcome,
        providerReference: fact.providerReference,
        amount: fact.amount,
        askedAmount: fact.askedAmount,
        origin: Object.freeze({ ...fact.origin }),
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
