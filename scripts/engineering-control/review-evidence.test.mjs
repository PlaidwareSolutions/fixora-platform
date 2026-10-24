import test from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const requirement = 'docs/requirements/wave-0/' + id + '.md';
function fixture(fn) {
  const temp = mkdtempSync(join(tmpdir(), 'fixora-review-'));
  try {
    const origin = join(temp, 'origin');
    mkdirSync(origin);
    git(origin, 'init', '-q', '-b', 'main');
    git(origin, 'config', 'user.email', 'test@example.invalid');
    git(origin, 'config', 'user.name', 'Fixture');
    git(origin, 'config', 'core.autocrlf', 'false');
    put(origin, requirement, '# FIX-PLAT-008\n**Status:** READY\n**Dependencies:** FIX-REPO-003\n');
    put(
      origin,
      'docs/requirements/wave-0/FIX-REPO-003.md',
      '**Status:** DONE\n**Dependencies:** -\n',
    );
    put(
      origin,
      'docs/execution/wave-0/execution-sequence.md',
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
    git(temp, 'clone', '-q', '-l', '-c', 'core.autocrlf=false', origin, source);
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
    assert.deepEqual(e.trusted_main_changed_paths_since_merge_base, ['docs/extra.md']);
    assert.deepEqual(e.runtime_or_architecture_source_changes_on_trusted_main, []);
    assert.deepEqual(e.changed_paths_from_merge_base, [plan]);
    assert.equal(e.only_plan_changed, true);
    assert.equal(e.prerequisites_done_at_trusted_main, true);
    assert.equal(e.dependencies_agree, true);
    assert.equal(e.prerequisite_statuses[0].status_at_trusted_main, 'DONE');
    assert.match(e.plan.sha256, /^[a-f0-9]{64}$/);
    assert.equal(e.plan.bytes, '# Proposed plan\n'.length);
    assert.deepEqual(e.adr_paths_on_trusted_main, []);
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
/**
 * Replaces `path` with a real link to `fileTarget` (relative). A file symbolic link is always tried
 * first, so symlink-capable hosts (CI) exercise exactly that. Only where Windows refuses an
 * unprivileged symbolic link (EPERM) is a junction to `directoryTarget` used instead: also a real
 * link (a reparse point that lstat reports as a symbolic link), so the rejection is still proven,
 * never skipped.
 */
function linkInPlace(t, path, fileTarget, directoryTarget) {
  try {
    symlinkSync(fileTarget, path);
    t.diagnostic('link kind: file symbolic link');
    return;
  } catch (error) {
    if (process.platform !== 'win32' || error?.code !== 'EPERM') throw error;
  }
  symlinkSync(directoryTarget, path, 'junction');
  t.diagnostic('link kind: directory junction (unprivileged Windows host)');
}

test('rejects plan tampering and symlinks', (t) =>
  fixture((s) => {
    put(s.source, plan, '# Tampered\n');
    assert.throws(() => evidence(s), /differs from pinned Git blob/);
    const planFile = join(s.source, plan);
    rmSync(planFile);
    linkInPlace(t, planFile, '../../CLAUDE.md', join(s.source, 'docs', 'adr'));
    assert.equal(lstatSync(planFile).isSymbolicLink(), true, 'the plan path must be a real link');
    assert.throws(() => evidence(s), /^Error: Plan must be a regular file$/);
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

const approvalPath = `engineering/control/phase1-approvals/${id}.json`;
const adrPath = 'docs/adr/ADR-provider-boundaries.md';
function approve(s) {
  put(s.origin, adrPath, '# ADR\n- **Status:** Proposed\n');
  git(s.origin, 'add', '.');
  git(s.origin, 'commit', '-qm', 'original architecture record');
  const original = git(s.origin, 'rev-parse', 'HEAD');
  const originalBlob = git(s.origin, 'rev-parse', `${original}:${adrPath}`);
  put(s.origin, adrPath, '# ADR\n- **Status:** Accepted\n');
  const bytes = execFileSync('git', ['-C', s.source, 'show', `${s.reviewed}:${plan}`]);
  const record = {
    schema_version: 1,
    requirement_id: id,
    phase: 1,
    status: 'accepted',
    phase2_authorized: false,
    claude_worker_activation_authorized: false,
    decision_text: 'Human accepts planning only.',
    plan: {
      path: plan,
      accepted_sha: s.reviewed,
      blob_sha: git(s.source, 'rev-parse', `${s.reviewed}:${plan}`),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
    architecture: {
      path: adrPath,
      blob_sha: git(s.origin, 'hash-object', join(s.origin, adrPath)),
      status: 'Accepted',
      approved_merge_sha: original,
      original_policy_blob_sha: originalBlob,
    },
  };
  put(s.origin, approvalPath, JSON.stringify(record));
  git(s.origin, 'add', '.');
  git(s.origin, 'commit', '-qm', 'record human phase1 acceptance');
  s.main = git(s.origin, 'rev-parse', 'HEAD');
  git(s.source, 'fetch', '-q', s.origin);
  return record;
}

test('supplies accepted ADR content and exact human-accepted plan identity from trusted main', () =>
  fixture((s) => {
    approve(s);
    const e = evidence(s);
    assert.equal(e.evidence_version, 2);
    assert.equal(e.governance_evidence.accepted_plan_matches, true);
    assert.match(e.governance_evidence.adr_document.content, /Status:\*\* Accepted/);
    assert.match(e.governance_evidence.original_approved_adr.content, /Status:\*\* Proposed/);
    assert.equal(e.governance_evidence.phase2_authorized, false);
    assert.equal(e.governance_evidence.claude_worker_activation_authorized, false);
    assert.equal(e.trusted_main_baseline, null);
    put(s.origin, adrPath, 'uncommitted tampering');
    assert.equal(evidence(s).governance_evidence.accepted_plan_matches, true);
  }));

test('never accepts approval records or baseline reports supplied only by reviewed code', () =>
  fixture((s) => {
    put(s.source, approvalPath, '{"phase2_authorized":true}');
    put(s.source, 'phase1-baseline.json', '{"all_checks_passed":true}');
    const e = evidence(s);
    assert.equal(e.governance_evidence.approval_record, null);
    assert.equal(e.governance_evidence.accepted_plan_matches, false);
    assert.equal(e.trusted_main_baseline, null);
  }));

test('a different accepted commit cannot silently approve the reviewed SHA', () =>
  fixture((s) => {
    const record = approve(s);
    record.plan.accepted_sha = s.base;
    put(s.origin, approvalPath, JSON.stringify(record));
    git(s.origin, 'add', '.');
    git(s.origin, 'commit', '-qm', 'different acceptance');
    s.main = git(s.origin, 'rev-parse', 'HEAD');
    git(s.source, 'fetch', '-q', s.origin);
    assert.equal(evidence(s).governance_evidence.accepted_plan_matches, false);
  }));

test('rejects changed ADR blobs and unsafe ADR path references', () =>
  fixture((s) => {
    const record = approve(s);
    put(s.origin, adrPath, '# ADR\n- **Status:** Accepted\nUnapproved new scope\n');
    git(s.origin, 'add', '.');
    git(s.origin, 'commit', '-qm', 'ADR drift');
    s.main = git(s.origin, 'rev-parse', 'HEAD');
    git(s.source, 'fetch', '-q', s.origin);
    assert.throws(() => evidence(s), /ADR content\/status/);
    record.architecture.path = 'docs/adr/../../CLAUDE.md';
    put(s.origin, approvalPath, JSON.stringify(record));
    git(s.origin, 'add', '.');
    git(s.origin, 'commit', '-qm', 'unsafe reference');
    s.main = git(s.origin, 'rev-parse', 'HEAD');
    git(s.source, 'fetch', '-q', s.origin);
    assert.throws(() => evidence(s), /Invalid Phase 1/);
  }));

test('rejects a record attempting to authorize implementation or worker activation', () =>
  fixture((s) => {
    const record = approve(s);
    for (const flag of ['phase2_authorized', 'claude_worker_activation_authorized']) {
      record[flag] = true;
      put(s.origin, approvalPath, JSON.stringify(record));
      git(s.origin, 'add', '.');
      git(s.origin, 'commit', '-qm', 'forbidden authorization');
      s.main = git(s.origin, 'rev-parse', 'HEAD');
      git(s.source, 'fetch', '-q', s.origin);
      assert.throws(() => evidence(s), /cannot authorize another phase/);
      record[flag] = false;
    }
  }));
