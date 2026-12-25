import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FORWARDED_OPERATION_IDS } from '../server/forwarded-operations';

/** The dispatch legs of the staff script against what the dispatch screens call (FIX-OPSW-006 AC-1). */
const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const RUNBOOK = readFileSync(join(ROOT, 'docs', 'runbooks', 'staff-script.md'), 'utf8');
const CALLED = [
  ...readFileSync(join(import.meta.dirname, 'dispatch-api.ts'), 'utf8').matchAll(
    /'([a-z]+[A-Z][A-Za-z]*)'/g,
  ),
].map((m) => m[1] ?? '');

/** The operations a text names: camel-case names in backticks, but for the path parameter. */
const operationsIn = (text: string): string[] =>
  [...text.matchAll(/`([a-z]+(?:[A-Z][a-z]*)+)`/g)]
    .map((m) => m[1] ?? '')
    .filter((name) => name !== 'requestId');

const missing = (legs: readonly string[]): string[] => {
  const forwarded: readonly string[] = FORWARDED_OPERATION_IDS;
  return legs.filter((leg) => !CALLED.includes(leg) || !forwarded.includes(leg));
};

describe('AC-1: every dispatch leg of the staff script has its operation on the screen', () => {
  it('the dispatch legs, whole', () => {
    const paragraph = RUNBOOK.split('\n').find((line) => line.startsWith('**Dispatch (FIX-VS-004'));
    const legs = operationsIn(paragraph ?? '');
    expect(legs).toContain('startMatching');
    expect(legs).toContain('assignTechnician');
    expect(legs.length).toBeGreaterThanOrEqual(7);
    expect(missing(legs)).toEqual([]);
  });

  it('the takeover table, whole', () => {
    const start = RUNBOOK.indexOf('**Taking over a request that has a technician');
    expect(start).toBeGreaterThan(0);
    const lines = RUNBOOK.slice(start).split('\n');
    const rows = lines.slice(lines.findIndex((line) => line.startsWith('| Step |')) + 2);
    const table = rows.slice(
      0,
      rows.findIndex((line) => !line.startsWith('|')),
    );
    const legs = table.flatMap((row) => operationsIn(row.split('|')[2] ?? ''));
    expect(legs).toContain('takeOverServiceRequest');
    expect(legs.length).toBeGreaterThanOrEqual(3);
    expect(missing(legs)).toEqual([]);
  });
});
