import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  MANUAL_ACTION_STATES,
  OPERATIONS_AGGREGATES,
  OPS_CASE_STATES,
  isManualActionState,
  isOperationsAggregate,
  isOpsCaseState,
} from './vocabulary.js';

const repositoryRoot = new URL('../../../../../', import.meta.url);
const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, repositoryRoot)), 'utf8');
const specification = read('docs/04-domains/11-operations.md');
const round23 = read('docs/01-business/founder-decisions/founder-round-23.md');

/** The upper-case state names of one entity in the code block of specification section 5. */
function section5States(entity: 'OpsCase' | 'ManualAction'): string[] {
  const section = specification.slice(
    specification.indexOf('# 5. State Machines'),
    specification.indexOf('# 6. Non-Negotiable Invariants'),
  );
  const block = section.slice(section.indexOf('```text') + 7, section.lastIndexOf('```'));
  const parts = block.split(/^(OpsCase|ManualAction):$/m);
  const body = parts[parts.indexOf(entity) + 1] ?? '';
  return [...new Set(body.split(/[^A-Z_]+/).filter((token) => /^[A-Z][A-Z_]+$/.test(token)))];
}

describe('the closed vocabularies (FIX-OPS-001 D-3)', () => {
  test('the case states equal the OpsCase machine of specification section 5, no more and no fewer', () => {
    const states = section5States('OpsCase');
    expect(states).toHaveLength(8);
    expect([...OPS_CASE_STATES].sort()).toEqual(states.sort());
  });

  test('the manual-action states equal the ManualAction machine of specification section 5', () => {
    const states = section5States('ManualAction');
    expect(states).toHaveLength(6);
    expect([...MANUAL_ACTION_STATES].sort()).toEqual(states.sort());
  });

  test('an ambiguous answer stays EXECUTING (OD-W8-17), so EXECUTING is a state, not a step', () => {
    expect(round23).toContain('an ambiguous answer stays `EXECUTING` until reconciled');
    expect(MANUAL_ACTION_STATES).toContain('EXECUTING');
  });

  test('every list is unique and frozen, and its guard accepts exactly its members', () => {
    const lists = [
      [OPS_CASE_STATES, isOpsCaseState],
      [MANUAL_ACTION_STATES, isManualActionState],
      [OPERATIONS_AGGREGATES, isOperationsAggregate],
    ] as const;
    for (const [values, guard] of lists) {
      expect(new Set(values).size).toBe(values.length);
      expect(Object.isFrozen(values)).toBe(true);
      for (const value of values) expect(guard(value)).toBe(true);
      expect(guard('NOT_A_MEMBER')).toBe(false);
      expect(guard(undefined)).toBe(false);
    }
  });
});
