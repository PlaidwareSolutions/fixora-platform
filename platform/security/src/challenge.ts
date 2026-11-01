import type { ProviderCallContext } from '@fixora/platform-adapters';
import { isRecord } from '@fixora/shared-types';

/**
 * The human-challenge port (FIX-SEC-002, decision D15): the server-side check of a token a browser
 * widget produced, for an unauthenticated, abuse-prone flow (Initial Deployment Specification section
 * 23.3). Vendor-neutral: Cloudflare Turnstile (Architecture Constitution section 27) is one adapter,
 * the scripted verifier on `./testing` another. A challenge is a signal against automated abuse; it
 * never authenticates, authorises or replaces a server rule. Which flows are challenged, the token
 * header and the secret are not decided here (OD-11, OD-12): the first flow that needs one wires it.
 */
export interface HumanChallengeInput {
  /** The token the widget produced, as the client sent it; untrusted input, checked by the adapter. */
  readonly token: string;
  /** The action the flow expects the widget to have been rendered with; a static constant. */
  readonly action: string;
}

/**
 * Why a challenge did not pass. A closed set, so a flow can answer without knowing the vendor:
 * - `token-missing`: no token, or an empty one;
 * - `token-malformed`: longer than the vendor accepts, or carrying a control character (no call made);
 * - `token-invalid`: the vendor did not accept it (unknown, expired or already used);
 * - `action-mismatch`: a valid token for another action;
 * - `hostname-mismatch`: a valid token solved on a host this deployment does not serve.
 */
export const HUMAN_CHALLENGE_REFUSALS = Object.freeze([
  'token-missing',
  'token-malformed',
  'token-invalid',
  'action-mismatch',
  'hostname-mismatch',
] as const);

export type HumanChallengeRefusal = (typeof HUMAN_CHALLENGE_REFUSALS)[number];

/**
 * The verdict. A provider failure is neither: the port rejects with one of the `PROVIDER_*` codes
 * of `@fixora/platform-adapters`, so a failure can never be read as a pass.
 */
export type HumanChallengeResult =
  | {
      readonly kind: 'passed';
      readonly action: string;
      /** The host the challenge was solved on, lower-case. */
      readonly hostname: string;
      readonly challengedAt: Date;
    }
  | { readonly kind: 'refused'; readonly reason: HumanChallengeRefusal };

export interface HumanChallengeVerifier {
  /**
   * Checks one token. Resolves `passed` or `refused`; rejects with `PROVIDER_UNAVAILABLE` or
   * `PROVIDER_INVALID_RESPONSE` (or `PROVIDER_REJECTED` for a refused configuration) when the vendor
   * cannot give a verdict, and with a `TypeError` for a malformed action or context. Neither the
   * token nor a secret appears in any error.
   */
  verify(input: HumanChallengeInput, context: ProviderCallContext): Promise<HumanChallengeResult>;
}

/** An action label: letters, digits, `_` and `-`, 1 to 32 characters (Turnstile's own bound). */
export const CHALLENGE_ACTION_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

export function isChallengeAction(value: unknown): value is string {
  return typeof value === 'string' && CHALLENGE_ACTION_PATTERN.test(value);
}

export function isHumanChallengeRefusal(value: unknown): value is HumanChallengeRefusal {
  return HUMAN_CHALLENGE_REFUSALS.some((reason) => reason === value);
}

export function isHumanChallengeVerifier(value: unknown): value is HumanChallengeVerifier {
  return isRecord(value) && typeof value.verify === 'function';
}

/** A frozen `refused` verdict. */
export function challengeRefused(reason: HumanChallengeRefusal): HumanChallengeResult {
  if (!isHumanChallengeRefusal(reason)) {
    throw new TypeError(
      `challengeRefused: reason must be one of ${HUMAN_CHALLENGE_REFUSALS.join(', ')}`,
    );
  }
  return Object.freeze({ kind: 'refused', reason });
}

/** Checks the parts of a call every implementation checks the same way; a `TypeError` otherwise. */
export function assertChallengeCall(
  input: unknown,
  context: unknown,
  where: string,
): asserts input is HumanChallengeInput {
  if (!isRecord(input) || !isChallengeAction(input.action)) {
    throw new TypeError(`${where}: input.action must be 1 to 32 letters, digits, "_" or "-"`);
  }
  if (
    !isRecord(context) ||
    typeof context.correlationId !== 'string' ||
    !isRecord(context.cancellation) ||
    typeof context.cancellation.aborted !== 'boolean'
  ) {
    throw new TypeError(
      `${where}: context must carry a string correlationId and a cancellation with a boolean aborted flag`,
    );
  }
}
