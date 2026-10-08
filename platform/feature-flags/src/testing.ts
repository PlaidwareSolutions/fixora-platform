/**
 * @fixora/platform-feature-flags/testing (FIX-PLAT-007).
 *
 * A deterministic in-memory `FlagSource`, on its own entry point so that it is never part of the
 * root export surface. Test-only by contract: a deployable's bootstrap must never compose it. It
 * answers only the flags it was configured with; any other flag has no state, which resolves off.
 */
import { isRecord } from '@fixora/shared-types';

import { isFlagKey } from './definition.js';
import type { FlagSource } from './source.js';
import type { FlagState } from './state.js';

export interface InMemoryFlagSourceOptions {
  readonly name?: string;
  readonly states: readonly FlagState[];
}

export interface InMemoryFlagSource extends FlagSource {
  /** How many times `flagState` was called. */
  readonly lookupCount: number;
  /** Until `setAvailable`, every lookup rejects with `error`. */
  setUnavailable(error: Error): void;
  setAvailable(): void;
}

export function createInMemoryFlagSource(options: InMemoryFlagSourceOptions): InMemoryFlagSource {
  if (!isRecord(options) || !Array.isArray(options.states)) {
    throw new TypeError('createInMemoryFlagSource: options.states must be an array');
  }
  const name = options.name ?? 'in-memory-flag-source';
  const states = new Map<string, FlagState>();
  options.states.forEach((state: unknown, index) => {
    if (!isRecord(state) || !isFlagKey(state.flag)) {
      throw new TypeError(
        `createInMemoryFlagSource: state ${String(index + 1)} must be { flag, version, rules }`,
      );
    }
    if (states.has(state.flag)) {
      throw new TypeError(`createInMemoryFlagSource: state ${String(index + 1)} duplicates a flag`);
    }
    states.set(state.flag, state as unknown as FlagState);
  });

  let unavailable: Error | undefined;
  let count = 0;
  const source: InMemoryFlagSource = {
    name,
    get lookupCount() {
      return count;
    },
    flagState(flag: string) {
      count += 1;
      if (unavailable !== undefined) return Promise.reject(unavailable);
      return Promise.resolve(states.get(flag));
    },
    setUnavailable(error: Error) {
      unavailable = error;
    },
    setAvailable() {
      unavailable = undefined;
    },
  };
  return Object.freeze(source);
}
