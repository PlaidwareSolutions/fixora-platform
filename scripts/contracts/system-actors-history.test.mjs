/**
 * FIX-ID-001, decision D12 (ADR-0012 R7): the system-actor registry is append-only. Every entry on
 * `origin/main` must still be in `contracts/schemas/system-actors.json` with the same key,
 * `actor_id`, kind and `since`, and `version` never decreases, because an `actor_id` already written
 * to an audit or outbox row must keep its meaning.
 *
 * Deliberately outside Turbo (`workspace:test`, part of `pnpm test`): Turbo does not hash git refs
 * and CI restores its cache from earlier runs, so a cached pass could hide a removal. The shape and
 * uniqueness rules, and the mirror in `@fixora/platform-events`, are that package's contract suite.
 *
 * When `origin/main` is missing the check fails under `CI=true` (CI checks out full history) and
 * skips with its reason locally. When `origin/main` exists but has no registry yet, as before
 * FIX-ID-001 merges, there is nothing to compare and it skips with that reason.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REGISTRY = 'contracts/schemas/system-actors.json';
const MAIN = 'origin/main';

/**
 * The entries of `previous` that `current` no longer holds unchanged: the same rule as
 * `removedEntries` of `@fixora/platform-events`, restated here because this check runs before any
 * package is built.
 */
function removedEntries(previous, current) {
  return previous.entries.filter(
    (old) =>
      !current.entries.some(
        (entry) =>
          entry.key === old.key &&
          entry.actor_id.toLowerCase() === old.actor_id.toLowerCase() &&
          entry.kind === old.kind &&
          entry.since === old.since,
      ),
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

const ANONYMOUS = {
  key: 'anonymous',
  actor_id: '3f11deb8-70c5-46aa-8167-64685a2bc44b',
  kind: 'anonymous',
  owner: 'FIX-ID-001',
  since: 1,
  description: 'Fixture.',
};
const JOB = {
  key: 'fixture-job',
  actor_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000a0d1',
  kind: 'job',
  owner: 'FIX-ID-001',
  since: 2,
  description: 'Fixture.',
};

describe('the system-actor registry is append-only against origin/main', () => {
  test('removedEntries: an append removes nothing; a drop or a changed id, kind, since or key does', () => {
    const v1 = { version: 1, entries: [ANONYMOUS] };
    const v2 = { version: 2, entries: [ANONYMOUS, JOB] };
    assert.deepEqual(removedEntries(v1, v2), []);
    assert.deepEqual(removedEntries(v2, v2), []);
    assert.deepEqual(removedEntries(v2, v1), [JOB]);
    for (const patch of [
      { actor_id: '4d2c1b1a-0c9e-4a7f-8e2b-00000000a0d2' },
      { kind: 'consumer' },
      { since: 3 },
      { key: 'fixture-job-renamed' },
    ]) {
      assert.deepEqual(
        removedEntries(v2, { version: 3, entries: [ANONYMOUS, { ...JOB, ...patch }] }),
        [JOB],
        JSON.stringify(patch),
      );
    }
    assert.deepEqual(
      removedEntries(v2, {
        version: 3,
        entries: [ANONYMOUS, { ...JOB, owner: 'customer-identity', description: 'Reworded.' }],
      }),
      [],
    );
  });

  test('no entry on origin/main is removed or changed, and version never decreases', (t) => {
    if (git(['rev-parse', '--verify', '--quiet', `${MAIN}^{commit}`]) === undefined) {
      const reason = `${MAIN} is not available, so the registry cannot be compared with it`;
      if (process.env.CI === 'true') assert.fail(`${reason}; CI checks out full history`);
      t.skip(`${reason} (local run)`);
      return;
    }
    if (git(['cat-file', '-e', `${MAIN}:${REGISTRY}`]) === undefined) {
      t.skip(`${MAIN} has no ${REGISTRY} yet; FIX-ID-001 creates it`);
      return;
    }
    const previous = JSON.parse(git(['show', `${MAIN}:${REGISTRY}`]));
    const current = JSON.parse(readFileSync(join(repoRoot, REGISTRY), 'utf8'));
    const removed = removedEntries(previous, current).map((entry) => entry.key);
    assert.deepEqual(
      removed,
      [],
      `entries removed or changed against ${MAIN}: ${removed.join(', ')}`,
    );
    assert.ok(
      current.version >= previous.version,
      `version ${String(current.version)} is below ${MAIN}'s ${String(previous.version)}`,
    );
  });
});
