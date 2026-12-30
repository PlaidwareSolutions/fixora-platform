import {
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  type ProviderFailureCode,
  accessRefusedFailure,
  providerFailure,
} from '@fixora/platform-adapters';
import type { ErrorDefinition } from '@fixora/platform-errors';
import { PAYMENT_CALL_LEASE_SECONDS } from '@fixora/platform-payments';
import Stripe from 'stripe';

/**
 * The Stripe client and the failure mapping (ADR-0021 SC-1, SC-8; ADR-0019 PC-3 to PC-6).
 *
 * This is the one module of the repository that imports the Stripe server SDK
 * (`ARCH_VENDOR_SDK_SINGLE_MODULE`); the adapter and the smoke run reach it only through here.
 *
 * - The SDK runs with a pinned API version, `maxNetworkRetries: 0`, no telemetry header (it would
 *   carry earlier request ids), and a request timeout held below the provider-call lease
 *   (`STRIPE_REQUEST_TIMEOUT_MS`). `stripe@23` still retries once, whatever that setting, when the
 *   fetch fails with a top-level `ECONNRESET` or `EPIPE` (it sends the same `Idempotency-Key`). So
 *   that every send is the one attempt ADR-0019 records, the fetch wrapper replaces every failure
 *   after the request may have been written by `StripeRequestMaybeSent`, which carries no code: the
 *   SDK never resends it, and a test pins one fetch per send.
 * - Its HTTP client is the SDK's fetch client over an injected `fetch`: tests replay recorded
 *   answers through it, so every request shape is asserted without a network (plan P2-3).
 * - A connection that failed **before** the request was written (the name did not resolve, the
 *   connection was refused or never opened) is marked as not sent and becomes `PROVIDER_UNAVAILABLE`;
 *   a timeout or a connection dropped later is `PROVIDER_OUTCOME_UNKNOWN` (PC-3's strict reading).
 * - No mapping reads Stripe's free-text message, and no Stripe error, message or request id is
 *   attached to the failure: only the static provider label and port method (SC-8).
 */

export const STRIPE_PROVIDER_NAME = 'stripe';

/**
 * The API version the adapter's requests use (SC-1): the one the pinned SDK (`stripe@23.1.0`) is
 * generated against. Changing it is a reviewed change with the SDK's.
 */
export const STRIPE_API_VERSION = '2026-10-28.endive';

/**
 * The version sent on one request only, the creation of a company's account through Accounts v2
 * (`onboardPayee`). At `STRIPE_API_VERSION` Stripe refuses every account with the Express dashboard,
 * at this one it accepts them (sandbox, 2026-12-29). Every other request keeps the pinned version.
 */
export const STRIPE_ACCOUNT_CREATION_API_VERSION = '2026-12-16.endive';

/**
 * The API version of the webhook endpoint the owner creates (SC-6): the only version the verifier
 * accepts on an event. Stripe's endpoint form offers the account's current version and no earlier
 * Endive one (owner, 2026-12-02), so it is `2026-11-18.endive` while the requests stay on the
 * SDK's version. Both are Endive: every Endive version after the first is additive only (Stripe's
 * changelog, read 2026-12-02), and the verifier reads named fields and ignores the rest. Changing
 * it is a reviewed change with the endpoint's.
 */
export const STRIPE_WEBHOOK_API_VERSION = '2026-11-18.endive';

/**
 * Plan P2-D5 (ADR-0019 PC-6), engineering constants: one request's timeout, how many requests one
 * mutating port method makes after its first one (`onboardPayee`: the account, then its payout
 * schedule and its onboarding link) with their shorter timeout, and the margin kept for the time
 * between the claim and the send. A test holds the sum of all of them below the lease.
 */
export const STRIPE_REQUEST_TIMEOUT_MS = 30_000;
export const FOLLOW_UP_REQUESTS_PER_CALL = 2;
export const STRIPE_FOLLOW_UP_TIMEOUT_MS = 15_000;
export const CLAIM_TO_SEND_MARGIN_MS = 30_000;

/** The lease the deadline is held below (re-exported for the test that holds it). */
export const PROVIDER_CALL_LEASE_MS = PAYMENT_CALL_LEASE_SECONDS * 1000;

/** The fetch the adapter sends through: the global one in a deployable, a recorder in tests. */
export type StripeFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Marks a failure that provably happened before anything was written to the connection. */
export class StripeRequestNotSent extends Error {
  constructor() {
    super('the request to the payment provider was not sent');
    this.name = 'StripeRequestNotSent';
  }
}

/**
 * Error codes of Node's fetch (undici) and resolver that happen before a byte of the request is
 * written. Anything else (a reset, a closed socket, a timeout) may come after the send.
 */
const NOT_SENT_CODES: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/**
 * Two of them can also end a connection already in use, after the request was written. They count only
 * when the failing step was the connect itself; otherwise the outcome is unclear (G-COM-002-2).
 */
const NOT_SENT_ON_CONNECT_ONLY: ReadonlySet<string> = new Set(['ENETUNREACH', 'EHOSTUNREACH']);

function codeOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const code = (value as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function isNotSent(value: unknown): boolean {
  const code = codeOf(value);
  if (code === undefined || !NOT_SENT_CODES.has(code)) return false;
  return (
    !NOT_SENT_ON_CONNECT_ONLY.has(code) || (value as { syscall?: unknown }).syscall === 'connect'
  );
}

/** True only when every reason the fetch gives is a before-send failure. */
export function failedBeforeSend(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const cause = (error as { cause?: unknown }).cause;
  if (codeOf(error) !== undefined) return isNotSent(error);
  if (codeOf(cause) !== undefined) return isNotSent(cause);
  // happy eyeballs: one reason per address tried
  const errors = (cause as { errors?: unknown } | undefined)?.errors;
  return Array.isArray(errors) && errors.length > 0 && errors.every(isNotSent);
}

/**
 * Marks a failure after the request may have been written (a reset, a closed socket). It has no
 * `code`, so the SDK's retry of a closed connection never fires (one fetch per send).
 */
export class StripeRequestMaybeSent extends Error {
  constructor() {
    super('the request to the payment provider may have been sent');
    this.name = 'StripeRequestMaybeSent';
  }
}

/**
 * Stripe answers with an object, and an error status with an object that has an `error`. Anything else
 * did not come from it, and the request was sent, so its outcome is unclear (SC-8).
 */
async function fromStripe(response: Response): Promise<Response> {
  const text = await response.clone().text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return response; // no JSON at all: the SDK says so itself
  }
  if (typeof body !== 'object') throw new StripeRequestMaybeSent();
  // the SDK looks for the `error` only, not at the status
  if (!response.ok && !(body as { error?: unknown } | null)?.error) {
    throw new StripeRequestMaybeSent();
  }
  return response;
}

function classifiedFetch(fetchFn: StripeFetch): StripeFetch {
  return async (url, init) => {
    try {
      return await fromStripe(await fetchFn(url, init));
    } catch (error) {
      if (failedBeforeSend(error)) throw new StripeRequestNotSent();
      // the SDK's own timeout aborts the fetch: kept as it is, so the SDK reports its timeout
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw new StripeRequestMaybeSent();
    }
  };
}

/** The SDK client type the adapter names (no other module imports the SDK). */
export type StripeClient = Stripe;

/** The one Stripe client of a composed adapter. The key never leaves this closure. */
export function createStripeClient(secretKey: string, fetchFn: StripeFetch): StripeClient {
  return new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 0,
    timeout: STRIPE_REQUEST_TIMEOUT_MS,
    telemetry: false,
    httpClient: Stripe.createFetchHttpClient(classifiedFetch(fetchFn) as typeof fetch),
  });
}

const DEFINITIONS: Readonly<Record<ProviderFailureCode, ErrorDefinition>> = Object.freeze({
  PROVIDER_UNAVAILABLE,
  PROVIDER_REJECTED,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_INVALID_RESPONSE,
});

/** The port failure for `operation`, with the static labels only (no cause: SC-8). */
export function failure(code: ProviderFailureCode, operation: string): Error {
  return providerFailure(DEFINITIONS[code], { provider: STRIPE_PROVIDER_NAME, operation });
}

/** The unclear failure of a call whose key or account Stripe refuses without its request id (`isAccessRefusal`). */
export const accessRefused = (operation: string): Error =>
  accessRefusedFailure({ provider: STRIPE_PROVIDER_NAME, operation });

/** What a Stripe error means for the port (SC-8). */
export type StripeErrorMeaning =
  /** A card decline: the provider answered and nothing is held. */
  | { readonly kind: 'CARD_DECLINED'; readonly paymentIntentId: string | null }
  /** The account's balance cannot cover a payout (SC-7): an answer, not a failure. */
  | { readonly kind: 'BALANCE_INSUFFICIENT' }
  /** The object a read names does not exist on that account: not proof of anything (PC-5). */
  | { readonly kind: 'NOT_FOUND' }
  | {
      readonly kind: 'FAILURE';
      readonly code: ProviderFailureCode;
      /**
       * ADR-0023 RH-9: the PaymentIntent Stripe attached to `payment_intent_unexpected_state`, read by
       * `releaseAuthorization` only; every other call keeps the unclear outcome.
       */
      readonly unexpectedIntent?: unknown;
      /** `401` or `403` with an error of Stripe's own kind, but no request id: see `isAccessRefusal`. */
      readonly accessRefused?: true;
    };

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** The error types of Stripe's v1 API. */
const STRIPE_ERROR_TYPES: ReadonlySet<unknown> = new Set([
  'api_error',
  'card_error',
  'idempotency_error',
  'invalid_request_error',
]);

/** Which of Stripe's two APIs a request went to: their error bodies differ. */
export type StripeApi = 'v1' | 'v2';

/**
 * Whether Stripe itself gave the answer: its request id and one of its error types. Anything between
 * Fixora and Stripe (a proxy, a gateway) can answer `403` or `429` too, and may have passed the
 * request on first, so its status proves nothing (G-COM-002-2). An error of the v2 API has no type
 * (seen in the sandbox, 2026-12-29); there the error's code takes its place.
 */
function isStripesOwn(error: Stripe.errors.StripeError, api: StripeApi): boolean {
  const requestId: unknown = error.requestId;
  if (typeof requestId !== 'string' || !requestId.startsWith('req_')) return false;
  return hasStripesShape(error, api);
}

/**
 * G-COM-002-5: Stripe refuses a wrong key (`401`) and an account the key may not use (`403`) without a request id
 * (sandbox, 2026-12-29). That proves too little for a money call, so the outcome stays unclear. But the error has
 * Stripe's own shape, and waiting does not mend it, so the failure says so for whoever watches the reads.
 */
function isAccessRefusal(error: Stripe.errors.StripeError, api: StripeApi): boolean {
  return (error.statusCode === 401 || error.statusCode === 403) && hasStripesShape(error, api);
}

function hasStripesShape(error: Stripe.errors.StripeError, api: StripeApi): boolean {
  const code: unknown = error.code;
  return api === 'v2'
    ? typeof code === 'string' && code !== ''
    : STRIPE_ERROR_TYPES.has(error.rawType);
}

/**
 * SC-8, by HTTP status, Stripe's error type and code only, never its message:
 *
 * | Stripe answer | Meaning |
 * | --- | --- |
 * | a connection failure before the send | `PROVIDER_UNAVAILABLE` |
 * | a timeout, a connection dropped after the send | `PROVIDER_OUTCOME_UNKNOWN` |
 * | `429` `lock_timeout` without a request id | `PROVIDER_UNAVAILABLE` (Stripe did not process it, so it has no request id) |
 * | any other status without Stripe's own request id and error type | `PROVIDER_OUTCOME_UNKNOWN` (something in between answered); a wrong key (`401`) or account (`403`) too, marked by `accessRefusedFailure` |
 * | `idempotency_error` (any status; a type in v1, a code in v2), `409` | `PROVIDER_OUTCOME_UNKNOWN` |
 * | `400` `payment_intent_unexpected_state`, `charge_already_captured`, `charge_already_refunded` | `PROVIDER_OUTCOME_UNKNOWN` (an earlier send of the same intent may have acted); a release reads the intent Stripe attaches |
 * | `429` | `PROVIDER_UNAVAILABLE` |
 * | `402` `card_error` | a decline (an answer for `authorize` and `adjustAuthorization`, and for a `capture` whose error names the captured intent) |
 * | `400` `balance_insufficient` | a declined payout (an answer for `createPayout`) |
 * | `404` | not found (a read), else `PROVIDER_REJECTED` |
 * | `400`, `401`, `402` (not a card), `403` | `PROVIDER_REJECTED` |
 * | `5xx`, anything else, anything thrown that is not a Stripe error | `PROVIDER_OUTCOME_UNKNOWN` |
 */
const STATE_CODES: ReadonlySet<string> = new Set([
  'payment_intent_unexpected_state',
  'charge_already_captured',
  'charge_already_refunded',
]);

export function meaningOf(error: unknown, api: StripeApi = 'v1'): StripeErrorMeaning {
  if (!(error instanceof Stripe.errors.StripeError)) {
    return { kind: 'FAILURE', code: 'PROVIDER_OUTCOME_UNKNOWN' };
  }
  if (error.type === 'StripeConnectionError') {
    return {
      kind: 'FAILURE',
      code:
        error.detail instanceof StripeRequestNotSent
          ? 'PROVIDER_UNAVAILABLE'
          : 'PROVIDER_OUTCOME_UNKNOWN',
    };
  }
  const status = error.statusCode;
  // Stripe's rate-limits page: a request that could not get an object's lock is not processed, "which
  // means they're not assigned a request ID". The code is Stripe's, so this one needs no request id
  if (status === 429 && error.code === 'lock_timeout' && error.requestId === undefined) {
    return { kind: 'FAILURE', code: 'PROVIDER_UNAVAILABLE' };
  }
  if (!isStripesOwn(error, api)) {
    return {
      kind: 'FAILURE',
      code: 'PROVIDER_OUTCOME_UNKNOWN',
      ...(isAccessRefusal(error, api) ? { accessRefused: true as const } : {}),
    };
  }
  if (
    error.rawType === 'idempotency_error' ||
    error.type === 'StripeIdempotencyError' ||
    error.code === 'idempotency_error'
  ) {
    return { kind: 'FAILURE', code: 'PROVIDER_OUTCOME_UNKNOWN' };
  }
  if (status === 409) return { kind: 'FAILURE', code: 'PROVIDER_OUTCOME_UNKNOWN' };
  // the object is not in the state the call needs: on a capture or a refund this is also what an
  // earlier send that did act looks like (a key Stripe has pruned), so it proves nothing applied
  if (status === 400 && error.code !== undefined && STATE_CODES.has(error.code)) {
    return {
      kind: 'FAILURE',
      code: 'PROVIDER_OUTCOME_UNKNOWN',
      ...(error.code === 'payment_intent_unexpected_state'
        ? { unexpectedIntent: error.payment_intent }
        : {}),
    };
  }
  if (status === 429) return { kind: 'FAILURE', code: 'PROVIDER_UNAVAILABLE' };
  if (status === 402 && error.rawType === 'card_error') {
    const id = field(error.payment_intent, 'id');
    return { kind: 'CARD_DECLINED', paymentIntentId: typeof id === 'string' ? id : null };
  }
  if (status === 400 && error.code === 'balance_insufficient') {
    return { kind: 'BALANCE_INSUFFICIENT' };
  }
  if (status === 404) return { kind: 'NOT_FOUND' };
  if (status === 400 || status === 401 || status === 402 || status === 403) {
    return { kind: 'FAILURE', code: 'PROVIDER_REJECTED' };
  }
  return { kind: 'FAILURE', code: 'PROVIDER_OUTCOME_UNKNOWN' };
}
