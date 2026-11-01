/**
 * @fixora/platform-security/testing (FIX-SEC-002, decision D15).
 *
 * A scripted `HumanChallengeVerifier` for the tests of a flow that checks a human challenge: it
 * substitutes for the Turnstile adapter behind the same port, with no network, key or clock. Each
 * call consumes the next scripted verdict or failure, in order. Test-only by contract; the shared
 * lint preset refuses the import outside test files, and a deployable must never compose it.
 */
import type { ProviderCallContext } from '@fixora/platform-adapters';
import { isRecord } from '@fixora/shared-types';

import {
  type HumanChallengeInput,
  type HumanChallengeResult,
  type HumanChallengeVerifier,
  assertChallengeCall,
  isChallengeAction,
  isHumanChallengeRefusal,
} from './challenge.js';

/** A scripted rejection: the next `verify` rejects with `error` (typically a `providerFailure`). */
export interface ScriptedChallengeFailure {
  readonly kind: 'fail';
  readonly error: unknown;
}

export type ScriptedChallengeOutcome = HumanChallengeResult | ScriptedChallengeFailure;

/** Scripts a pass (a refusal is `challengeRefused` of the root entry); the hostname defaults to `app.example.test`, the time to the epoch. */
export function challengePassed(
  action: string,
  options: { readonly hostname?: string; readonly challengedAt?: Date } = {},
): HumanChallengeResult {
  if (!isChallengeAction(action)) {
    throw new TypeError('challengePassed: action must be 1 to 32 letters, digits, "_" or "-"');
  }
  return Object.freeze({
    kind: 'passed',
    action,
    hostname: options.hostname ?? 'app.example.test',
    challengedAt: options.challengedAt ?? new Date(0),
  });
}

/** Scripts a rejection. */
export function challengeFailed(error: unknown): ScriptedChallengeFailure {
  return Object.freeze({ kind: 'fail', error });
}

function isScriptedOutcome(value: unknown): value is ScriptedChallengeOutcome {
  if (!isRecord(value)) return false;
  if (value.kind === 'passed') {
    return (
      isChallengeAction(value.action) &&
      typeof value.hostname === 'string' &&
      value.challengedAt instanceof Date
    );
  }
  if (value.kind === 'refused') return isHumanChallengeRefusal(value.reason);
  return value.kind === 'fail' && 'error' in value;
}

export interface ScriptedChallengeVerifier extends HumanChallengeVerifier {
  /** How many times `verify` was called, exhausted calls included. */
  readonly callCount: number;
  /** How many scripted outcomes are still queued. */
  readonly remaining: number;
  /** The actions `verify` was asked for, in order; tokens are never retained. */
  readonly actions: readonly string[];
  /** Appends outcomes to the queue. */
  script(...outcomes: readonly ScriptedChallengeOutcome[]): void;
}

/**
 * Creates the scripted verifier. A malformed outcome, action or context is a programming error and
 * fails with a `TypeError`; so does a call with no outcome left, so an under-scripted test fails
 * loudly instead of passing a challenge by default.
 */
export function createScriptedChallengeVerifier(
  options: { readonly outcomes?: readonly ScriptedChallengeOutcome[] } = {},
): ScriptedChallengeVerifier {
  const check = (outcomes: unknown, where: string): ScriptedChallengeOutcome[] => {
    if (!Array.isArray(outcomes) || !outcomes.every(isScriptedOutcome)) {
      throw new TypeError(
        `${where}: outcomes must be challengePassed, challengeRefused or challengeFailed values`,
      );
    }
    return [...outcomes];
  };
  if (!isRecord(options)) {
    throw new TypeError('createScriptedChallengeVerifier: options must be an object');
  }
  const queue = check(options.outcomes ?? [], 'createScriptedChallengeVerifier');
  const actions: string[] = [];
  let count = 0;
  const verifier: ScriptedChallengeVerifier = {
    get callCount() {
      return count;
    },
    get remaining() {
      return queue.length;
    },
    get actions() {
      return Object.freeze([...actions]);
    },
    script(...outcomes) {
      queue.push(...check(outcomes, 'scriptedChallengeVerifier.script'));
    },
    verify(input: HumanChallengeInput, context: ProviderCallContext) {
      assertChallengeCall(input, context, 'scriptedChallengeVerifier.verify');
      count += 1;
      actions.push(input.action);
      const next = queue.shift();
      if (next === undefined) {
        throw new TypeError(
          `scriptedChallengeVerifier.verify: no scripted outcome remains for call ${String(count)}`,
        );
      }
      // The scripted rejection is delivered as given; the test owns its shape.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return next.kind === 'fail' ? Promise.reject(next.error) : Promise.resolve(next);
    },
  };
  return Object.freeze(verifier);
}
