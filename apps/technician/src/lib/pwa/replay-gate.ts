import type { ReplayResult, Replayer } from '../offline-replay';

/**
 * The replay gate (FIX-TECH-015 D6 and D7), wrapped around the FIX-TECH-016 replayer once, in the
 * app services, so every replay goes through it: the `online` event, a sign-in, opening the
 * findings screen, "Send now", and any later screen that uses the shared replayer.
 *
 * - **A stale page sends nothing from the queue** (D7; closes FIX-TECH-016 plan 10.7 for builds
 *   from this one on): once a newer build controls this page (another tab applied an update, or
 *   this page's own update took over and the reload waits), this page runs old code, so it answers
 *   every replay with nothing sent and reports `offline_replay_suspended` once. The queue stays on
 *   the device for the newer build, which reads it, or rejects it visibly (`local-state.ts`).
 * - **In flight** (D6 `pending`): whether a replay is running, so the update hold also covers the
 *   moment between a queue's last entry leaving storage and its answer being shown.
 */
export interface ReplayGate {
  readonly replayer: Replayer;
  inFlight(): boolean;
  /** Called when a replay starts or ends. */
  subscribe(listener: () => void): () => void;
}

export function createReplayGate(options: {
  readonly replayer: Replayer;
  readonly isStale: () => boolean;
  readonly report: (name: 'offline_replay_suspended', code: 'stale_build') => void;
}): ReplayGate {
  const inner = options.replayer;
  const listeners = new Set<() => void>();
  let running = 0;
  let reported = false;
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const NOTHING: readonly ReplayResult[] = Object.freeze([]);

  const replayer: Replayer = Object.freeze({
    replay() {
      if (options.isStale()) {
        if (!reported) {
          reported = true;
          try {
            options.report('offline_replay_suspended', 'stale_build');
          } catch {
            // reporting never breaks the gate
          }
        }
        return Promise.resolve(NOTHING);
      }
      running += 1;
      notify();
      return inner.replay().finally(() => {
        running -= 1;
        notify();
      });
    },
    onResult: (listener: (result: ReplayResult) => void) => inner.onResult(listener),
    take: (subjectId: string, ownerId: string) => inner.take(subjectId, ownerId),
    clear: () => {
      inner.clear();
    },
  });

  return Object.freeze({
    replayer,
    inFlight: () => running > 0,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}
