import { describe, expect, it } from 'vitest';

import { type ClientReport, createReporter } from '../reporting';
import {
  ABANDON_STAGES,
  type AbandonStage,
  createAbandonmentTracker,
  furthest,
  startDepartureWatch,
} from './abandonment';

/**
 * FIX-TECH-019 Part 2 (plan `docs/implementation/FIX-TECH-019-part2-plan.md` section 3): the tracker
 * behind every form screen's `holdsUnsent` signal. Reports go through the REAL strict reporter, so
 * what is counted here is what a sink would receive.
 */

const FINDINGS = '/jobs/[requestId]/findings';

function setup() {
  const seen: ClientReport[] = [];
  const reporter = createReporter((report) => seen.push(report));
  const tasks: (() => void)[] = [];
  const tracker = createAbandonmentTracker(
    (fields) => {
      reporter.report(fields);
    },
    (task) => tasks.push(task),
  );
  /** The end of the current task: the deferred drops run. */
  const endTask = (): void => {
    for (const task of tasks.splice(0)) task();
  };
  const abandoned = (): ClientReport[] => seen.filter((r) => r.name === 'workflow_abandoned');
  return { seen, tracker, endTask, abandoned };
}

describe('the stages (D-2)', () => {
  it('are closed and ordered; the furthest held is the one reported', () => {
    expect(ABANDON_STAGES).toEqual(['entry_unsent', 'photo_unsent', 'confirm_open']);
    expect(furthest()).toBeUndefined();
    expect(furthest(false, undefined)).toBeUndefined();
    expect(furthest('entry_unsent', 'confirm_open', 'photo_unsent')).toBe('confirm_open');
    expect(furthest('entry_unsent', false, 'photo_unsent')).toBe('photo_unsent');
  });
});

describe('the abandonment tracker', () => {
  it('reports nothing when nothing is held, whatever departs (T-AB-1)', () => {
    const { seen, tracker } = setup();
    tracker.depart(); // no holder at all
    const a = tracker.holder(FINDINGS);
    a.attach();
    a.set(undefined, {});
    tracker.depart();
    tracker.depart();
    expect(seen).toEqual([]);
  });

  it('reports one workflow_abandoned with only the route template and the stage on a departure while held, and nothing on the next departure (T-AB-2)', () => {
    const { seen, tracker, abandoned } = setup();
    const a = tracker.holder(FINDINGS);
    a.attach();
    a.set('entry_unsent', {});
    tracker.depart();
    expect(seen).toEqual([
      { kind: 'funnel', name: 'workflow_abandoned', route: FINDINGS, code: 'entry_unsent' },
    ]);
    tracker.depart();
    expect(abandoned()).toHaveLength(1);
  });

  it('reports the furthest stage of the holders, with the route of the screen that holds it (T-AB-3)', () => {
    const { tracker, abandoned } = setup();
    const a = tracker.holder(FINDINGS);
    const b = tracker.holder('/jobs/[requestId]/scope');
    a.attach();
    b.attach();
    a.set('entry_unsent', 1);
    b.set('confirm_open', 2);
    tracker.depart();
    expect(abandoned()).toEqual([
      {
        kind: 'funnel',
        name: 'workflow_abandoned',
        route: '/jobs/[requestId]/scope',
        code: 'confirm_open',
      },
    ]);
  });

  it('a screen that unmounted is still seen by a departure in the same task, and dropped after it (T-AB-4)', () => {
    const { tracker, endTask, abandoned } = setup();
    // route change: the old page unmounts and the route watcher runs in the same task
    const a = tracker.holder(FINDINGS);
    a.attach();
    a.set('entry_unsent', {});
    a.detach();
    tracker.depart();
    endTask();
    expect(abandoned()).toHaveLength(1);
    // an unmount without a route change (a person change, a sign-out, a form step closed)
    const b = tracker.holder('/jobs/[requestId]/visit-time');
    b.attach();
    b.set('entry_unsent', {});
    b.detach();
    endTask();
    tracker.depart();
    expect(abandoned()).toHaveLength(1);
  });

  it('a remount in the same task (development double effects) keeps the holder (T-AB-4b)', () => {
    const { tracker, endTask, abandoned } = setup();
    const a = tracker.holder(FINDINGS);
    a.attach();
    a.detach();
    a.attach();
    endTask();
    a.set('entry_unsent', {});
    tracker.depart();
    expect(abandoned()).toHaveLength(1);
  });

  it('after release() (Forget it) nothing is reported until the revision changes; a new edit re-arms (T-AB-5)', () => {
    const { tracker, abandoned } = setup();
    const a = tracker.holder(FINDINGS);
    a.attach();
    const typed = { text: 'typed' };
    a.set('entry_unsent', typed);
    // Forget it: the release and the words put back land in the same commit
    a.release();
    const putBack = { text: 'put back' };
    a.set('entry_unsent', putBack);
    tracker.depart();
    expect(abandoned()).toEqual([]);
    // the same commit again (another state changed): still released
    a.set('entry_unsent', putBack);
    tracker.depart();
    expect(abandoned()).toEqual([]);
    // the person edits: a new draft object
    a.set('entry_unsent', { text: 'put back, edited' });
    tracker.depart();
    expect(abandoned()).toHaveLength(1);
  });

  it('a release with no commit after it holds nothing (T-AB-5b)', () => {
    const { tracker, abandoned } = setup();
    const a = tracker.holder(FINDINGS);
    a.attach();
    a.set('confirm_open', 1);
    a.release();
    tracker.depart();
    expect(abandoned()).toEqual([]);
  });

  it('after a departure is reported, the same hold is not reported again; a change re-arms (T-AB-6)', () => {
    const { tracker, abandoned } = setup();
    const a = tracker.holder(FINDINGS);
    a.attach();
    const draft = {};
    a.set('entry_unsent', draft);
    tracker.depart(); // pagehide, then the page comes back from the back-forward cache
    a.set('entry_unsent', draft);
    tracker.depart();
    expect(abandoned()).toHaveLength(1);
    a.set('entry_unsent', {});
    tracker.depart();
    expect(abandoned()).toHaveLength(2);
  });

  it('a screen without a revision re-arms when its stage changes: a confirmation closed and opened again after a report is reported again (browser finding, T-AB-6b)', () => {
    const { tracker, abandoned } = setup();
    const a = tracker.holder('/jobs/[requestId]/complete');
    a.attach();
    a.set('confirm_open');
    tracker.depart(); // pagehide, page restored
    a.set('confirm_open');
    tracker.depart();
    expect(abandoned()).toHaveLength(1);
    a.set(undefined); // "Not now"
    a.set('confirm_open'); // opened again
    tracker.depart();
    expect(abandoned()).toHaveLength(2);
  });

  it('a reporting fault never reaches the page', () => {
    const tracker = createAbandonmentTracker(() => {
      throw new Error('sink');
    });
    const a = tracker.holder(FINDINGS);
    a.attach();
    a.set('entry_unsent', {});
    expect(() => {
      tracker.depart();
    }).not.toThrow();
  });

  it('every stage passes the strict reporter, on the route template only (T-AB-7)', () => {
    for (const stage of ABANDON_STAGES) {
      const { tracker, abandoned } = setup();
      const a = tracker.holder(FINDINGS);
      a.attach();
      a.set(stage satisfies AbandonStage, {});
      tracker.depart();
      expect(abandoned().map((r) => r.code)).toEqual([stage]);
    }
  });
});

describe('the pagehide watch (D-3)', () => {
  it('departs on pagehide and stops listening when stopped', () => {
    const listeners = new Set<() => void>();
    const target = {
      addEventListener: (_type: 'pagehide', listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: 'pagehide', listener: () => void) => listeners.delete(listener),
    };
    const { tracker, abandoned } = setup();
    const stop = startDepartureWatch(target, tracker);
    const a = tracker.holder(FINDINGS);
    a.attach();
    a.set('photo_unsent', 1);
    for (const listener of listeners) listener();
    expect(abandoned().map((r) => r.code)).toEqual(['photo_unsent']);
    stop();
    expect(listeners.size).toBe(0);
  });
});
