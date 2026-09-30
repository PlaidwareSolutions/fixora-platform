import { performance } from 'node:perf_hooks';

/** Wall-clock milliseconds since `started`, measured directly around an operation (integer). */
export function elapsedMs(started: number): number {
  return Math.max(0, Math.round(performance.now() - started));
}

export function now(): number {
  return performance.now();
}
