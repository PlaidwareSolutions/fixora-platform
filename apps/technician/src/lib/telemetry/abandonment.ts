import type { FieldReport } from './field-telemetry';

/**
 * FIX-TECH-019 Part 2 (G-TECH-019-2; plan `docs/implementation/FIX-TECH-019-part2-plan.md`): critical
 * workflow abandonment. Each form screen says, through ONE shared signal (`useHoldsUnsent`), whether
 * the page holds work the person has not sent: words typed or values chosen, a photo in memory, an
 * open in-place confirmation. Only a real departure (a route change, or `pagehide`) while a screen
 * holds such work reports `workflow_abandoned`, once, with the screen's route TEMPLATE and the closed
 * stage code: never the words, a value, an id, a count or a timing. Nothing is reported when nothing
 * is held, after a successful send, or after the person's "Forget it" (`release()`).
 */

/** The closed stages, in stage order (D-2): the furthest one held is reported. */
export const ABANDON_STAGES = ['entry_unsent', 'photo_unsent', 'confirm_open'] as const;
export type AbandonStage = (typeof ABANDON_STAGES)[number];

/** The furthest of the stages a screen holds, or undefined when it holds nothing. */
export function furthest(
  ...stages: readonly (AbandonStage | false | undefined)[]
): AbandonStage | undefined {
  let best = -1;
  for (const stage of stages) {
    if (stage === false || stage === undefined) continue;
    best = Math.max(best, ABANDON_STAGES.indexOf(stage));
  }
  return best < 0 ? undefined : ABANDON_STAGES[best];
}

/** One screen's signal, as the tracker sees it. */
export interface UnsentHolder {
  /** After every commit: what the screen holds now, and the identity of its draft (D-5). */
  set(stage: AbandonStage | undefined, revision?: unknown): void;
  /** Nothing is held until the stage or the revision changes ("Forget it"; D-5). */
  release(): void;
  attach(): void;
  /** The screen unmounted: kept until the end of this task, so a route change in it still sees it. */
  detach(): void;
}

export interface AbandonmentTracker {
  holder(route: string): UnsentHolder;
  /** A real departure: reports once for the furthest stage held, then releases every holder. */
  depart(): void;
}

interface HolderState {
  readonly route: string;
  stage: AbandonStage | undefined;
  revision: unknown;
  attached: boolean;
  /** `pending`: release asked, bound to the stage and revision of the next `set`. */
  released:
    | { readonly kind: 'none' }
    | { readonly kind: 'pending' }
    | {
        readonly kind: 'bound';
        readonly stage: AbandonStage | undefined;
        readonly revision: unknown;
      };
}

const held = (state: HolderState): AbandonStage | undefined => {
  if (state.stage === undefined) return undefined;
  if (state.released.kind === 'pending') return undefined;
  if (
    state.released.kind === 'bound' &&
    state.released.stage === state.stage &&
    state.released.revision === state.revision
  )
    return undefined;
  return state.stage;
};

/**
 * The page's tracker (one per page load, built in `app-context.tsx`). `defer` runs the drop of an
 * unmounted holder at the end of the current task (`queueMicrotask` in the app).
 */
export function createAbandonmentTracker(
  report: FieldReport,
  defer: (task: () => void) => void = queueMicrotask,
): AbandonmentTracker {
  const holders = new Set<HolderState>();
  return Object.freeze({
    holder(route: string): UnsentHolder {
      const state: HolderState = {
        route,
        stage: undefined,
        revision: undefined,
        attached: false,
        released: { kind: 'none' },
      };
      return Object.freeze({
        set(stage: AbandonStage | undefined, revision?: unknown) {
          state.stage = stage;
          state.revision = revision;
          // a release (or a report) holds until the screen changes: its stage or its draft
          if (state.released.kind === 'pending')
            state.released = { kind: 'bound', stage, revision };
          else if (
            state.released.kind === 'bound' &&
            (state.released.stage !== stage || state.released.revision !== revision)
          )
            state.released = { kind: 'none' };
        },
        release() {
          state.released = { kind: 'pending' };
        },
        attach() {
          state.attached = true;
          holders.add(state);
        },
        detach() {
          state.attached = false;
          defer(() => {
            if (!state.attached) holders.delete(state);
          });
        },
      });
    },
    depart() {
      let best: HolderState | undefined;
      let stage: AbandonStage | undefined;
      for (const state of holders) {
        const now = furthest(stage, held(state));
        if (now !== stage) {
          stage = now;
          best = state;
        }
      }
      for (const state of holders)
        state.released = { kind: 'bound', stage: state.stage, revision: state.revision };
      if (best === undefined || stage === undefined) return;
      try {
        report({ kind: 'funnel', name: 'workflow_abandoned', route: best.route, code: stage });
      } catch {
        // telemetry never breaks the page
      }
    },
  });
}

/** The window event that ends the page (reload, tab closed, another site). */
export interface DepartureTarget {
  addEventListener(type: 'pagehide', listener: () => void): void;
  removeEventListener(type: 'pagehide', listener: () => void): void;
}

/** `pagehide` is a departure (D-3). Returns the stop function. */
export function startDepartureWatch(
  target: DepartureTarget,
  tracker: AbandonmentTracker,
): () => void {
  const listener = (): void => {
    tracker.depart();
  };
  target.addEventListener('pagehide', listener);
  return () => {
    target.removeEventListener('pagehide', listener);
  };
}
