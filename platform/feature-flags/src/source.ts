import type { FlagState } from './state.js';

/**
 * The flag source port (FIX-PLAT-007 D-2). The platform owns flag data (Initial Deployment
 * Specification section 8), but its persistence, its write commands and a PostgreSQL source arrive
 * with the requirement that delivers the write path (finding F-3); until then the bootstrap
 * composes whatever source it has, and tests use the in-memory source of `./testing`.
 *
 * Contract for an implementation: return the current state of `flag` at `at`, or `undefined` when
 * there is none; supply the rules in the order they must be evaluated; throw on operational
 * failure. Nothing here caches a state.
 */
export interface FlagSource {
  readonly name: string;
  flagState(flag: string, at: Date): Promise<FlagState | undefined>;
}
