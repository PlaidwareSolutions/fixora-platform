import type { Money } from '@fixora/money';
import type { ProviderCallContext } from '@fixora/platform-adapters';

/**
 * The two payment ports of Initial Deployment Specification section 41 (FIX-COM-006 Part 1, plan
 * D-2), with the method names that section gives and one addition, `createPaymentEntry`, for the
 * provider's own card entry (flow step 4, plan D-3). Every input and answer is Fixora-shaped:
 * amounts are `Money` (ADR-0018), the provider's identifiers are opaque references, and every method
 * that may change state at the provider carries the Fixora `operationId` the provider receives as its
 * idempotency key where it offers one (ADR-0019 PC-1). No type here holds a card number, security
 * code, bank account, tax identifier, credential or secret (Commerce section 18; a scan holds it).
 *
 * A concrete adapter (FIX-COM-006 Part 2, after OD-W6-17) implements these interfaces and is the only
 * module that talks to the vendor. Business code never calls a port method directly: it goes through
 * the provider-call record of `calls.ts`, which validates every answer and is the only way an answer
 * becomes a provider fact.
 */

/** The provider's opaque identifier of an object: 1 to 255 visible ASCII characters. */
export type ProviderReference = string;

/** What a money call reports (plan D-4): the provider acted, refused the money movement, or will tell later. */
export type MoneyCallStatus = 'SUCCEEDED' | 'DECLINED' | 'PENDING';

/**
 * The answer to a call that moves money. `SUCCEEDED` needs the provider's reference and amount;
 * `PENDING` needs the reference; `occurredAt` is the provider's own time of the answer. Anything else
 * is `PROVIDER_INVALID_RESPONSE`, so an ambiguous answer is unknown.
 */
export interface MoneyCallAnswer {
  readonly status: MoneyCallStatus;
  readonly providerReference: ProviderReference | null;
  readonly amount: Money | null;
  readonly occurredAt: Date;
  /**
   * ADR-0021 SC-3 item 3 (FIX-COM-006 P2-D3): on a succeeded capture, the provider's own card
   * processing fee, when it can already be read; `null` (or absent from an adapter) otherwise. A
   * provider fact for Commerce's record, never computed by Fixora.
   */
  readonly processingFee?: Money | null;
  /**
   * ADR-0021, OD-W6-06 in part (2026-12-01: the platform fee is returned in proportion on every
   * refund): on a succeeded refund, the part of the platform fee the provider returned, when it can
   * already be read; `null` (or absent) otherwise. Reported by the provider, never computed by Fixora.
   */
  readonly platformFeeReturned?: Money | null;
}

/** The provider's customer, for whom a payment method is entered on the provider's own page or fields. */
export interface CreateCustomerReferenceInput {
  readonly operationId: string;
  /** Fixora's id of the paying user (OD-W6-18 option A: the request's creator). No name or address. */
  readonly customerId: string;
  /**
   * ADR-0021 SC-3 item 1 (direct charges, SC-2 option A): the payee's account at the provider, on
   * which the customer is created. The payee's recorded `payeeReference` (FD-11: the contractor
   * company), never a client value.
   */
  readonly payeeReference: ProviderReference;
}

export interface CustomerReferenceAnswer {
  readonly customerReference: ProviderReference;
  readonly occurredAt: Date;
}

export interface CreatePaymentEntryInput {
  readonly operationId: string;
  readonly customerReference: ProviderReference;
  readonly currency: string;
}

/**
 * The provider's own card entry (plan D-3; outline G-13): a provider-hosted page the homeowner app
 * sends the homeowner to, or provider-hosted fields the app embeds with an opaque client token. The
 * card is entered only there; Fixora receives the provider's payment-method reference afterwards.
 * Which kind a provider offers is its ADR's (OD-W6-17). The address and token are CONFIDENTIAL,
 * short-lived and never stored by the provider-call record.
 */
export type PaymentEntry =
  | {
      readonly kind: 'PROVIDER_HOSTED_PAGE';
      readonly entryReference: ProviderReference;
      /** An `https` address on the provider's domain. */
      readonly url: string;
      readonly expiresAt: Date;
    }
  | {
      readonly kind: 'PROVIDER_HOSTED_FIELDS';
      readonly entryReference: ProviderReference;
      /** An opaque, short-lived token the provider's fields are initialised with; never a secret key. */
      readonly clientToken: string;
      /**
       * G-COM-002-1 (ADR-0021 SC-2 option A): the provider account the entry belongs to, which the
       * provider's browser library must be opened with (direct charges: the payee's connected
       * account); `null` when the entry belongs to the platform's own account. A public identifier,
       * never a secret.
       */
      readonly accountReference: ProviderReference | null;
      readonly expiresAt: Date;
    };

export interface AuthorizeInput {
  readonly operationId: string;
  readonly customerReference: ProviderReference;
  /** The provider's opaque reference of the method entered on its page or fields. */
  readonly paymentMethodReference: ProviderReference;
  readonly amount: Money;
}

/** Raises (or otherwise changes) an existing hold to a new total (OD-W6-03: the hold rises). */
export interface AdjustAuthorizationInput {
  readonly operationId: string;
  readonly authorizationReference: ProviderReference;
  /** The new total held, not a difference. */
  readonly amount: Money;
}

/**
 * ADR-0023 RH-11 (G-HO-013-H5-1): a second hold, for the full new total, that takes the place of an
 * earlier one. It frees and changes nothing: the earlier hold is released by a call of its own, once this
 * one is confirmed.
 */
export interface ReplaceAuthorizationInput {
  readonly operationId: string;
  /** The hold whose place it takes. Its card is used again when no other one is named. */
  readonly replacedAuthorizationReference: ProviderReference;
  readonly customerReference: ProviderReference;
  /** Another card the homeowner entered; absent for the card of the earlier hold. */
  readonly paymentMethodReference?: ProviderReference;
  readonly amount: Money;
}

/**
 * ADR-0023 RH-1, RH-4: releases an existing hold, whole and once; nothing is charged. It has no
 * smaller form: `amount` is the hold as Fixora recorded it (raises included), kept as the ask the
 * provider's answer is compared with, never an instruction to release a part.
 */
export interface ReleaseAuthorizationInput {
  readonly operationId: string;
  readonly authorizationReference: ProviderReference;
  readonly amount: Money;
}

/** The answer to a release: `amount` is the hold that ended, as the provider reports it. */
export interface ReleaseAuthorizationAnswer extends MoneyCallAnswer {
  /**
   * ADR-0023 RH-9: on a `SUCCEEDED` answer, `true` when the provider said the hold had already ended
   * (it expired or was cancelled) before this call; `false` or absent when this call ended it.
   */
  readonly holdAlreadyEnded?: boolean;
}

export interface CaptureInput {
  readonly operationId: string;
  readonly authorizationReference: ProviderReference;
  readonly amount: Money;
  /**
   * ADR-0021 SC-3 item 3 (FIX-COM-006 P2-D3): Fixora's platform fee on this capture, which the
   * provider takes as its application fee. Computed by Commerce from the `commerce.platform-fee`
   * version the capture's ask recorded (OD-W6-05: rounded down), never by an adapter. Same currency
   * as `amount`, from zero to `amount`.
   */
  readonly platformFee: Money;
}

export interface RefundInput {
  readonly operationId: string;
  readonly captureReference: ProviderReference;
  readonly amount: Money;
}

/**
 * What a payment or payout status read is about: an object by its reference, or the object a call
 * created, by the call's operation id. A read by operation id (FIX-COM-006 P2-D3; ADR-0021 SC-7)
 * may carry what narrows the provider's search, each a fact Fixora recorded, never a client value:
 * the payee's account the call was made on (`accountReference`, direct charges), the time the call
 * was first claimed (`notBefore`: nothing it created is older), and, for a refund, the payment it
 * refunds, or, for a release, the hold it releases (`paymentReference`). A provider that needs one
 * refuses the read without it.
 */
export type StatusQuery =
  | { readonly providerReference: ProviderReference }
  | ({ readonly operationId: string } & StatusReadScope & { readonly notBefore?: Date });

/** P2-D3: the recorded facts a read by operation id is narrowed by (see `StatusQuery`). */
export interface StatusReadScope {
  readonly accountReference?: ProviderReference;
  readonly paymentReference?: ProviderReference;
  /** For a first hold or a replacement: the customer it was asked for, whose holds a provider can list (G-COM-002-16). */
  readonly customerReference?: ProviderReference;
}

/** The subjects a provider fact can be about (ADR-0019 PC-7). */
export const PAYMENT_FACT_SUBJECTS = Object.freeze([
  'AUTHORIZATION',
  // review C3: a raised hold is its own subject, so it can never be offered as a first hold
  'AUTHORIZATION_ADJUSTMENT',
  // ADR-0023 RH-11: a second hold that takes the place of an earlier one is neither
  'AUTHORIZATION_REPLACEMENT',
  // ADR-0023: a hold that ended without a charge
  'AUTHORIZATION_RELEASE',
  'CAPTURE',
  'REFUND',
  'DISPUTE',
  'PAYOUT_RELEASE',
  'PAYOUT_PAID',
] as const);
export type PaymentFactSubject = (typeof PAYMENT_FACT_SUBJECTS)[number];

/**
 * ADR-0021 SC-3 item 6 (FIX-COM-006 P2-D3): where a dispute stands, as the provider reports it. A
 * dispute is the provider's own initiative; Fixora submits nothing to it (SC-11, OD-W6-13).
 */
export const PAYMENT_DISPUTE_STAGES = Object.freeze([
  'OPENED',
  'UPDATED',
  'FUNDS_WITHDRAWN',
  'FUNDS_REINSTATED',
  'CLOSED_WON',
  'CLOSED_LOST',
  'CLOSED_OTHER',
] as const);
export type PaymentDisputeStage = (typeof PAYMENT_DISPUTE_STAGES)[number];

/** What a dispute fact adds: its stage and the provider's reference of the disputed charge. */
export interface PaymentDisputeDetail {
  readonly stage: PaymentDisputeStage;
  readonly disputedReference: ProviderReference | null;
}

/**
 * The subjects about an object Fixora itself asked the provider for (ADR-0019 PC-7, review A1): a fact
 * about one of them is applicable only once joined to the provider-call record of that ask, with the
 * mutating operation whose record it joins. A dispute is the provider's own initiative: it has no ask.
 */
export const FIXORA_INITIATED_SUBJECT_OPERATION = Object.freeze({
  AUTHORIZATION: 'authorize',
  AUTHORIZATION_ADJUSTMENT: 'adjustAuthorization',
  AUTHORIZATION_REPLACEMENT: 'replaceAuthorization',
  AUTHORIZATION_RELEASE: 'releaseAuthorization',
  CAPTURE: 'capture',
  REFUND: 'refund',
  PAYOUT_RELEASE: 'createPayout',
  PAYOUT_PAID: 'createPayout',
} as const);
export type FixoraInitiatedSubject = keyof typeof FIXORA_INITIATED_SUBJECT_OPERATION;

export function isFixoraInitiatedSubject(value: unknown): value is FixoraInitiatedSubject {
  return typeof value === 'string' && Object.hasOwn(FIXORA_INITIATED_SUBJECT_OPERATION, value);
}

export type PaymentStatusQuery = StatusQuery & {
  readonly subject:
    | 'AUTHORIZATION'
    | 'AUTHORIZATION_ADJUSTMENT'
    | 'AUTHORIZATION_REPLACEMENT'
    | 'AUTHORIZATION_RELEASE'
    | 'CAPTURE'
    | 'REFUND'
    | 'DISPUTE';
};

/**
 * A status read (ADR-0019 PC-5): the provider's own record of an operation or object. `found: false`
 * is not proof that nothing happened; the record stays unknown. For a refund or a payout asked by
 * operation id it means the provider's whole list since the claim was read; a read that could not
 * reach its end is a provider failure instead.
 */
export type StatusAnswer =
  | {
      readonly found: false;
      /**
       * FIX-COM-005 box 4: on a read of a charge by its hold, `true` when the provider shows that very hold
       * still on the card, not charged and not cancelled. Absent when it does not say so.
       */
      readonly holdStands?: true;
      /**
       * G-COM-002-16: with `holdStands`, how much that hold keeps on the card now, also after it was raised.
       * Absent when the provider does not say it.
       */
      readonly heldAmount?: Money;
      /**
       * G-HO-013-H5-2: with `holdStands`, the Fixora request of the last raise that the hold itself names.
       * Absent when it names none Fixora can read.
       */
      readonly raisedBy?: string;
      /**
       * G-COM-006-1: with `holdStands`, until when the provider keeps that hold, as its own record says.
       * Absent when it does not say so.
       */
      readonly holdEndsAt?: Date;
      /**
       * G-COM-002-16: on a read by operation id, `true` when the provider's own records since the claim were
       * read to their end and none carries that id. A search that may lag behind never says so. It says
       * nothing about a request that is still on its way.
       */
      readonly nothingTaken?: true;
      /**
       * G-COM-005-46: on a read of a hold, that very hold when the provider shows it as cancelled and never
       * charged. It says that nothing is held now, never whether something was held before.
       */
      readonly holdGone?: ProviderReference;
    }
  | {
      readonly found: true;
      readonly subject: PaymentFactSubject;
      readonly status: MoneyCallStatus;
      readonly providerReference: ProviderReference;
      readonly amount: Money | null;
      readonly occurredAt: Date;
      /**
       * G-COM-002-6 (ADR-0021 SC-3 item 4): on a read of a succeeded capture, the provider's own
       * card processing fee, when its record already shows it; `null` or absent otherwise.
       */
      readonly processingFee?: Money | null;
      /**
       * G-COM-005-21: on a read of a succeeded capture, the platform fee (Fixora's application fee) that the
       * provider's record of that charge names; `null` or absent when it does not say.
       */
      readonly platformFee?: Money | null;
      /**
       * ADR-0023 RH-9: on a read of a release that `SUCCEEDED`, `true` when the provider shows the
       * hold expired by itself; absent when it does not say who ended it.
       */
      readonly holdAlreadyEnded?: boolean;
    };

/**
 * What the provider's own record shows of one dispute now (ADR-0021 SC-7, addition of 2026-12-24).
 * Anything the adapter cannot place is `OPEN`, so an unknown status never counts as an ending.
 */
export const PAYMENT_DISPUTE_STANDINGS = Object.freeze(['OPEN', 'WON', 'LOST', 'OTHER'] as const);
export type PaymentDisputeStanding = (typeof PAYMENT_DISPUTE_STANDINGS)[number];

export interface DisputeListItem {
  readonly providerReference: ProviderReference;
  readonly standing: PaymentDisputeStanding;
  /** What is disputed; of a `LOST` one, what the bank gave back. */
  readonly amount: Money;
}

/**
 * Every dispute of one charge. `complete` is `true` only when the adapter read the list to its end
 * and the list did not change while it was read; otherwise the list proves nothing.
 */
export type DisputeListAnswer =
  | { readonly complete: false }
  | { readonly complete: true; readonly disputes: readonly DisputeListItem[] };

/** One refund as the provider keeps it, whoever asked for it and whatever name it carries. */
export interface RefundListItem {
  readonly providerReference: ProviderReference;
  /** `DECLINED`: it failed or was cancelled, so it took no money. */
  readonly status: MoneyCallStatus;
  readonly amount: Money;
}

/**
 * The platform fee of one charge as the provider keeps it now (G-COM-005-41): what was taken, and what went back
 * to the payee with refunds. A refund that fails later does not have to bring its share back, so the provider says
 * it and Fixora never works it out.
 */
export interface PlatformFeeStanding {
  readonly taken: Money;
  readonly returned: Money;
}

/**
 * Every refund of one charge (G-COM-005-13), also one that names no request of Fixora. `complete` as in
 * `DisputeListAnswer`: otherwise the list proves nothing.
 */
export type RefundListAnswer =
  | { readonly complete: false }
  | {
      readonly complete: true;
      readonly refunds: readonly RefundListItem[];
      /** Absent or `null`: the provider did not say it with this list. That says nothing about the refunds. */
      readonly platformFee?: PlatformFeeStanding | null;
    };

/** One payout as the provider keeps it on the payee's account, whoever asked for it. */
export interface PayoutListItem {
  readonly providerReference: ProviderReference;
  /** As `getPayoutStatus`: `SUCCEEDED` is paid, `DECLINED` failed or was canceled. */
  readonly status: MoneyCallStatus;
  /** `null`: not a payment to the payee in the platform's currency, so never one Fixora asked for. */
  readonly amount: Money | null;
  readonly occurredAt: Date;
  /** The Fixora request that the payout's own data names; `null` when it names none Fixora can read. */
  readonly operationId: string | null;
}

/**
 * Every payout of one account since a moment (G-COM-005-19), also one that names no request of Fixora.
 * `complete` as in `DisputeListAnswer`: otherwise the list proves nothing.
 */
export type PayoutListAnswer =
  | { readonly complete: false }
  | { readonly complete: true; readonly payouts: readonly PayoutListItem[] };

/** One hold as the provider keeps it, whoever asked for it (G-COM-005-15). */
export interface HoldListItem {
  readonly providerReference: ProviderReference;
  /** The request of Fixora that the hold itself names; `null` when it names none. */
  readonly operationId: string | null;
  /** The hold was cancelled or ran out, and nothing was ever charged on it. Anything unclear is `false`. */
  readonly gone: boolean;
}

/** Every hold of one customer since a time. `complete` as in `DisputeListAnswer`: otherwise it proves nothing. */
export type HoldListAnswer =
  | { readonly complete: false }
  | { readonly complete: true; readonly holds: readonly HoldListItem[] };

/**
 * A read for a person's use (ADR-0019, amendment 2026-12-24, part B; ADR-0021 SC-7): the objects of a
 * kind created since `notBefore` that carry this operation id. The provider's lists have no filter for
 * it, so the adapter reads the whole time range and fails when it could not read to the end. An empty
 * answer is never proof that nothing was created.
 */
export interface CreatedRecordQuery {
  readonly operationId: string;
  readonly notBefore: Date;
}

/** One object that carries the operation id, with the provider's own time of its creation. */
export interface CreatedRecord {
  readonly reference: ProviderReference;
  readonly occurredAt: Date;
}

/** Payment-side port (section 41). */
export interface PaymentGateway {
  /** The static label of the provider, a lower-case path segment (`webhookPath`'s grammar). */
  readonly provider: string;
  /**
   * Whether an existing hold can be raised here. `false`: `adjustAuthorization` is refused before any send,
   * so a new total needs `replaceAuthorization`.
   */
  readonly raisesHolds: boolean;
  createCustomerReference(
    input: CreateCustomerReferenceInput,
    context: ProviderCallContext,
  ): Promise<CustomerReferenceAnswer>;
  createPaymentEntry(
    input: CreatePaymentEntryInput,
    context: ProviderCallContext,
  ): Promise<PaymentEntry>;
  authorize(input: AuthorizeInput, context: ProviderCallContext): Promise<MoneyCallAnswer>;
  adjustAuthorization(
    input: AdjustAuthorizationInput,
    context: ProviderCallContext,
  ): Promise<MoneyCallAnswer>;
  replaceAuthorization(
    input: ReplaceAuthorizationInput,
    context: ProviderCallContext,
  ): Promise<MoneyCallAnswer>;
  releaseAuthorization(
    input: ReleaseAuthorizationInput,
    context: ProviderCallContext,
  ): Promise<ReleaseAuthorizationAnswer>;
  capture(input: CaptureInput, context: ProviderCallContext): Promise<MoneyCallAnswer>;
  refund(input: RefundInput, context: ProviderCallContext): Promise<MoneyCallAnswer>;
  getPaymentStatus(input: PaymentStatusQuery, context: ProviderCallContext): Promise<StatusAnswer>;
  /** Reads every dispute of one captured charge. It never writes to a dispute (ADR-0021 SC-11). */
  listDisputes(
    input: { readonly disputedReference: ProviderReference },
    context: ProviderCallContext,
  ): Promise<DisputeListAnswer>;
  /** Reads every refund of one captured charge. It never makes, changes or cancels one. */
  listRefunds(
    input: { readonly captureReference: ProviderReference },
    context: ProviderCallContext,
  ): Promise<RefundListAnswer>;
  /**
   * Reads every hold of one customer that was made since `notBefore`, also one that names no request of
   * Fixora. It never makes, changes or cancels one.
   */
  listHolds(
    input: { readonly customerReference: ProviderReference; readonly notBefore: Date },
    context: ProviderCallContext,
  ): Promise<HoldListAnswer>;
  /** The customers on this payee's account that carry the operation id. */
  findCustomerReferences(
    input: CreatedRecordQuery & { readonly payeeReference: ProviderReference },
    context: ProviderCallContext,
  ): Promise<readonly CreatedRecord[]>;
}

/** The payee is the contractor company (FD-11); onboarding is the provider's hosted flow (OD-W6-21). */
export interface OnboardPayeeInput {
  readonly operationId: string;
  readonly payeeOrganizationId: string;
}

export interface PayeeOnboardingAnswer {
  readonly payeeReference: ProviderReference;
  /**
   * The provider's hosted onboarding page a person opens (OD-W6-21), if it gave one. Never given while
   * the provider may still pay the account out by itself.
   */
  readonly onboarding: OnboardingAddress | null;
  readonly occurredAt: Date;
}

/** Where a person goes on with the provider's hosted onboarding; short-lived and CONFIDENTIAL. */
export interface OnboardingAddress {
  readonly url: string;
  readonly expiresAt: Date;
}

/**
 * How a payee's account stands at the provider. **Only `ACTIVE` may ever allow a payment or a payout.**
 *
 * - `PENDING`: not finished yet. The company still has to finish its details with the provider, or the
 *   provider still checks them or has to switch something on. This is where every new account begins; it is no
 *   sanction.
 * - `ACTIVE`: ready, and only Fixora starts its payouts.
 * - `RESTRICTED`: the provider itself limits an account whose company did send its details.
 * - `AUTOMATIC_PAYOUTS`: ready at the provider, but the provider pays it out by itself, or does not say
 *   that it does not. Fixora would not decide when the money leaves (OD-W6-07 A).
 */
export const PAYEE_STATUSES = Object.freeze([
  'PENDING',
  'ACTIVE',
  'RESTRICTED',
  'AUTOMATIC_PAYOUTS',
] as const);
export type PayeeStatus = (typeof PAYEE_STATUSES)[number];

export interface PayeeStatusAnswer {
  readonly status: PayeeStatus;
  readonly occurredAt: Date;
}

export interface CreatePayoutInput {
  readonly operationId: string;
  readonly payeeReference: ProviderReference;
  readonly amount: Money;
}

/** Payout-side port (section 41). */
export interface MarketplacePayoutProvider {
  readonly provider: string;
  /**
   * Whether an account can be made for a company here. `false`: `onboardPayee` and `createOnboardingAddress`
   * are refused before any send, so nobody is offered to start one.
   */
  readonly onboardsPayees: boolean;
  onboardPayee(
    input: OnboardPayeeInput,
    context: ProviderCallContext,
  ): Promise<PayeeOnboardingAnswer>;
  /**
   * G-COM-002-11 (a): another hosted onboarding address for an account that exists. It creates
   * nothing that lasts and moves no money, so it carries no operation id and is not a recorded call
   * (ADR-0019 PC-1, note of 2026-12-25): each request answers a new address. It fails, and gives none,
   * unless the provider has confirmed that it does not pay the account out by itself.
   */
  createOnboardingAddress(
    input: { readonly payeeReference: ProviderReference },
    context: ProviderCallContext,
  ): Promise<OnboardingAddress>;
  getPayeeStatus(
    input: { readonly payeeReference: ProviderReference },
    context: ProviderCallContext,
  ): Promise<PayeeStatusAnswer>;
  createPayout(input: CreatePayoutInput, context: ProviderCallContext): Promise<MoneyCallAnswer>;
  /**
   * The provider's own record of a payout. `SUCCEEDED` means the provider shows it PAID (accepted or
   * on its way is `PENDING`), `DECLINED` that it failed or was canceled (ADR-0019 PC-5, amendment
   * 2026-12-24: a person's confirmed read of it settles the payout).
   */
  getPayoutStatus(input: StatusQuery, context: ProviderCallContext): Promise<StatusAnswer>;
  /** Reads every payout of one payee account created since `notBefore`. It never makes or changes one. */
  listPayouts(
    input: { readonly payeeReference: ProviderReference; readonly notBefore: Date },
    context: ProviderCallContext,
  ): Promise<PayoutListAnswer>;
  /** The payee accounts of the platform that carry the operation id. */
  findPayees(
    input: CreatedRecordQuery,
    context: ProviderCallContext,
  ): Promise<readonly CreatedRecord[]>;
}

/** Every port method, in a fixed order: the gateway's, then the payout provider's. */
export const PAYMENT_GATEWAY_METHODS = Object.freeze([
  'createCustomerReference',
  'createPaymentEntry',
  'authorize',
  'adjustAuthorization',
  'replaceAuthorization',
  'releaseAuthorization',
  'capture',
  'refund',
  'getPaymentStatus',
  'listDisputes',
  'listRefunds',
  'listHolds',
  'findCustomerReferences',
] as const);
export const PAYOUT_PROVIDER_METHODS = Object.freeze([
  'onboardPayee',
  'createOnboardingAddress',
  'getPayeeStatus',
  'createPayout',
  'getPayoutStatus',
  'listPayouts',
  'findPayees',
] as const);
export type PaymentGatewayMethod = (typeof PAYMENT_GATEWAY_METHODS)[number];
export type PayoutProviderMethod = (typeof PAYOUT_PROVIDER_METHODS)[number];

/**
 * The methods that may change state at the provider: each carries an `operationId` and runs through
 * the provider-call record (ADR-0019 PC-1 to PC-4). Reads do not, nor does
 * `createOnboardingAddress`, which leaves nothing behind.
 */
export const MUTATING_OPERATIONS = Object.freeze([
  'createCustomerReference',
  'createPaymentEntry',
  'authorize',
  'adjustAuthorization',
  'replaceAuthorization',
  'releaseAuthorization',
  'capture',
  'refund',
  'onboardPayee',
  'createPayout',
] as const);
export type MutatingOperation = (typeof MUTATING_OPERATIONS)[number];

/**
 * The mutating operations about an amount of money (a release moves none: it frees a hold), with the
 * fact subject their answer is about.
 */
export const MONEY_OPERATION_SUBJECT: Readonly<
  Record<
    | 'authorize'
    | 'adjustAuthorization'
    | 'replaceAuthorization'
    | 'releaseAuthorization'
    | 'capture'
    | 'refund'
    | 'createPayout',
    PaymentFactSubject
  >
> = Object.freeze({
  authorize: 'AUTHORIZATION',
  adjustAuthorization: 'AUTHORIZATION_ADJUSTMENT',
  replaceAuthorization: 'AUTHORIZATION_REPLACEMENT',
  releaseAuthorization: 'AUTHORIZATION_RELEASE',
  capture: 'CAPTURE',
  refund: 'REFUND',
  createPayout: 'PAYOUT_RELEASE',
});
export type MoneyOperation = keyof typeof MONEY_OPERATION_SUBJECT;

/**
 * The calls that create a record and move no money, whose lost answer a person may look up or repeat
 * (ADR-0019, amendment 2026-12-24, part B). `createPaymentEntry` is not one: a homeowner opens another.
 */
export type RecordOperation = 'createCustomerReference' | 'onboardPayee';

export function isRecordOperation(value: unknown): value is RecordOperation {
  return value === 'createCustomerReference' || value === 'onboardPayee';
}

export function isMoneyOperation(value: unknown): value is MoneyOperation {
  return typeof value === 'string' && Object.hasOwn(MONEY_OPERATION_SUBJECT, value);
}

export function isMutatingOperation(value: unknown): value is MutatingOperation {
  return MUTATING_OPERATIONS.some((operation) => operation === value);
}

/** The input type of each mutating operation. */
export interface MutatingInputs {
  readonly createCustomerReference: CreateCustomerReferenceInput;
  readonly createPaymentEntry: CreatePaymentEntryInput;
  readonly authorize: AuthorizeInput;
  readonly adjustAuthorization: AdjustAuthorizationInput;
  readonly replaceAuthorization: ReplaceAuthorizationInput;
  readonly releaseAuthorization: ReleaseAuthorizationInput;
  readonly capture: CaptureInput;
  readonly refund: RefundInput;
  readonly onboardPayee: OnboardPayeeInput;
  readonly createPayout: CreatePayoutInput;
}

/** The answer type of each mutating operation. */
export interface MutatingAnswers {
  readonly createCustomerReference: CustomerReferenceAnswer;
  readonly createPaymentEntry: PaymentEntry;
  readonly authorize: MoneyCallAnswer;
  readonly adjustAuthorization: MoneyCallAnswer;
  readonly replaceAuthorization: MoneyCallAnswer;
  readonly releaseAuthorization: ReleaseAuthorizationAnswer;
  readonly capture: MoneyCallAnswer;
  readonly refund: MoneyCallAnswer;
  readonly onboardPayee: PayeeOnboardingAnswer;
  readonly createPayout: MoneyCallAnswer;
}

/** The two ports a payment flow is composed with. */
export interface PaymentProviders {
  readonly gateway: PaymentGateway;
  readonly payouts: MarketplacePayoutProvider;
}
