// Read-only pinned Git evidence for advisory Phase 1 reviews. Never execute code from the reviewed tree.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateInputs } from './review-validation.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (directory, ...args) =>
  execFileSync('git', ['-C', directory, ...args], {
    encoding: 'utf8',
    maxBuffer: 2_000_000,
    timeout: 15_000,
  }).trim();
const gitBytes = (directory, ...args) =>
  execFileSync('git', ['-C', directory, ...args], {
    maxBuffer: 2_000_000,
    timeout: 15_000,
  });
const commitSha = (directory, ref) => git(directory, 'rev-parse', '--verify', ref + '^{commit}');
const readAt = (directory, ref, file) => gitBytes(directory, 'show', ref + ':' + file);

function status(text, file) {
  const match = text.match(/^\*\*Status:\*\*\s*([A-Z_ ]+)/m);
  if (!match) throw new Error('Missing requirement status in ' + file);
  return match[1].trim();
}
function dependencies(text, file) {
  const match = text.match(/^\*\*Dependencies:\*\*([^\n]*)/m);
  if (!match) throw new Error('Missing dependencies in ' + file);
  return [...new Set(match[1].match(/FIX-[A-Z]+-\d{3}/g) || [])].sort();
}
function sequenceDependencies(text, id) {
  const marker = String.fromCharCode(96) + id + String.fromCharCode(96);
  const rows = text
    .split('\n')
    .filter((line) => line.split('|').map((c) => c.trim())[2] === marker);
  if (rows.length !== 1) throw new Error('Expected one execution-sequence row for ' + id);
  const columns = rows[0].split('|').map((c) => c.trim());
  return [...new Set(columns[4].match(/FIX-[A-Z]+-\d{3}/g) || [])].sort();
}

// Requirement files live in docs/requirements/wave-N/<ID>.md; the wave folder holding the file
// names the execution sequence (docs/execution/wave-N/execution-sequence.md).
const REQUIREMENT_PATH = /^docs\/requirements\/wave-(\d+)\/(FIX-[A-Z]+-\d{3})\.md$/;
function requirementFiles(directory, sha) {
  const files = new Map();
  for (const path of git(directory, 'ls-tree', '-r', '--name-only', sha, '--', 'docs/requirements/')
    .split('\n')
    .filter(Boolean)) {
    const match = REQUIREMENT_PATH.exec(path);
    if (match) files.set(match[2], [...(files.get(match[2]) || []), path]);
  }
  return (id) => {
    const paths = files.get(id) || [];
    if (paths.length !== 1) throw new Error('Expected one requirement file for ' + id);
    return paths[0];
  };
}

export function collectEvidence({
  trustedRoot,
  planSourceRoot,
  trustedMainSha,
  reviewedSha,
  requirementId,
  planPath,
}) {
  validateInputs(requirementId, reviewedSha, planPath);
  if (!/^[a-f0-9]{40}$/.test(trustedMainSha ?? '')) throw new Error('Invalid trusted main SHA');
  const trusted = resolve(trustedRoot);
  const source = resolve(planSourceRoot);
  if (source === trusted) throw new Error('Reviewed checkout must be separate');
  if (commitSha(trusted, 'HEAD') !== trustedMainSha)
    throw new Error('Trusted checkout SHA mismatch');
  if (commitSha(source, 'HEAD') !== reviewedSha) throw new Error('Reviewed checkout SHA mismatch');
  if (commitSha(source, trustedMainSha) !== trustedMainSha)
    throw new Error('Trusted main commit unavailable in reviewed history');

  const planFile = resolve(source, planPath);
  const stat = lstatSync(planFile);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Plan must be a regular file');
  if (stat.size > 160_000) throw new Error('Plan exceeds input limit');
  const checkedOutBytes = readFileSync(planFile);
  const committedBytes = readAt(source, reviewedSha, planPath);
  if (!checkedOutBytes.equals(committedBytes))
    throw new Error('Plan content differs from pinned Git blob');
  const blobSha = git(source, 'rev-parse', reviewedSha + ':' + planPath);
  if (!/^[0-9a-f]{40}$/.test(blobSha)) throw new Error('Invalid plan blob SHA');

  const base = git(source, 'merge-base', trustedMainSha, reviewedSha);
  const parents = git(source, 'rev-list', '--parents', '-n', '1', reviewedSha).split(' ').slice(1);
  const files = gitBytes(source, 'diff', '--name-only', '-z', '--no-renames', base, reviewedSha)
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
  if (files.length > 200) throw new Error('Too many changed paths for advisory review');

  const requirementPath = requirementFiles(trusted, trustedMainSha);
  const requirementFile = requirementPath(requirementId);
  const wave = REQUIREMENT_PATH.exec(requirementFile)[1];
  const requirementText = readAt(trusted, trustedMainSha, requirementFile).toString('utf8');
  const declared = dependencies(requirementText, requirementFile);
  const sequence = sequenceDependencies(
    readAt(
      trusted,
      trustedMainSha,
      'docs/execution/wave-' + wave + '/execution-sequence.md',
    ).toString('utf8'),
    requirementId,
  );
  const prerequisiteStatuses = declared.map((id) => {
    const file = requirementPath(id);
    return {
      id,
      status_at_trusted_main: status(readAt(trusted, trustedMainSha, file).toString('utf8'), file),
    };
  });
  const depsMatch = JSON.stringify(declared) === JSON.stringify(sequence);
  const approvedAdrPaths = git(
    trusted,
    'ls-tree',
    '-r',
    '--name-only',
    trustedMainSha,
    '--',
    'docs/adr/',
  )
    .split('\n')
    .filter((path) => path.endsWith('.md') && path !== 'docs/adr/README.md')
    .slice(0, 100);

  return {
    evidence_version: 1,
    source: 'read-only Git inspection; no reviewed-branch code executed',
    trusted_main_sha: trustedMainSha,
    reviewed_sha: reviewedSha,
    reviewed_parent_shas: parents,
    merge_base_sha: base,
    reviewed_main_is_ancestor: base === trustedMainSha,
    changed_paths_from_merge_base: files,
    only_plan_changed: files.length > 0 && files.every((file) => file === planPath),
    plan: {
      path: planPath,
      blob_sha: blobSha,
      sha256: sha256(committedBytes),
      bytes: committedBytes.length,
    },
    requirement: {
      path: requirementFile,
      status_at_trusted_main: status(requirementText, requirementFile),
      sha256: sha256(requirementText),
    },
    declared_dependencies: declared,
    execution_sequence_dependencies: sequence,
    dependencies_agree: depsMatch,
    prerequisite_statuses: prerequisiteStatuses,
    prerequisites_done_at_trusted_main:
      depsMatch && prerequisiteStatuses.every((e) => e.status_at_trusted_main === 'DONE'),
    adr_paths_on_trusted_main: approvedAdrPaths,
    limitations: [
      'DONE status is read from pinned main requirement records, not proof of implementation commit reachability.',
      'This collector does not execute tests or verify CI results for the reviewed commit.',
      'Proposed ADRs on other unmerged branches are not supplied or treated as approved.',
      'Source inspection is not a comprehensive security or architecture certification.',
    ],
  };
}
