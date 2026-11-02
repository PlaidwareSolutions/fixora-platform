import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { collectEvidence } from './review-evidence.mjs';

const git = (dir, ...args) =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
const put = (dir, file, content) => {
  const full = join(dir, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
};
const id = 'FIX-PLAT-008';
const plan = 'docs/implementation/' + id + '-plan.md';
// The requirement's wave folder is a fixture option (Wave 1 and later); its prerequisite stays in
// wave-0, as the Wave 1 requirements' Wave 0 prerequisites do.
function fixture(fn, { wave = 0 } = {}) {
  const requirement = 'docs/requirements/wave-' + wave + '/' + id + '.md';
  const temp = mkdtempSync(join(tmpdir(), 'fixora-review-'));
  try {
    const origin = join(temp, 'origin');
    mkdirSync(origin);
    git(origin, 'init', '-q', '-b', 'main');
    git(origin, 'config', 'user.email', 'test@example.invalid');
    git(origin, 'config', 'user.name', 'Fixture');
    put(origin, requirement, '# FIX-PLAT-008\n**Status:** READY\n**Dependencies:** FIX-REPO-003\n');
    put(
      origin,
      'docs/requirements/wave-0/FIX-REPO-003.md',
      '**Status:** DONE\n**Dependencies:** -\n',
    );
    put(
      origin,
      'docs/execution/wave-' + wave + '/execution-sequence.md',
      '| Seq | Requirement | Title | Dependencies |\n| 18 | ' +
        String.fromCharCode(96) +
        id +
        String.fromCharCode(96) +
        ' | Adapters | FIX-REPO-003 |\n',
    );
    put(origin, 'CLAUDE.md', '# Governance\n');
    put(origin, 'docs/adr/README.md', '# ADRs\n');
    git(origin, 'add', '.');
    git(origin, 'commit', '-qm', 'baseline');
    const base = git(origin, 'rev-parse', 'HEAD');
    git(origin, 'switch', '-qc', 'req/FIX-PLAT-008');
    put(origin, plan, '# Proposed plan\n');
    git(origin, 'add', plan);
    git(origin, 'commit', '-qm', 'phase1');
    const reviewed = git(origin, 'rev-parse', 'HEAD');
    git(origin, 'switch', '-q', 'main');
    put(origin, 'docs/extra.md', 'more main work\n');
    git(origin, 'add', 'docs/extra.md');
    git(origin, 'commit', '-qm', 'later-main');
    const main = git(origin, 'rev-parse', 'HEAD');
    const source = join(temp, 'reviewed');
    git(temp, 'clone', '-q', '-l', origin, source);
    git(source, 'checkout', '-q', reviewed);
    fn({ origin, source, main, reviewed, base, planPath: plan, requirementId: id });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
const evidence = (state) =>
  collectEvidence({
    trustedRoot: state.origin,
    planSourceRoot: state.source,
    trustedMainSha: state.main,
    reviewedSha: state.reviewed,
    requirementId: state.requirementId,
    planPath: state.planPath,
  });

test('pins Git blob and merge base, and verifies declared prerequisites on main', () =>
  fixture((s) => {
    const e = evidence(s);
    assert.equal(e.merge_base_sha, s.base);
    assert.equal(e.reviewed_main_is_ancestor, false);
    assert.deepEqual(e.changed_paths_from_merge_base, [plan]);
    assert.equal(e.only_plan_changed, true);
    assert.equal(e.prerequisites_done_at_trusted_main, true);
    assert.equal(e.dependencies_agree, true);
    assert.equal(e.prerequisite_statuses[0].status_at_trusted_main, 'DONE');
    assert.match(e.plan.sha256, /^[a-f0-9]{64}$/);
    assert.equal(e.plan.bytes, '# Proposed plan\n'.length);
    assert.deepEqual(e.adr_paths_on_trusted_main, []);
  }));
test('finds a requirement in any wave folder and reads that wave sequence', () =>
  fixture(
    (s) => {
      const e = evidence(s);
      assert.equal(e.requirement.path, 'docs/requirements/wave-1/' + id + '.md');
      assert.equal(e.requirement.status_at_trusted_main, 'READY');
      assert.deepEqual(e.execution_sequence_dependencies, ['FIX-REPO-003']);
      assert.equal(e.dependencies_agree, true);
      assert.equal(e.prerequisite_statuses[0].status_at_trusted_main, 'DONE');
      assert.equal(e.prerequisites_done_at_trusted_main, true);
    },
    { wave: 1 },
  ));
test('keeps the wave-0 paths for a Wave 0 requirement', () =>
  fixture((s) => {
    assert.equal(evidence(s).requirement.path, 'docs/requirements/wave-0/' + id + '.md');
  }));
test('refuses an ambiguous requirement found in two wave folders', () =>
  fixture((s) => {
    put(s.origin, 'docs/requirements/wave-1/' + id + '.md', '**Status:** READY\n');
    git(s.origin, 'add', '.');
    git(s.origin, 'commit', '-qm', 'duplicate');
    s.main = git(s.origin, 'rev-parse', 'HEAD');
    git(s.source, 'fetch', '-q', s.origin);
    assert.throws(() => evidence(s), /Expected one requirement file for FIX-PLAT-008/);
  }));
test('flags unexpected source changes', () =>
  fixture((s) => {
    git(s.source, 'switch', '-qc', 'revision');
    git(s.source, 'config', 'user.email', 'test@example.invalid');
    git(s.source, 'config', 'user.name', 'Fixture');
    put(s.source, 'apps/api/src/changed.ts', 'export const changed = true;\n');
    git(s.source, 'add', '.');
    git(s.source, 'commit', '-qm', 'out-of-scope');
    s.reviewed = git(s.source, 'rev-parse', 'HEAD');
    assert.equal(evidence(s).only_plan_changed, false);
  }));
test('rejects mismatched checkout SHAs', () =>
  fixture((s) => {
    assert.throws(() => evidence({ ...s, reviewed: s.main }), /Reviewed checkout SHA mismatch/);
    assert.throws(() => evidence({ ...s, main: s.base }), /Trusted checkout SHA mismatch/);
  }));
test('rejects plan tampering and symlinks', () =>
  fixture((s) => {
    put(s.source, plan, '# Tampered\n');
    assert.throws(() => evidence(s), /differs from pinned Git blob/);
    rmSync(join(s.source, plan));
    symlinkSync('../../CLAUDE.md', join(s.source, plan));
    assert.throws(() => evidence(s), /regular file/);
  }));
test('does not invent prerequisite readiness', () =>
  fixture((s) => {
    put(
      s.origin,
      'docs/requirements/wave-0/FIX-REPO-003.md',
      '**Status:** IN_PROGRESS\n**Dependencies:** -\n',
    );
    git(s.origin, 'add', '.');
    git(s.origin, 'commit', '-qm', 'prereq not done');
    s.main = git(s.origin, 'rev-parse', 'HEAD');
    git(s.source, 'fetch', '-q', s.origin);
    assert.equal(evidence(s).prerequisites_done_at_trusted_main, false);
  }));
test('refuses to reuse reviewed checkout as trusted code', () =>
  fixture((s) => {
    assert.throws(
      () =>
        collectEvidence({
          trustedRoot: s.source,
          planSourceRoot: s.source,
          trustedMainSha: s.reviewed,
          reviewedSha: s.reviewed,
          requirementId: id,
          planPath: plan,
        }),
      /separate/,
    );
  }));
