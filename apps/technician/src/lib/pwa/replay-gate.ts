import {
  type ReplayResult,
  type Replayer,
  type ReplayerOptions,
  createReplayer,
} from '../offline-replay';
import type { UpdateSnapshot } from './update-controller';

/**
 * The replay gate (FIX-TECH-015 D6 and D7), wrapped around the FIX-TECH-016 replayer once, in the
 * app services, so every replay goes through it: the `online` event, a sign-in, opening the
 * findings screen, "Send now", and any later screen that uses the shared replayer.
 *
 * - **Every method of the replayer passes through unchanged** (review B1): the gate is the inner
 *   replayer spread, with `replay` replaced and the methods that change what the tab holds in
 *   memory wrapped to tell the update hold afterwards. A method added to `Replayer` later (such as
 *   the FIX-TECH-017 Sync Center's) passes through without an edit here.
 * - **A stale page sends nothing from the queue** (D7): once a newer build controls this page, this
 *   page runs old code, so it answers every replay with nothing sent and reports
 *   `offline_replay_suspended` once. The queue stays on the device for the newer build. A round
 *   already running stops before its next send too (review m3: `mayContinue` of the replayer).
 * - **In flight and words in memory** (D6 `pending`, review M1): whether a replay is running, and
 *   (through the replayer's `holdsWords`) whether this tab holds words the device no longer keeps.
 *   `subscribe` is called when either may have changed.
 */
export interface ReplayGate {
  readonly replayer: Replayer;
  inFlight(): boolean;
  /** Called when a replay starts or ends, or the replayer's memory may have changed. */
  subscribe(listener: () => void): () => void;
}

/**
 * The replayer methods that change what this tab holds in memory (the words of a conflict or a
 * refusal); the gate tells the hold after each. Methods missing from the replayer are skipped (the
 * last two arrive with FIX-TECH-017).
 */
export const MEMORY_MUTATORS = Object.freeze(['take', 'clear', 'dismiss', 'restore'] as const);

type Method = (...args: unknown[]) => unknown;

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

  // what a tap asked for goes through as asked: the gate only says whether a round may run
  const replay: Replayer['replay'] = (...asked) => {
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
    return inner.replay(...asked).finally(() => {
      running -= 1;
      notify();
    });
  };

  const passed: Record<string, unknown> = { ...inner };
  for (const name of MEMORY_MUTATORS) {
    const method = passed[name];
    if (typeof method !== 'function') continue;
    passed[name] = (...args: unknown[]) => {
      const result = (method as Method)(...args);
      notify();
      return result;
    };
  }
  const replayer = Object.freeze({ ...(passed as unknown as Replayer), replay });

  // a replayer that announces its own changes (FIX-TECH-017's `onChange`) is heard as well
  const onChange = (inner as unknown as Record<string, unknown>).onChange;
  if (typeof onChange === 'function') (onChange as Method).call(inner, notify);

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

/**
 * The app's replayer and gate, wired to the update controller (second review m-b): one notion of
 * "this page's build was replaced" closes the gate for new rounds AND stops a running round before
 * its next send (`mayContinue`, review m3).
 */
export function createAppReplayGate(options: {
  readonly replayer: Omit<ReplayerOptions, 'mayContinue'>;
  readonly updates: { getSnapshot(): Pick<UpdateSnapshot, 'stale'> };
  readonly report: (name: 'offline_replay_suspended', code: 'stale_build') => void;
}): ReplayGate {
  const current = (): boolean => !options.updates.getSnapshot().stale;
  return createReplayGate({
    replayer: createReplayer({ ...options.replayer, mayContinue: current }),
    isStale: () => !current(),
    report: options.report,
  });
}
