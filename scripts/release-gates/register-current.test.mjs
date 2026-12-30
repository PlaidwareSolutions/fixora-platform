/**
 * FIX-PROD-007 - the register is current, in this repository. The tests of the check itself build small
 * trees; this one runs the same check over the real one, in `pnpm workspace:test` and so in CI. A
 * change that adds, lifts or rewords a gate or a placeholder updates the register with it. An open gate
 * does not fail it: only the owner decides about those (OD-W11-13).
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { it } from 'node:test';

import { runCheck } from './check.mjs';
import { RULES } from './detect.mjs';

const ROOT = join(import.meta.dirname, '../..');
const HELP =
  'What to do: scripts/README.md, section release-gates. Never call a line neutral only to pass.';

it('the register and the checklist hold every gate and placeholder of this repository, and nothing gone', () => {
  // throws when the register is not sound or something cannot be read
  const { unregistered, stale, drift } = runCheck(ROOT);
  const problems = [
    ...unregistered.map(
      ({ file, line, path, rules }) =>
        `not in the register: ${file} ${path ?? `line ${String(line)}`} (${rules.map((rule) => RULES[rule]).join('; ')})`,
    ),
    ...stale.map(
      ({ id, file, path }) => `registered and no longer found: ${id} ${file} ${path ?? ''}`,
    ),
    ...drift.map((sentence) => `checklist: ${sentence}`),
  ];
  assert.ok(problems.length === 0, [...problems, HELP].join('\n'));
});
