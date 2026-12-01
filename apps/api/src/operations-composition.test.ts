import { readFileSync } from 'node:fs';

import { ESCALATION_REASONS } from '@fixora/domain-operations/application';
import { describe, expect, test } from 'vitest';

/**
 * FIX-OPS-002 plan D-13 (OD-OPS-002-01): the API composes the Operations application with the
 * domain's escalation list, which is empty until the owner names it, so every escalation is refused.
 * The bootstrap and the test harnesses must pass the named constant, never a literal list: a list
 * written in place here would let an escalation through without the owner's decision.
 */
const source = (file: string): string =>
  readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');

const COMPOSITIONS = [
  ['bootstrap.ts', 'escalationReasons: ESCALATION_REASONS,'],
  ['test-support/e2e-server.ts', 'escalationReasons: ESCALATION_REASONS,'],
  ['test-support/domains.ts', 'escalationReasons: ESCALATION_REASONS,'],
  [
    'test-support/identity-api.ts',
    'escalationReasons: options.operationsEscalationReasons ?? ESCALATION_REASONS,',
  ],
] as const;

describe('FIX-OPS-002 D-13: no escalation reason is composed while OD-OPS-002-01 is open', () => {
  test('the domain list is empty', () => {
    expect(ESCALATION_REASONS).toEqual([]);
  });

  test.each(COMPOSITIONS)('%s passes the domain constant and nothing else', (file, expected) => {
    const lines = source(`./${file}`)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('escalationReasons:'));
    expect(lines).toEqual([expected]);
  });
});
