import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type ClientReport, createReporter } from '../reporting';
import {
  type AbandonStage,
  type AbandonmentTracker,
  createAbandonmentTracker,
} from './abandonment';

/**
 * FIX-TECH-019 Part 2, review fix round minors 1 and 2: the HOOK itself, not only the tracker. The
 * component tests render to static markup (no DOM, no effects), so this file runs `useHoldsUnsent`
 * through a minimal hook harness: React's `useContext`, `useState` and `useEffect` are replaced by a
 * component instance that keeps its state across renders, runs every effect after each render (an
 * effect without dependencies every time; one with dependencies when they change) and runs the
 * cleanups at unmount, as React does after a commit.
 */

interface Instance {
  states: unknown[];
  effects: { deps: readonly unknown[] | undefined; cleanup: (() => void) | undefined }[];
  pending: (() => void)[];
  cursor: number;
  effectCursor: number;
}
const harness: { current: Instance | undefined; services: unknown } = {
  current: undefined,
  services: null,
};
const changed = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean => {
  if (a === undefined || b === undefined) return true;
  return a.length !== b.length || a.some((v, i) => v !== b[i]);
};

vi.mock('react', () => ({
  useContext: () => harness.services,
  useState: <T>(initial: T | (() => T)) => {
    const instance = harness.current;
    if (instance === undefined) throw new Error('no instance');
    const index = instance.cursor++;
    if (index >= instance.states.length) {
      instance.states.push(typeof initial === 'function' ? (initial as () => T)() : initial);
    }
    return [instance.states[index] as T, () => undefined];
  },
  useEffect: (effect: () => (() => void) | undefined, deps?: readonly unknown[]) => {
    const instance = harness.current;
    if (instance === undefined) throw new Error('no instance');
    const index = instance.effectCursor++;
    const slot = instance.effects[index];
    if (slot !== undefined && !changed(slot.deps, deps)) return;
    instance.pending.push(() => {
      slot?.cleanup?.();
      instance.effects[index] = { deps, cleanup: effect() ?? undefined };
    });
  },
}));
vi.mock('../app-context', () => ({ AppContext: {} }));

const { useHoldsUnsent } = await import('./use-holds-unsent');

const FINDINGS = '/jobs/[requestId]/findings';

/** One mounted screen: `render` is one render and its commit; `unmount` runs every cleanup. */
function mount(route: string) {
  const instance: Instance = { states: [], effects: [], pending: [], cursor: 0, effectCursor: 0 };
  let signal: ReturnType<typeof useHoldsUnsent> | undefined;
  return {
    render(stage: AbandonStage | undefined, revision?: unknown) {
      harness.current = instance;
      instance.cursor = 0;
      instance.effectCursor = 0;
      // the harness is the component: one call of the hook is one render of it
      // eslint-disable-next-line react-hooks/rules-of-hooks -- a hook harness, not a component
      signal = useHoldsUnsent(route, stage, revision);
      harness.current = undefined;
      for (const run of instance.pending.splice(0)) run();
      return signal;
    },
    unmount() {
      for (const effect of instance.effects) effect.cleanup?.();
    },
  };
}

let seen: ClientReport[];
let tasks: (() => void)[];
let tracker: AbandonmentTracker;
const endTask = (): void => {
  for (const task of tasks.splice(0)) task();
};
const abandoned = (): ClientReport[] => seen.filter((r) => r.name === 'workflow_abandoned');

beforeEach(() => {
  seen = [];
  tasks = [];
  const reporter = createReporter((report) => seen.push(report));
  tracker = createAbandonmentTracker(
    (fields) => {
      reporter.report(fields);
    },
    (task) => tasks.push(task),
  );
  harness.services = { abandonment: tracker };
});

describe('useHoldsUnsent through a hook harness (review fix round)', () => {
  it('passes the stage and the revision to its holder on every commit: Forget it then the words put back report nothing; a new edit re-arms (minor 1, T-HU-1)', () => {
    const screen = mount(FINDINGS);
    const typed = { text: 'typed' };
    screen.render('entry_unsent', typed);
    // "Forget it": release, and the same commit puts the sent words back (a new draft object)
    const signal = screen.render('entry_unsent', typed);
    signal.release();
    screen.render('entry_unsent', { text: 'put back' });
    tracker.depart();
    expect(abandoned()).toEqual([]);
    // the person edits the words that came back: a new draft object, held again
    screen.render('entry_unsent', { text: 'put back, edited' });
    tracker.depart();
    expect(abandoned()).toEqual([
      { kind: 'funnel', name: 'workflow_abandoned', route: FINDINGS, code: 'entry_unsent' },
    ]);
  });

  it('a screen with nothing held reports nothing on a route change (T-HU-2)', () => {
    const screen = mount(FINDINGS);
    screen.render(undefined, {});
    screen.unmount();
    tracker.depart();
    endTask();
    expect(seen).toEqual([]);
  });

  it('a route change in the same task as the unmount reports the held stage once (T-HU-3)', () => {
    const screen = mount('/jobs/[requestId]/scope');
    screen.render('confirm_open', {});
    screen.unmount();
    tracker.depart();
    endTask();
    tracker.depart();
    expect(abandoned().map((r) => [r.route, r.code])).toEqual([
      ['/jobs/[requestId]/scope', 'confirm_open'],
    ]);
  });

  it('a person change (the screen remounted under a new key) or a sign-out (unmounted) drops the hold: a later route change reports nothing (minor 2, T-HU-4)', () => {
    // person change: Protected re-keys the screen; the old one unmounts, a fresh one mounts empty
    const before = mount(FINDINGS);
    before.render('entry_unsent', { text: 'person A' });
    before.unmount();
    const after = mount(FINDINGS);
    after.render(undefined, {});
    endTask(); // the commit's task ends before any route change
    tracker.depart();
    expect(abandoned()).toEqual([]);
    // sign-out: the screen unmounts and nothing mounts; the redirect is a later route change
    const signedIn = mount('/jobs/[requestId]/parts');
    signedIn.render('entry_unsent', { description: 'x' });
    signedIn.unmount();
    endTask();
    tracker.depart();
    expect(abandoned()).toEqual([]);
  });
});
