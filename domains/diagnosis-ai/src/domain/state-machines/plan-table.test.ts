import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { CASE_TRANSITIONS } from './transitions.js';

/** AC-7: the transition table in the plan matches the code (a test reads both). */
const PLAN = new URL('../../../../../docs/implementation/FIX-DIAG-003-plan.md', import.meta.url);
/** The two rows FIX-DIAG-005 adds (amendments A-12 and A-13) are listed in its own plan. */
const PLAN_SAFETY = new URL(
  '../../../../../docs/implementation/FIX-DIAG-005-plan.md',
  import.meta.url,
);

/** The row FIX-DIAG-007 adds (amendment A-20) is listed in its own plan. */
const PLAN_REVIEWER = new URL(
  '../../../../../docs/implementation/FIX-DIAG-007-plan.md',
  import.meta.url,
);

/** The row amendment A-57 adds is listed in its own plan. */
const PLAN_INDEPENDENCE = new URL(
  '../../../../../docs/implementation/reviewer-independence-plan.md',
  import.meta.url,
);

/** The row G-HO-004-1 adds is listed in its own plan. */
const PLAN_ANSWERS = new URL(
  '../../../../../docs/implementation/G-HO-004-1-plan.md',
  import.meta.url,
);

function planRows(plan: URL, heading: string): string[] {
  const text = readFileSync(plan, 'utf8');
  const start = text.indexOf(heading);
  const end = text.indexOf('\n## 3.', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const rows: string[] = [];
  for (const line of text.slice(start, end).split('\n')) {
    if (!line.startsWith('| `')) continue;
    const cells = line.split('|').map((c) => c.trim());
    const tokens = (cell: string | undefined): string[] =>
      [...(cell ?? '').matchAll(/`([A-Za-z_]+)`/g)].map((m) => m[1] ?? '');
    const from = tokens(cells[1]);
    const operation = tokens(cells[2]);
    const to = tokens(cells[3]);
    expect(from.length, line).toBe(1);
    expect(operation.length, line).toBe(1);
    expect(to.length, line).toBe(1);
    rows.push([from[0], operation[0], to[0]].join('|'));
  }
  return rows;
}

describe('the plan tables and the code (AC-7)', () => {
  test('the same (from, operation, to) rows, each once', () => {
    const plan = [
      ...planRows(PLAN, '## 2. Transition table'),
      ...planRows(PLAN_SAFETY, '## 2. State machine: rows added'),
      ...planRows(PLAN_REVIEWER, '## 2. State machine: rows added'),
      ...planRows(PLAN_INDEPENDENCE, '## 2. State machine: rows added'),
      ...planRows(PLAN_ANSWERS, '## 2. State machine: rows added'),
    ];
    const code = CASE_TRANSITIONS.map((t) => `${t.from}|${t.operation}|${t.to}`);
    expect(new Set(plan).size).toBe(plan.length);
    expect([...plan].sort()).toEqual([...code].sort());
  });
});
