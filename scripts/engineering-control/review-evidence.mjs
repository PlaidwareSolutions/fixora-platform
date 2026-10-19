// Read-only pinned Git evidence for advisory Phase 1 reviews. Never execute code from the reviewed tree.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateInputs } from './review-validation.mjs';
import { validateBaseline } from './phase1-baseline.mjs';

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

function providerPolicy(text) {
  const start = text.search(/^1\. /m);
  const end = text.indexOf('\n## ', start);
  if (start < 0 || end < 0) return null;
  const policy = text.slice(start, end);
  const numbers = [...policy.matchAll(/^(\d)\. /gm)].map((match) => match[1]).join('');
  return numbers === '123456' ? policy.replace(/\s+/g, ' ').trim() : null;
}

function pinnedDocument(root, sha, path, limit) {
  const entry = git(root, 'ls-tree', sha, '--', path);
  if (!entry) return null;
  if (!entry.startsWith('100644 blob ') || entry.split('\t')[1] !== path) {
    throw new Error('Evidence document must be a regular Git file');
  }
  const bytes = readAt(root, sha, path);
  if (bytes.length > limit) throw new Error('Evidence document exceeds limit');
  return {
    path,
    blob_sha: entry.split(' ')[2].split('\t')[0],
    sha256: sha256(bytes),
    bytes: bytes.length,
    content: bytes.toString('utf8'),
  };
}

function governanceEvidence(root, main, requirementId, reviewedSha, planPath, planBlob, planHash) {
  const path = `engineering/control/phase1-approvals/${requirementId}.json`;
  const document = pinnedDocument(root, main, path, 20_000);
  if (!document) return { approval_record: null, accepted_plan_matches: false, adr_document: null };
  const record = JSON.parse(document.content);
  if (
    record.schema_version !== 1 ||
    record.requirement_id !== requirementId ||
    record.phase !== 1 ||
    record.status !== 'accepted' ||
    record.phase2_authorized !== false ||
    record.claude_worker_activation_authorized !== false ||
    record.plan?.path !== planPath ||
    !/^[0-9a-f]{40}$/.test(record.plan.accepted_sha ?? '') ||
    !/^[0-9a-f]{40}$/.test(record.plan.blob_sha ?? '') ||
    !/^[0-9a-f]{64}$/.test(record.plan.sha256 ?? '') ||
    !/^docs\/adr\/[A-Za-z0-9_.-]+\.md$/.test(record.architecture?.path ?? '') ||
    !/^[0-9a-f]{40}$/.test(record.architecture.blob_sha ?? '') ||
    !/^[0-9a-f]{40}$/.test(record.architecture.approved_merge_sha ?? '') ||
    !/^[0-9a-f]{40}$/.test(record.architecture.original_policy_blob_sha ?? '') ||
    record.architecture.status !== 'Accepted' ||
    typeof record.decision_text !== 'string'
  ) {
    throw new Error('Invalid Phase 1 human-decision record; cannot authorize another phase');
  }
  const adr = pinnedDocument(root, main, record.architecture.path, 40_000);
  if (
    !adr ||
    adr.blob_sha !== record.architecture.blob_sha ||
    !/^- \*\*Status:\*\* Accepted\r?$/m.test(adr.content)
  ) {
    throw new Error('Accepted ADR content/status does not match pinned decision record');
  }
  git(root, 'merge-base', '--is-ancestor', record.architecture.approved_merge_sha, main);
  const original = pinnedDocument(
    root,
    record.architecture.approved_merge_sha,
    record.architecture.path,
    40_000,
  );
  if (!original || original.blob_sha !== record.architecture.original_policy_blob_sha) {
    throw new Error('Original approved ADR provenance mismatch');
  }
  return {
    source:
      'Pinned trusted-main repository records; human attribution is recorded, not independently authenticated from chat',
    approval_record: { ...document, record },
    accepted_plan_matches:
      record.plan.accepted_sha === reviewedSha &&
      record.plan.blob_sha === planBlob &&
      record.plan.sha256 === planHash,
    adr_document: { ...adr, status: 'Accepted' },
    original_approved_adr: original,
    normative_provider_policy_unchanged:
      providerPolicy(original.content) !== null &&
      providerPolicy(original.content) === providerPolicy(adr.content),
    phase2_authorized: false,
    claude_worker_activation_authorized: false,
  };
}

function baselineEvidence(root, sha) {
  const file = resolve(root, 'phase1-baseline.json');
  if (!existsSync(file)) return null;
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 120_000) {
    throw new Error('Invalid baseline report file');
  }
  return validateBaseline(JSON.parse(readFileSync(file, 'utf8')), sha);
}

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
  const mainChanges = gitBytes(
    trusted,
    'diff',
    '--name-only',
    '-z',
    '--no-renames',
    base,
    trustedMainSha,
  )
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
  const runtimeOrArchitectureChanges = mainChanges.filter(
    (path) =>
      /^(apps|domains|platform|packages|contracts|tests)\//.test(path) ||
      /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|turbo\.json)$/.test(path) ||
      /^docs\/(00-governance|02-architecture|04-domains|05-platform|06-build)\//.test(path),
  );
  const files = gitBytes(source, 'diff', '--name-only', '-z', '--no-renames', base, reviewedSha)
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
  if (files.length > 200) throw new Error('Too many changed paths for advisory review');

  const requirementFile = 'docs/requirements/wave-0/' + requirementId + '.md';
  const requirementText = readAt(trusted, trustedMainSha, requirementFile).toString('utf8');
  const declared = dependencies(requirementText, requirementFile);
  const sequence = sequenceDependencies(
    readAt(trusted, trustedMainSha, 'docs/execution/wave-0/execution-sequence.md').toString('utf8'),
    requirementId,
  );
  const prerequisiteStatuses = declared.map((id) => {
    const file = 'docs/requirements/wave-0/' + id + '.md';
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
  const governance = governanceEvidence(
    trusted,
    trustedMainSha,
    requirementId,
    reviewedSha,
    planPath,
    blobSha,
    sha256(committedBytes),
  );
  const baseline = baselineEvidence(trusted, trustedMainSha);

  return {
    evidence_version: 2,
    source: 'read-only Git inspection; no reviewed-branch code executed',
    trusted_main_sha: trustedMainSha,
    reviewed_sha: reviewedSha,
    reviewed_parent_shas: parents,
    merge_base_sha: base,
    reviewed_main_is_ancestor: base === trustedMainSha,
    trusted_main_changed_paths_since_merge_base: mainChanges,
    runtime_or_architecture_source_changes_on_trusted_main: runtimeOrArchitectureChanges,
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
    governance_evidence: governance,
    trusted_main_baseline: baseline,
    limitations: [
      'DONE status is read from pinned main requirement records, not proof of implementation commit reachability.',
      'The collector does not execute tests. Optional baseline observations are produced separately by the trusted workflow on pinned main, not the reviewed branch.',
      'ADR paths alone are not approval. Pinned documents and decision records are data under the governance hierarchy; recorded human attribution is not independent authentication of external chat.',
      'Proposed ADRs on other unmerged branches are not supplied or treated as approved.',
      'Source inspection is not a comprehensive security or architecture certification.',
    ],
  };
}
