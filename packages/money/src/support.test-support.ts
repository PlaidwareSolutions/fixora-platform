import { MoneyError, type MoneyErrorCode } from './errors.js';

/**
 * A seeded generator for the property-style tests (test-only; excluded from the build). No
 * dependency: the catalog has no property-testing library, and a fixed seed keeps every run, and
 * every failure, reproducible.
 */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A uniform bigint in [0, max], from 53-bit draws. */
export function randomBigInt(next: () => number, max: bigint): bigint {
  const draw =
    BigInt(Math.floor(next() * 2 ** 26)) * 2n ** 27n + BigInt(Math.floor(next() * 2 ** 27));
  return draw % (max + 1n);
}

/** The stable code of the `MoneyError` that `work` throws, or undefined when it throws nothing. */
export function codeOf(work: () => unknown): MoneyErrorCode | undefined {
  try {
    work();
  } catch (error) {
    if (error instanceof MoneyError) return error.code;
    throw error;
  }
  return undefined;
}
