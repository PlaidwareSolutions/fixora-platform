import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { EXPERIMENT_TRANSITIONS, PROJECTION_TRANSITIONS } from './transitions.js';

/**
 * The transition tables in the plan match the code (a test reads both), as FIX-ENG-003, FIX-ECO-003
 * and FIX-GROW-003. The plan is outside this package, so `turbo.json` lists it as an input of this
 * package's test task: a change to the plan re-runs the test instead of replaying it from the cache.
 */
const PLAN = new URL('../../../../../docs/implementation/FIX-INT-003-plan.md', import.meta.url);

function planRows(heading: string, next: string): string[] {
  const text = readFileSync(PLAN, 'utf8');
  const start = text.indexOf(heading);
  const end = text.indexOf(next, start);
  expect(start, heading).toBeGreaterThan(-1);
  expect(end, next).toBeGreaterThan(start);
  const rows: string[] = [];
  for (const line of text.slice(start, end).split('\n')) {
    if (!line.startsWith('| `')) continue;
    const cells = line.split('|').map((c) => c.trim());
    const token = (cell: string | undefined): string =>
      /`([A-Za-z_]+)`/.exec(cell ?? '')?.[1] ?? '';
    rows.push([token(cells[1]), token(cells[2]), token(cells[3])].join('|'));
  }
  return rows;
}

describe('the plan tables and the code', () => {
  test.each([
    ['### Projection', '### Experiment', PROJECTION_TRANSITIONS],
    ['### Experiment', '## 4.', EXPERIMENT_TRANSITIONS],
  ] as const)('%s: the rows are the same, each once', (heading, next, table) => {
    const plan = planRows(heading, next);
    const code = table.map((t) => `${t.from}|${t.operation}|${t.to}`);
    expect(new Set(plan).size).toBe(plan.length);
    expect([...plan].sort()).toEqual([...code].sort());
  });

  test('the tables hold the planned number of rows, independent of the plan file', () => {
    expect(PROJECTION_TRANSITIONS).toHaveLength(4);
    expect(EXPERIMENT_TRANSITIONS).toHaveLength(3);
  });
});
