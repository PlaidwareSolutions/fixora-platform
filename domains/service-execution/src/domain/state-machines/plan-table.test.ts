import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import {
  EVIDENCE_TRANSITIONS,
  SCOPE_CHANGE_TRANSITIONS,
  WORK_ORDER_TRANSITIONS,
} from './transitions.js';

/**
 * The transition tables in the plan match the code (a test reads both), as FIX-FUL-003 and
 * FIX-SUP-003. The plan is outside this package, so `turbo.json` lists it as an input of this
 * package's test task: a change to the plan re-runs the test instead of replaying it from the cache.
 */
const PLAN = new URL('../../../../../docs/implementation/FIX-SVC-003-plan.md', import.meta.url);
/** FIX-SVC-002 adds the supersession rows of OD-SVC-003-01 option N in its own record (D-3). */
const SVC_002_PLAN = new URL(
  '../../../../../docs/implementation/FIX-SVC-002-plan.md',
  import.meta.url,
);

function planRows(heading: string, next: string, plan: URL = PLAN): string[] {
  const text = readFileSync(plan, 'utf8');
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
  test('### WorkOrder (FIX-SVC-003) and ### WorkOrder supersession (FIX-SVC-002): the rows are the same, each once', () => {
    const plan = [
      ...planRows('### WorkOrder', '### ScopeChange'),
      ...planRows('### WorkOrder supersession', '## 11.', SVC_002_PLAN),
    ];
    const code = WORK_ORDER_TRANSITIONS.map((t) => `${t.from}|${t.operation}|${t.to}`);
    expect(new Set(plan).size).toBe(plan.length);
    expect([...plan].sort()).toEqual([...code].sort());
  });

  test.each([
    ['### ScopeChange', '### CompletionEvidence', SCOPE_CHANGE_TRANSITIONS],
    ['### CompletionEvidence', '## 4.', EVIDENCE_TRANSITIONS],
  ] as const)('%s: the rows are the same, each once', (heading, next, table) => {
    const plan = planRows(heading, next);
    const code = table.map((t) => `${t.from}|${t.operation}|${t.to}`);
    expect(new Set(plan).size).toBe(plan.length);
    expect([...plan].sort()).toEqual([...code].sort());
  });

  test('the tables hold the planned number of rows, independent of the plan file', () => {
    expect(WORK_ORDER_TRANSITIONS).toHaveLength(23);
    expect(SCOPE_CHANGE_TRANSITIONS).toHaveLength(2);
    expect(EVIDENCE_TRANSITIONS).toHaveLength(2);
  });
});
