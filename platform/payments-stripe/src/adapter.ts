import type { Money } from '@fixora/money';
import { compare, isMoney } from '@fixora/money';
import { type ProviderCallContext, isProviderFailure } from '@fixora/platform-adapters';
import type {
  AdjustAuthorizationInput,
  AuthorizeInput,
  CaptureInput,
  CreateCustomerReferenceInput,
  CreatePaymentEntryInput,
  CreatePayoutInput,
  CreatedRecord,
  CreatedRecordQuery,
  CustomerReferenceAnswer,
  DisputeListAnswer,
  DisputeListItem,
  MarketplacePayoutProvider,
  MoneyCallAnswer,
  MoneyCallStatus,
  MutatingOperation,
  OnboardPayeeInput,
  OnboardingAddress,
  PayeeOnboardingAnswer,
  PayeeStatus,
  PayeeStatusAnswer,
  PaymentDisputeStanding,
  PaymentEntry,
  PaymentFactSubject,
  PaymentGateway,
  PaymentStatusQuery,
  PayoutListAnswer,
  PayoutListItem,
  RefundInput,
  HoldListAnswer,
  HoldListItem,
  PlatformFeeStanding,
  RefundListAnswer,
  RefundListItem,
  ReleaseAuthorizationAnswer,
  ReleaseAuthorizationInput,
  ReplaceAuthorizationInput,
  StatusAnswer,
  StatusQuery,
} from '@fixora/platform-payments';
import { isRecord } from '@fixora/shared-types';

import { fromStripeAmount, toStripeAmount, toStripeFee } from './amounts.js';
import {
  type CompositeReference,
  OPERATION_METADATA_KEY,
  composite,
  idempotencyKey,
  isAccountId,
  namedRequestOf,
  parseComposite,
  parseObjectId,
} from './references.js';
import {
  STRIPE_ACCOUNT_CREATION_API_VERSION,
  STRIPE_FOLLOW_UP_TIMEOUT_MS,
  STRIPE_PROVIDER_NAME,
  type StripeApi,
  type StripeClient,
  type StripeFetch,
  createStripeClient,
  accessRefused,
  failure,
  meaningOf,
} from './transport.js';

/**
 * The Stripe Connect adapter of both payment ports (FIX-COM-006 Part 2; ADR-0021 SC-1 to SC-8, SC-11),
 * direct charges with an application fee (SC-2 option A, accepted 2026-12-01). Every object of a
 * payment is created on the payee's connected account (the `Stripe-Account` header); references are
 * composites `acct_…/<id>` (`references.ts`). Every mutating call sends the idempotency key
 * `fixora.v1.<operation>.<operationId>` and `metadata.fixora_operation_id` on what it creates
 * (SC-4); nothing else of Fixora is sent (no name, address, email or person). The adapter makes no
 * database statement and is called by `callPaymentProvider` with no transaction open (ADR-0019 PC-4,
 * ADR-0011 T1). It never computes a fee: the platform fee arrives from Commerce's active
 * `commerce.platform-fee` version (SC-3 item 3), and Stripe returns its own card fee.
 *
 * **Port shape.** The port requires `payeeReference` on `createCustomerReference` (SC-3 item 1,
 * G-COM-002-1) and `platformFee` on `capture` (SC-3 item 3, P2-D3); the adapter still refuses a
 * malformed one before any send. A capture's answer carries Stripe's card fee (`processingFee`),
 * which the port reads. A refund's answer carries no `platformFeeReturned`: Stripe reports the
 * returned share on the platform's application fee, not on the refund, so `listRefunds` reads it there
 * (G-COM-005-41). The port
 * carries SC-7's read inputs on a status read by operation id (P2-D3): the connected account it is
 * made on (`accountReference`), the time the call was claimed (`notBefore`; a list is narrowed to
 * objects created from five minutes before it) and, for a refund, the payment it refunds
 * (`paymentReference`, a `pi_` or `ch_` composite of the same account) or, for a release, the hold it
 * releases (a `pi_` composite of the same account). Each is optional in the
 * port, so the read is **refused before anything is sent** (`PROVIDER_REJECTED`) while the account,
 * or the claim time a list needs, is absent. A refund or a payout read by operation id reads every
 * page of its list since the claim; past `RECORD_LIST_PAGES` it fails as unknown, never "not found".
 *
 * **Searches for a lost record** (SC-7, amendment 2026-12-24, part B): `findCustomerReferences` and
 * `findPayees` read every page of the time range and answer the objects that carry the operation id.
 * They write nothing, so `findPayees` also answers while onboarding is withheld.
 *
 * **Withheld (fail closed):**
 * - `onboardPayee` and `createOnboardingAddress` while the environment has no connected-account configuration (`payeeOnboarding`), which
 *   carries the negative-balance liability and merchant-of-record questions (P2-O4);
 * - `createPayout` and `getPayoutStatus` unless `payouts: 'enabled'` (G-COM-002-8; P2-D10).
 * - `adjustAuthorization`, and the option that asks for it on a first hold, unless `holdRaises: 'enabled'`
 *   (G-HO-013-H5-2).
 * - No method submits, updates or closes a dispute (SC-11, OD-W6-13); a source scan holds it.
 */

/**
 * How a connected account is created and onboarded (SC-7, OD-W6-21 A; Accounts v2, amendment of
 * 2026-12-29). Decided for Staging and test money only, not for real money: these values carry who pays Stripe's fees, who bears a negative balance
 * and who is the merchant of record (P2-O4, counsel and Stripe). Stripe takes them once, when the
 * account is created. `null` (every environment but Staging) refuses `onboardPayee` before any send.
 */
export interface StripePayeeOnboarding {
  /** The Stripe-hosted dashboard the company gets. */
  readonly dashboard: 'express' | 'full' | 'none';
  /**
   * Whom Stripe charges its fees for a direct charge: `stripe` takes them from the company's account
   * (OD-W6-05: the contractor absorbs the card fee); `application` bills Fixora.
   */
  readonly feesCollector: 'application' | 'stripe';
  /** Who bears a negative balance of the company's account: Fixora (`application`) or Stripe. */
  readonly lossesCollector: 'application' | 'stripe';
  /** The country of the connected account (ISO 3166-1 alpha-2). */
  readonly country: string;
  /** Where Stripe sends the person when the onboarding link has expired, and when it is done. */
  readonly refreshUrl: string;
  readonly returnUrl: string;
}

export interface StripePaymentProviderOptions {
  /** The server key (revealed only into the SDK client). */
  readonly secretKey: string;
  /** The transport; the global `fetch` in a deployable, a recorder in tests. */
  readonly fetch: StripeFetch;
  /** The connected-account onboarding; `null` withholds `onboardPayee` (P2-O4). */
  readonly payeeOnboarding: StripePayeeOnboarding | null;
  /** `withheld` (every deployable until G-COM-002-8) refuses payouts before any send. */
  readonly payouts: 'withheld' | 'enabled';
  /**
   * Whether the account has Stripe's incremental authorization. `withheld`: a first hold does not ask for
   * it, because Stripe refuses the whole hold on an account without it, also when it is asked for
   * `if_available`; and a raise is refused before any send.
   */
  readonly holdRaises: 'withheld' | 'enabled';
  /** Fallback for an answer that carries no time of its own (a decline); the real clock otherwise. */
  readonly clock?: () => Date;
}

/**
 * Engineering constant: how long Fixora offers a hosted-fields entry before asking for a new one.
 * A SetupIntent's client secret does not expire at Stripe; this bounds how long the payer's screen
 * may use one (G-COM-002-1 D-5: every request makes a new entry).
 */
export const PAYMENT_ENTRY_LIFETIME_MS = 60 * 60 * 1000;

type Obj = Record<string, unknown>;

function asObject(value: unknown, operation: string): Obj {
  if (!isRecord(value)) throw failure('PROVIDER_INVALID_RESPONSE', operation);
  return value;
}

function stringField(value: Obj, key: string, operation: string): string {
  const found = value[key];
  if (typeof found !== 'string' || found === '') {
    throw failure('PROVIDER_INVALID_RESPONSE', operation);
  }
  return found;
}

/** When an object of Stripe's v2 API was created: a UTC text (RFC 3339), where v1 answers seconds. */
function createdAtV2(value: Obj, operation: string): Date {
  const { created } = value;
  const time =
    typeof created === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(created)
      ? Date.parse(created)
      : Number.NaN;
  if (!Number.isFinite(time)) throw failure('PROVIDER_INVALID_RESPONSE', operation);
  return new Date(time);
}

function createdAt(value: Obj, operation: string): Date {
  const created = value.created;
  if (typeof created !== 'number' || !Number.isSafeInteger(created) || created <= 0) {
    throw failure('PROVIDER_INVALID_RESPONSE', operation);
  }
  return new Date(created * 1000);
}

/** The provider's own time of an answer that did not create its object: the `Date` header. */
function answeredAt(value: Obj, fallback: () => Date): Date {
  // the SDK's fetch client keeps the response as `lastResponse` (a fetch `Response`)
  const headers = (value as { lastResponse?: { headers?: unknown } }).lastResponse?.headers;
  const header =
    headers instanceof Headers ? headers.get('date') : isRecord(headers) ? headers.date : undefined;
  const time = typeof header === 'string' ? Date.parse(header) : Number.NaN;
  return Number.isFinite(time) ? new Date(time) : fallback();
}

/**
 * The composite reference of an object Stripe answered, when its id has one of `kinds` as prefix;
 * any other id is an answer Fixora cannot read (never a `TypeError` that would read as unclear).
 */
function referenceOf(
  account: string,
  value: Obj,
  kinds: readonly string[],
  operation: string,
): string {
  const id = parseObjectId(stringField(value, 'id', operation), kinds);
  if (id === null || !isAccountId(account)) throw failure('PROVIDER_INVALID_RESPONSE', operation);
  return composite(account, id);
}

function positive(amount: Money | null, operation: string): Money {
  if (amount === null || amount.amountMinor < 1n) {
    throw failure('PROVIDER_INVALID_RESPONSE', operation);
  }
  return amount;
}

function moneyAnswer(
  status: MoneyCallStatus,
  providerReference: string | null,
  amount: Money | null,
  occurredAt: Date,
): MoneyCallAnswer {
  return Object.freeze({ status, providerReference, amount, occurredAt });
}

const PAYMENT_INTENT = ['pi'];
const CHARGE_OR_INTENT = ['pi', 'ch'];
const CUSTOMER = ['cus'];
const REFUND = ['re'];
const PAYOUT = ['po'];
const DISPUTE = ['dp', 'du'];
const PAYMENT_METHOD = ['pm'];
const SETUP_INTENT = ['seti'];
/** A payment method's own id, given plain or as a composite of this very account; else `null`. */
function methodOn(account: string, reference: string): string | null {
  const composed = parseComposite(reference, PAYMENT_METHOD);
  if (composed !== null) return composed.account === account ? composed.objectId : null;
  return parseObjectId(reference, PAYMENT_METHOD);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The metadata key a successful raise writes on the intent: the raise's operation id (a Fixora
 * operation id, like SC-4's `fixora_operation_id`; nothing else).
 */
export const ADJUSTMENT_METADATA_KEY = 'fixora_adjustment_operation_id';

/** How many pages of 100 items are read before a list that must be whole counts as unread. */
const MAX_LIST_PAGES = 10;

/** What a list about one charge is asked with. */
interface OfCharge {
  readonly payment_intent?: string;
  readonly charge?: string;
}
/** Which page of a list is asked for. */
interface PageQuery {
  readonly limit: number;
  readonly starting_after?: string;
}
interface ListPage {
  readonly data: unknown;
  readonly has_more: unknown;
}
/** An amount is held as a `bigint`, which JSON has no form for. */
const listText = (items: unknown): string | undefined =>
  JSON.stringify(items, (_key, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  );

/**
 * The most pages of 100 one search by operation id reads. An engineering bound; past it the search is
 * unclear, never "none", and a person looks at the provider's own dashboard.
 */
export const RECORD_LIST_PAGES = 50;

/** How far before the call's claim a listed object may have been created (clock skew). */
const LIST_SKEW_SECONDS = 300;

/**
 * The `created` filter of a list read by operation id: from `LIST_SKEW_SECONDS` before the call was
 * claimed. Without the claim time the read is refused before any send (no unbounded scan).
 */
function createdSince(notBefore: unknown, operation: string): { readonly gte: number } {
  if (!(notBefore instanceof Date) || !Number.isFinite(notBefore.getTime())) {
    throw failure('PROVIDER_REJECTED', operation);
  }
  return { gte: Math.max(0, Math.floor(notBefore.getTime() / 1000) - LIST_SKEW_SECONDS) };
}

/** A PaymentIntent's status for a first hold or a raise (SC-6, SC-8). */
function holdAnswer(intent: Obj, account: string, operation: string, at: Date): MoneyCallAnswer {
  const reference = referenceOf(account, intent, PAYMENT_INTENT, operation);
  switch (intent.status) {
    case 'requires_capture':
      return moneyAnswer(
        'SUCCEEDED',
        reference,
        positive(fromStripeAmount(intent.amount_capturable, intent.currency), operation),
        at,
      );
    case 'processing':
      return moneyAnswer('PENDING', reference, null, at);
    // the homeowner is not present at authorization (SC-8 row 2; plan P2-D15 b): no hold
    case 'requires_action':
    case 'requires_payment_method':
    case 'requires_confirmation':
    case 'canceled':
      return moneyAnswer('DECLINED', reference, null, at);
    default:
      // `succeeded` cannot follow a manual-capture hold; anything unknown is unclear (Part 1 D-4)
      throw failure('PROVIDER_INVALID_RESPONSE', operation);
  }
}

/** When Stripe says the intent was cancelled (`canceled_at`), or `null` when it does not. */
function canceledAt(intent: Obj): Date | null {
  const at = intent.canceled_at;
  return typeof at === 'number' && Number.isSafeInteger(at) && at > 0 ? new Date(at * 1000) : null;
}

/** The `cancellation_reason` values Stripe itself writes when a hold runs out; Fixora sends none. */
const EXPIRED_REASONS: readonly unknown[] = Object.freeze(['automatic', 'expired']);

/**
 * ADR-0023 RH-1, RH-9: what an intent proves about the release of its hold. `canceled`: the hold has
 * ended, whoever ended it, and the amount is the hold it had (`amount`, raises included). `succeeded`:
 * it was charged, so it can never be released. Any other status proves nothing.
 */
function releaseOutcome(
  intent: Obj,
  operation: string,
): { readonly status: 'SUCCEEDED' | 'DECLINED'; readonly amount: Money | null } | null {
  if (intent.status === 'canceled') {
    const amount = positive(fromStripeAmount(intent.amount, intent.currency), operation);
    return { status: 'SUCCEEDED', amount };
  }
  return intent.status === 'succeeded' ? { status: 'DECLINED', amount: null } : null;
}

function refundStatus(refund: Obj, operation: string): MoneyCallStatus {
  switch (refund.status) {
    case 'succeeded':
      return 'SUCCEEDED';
    case 'pending':
    case 'requires_action':
      return 'PENDING';
    case 'failed':
    case 'canceled':
      return 'DECLINED';
    default:
      throw failure('PROVIDER_INVALID_RESPONSE', operation);
  }
}

function payoutStatus(payout: Obj, operation: string): MoneyCallStatus {
  switch (payout.status) {
    case 'paid':
      return 'SUCCEEDED';
    case 'pending':
    case 'in_transit':
      return 'PENDING';
    case 'failed':
    case 'canceled':
      return 'DECLINED';
    default:
      throw failure('PROVIDER_INVALID_RESPONSE', operation);
  }
}

/** `warning_closed` ended without a chargeback; a status this version does not know is still open. */
function disputeStanding(status: unknown): PaymentDisputeStanding {
  if (status === 'won') return 'WON';
  if (status === 'lost') return 'LOST';
  return status === 'warning_closed' ? 'OTHER' : 'OPEN';
}

/** Stripe's own card fee of a captured charge (`stripe_fee`), or `null` when not yet readable. */
function processingFeeOf(intent: Obj): Money | null {
  const charge = intent.latest_charge;
  const transaction = isRecord(charge) ? charge.balance_transaction : undefined;
  if (!isRecord(transaction) || !Array.isArray(transaction.fee_details)) return null;
  const fees = transaction.fee_details.filter(
    (detail): detail is Obj => isRecord(detail) && detail.type === 'stripe_fee',
  );
  if (fees.length !== 1 || fees[0] === undefined) return null;
  return fromStripeAmount(fees[0].amount, fees[0].currency);
}

/**
 * The platform fee on a captured charge (`application_fee_amount`; G-COM-005-21), or `null` when the charge
 * does not say, or its balance transaction lists its fees and does not name exactly this one.
 */
function platformFeeOf(intent: Obj): Money | null {
  const charge = intent.latest_charge;
  if (!isRecord(charge) || !Number.isSafeInteger(charge.application_fee_amount)) return null;
  const transaction = charge.balance_transaction;
  if (isRecord(transaction) && Array.isArray(transaction.fee_details)) {
    const taken = transaction.fee_details.filter(
      (detail): detail is Obj => isRecord(detail) && detail.type === 'application_fee',
    );
    const named = taken.length > 0 || charge.application_fee_amount === 0;
    if (!named || taken.some((detail) => detail.amount !== charge.application_fee_amount)) {
      return null;
    }
  }
  return fromStripeAmount(charge.application_fee_amount, charge.currency);
}

/**
 * Until when Stripe keeps a hold that stands (`capture_before` of its charge; G-COM-006-1), or `null` when the
 * charge does not say. It differs by card and by how the hold was made, so no fixed time stands for it.
 */
function holdEndOf(intent: Obj): Date | null {
  const charge = intent.latest_charge;
  const details = isRecord(charge) ? charge.payment_method_details : undefined;
  const card = isRecord(details) ? details.card : undefined;
  const at = isRecord(card) ? card.capture_before : undefined;
  return typeof at === 'number' && Number.isSafeInteger(at) && at > 0 ? new Date(at * 1000) : null;
}

function metadataOf(operationId: string): Record<string, string> {
  return { [OPERATION_METADATA_KEY]: operationId };
}

function hasOperation(value: unknown, operationId: string): value is Obj {
  return (
    isRecord(value) &&
    isRecord(value.metadata) &&
    value.metadata[OPERATION_METADATA_KEY] === operationId
  );
}

/** The operation id the object itself carries, whatever it is. */
function namedOperation({ metadata }: Obj): string | null {
  const named = isRecord(metadata) ? metadata[OPERATION_METADATA_KEY] : undefined;
  return typeof named === 'string' ? named : null;
}

const ofCharge = (charge: CompositeReference): OfCharge =>
  charge.kind === 'pi' ? { payment_intent: charge.objectId } : { charge: charge.objectId };

/** True only when Stripe says that it pays out by hand (`manual`), never by its own schedule. */
function paidOutByHand(payouts: unknown): boolean {
  return isRecord(payouts) && isRecord(payouts.schedule) && payouts.schedule.interval === 'manual';
}

/**
 * Whether the answer is the account that was asked for, with the fields below. One that says less, or is
 * about another account, tells nothing about this one: it is no answer, and never "not finished". A
 * field Stripe states as `null` is stated. Missing payout settings or a missing `details_submitted` is
 * still an answer: the status is then a cautious one, never `ACTIVE`.
 */
function isAccountAnswer(answer: Obj, asked: string): boolean {
  const { requirements } = answer;
  return (
    answer.object === 'account' &&
    answer.id === asked &&
    typeof answer.charges_enabled === 'boolean' &&
    typeof answer.payouts_enabled === 'boolean' &&
    isRecord(requirements) &&
    (requirements.currently_due === null || Array.isArray(requirements.currently_due)) &&
    (requirements.disabled_reason === null || typeof requirements.disabled_reason === 'string')
  );
}

/**
 * SC-7 (amendment of 2026-12-29). A new account is switched off with `requirements.past_due` before
 * anybody has typed anything: while the company has not sent its details, that reason means "not
 * finished", not a restriction. After the sign-up Stripe checks what the company sent, for seconds or
 * longer: `requirements.pending_verification` is not finished either (sandbox, 2026-12-29; every new
 * company goes through it). Every other reason is Stripe's own and stays one.
 */
function payeeStatus(account: Obj): PayeeStatus {
  const requirements = isRecord(account.requirements) ? account.requirements : {};
  const { currently_due: due, disabled_reason: disabled } = requirements;
  if (typeof disabled === 'string' && disabled !== '') {
    return disabled === 'requirements.pending_verification' ||
      (disabled === 'requirements.past_due' && account.details_submitted === false)
      ? 'PENDING'
      : 'RESTRICTED';
  }
  const ready =
    account.charges_enabled === true &&
    account.payouts_enabled === true &&
    Array.isArray(due) &&
    due.length === 0;
  if (!ready) return 'PENDING';
  const { settings } = account;
  return isRecord(settings) && paidOutByHand(settings.payouts) ? 'ACTIVE' : 'AUTOMATIC_PAYOUTS';
}

/** Builds both ports over one client. Registered by the composing deployable only. */
export function createStripePaymentProviders(options: StripePaymentProviderOptions): {
  readonly gateway: PaymentGateway;
  readonly payouts: MarketplacePayoutProvider;
} {
  if (!isRecord(options) || typeof options.secretKey !== 'string' || options.secretKey === '') {
    throw new TypeError('createStripePaymentProviders: options.secretKey is required');
  }
  if (typeof options.fetch !== 'function') {
    throw new TypeError('createStripePaymentProviders: options.fetch is required');
  }
  const payoutMode: unknown = options.payouts;
  if (payoutMode !== 'withheld' && payoutMode !== 'enabled') {
    throw new TypeError("createStripePaymentProviders: options.payouts is 'withheld' or 'enabled'");
  }
  const raiseMode: unknown = options.holdRaises;
  if (raiseMode !== 'withheld' && raiseMode !== 'enabled') {
    throw new TypeError(
      "createStripePaymentProviders: options.holdRaises is 'withheld' or 'enabled'",
    );
  }
  const stripe: StripeClient = createStripeClient(options.secretKey, options.fetch);
  const clock = options.clock ?? (() => new Date());
  const onboarding = options.payeeOnboarding;
  const payoutsEnabled = options.payouts === 'enabled';
  const raisesEnabled = options.holdRaises === 'enabled';

  type Meaning = ReturnType<typeof meaningOf>;
  /** What one request gave: the object Stripe answered, or the answer `onError` made of its error. */
  type Sent<T> =
    { readonly ok: true; readonly value: Obj } | { readonly ok: false; readonly answer: T };

  const rethrow =
    (operation: string) =>
    (meaning: Meaning): never => {
      if (meaning.kind !== 'FAILURE') throw failure('PROVIDER_REJECTED', operation);
      if (meaning.accessRefused === true) throw accessRefused(operation);
      throw failure(meaning.code, operation);
    };

  /**
   * One request. A Stripe error is handed to `onError`, which makes an answer of it (a decline, an
   * absent object) or throws the port failure (SC-8). A cancelled call sends nothing and may be
   * claimed again (Part 1 dispatch rule).
   */
  async function attempt<T>(
    operation: string,
    context: ProviderCallContext,
    request: () => Promise<unknown>,
    onError: (meaning: Meaning) => T,
    api: StripeApi = 'v1',
  ): Promise<Sent<T>> {
    if (context.cancellation.aborted) throw failure('PROVIDER_UNAVAILABLE', operation);
    let raw: unknown;
    try {
      raw = await request();
    } catch (error) {
      return { ok: false, answer: onError(meaningOf(error, api)) };
    }
    return { ok: true, value: asObject(raw, operation) };
  }

  /** One request whose every error is a port failure. */
  async function send(
    operation: string,
    context: ProviderCallContext,
    request: () => Promise<unknown>,
    api: StripeApi = 'v1',
  ): Promise<Obj> {
    const sent = await attempt(operation, context, request, rethrow(operation), api);
    if (!sent.ok) throw failure('PROVIDER_OUTCOME_UNKNOWN', operation);
    return sent.value;
  }

  /** Reads answer `found: false` for an object Stripe does not have (never proof: PC-5). */
  const notFoundIsAbsent =
    (operation: string) =>
    (meaning: Meaning): StatusAnswer => {
      if (meaning.kind === 'NOT_FOUND') return Object.freeze({ found: false });
      return rethrow(operation)(meaning);
    };

  /** A card decline is an answer of a hold or a raise, not a failure (SC-8 row 1). */
  const declinedAnswer =
    (account: string, operation: string) =>
    (meaning: Meaning): MoneyCallAnswer => {
      if (meaning.kind === 'CARD_DECLINED') {
        const id = parseObjectId(meaning.paymentIntentId, PAYMENT_INTENT);
        return moneyAnswer('DECLINED', id === null ? null : composite(account, id), null, clock());
      }
      return rethrow(operation)(meaning);
    };

  /**
   * A card refused on a capture (SC-8, the row of 2026-12-24): an answer only when Stripe's 402
   * `card_error` names the very intent being captured. It says that this capture took no money, not
   * that the hold still stands. An error naming no intent, or another one, proves nothing about this
   * capture and stays a rejection for a person.
   */
  const refusedCapture =
    (hold: { readonly account: string; readonly objectId: string }, operation: string) =>
    (meaning: Meaning): MoneyCallAnswer =>
      meaning.kind === 'CARD_DECLINED' && meaning.paymentIntentId === hold.objectId
        ? moneyAnswer('DECLINED', composite(hold.account, hold.objectId), null, clock())
        : rethrow(operation)(meaning);

  /** The call's idempotency key (SC-4); an operation id that is not a uuid sends nothing. */
  const keyFor = (operation: MutatingOperation, operationId: string): string => {
    if (!UUID.test(operationId)) throw failure('PROVIDER_REJECTED', operation);
    return idempotencyKey(operation, operationId);
  };

  /** A query's operation id, checked before it is put into a search (a lower-case uuid only). */
  const queriedOperation = (value: unknown, operation: string): string => {
    if (typeof value !== 'string' || !UUID.test(value))
      throw failure('PROVIDER_REJECTED', operation);
    return value;
  };

  /**
   * Every object of a list since the claim that carries the operation id (ADR-0021 SC-7, amendment
   * 2026-12-24, part B). Stripe filters by creation time only, so every page is read; a list that does
   * not end within `RECORD_LIST_PAGES` pages is unclear, never "none".
   */
  async function everyRecord(
    operation: string,
    context: ProviderCallContext,
    input: CreatedRecordQuery,
    page: (query: {
      readonly limit: number;
      readonly created: { readonly gte: number };
      readonly starting_after?: string;
    }) => Promise<unknown>,
  ): Promise<readonly Obj[]> {
    const operationId = queriedOperation(input.operationId, operation);
    const created = createdSince(input.notBefore, operation);
    const found = new Map<string, Obj>();
    let after: string | undefined;
    for (let read = 0; read < RECORD_LIST_PAGES; read += 1) {
      const listed = await send(operation, context, () =>
        page({ limit: 100, created, ...(after === undefined ? {} : { starting_after: after }) }),
      );
      const data: unknown = listed.data;
      if (!Array.isArray(data) || typeof listed.has_more !== 'boolean') {
        throw failure('PROVIDER_INVALID_RESPONSE', operation);
      }
      let last: string | undefined;
      for (const item of data) {
        last = stringField(asObject(item, operation), 'id', operation);
        // an object may show on two pages when others are created meanwhile
        if (hasOperation(item, operationId)) found.set(last, item);
      }
      if (!listed.has_more) return [...found.values()];
      if (last === undefined) throw failure('PROVIDER_INVALID_RESPONSE', operation);
      after = last;
    }
    throw failure('PROVIDER_OUTCOME_UNKNOWN', operation);
  }

  /** One hold on a saved card (SC-2, SC-6): a first one, or one that takes the place of another. */
  async function placeHold(
    operation: string,
    context: ProviderCallContext,
    hold: {
      readonly account: string;
      readonly customerId: string;
      readonly methodId: string;
      readonly amount: NonNullable<ReturnType<typeof toStripeAmount>>;
      readonly operationId: string;
      readonly key: string;
    },
  ): Promise<MoneyCallAnswer> {
    const sent = await attempt(
      operation,
      context,
      () =>
        stripe.paymentIntents.create(
          {
            amount: hold.amount.value,
            currency: hold.amount.currency,
            customer: hold.customerId,
            payment_method: hold.methodId,
            allowed_payment_method_types: ['card'],
            capture_method: 'manual',
            confirm: true,
            off_session: true,
            // OD-W6-03: the hold may rise on approved extra work. Asked for only on an account
            // that has it: elsewhere Stripe refuses the hold itself (sandbox run of 2026-12-29)
            ...(raisesEnabled
              ? {
                  payment_method_options: {
                    card: { request_incremental_authorization: 'if_available' as const },
                  },
                }
              : {}),
            metadata: metadataOf(hold.operationId),
          },
          { idempotencyKey: hold.key, stripeAccount: hold.account },
        ),
      declinedAnswer(hold.account, operation),
    );
    if (!sent.ok) return sent.answer;
    return holdAnswer(sent.value, hold.account, operation, createdAt(sent.value, operation));
  }

  /**
   * The card a hold was made on, read from the hold itself, because Fixora keeps no card reference. It moves
   * nothing, so a read that fails means that nothing was sent (`PROVIDER_UNAVAILABLE`).
   */
  async function cardOfHold(
    hold: { readonly account: string; readonly objectId: string },
    customerId: string,
    operation: string,
    context: ProviderCallContext,
  ): Promise<string> {
    const read = await attempt(
      operation,
      context,
      () => stripe.paymentIntents.retrieve(hold.objectId, {}, { stripeAccount: hold.account }),
      (meaning): never => {
        throw failure(
          meaning.kind === 'NOT_FOUND' ? 'PROVIDER_REJECTED' : 'PROVIDER_UNAVAILABLE',
          operation,
        );
      },
    );
    if (!read.ok) throw failure('PROVIDER_UNAVAILABLE', operation);
    const intent = read.value;
    const idOf = (value: unknown) => (isRecord(value) ? value.id : value);
    const card = parseObjectId(idOf(intent.payment_method), PAYMENT_METHOD);
    // the hold must be this customer's: another one's card is never charged for them
    if (intent.id !== hold.objectId || idOf(intent.customer) !== customerId || card === null) {
      throw failure('PROVIDER_REJECTED', operation);
    }
    return card;
  }

  /**
   * Whether Stripe took Fixora's fee from this charge (SC-3 item 5, amendment 2026-12-29). Stripe
   * refuses a refund that asks for a fee the charge does not have (test mode run of 2026-12-29), and a
   * fee may be zero. The fee of a charge never changes, so a repeat sends the same request. Nothing has
   * changed at Stripe yet: a read whose outcome is unclear leaves the refund provably not sent.
   */
  async function feeWasTaken(
    captured: CompositeReference,
    operation: string,
    context: ProviderCallContext,
  ): Promise<boolean> {
    const on = { stripeAccount: captured.account, timeout: STRIPE_FOLLOW_UP_TIMEOUT_MS };
    const read = await attempt(
      operation,
      context,
      () =>
        captured.kind === 'pi'
          ? stripe.paymentIntents.retrieve(captured.objectId, { expand: ['latest_charge'] }, on)
          : stripe.charges.retrieve(captured.objectId, {}, on),
      (meaning): never => {
        if (meaning.kind === 'FAILURE' && meaning.code === 'PROVIDER_OUTCOME_UNKNOWN') {
          throw failure('PROVIDER_UNAVAILABLE', operation);
        }
        return rethrow(operation)(meaning);
      },
    );
    if (!read.ok) throw failure('PROVIDER_UNAVAILABLE', operation);
    const charge =
      captured.kind === 'pi' ? asObject(read.value.latest_charge, operation) : read.value;
    const fee = charge.application_fee_amount;
    if (fee === null) return false;
    if (typeof fee !== 'number') throw failure('PROVIDER_INVALID_RESPONSE', operation);
    return fee > 0;
  }

  /**
   * What Stripe keeps of Fixora's fee on this charge (G-COM-005-41): `amount` and `amount_refunded` of the
   * platform's own application fee, so it is read on the platform's account. It stands beside the list of
   * refunds: when it cannot be read, or is not one fee of this charge, the list counts all the same.
   */
  async function feeStandingOf(
    charge: string,
    operation: string,
    context: ProviderCallContext,
  ): Promise<PlatformFeeStanding | null> {
    const read = await attempt(
      operation,
      context,
      () =>
        stripe.applicationFees.list({ charge, limit: 2 }, { timeout: STRIPE_FOLLOW_UP_TIMEOUT_MS }),
      () => null,
    ).catch((error: unknown) => {
      // a body that is no object, or a caller that stopped waiting: the list was read all the same
      if (isProviderFailure(error)) return null;
      throw error;
    });
    if (read?.ok !== true) return null;
    const { data, has_more: hasMore } = read.value;
    if (!Array.isArray(data) || hasMore !== false || data.length !== 1) return null;
    const fee: unknown = data[0];
    if (!isRecord(fee) || (isRecord(fee.charge) ? fee.charge.id : fee.charge) !== charge)
      return null;
    const taken = fromStripeAmount(fee.amount, fee.currency);
    const returned = fromStripeAmount(fee.amount_refunded, fee.currency);
    if (taken === null || returned === null || compare(returned, taken) > 0) return null;
    return Object.freeze({ taken, returned });
  }

  const gateway: PaymentGateway = Object.freeze({
    provider: STRIPE_PROVIDER_NAME,
    raisesHolds: raisesEnabled,

    async createCustomerReference(
      input: CreateCustomerReferenceInput,
      context: ProviderCallContext,
    ): Promise<CustomerReferenceAnswer> {
      const operation = 'createCustomerReference';
      const key = keyFor(operation, input.operationId);
      const account = input.payeeReference;
      if (!isAccountId(account)) throw failure('PROVIDER_REJECTED', operation);
      const customer = await send(operation, context, () =>
        stripe.customers.create(
          { metadata: metadataOf(input.operationId) },
          {
            idempotencyKey: key,
            stripeAccount: account,
          },
        ),
      );
      return Object.freeze({
        customerReference: referenceOf(account, customer, CUSTOMER, operation),
        occurredAt: createdAt(customer, operation),
      });
    },

    async createPaymentEntry(
      input: CreatePaymentEntryInput,
      context: ProviderCallContext,
    ): Promise<PaymentEntry> {
      const operation = 'createPaymentEntry';
      const key = keyFor(operation, input.operationId);
      const customer = parseComposite(input.customerReference, CUSTOMER);
      if (customer === null) throw failure('PROVIDER_REJECTED', operation);
      const intent = await send(operation, context, () =>
        stripe.setupIntents.create(
          {
            customer: customer.objectId,
            usage: 'off_session',
            allowed_payment_method_types: ['card'],
            metadata: metadataOf(input.operationId),
          },
          {
            idempotencyKey: key,
            stripeAccount: customer.account,
          },
        ),
      );
      const created = createdAt(intent, operation);
      const entry = {
        kind: 'PROVIDER_HOSTED_FIELDS' as const,
        entryReference: referenceOf(customer.account, intent, SETUP_INTENT, operation),
        clientToken: stringField(intent, 'client_secret', operation),
        // G-COM-002-1 (#613): the account the browser library is opened with
        accountReference: customer.account,
        expiresAt: new Date(created.getTime() + PAYMENT_ENTRY_LIFETIME_MS),
      };
      return Object.freeze(entry);
    },

    async authorize(input: AuthorizeInput, context: ProviderCallContext): Promise<MoneyCallAnswer> {
      const operation = 'authorize';
      const key = keyFor(operation, input.operationId);
      const customer = parseComposite(input.customerReference, CUSTOMER);
      const amount = toStripeAmount(input.amount);
      const methodId =
        customer === null ? null : methodOn(customer.account, input.paymentMethodReference);
      if (customer === null || amount === null || methodId === null) {
        throw failure('PROVIDER_REJECTED', operation);
      }
      return placeHold(operation, context, {
        account: customer.account,
        customerId: customer.objectId,
        methodId,
        amount,
        operationId: input.operationId,
        key,
      });
    },

    async adjustAuthorization(
      input: AdjustAuthorizationInput,
      context: ProviderCallContext,
    ): Promise<MoneyCallAnswer> {
      const operation = 'adjustAuthorization';
      if (!raisesEnabled) throw failure('PROVIDER_REJECTED', operation);
      const key = keyFor(operation, input.operationId);
      const hold = parseComposite(input.authorizationReference, PAYMENT_INTENT);
      const amount = toStripeAmount(input.amount);
      if (hold === null || amount === null) throw failure('PROVIDER_REJECTED', operation);
      const sent = await attempt(
        operation,
        context,
        () =>
          stripe.paymentIntents.incrementAuthorization(
            hold.objectId,
            // the new total held, as the port defines (not a difference); the raise's operation id
            // is written on the intent only when the raise succeeds, so a later read of the first
            // hold can tell the held amount is no longer the authorization's (P2-7 review)
            { amount: amount.value, metadata: { [ADJUSTMENT_METADATA_KEY]: input.operationId } },
            {
              idempotencyKey: key,
              stripeAccount: hold.account,
            },
          ),
        declinedAnswer(hold.account, operation),
      );
      if (!sent.ok) return sent.answer;
      return holdAnswer(sent.value, hold.account, operation, answeredAt(sent.value, clock));
    },

    async replaceAuthorization(
      input: ReplaceAuthorizationInput,
      context: ProviderCallContext,
    ): Promise<MoneyCallAnswer> {
      const operation = 'replaceAuthorization';
      const key = keyFor(operation, input.operationId);
      const replaced = parseComposite(input.replacedAuthorizationReference, PAYMENT_INTENT);
      const customer = parseComposite(input.customerReference, CUSTOMER);
      const amount = toStripeAmount(input.amount);
      if (replaced === null || customer?.account !== replaced.account || amount === null) {
        throw failure('PROVIDER_REJECTED', operation);
      }
      const { account } = customer;
      const named = input.paymentMethodReference;
      const entered = named === undefined ? undefined : methodOn(account, named);
      if (entered === null) throw failure('PROVIDER_REJECTED', operation);
      const methodId =
        entered ?? (await cardOfHold(replaced, customer.objectId, operation, context));
      return placeHold(operation, context, {
        account,
        customerId: customer.objectId,
        methodId,
        amount,
        operationId: input.operationId,
        key,
      });
    },

    async releaseAuthorization(
      input: ReleaseAuthorizationInput,
      context: ProviderCallContext,
    ): Promise<ReleaseAuthorizationAnswer> {
      const operation = 'releaseAuthorization';
      const key = keyFor(operation, input.operationId);
      const hold = parseComposite(input.authorizationReference, PAYMENT_INTENT);
      if (hold === null) throw failure('PROVIDER_REJECTED', operation);
      const reference = composite(hold.account, hold.objectId);
      const sent = await attempt(
        operation,
        context,
        // no amount and no reason: Stripe frees the whole hold, and the reason is Fixora's record
        () =>
          stripe.paymentIntents.cancel(
            hold.objectId,
            {},
            { idempotencyKey: key, stripeAccount: hold.account },
          ),
        (meaning): ReleaseAuthorizationAnswer => {
          // RH-9: Stripe refused because of the intent's state and attached the intent
          const intent = meaning.kind === 'FAILURE' ? meaning.unexpectedIntent : undefined;
          const found =
            isRecord(intent) && intent.id === hold.objectId
              ? releaseOutcome(intent, operation)
              : null;
          if (!isRecord(intent) || found === null) return rethrow(operation)(meaning);
          const at = canceledAt(intent) ?? clock();
          const answer = moneyAnswer(found.status, reference, found.amount, at);
          return found.status === 'SUCCEEDED'
            ? Object.freeze({ ...answer, holdAlreadyEnded: true })
            : answer;
        },
      );
      if (!sent.ok) return sent.answer;
      const intent = sent.value;
      const outcome = releaseOutcome(intent, operation);
      if (
        outcome?.status !== 'SUCCEEDED' ||
        referenceOf(hold.account, intent, PAYMENT_INTENT, operation) !== reference
      ) {
        throw failure('PROVIDER_INVALID_RESPONSE', operation);
      }
      const at = canceledAt(intent) ?? answeredAt(intent, clock);
      return Object.freeze({
        ...moneyAnswer('SUCCEEDED', reference, outcome.amount, at),
        holdAlreadyEnded: false,
      });
    },

    async capture(input: CaptureInput, context: ProviderCallContext): Promise<MoneyCallAnswer> {
      const operation = 'capture';
      const key = keyFor(operation, input.operationId);
      const hold = parseComposite(input.authorizationReference, PAYMENT_INTENT);
      const amount = toStripeAmount(input.amount);
      // SC-3 item 3: the port requires the platform fee (P2-D3); a malformed one still sends nothing
      const fee = isMoney(input.platformFee) ? toStripeFee(input.platformFee, input.amount) : null;
      if (hold === null || amount === null || fee === null) {
        throw failure('PROVIDER_REJECTED', operation);
      }
      const sent = await attempt(
        operation,
        context,
        () =>
          stripe.paymentIntents.capture(
            hold.objectId,
            {
              amount_to_capture: amount.value,
              // a fee of zero is no fee: the charge then has none to give back on a refund
              ...(fee === 0 ? {} : { application_fee_amount: fee }),
              expand: ['latest_charge.balance_transaction'],
            },
            {
              idempotencyKey: key,
              stripeAccount: hold.account,
            },
          ),
        refusedCapture(hold, operation),
      );
      if (!sent.ok) return sent.answer;
      const intent = sent.value;
      const reference = referenceOf(hold.account, intent, PAYMENT_INTENT, operation);
      // an answer about another hold says nothing of this charge: the outcome stays unknown, and a person looks
      if (reference !== composite(hold.account, hold.objectId)) {
        throw failure('PROVIDER_INVALID_RESPONSE', operation);
      }
      const at = answeredAt(intent, clock);
      if (intent.status === 'processing') return moneyAnswer('PENDING', reference, null, at);
      if (intent.status !== 'succeeded') throw failure('PROVIDER_INVALID_RESPONSE', operation);
      const received = positive(
        fromStripeAmount(intent.amount_received, intent.currency),
        operation,
      );
      // SC-3 item 4: Stripe's card fee, read by the port (P2-D3); Commerce records it (G-COM-002-6)
      return Object.freeze({
        ...moneyAnswer('SUCCEEDED', reference, received, at),
        processingFee: processingFeeOf(intent),
      });
    },

    async refund(input: RefundInput, context: ProviderCallContext): Promise<MoneyCallAnswer> {
      const operation = 'refund';
      const key = keyFor(operation, input.operationId);
      const captured = parseComposite(input.captureReference, CHARGE_OR_INTENT);
      const amount = toStripeAmount(input.amount);
      if (captured === null || amount === null) throw failure('PROVIDER_REJECTED', operation);
      const withFee = await feeWasTaken(captured, operation, context);
      const refund = await send(operation, context, () =>
        stripe.refunds.create(
          {
            ...(captured.kind === 'pi'
              ? { payment_intent: captured.objectId }
              : { charge: captured.objectId }),
            amount: amount.value,
            // OD-W6-06 (in part, 2026-12-01): every refund returns Fixora's fee in proportion;
            // Stripe computes the returned share, Fixora never does (SC-3 item 5)
            ...(withFee ? { refund_application_fee: true } : {}),
            metadata: metadataOf(input.operationId),
          },
          {
            idempotencyKey: key,
            stripeAccount: captured.account,
          },
        ),
      );
      const status = refundStatus(refund, operation);
      const reference = referenceOf(captured.account, refund, REFUND, operation);
      const refunded = fromStripeAmount(refund.amount, refund.currency);
      return moneyAnswer(
        status,
        reference,
        status === 'SUCCEEDED' ? positive(refunded, operation) : refunded,
        createdAt(refund, operation),
      );
    },

    async getPaymentStatus(
      input: PaymentStatusQuery,
      context: ProviderCallContext,
    ): Promise<StatusAnswer> {
      const operation = 'getPaymentStatus';
      const subject = input.subject;
      // a dispute is the provider's own initiative: there is no ask to settle (SC-11)
      if (subject === 'DISPUTE') return Object.freeze({ found: false });
      // a raise leaves no object of its own: the intent shows the hold now, never which raise made
      // it or whether one was declined, so a read proves nothing about a raise (PC-5). The webhook
      // carrying the raise's echoed key settles it, or a person does.
      if (subject === 'AUTHORIZATION_ADJUSTMENT') return Object.freeze({ found: false });
      if ('providerReference' in input) {
        if (subject === 'REFUND') {
          const ref = parseComposite(input.providerReference, REFUND);
          if (ref === null) throw failure('PROVIDER_REJECTED', operation);
          const refund = await attempt(
            operation,
            context,
            () => stripe.refunds.retrieve(ref.objectId, {}, { stripeAccount: ref.account }),
            notFoundIsAbsent(operation),
          );
          return refund.ok ? refundRead(refund.value, ref.account) : refund.answer;
        }
        const ref = parseComposite(input.providerReference, PAYMENT_INTENT);
        if (ref === null) throw failure('PROVIDER_REJECTED', operation);
        const intent = await attempt(
          operation,
          context,
          () =>
            stripe.paymentIntents.retrieve(
              ref.objectId,
              // G-COM-002-6, G-COM-006-1: a capture read by reference also shows Stripe's card fee (SC-3 item 4), and
              // of a hold that is not charged yet until when Stripe keeps it
              subject === 'CAPTURE' ? { expand: ['latest_charge.balance_transaction'] } : {},
              { stripeAccount: ref.account },
            ),
          notFoundIsAbsent(operation),
        );
        return intent.ok ? intentRead(subject, intent.value, ref.account) : intent.answer;
      }
      const account = input.accountReference;
      if (!isAccountId(account)) throw failure('PROVIDER_REJECTED', operation);
      const operationId = queriedOperation(input.operationId, operation);
      if (subject === 'AUTHORIZATION_RELEASE') {
        // a release creates no object of its own: what proves it is the state of the hold it names
        const hold = parseComposite(input.paymentReference, PAYMENT_INTENT);
        if (hold?.account !== account) throw failure('PROVIDER_REJECTED', operation);
        const intent = await attempt(
          operation,
          context,
          () => stripe.paymentIntents.retrieve(hold.objectId, {}, { stripeAccount: account }),
          notFoundIsAbsent(operation),
        );
        return intent.ok ? intentRead(subject, intent.value, account) : intent.answer;
      }
      if (subject === 'AUTHORIZATION' || subject === 'AUTHORIZATION_REPLACEMENT') {
        if (input.customerReference !== undefined) {
          // G-COM-002-16: the customer's own list lags behind nothing, and is read to its end
          const customer = parseComposite(input.customerReference, CUSTOMER);
          const { notBefore } = input;
          if (customer?.account !== account || notBefore === undefined) {
            throw failure('PROVIDER_REJECTED', operation);
          }
          const holds = await everyRecord(operation, context, { operationId, notBefore }, (query) =>
            stripe.paymentIntents.list(
              { ...query, customer: customer.objectId },
              { stripeAccount: account },
            ),
          );
          if (holds.length === 0) return Object.freeze({ found: false, nothingTaken: true });
          const [hold] = holds;
          if (holds.length > 1 || hold === undefined) {
            throw failure('PROVIDER_INVALID_RESPONSE', operation);
          }
          return intentRead(subject, hold, account, true);
        }
        // Search is eventually consistent: `found: false` is never proof of absence (PC-5)
        const found = await send(operation, context, () =>
          stripe.paymentIntents.search(
            { query: `metadata['${OPERATION_METADATA_KEY}']:'${operationId}'`, limit: 2 },
            { stripeAccount: account },
          ),
        );
        const data: unknown = found.data;
        if (!Array.isArray(data)) throw failure('PROVIDER_INVALID_RESPONSE', operation);
        if (data.length === 0) return Object.freeze({ found: false });
        const only: unknown = data[0];
        if (data.length > 1 || !hasOperation(only, operationId)) {
          throw failure('PROVIDER_INVALID_RESPONSE', operation);
        }
        return intentRead(subject, only, account);
      }
      if (subject === 'REFUND') {
        const { notBefore } = input;
        if (notBefore === undefined) throw failure('PROVIDER_REJECTED', operation);
        const payment =
          input.paymentReference === undefined
            ? null
            : parseComposite(input.paymentReference, CHARGE_OR_INTENT);
        if (payment === null && input.paymentReference !== undefined) {
          throw failure('PROVIDER_REJECTED', operation);
        }
        if (payment !== null && payment.account !== account) {
          throw failure('PROVIDER_REJECTED', operation);
        }
        const refunded =
          payment === null
            ? {}
            : payment.kind === 'pi'
              ? { payment_intent: payment.objectId }
              : { charge: payment.objectId };
        const matches = await everyRecord(operation, context, { operationId, notBefore }, (query) =>
          stripe.refunds.list({ ...query, ...refunded }, { stripeAccount: account }),
        );
        if (matches.length === 0) return Object.freeze({ found: false, nothingTaken: true });
        const [only] = matches;
        if (matches.length > 1 || only === undefined) {
          throw failure('PROVIDER_INVALID_RESPONSE', operation);
        }
        return refundRead(only, account);
      }
      // a capture creates no object of its own to find by operation id
      return Object.freeze({ found: false });
    },

    /**
     * SC-7, addition of 2026-12-24. Stripe pages a list, and a dispute made between two pages is on
     * neither, so a list of more than one page is read twice and must be the same both times. A page
     * that fails throws: a list half read is never answered.
     */
    async listDisputes(
      input: { readonly disputedReference: string },
      context: ProviderCallContext,
    ): Promise<DisputeListAnswer> {
      const operation = 'listDisputes';
      const charge = parseComposite(input.disputedReference, CHARGE_OR_INTENT);
      if (charge === null) throw failure('PROVIDER_REJECTED', operation);
      const disputes = await wholeListOf(
        operation,
        charge.account,
        ofCharge(charge),
        context,
        (query, stripeAccount) => stripe.disputes.list(query, { stripeAccount }),
        (dispute): DisputeListItem => ({
          providerReference: referenceOf(charge.account, dispute, DISPUTE, operation),
          standing: disputeStanding(dispute.status),
          amount: positive(fromStripeAmount(dispute.amount, dispute.currency), operation),
        }),
      );
      return disputes === null
        ? Object.freeze({ complete: false })
        : Object.freeze({ complete: true, disputes });
    },

    /**
     * Every refund Stripe keeps of the charge (G-COM-005-13), found by the charge itself, so also one
     * that carries no operation id of Fixora. Read to its end as `listDisputes` is.
     */
    async listRefunds(
      input: { readonly captureReference: string },
      context: ProviderCallContext,
    ): Promise<RefundListAnswer> {
      const operation = 'listRefunds';
      const charge = parseComposite(input.captureReference, CHARGE_OR_INTENT);
      if (charge === null) throw failure('PROVIDER_REJECTED', operation);
      // the fee is kept under the charge's id, which a payment's refunds name
      const charges = new Set<unknown>(charge.kind === 'ch' ? [charge.objectId] : []);
      const refunds = await wholeListOf(
        operation,
        charge.account,
        ofCharge(charge),
        context,
        (query, stripeAccount) => stripe.refunds.list(query, { stripeAccount }),
        (refund): RefundListItem => {
          charges.add(refund.charge);
          return {
            providerReference: referenceOf(charge.account, refund, REFUND, operation),
            status: refundStatus(refund, operation),
            amount: positive(fromStripeAmount(refund.amount, refund.currency), operation),
          };
        },
      );
      if (refunds === null) return Object.freeze({ complete: false });
      const [charged, ...others] = charges;
      const platformFee =
        refunds.length === 0 || typeof charged !== 'string' || others.length > 0
          ? null
          : await feeStandingOf(charged, operation, context);
      return Object.freeze({
        complete: true,
        refunds,
        ...(platformFee === null ? {} : { platformFee }),
      });
    },

    /**
     * Every PaymentIntent of the customer since `notBefore` (G-COM-005-15), also one that carries no operation
     * id of Fixora. Read to its end as `listDisputes` is. Only one that Stripe shows as cancelled, with nothing
     * received, is gone: any other may hold the card, may have charged it, or may still do so.
     */
    async listHolds(
      input: { readonly customerReference: string; readonly notBefore: Date },
      context: ProviderCallContext,
    ): Promise<HoldListAnswer> {
      const operation = 'listHolds';
      const customer = parseComposite(input.customerReference, CUSTOMER);
      if (customer === null) throw failure('PROVIDER_REJECTED', operation);
      const created = createdSince(input.notBefore, operation);
      const holds = await wholeListOf(
        operation,
        customer.account,
        { customer: customer.objectId, created },
        context,
        (query, stripeAccount) => stripe.paymentIntents.list(query, { stripeAccount }),
        (intent): HoldListItem => ({
          providerReference: referenceOf(customer.account, intent, PAYMENT_INTENT, operation),
          operationId: namedOperation(intent),
          gone: intent.status === 'canceled' && intent.amount_received === 0,
        }),
      );
      return holds === null
        ? Object.freeze({ complete: false })
        : Object.freeze({ complete: true, holds });
    },

    async findCustomerReferences(
      input: CreatedRecordQuery & { readonly payeeReference: string },
      context: ProviderCallContext,
    ): Promise<readonly CreatedRecord[]> {
      const operation = 'findCustomerReferences';
      const account = input.payeeReference;
      if (!isAccountId(account)) throw failure('PROVIDER_REJECTED', operation);
      const customers = await everyRecord(operation, context, input, (query) =>
        stripe.customers.list(query, { stripeAccount: account }),
      );
      return Object.freeze(
        customers.map((customer) =>
          Object.freeze({
            reference: referenceOf(account, customer, CUSTOMER, operation),
            occurredAt: createdAt(customer, operation),
          }),
        ),
      );
    },
  });

  /**
   * Every item of one list, in Stripe's order, each once; `null` when that cannot be said:
   * too many pages, a list that changed between two readings, or one item on two pages.
   */
  async function wholeListOf<T extends { readonly providerReference: string }, Q extends object>(
    operation: string,
    account: string,
    of: Q,
    context: ProviderCallContext,
    list: (query: Q & PageQuery, stripeAccount: string) => Promise<ListPage>,
    itemOf: (item: Obj) => T,
  ): Promise<readonly T[] | null> {
    const readPages = async (): Promise<{ readonly pages: number; items: readonly T[] } | null> => {
      const items: T[] = [];
      let after: string | undefined;
      for (let pages = 1; pages <= MAX_LIST_PAGES; pages += 1) {
        const page = await send(operation, context, () =>
          list(
            {
              limit: 100,
              ...of,
              ...(after === undefined ? {} : { starting_after: after }),
            },
            account,
          ),
        );
        const data: unknown = page.data;
        if (!Array.isArray(data) || typeof page.has_more !== 'boolean') {
          throw failure('PROVIDER_INVALID_RESPONSE', operation);
        }
        for (const one of data) {
          const item = asObject(one, operation);
          items.push(Object.freeze(itemOf(item)));
          after = stringField(item, 'id', operation);
        }
        if (!page.has_more) return { pages, items };
        if (data.length === 0) throw failure('PROVIDER_INVALID_RESPONSE', operation);
      }
      return null;
    };
    const first = await readPages();
    if (first === null) return null;
    if (first.pages > 1) {
      const again = await readPages();
      if (listText(again?.items) !== listText(first.items)) return null;
    }
    // one item on two pages: the list moved while it was read
    if (new Set(first.items.map((item) => item.providerReference)).size !== first.items.length) {
      return null;
    }
    return Object.freeze(first.items);
  }

  function intentRead(
    subject: PaymentFactSubject,
    intent: Obj,
    account: string,
    /** From the customer's own list, which lags behind nothing; a search may be behind. */
    fromList = false,
  ): StatusAnswer {
    const operation = 'getPaymentStatus';
    const reference = referenceOf(account, intent, PAYMENT_INTENT, operation);
    const at = answeredAt(intent, () => createdAt(intent, operation));
    const read = (status: MoneyCallStatus, amount: Money | null): StatusAnswer =>
      Object.freeze({
        found: true,
        subject,
        status,
        providerReference: reference,
        amount,
        occurredAt: at,
      });
    const currency = intent.currency;
    if (subject === 'AUTHORIZATION_RELEASE') {
      const outcome = releaseOutcome(intent, operation);
      // still held (or moving): the release has not been shown, and that is not proof (PC-5)
      if (outcome === null) return Object.freeze({ found: false });
      return Object.freeze({
        found: true,
        subject,
        status: outcome.status,
        providerReference: reference,
        amount: outcome.amount,
        occurredAt: canceledAt(intent) ?? at,
        // a hold that ran out stays told apart from one that was released (RH-9)
        ...(outcome.status === 'SUCCEEDED' && EXPIRED_REASONS.includes(intent.cancellation_reason)
          ? { holdAlreadyEnded: true }
          : {}),
      });
    }
    if (subject === 'CAPTURE') {
      const named = isRecord(intent.metadata) ? intent.metadata[ADJUSTMENT_METADATA_KEY] : null;
      const raise = typeof named === 'string' && UUID.test(named) ? named : null;
      const endsAt = holdEndOf(intent);
      switch (intent.status) {
        case 'succeeded':
          return Object.freeze({
            ...read(
              'SUCCEEDED',
              positive(fromStripeAmount(intent.amount_received, currency), operation),
            ),
            processingFee: processingFeeOf(intent),
            platformFee: platformFeeOf(intent),
          });
        case 'processing':
          return read('PENDING', null);
        case 'canceled':
          return read('DECLINED', null);
        case 'requires_capture':
          // no capture to report, and the hold is still there (FIX-COM-005 box 4)
          return Object.freeze({
            found: false,
            holdStands: true as const,
            heldAmount: positive(fromStripeAmount(intent.amount_capturable, currency), operation),
            // the raise that the hold names, when one succeeded (G-HO-013-H5-2)
            ...(raise === null ? {} : { raisedBy: raise }),
            // only when the read asked for the charge as well
            ...(endsAt === null ? {} : { holdEndsAt: endsAt }),
          });
        default:
          // never held: no capture to report, and that is not proof (PC-5)
          return Object.freeze({ found: false });
      }
    }
    // the first hold (P2-7 review): once a raise succeeded, the intent's amounts are the raised
    // total, and the authorization's own amount can no longer be read from it
    if (isRecord(intent.metadata) && intent.metadata[ADJUSTMENT_METADATA_KEY] !== undefined) {
      return Object.freeze({ found: false });
    }
    switch (intent.status) {
      case 'requires_capture':
        return read(
          'SUCCEEDED',
          positive(fromStripeAmount(intent.amount_capturable, currency), operation),
        );
      case 'succeeded':
        // captured: `amount` stays the amount authorized (no raise, checked above)
        return read('SUCCEEDED', positive(fromStripeAmount(intent.amount, currency), operation));
      case 'processing':
        return read('PENDING', null);
      // no hold was ever placed by an intent still waiting for a method, an action or a confirm
      case 'requires_action':
      case 'requires_payment_method':
      case 'requires_confirmation':
        return read('DECLINED', null);
      case 'canceled':
        // a hold that lapsed or was released is cancelled too: whether one was ever held cannot be
        // read from it (G-COM-006-1), so this is no proof of a decline. That nothing is held or charged now
        // is certain, when the customer's own list shows it (G-COM-005-46)
        return Object.freeze({
          found: false,
          ...(fromList && intent.amount_received === 0 ? { holdGone: reference } : {}),
        });
      default:
        throw failure('PROVIDER_INVALID_RESPONSE', operation);
    }
  }

  function refundRead(refund: Obj, account: string): StatusAnswer {
    const operation = 'getPaymentStatus';
    const status = refundStatus(refund, operation);
    const amount = fromStripeAmount(refund.amount, refund.currency);
    return Object.freeze({
      found: true,
      subject: 'REFUND',
      status,
      providerReference: referenceOf(account, refund, REFUND, operation),
      amount: status === 'SUCCEEDED' ? positive(amount, operation) : amount,
      occurredAt: createdAt(refund, operation),
    });
  }

  function payoutRead(payout: Obj, account: string): StatusAnswer {
    const operation = 'getPayoutStatus';
    const status = payoutStatus(payout, operation);
    const amount = fromStripeAmount(payout.amount, payout.currency);
    return Object.freeze({
      found: true,
      subject: 'PAYOUT_RELEASE',
      status,
      providerReference: referenceOf(account, payout, PAYOUT, operation),
      amount: status === 'SUCCEEDED' ? positive(amount, operation) : amount,
      occurredAt: createdAt(payout, operation),
    });
  }

  /**
   * Stops Stripe from paying a company out by itself, which a new account does every day (SC-2; OD-W6-07
   * A: a person releases each payout). Only Stripe's own answer that the schedule is manual counts; any
   * other end is a failure. It sets a value and makes nothing, so it may be sent again and carries no
   * Fixora key: under one, Stripe would repeat an old failure for a day.
   */
  async function holdPayouts(
    account: string,
    operation: string,
    context: ProviderCallContext,
  ): Promise<void> {
    const settings = await send(operation, context, () =>
      stripe.balanceSettings.update(
        { payments: { payouts: { schedule: { interval: 'manual' } } } },
        { stripeAccount: account, timeout: STRIPE_FOLLOW_UP_TIMEOUT_MS },
      ),
    );
    const { payments } = settings;
    if (!isRecord(payments) || !paidOutByHand(payments.payouts)) {
      throw failure('PROVIDER_INVALID_RESPONSE', operation);
    }
  }

  /**
   * Stripe's hosted onboarding page of one account (an Account Link); it makes nothing that lasts. A
   * company can take no charge before it has signed up there, so no page is given before its payouts are
   * held: Stripe never pays out money that Fixora thinks it decides about.
   */
  async function onboardingLink(
    account: string,
    { refreshUrl, returnUrl }: StripePayeeOnboarding,
    operation: string,
    context: ProviderCallContext,
  ): Promise<OnboardingAddress> {
    await holdPayouts(account, operation, context);
    const link = await send(operation, context, () =>
      stripe.accountLinks.create(
        {
          account,
          type: 'account_onboarding',
          refresh_url: refreshUrl,
          return_url: returnUrl,
        },
        { timeout: STRIPE_FOLLOW_UP_TIMEOUT_MS },
      ),
    );
    const { url, expires_at: expires } = link;
    if (typeof url !== 'string' || typeof expires !== 'number' || !Number.isSafeInteger(expires)) {
      throw failure('PROVIDER_INVALID_RESPONSE', operation);
    }
    return Object.freeze({ url, expiresAt: new Date(expires * 1000) });
  }

  const payouts: MarketplacePayoutProvider = Object.freeze({
    provider: STRIPE_PROVIDER_NAME,
    onboardsPayees: onboarding !== null,

    async onboardPayee(
      input: OnboardPayeeInput,
      context: ProviderCallContext,
    ): Promise<PayeeOnboardingAnswer> {
      const operation = 'onboardPayee';
      const key = keyFor(operation, input.operationId);
      if (onboarding === null) throw failure('PROVIDER_REJECTED', operation);
      const account = await send(
        operation,
        context,
        () =>
          stripe.v2.core.accounts.create(
            {
              identity: { country: onboarding.country },
              dashboard: onboarding.dashboard,
              defaults: {
                responsibilities: {
                  fees_collector: onboarding.feesCollector,
                  losses_collector: onboarding.lossesCollector,
                },
              },
              // the company is the seller (FD-11): it takes card payments itself (direct charges)
              configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
              // OD-W6-11: Fixora keeps the account reference only; Stripe's hosted page asks the
              // company for its name, email and the rest. SC-4: the operation id only (the call
              // record names the organization)
              metadata: metadataOf(input.operationId),
            },
            { idempotencyKey: key, apiVersion: STRIPE_ACCOUNT_CREATION_API_VERSION },
          ),
        'v2',
      );
      const payeeReference = stringField(account, 'id', operation);
      if (!isAccountId(payeeReference)) throw failure('PROVIDER_INVALID_RESPONSE', operation);
      const occurredAt = createdAtV2(account, operation);
      // the hosted onboarding page a person opens (OD-W6-21 A); short-lived and CONFIDENTIAL, never
      // stored by the call record (PC-8). When the payouts could not be held or the link could not be
      // made there is none; asking again later (`createOnboardingAddress`) does both anew.
      let link: OnboardingAddress | null;
      try {
        link = await onboardingLink(payeeReference, onboarding, operation, context);
      } catch {
        link = null;
      }
      return Object.freeze({ payeeReference, onboarding: link, occurredAt });
    },

    async createOnboardingAddress(
      input: { readonly payeeReference: string },
      context: ProviderCallContext,
    ): Promise<OnboardingAddress> {
      const operation = 'createOnboardingAddress';
      if (onboarding === null || !isAccountId(input.payeeReference)) {
        throw failure('PROVIDER_REJECTED', operation);
      }
      return onboardingLink(input.payeeReference, onboarding, operation, context);
    },

    async getPayeeStatus(
      input: { readonly payeeReference: string },
      context: ProviderCallContext,
    ): Promise<PayeeStatusAnswer> {
      const operation = 'getPayeeStatus';
      if (!isAccountId(input.payeeReference)) throw failure('PROVIDER_REJECTED', operation);
      const account = await send(operation, context, () =>
        stripe.accounts.retrieve(input.payeeReference),
      );
      // an answer that does not name the account asked for says nothing about it
      if (!isAccountAnswer(account, input.payeeReference)) {
        throw failure('PROVIDER_INVALID_RESPONSE', operation);
      }
      return Object.freeze({
        status: payeeStatus(account),
        occurredAt: answeredAt(account, clock),
      });
    },

    async createPayout(
      input: CreatePayoutInput,
      context: ProviderCallContext,
    ): Promise<MoneyCallAnswer> {
      const operation = 'createPayout';
      const key = keyFor(operation, input.operationId);
      // G-COM-002-8 (P2-D10): nothing pays out until Commerce applies a later payout fact
      if (!payoutsEnabled) throw failure('PROVIDER_REJECTED', operation);
      const amount = toStripeAmount(input.amount);
      if (!isAccountId(input.payeeReference) || amount === null) {
        throw failure('PROVIDER_REJECTED', operation);
      }
      const account = input.payeeReference;
      const sent = await attempt(
        operation,
        context,
        () =>
          stripe.payouts.create(
            {
              amount: amount.value,
              currency: amount.currency,
              metadata: metadataOf(input.operationId),
            },
            { idempotencyKey: key, stripeAccount: account },
          ),
        (meaning): MoneyCallAnswer => {
          // SC-7: the funds may still be pending with Stripe; a person looks again later
          if (meaning.kind === 'BALANCE_INSUFFICIENT') {
            return moneyAnswer('DECLINED', null, null, clock());
          }
          return rethrow(operation)(meaning);
        },
      );
      if (!sent.ok) return sent.answer;
      const answer = sent.value;
      const status = payoutStatus(answer, operation);
      const paid = fromStripeAmount(answer.amount, answer.currency);
      return moneyAnswer(
        status,
        referenceOf(account, answer, PAYOUT, operation),
        status === 'SUCCEEDED' ? positive(paid, operation) : paid,
        createdAt(answer, operation),
      );
    },

    async getPayoutStatus(input: StatusQuery, context: ProviderCallContext): Promise<StatusAnswer> {
      const operation = 'getPayoutStatus';
      if (!payoutsEnabled) throw failure('PROVIDER_REJECTED', operation);
      if ('providerReference' in input) {
        const ref = parseComposite(input.providerReference, PAYOUT);
        if (ref === null) throw failure('PROVIDER_REJECTED', operation);
        const payout = await attempt(
          operation,
          context,
          () => stripe.payouts.retrieve(ref.objectId, {}, { stripeAccount: ref.account }),
          notFoundIsAbsent(operation),
        );
        return payout.ok ? payoutRead(payout.value, ref.account) : payout.answer;
      }
      const account = input.accountReference;
      const { operationId, notBefore } = input;
      if (!isAccountId(account) || notBefore === undefined) {
        throw failure('PROVIDER_REJECTED', operation);
      }
      const matches = await everyRecord(operation, context, { operationId, notBefore }, (query) =>
        stripe.payouts.list(query, { stripeAccount: account }),
      );
      if (matches.length === 0) return Object.freeze({ found: false });
      const [only] = matches;
      if (matches.length > 1 || only === undefined) {
        throw failure('PROVIDER_INVALID_RESPONSE', operation);
      }
      return payoutRead(only, account);
    },

    /**
     * SC-7, addition of 2026-12-29 (G-COM-005-19). Read to its end as `listDisputes` is. A payout below
     * zero is Stripe's own collection from the company: listed without an amount, as is one in another
     * currency, because neither is a payment Fixora asked for.
     */
    async listPayouts(
      input: { readonly payeeReference: string; readonly notBefore: Date },
      context: ProviderCallContext,
    ): Promise<PayoutListAnswer> {
      const operation = 'listPayouts';
      if (!payoutsEnabled) throw failure('PROVIDER_REJECTED', operation);
      const account = input.payeeReference;
      if (!isAccountId(account)) throw failure('PROVIDER_REJECTED', operation);
      const created = createdSince(input.notBefore, operation);
      const payouts = await wholeListOf(
        operation,
        account,
        { created },
        context,
        (query, stripeAccount) => stripe.payouts.list(query, { stripeAccount }),
        (payout): PayoutListItem => {
          const named = namedRequestOf(payout);
          if (!Number.isSafeInteger(payout.amount) || typeof payout.currency !== 'string') {
            throw failure('PROVIDER_INVALID_RESPONSE', operation);
          }
          const amount = fromStripeAmount(payout.amount, payout.currency);
          return {
            providerReference: referenceOf(account, payout, PAYOUT, operation),
            status: payoutStatus(payout, operation),
            amount: amount !== null && amount.amountMinor > 0n ? amount : null,
            occurredAt: createdAt(payout, operation),
            operationId: named !== null && UUID.test(named) ? named : null,
          };
        },
      );
      return payouts === null
        ? Object.freeze({ complete: false })
        : Object.freeze({ complete: true, payouts });
    },

    async findPayees(
      input: CreatedRecordQuery,
      context: ProviderCallContext,
    ): Promise<readonly CreatedRecord[]> {
      const operation = 'findPayees';
      const accounts = await everyRecord(operation, context, input, (query) =>
        stripe.accounts.list(query),
      );
      return Object.freeze(
        accounts.map((account) => {
          const reference = stringField(account, 'id', operation);
          if (!isAccountId(reference)) throw failure('PROVIDER_INVALID_RESPONSE', operation);
          return Object.freeze({ reference, occurredAt: createdAt(account, operation) });
        }),
      );
    },
  });

  return Object.freeze({ gateway, payouts });
}
