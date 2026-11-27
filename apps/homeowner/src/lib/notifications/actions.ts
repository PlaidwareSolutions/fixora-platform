import type { MarkReadResult } from './mark-read';
import type { InboxItem } from './read';

/**
 * The inbox's two per-notice actions as plain functions the screen calls (FIX-HO-017 D-5, D-6;
 * review n1, n3, m2), so the in-flight guard and the order of the steps are unit-tested without a
 * DOM library (the app has none, plan D15 of FIX-HO-001).
 *
 * - One send per notice at a time: a second tap in the same tick, or while that notice's send or
 *   open is in flight, does nothing and returns `false`.
 * - After a mark-read the server answered (read, conflict, unreadable), the badge is told BEFORE
 *   anything checks whether the screen is still shown (review m2): leaving the inbox mid-send never
 *   leaves the badge stale until its next poll.
 */

/** The ids whose action is in flight; `start` refuses one already running. */
export interface InFlight {
  start(id: string): boolean;
  finish(id: string): void;
  ids(): ReadonlySet<string>;
}

export function createInFlight(): InFlight {
  const running = new Set<string>();
  return {
    start(id) {
      if (running.has(id)) return false;
      running.add(id);
      return true;
    },
    finish(id) {
      running.delete(id);
    },
    ids() {
      return new Set(running);
    },
  };
}

export interface MarkReadSteps {
  /** The send through the command book and its settled result. */
  readonly send: (item: InboxItem) => Promise<MarkReadResult>;
  /** Tells the header badge to read the count again. */
  readonly badge: () => void;
  /** Whether the screen is still shown. */
  readonly alive: () => boolean;
  /** The ids in flight changed (to disable their buttons). */
  readonly sending: (ids: ReadonlySet<string>) => void;
  /** Before the send: clear the notice and this item's failure. */
  readonly begin: (item: InboxItem) => void;
  /** After the send, only while the screen is shown. */
  readonly settled: (item: InboxItem, result: MarkReadResult) => void;
}

export async function markReadOnce(
  guard: InFlight,
  steps: MarkReadSteps,
  item: InboxItem,
): Promise<boolean> {
  if (!guard.start(item.id)) return false;
  steps.sending(guard.ids());
  steps.begin(item);
  let result: MarkReadResult;
  try {
    result = await steps.send(item);
  } finally {
    guard.finish(item.id);
  }
  // review m2: the server answered something about the count; the badge asks again even if the
  // person has left the inbox meanwhile
  if (result.kind !== 'failed') steps.badge();
  if (!steps.alive()) return true;
  steps.sending(guard.ids());
  steps.settled(item, result);
  return true;
}

export interface OpenSteps<R> {
  readonly resolve: (item: InboxItem) => Promise<R>;
  readonly alive: () => boolean;
  readonly opening: (ids: ReadonlySet<string>) => void;
  readonly begin: (item: InboxItem) => void;
  readonly settled: (item: InboxItem, result: R) => void;
}

/** "Open" for an appointment or a work order: one record read per notice at a time (review n1). */
export async function openOnce<R>(
  guard: InFlight,
  steps: OpenSteps<R>,
  item: InboxItem,
): Promise<boolean> {
  if (!guard.start(item.id)) return false;
  steps.opening(guard.ids());
  steps.begin(item);
  let result: R;
  try {
    result = await steps.resolve(item);
  } finally {
    guard.finish(item.id);
  }
  if (!steps.alive()) return true;
  steps.opening(guard.ids());
  steps.settled(item, result);
  return true;
}
