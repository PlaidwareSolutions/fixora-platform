import type { Transaction } from '@fixora/platform-database';

import type { TransitionRecord } from '../../domain/state-machines/common.js';

/**
 * Where a command hands its transition records and its flags for a person, inside its own
 * transaction (FIX-ENG-002 plan D-14; the FIX-SVC-002 D-20 seam). FIX-ENG-004 replaces the pending
 * sink with the outbox writer, so the canonical events are written in the transaction of their
 * state change, and surfaces every flag (OD-W7-19 option A: a person sees it).
 */
export interface TransitionContext {
  readonly operation: string;
  readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
}

/**
 * A `SENT` notice whose latest attempt holds a terminal answer that can never be mapped (FIX-ENG-003
 * D-5): no arrow carries it, so nothing moves and it is flagged for a person (OD-ENG-003-01).
 */
export interface NeedsPersonFlag {
  readonly aggregate: 'Notification';
  readonly aggregateId: string;
  readonly deliveryAttemptId: string;
  readonly reason: 'OUTCOME_UNRESOLVED';
  readonly escalate: true;
}

export interface TransitionSink {
  /** `PENDING` until FIX-ENG-004; a test pins the kind the composition uses. */
  readonly kind: 'PENDING' | 'OUTBOX';
  record(
    tx: Transaction,
    records: readonly TransitionRecord[],
    context: TransitionContext,
  ): Promise<void>;
  flag(tx: Transaction, flag: NeedsPersonFlag, context: TransitionContext): Promise<void>;
}

/** Writes nothing and opens nothing: the window until FIX-ENG-004 (no event is published yet). */
export const PENDING_TRANSITION_SINK: TransitionSink = Object.freeze({
  kind: 'PENDING' as const,
  record: () => Promise.resolve(),
  flag: () => Promise.resolve(),
});
