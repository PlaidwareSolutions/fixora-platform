#!/usr/bin/env node
/**
 * FIX-DEP-008, decision D-1 - the read-only check that one commit may be promoted to Production.
 *
 *   node scripts/railway/promote.mjs check --sha <40-hex commit> [--root <dir>]
 *
 * Production never deploys on its own (Deployment Manifest section 15; OD-W11-15). A promotion is
 * one commit that is on `main`, has its required `checks` green, has the owner's attestation that the Staging smoke passed at that
 * commit (the SUMMARY line, timed between the commit and the approval), and carries the owner's recorded approval: one JSON record under
 * `deploy/railway/promotions/production/`, named `<UTC date>-<first 7 hex of the commit>.json`,
 * added to `main` by a pull request labelled `needs-owner` that the repository owner merged (only
 * the owner merges a `needs-owner` pull request; the merge is the approval). The record:
 *
 *   {
 *     "environment": "production",
 *     "commit": "<40 hex>",
 *     "approved_by": "owner",                       // a role; the repository is public
 *     "approved_at": "YYYY-MM-DDTHH:MM:SSZ",
 *     "staging_smoke": "<the SUMMARY line of smoke.mjs --environment staging at this commit>",
 *     "rollback_to": "<40 hex: the commit Production runs now>" | null   // null: the first release
 *   }
 *
 * Every read is `gh api --method GET` with the local login (no token is added); this tool deploys
 * nothing and writes nothing. On success it prints the promotion steps in order (D-5). Exit codes:
 * 0 every check passed; 1 a check failed (not on `main`, `checks` not green, a Staging smoke for
 * another commit or not a pass, the record not merged as an owner approval); 2 refused or ambiguous
 * (usage, no record, two records, a malformed record, `gh` not logged in, an unreadable answer).
 * Never 0 on ambiguity.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { createGhRunner, createGitRunner, latestCheckRun } from './smoke.mjs';

const TAG = 'railway-promote';

/** Where the approval records live, relative to the repository root. */
export const PROMOTIONS_DIR = 'deploy/railway/promotions/production';

/** The label only the owner merges (operating model; FIX-DEP-008 D-1). */
export const OWNER_LABEL = 'needs-owner';

/** The required CI check (FIX-DEP-006). */
const CI_CHECK = 'checks';

const FULL_SHA = /^[0-9a-f]{40}$/;
const UTC_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const RECORD_NAME = /^(\d{4}-\d{2}-\d{2})-([0-9a-f]{7})\.json$/;
const RECORD_KEYS = Object.freeze([
  'environment',
  'commit',
  'approved_by',
  'approved_at',
  'staging_smoke',
  'rollback_to',
]);
/** The Staging smoke's SUMMARY line (`summaryLine` of `smoke.mjs`), passing. */
const SMOKE_PASS =
  /^railway-smoke SUMMARY environment=staging sha=([0-9a-f]{40}) result=PASS passed=(\d+) failed=0 refused=0(?: proven_skips=\d+)? at=(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)$/;

/** A refusal or an ambiguity: exit 2. */
class Refusal extends Error {
  constructor(message) {
    super(message);
    this.exitCode = 2;
  }
}

/** A failed check: exit 1. */
class Failure extends Error {
  constructor(message) {
    super(message);
    this.exitCode = 1;
  }
}

/** Whether `text` is a real UTC instant at second precision. */
function isUtcSecond(text) {
  if (typeof text !== 'string' || !UTC_SECOND.test(text)) return false;
  const parsed = new Date(text);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().replace(/\.000Z$/, 'Z') === text;
}

/**
 * The problems of one approval record for `sha` (an empty list when it is well formed). Names the
 * field, never a value beyond the commit.
 */
export function recordProblems(record, sha, fileName) {
  const problems = [];
  if (typeof record !== 'object' || record === null || Array.isArray(record)) {
    return ['the record is not a JSON object'];
  }
  const keys = Object.keys(record).sort();
  const expected = [...RECORD_KEYS].sort();
  if (keys.join(',') !== expected.join(',')) {
    problems.push(`the record must hold exactly ${RECORD_KEYS.join(', ')}`);
  }
  if (record.environment !== 'production') problems.push('environment is not "production"');
  if (record.commit !== sha) problems.push('commit is not the commit being promoted');
  if (record.approved_by !== 'owner') problems.push('approved_by is not "owner"');
  if (!isUtcSecond(record.approved_at))
    problems.push('approved_at is not a UTC time (YYYY-MM-DDTHH:MM:SSZ)');
  const name = RECORD_NAME.exec(fileName ?? '');
  if (name === null || name[2] !== sha.slice(0, 7)) {
    problems.push('the file name is not <UTC date>-<first 7 hex of the commit>.json');
  } else if (isUtcSecond(record.approved_at) && record.approved_at.slice(0, 10) !== name[1]) {
    problems.push('the file name date is not the approved_at date');
  }
  if (
    typeof record.staging_smoke !== 'string' ||
    !record.staging_smoke.startsWith('railway-smoke SUMMARY ')
  ) {
    problems.push('staging_smoke is not a smoke SUMMARY line');
  }
  if (
    record.rollback_to !== null &&
    !(typeof record.rollback_to === 'string' && FULL_SHA.test(record.rollback_to))
  ) {
    problems.push('rollback_to is neither a full commit nor null');
  } else if (record.rollback_to === sha) {
    problems.push('rollback_to is the commit being promoted');
  }
  return problems;
}

/** The Staging smoke line's verdict for `sha`: `undefined` when it is a pass at that commit. */
export function smokeProblem(line, sha) {
  const match = SMOKE_PASS.exec(line);
  if (match === null)
    return 'the Staging smoke line is not a passing staging SUMMARY (result=PASS, failed=0, refused=0)';
  if (match[1] !== sha) return 'the Staging smoke passed at another commit';
  if (Number(match[2]) === 0) return 'the Staging smoke passed no check';
  return undefined;
}

/**
 * The smoke line is the owner's attestation, not a proof of a run (review finding 6); its time must
 * at least fall after the commit and no later than the approval.
 */
export function smokeTimeProblem(line, committedAt, approvedAt) {
  const at = SMOKE_PASS.exec(line)?.[3];
  if (at === undefined) return 'the Staging smoke line has no time';
  const smokeTime = Date.parse(at);
  if (Number.isNaN(Date.parse(committedAt)) || smokeTime < Date.parse(committedAt)) {
    return 'the Staging smoke time is before the commit';
  }
  if (smokeTime > Date.parse(approvedAt)) return 'the Staging smoke time is after the approval';
  return undefined;
}

/** The repository `origin` names, as `owner/name`, from an https or ssh remote URL. */
export function repositoryOfRemote(url) {
  const match = /github\.com[:/]([A-Za-z0-9-]+\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(
    String(url).trim(),
  );
  return match?.[1];
}

function ghJson(gh, path) {
  const result = gh(['api', '--method', 'GET', path]);
  if (result.status !== 0)
    throw new Refusal(`gh api GET ${path.split('?')[0]} failed (is gh logged in?)`);
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Refusal(`gh api GET ${path.split('?')[0]} returned output that is not JSON`);
  }
}

/** The repository every code service of the Staging manifest deploys from (exactly one). */
export function repositoryOf(manifest) {
  const repos = new Set(
    (manifest?.services ?? [])
      .map((service) => service?.source?.repo)
      .filter((repo) => typeof repo === 'string'),
  );
  if (repos.size !== 1)
    throw new Refusal('the Staging manifest does not name exactly one repository');
  const [repo] = repos;
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo))
    throw new Refusal('the repository name is malformed');
  return repo;
}

/** The one approval record for `sha` on `main`: its file name and parsed body. */
function findRecord(gh, repo, sha) {
  const listing = ghJson(gh, `repos/${repo}/contents/${PROMOTIONS_DIR}?ref=main`);
  if (!Array.isArray(listing)) throw new Refusal(`${PROMOTIONS_DIR} on main is not a directory`);
  const short = sha.slice(0, 7);
  const candidates = listing.filter(
    (entry) =>
      entry?.type === 'file' &&
      typeof entry.name === 'string' &&
      entry.name.endsWith(`-${short}.json`),
  );
  if (candidates.length === 0) {
    throw new Refusal(
      `no owner approval is recorded on main for ${sha} (${PROMOTIONS_DIR}/<date>-${short}.json)`,
    );
  }
  if (candidates.length > 1)
    throw new Refusal(`more than one approval record names ${short}; ambiguous`);
  const [entry] = candidates;
  if (!RECORD_NAME.test(entry.name)) {
    throw new Refusal(
      `the approval record ${entry.name} is not named <UTC date>-<first 7 hex>.json`,
    );
  }
  const file = ghJson(gh, `repos/${repo}/contents/${PROMOTIONS_DIR}/${entry.name}?ref=main`);
  if (file?.encoding !== 'base64' || typeof file.content !== 'string') {
    throw new Refusal(`the approval record ${entry.name} cannot be read`);
  }
  let record;
  try {
    record = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
  } catch {
    throw new Refusal(`the approval record ${entry.name} is not JSON`);
  }
  return { name: entry.name, record };
}

/** The record reached `main` through one merged `needs-owner` pull request the repository owner merged. */
function approvalMerge(gh, repo, name) {
  const owner = repo.split('/')[0];
  const history = ghJson(
    gh,
    `repos/${repo}/commits?sha=main&path=${PROMOTIONS_DIR}/${name}&per_page=100`,
  );
  if (!Array.isArray(history) || history.length === 0)
    throw new Refusal(`no main commit adds ${name}`);
  if (history.length > 1)
    throw new Failure(`${name} was changed after it was added; an approval is never edited`);
  const added = history[0]?.sha;
  if (typeof added !== 'string' || !FULL_SHA.test(added))
    throw new Refusal(`the commit adding ${name} is unreadable`);
  const pulls = ghJson(gh, `repos/${repo}/commits/${added}/pulls?per_page=100`);
  const merged = (Array.isArray(pulls) ? pulls : []).filter(
    (pull) => typeof pull?.merged_at === 'string' && pull?.base?.ref === 'main',
  );
  if (merged.length !== 1)
    throw new Failure(`${name} did not reach main through exactly one merged pull request`);
  const [pull] = merged;
  const labels = (pull.labels ?? []).map((label) => label?.name);
  if (!labels.includes(OWNER_LABEL)) {
    throw new Failure(
      `the pull request that added ${name} (#${String(pull.number)}) is not labelled ${OWNER_LABEL}`,
    );
  }
  const detail = ghJson(gh, `repos/${repo}/pulls/${String(pull.number)}`);
  if (detail?.merged_by?.login !== owner) {
    throw new Failure(
      `the pull request that added ${name} (#${String(pull.number)}) was not merged by the repository owner`,
    );
  }
  return pull.number;
}

/** The promotion steps, in order (D-5), printed when every check passes. */
export function promotionSteps(record, pullNumber) {
  return [
    `approval: ${PROMOTIONS_DIR} record merged by the owner in #${String(pullNumber)} at ${record.approved_at}`,
    'backup: a fresh Production backup per the FIX-DATA-006 runbook, its time noted on the approval pull request',
    'verify: node scripts/railway/apply.mjs verify --environment production; it must pass: no service deploys by itself, nothing differs from the file (G-DEP-008-3)',
    `release: the owner (or whom OD-W11-15 names) deploys ${record.commit} to every Production service; the fixora-api pre-deploy migrates with DATABASE_MIGRATION_URL (D-2)`,
    'gate: fixora-worker and fixora-ai-worker start only when the ledger holds every bundled migration and none newer (D-3)',
    'smoke: node scripts/railway/smoke.mjs --environment production --sha <commit> (FIX-DEP-003 hand-off H-1); a failure or exit 2 stops every further promotion until fixed or reverted',
    record.rollback_to === null
      ? 'rollback: the first release has no previous commit; on failure take the services down and roll forward'
      : `rollback: no migration between ${record.rollback_to} and ${record.commit}: redeploy ${record.rollback_to}; across a migration: roll forward (deploy/railway/README.md, "Production promotion and rollback")`,
    'record: the smoke SUMMARY line and the UTC time as a comment on the approval pull request',
  ];
}

/** One check run; returns the exit code. */
export async function main(argv, deps = {}) {
  const out = deps.out ?? ((line) => console.log(line));
  const gh = deps.gh ?? createGhRunner();
  const root = deps.root ?? resolve(fileURLToPath(import.meta.url), '../../..');
  const git = deps.git ?? createGitRunner(root);
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { sha: { type: 'string' }, root: { type: 'string' } },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    out(`${TAG} ERROR ${error.message}`);
    return 2;
  }
  const [command, ...rest] = parsed.positionals;
  const sha = parsed.values.sha;
  if (command !== 'check' || rest.length > 0 || sha === undefined) {
    out(`${TAG} ERROR usage: promote.mjs check --sha <40-hex commit> [--root <dir>]`);
    return 2;
  }
  if (!FULL_SHA.test(sha)) {
    out(`${TAG} ERROR --sha must be a full 40-character lower-case hexadecimal commit`);
    return 2;
  }
  try {
    let manifest;
    try {
      manifest =
        deps.manifest ??
        JSON.parse(
          readFileSync(resolve(parsed.values.root ?? root, 'deploy/railway/staging.json'), 'utf8'),
        );
    } catch {
      throw new Refusal('the Staging manifest cannot be read');
    }
    const repo = repositoryOf(manifest);
    // review finding 5: the manifest of this checkout must name the repository `origin` is
    const remote = git(['remote', 'get-url', 'origin']);
    if (remote.status !== 0 || repositoryOfRemote(remote.stdout) !== repo) {
      throw new Refusal(`the Staging manifest names ${repo}, which is not this checkout's origin`);
    }
    if (gh(['auth', 'status']).status !== 0) throw new Refusal('gh is not logged in');

    const { name, record } = findRecord(gh, repo, sha);
    const problems = recordProblems(record, sha, name);
    if (problems.length > 0)
      throw new Refusal(`the approval record ${name} is malformed: ${problems.join('; ')}`);

    const comparison = ghJson(gh, `repos/${repo}/compare/${sha}...main`);
    if (comparison?.status !== 'ahead' && comparison?.status !== 'identical') {
      throw new Failure(`${sha} is not on main (comparison ${String(comparison?.status)})`);
    }
    const run = latestCheckRun(
      ghJson(gh, `repos/${repo}/commits/${sha}/check-runs?check_name=${CI_CHECK}&per_page=100`),
    );
    if (
      run === undefined ||
      run.app?.slug !== 'github-actions' ||
      run.status !== 'completed' ||
      run.conclusion !== 'success'
    ) {
      throw new Failure(`the ${CI_CHECK} check of ${sha} is not green`);
    }
    const smoke = smokeProblem(record.staging_smoke, sha);
    if (smoke !== undefined) throw new Failure(smoke);
    const commit = ghJson(gh, `repos/${repo}/commits/${sha}`);
    const when = smokeTimeProblem(
      record.staging_smoke,
      commit?.commit?.committer?.date,
      record.approved_at,
    );
    if (when !== undefined) throw new Failure(when);
    if (record.rollback_to !== null) {
      const back = ghJson(gh, `repos/${repo}/compare/${record.rollback_to}...${sha}`);
      if (back?.status !== 'ahead') {
        throw new Failure(`rollback_to ${record.rollback_to} is not an ancestor of ${sha}`);
      }
    }
    const pullNumber = approvalMerge(gh, repo, name);

    out(`${TAG} PASS ${sha} may be promoted to Production; the steps, in order:`);
    promotionSteps(record, pullNumber).forEach((step, index) =>
      out(`${TAG}   ${String(index + 1)}. ${step}`),
    );
    return 0;
  } catch (error) {
    if (!(error instanceof Refusal) && !(error instanceof Failure)) throw error;
    out(`${TAG} ${error.exitCode === 1 ? 'FAIL' : 'REFUSED'} ${error.message}`);
    return error.exitCode;
  }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.log(`${TAG} ERROR ${error instanceof Error ? error.message : 'unexpected failure'}`);
      process.exitCode = 2;
    },
  );
}
