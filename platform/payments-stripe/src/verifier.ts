import { type Money, toWire } from '@fixora/money';
import { SecretValue } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import {
  type PaymentDisputeStage,
  type PaymentFactSubject,
  UNREADABLE_EVENT_ID_PATTERN,
  UNREADABLE_EVENT_TYPE_PATTERN,
  acknowledgedOnlyPayload,
  payeeChangedPayload,
  unreadableEventPayload,
  unreadableReceiptId,
} from '@fixora/platform-payments';
import {
  type VerifiedWebhook,
  type WebhookDelivery,
  type WebhookVerifier,
  WEBHOOK_EVENT_ID_PATTERN,
  WEBHOOK_PAYLOAD_INVALID,
  WEBHOOK_SIGNATURE_INVALID,
  hmacSha256,
  signaturesEqual,
} from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import { fromStripeAmount } from './amounts.js';
import {
  composite,
  isAccountId,
  namedRequestOf,
  parseEchoedKey,
  parseObjectId,
} from './references.js';
import { STRIPE_WEBHOOK_API_VERSION } from './transport.js';

/**
 * The Stripe webhook verifier (ADR-0021 SC-5, SC-6; plan P2-D6, P2-D7), the `WebhookVerifier` of
 * `/webhooks/payments/stripe`. Fixora code, not the SDK's `constructEvent`, so the Constitution's
 * rule holds: the signature is compared with `signaturesEqual`.
 *
 * 1. `Stripe-Signature` is parsed: `t=<unix seconds>` once, one or more `v1=<hex>`; other schemes
 *    (`v0`) are ignored; a header without `t` or without `v1` is refused.
 * 2. HMAC-SHA256 of `<t>.<raw body>` under the endpoint's signing secret (`hmacSha256`).
 * 3. Accepted if any `v1` equals it under `signaturesEqual` (several occur while a secret rolls);
 *    every value is compared, so the time taken does not say which matched.
 * 4. `t` more than `STRIPE_SIGNATURE_TOLERANCE_SECONDS` from Fixora's clock, either way, is refused.
 * 5. Every failure above is the one `WEBHOOK_SIGNATURE_INVALID`, which never says which check failed.
 *
 * It runs before any statement (the pipeline verifies before it opens the receipt's transaction), and
 * it reads nothing but the delivery. Only after the signature holds is the body parsed. Then:
 *
 * - `livemode: true` is refused in every environment (SC-10, OD-W6-09);
 * - the event must be of the pinned API version, from a connected account (`account`), with an id;
 * - only the event types of SC-6 are normalised, into the payload `readPaymentWebhook` reads. Any
 *   other type, or a mapped type whose object cannot be read exactly, is `unreadableEventPayload`: its
 *   id, its type and its account go to a person, never its content (G-COM-006-3). An id or a type that
 *   may not be stored is `WEBHOOK_PAYLOAD_INVALID`, like everything the points above refuse. A defect of
 *   Fixora's own code is neither: it is thrown on, so the provider sends the event again.
 * - Three exact cases are acknowledged and not applied (G-COM-006-3, review 2026-12-02): a refund event
 *   whose refund is still pending, `payout.created` with no Fixora key (Stripe's own payout
 *   schedule), and a hold that Stripe itself ended (G-COM-006-1). Their payload is
 *   `acknowledgedOnlyPayload(reason)`: the ingress marks the receipt, answers 2xx and
 *   changes nothing, so a redelivery storm cannot make Stripe disable the endpoint.
 *
 * - `account.updated` (G-COM-002-7) names the account that changed and nothing else: Commerce then asks
 *   Stripe itself whether the company can be paid. What the event says about the account is dropped.
 * - What was done outside Fixora is told to a person and changes nothing (SC-6, amendment 2026-12-25):
 *   money taken back from the contractor's bank, by a person on the dashboard or by Stripe itself for a
 *   balance below zero, and a card hold cancelled on the dashboard. They carry no amount, which the port
 *   reads as an unclear fact, so no rule can apply them. The same for a report of a hold whose intent does
 *   not wait for its charge (any status but `requires_capture`).
 *
 * The normalised payload holds the subject, the outcome, the composite reference, the amount (ADR-0018
 * wire), the provider's time (`event.created`) and the echoed operation id (SC-5 "Echo"). For a
 * dispute it also carries `dispute_stage` and `disputed_reference` (SC-3 item 6; the port's
 * `PAYMENT_DISPUTE_STAGES`, read by `readPaymentWebhook` since P2-D3). Nothing of the card, the
 * person or Stripe's free text crosses.
 */

/** SC-5 step 4: Stripe's libraries' default tolerance; an engineering constant. */
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;
export const STRIPE_SIGNATURE_HEADER = 'stripe-signature';
/** The last second of the year 9999: a later `created` is no time of an event, and no date can hold every one. */
const LATEST_CREATED = 253_402_300_799;

const WEBHOOK_SECRET_PREFIX = 'whsec_';
const TIMESTAMP = /^\d{1,12}$/;
const HEX_SIGNATURE = /^[0-9a-f]{64}$/;

/** The event types the endpoint subscribes to (SC-6), and only these. */
export const STRIPE_MAPPED_EVENT_TYPES = Object.freeze([
  'account.updated',
  'payment_intent.amount_capturable_updated',
  'payment_intent.payment_failed',
  'payment_intent.succeeded',
  'payment_intent.canceled',
  'refund.created',
  'refund.updated',
  'refund.failed',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.funds_withdrawn',
  'charge.dispute.funds_reinstated',
  'charge.dispute.closed',
  'payout.created',
  'payout.paid',
  'payout.failed',
  'payout.canceled',
] as const);

const HOLD_OPERATIONS = ['authorize', 'adjustAuthorization', 'replaceAuthorization'] as const;

/** Which hold a report is about, by the key it echoes; without a key it is taken as a first one. */
const subjectOfHold = (operation: string | undefined): PaymentFactSubject =>
  operation === 'adjustAuthorization'
    ? 'AUTHORIZATION_ADJUSTMENT'
    : operation === 'replaceAuthorization'
      ? 'AUTHORIZATION_REPLACEMENT'
      : 'AUTHORIZATION';

export interface StripeWebhookVerifierOptions {
  /** The endpoint's signing secret (`whsec_…`), a sealed variable the owner creates. */
  readonly secret: SecretValue;
  /** Test seam: the current instant. */
  readonly clock?: () => Date;
}

const refused = (): AppError => new AppError(WEBHOOK_SIGNATURE_INVALID);
const invalid = (): AppError => new AppError(WEBHOOK_PAYLOAD_INVALID);

interface ParsedHeader {
  readonly timestamp: string;
  readonly signatures: readonly string[];
}

function parseHeader(value: string | undefined): ParsedHeader | null {
  if (value === undefined || value.length > 4096) return null;
  let timestamp: string | null = null;
  const signatures: string[] = [];
  for (const part of value.split(',')) {
    const equals = part.indexOf('=');
    if (equals < 0) continue;
    const name = part.slice(0, equals).trim();
    const item = part.slice(equals + 1).trim();
    if (name === 't') {
      // a second timestamp is ambiguous: refused rather than one of them chosen
      if (timestamp !== null) return null;
      timestamp = item;
    } else if (name === 'v1') {
      signatures.push(item);
    }
  }
  if (timestamp === null || !TIMESTAMP.test(timestamp) || signatures.length === 0) return null;
  return { timestamp, signatures };
}

type Normalised = Readonly<
  Record<string, string | null | Readonly<Record<string, string | number>>>
>;

function wire(amount: Money | null): Readonly<Record<string, string | number>> | null {
  return amount === null ? null : { ...toWire(amount) };
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

const DISPUTE_STAGE_OF_TYPE: Readonly<Record<string, PaymentDisputeStage>> = Object.freeze({
  'charge.dispute.created': 'OPENED',
  'charge.dispute.funds_withdrawn': 'FUNDS_WITHDRAWN',
  'charge.dispute.funds_reinstated': 'FUNDS_REINSTATED',
});

/**
 * SC-6, note of 2026-12-24 (G-COM-005-8): an update that itself says the dispute ended is that
 * closing. Every other status, also one this version does not know, is still an update.
 */
function updatedStage(status: unknown): PaymentDisputeStage {
  return status === 'won' || status === 'lost' || status === 'warning_closed'
    ? closedStage(status)
    : 'UPDATED';
}

/**
 * The cancellation reasons that mean the hold lapsed, so not a person's act on the dashboard. Stripe
 * writes two more by itself, `failed_invoice` and `void_invoice`. Fixora uses no invoices, so either
 * of those is unexpected and tells a person.
 */
const ENDED_BY_STRIPE: ReadonlySet<unknown> = new Set(['automatic', 'expired']);

/**
 * Money that goes from the company's bank back to its Stripe balance: a payout of its own. Two cases,
 * told apart by `original_payout`:
 * - set: a person reversed that payout (the dashboard, or the reverse call Fixora never sends);
 * - not set, and below zero: Stripe's own debit, because the company's balance was below zero (a refund
 *   or a dispute after its payout). Nobody took a payout back.
 */
const takesMoneyBack = (payout: Record<string, unknown>): boolean =>
  stringOf(payout.original_payout) !== null ||
  (typeof payout.amount === 'number' && payout.amount < 0);

function closedStage(status: unknown): PaymentDisputeStage {
  if (status === 'won') return 'CLOSED_WON';
  if (status === 'lost') return 'CLOSED_LOST';
  return 'CLOSED_OTHER';
}

/** An event acknowledged and not applied (G-COM-006-3): its reason only; or a changed account, its id only. */
type Acknowledged =
  ReturnType<typeof acknowledgedOnlyPayload> | ReturnType<typeof payeeChangedPayload>;

/**
 * G-COM-006-3: an authentic event this code has no exact reading of. Only labels cross, and only in a shape
 * that may be stored; its receipt is its own, so the event can be sent again once the code can read it.
 */
function unreadable(eventId: string, eventType: string, account: string): VerifiedWebhook {
  if (
    !UNREADABLE_EVENT_ID_PATTERN.test(eventId) ||
    !UNREADABLE_EVENT_TYPE_PATTERN.test(eventType)
  ) {
    throw invalid();
  }
  return {
    eventId: unreadableReceiptId(eventId),
    eventType,
    payload: { ...unreadableEventPayload({ eventId, accountReference: account }) },
  };
}

/** SC-6: the event's payload in the shape `readPaymentWebhook` reads; it throws when it cannot be read. */
function normalise(event: Record<string, unknown>, account: string): Normalised | Acknowledged {
  const type = event.type;
  const data = event.data;
  const object = isRecord(data) ? data.object : undefined;
  if (!isRecord(object)) throw invalid();
  if (type === 'account.updated') {
    // G-COM-002-7: a reason to ask Stripe about the account, never a statement about it. No key is
    // looked at: Fixora's own requests for a company's sign-up change its account too
    if (object.object !== 'account' || object.id !== account) throw invalid();
    return payeeChangedPayload(account);
  }
  const request = event.request;
  const echoed = parseEchoedKey(isRecord(request) ? request.idempotency_key : null);
  if (echoed === undefined) throw invalid();
  const occurredAt = new Date((event.created as number) * 1000).toISOString();
  const id = stringOf(object.id);
  const reference = (kinds: readonly string[]): string => {
    const objectId = parseObjectId(id, kinds);
    if (objectId === null) throw invalid();
    return composite(account, objectId);
  };
  const fact = (
    subject: PaymentFactSubject,
    outcome: 'CONFIRMED' | 'DECLINED',
    providerReference: string,
    amount: Money | null,
    operationId: string | null,
  ): Normalised => ({
    subject,
    outcome,
    provider_reference: providerReference,
    amount: wire(amount),
    occurred_at: occurredAt,
    operation_id: operationId,
  });
  /** The echoed operation id, when the key names `operation` (or names none, for `allowNone`). */
  const echoOf = (operations: readonly string[], allowNone: boolean): string | null => {
    if (echoed === null) {
      if (allowNone) return null;
      throw invalid();
    }
    if (!operations.includes(echoed.operation)) throw invalid();
    return echoed.operationId;
  };
  const amountOf = (key: string): Money | null => fromStripeAmount(object[key], object.currency);
  /** SC-5, amendment 2026-12-25: with the request the payout's own metadata names, and its account. */
  const payoutFact = (
    subject: 'PAYOUT_RELEASE' | 'PAYOUT_PAID',
    outcome: 'CONFIRMED' | 'DECLINED',
    operationId: string | null,
    amount: Money | null = amountOf('amount'),
  ): Normalised => {
    const named = namedRequestOf(object);
    return {
      ...fact(subject, outcome, reference(['po']), amount, operationId),
      provider_account: account,
      ...(named === null ? {} : { named_request: named }),
    };
  };

  switch (type) {
    case 'payment_intent.amount_capturable_updated': {
      // SC-6 rows 1 and 2: the subject comes from the echoed key's operation, so a raise can never
      // read as a first hold; a hold no Fixora call asked for (no key) is an authorization
      const operationId = echoOf(HOLD_OPERATIONS, true);
      return fact(
        subjectOfHold(echoed?.operation),
        'CONFIRMED',
        reference(['pi']),
        // held only while it waits for its charge. With any other status, also one Fixora has no rule
        // for, no amount is passed on, so no rule can apply it and a person looks
        object.status === 'requires_capture' ? amountOf('amount_capturable') : null,
        operationId,
      );
    }
    case 'payment_intent.payment_failed':
      return fact(
        echoed?.operation === 'replaceAuthorization'
          ? 'AUTHORIZATION_REPLACEMENT'
          : 'AUTHORIZATION',
        'DECLINED',
        reference(['pi']),
        null,
        echoOf(['authorize', 'replaceAuthorization'], true),
      );
    case 'payment_intent.succeeded':
      return fact(
        'CAPTURE',
        'CONFIRMED',
        reference(['pi']),
        amountOf('amount_received'),
        echoOf(['capture'], true),
      );
    case 'payment_intent.canceled': {
      const hold = reference(['pi']);
      if (object.status !== 'canceled') throw invalid();
      // ADR-0023 RH-10: with the release's key it is the report of that release, whatever the reason;
      // `amount` is the hold the intent had, raises included. A key of another operation is refused
      const release = echoOf(['releaseAuthorization'], true);
      if (release !== null) {
        return fact('AUTHORIZATION_RELEASE', 'CONFIRMED', hold, amountOf('amount'), release);
      }
      // Stripe ended it: the 7 days passed. No rule says what follows (G-COM-006-1); a charge of it is
      // refused by Stripe, and that reaches a person
      if (ENDED_BY_STRIPE.has(object.cancellation_reason)) {
        return acknowledgedOnlyPayload('HOLD_ENDED_BY_PROVIDER');
      }
      // somebody cancelled it at Stripe: without an amount no rule can apply it, so a person looks
      return fact('AUTHORIZATION', 'CONFIRMED', hold, null, null);
    }
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed': {
      const status = object.status;
      const outcome =
        status === 'succeeded'
          ? 'CONFIRMED'
          : status === 'failed' || status === 'canceled'
            ? 'DECLINED'
            : null;
      if (outcome === null) {
        // a pending refund is no fact yet: acknowledged and not applied (G-COM-006-3), so Stripe
        // stops retrying it; the event of its final status settles it. Any other status, a
        // malformed id or a key of another operation is still refused.
        if (status !== 'pending' && status !== 'requires_action') throw invalid();
        reference(['re']);
        echoOf(['refund'], true);
        return acknowledgedOnlyPayload('REFUND_PENDING');
      }
      return fact(
        'REFUND',
        outcome,
        reference(['re']),
        amountOf('amount'),
        echoOf(['refund'], true),
      );
    }
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.funds_withdrawn':
    case 'charge.dispute.funds_reinstated':
    case 'charge.dispute.closed': {
      // FIX-COM-002 Part 12: the PaymentIntent first. Commerce records a capture under the
      // PaymentIntent's reference (the adapter's capture answer), so a dispute finds its payment by
      // it; the charge is the fallback for a dispute that names no PaymentIntent.
      const charge = parseObjectId(stringOf(object.payment_intent) ?? stringOf(object.charge), [
        'pi',
        'ch',
      ]);
      if (charge === null) throw invalid();
      return {
        ...fact('DISPUTE', 'CONFIRMED', reference(['dp', 'du']), amountOf('amount'), null),
        dispute_stage:
          DISPUTE_STAGE_OF_TYPE[type] ??
          (type === 'charge.dispute.updated' ? updatedStage : closedStage)(object.status),
        disputed_reference: composite(account, charge),
      };
    }
    case 'payout.created':
      // a payout Stripe's own schedule made carries no Fixora key: acknowledged and not applied
      // (G-COM-006-3); its `payout.paid` or `payout.failed` reaches Commerce by its reference. A key
      // of another Fixora operation is still refused.
      if (echoed === null) {
        reference(['po']);
        // its own reference is new, so it joins no payout of Fixora's and a person is told. Its
        // `payout.paid` or `payout.failed` has the same reference and joins the same item
        if (takesMoneyBack(object)) {
          return payoutFact('PAYOUT_RELEASE', 'CONFIRMED', null, null);
        }
        if (namedRequestOf(object) !== null) return payoutFact('PAYOUT_RELEASE', 'CONFIRMED', null);
        return acknowledgedOnlyPayload('PAYOUT_NOT_ASKED');
      }
      return payoutFact('PAYOUT_RELEASE', 'CONFIRMED', echoOf(['createPayout'], false));
    case 'payout.paid':
    case 'payout.failed':
    case 'payout.canceled':
      // joined by the payout's reference (ADR-0019 PC-7 allows it for payouts)
      return payoutFact(
        'PAYOUT_PAID',
        type === 'payout.paid' ? 'CONFIRMED' : 'DECLINED',
        echoed?.operation === 'createPayout' ? echoed.operationId : null,
      );
    default:
      throw invalid();
  }
}

export function createStripeWebhookVerifier(
  options: StripeWebhookVerifierOptions,
): WebhookVerifier {
  if (!isRecord(options) || !(options.secret instanceof SecretValue)) {
    throw new TypeError('createStripeWebhookVerifier: options.secret must be a SecretValue');
  }
  const secret = options.secret.reveal();
  if (!secret.startsWith(WEBHOOK_SECRET_PREFIX) || secret.length <= WEBHOOK_SECRET_PREFIX.length) {
    throw new TypeError('createStripeWebhookVerifier: the signing secret must start with whsec_');
  }
  const clock = options.clock ?? (() => new Date());

  // the context is not needed: verification reads the delivery and the clock only
  function verify(delivery: WebhookDelivery): Promise<VerifiedWebhook> {
    const header = parseHeader(delivery.header(STRIPE_SIGNATURE_HEADER));
    if (header === null) return Promise.reject(refused());
    const skew = Math.abs(clock().getTime() / 1000 - Number(header.timestamp));
    if (!(skew <= STRIPE_SIGNATURE_TOLERANCE_SECONDS)) return Promise.reject(refused());
    // Stripe signs with the whole `whsec_…` string as the key, over `<t>.<raw body>`
    const expected = hmacSha256(
      secret,
      Buffer.concat([Buffer.from(`${header.timestamp}.`, 'utf8'), Buffer.from(delivery.rawBody)]),
    ).toString('hex');
    let matched = false;
    for (const presented of header.signatures) {
      const candidate = HEX_SIGNATURE.test(presented) ? presented : '';
      if (signaturesEqual(expected, candidate)) matched = true;
    }
    if (!matched) return Promise.reject(refused());
    // the signature holds: only now is the body read
    let event: unknown;
    try {
      event = JSON.parse(Buffer.from(delivery.rawBody).toString('utf8'));
    } catch {
      return Promise.reject(invalid());
    }
    try {
      if (
        !isRecord(event) ||
        event.object !== 'event' ||
        typeof event.id !== 'string' ||
        !WEBHOOK_EVENT_ID_PATTERN.test(event.id) ||
        typeof event.type !== 'string' ||
        // SC-10: no live-mode event is accepted anywhere until live keys are allowed
        event.livemode !== false ||
        event.api_version !== STRIPE_WEBHOOK_API_VERSION ||
        typeof event.created !== 'number' ||
        !Number.isSafeInteger(event.created) ||
        event.created <= 0 ||
        event.created > LATEST_CREATED ||
        !isAccountId(event.account)
      ) {
        throw invalid();
      }
      const { id: eventId, type: eventType, account } = event;
      let payload: Normalised | Acknowledged;
      try {
        payload = normalise(event, account);
      } catch (error) {
        // only what the rules above call unreadable. Anything else is a defect here: taken as unreadable,
        // the event would be answered 2xx and lost; refused, it comes again and a repair takes it
        if (!(error instanceof AppError) || error.code !== WEBHOOK_PAYLOAD_INVALID.code)
          throw error;
        return Promise.resolve(unreadable(eventId, eventType, account));
      }
      return Promise.resolve({ eventId, eventType, payload: { ...payload } });
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : invalid());
    }
  }

  return Object.freeze({ verify });
}
