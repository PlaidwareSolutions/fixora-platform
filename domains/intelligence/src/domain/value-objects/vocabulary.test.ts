import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  CLEARABLE_PROJECTION_STATE,
  EVALUATION_STAGES,
  EXPERIMENT_STATES,
  GATED_EXPERIMENT_STATES,
  METRIC_VALUE_KINDS,
  OPERATION_AGGREGATES,
  PROJECTION_STATES,
  isExperimentState,
  isProjectionState,
} from './vocabulary.js';

/**
 * FIX-INT-001 decisions D-5, D-7, D-9, D-11, D-13: the vocabularies equal their sources. The state
 * sets are parsed from Intelligence specification section 5, the gated state from the OD-W9-11
 * placeholder in the Wave 9 register and the evaluation stages from the Day-4 evaluation loop
 * (section 19.1), so a value added on one side only fails here.
 */
const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const spec = read('../../../../../docs/04-domains/12-intelligence.md');
const register = read('../../../../../docs/execution/wave-9/founder-decisions-needed.md');
const day4 = read('../../../../../docs/02-architecture/day4-target-architecture.md');

const section = (text: string, heading: string, level: string): string => {
  const start = text.indexOf(`\n${level} ${heading}`);
  const end = text.indexOf(`\n${level} `, start + 1);
  return text.slice(start, end);
};
const block = /```text\n([\s\S]*?)```/.exec(section(spec, '5. State Machines', '#'))?.[1] ?? '';
/** The lines of one machine of the block. */
const part = (name: string): string => {
  const start = block.indexOf(`${name}:`);
  const end = block.indexOf('\n\n', start);
  return block.slice(start, end === -1 ? undefined : end);
};
const tokens = (text: string): string[] => [
  ...new Set([...text.matchAll(/\b[A-Z][A-Z_]{2,}\b/g)].map((m) => m[0])),
];

describe('FIX-INT-001: the closed vocabularies', () => {
  test('the projection states are exactly those of specification section 5', () => {
    expect(part('Projection')).toContain('PENDING');
    expect([...PROJECTION_STATES].sort()).toEqual(tokens(part('Projection')).sort());
    expect(CLEARABLE_PROJECTION_STATE).toBe('REBUILDING');
  });

  test('the experiment states are exactly those of specification section 5', () => {
    expect([...EXPERIMENT_STATES].sort()).toEqual(tokens(part('Experiment')).sort());
    for (const refused of ['CANCELLED', 'SCHEDULED', 'LIVE']) {
      expect(isExperimentState(refused), refused).toBe(false);
    }
    // forecasts are not built (OD-W9-16 A): no forecast state is a projection state either
    for (const forecast of tokens(part('Forecast'))) {
      expect(isProjectionState(forecast), forecast).toBe(false);
    }
  });

  test('the gated experiment state is the one the OD-W9-11 placeholder names', () => {
    const placeholder =
      /### OD-W9-11[\s\S]*?\*\*Placeholder until decided \(fails closed\)\.\*\* No experiment can reach `([A-Z]+)`/.exec(
        register,
      )?.[1] ?? 'missing';
    expect([...GATED_EXPERIMENT_STATES]).toEqual([placeholder]);
  });

  test('the evaluation stages are the first four steps of the Day-4 evaluation loop, in order', () => {
    const loop =
      /```text\n([\s\S]*?)```/.exec(section(day4, '19.1 Evaluation loop', '##'))?.[1] ?? '';
    const steps = loop
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^[A-Z][A-Za-z /]+$/.test(line))
      .map((line) => line.toUpperCase().replaceAll(' ', '_'));
    expect(steps.slice(0, 4)).toEqual([...EVALUATION_STAGES]);
    expect([...EVALUATION_STAGES]).toEqual([
      'AI_PREDICTION',
      'HUMAN_REVIEW',
      'TECHNICIAN_CONFIRMATION',
      'FINAL_OUTCOME',
    ]);
  });

  test('the metric value kinds and operation aggregates are the plan lists', () => {
    expect([...METRIC_VALUE_KINDS]).toEqual(['COUNT', 'RATIO']);
    expect([...OPERATION_AGGREGATES]).toEqual([
      'EventProjection',
      'MetricDefinition',
      'MetricValue',
      'Experiment',
      'ModelEvaluation',
    ]);
  });
});
