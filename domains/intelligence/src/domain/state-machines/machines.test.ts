import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  EXPERIMENT_STATES,
  PROJECTION_STATES,
  type ExperimentState,
  type ProjectionState,
} from '../value-objects/vocabulary.js';
import { completeExperiment, pauseExperiment, startExperiment } from './experiment-operations.js';
import { HEAD, experiment, projection } from './fixtures.test-support.js';
import {
  completeBuild,
  completeRebuild,
  markStale,
  startRebuild,
} from './projection-operations.js';
import {
  amendedSpecificationEdges,
  amendmentEdges,
  specificationDrawing,
} from './spec-states.test-support.js';
import {
  EXPERIMENT_MACHINE,
  EXPERIMENT_OPERATIONS,
  type ExperimentOperation,
  MACHINES,
  type MachineDefinition,
  PROJECTION_MACHINE,
  PROJECTION_OPERATIONS,
  type ProjectionOperation,
  isLegalMove,
} from './transitions.js';

/**
 * The mechanical guards of FIX-INT-003 (plan section 6; AC-1). Derived from specification section 5
 * and its dated amendment, not from a list in this file:
 *  - each table's (from, to) pairs EQUAL section 5's unambiguous arrows plus the amendment's, and the
 *    amendment resolves the ambiguous projection branch explicitly;
 *  - every (state, operation) pair is driven through the REAL operation with inputs that satisfy
 *    every other rule, so a refusal can only be the table's (or, for the one gated edge, the
 *    OD-W9-11 gate's);
 *  - every (from, to) state pair is legal exactly when the parsed specification draws it;
 *  - the `Forecast` drawing exists and no machine is built for it (OD-W9-16 A).
 */

interface Moved {
  change: { state: string; expectedState: string; expectedVersion: number };
  transition: { from: string; to: string; versionRead: number };
}

const PROJECTION_RUN: Record<ProjectionOperation, (state: ProjectionState) => Moved> = {
  completeBuild: (s) => completeBuild(projection(s), HEAD),
  markStale: (s) => markStale(projection(s)),
  startRebuild: (s) => startRebuild(projection(s)),
  completeRebuild: (s) => completeRebuild(projection(s), HEAD),
};

const EXPERIMENT_RUN: Record<ExperimentOperation, (state: ExperimentState) => Moved> = {
  startExperiment: (s) => startExperiment(experiment(s)),
  pauseExperiment: (s) => pauseExperiment(experiment(s)),
  completeExperiment: (s) => completeExperiment(experiment(s)),
};

function refusalOf(run: () => unknown): AppError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('expected a refusal');
}

describe('section 5 as drawn, and the amendment of 2026-12-01', () => {
  test('the projection drawing: three sure arrows; the indented branch is read two ways (column, syntax)', () => {
    const drawn = specificationDrawing('Projection');
    expect([...drawn.edges].sort()).toEqual(
      ['PENDING>CURRENT', 'STALE>REBUILDING', 'REBUILDING>CURRENT'].sort(),
    );
    expect(drawn.ambiguous).toEqual([{ candidates: ['PENDING', 'CURRENT'], to: 'STALE' }]);
  });

  test('the experiment drawing: a chain of three sure arrows', () => {
    const drawn = specificationDrawing('Experiment');
    expect([...drawn.edges].sort()).toEqual(
      ['DRAFT>RUNNING', 'RUNNING>PAUSED', 'PAUSED>COMPLETED'].sort(),
    );
    expect(drawn.ambiguous).toEqual([]);
  });

  test('the amendment adds exactly CURRENT -> STALE (decision D-3) and nothing to the experiment', () => {
    expect(amendmentEdges('Projection')).toEqual(['CURRENT>STALE']);
    expect(amendmentEdges('Experiment')).toEqual([]);
    expect(amendmentEdges('Forecast')).toEqual([]);
  });

  test('the amendment resolves the ambiguous target by the syntax reading: STALE from CURRENT, not PENDING', () => {
    const amended = amendedSpecificationEdges('Projection');
    const [branch] = specificationDrawing('Projection').ambiguous;
    expect(branch?.candidates.filter((c) => amended.includes(`${c}>${branch.to}`))).toEqual([
      'CURRENT',
    ]);
    expect(amended).not.toContain('PENDING>STALE');
  });

  test('OD-W9-16 A: the Forecast machine is drawn and not built', () => {
    expect(specificationDrawing('Forecast').edges.length).toBeGreaterThan(0);
    expect(MACHINES.map((m) => m.aggregate)).toEqual(['EventProjection', 'Experiment']);
    const states = new Set(MACHINES.flatMap((m) => m.states as readonly string[]));
    for (const forecastState of ['GENERATED', 'ACTIVE', 'SUPERSEDED']) {
      expect(states.has(forecastState), forecastState).toBe(false);
    }
  });
});

describe.each([
  ['Projection', PROJECTION_MACHINE],
  ['Experiment', EXPERIMENT_MACHINE],
] as const)('the %s machine is exactly section 5 as amended', (name, machine) => {
  const edges = amendedSpecificationEdges(name);

  test('the table moves along exactly the amended arrows, one row per (from, operation)', () => {
    const table = (machine as MachineDefinition<string, string>).transitions;
    const pairs = table.map((t) => `${t.from}>${t.to}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    expect([...pairs].sort()).toEqual([...edges].sort());
    const keys = table.map((t) => `${t.from}|${t.operation}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('the states are the specification states and the vocabulary', () => {
    const states = new Set(edges.flatMap((e) => e.split('>')));
    expect([...machine.states].sort()).toEqual([...states].sort());
  });

  test('nothing leaves a terminal state; nothing enters the initial state; the terminal set is exact', () => {
    for (const terminal of machine.terminal as readonly string[]) {
      expect(edges.filter((e) => e.startsWith(`${terminal}>`))).toEqual([]);
    }
    expect(edges.filter((e) => e.endsWith(`>${machine.initial}`))).toEqual([]);
    const leaving = new Set(edges.map((e) => e.split('>')[0]));
    expect([...machine.terminal].sort()).toEqual(
      (machine.states as readonly string[]).filter((s) => !leaving.has(s)).sort(),
    );
  });

  test('every state is reachable from the initial state', () => {
    const reached = new Set<string>([machine.initial]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const e of edges) {
        const [from, to] = e.split('>') as [string, string];
        if (reached.has(from) && !reached.has(to)) {
          reached.add(to);
          grew = true;
        }
      }
    }
    expect([...reached].sort()).toEqual([...machine.states].sort());
  });

  test('a definition holds no threshold, target or band (no number at all)', () => {
    const numbers: unknown[] = [];
    const visit = (node: unknown): void => {
      if (typeof node === 'number') numbers.push(node);
      else if (typeof node === 'object' && node !== null) Object.values(node).forEach(visit);
    };
    visit(machine);
    expect(numbers).toEqual([]);
  });
});

describe('every (state, operation) pair through the real operation', () => {
  const projectionCases = PROJECTION_STATES.flatMap((s) =>
    PROJECTION_OPERATIONS.map((o) => [s, o] as const),
  );
  test.each(projectionCases)('EventProjection %s . %s', (state, operation) => {
    const row = PROJECTION_MACHINE.transitions.find(
      (t) => t.from === state && t.operation === operation,
    );
    const go = () => PROJECTION_RUN[operation](state);
    if (row === undefined) {
      const refused = refusalOf(go);
      expect(refused.code).toBe('INTELLIGENCE_INVALID_STATE_TRANSITION');
      expect(refused.details).toEqual({ aggregate: 'EventProjection', from: state, operation });
    } else {
      const result = go();
      expect(result.change).toEqual({
        id: projection(state).id,
        expectedVersion: 3,
        expectedState: state,
        state: row.to,
      });
      expect(result.transition).toMatchObject({ from: state, to: row.to, versionRead: 3 });
    }
  });

  const experimentCases = EXPERIMENT_STATES.flatMap((s) =>
    EXPERIMENT_OPERATIONS.map((o) => [s, o] as const),
  );
  test.each(experimentCases)('Experiment %s . %s', (state, operation) => {
    const row = EXPERIMENT_MACHINE.transitions.find(
      (t) => t.from === state && t.operation === operation,
    );
    const go = () => EXPERIMENT_RUN[operation](state);
    if (row === undefined) {
      const refused = refusalOf(go);
      expect(refused.code).toBe('INTELLIGENCE_INVALID_STATE_TRANSITION');
      expect(refused.details).toEqual({ aggregate: 'Experiment', from: state, operation });
    } else if (row.to === 'RUNNING') {
      // OD-W9-11 A: the row exists, and its operation refuses every experiment on real people
      expect(refusalOf(go).code).toBe('INTELLIGENCE_EXPERIMENT_GATED');
    } else {
      const result = go();
      expect(result.change).toMatchObject({ expectedState: state, state: row.to });
      expect(result.transition).toMatchObject({ from: state, to: row.to, versionRead: 4 });
    }
  });

  test('the case lists are complete (non-vacuity)', () => {
    expect(projectionCases).toHaveLength(4 * 4);
    expect(experimentCases).toHaveLength(4 * 3);
  });
});

describe('every (from, to) state pair is legal exactly when the amended specification draws it', () => {
  // independent of the table: the expectation comes from the parsed specification text
  test.each([
    ['Projection', PROJECTION_MACHINE],
    ['Experiment', EXPERIMENT_MACHINE],
  ] as const)('%s', (name, machine) => {
    const m = machine as MachineDefinition<string, string>;
    const drawn = new Set(amendedSpecificationEdges(name));
    for (const from of m.states) {
      for (const to of m.states) {
        expect(isLegalMove(m, from, to), `${from}>${to}`).toBe(drawn.has(`${from}>${to}`));
      }
    }
    expect(isLegalMove(PROJECTION_MACHINE, 'PENDING', 'STALE')).toBe(false);
    expect(isLegalMove(EXPERIMENT_MACHINE, 'PAUSED', 'RUNNING')).toBe(false);
    expect(isLegalMove(EXPERIMENT_MACHINE, 'RUNNING', 'COMPLETED')).toBe(false);
  });
});
