import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { CREDENTIAL_TRANSITIONS, TECHNICIAN_TRANSITIONS } from './transitions.js';

/**
 * AC-8: the transition tables in the plan match the code (a test reads both). The plan is outside
 * this package, so Turbo replays this test from its cache unless the package changes (D-15).
 */
const PLAN = new URL('../../../../../docs/implementation/FIX-SUP-003-plan.md', import.meta.url);

function planRows(heading: string, next: string): string[] {
  const text = readFileSync(PLAN, 'utf8');
  const start = text.indexOf(heading);
  const end = text.indexOf(next, start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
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

describe('the plan tables and the code (AC-8)', () => {
  test('the technician rows are the same, each once', () => {
    const plan = planRows('### Technician', '### Credential');
    const code = TECHNICIAN_TRANSITIONS.map((t) => `${t.from}|${t.operation}|${t.to}`);
    expect(new Set(plan).size).toBe(plan.length);
    expect([...plan].sort()).toEqual([...code].sort());
  });

  test('the credential rows are the same, each once', () => {
    const plan = planRows('### Credential', '### Guards');
    const code = CREDENTIAL_TRANSITIONS.map((t) => `${t.from}|${t.operation}|${t.to}`);
    expect(new Set(plan).size).toBe(plan.length);
    expect([...plan].sort()).toEqual([...code].sort());
  });
});
