import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { variantFor } from './assignment.js';
import { isMintedChange } from './changes.js';
import {
  assignmentFor,
  completeExperiment,
  pauseExperiment,
  startExperiment,
} from './experiment-operations.js';
import { IDS, VARIANTS, experiment } from './fixtures.test-support.js';

/**
 * The `Experiment` operations (FIX-INT-003 decisions D-4, D-5, D-9): OD-W9-11 A refuses `RUNNING`
 * for every experiment on real people with the schema's own code; the drawn chain only; the
 * assignment rule of invariant 4 with the variant list as an input (G-INT-001-2).
 */

function refusal(run: () => unknown): { code: string; details: unknown } {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return { code: (error as AppError).code, details: (error as AppError).details };
  }
  throw new Error('expected a refusal');
}

describe('OD-W9-11 A: no experiment on real people runs', () => {
  test('startExperiment refuses a DRAFT experiment with INTELLIGENCE_EXPERIMENT_GATED and mints nothing', () => {
    expect(refusal(() => startExperiment(experiment('DRAFT')))).toEqual({
      code: 'INTELLIGENCE_EXPERIMENT_GATED',
      details: undefined,
    });
  });

  test('whatever the experiment: every key and version is refused', () => {
    for (const overrides of [
      { experimentKey: 'CHECKOUT_COPY', experimentVersion: 1 },
      { experimentKey: 'SYNTHETIC_ONLY', experimentVersion: 9 },
    ]) {
      expect(refusal(() => startExperiment(experiment('DRAFT', overrides))).code).toBe(
        'INTELLIGENCE_EXPERIMENT_GATED',
      );
    }
  });
});

describe('the drawn chain: pause, then complete', () => {
  test('pauseExperiment and completeExperiment move and mint under the version and state read', () => {
    const paused = pauseExperiment(experiment('RUNNING'));
    const completed = completeExperiment(experiment('PAUSED'));
    for (const [move, from, to] of [
      [paused, 'RUNNING', 'PAUSED'],
      [completed, 'PAUSED', 'COMPLETED'],
    ] as const) {
      expect(isMintedChange(move.change)).toBe(true);
      expect(move.change).toEqual({
        id: IDS.experiment,
        expectedVersion: 4,
        expectedState: from,
        state: to,
      });
      expect(move.transition).toMatchObject({ aggregate: 'Experiment', from, to, versionRead: 4 });
    }
  });

  test('G-INT-003-1: no resume, no completion straight from RUNNING, no ending a draft', () => {
    expect(refusal(() => startExperiment(experiment('PAUSED'))).code).toBe(
      'INTELLIGENCE_INVALID_STATE_TRANSITION',
    );
    expect(refusal(() => completeExperiment(experiment('RUNNING'))).code).toBe(
      'INTELLIGENCE_INVALID_STATE_TRANSITION',
    );
    expect(refusal(() => completeExperiment(experiment('DRAFT'))).code).toBe(
      'INTELLIGENCE_INVALID_STATE_TRANSITION',
    );
  });
});

describe('invariant 4: assignmentFor', () => {
  test('a running experiment assigns the deterministic variant of the subject and version', () => {
    const decision = assignmentFor(experiment('RUNNING'), IDS.subject, VARIANTS);
    expect(decision).toEqual({
      experimentId: IDS.experiment,
      subjectUserId: IDS.subject,
      variantCode: variantFor('BOOKING_FLOW', 2, IDS.subject, VARIANTS),
    });
    expect(Object.isFrozen(decision)).toBe(true);
    expect(assignmentFor(experiment('RUNNING'), IDS.subject, VARIANTS)).toEqual(decision);
  });

  test('an experiment that is not RUNNING assigns nobody (so nobody under OD-W9-11 A)', () => {
    for (const state of ['DRAFT', 'PAUSED', 'COMPLETED'] as const) {
      expect(refusal(() => assignmentFor(experiment(state), IDS.subject, VARIANTS)).code).toBe(
        'INTELLIGENCE_EXPERIMENT_NOT_RUNNING',
      );
    }
  });

  test('G-INT-001-2: no variant list is no assignment; no default split exists', () => {
    expect(refusal(() => assignmentFor(experiment('RUNNING'), IDS.subject, undefined))).toEqual({
      code: 'INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED',
      details: { reason: 'ABSENT' },
    });
    for (const variants of [
      null,
      [],
      [{ code: 'CONTROL', weight: 0 }],
      [{ code: 'CONTROL', weight: -1 }],
      [{ code: 'CONTROL', weight: 0.5 }],
      [{ code: 'control', weight: 1 }],
      [{ code: 'CONTROL' }],
      [{ code: 'CONTROL', weight: 1, share: 1 }],
      [
        { code: 'CONTROL', weight: 1 },
        { code: 'CONTROL', weight: 1 },
      ],
      [
        { code: 'CONTROL', weight: Number.MAX_SAFE_INTEGER },
        { code: 'OTHER', weight: 2 },
      ],
      'CONTROL,TREATMENT',
    ]) {
      expect(
        refusal(() => assignmentFor(experiment('RUNNING'), IDS.subject, variants as never)),
        JSON.stringify(variants),
      ).toEqual({
        code: 'INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED',
        details: { reason: 'MALFORMED' },
      });
    }
  });

  test('a malformed subject is the caller TypeError', () => {
    expect(() => assignmentFor(experiment('RUNNING'), 'someone', VARIANTS)).toThrow(TypeError);
  });
});
