import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import {
  amendmentCommands,
  movedAmendments,
  section7Commands,
} from './spec-states.test-support.js';
import {
  PAYMENT_ENTRY_POINTS,
  PAYMENT_TRANSITIONS,
  PAYOUT_ENTRY_POINTS,
  PAYOUT_TRANSITIONS,
} from './transitions.js';

/**
 * The transition tables and entry points in the plan match the code (a test reads both), as
 * FIX-SVC-003 and FIX-FUL-003. The plan is outside this package, so `turbo.json` lists it as an input
 * of this package's test task (decision D-20).
 */
const PLAN = new URL('../../../../../docs/implementation/FIX-COM-003-plan.md', import.meta.url);

interface PlanRow {
  readonly key: string;
  readonly operation: string;
  readonly entryPoints: readonly string[];
}

function planRows(heading: string, next: string): PlanRow[] {
  const text = readFileSync(PLAN, 'utf8');
  const start = text.indexOf(heading);
  const end = text.indexOf(next, start);
  expect(start, heading).toBeGreaterThan(-1);
  expect(end, next).toBeGreaterThan(start);
  const rows: PlanRow[] = [];
  for (const line of text.slice(start, end).split('\n')) {
    if (!line.startsWith('| `')) continue;
    const cells = line.split('|').map((c) => c.trim());
    const token = (cell: string | undefined): string =>
      /`([A-Za-z_]+)`/.exec(cell ?? '')?.[1] ?? '';
    const operation = token(cells[2]);
    rows.push({
      key: [token(cells[1]), operation, token(cells[3])].join('|'),
      operation,
      entryPoints: [...(cells[4] ?? '').matchAll(/`([A-Za-z]+)`/g)].map((m) => m[1] ?? ''),
    });
  }
  return rows;
}

describe('the plan tables and the code', () => {
  test.each([
    ['### Payment', '### Payout', PAYMENT_TRANSITIONS, PAYMENT_ENTRY_POINTS],
    ['### Payout', '## 4.', PAYOUT_TRANSITIONS, PAYOUT_ENTRY_POINTS],
  ] as const)(
    '%s: the rows and their entry points are the same, each row once',
    (heading, next, table, entries) => {
      const plan = planRows(heading, next);
      const code = table.map((t) => `${t.from}|${t.operation}|${t.to}`);
      const keys = plan.map((r) => r.key);
      expect(new Set(keys).size).toBe(keys.length);
      expect([...keys].sort()).toEqual([...code].sort());
      const points = entries as Readonly<Record<string, readonly string[]>>;
      for (const row of plan)
        expect(row.entryPoints, row.key).toEqual([...(points[row.operation] ?? [])]);
    },
  );

  test('every entry point is a section 7 command of the specification', () => {
    expect(section7Commands()).toHaveLength(15);
    // with the commands the dated amendments add (RetryFailedPayout, owner decision 2026-12-02)
    const commands = [...section7Commands(), ...amendmentCommands()];
    expect(commands).toContain('RetryFailedPayout');
    for (const list of [
      ...Object.values(PAYMENT_ENTRY_POINTS),
      ...Object.values(PAYOUT_ENTRY_POINTS),
    ]) {
      for (const name of list) expect(commands, name).toContain(name);
    }
  });

  test('the specification is one document in two files: every amendment in the second file is linked from the first, once and in order', () => {
    const { linked, held } = movedAmendments();
    expect(held.length).toBeGreaterThan(0);
    expect(linked.map((l) => l.heading)).toEqual(held);
    for (const { heading, anchor } of linked)
      expect(anchor).toBe(
        heading
          .toLowerCase()
          .replace(/[^\w\- ]/g, '')
          .replaceAll(' ', '-'),
      );
  });

  test('the tables hold the planned number of rows, independent of the plan file', () => {
    // twenty arrows, the one of G-COM-005-14 and the two of G-COM-005-37, three of them with two operations
    // (G-COM-002-2, G-COM-004-1, FIX-COM-005 box 4)
    expect(PAYMENT_TRANSITIONS).toHaveLength(26);
    expect(PAYOUT_TRANSITIONS).toHaveLength(10);
  });
});
