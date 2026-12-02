import type { Transaction } from '@fixora/platform-database';

import type { FactPosition } from '../../domain/aggregates/model.js';

/**
 * The ports of the Intelligence jobs and consumers (FIX-INT-004 plan D-6, D-8). Each is bound in a
 * deployable's composition root; the domain names no table or package of another owner.
 */

/** A canonical event as a rebuild replays it: its reference, type, instant and market. Nothing of the payload. */
export interface CanonicalEvent {
  readonly eventId: string;
  /** `fixora.<domain>.<fact>`. */
  readonly eventType: string;
  /** To the millisecond, as the source orders it. */
  readonly occurredAt: Date;
  readonly marketId: string | null;
}

/**
 * The recorded canonical events of the given types, in source order: the instant to the
 * millisecond, then the event id (plan D-6). Read in the caller's transaction, so the head a
 * completion is judged against is the one that transaction saw (invariant 6). The source holds what
 * the platform outbox still keeps (FD-14 statement 8: 30 days; lead item G-INT-004-1).
 */
export interface CanonicalEventSource {
  readAfter(
    tx: Transaction,
    input: {
      readonly eventTypes: readonly string[];
      /** The last position applied; `null` reads from the start. */
      readonly after: FactPosition | null;
      readonly limit: number;
    },
  ): Promise<readonly CanonicalEvent[]>;
  /** The newest event of the types, or `null` when the source holds none. */
  readNewest(
    tx: Transaction,
    input: { readonly eventTypes: readonly string[] },
  ): Promise<FactPosition | null>;
}
