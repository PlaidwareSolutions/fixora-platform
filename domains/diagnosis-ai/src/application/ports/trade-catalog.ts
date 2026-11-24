import { isCode } from '../../domain/value-objects/checks.js';

/**
 * The trade-catalog port (FIX-DIAG-010 decision D-3; ADR-0011 S2, S6, P1). What
 * `ConcludeHeldCaseWithResult` needs to decide, in Diagnosis & AI's own vocabulary: does Marketplace
 * Supply hold this trade code? Diagnosis keeps no trade list (Supply owns trades). The composition
 * root implements it over Supply's facade read of its trade codes (`ListTrades`) on the decision pool
 * (`apps/api/src/composition/diagnosis.ts`), and the manifest declares it under `ports`. Read at
 * decision time, never cached. A rejection, of any kind, means "unknown": the command refuses with
 * `DIAGNOSIS_TRADE_CATALOG_UNAVAILABLE` and writes nothing.
 */
export interface TradeCatalogPort {
  /** True when Supply holds a trade with exactly this code. */
  isKnownTrade(tradeCode: string): Promise<boolean>;
}

export function isTradeCatalogPort(value: unknown): value is TradeCatalogPort {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { isKnownTrade?: unknown }).isKnownTrade === 'function'
  );
}

/** The consumer's fake. */
export interface StaticTradeCatalog extends TradeCatalogPort {
  /** Supply holds these codes from now on (added to the ones it already holds). */
  hold(...tradeCodes: readonly string[]): void;
  /** Every later read rejects with `error`, or answers again when `undefined`. */
  fail(error: Error | undefined): void;
  readonly reads: number;
}

export function createStaticTradeCatalog(initial: readonly string[] = []): StaticTradeCatalog {
  const held = new Set<string>(initial);
  let failure: Error | undefined;
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    isKnownTrade(tradeCode: string): Promise<boolean> {
      reads += 1;
      if (failure !== undefined) return Promise.reject(failure);
      if (!isCode(tradeCode)) {
        return Promise.reject(new TypeError('isKnownTrade: tradeCode must be an upper-case code'));
      }
      return Promise.resolve(held.has(tradeCode));
    },
    hold(...tradeCodes) {
      for (const code of tradeCodes) held.add(code);
    },
    fail(error) {
      failure = error;
    },
  };
}
