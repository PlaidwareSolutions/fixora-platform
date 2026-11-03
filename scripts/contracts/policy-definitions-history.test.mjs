/**
 * FIX-RISK-002, decision D17 (ADR-0010 PE-17; AC-03): a code policy definition is frozen from its
 * first merge to `main`. Every entry of `contracts/schemas/policy-definitions.json` on `origin/main`
 * must still be in the working copy with the same name, owner, parameters, reasons and module
 * hashes, and `version` never decreases. The architecture rule `ARCH_POLICY_DEFINITION_SNAPSHOT`
 * ties the snapshot to the code; this check ties it to `main`, so changing a merged definition and
 * its snapshot entry together still fails. A new definition is a new policy name.
 *
 * Deliberately outside Turbo (`workspace:test`, part of `pnpm test`), as
 * `system-actors-history.test.mjs`: Turbo does not hash git refs and CI restores its cache from
 * earlier runs, so a cached pass could hide a change.
 *
 * When `origin/main` is missing the check fails under `CI=true` (CI checks out full history) and
 * skips with its reason locally. When `origin/main` exists but has no snapshot yet, as before
 * FIX-RISK-002 merges, there is nothing to compare and it skips with that reason.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SNAPSHOT = 'contracts/schemas/policy-definitions.json';
const MAIN = 'origin/main';

/** JSON text with object keys sorted at every depth, so key order never counts as a change. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The entries of `previous` that `current` no longer holds unchanged, in every field. */
export function changedEntries(previous, current) {
  return previous.entries.filter(
    (old) => !current.entries.some((entry) => canonical(entry) === canonical(old)),
  );
}

/** `git` in the repository; `undefined` when the command fails. */
function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return undefined;
  }
}

const LIMIT = {
  name: 'fixture.sample-limit',
  owner: 'fixture',
  parameters: { maxJobs: 'integer' },
  reasons: ['WITHIN_LIMIT', 'OVER_LIMIT'],
  modules: [
    { path: 'domains/alpha/src/policies/sample-helper.ts', sha256: 'a'.repeat(64) },
    { path: 'domains/alpha/src/policies/sample-limit.ts', sha256: 'b'.repeat(64) },
  ],
};
const WINDOW = {
  name: 'fixture.sample-window',
  owner: 'fixture',
  parameters: { days: 'integer' },
  reasons: ['OPEN'],
  modules: [{ path: 'domains/alpha/src/policies/sample-window.ts', sha256: 'c'.repeat(64) }],
};

describe('the policy-definition snapshot is append-only against origin/main', () => {
  test('changedEntries: an added entry or reordered keys change nothing; a removal or any field change does', () => {
    const v1 = { version: 1, entries: [LIMIT] };
    const v2 = { version: 1, entries: [LIMIT, WINDOW] };
    assert.deepEqual(changedEntries(v1, v2), []);
    assert.deepEqual(changedEntries(v2, { version: 1, entries: [WINDOW, LIMIT] }), []);
    const reordered = Object.fromEntries(Object.entries(LIMIT).reverse());
    assert.deepEqual(changedEntries(v1, { version: 1, entries: [reordered] }), []);
    assert.deepEqual(changedEntries(v2, v1), [WINDOW]);
    for (const patch of [
      { name: 'fixture.sample-limit-2' },
      { owner: 'alpha' },
      { parameters: { maxJobs: 'number' } },
      { parameters: { maxJobs: 'integer', minJobs: 'integer' } },
      { reasons: ['WITHIN_LIMIT'] },
      { reasons: ['OVER_LIMIT', 'WITHIN_LIMIT'] },
      { modules: [LIMIT.modules[0], { ...LIMIT.modules[1], sha256: 'd'.repeat(64) }] },
      { modules: [{ ...LIMIT.modules[0], sha256: 'e'.repeat(64) }, LIMIT.modules[1]] },
      { modules: [LIMIT.modules[1]] },
    ]) {
      assert.deepEqual(
        changedEntries(v2, { version: 1, entries: [{ ...LIMIT, ...patch }, WINDOW] }),
        [LIMIT],
        JSON.stringify(patch),
      );
    }
  });

  test('no entry on origin/main is removed or changed, and version never decreases', (t) => {
    if (git(['rev-parse', '--verify', '--quiet', `${MAIN}^{commit}`]) === undefined) {
      const reason = `${MAIN} is not available, so the snapshot cannot be compared with it`;
      if (process.env.CI === 'true') assert.fail(`${reason}; CI checks out full history`);
      t.skip(`${reason} (local run)`);
      return;
    }
    if (git(['cat-file', '-e', `${MAIN}:${SNAPSHOT}`]) === undefined) {
      t.skip(`${MAIN} has no ${SNAPSHOT} yet; FIX-RISK-002 creates it`);
      return;
    }
    const previous = JSON.parse(git(['show', `${MAIN}:${SNAPSHOT}`]));
    const current = JSON.parse(readFileSync(join(repoRoot, SNAPSHOT), 'utf8'));
    const changed = changedEntries(previous, current).map((entry) => entry.name);
    assert.deepEqual(
      changed,
      [],
      `entries removed or changed against ${MAIN}: ${changed.join(', ')}; a merged definition is frozen (ADR-0010 PE-17), declare a new policy name instead`,
    );
    assert.ok(
      current.version >= previous.version,
      `version ${String(current.version)} is below ${MAIN}'s ${String(previous.version)}`,
    );
  });
});
