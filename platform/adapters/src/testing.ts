import { assertProviderLabel, copyFailureState, ProviderFailure } from './failure.js';
import type { ProviderFailureState } from './failure.js';

export type FakeFault = ProviderFailureState;
export interface FakeProviderCallRecord {
  readonly index: number;
  readonly operation: string;
}
export interface FakeProviderControl {
  failNext(fault: FakeFault): void;
  hangNext(): void;
  failAlways(fault: FakeFault): void;
  hangAlways(): void;
  succeed(): void;
  reset(): void;
  run<T>(operation: string, signal: AbortSignal, produce: () => T | Promise<T>): Promise<T>;
  readonly callCount: number;
  readonly calls: readonly FakeProviderCallRecord[];
}
type Outcome =
  { readonly mode: 'success' | 'hang' } | { readonly mode: 'fault'; readonly state: FakeFault };

/** Test-only fault control, not a production provider or a business port. */
export function createFakeProviderControl(init: {
  readonly provider: string;
}): FakeProviderControl {
  const provider = init.provider;
  assertProviderLabel(provider);
  let mode: Outcome = { mode: 'success' };
  const queue: Outcome[] = [];
  const calls: FakeProviderCallRecord[] = [];
  return Object.freeze({
    failNext(fault: FakeFault): void {
      queue.push({ mode: 'fault', state: copyFailureState(fault) });
    },
    hangNext(): void {
      queue.push({ mode: 'hang' });
    },
    failAlways(fault: FakeFault): void {
      const state = copyFailureState(fault);
      mode = { mode: 'fault', state };
    },
    hangAlways(): void {
      mode = { mode: 'hang' };
    },
    succeed(): void {
      mode = { mode: 'success' };
    },
    reset(): void {
      queue.length = 0;
      calls.length = 0;
      mode = { mode: 'success' };
    },
    get callCount(): number {
      return calls.length;
    },
    get calls(): readonly FakeProviderCallRecord[] {
      return Object.freeze([...calls]);
    },
    async run<T>(
      operation: string,
      signal: AbortSignal,
      produce: () => T | Promise<T>,
    ): Promise<T> {
      assertProviderLabel(operation);
      calls.push(Object.freeze({ index: calls.length, operation }));
      if (signal.aborted) throw signal.reason;
      const outcome = queue.shift() ?? mode;
      if (outcome.mode === 'fault')
        throw new ProviderFailure({ provider, operation, ...outcome.state });
      if (outcome.mode === 'success') return produce();
      return new Promise<T>((_resolve, reject) => {
        const onAbort = (): void => {
          signal.removeEventListener('abort', onAbort);
          // AbortSignal.reason is intentionally preserved, even when it is not an Error.
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          reject(signal.reason);
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
    },
  });
}
