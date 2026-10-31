/**
 * @fixora/platform-adapters/testing (FIX-PLAT-008, approved decision D2).
 *
 * A deterministic scripted fake for provider ports, on its own entry point so that it is never
 * part of the root export surface. Test-only by contract, like `@fixora/platform-auth/testing`: a
 * deployable's bootstrap must never compose it, and `@fixora/eslint-config` refuses the import
 * outside test files. No network, environment, clock, randomness or persistence is involved, and
 * the fake retains nothing a caller sends it: not the input, not the context.
 */
import { isRecord } from '@fixora/shared-types';

import type { ProviderCallContext } from './context.js';

/** One scripted result: the next `invoke` resolves with `value` or rejects with `error`. */
export type ScriptedOutcome<Output> =
  | { readonly kind: 'succeed'; readonly value: Output }
  | { readonly kind: 'fail'; readonly error: unknown };

/** Scripts a successful call. The value is handed back as given; the test owns it. */
export function succeed<Output>(value: Output): ScriptedOutcome<Output> {
  return Object.freeze({ kind: 'succeed', value });
}

/** Scripts a failed call; typically a `providerFailure(...)`, but any rejection can be scripted. */
export function fail<Output = never>(error: unknown): ScriptedOutcome<Output> {
  return Object.freeze({ kind: 'fail', error });
}

export interface ScriptedFakeOptions<Output> {
  /** The outcomes, consumed first to last. Empty by default; `script` adds more. */
  readonly outcomes?: readonly ScriptedOutcome<Output>[];
}

export interface ScriptedFake<Input, Output> {
  /** How many times `invoke` was called, exhausted calls included. */
  readonly callCount: number;
  /** How many scripted outcomes are still queued. */
  readonly remaining: number;
  /**
   * Consumes the next outcome. The input is accepted for the port's signature and discarded; the
   * context is validated for shape and discarded. Throws a `TypeError` synchronously when no
   * outcome remains, so an under-scripted test fails loudly even if it never awaits the result.
   */
  invoke(input: Input, context: ProviderCallContext): Promise<Output>;
  /** Appends outcomes to the queue. */
  script(...outcomes: readonly ScriptedOutcome<Output>[]): void;
  /** Empties the queue and zeroes the call count. */
  reset(): void;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
}

function isScriptedOutcome(value: unknown): value is ScriptedOutcome<unknown> {
  if (!isRecord(value)) return false;
  const kind: unknown = value.kind;
  if (kind === 'succeed') return hasExactKeys(value, ['kind', 'value']);
  if (kind === 'fail') return hasExactKeys(value, ['kind', 'error']);
  return false;
}

function isCallContext(value: unknown): value is ProviderCallContext {
  return (
    isRecord(value) &&
    typeof value.correlationId === 'string' &&
    isRecord(value.cancellation) &&
    typeof value.cancellation.aborted === 'boolean'
  );
}

function checkOutcomes(outcomes: readonly unknown[], where: string): void {
  outcomes.forEach((outcome, index) => {
    if (!isScriptedOutcome(outcome)) {
      throw new TypeError(
        `${where}: outcome ${String(index + 1)} must be succeed(value) or fail(error)`,
      );
    }
  });
}

/**
 * Creates a fake whose results are fixed by its script, in order. A misconfigured fixture or a
 * malformed call context is a programming error and fails fast with a `TypeError` that never
 * repeats the offending value. Each outcome is delivered once; nothing repeats or wraps.
 */
export function createScriptedFake<Input = unknown, Output = unknown>(
  options: ScriptedFakeOptions<Output> = {},
): ScriptedFake<Input, Output> {
  if (!isRecord(options)) {
    throw new TypeError('createScriptedFake: options must be an object');
  }
  // Read the script once: the validated array is the array that is copied.
  const initial: unknown = options.outcomes ?? [];
  if (!Array.isArray(initial)) {
    throw new TypeError('createScriptedFake: options.outcomes must be an array of outcomes');
  }
  checkOutcomes(initial, 'createScriptedFake');
  const queue: ScriptedOutcome<Output>[] = [...(initial as readonly ScriptedOutcome<Output>[])];
  let count = 0;

  const fake: ScriptedFake<Input, Output> = {
    get callCount() {
      return count;
    },
    get remaining() {
      return queue.length;
    },
    invoke(_input: Input, context: ProviderCallContext): Promise<Output> {
      if (!isCallContext(context)) {
        throw new TypeError(
          'createScriptedFake: invoke needs a context with a string correlationId and a cancellation with a boolean aborted flag',
        );
      }
      count += 1;
      const next = queue.shift();
      if (next === undefined) {
        throw new TypeError(
          `createScriptedFake: no scripted outcome remains for call ${String(count)}`,
        );
      }
      if (next.kind === 'succeed') return Promise.resolve(next.value);
      // A test may script any rejection value, Error or not, to exercise the caller's normalisation.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return Promise.reject(next.error);
    },
    script(...outcomes: readonly ScriptedOutcome<Output>[]) {
      checkOutcomes(outcomes, 'createScriptedFake.script');
      queue.push(...outcomes);
    },
    reset() {
      queue.length = 0;
      count = 0;
    },
  };
  return Object.freeze(fake);
}
