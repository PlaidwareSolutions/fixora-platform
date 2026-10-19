import { isLogLevel, type Logger } from '@fixora/platform-observability';

import {
  assertProviderLabel,
  copyFailureState,
  isProviderFailure,
  ProviderFailure,
} from './failure.js';
import type { ProviderCauseCategory, ProviderFailureState } from './failure.js';

export interface ProviderCall {
  readonly provider: string;
  readonly operation: string;
  readonly effect: 'read' | 'mutation';
  readonly timeoutMs: number;
  readonly log: Logger;
  readonly signal?: AbortSignal;
  readonly classify?: (error: unknown) => ProviderFailureState | undefined;
}

function validate(call: unknown, fn: unknown): ProviderCall {
  try {
    if (typeof call !== 'object' || call === null) throw new TypeError();
    const snapshot = { ...(call as Record<string, unknown>) };
    assertProviderLabel(snapshot.provider);
    assertProviderLabel(snapshot.operation);
    if (
      (snapshot.effect !== 'read' && snapshot.effect !== 'mutation') ||
      typeof snapshot.timeoutMs !== 'number' ||
      !Number.isSafeInteger(snapshot.timeoutMs) ||
      snapshot.timeoutMs <= 0 ||
      snapshot.timeoutMs > 2_147_483_647 ||
      typeof fn !== 'function' ||
      (snapshot.classify !== undefined && typeof snapshot.classify !== 'function') ||
      (snapshot.signal !== undefined && !(snapshot.signal instanceof AbortSignal)) ||
      typeof snapshot.log !== 'object' ||
      snapshot.log === null ||
      !isLogLevel((snapshot.log as Record<string, unknown>).level) ||
      !['debug', 'info', 'warn', 'error', 'child', 'isEnabled'].every(
        (key) => typeof (snapshot.log as Record<string, unknown>)[key] === 'function',
      )
    ) {
      throw new TypeError();
    }
    return snapshot as unknown as ProviderCall;
  } catch {
    throw new TypeError('invalid provider call arguments');
  }
}

function failure(
  call: ProviderCall,
  state: ProviderFailureState,
  causeCategory: ProviderCauseCategory,
): ProviderFailure {
  const normalized: ProviderFailureState =
    call.effect === 'mutation'
      ? state.notApplied === true
        ? state
        : { kind: 'outcome-unknown' }
      : { kind: state.kind === 'outcome-unknown' ? 'faulty' : state.kind };
  return new ProviderFailure({
    provider: call.provider,
    operation: call.operation,
    ...normalized,
    causeCategory,
  });
}

function fromThrown(call: ProviderCall, thrown: unknown): ProviderFailure {
  if (isProviderFailure(thrown)) {
    const state: ProviderFailureState =
      thrown.kind === 'outcome-unknown'
        ? { kind: thrown.kind }
        : thrown.notApplied
          ? { kind: thrown.kind, notApplied: true }
          : { kind: thrown.kind };
    return failure(call, state, thrown.causeCategory);
  }
  let category: ProviderCauseCategory = 'thrown-non-error';
  try {
    if (thrown instanceof Error) category = 'thrown-error';
  } catch {
    /* Revoked proxies disclose no metadata. */
  }
  const fallback: ProviderFailureState = {
    kind: call.effect === 'read' ? 'faulty' : 'outcome-unknown',
  };
  try {
    const classified = call.classify?.(thrown);
    if (classified === undefined) return failure(call, fallback, category);
    if (classified instanceof Promise) {
      // An async classifier is invalid and is never awaited. Observe native promise rejection
      // so this programming mistake cannot create an unrelated unhandled-rejection failure.
      void Promise.prototype.then.call(
        classified,
        () => undefined,
        () => undefined,
      );
      throw new TypeError();
    }
    const state = copyFailureState(classified);
    if (call.effect === 'read' && state.kind === 'outcome-unknown') throw new TypeError();
    return failure(call, state, category);
  } catch {
    return failure(call, fallback, 'classifier-failed');
  }
}

/** One attempt, independently bounded even when the provider ignores cancellation. Never retries. */
export async function invokeProvider<T>(
  input: ProviderCall,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const call = validate(input, fn);
  const started = performance.now();
  const child = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined = undefined;
    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      call.signal?.removeEventListener('abort', onAbort);
    };
    const fail = (error: ProviderFailure, abortChild = false): void => {
      if (settled) return;
      settled = true;
      cleanup();
      // Win the gate before notifying cooperative providers, whose rejection may be synchronous.
      if (abortChild) {
        try {
          child.abort();
        } catch {
          /* Cancellation is best-effort; the settlement gate already won. */
        }
      }
      try {
        call.log[error.kind === 'unavailable' || error.kind === 'rejected' ? 'warn' : 'error'](
          'provider call failed',
          {
            provider: error.provider,
            operation: error.operation,
            provider_effect: call.effect,
            provider_failure_kind: error.kind,
            retryable: error.retryable,
            not_applied: error.notApplied,
            cause_category: error.causeCategory,
            duration_ms: Math.max(0, performance.now() - started),
          },
        );
      } catch {
        // Exactly one attempt. Logging must not replace the provider failure.
      }
      reject(error);
    };
    const gateFailure = (cause: 'timeout' | 'aborted'): void => {
      fail(failure(call, { kind: 'unavailable' }, cause), true);
    };
    const onAbort = (): void => {
      gateFailure('aborted');
    };
    const rejectThrown = (error: unknown): void => {
      if (!settled) fail(fromThrown(call, error));
    };
    if (call.signal?.aborted === true) {
      onAbort();
      return;
    }
    call.signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      gateFailure('timeout');
    }, call.timeoutMs);
    try {
      // Both handlers stay attached after cancellation, observing late fulfillment/rejection.
      void Promise.resolve(fn(child.signal)).then((value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      }, rejectThrown);
    } catch (error) {
      rejectThrown(error);
    }
  });
}
