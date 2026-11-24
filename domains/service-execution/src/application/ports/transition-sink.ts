import type { Transaction } from '@fixora/platform-database';

import type { TransitionRecord } from '../../domain/state-machines/common.js';

/**
 * Where a command hands its transition records, inside its own transaction (FIX-SVC-002 plan D-20;
 * the FIX-FUL-002 G-1/G-2 seam). FIX-SVC-004 replaces the pending sink with the outbox writer, so
 * the canonical events are written in the transaction of their state change.
 */
export interface TransitionContext {
  readonly operation: string;
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
}

export interface TransitionSink {
  /** `PENDING` until FIX-SVC-004; a test pins the kind the composition uses. */
  readonly kind: 'PENDING' | 'OUTBOX';
  record(
    tx: Transaction,
    records: readonly TransitionRecord[],
    context: TransitionContext,
  ): Promise<void>;
}

/** Writes nothing and opens nothing: the window until FIX-SVC-004 (no event is published yet). */
export const PENDING_TRANSITION_SINK: TransitionSink = Object.freeze({
  kind: 'PENDING' as const,
  record: () => Promise.resolve(),
});
