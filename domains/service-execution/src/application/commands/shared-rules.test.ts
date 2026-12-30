import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { stripComments } from '../../domain/state-machines/strip-comments.test-support.js';

/**
 * G-TECH-009-1 (review m4; lesson 7): the confirm command and the staff list decide "awaiting" and
 * "live assignment" with the same functions, so read and write cannot drift. A lexical scan of the
 * sources (the `sources.test.ts` pattern), next to the behaviour tests of
 * `rejection-paths.integration.test.ts`.
 */
const code = (relative: string): string =>
  stripComments(readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8'));

/** The body of one exported `const name = (...) => ...` up to the next top-level export. */
function body(source: string, name: string): string {
  const start = source.indexOf(`export const ${name}`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const next = source.indexOf('\nexport ', start + 1);
  return source.slice(start, next === -1 ? undefined : next);
}
function functionBody(source: string, name: string): string {
  const start = source.indexOf(`export async function ${name}(`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const next = source.indexOf('\nexport ', start + 1);
  return source.slice(start, next === -1 ? undefined : next);
}

describe('G-TECH-009-1: one rule for the confirm command and the staff list', () => {
  test('ConfirmRejectionPath calls rejectionPathAwaitingConfirmation on the loaded choice, and requireLiveAssignment for RESUME', () => {
    const confirm = body(code('./staff-commands.ts'), 'confirmRejectionPathCommand');
    expect(confirm).toMatch(
      /const choice = rejectionPathAwaitingConfirmation\(\s*c\.workOrder,\s*scope,/,
    );
    expect(confirm).toMatch(/requireLiveAssignment\(runtime, c\.workOrder\)/);
  });

  test('the list decides each candidate with rejectionPathAwaitingConfirmation and its liveness with isLiveAssignmentOf', () => {
    const queries = code('../queries/queries.ts');
    expect(functionBody(queries, 'listUnconfirmedRejectionPaths')).toMatch(
      /rejectionPathAwaitingConfirmation\(row\.workOrder, \{ changes: row\.changes \}, row\.choice\)/,
    );
    expect(functionBody(queries, 'withRejectionPathLiveness')).toMatch(
      /isLiveAssignmentOf\(assignment, workOrder\)/,
    );
  });

  test('requireLiveAssignment is isLiveAssignmentOf', () => {
    expect(functionBody(code('./runtime.ts'), 'requireLiveAssignment')).toMatch(
      /if \(!isLiveAssignmentOf\(context, workOrder\)\) throw notParticipant\(\);/,
    );
  });
});

describe('OD-SVC-003-02: one rule for the staff close and its staff list (lesson 7)', () => {
  test('the close decides with closeAfterAssignmentEnded on the awaiting choice rejectionPathAwaitingConfirmation answers', () => {
    const close = functionBody(
      code('./ended-assignment-close.ts'),
      'closeWorkOrderAfterAssignmentEndedCommand',
    );
    expect(close).toMatch(
      /const awaiting = rejectionPathAwaitingConfirmation\(\s*workOrder,\s*scope,/,
    );
    expect(close).toMatch(/const closed = closeAfterAssignmentEnded\(workOrder, \{/);
    expect(close).toMatch(
      /await requireIndependentOfJob\(runtime, actor, workOrder, input\.alsoDecidedBy\)/,
    );
    expect(functionBody(code('./ended-assignment-close.ts'), 'requireIndependentOfJob')).toMatch(
      /requireNotTechnician\(row, userId\)/,
    );
  });

  test('the technician of the job is compared in one place, for every staff command', () => {
    expect(functionBody(code('./runtime.ts'), 'requireIndependentOf')).toMatch(
      /requireNotTechnician\(await technicianRowOf\(runtime, workOrder\), userId\)/,
    );
  });

  test('the list decides each row with the same two functions', () => {
    const list = code('../queries/ended-assignment.ts');
    expect(functionBody(list, 'listCloseCandidates')).toMatch(
      /awaiting: rejectionPathAwaitingConfirmation\(\s*candidate\.workOrder,/,
    );
    // OD-SVC-003-05 option A: the candidates are read in exactly the states the rule may leave
    expect(functionBody(list, 'listCloseCandidates')).toMatch(
      /listCloseCandidates\(\s*tx,\s*LIST_LIMIT \+ 1,\s*STAFF_CLOSABLE_STATES,/,
    );
    expect(functionBody(list, 'withEndedAssignmentStatus')).toMatch(
      /closeAfterAssignmentEnded\(workOrder, \{[\s\S]*awaiting: row\.awaiting,/,
    );
  });
});
