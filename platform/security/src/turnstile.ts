import {
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  type ProviderCallContext,
  providerFailure,
} from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';
import type { AppError, ErrorDefinition } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  type HumanChallengeInput,
  type HumanChallengeResult,
  type HumanChallengeVerifier,
  assertChallengeCall,
  challengeRefused,
} from './challenge.js';

const PROVIDER = 'turnstile';
const OPERATION = 'siteverify';

/** Cloudflare's server-side validation endpoint (vendor documentation; not configuration). */
export const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** The longest token Turnstile issues; a longer one is refused before any call (vendor bound). */
export const TURNSTILE_MAX_TOKEN_LENGTH = 2048;

/**
 * Siteverify error codes that mean this deployment's request, not the visitor's token, is wrong: a
 * missing or invalid secret or a malformed request. Reported as `PROVIDER_REJECTED`, so a
 * misconfiguration is visible instead of refusing every visitor as a robot.
 */
const CONFIGURATION_ERRORS = new Set([
  'missing-input-secret',
  'invalid-input-secret',
  'bad-request',
]);

/** Siteverify could not validate the token on its side; the call may be repeated with a new token. */
const PROVIDER_ERRORS = new Set(['internal-error']);

/** A lower-case DNS hostname of letter, digit and hyphen labels (`localhost` included). */
const HOSTNAME =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** A control character: never in a token the widget produced. */
const CONTROL_CHARACTER = /\p{Cc}/u;

export interface TurnstileVerifierOptions {
  /**
   * The widget's secret key, injected by the caller (a `SecretValue`, revealed only into the request
   * body). Its variable name and provisioning are not decided here (OD-11, OD-12).
   */
  readonly secret: SecretValue;
  /**
   * The hosts a passed challenge may have been solved on, lower-case; at least one. Injected by the
   * caller: no hostname is fixed in this package (OD-04).
   */
  readonly expectedHostnames: readonly string[];
  /** The HTTP client; the global `fetch` by default. Tests inject their own. */
  readonly fetch?: typeof fetch;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return typeof AbortSignal !== 'undefined' && value instanceof AbortSignal;
}

const failure = (definition: ErrorDefinition, cause?: unknown): AppError =>
  cause === undefined
    ? providerFailure(definition, { provider: PROVIDER, operation: OPERATION })
    : providerFailure(definition, { provider: PROVIDER, operation: OPERATION, cause });

/**
 * The Cloudflare Turnstile adapter of `HumanChallengeVerifier` (FIX-SEC-002, decision D15), built from
 * the vendor's siteverify documentation over an injected `fetch`; no SDK. It checks the token's
 * length before any call, sends only the secret and the token (never `remoteip`: no client address
 * is trusted, OD-07), and passes only a `success` answer for the expected action on an expected
 * host. Siteverify spends the single-use token when it checks it, so only what provably happened
 * before the vendor acted is `PROVIDER_UNAVAILABLE` (a cancellation before the call, `429`); a
 * transport failure or cancellation after dispatch, a `5xx`, an unreadable body or the vendor's
 * `internal-error` is `PROVIDER_OUTCOME_UNKNOWN` (the FIX-PLAT-008 rule); another status or a
 * malformed answer is `PROVIDER_INVALID_RESPONSE`; a refused configuration is `PROVIDER_REJECTED`.
 * A failure is never a pass, and no error carries the token or the secret.
 */
export function createTurnstileVerifier(options: TurnstileVerifierOptions): HumanChallengeVerifier {
  if (!isRecord(options)) throw new TypeError('createTurnstileVerifier: options must be an object');
  const { secret } = options;
  if (
    !(secret instanceof SecretValue) ||
    typeof secret.reveal() !== 'string' ||
    secret.reveal() === ''
  ) {
    throw new TypeError(
      'createTurnstileVerifier: secret must be a SecretValue holding a non-empty string',
    );
  }
  const hostnames: unknown = options.expectedHostnames;
  if (
    !Array.isArray(hostnames) ||
    hostnames.length === 0 ||
    !hostnames.every((hostname) => typeof hostname === 'string' && HOSTNAME.test(hostname)) ||
    new Set(hostnames).size !== hostnames.length
  ) {
    throw new TypeError(
      'createTurnstileVerifier: expectedHostnames must be a non-empty list of distinct lower-case hostnames',
    );
  }
  const expected = new Set(hostnames as string[]);
  if (options.fetch !== undefined && typeof options.fetch !== 'function') {
    throw new TypeError('createTurnstileVerifier: fetch, when given, must be a function');
  }
  const http = options.fetch ?? fetch;

  const verifier: HumanChallengeVerifier = {
    async verify(
      input: HumanChallengeInput,
      context: ProviderCallContext,
    ): Promise<HumanChallengeResult> {
      assertChallengeCall(input, context, 'turnstile.verify');
      const { token, action } = input;
      if (typeof token !== 'string' || token.trim() === '')
        return challengeRefused('token-missing');
      if (
        token.length > TURNSTILE_MAX_TOKEN_LENGTH ||
        CONTROL_CHARACTER.test(token) ||
        token !== token.trim() // sent as given, a padded token would only fail at the vendor
      ) {
        return challengeRefused('token-malformed');
      }
      // Cancelled before the call, nothing was sent; once dispatched, the vendor may have spent the token.
      const { cancellation } = context;
      if (cancellation.aborted) throw failure(PROVIDER_UNAVAILABLE);
      let response: Response;
      try {
        response = await http(TURNSTILE_SITEVERIFY_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ secret: secret.reveal(), response: token }).toString(),
          redirect: 'error',
          ...(isAbortSignal(cancellation) ? { signal: cancellation } : {}),
        });
      } catch (cause) {
        throw failure(PROVIDER_OUTCOME_UNKNOWN, cause);
      }
      if (response.status === 429) throw failure(PROVIDER_UNAVAILABLE); // refused before checking
      if (response.status >= 500) throw failure(PROVIDER_OUTCOME_UNKNOWN);
      if (response.status !== 200) throw failure(PROVIDER_INVALID_RESPONSE);
      let text: string;
      try {
        text = await response.text();
      } catch (cause) {
        throw failure(PROVIDER_OUTCOME_UNKNOWN, cause);
      }
      let answer: unknown;
      try {
        answer = JSON.parse(text) as unknown;
      } catch {
        // No cause: the parser's message would quote the answer, which is the vendor's, not ours.
        throw failure(PROVIDER_INVALID_RESPONSE);
      }
      if (!isRecord(answer) || typeof answer.success !== 'boolean') {
        throw failure(PROVIDER_INVALID_RESPONSE);
      }
      if (!answer.success) {
        const codes: unknown[] = Array.isArray(answer['error-codes']) ? answer['error-codes'] : [];
        if (codes.some((code) => typeof code === 'string' && CONFIGURATION_ERRORS.has(code))) {
          throw failure(PROVIDER_REJECTED);
        }
        if (codes.some((code) => typeof code === 'string' && PROVIDER_ERRORS.has(code))) {
          throw failure(PROVIDER_OUTCOME_UNKNOWN);
        }
        return challengeRefused('token-invalid');
      }
      const { hostname, challenge_ts: challengeTs } = answer;
      const answeredAction = answer.action;
      if (
        typeof hostname !== 'string' ||
        typeof challengeTs !== 'string' ||
        typeof answeredAction !== 'string'
      ) {
        throw failure(PROVIDER_INVALID_RESPONSE);
      }
      const challengedAt = new Date(challengeTs);
      if (Number.isNaN(challengedAt.getTime())) throw failure(PROVIDER_INVALID_RESPONSE);
      if (answeredAction !== action) return challengeRefused('action-mismatch');
      const host = hostname.toLowerCase();
      if (!expected.has(host)) return challengeRefused('hostname-mismatch');
      return Object.freeze({ kind: 'passed', action, hostname: host, challengedAt });
    },
  };
  return Object.freeze(verifier);
}
