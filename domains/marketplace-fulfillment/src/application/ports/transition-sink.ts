import type { Transaction } from '@fixora/platform-database';

import type { TransitionRecord } from '../../domain/state-machines/common.js';

/**
 * Where a command hands the `TransitionRecord`s of the state changes it made, inside its own
 * transaction (FIX-FUL-002 plan section 9). FIX-FUL-004 replaces the pending sink with the
 * transactional outbox writer. Commands executed before that emit no events; FIX-FUL-004's plan must
 * state whether a backfill is needed (expected: no, alpha only).
 */
export interface TransitionSink {
  readonly kind: 'PENDING' | 'OUTBOX';
  record(
    tx: Transaction,
    records: readonly TransitionRecord[],
    context: { readonly operation: string },
  ): Promise<void>;
}

/** Writes nothing: counts what was handed over so the gap is visible (guard G-2 pins its use). */
export function createPendingTransitionSink(
  onUnpublished?: (count: number) => void,
): TransitionSink {
  return Object.freeze({
    kind: 'PENDING' as const,
    record: (_tx: Transaction, records: readonly TransitionRecord[]) => {
      onUnpublished?.(records.length);
      return Promise.resolve();
    },
  });
}
