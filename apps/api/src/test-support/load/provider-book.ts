import { randomUUID } from 'node:crypto';

import { type Money, money } from '@fixora/money';
import {
  type MarketplacePayoutProvider,
  type MoneyCallAnswer,
  type PaymentFactSubject,
  type PaymentGateway,
  type RegisteredPaymentProviders,
  type StatusAnswer,
  type StatusQuery,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import { SCRIPTED_PROVIDER, paymentWebhookData } from '@fixora/platform-payments/testing';

/**
 * The payment provider of a load run (FIX-PROD-003 Part 1b, plan D-7): both ports over a book of its
 * own. Like a real provider it knows a request by its operation id, moves the money once for it, and
 * reports what it did. The book is written by the calls alone, never by Fixora's records, so the
 * check after the run compares two independent accounts. It holds test money and opens no connection.
 */
export type MoneyKind = 'authorize' | 'adjustAuthorization' | 'capture' | 'refund' | 'createPayout';

export interface BookEntry {
  readonly operationId: string;
  readonly kind: MoneyKind;
  readonly amountMinor: bigint;
  readonly currency: string;
  /** The provider's own name of what it made or changed. */
  readonly reference: string;
  /** What it acted on: the hold of a raise or a charge, the charge of a refund, the payee. */
  readonly on: string;
  /** Fixora's own fee, which the provider keeps back for it; on a charge only. */
  readonly platformFeeMinor?: bigint;
  /** How often this request arrived; the money moved once whatever this says. */
  readonly calls: number;
}

export interface ProviderReport {
  readonly eventId: string;
  readonly body: string;
}

const SUBJECTS: Readonly<Record<MoneyKind, PaymentFactSubject>> = Object.freeze({
  authorize: 'AUTHORIZATION',
  adjustAuthorization: 'AUTHORIZATION_ADJUSTMENT',
  capture: 'CAPTURE',
  refund: 'REFUND',
  createPayout: 'PAYOUT_RELEASE',
});

/** The card fee the provider keeps on every charge: a test value. */
export const CARD_FEE_MINOR = 300n;
/** The payee's account, as onboarding would have recorded it. */
export const PAYEE_ACCOUNT = 'acct_load_fixture';

export interface ProviderBook {
  readonly providers: RegisteredPaymentProviders;
  readonly entries: () => readonly BookEntry[];
  /** Every report made so far, in the order it was made. */
  readonly reports: () => readonly ProviderReport[];
}

/** `send` receives each report the moment it is made, before the call that caused it has answered. */
export function createProviderBook(send: (report: ProviderReport) => void): ProviderBook {
  const book = new Map<string, { entry: BookEntry; readonly answer: MoneyCallAnswer }>();
  const reports: ProviderReport[] = [];
  const customers = new Map<string, string>();
  let made = 0;
  const name = (prefix: string): string => `${prefix}_load_${String((made += 1))}`;

  const report = (subject: PaymentFactSubject, entry: BookEntry, occurredAt: Date): void => {
    const eventId = `evt_${randomUUID()}`;
    const data = paymentWebhookData({
      subject,
      outcome: 'CONFIRMED',
      providerReference: entry.reference,
      amount: money(entry.amountMinor, 'USD'),
      occurredAt,
      operationId: entry.operationId,
    });
    const made = { eventId, body: JSON.stringify({ id: eventId, type: 'payment.fact', data }) };
    reports.push(made);
    send(made);
  };

  const move = (
    kind: MoneyKind,
    operationId: string,
    amount: Money,
    on: string,
    reference: () => string,
    platformFee?: Money,
  ): Promise<MoneyCallAnswer> => {
    const known = book.get(operationId);
    if (known !== undefined) {
      if (known.entry.kind !== kind || known.entry.amountMinor !== amount.amountMinor)
        throw new Error('the load provider got one operation id for two different requests');
      known.entry = { ...known.entry, calls: known.entry.calls + 1 };
      return Promise.resolve(known.answer);
    }
    const occurredAt = new Date();
    const answer: MoneyCallAnswer = {
      status: 'SUCCEEDED',
      providerReference: reference(),
      amount,
      occurredAt,
    };
    const entry: BookEntry = {
      operationId,
      kind,
      amountMinor: amount.amountMinor,
      currency: amount.currency,
      reference: String(answer.providerReference),
      on,
      ...(platformFee === undefined ? {} : { platformFeeMinor: platformFee.amountMinor }),
      calls: 1,
    };
    book.set(operationId, { entry, answer });
    report(SUBJECTS[kind], entry, occurredAt);
    if (kind === 'createPayout') report('PAYOUT_PAID', entry, occurredAt);
    return Promise.resolve(answer);
  };

  const recorded = (query: StatusQuery, kinds: readonly MoneyKind[]): StatusAnswer => {
    const byOperation = 'operationId' in query;
    const value = byOperation ? query.operationId : query.providerReference;
    const found = [...book.values()].find(
      ({ entry }) =>
        kinds.includes(entry.kind) && (byOperation ? entry.operationId : entry.reference) === value,
    );
    if (found === undefined) return { found: false };
    const { entry, answer } = found;
    return {
      found: true,
      subject: entry.kind === 'createPayout' ? 'PAYOUT_PAID' : SUBJECTS[entry.kind],
      status: 'SUCCEEDED',
      providerReference: entry.reference,
      amount: money(entry.amountMinor, 'USD'),
      occurredAt: answer.occurredAt,
      ...(entry.kind === 'capture' ? { processingFee: money(CARD_FEE_MINOR, 'USD') } : {}),
    };
  };
  const KIND_OF: Readonly<Record<string, MoneyKind>> = {
    AUTHORIZATION: 'authorize',
    AUTHORIZATION_ADJUSTMENT: 'adjustAuthorization',
    CAPTURE: 'capture',
    REFUND: 'refund',
  };

  // no answer is lost in the run; "none found" would be a claim this double cannot make
  const searchesNothing = (): Promise<never> =>
    Promise.reject(new Error('the load provider searches for no lost record'));

  const gateway: PaymentGateway = Object.freeze({
    provider: SCRIPTED_PROVIDER,
    createCustomerReference: ({ customerId, payeeReference }) => {
      const known = customers.get(customerId) ?? `${payeeReference}/${name('cus')}`;
      customers.set(customerId, known);
      return Promise.resolve({ customerReference: known, occurredAt: new Date() });
    },
    createPaymentEntry: () =>
      Promise.resolve({
        kind: 'PROVIDER_HOSTED_FIELDS',
        entryReference: name('seti'),
        clientToken: `${name('seti')}_secret_test`,
        accountReference: PAYEE_ACCOUNT,
        expiresAt: new Date(Date.now() + 30 * 60_000),
      }),
    authorize: (input) =>
      move('authorize', input.operationId, input.amount, input.customerReference, () => name('pi')),
    // it raises a hold, so no new one is ever needed in the run (ADR-0023 RH-11)
    raisesHolds: true,
    replaceAuthorization: () => Promise.reject(new Error('the load provider replaces no hold')),
    // as at a real provider, the raise and the charge are of the hold itself and carry its name
    adjustAuthorization: (input) =>
      move(
        'adjustAuthorization',
        input.operationId,
        input.amount,
        input.authorizationReference,
        () => input.authorizationReference,
      ),
    // the load run cancels no job, and nothing in Fixora releases a hold yet (ADR-0023)
    releaseAuthorization: () => Promise.reject(new Error('the load provider releases no hold')),
    capture: (input) =>
      move(
        'capture',
        input.operationId,
        input.amount,
        input.authorizationReference,
        () => input.authorizationReference,
        input.platformFee,
      ),
    refund: (input) =>
      move('refund', input.operationId, input.amount, input.captureReference, () => name('re')),
    getPaymentStatus: (input) => {
      const kind = KIND_OF[input.subject];
      return Promise.resolve(kind === undefined ? { found: false } : recorded(input, [kind]));
    },
    // no payment of the run is disputed, and an empty list would claim what this double cannot know
    listDisputes: () => Promise.reject(new Error('the load provider keeps no disputes')),
    // the same: nobody asks for a second refund of a payment in the run
    listRefunds: () => Promise.reject(new Error('the load provider lists no refunds')),
    listHolds: () => Promise.reject(new Error('the load provider lists no holds')),
    findCustomerReferences: () => searchesNothing(),
  } satisfies PaymentGateway);
  const payouts: MarketplacePayoutProvider = Object.freeze({
    provider: SCRIPTED_PROVIDER,
    onboardsPayees: false,
    onboardPayee: () =>
      Promise.reject(new Error('the load provider onboards nobody: the payee is a fixture')),
    createOnboardingAddress: () =>
      Promise.reject(new Error('the load provider onboards nobody: the payee is a fixture')),
    getPayeeStatus: () => Promise.resolve({ status: 'ACTIVE', occurredAt: new Date() }),
    createPayout: (input) =>
      move('createPayout', input.operationId, input.amount, input.payeeReference, () => name('po')),
    getPayoutStatus: (input) => Promise.resolve(recorded(input, ['createPayout'])),
    // as for refunds: the run asks nobody to settle a payout from the whole list
    listPayouts: () => Promise.reject(new Error('the load provider lists no payouts')),
    findPayees: () => searchesNothing(),
  } satisfies MarketplacePayoutProvider);

  return Object.freeze({
    providers: registerPaymentProviders({ gateway, payouts }),
    entries: () => [...book.values()].map(({ entry }) => entry),
    reports: () => [...reports],
  });
}
