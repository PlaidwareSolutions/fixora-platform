import type { Transaction } from '@fixora/platform-database';

import type { TransitionRecord } from '../../domain/state-machines/common.js';

/** Who made the state change (ADR-0012 R2 to R5): a user by internal id, or a registered system actor. */
export interface SinkActor {
  readonly type: 'user' | 'system';
  readonly id: string;
}

/**
 * Where a command hands the `TransitionRecord`s of the state changes it made, inside its own
 * transaction (FIX-FUL-002 plan section 9). Since FIX-FUL-004 the composition's sink is the
 * transactional outbox writer (`createOutboxTransitionSink`): an event is appended in the very
 * transaction of its state change, so a rolled-back command writes none. The pending sink remains
 * for tests of a command in isolation; no deployable composes it (guard G-2).
 */
export interface TransitionSink {
  readonly kind: 'PENDING' | 'OUTBOX';
  record(
    tx: Transaction,
    records: readonly TransitionRecord[],
    context: { readonly operation: string; readonly actor: SinkActor },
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
