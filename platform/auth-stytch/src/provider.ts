import {
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  providerFailure,
} from '@fixora/platform-adapters';
import {
  type AuthCredential,
  type AuthFactor,
  type AuthenticationFacts,
  type AuthenticationProvider,
  type AuthenticationVerdict,
  isVerifiedEmail,
} from '@fixora/platform-auth';
import type { ErrorDefinition } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { type StytchConfig, type StytchSettings, stytchSettingsFrom } from './config.js';
import {
  type AuthProviderObservers,
  type AuthProviderOutcome,
  createCallWatch,
} from './observe.js';

/** The provider label on every principal this adapter authenticates and on its failures. */
export const STYTCH_PROVIDER_NAME = 'stytch';
const OPERATION = 'sessions.authenticate';

/** Stytch's session check, by environment (vendor documentation; not configuration). */
export const STYTCH_SESSIONS_AUTHENTICATE_URLS = Object.freeze({
  test: 'https://test.stytch.com/v1/sessions/authenticate',
  live: 'https://api.stytch.com/v1/sessions/authenticate',
});

/** How long one verification may take before it counts as a provider failure. */
export const STYTCH_DEFAULT_TIMEOUT_MS = 5000;
/** Implementation safety bound on an injected timeout; not a policy. */
const MAX_TIMEOUT_MS = 60_000;

/** A session JWT is three dot-separated segments; anything else is sent as a session token. */
const JWT = /^[^.]+\.[^.]+\.[^.]+$/;

/**
 * Stytch error types that say this deployment's own request is wrong (its project credentials), not
 * the presented session: a provider failure, never "invalid", so a misconfiguration is visible
 * instead of refusing every person as signed out. Unverified against a live project (OD-HO-001-03).
 */
/**
 * The vendor's documented refusals of a session credential (its sessions/authenticate error types,
 * from the public API reference; unverified against a live project until OD-HO-001-03): a session
 * that does not exist or a token or JWT that is not valid is `invalid`; an expired one `expired`.
 */
export const INVALID_ERROR_TYPES: ReadonlySet<string> = new Set([
  'session_not_found',
  'invalid_session_token',
  'invalid_session_jwt',
  'invalid_token',
  'jwt_invalid',
  'unable_to_auth_session',
]);
export const EXPIRED_ERROR_TYPES: ReadonlySet<string> = new Set([
  'session_expired',
  'jwt_expired',
  'session_jwt_expired',
]);

const CONFIGURATION_ERROR_TYPES = new Set(['unauthorized_credentials']);

/** The session start the adapter accepts: ISO 8601 UTC with `Z`, as `@fixora/platform-auth` reads facts. */
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

/** The longest subject a verdict may carry (`@fixora/platform-auth`'s identity bound). */
const MAX_SUBJECT_LENGTH = 256;
const CONTROL_CHARACTER = /\p{Cc}/u;

export interface StytchAuthenticationProviderOptions extends AuthProviderObservers {
  /** The loaded `stytch` section; `AUTH_PROVIDER` must be `stytch` and the three keys present. */
  readonly config: StytchConfig;
  /** The HTTP client; the global `fetch` by default. Tests inject their own. */
  readonly fetch?: typeof fetch;
  /** Upper bound on one verification, in milliseconds; `STYTCH_DEFAULT_TIMEOUT_MS` by default. */
  readonly timeoutMs?: number;
  /** `APP_ENV` of the process; `production` refuses `STYTCH_ENV=test` at creation. */
  readonly appEnv?: string;
}

const failure = (definition: ErrorDefinition): Error =>
  providerFailure(definition, { provider: STYTCH_PROVIDER_NAME, operation: OPERATION });

const INVALID: AuthenticationVerdict = Object.freeze({ kind: 'invalid' });
const EXPIRED: AuthenticationVerdict = Object.freeze({ kind: 'expired' });

function isUserId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= MAX_SUBJECT_LENGTH &&
    !CONTROL_CHARACTER.test(value)
  );
}

/** The body of a `4xx` answer as JSON, or `undefined` when it cannot be read as an object. */
function readRefusal(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * ADR-0014 decision 1: the vendor's session factor types to the port's closed set. From the vendor's
 * public API reference (session `authentication_factors[].type`, `delivery_method`); unverified
 * against a live project until OD-HO-001-03. `otp` and `email_otp` by email are an email code; an
 * `otp` by another channel and every type not listed are `other`, which never counts toward the
 * staff factor rule (`COUNTED_FACTORS` of `@fixora/platform-auth`; FIX-SEC-004 HIGH review M-A).
 */
function factorOf(type: unknown, deliveryMethod: unknown): AuthFactor {
  switch (type) {
    case 'magic_link':
    case 'email_otp':
      return 'email_code';
    case 'otp':
      return deliveryMethod === 'email' ? 'email_code' : 'other';
    case 'password':
      return 'password';
    case 'webauthn':
      return 'passkey';
    case 'oauth':
      return 'oauth';
    case 'totp':
      return 'totp';
    default:
      return 'other';
  }
}

/**
 * Reads the session and user of a `200` answer into the port's authentication facts, or `undefined`
 * when the time cannot be established (the principal is then "not recent": fail closed). The time is
 * the latest `last_authenticated_at` of the factors; "email verified" is any user email the vendor
 * marks verified; `verifiedEmail` is that address when the vendor marks exactly one (ADR-0014
 * amendment of 2026-11-27: none, several or an unreadable one leaves it off);
 * `sessionStartedAt` is the session's `started_at` when it parses.
 */
function factsOf(session: Record<string, unknown>, user: unknown): AuthenticationFacts | undefined {
  const raw: unknown = session.authentication_factors;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  let latest = Number.NaN;
  const factors: AuthFactor[] = [];
  for (const entry of raw as unknown[]) {
    if (!isRecord(entry)) continue;
    factors.push(factorOf(entry.type, entry.delivery_method));
    const at =
      typeof entry.last_authenticated_at === 'string'
        ? Date.parse(entry.last_authenticated_at)
        : Number.NaN;
    if (!Number.isNaN(at) && !(at <= latest)) latest = at;
  }
  if (Number.isNaN(latest)) return undefined;
  const emails: unknown = isRecord(user) ? user.emails : undefined;
  const verified = Array.isArray(emails)
    ? (emails as unknown[]).filter(isRecord).filter((email) => email.verified === true)
    : [];
  const emailVerified = verified.length > 0;
  const address: unknown = verified.length === 1 ? verified[0]?.email : undefined;
  // ADR-0014 amendment of 2026-11-07: the session's own start, which a later factor does not move;
  // absent or unreadable leaves it off the facts, which a staff route refuses (fail closed)
  // strict ISO 8601 UTC, as `readAuthenticationFacts` reads it: anything else is unreadable (HIGH review m-2)
  const started =
    typeof session.started_at === 'string' && ISO_UTC.test(session.started_at)
      ? Date.parse(session.started_at)
      : Number.NaN;
  return Object.freeze({
    authenticatedAt: new Date(latest).toISOString(),
    factors: Object.freeze([...new Set(factors)]),
    emailVerified,
    ...(isVerifiedEmail(address) ? { verifiedEmail: address } : {}),
    ...(Number.isNaN(started) ? {} : { sessionStartedAt: new Date(started).toISOString() }),
  });
}

function basicAuthorization(settings: StytchSettings): string {
  const pair = `${settings.projectId}:${settings.secret.reveal()}`;
  return `Basic ${Buffer.from(pair, 'utf8').toString('base64')}`;
}

/**
 * The Stytch adapter of `AuthenticationProvider` (FIX-HO-001, decision D5), built from the vendor's
 * HTTPS API over an injected `fetch`; no SDK. It sends the presented credential to
 * `POST /v1/sessions/authenticate` of the configured environment's host with HTTP basic
 * authentication (project id and secret; the secret is revealed only into that header), as
 * `session_jwt` when it has three dot-separated segments and as `session_token` otherwise, and
 * maps the answer to the closed verdict:
 *
 * - `200` with a non-empty `session.user_id` -> `authenticated`, the Stytch user id as subject;
 * - another `4xx` than `429` -> `expired` when the answer's `error_type` names expiry, otherwise
 *   `invalid` (a refusal of the project credentials themselves is a failure, see below);
 * - `429`, `5xx`, a timeout, a network failure, another status, an unreadable or malformed `200`
 *   answer, or a refusal of the project credentials -> throws a `PROVIDER_*` error of FIX-PLAT-008,
 *   which `authenticate` turns into `AUTH_PROVIDER_UNAVAILABLE`.
 *
 * A thrown error carries static labels only: never the secret, the credential or the answer. The
 * adapter attaches nothing of the vendor's answer to the verdict, and reports each call by a closed
 * outcome only (`observe.ts`). Invalid
 * configuration (`AUTH_PROVIDER` not `stytch`, a missing key) throws at creation, so a bootstrap
 * refuses to start.
 */
export function createStytchAuthenticationProvider(
  options: StytchAuthenticationProviderOptions,
): AuthenticationProvider {
  if (!isRecord(options)) {
    throw new TypeError('createStytchAuthenticationProvider: options must be an object');
  }
  const selected = stytchSettingsFrom(options.config, options.appEnv);
  if (selected === undefined) {
    throw new TypeError('createStytchAuthenticationProvider: AUTH_PROVIDER is not stytch');
  }
  const settings: StytchSettings = selected;
  if (options.fetch !== undefined && typeof options.fetch !== 'function') {
    throw new TypeError(
      'createStytchAuthenticationProvider: fetch, when given, must be a function',
    );
  }
  const timeoutMs = options.timeoutMs ?? STYTCH_DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new TypeError(
      `createStytchAuthenticationProvider: timeoutMs must be an integer from 1 to ${String(MAX_TIMEOUT_MS)}`,
    );
  }
  const http = options.fetch ?? fetch;
  const url = STYTCH_SESSIONS_AUTHENTICATE_URLS[settings.environment];
  const watch = createCallWatch(options);

  async function verify(credential: AuthCredential): Promise<AuthenticationVerdict> {
    const report = watch('session_check');
    const failed = (
      definition: ErrorDefinition,
      outcome: AuthProviderOutcome,
      httpStatus?: number,
    ): Error => {
      report(outcome, httpStatus);
      return failure(definition);
    };
    const presented = credential.reveal();
    const body = JWT.test(presented) ? { session_jwt: presented } : { session_token: presented };
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    let status: number;
    let text: string | undefined;
    let bodyLost: 'timeout' | 'unreachable' | undefined;
    try {
      let response: Response;
      try {
        response = await http(url, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            authorization: basicAuthorization(settings),
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: controller.signal,
        });
      } catch {
        // No cause: a transport error is not ours to describe, and nothing of the request may travel.
        throw failed(
          PROVIDER_OUTCOME_UNKNOWN,
          controller.signal.aborted ? 'timeout' : 'unreachable',
        );
      }
      status = response.status;
      if (status === 429) throw failed(PROVIDER_UNAVAILABLE, 'throttled', status);
      if (status >= 500) throw failed(PROVIDER_UNAVAILABLE, 'provider_error', status);
      try {
        text = await response.text();
      } catch {
        bodyLost = controller.signal.aborted ? 'timeout' : 'unreachable';
        if (status === 200) throw failed(PROVIDER_OUTCOME_UNKNOWN, bodyLost, status);
        text = undefined; // a refusal whose body cannot be read is still a refusal
      }
    } finally {
      clearTimeout(timer);
    }

    if (status === 200) {
      let answer: unknown;
      try {
        answer = JSON.parse(text ?? '');
      } catch {
        // No cause: the parser's message would quote the answer.
        throw failed(PROVIDER_INVALID_RESPONSE, 'unreadable', status);
      }
      const session = isRecord(answer) ? answer.session : undefined;
      const userId = isRecord(session) ? session.user_id : undefined;
      if (!isUserId(userId)) throw failed(PROVIDER_INVALID_RESPONSE, 'unreadable', status);
      const authentication = isRecord(session)
        ? factsOf(session, isRecord(answer) ? answer.user : undefined)
        : undefined;
      report('ok');
      return Object.freeze({
        kind: 'authenticated',
        subject: userId,
        ...(authentication === undefined ? {} : { authentication }),
      });
    }
    if (status >= 400 && status < 500) {
      // only the vendor's documented credential refusals are a verdict (review finding D): a 408, an
      // unknown 4xx and an intermediary's answer without a vendor error type are operational failures
      const errorType = readRefusal(text)?.error_type;
      if (typeof errorType === 'string') {
        if (CONFIGURATION_ERROR_TYPES.has(errorType))
          throw failed(PROVIDER_REJECTED, 'credentials_rejected', status);
        const refusal = EXPIRED_ERROR_TYPES.has(errorType)
          ? EXPIRED
          : INVALID_ERROR_TYPES.has(errorType)
            ? INVALID
            : undefined;
        if (refusal !== undefined) {
          report('refused');
          return refusal;
        }
      }
    }
    throw failed(PROVIDER_INVALID_RESPONSE, bodyLost ?? 'unreadable', status);
  }

  return Object.freeze({ name: STYTCH_PROVIDER_NAME, verify });
}
