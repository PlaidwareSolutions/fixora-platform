#!/usr/bin/env node
/**
 * Fixora progress metrics (governance tooling).
 *
 * Derives factual development-progress metrics from authoritative repository evidence and checks
 * the co-founder progress report against them. Zero third-party dependencies; git is invoked
 * through the command line.
 *
 *   node scripts/progress-metrics.mjs [--main <ref>] [--json]
 *   node scripts/progress-metrics.mjs --check [<report path>] [--main <ref>]
 *
 * Founder-facing DONE requires BOTH of the following, evaluated against the authoritative main
 * ref (default: origin/main when it exists, otherwise main):
 *   a. the requirement file as present on main has `**Status:** DONE`; and
 *   b. an implementation commit whose subject starts with the requirement ID is reachable from
 *      main (git ancestry). Merge-commit messages are never relied upon, and a commit that exists
 *      only on a feature branch is not reachable from main and therefore never counts.
 *
 * A merged implementation commit is a discrepancy only when the requirement's status on main denies
 * it (READY): IN_PROGRESS and BLOCKED are interim states a merged requirement may legitimately hold.
 *
 * A governed rollback is declared in the report's claims block as `rollbacks: <revert>=<base>`
 * (comma-separated pairs of commit SHAs). Each names a commit on main whose tree deliberately
 * reset main to an earlier commit's tree (PR #59 reverted main to de82920). Implementation commits
 * that the rollback undid (reachable from the revert's parent, not from the base) stay in history
 * but are no longer evidence. A declaration whose trees do not match, or whose revert is not on
 * main, is reported as ROLLBACK_INVALID and excludes nothing.
 *
 * Exit codes: 0 ok, 1 check failures or evidence discrepancies, 2 usage or git error.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const CATALOG_PATH = 'docs/06-build/master-requirements-catalog.yaml';
export const REQUIREMENTS_DIR = 'docs/requirements';
export const SEQUENCE_PATH = 'docs/execution/wave-0/execution-sequence.md';
export const REPORT_PATH = 'docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md';

/** Lifecycle of a requirement as seen from the repository. */
export const LIFECYCLE = Object.freeze({
  DONE: 'DONE',
  AWAITING_MERGE: 'IMPLEMENTED / AWAITING MERGE',
  IN_PROGRESS: 'IN PROGRESS',
  NOT_STARTED: 'NOT STARTED',
  BLOCKED: 'BLOCKED',
});

/** The four executive-dashboard statuses. */
export function dashboardStatus(lifecycle) {
  if (lifecycle === LIFECYCLE.DONE) return 'DONE';
  if (lifecycle === LIFECYCLE.BLOCKED) return 'BLOCKED';
  if (lifecycle === LIFECYCLE.AWAITING_MERGE || lifecycle === LIFECYCLE.IN_PROGRESS)
    return 'IN PROGRESS';
  return 'NOT STARTED';
}

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd();
}

function tryGit(root, args) {
  try {
    return git(root, args);
  } catch {
    return null;
  }
}

/** Parses the flat catalog YAML list, including multi-line quoted scalars. */
export function parseCatalog(text) {
  const entries = [];
  for (const block of text.split(/\n- id: /).slice(1)) {
    const lines = block.split('\n');
    const entry = { id: lines[0].trim() };
    let key = null;
    for (const line of lines.slice(1)) {
      const field = /^ {2}([\w-]+): ?(.*)$/.exec(line);
      if (field) {
        key = field[1];
        entry[key] = field[2];
      } else if (key && /^ {3,}\S/.test(line)) {
        entry[key] = `${entry[key]} ${line.trim()}`;
      }
    }
    for (const name of Object.keys(entry)) {
      if (typeof entry[name] === 'string') {
        entry[name] = entry[name]
          .trim()
          .replace(/^'(.*)'$/s, '$1')
          .replace(/^"(.*)"$/s, '$1');
      }
    }
    entry.wave = Number(entry.wave);
    entries.push(entry);
  }
  return entries;
}

/** Extracts the status token from a requirement file (`**Status:** DONE`, `**Status:** IN_PROGRESS (...)`). */
export function parseRequirementStatus(text) {
  const match = /^\*\*Status:\*\*\s*([A-Z][A-Z_]*)/m.exec(text);
  return match ? match[1] : null;
}

/** Parses the Wave 0 execution-sequence table into ordered rows with dependencies. */
export function parseSequence(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const match = /^\|\s*(\d+)\s*\|\s*`(FIX-[A-Z]+-\d+)`\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|\s*$/.exec(
      line,
    );
    if (!match) continue;
    const deps =
      match[4] === '-'
        ? []
        : match[4]
            .replace(/`/g, '')
            .split(',')
            .map((d) => d.trim())
            .filter(Boolean);
    rows.push({ sequence: Number(match[1]), id: match[2], title: match[3], deps });
  }
  return rows;
}

/** Resolves the authoritative main ref: the requested ref, else origin/main, else main. */
export function resolveMainRef(root, requested) {
  const candidates = requested ? [requested] : ['origin/main', 'main'];
  for (const ref of candidates) {
    const sha = tryGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (sha) return { ref, sha };
  }
  throw new Error(`no usable main ref among: ${candidates.join(', ')}`);
}

/**
 * Implementation commits for a requirement that are reachable from `ref`: subject starts with the
 * requirement ID (commit convention: requirement ID first). Merge commits never qualify because
 * their subjects start with "Merge".
 */
export function implementationCommits(root, ref, id, excluded = new Set()) {
  const out = tryGit(root, ['log', ref, '--format=%H %s', '--fixed-strings', `--grep=${id}`]);
  if (!out) return [];
  const prefix = new RegExp(`^${id}(?![\\w-])`);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, ...rest] = line.split(' ');
      return { sha, subject: rest.join(' ') };
    })
    .filter((commit) => prefix.test(commit.subject) && !excluded.has(commit.sha));
}

/**
 * Parses the report's `rollbacks:` claim: comma-separated `<revert-sha>=<base-sha>` pairs, or
 * `none`. Malformed entries are a usage error, never silently ignored.
 */
export function parseRollbacks(value) {
  if (value === undefined || value === '' || value === 'none') return [];
  return value.split(',').map((item) => {
    const match = /^([0-9a-f]{7,40})=([0-9a-f]{7,40})$/.exec(item.trim());
    if (!match) throw new Error(`invalid rollbacks entry: ${JSON.stringify(item.trim())}`);
    return { revert: match[1], base: match[2] };
  });
}

/**
 * Commits a declared rollback removed from main's effective content: everything reachable from
 * the revert commit's parent but not from the base. A declaration counts only when the revert
 * commit is reachable from `ref` and its tree equals the base commit's tree, which is exactly what
 * "reverted main to <base>" means; anything else is returned as invalid and excludes nothing.
 */
export function rolledBackCommits(root, ref, rollbacks) {
  const excluded = new Set();
  const invalid = [];
  for (const { revert, base } of rollbacks) {
    const revertSha = tryGit(root, ['rev-parse', '--verify', '--quiet', `${revert}^{commit}`]);
    const baseSha = tryGit(root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
    if (!revertSha || !baseSha) {
      invalid.push({ revert, base, reason: 'unknown commit' });
      continue;
    }
    if (tryGit(root, ['merge-base', '--is-ancestor', revertSha, ref]) === null) {
      invalid.push({ revert, base, reason: `revert commit is not reachable from ${ref}` });
      continue;
    }
    const revertTree = tryGit(root, ['rev-parse', `${revertSha}^{tree}`]);
    const baseTree = tryGit(root, ['rev-parse', `${baseSha}^{tree}`]);
    if (!revertTree || revertTree !== baseTree) {
      invalid.push({ revert, base, reason: 'revert tree does not equal base tree' });
      continue;
    }
    const list = tryGit(root, ['rev-list', `${baseSha}..${revertSha}^`]) ?? '';
    for (const sha of list.split('\n').filter(Boolean)) excluded.add(sha);
  }
  return { excluded, invalid };
}

/**
 * A merged implementation commit whose requirement was never closed. `IN_PROGRESS` and `BLOCKED`
 * on main are legitimate interim states for merged work (FIX-REPO-004 merged as IN_PROGRESS and was
 * closed by a later pull request; FIX-DEP-006 merged as IN_PROGRESS awaiting branch protection), so
 * only a status that denies any implementation (`READY`, or anything else) is a discrepancy.
 */
export function mergedWithoutClosure(mainStatus, mergedCount) {
  if (!mainStatus || mergedCount === 0) return false;
  return mainStatus !== 'DONE' && mainStatus !== 'IN_PROGRESS' && mainStatus !== 'BLOCKED';
}

/** Lifecycle classification from main status, working-tree status and reachable commits. */
export function classify({ mainStatus, worktreeStatus, mergedCommits }) {
  if (mainStatus === 'DONE' && mergedCommits.length > 0) return LIFECYCLE.DONE;
  if (mainStatus === 'BLOCKED' || worktreeStatus === 'BLOCKED') return LIFECYCLE.BLOCKED;
  if (mainStatus === 'DONE' || worktreeStatus === 'DONE') return LIFECYCLE.AWAITING_MERGE;
  if (mainStatus === 'IN_PROGRESS' || worktreeStatus === 'IN_PROGRESS')
    return LIFECYCLE.IN_PROGRESS;
  return LIFECYCLE.NOT_STARTED;
}

function listRequirementFiles(root, ref) {
  if (ref === null) {
    const dir = join(root, REQUIREMENTS_DIR);
    if (!existsSync(dir)) return [];
    const files = [];
    for (const wave of readdirSync(dir, { withFileTypes: true })) {
      if (!wave.isDirectory()) continue;
      for (const name of readdirSync(join(dir, wave.name))) {
        if (/^FIX-[A-Z]+-\d+\.md$/.test(name))
          files.push(`${REQUIREMENTS_DIR}/${wave.name}/${name}`);
      }
    }
    return files.sort();
  }
  const listing = tryGit(root, ['ls-tree', '-r', '--name-only', ref, REQUIREMENTS_DIR]);
  return listing
    ? listing
        .split('\n')
        .filter((path) => /\/FIX-[A-Z]+-\d+\.md$/.test(path))
        .sort()
    : [];
}

function readAt(root, ref, path) {
  if (ref === null)
    return existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null;
  return tryGit(root, ['show', `${ref}:${path}`]);
}

const idOf = (path) => /(FIX-[A-Z]+-\d+)\.md$/.exec(path)[1];

/** Computes the full metrics view for the repository at `root`. */
export function compute(root, options = {}) {
  const main = resolveMainRef(root, options.main);
  const catalogText = readAt(root, main.ref, CATALOG_PATH);
  if (!catalogText) throw new Error(`${CATALOG_PATH} not found at ${main.ref}`);
  const catalog = parseCatalog(catalogText);
  const catalogById = new Map(catalog.map((entry) => [entry.id, entry]));

  const mainFiles = listRequirementFiles(root, main.ref);
  const worktreeFiles = listRequirementFiles(root, null);
  const paths = [...new Set([...mainFiles, ...worktreeFiles])].sort();
  const discrepancies = [];
  const requirements = [];

  // Governed rollbacks come from the report being checked (the working tree copy, else main's).
  const reportPath = options.report ?? REPORT_PATH;
  const reportText = readAt(root, null, reportPath) ?? readAt(root, main.ref, REPORT_PATH) ?? '';
  const rollbacks = options.rollbacks ?? parseRollbacks(parseReportClaims(reportText)?.rollbacks);
  const rolledBack = rolledBackCommits(root, main.ref, rollbacks);
  for (const item of rolledBack.invalid) {
    discrepancies.push({
      code: 'ROLLBACK_INVALID',
      id: item.revert.slice(0, 7),
      message: `rollbacks entry ${item.revert}=${item.base} rejected: ${item.reason}`,
    });
  }

  for (const path of paths) {
    const id = idOf(path);
    const mainText = readAt(root, main.ref, path);
    const worktreeText = readAt(root, null, path);
    const mainStatus = mainText ? parseRequirementStatus(mainText) : null;
    const worktreeStatus = worktreeText ? parseRequirementStatus(worktreeText) : null;
    const mergedCommits = implementationCommits(root, main.ref, id, rolledBack.excluded);
    const lifecycle = classify({ mainStatus, worktreeStatus, mergedCommits });
    const entry = catalogById.get(id);
    if (!entry)
      discrepancies.push({ code: 'NOT_IN_CATALOG', id, message: `${path} has no catalog entry` });
    if (mainStatus === 'DONE' && mergedCommits.length === 0) {
      discrepancies.push({
        code: 'DONE_WITHOUT_REACHABLE_COMMIT',
        id,
        message: `status DONE on ${main.ref} but no implementation commit is reachable`,
      });
    }
    if (mergedWithoutClosure(mainStatus, mergedCommits.length)) {
      discrepancies.push({
        code: 'MERGED_COMMIT_WITHOUT_DONE_STATUS',
        id,
        message: `implementation commit reachable from ${main.ref} but status is ${mainStatus}`,
      });
    }
    requirements.push({
      id,
      title: entry?.title ?? null,
      wave: entry?.wave ?? null,
      path,
      mainStatus,
      worktreeStatus,
      mergedCommits: mergedCommits.map((commit) => commit.sha),
      lifecycle,
      dashboard: dashboardStatus(lifecycle),
    });
  }

  const waves = {};
  for (const entry of catalog) {
    waves[entry.wave] ??= { total: 0, done: 0, inProgress: 0, notStarted: 0, blocked: 0 };
    waves[entry.wave].total += 1;
  }
  const byId = new Map(requirements.map((requirement) => [requirement.id, requirement]));
  for (const entry of catalog) {
    const status = byId.get(entry.id)?.dashboard ?? 'NOT STARTED';
    const bucket = waves[entry.wave];
    if (status === 'DONE') bucket.done += 1;
    else if (status === 'IN PROGRESS') bucket.inProgress += 1;
    else if (status === 'BLOCKED') bucket.blocked += 1;
    else bucket.notStarted += 1;
  }

  const done = requirements.filter((requirement) => requirement.lifecycle === LIFECYCLE.DONE);
  const awaitingMerge = requirements.filter(
    (requirement) => requirement.lifecycle === LIFECYCLE.AWAITING_MERGE,
  );
  const inProgress = requirements.filter(
    (requirement) => requirement.lifecycle === LIFECYCLE.IN_PROGRESS,
  );
  const blocked = requirements.filter((requirement) => requirement.lifecycle === LIFECYCLE.BLOCKED);

  // Last completed: the DONE requirement whose implementation commit is newest in main's history.
  const order = (tryGit(root, ['rev-list', main.ref]) ?? '').split('\n');
  const position = (requirement) =>
    Math.min(...requirement.mergedCommits.map((sha) => order.indexOf(sha)));
  const lastCompleted = done.length
    ? [...done].sort((a, b) => position(a) - position(b))[0].id
    : null;

  // Next: first sequence row that is not started and whose dependencies are all DONE.
  const sequenceText =
    readAt(root, main.ref, SEQUENCE_PATH) ?? readAt(root, null, SEQUENCE_PATH) ?? '';
  const sequence = parseSequence(sequenceText);
  const doneIds = new Set(done.map((requirement) => requirement.id));
  const next =
    sequence.find(
      (row) =>
        (byId.get(row.id)?.lifecycle ?? LIFECYCLE.NOT_STARTED) === LIFECYCLE.NOT_STARTED &&
        row.deps.every((dep) => doneIds.has(dep)),
    )?.id ?? null;

  return {
    generatedAt: new Date().toISOString(),
    main,
    catalogTotal: catalog.length,
    waves,
    totals: {
      done: done.length,
      inProgress: inProgress.length + awaitingMerge.length,
      notStarted:
        catalog.length - done.length - inProgress.length - awaitingMerge.length - blocked.length,
      blocked: blocked.length,
    },
    done: done.map((requirement) => requirement.id),
    awaitingMerge: awaitingMerge.map((requirement) => requirement.id),
    inProgress: inProgress.map((requirement) => requirement.id),
    blocked: blocked.map((requirement) => requirement.id),
    lastCompleted,
    next,
    rollbacks,
    rolledBackCommits: [...rolledBack.excluded],
    requirements,
    discrepancies,
  };
}

/** Reads the machine-readable claims block the report carries in an HTML comment. */
export function parseReportClaims(text) {
  const block = /<!--\s*progress-metrics\n([\s\S]*?)-->/.exec(text);
  if (!block) return null;
  const claims = {};
  for (const line of block[1].split('\n')) {
    const match = /^([a-z_0-9]+):\s*(.*)$/.exec(line.trim());
    if (match) claims[match[1]] = match[2].trim();
  }
  return claims;
}

const listValue = (value) =>
  value === 'none' || value === '' ? [] : value.split(',').map((item) => item.trim());

/** Compares the report's claims with computed metrics. Returns an array of failures. */
export function checkReport(text, metrics) {
  const failures = [];
  const claims = parseReportClaims(text);
  if (!claims)
    return [
      {
        code: 'PROGRESS_CLAIMS_BLOCK_MISSING',
        message: 'report has no <!-- progress-metrics --> claims block',
      },
    ];
  const expect = (code, key, expected, actual) => {
    if (expected !== actual)
      failures.push({
        code,
        message: `${key}: report says ${JSON.stringify(actual)}, evidence says ${JSON.stringify(expected)}`,
      });
  };
  expect('PROGRESS_REPORT_STALE', 'main_sha', metrics.main.sha, claims.main_sha);
  expect(
    'PROGRESS_COUNT_MISMATCH',
    'catalog_total',
    String(metrics.catalogTotal),
    claims.catalog_total,
  );
  const waveTotals = Object.entries(metrics.waves)
    .map(([wave, bucket]) => `${wave}=${bucket.total}`)
    .join(',');
  expect('PROGRESS_COUNT_MISMATCH', 'wave_totals', waveTotals, claims.wave_totals);
  expect(
    'PROGRESS_COUNT_MISMATCH',
    'wave_0_done',
    String(metrics.waves[0]?.done ?? 0),
    claims.wave_0_done,
  );
  expect('PROGRESS_COUNT_MISMATCH', 'total_done', String(metrics.totals.done), claims.total_done);
  expect(
    'PROGRESS_DONE_MISMATCH',
    'done',
    metrics.done.join(','),
    listValue(claims.done ?? '').join(','),
  );
  expect(
    'PROGRESS_STATUS_MISMATCH',
    'in_progress',
    metrics.inProgress.join(','),
    listValue(claims.in_progress ?? '').join(','),
  );
  expect(
    'PROGRESS_STATUS_MISMATCH',
    'awaiting_merge',
    metrics.awaitingMerge.join(','),
    listValue(claims.awaiting_merge ?? '').join(','),
  );
  expect(
    'PROGRESS_STATUS_MISMATCH',
    'blocked',
    metrics.blocked.join(','),
    listValue(claims.blocked ?? '').join(','),
  );
  expect('PROGRESS_NEXT_MISMATCH', 'next', metrics.next ?? 'none', claims.next);
  expect(
    'PROGRESS_NEXT_MISMATCH',
    'last_completed',
    metrics.lastCompleted ?? 'none',
    claims.last_completed,
  );
  for (const id of listValue(claims.done ?? '')) {
    if (!metrics.done.includes(id))
      failures.push({
        code: 'PROGRESS_FALSE_DONE',
        message: `${id} is claimed DONE but is not merged DONE on ${metrics.main.ref}`,
      });
  }
  if (!text.includes(metrics.main.sha) && !text.includes(metrics.main.sha.slice(0, 7))) {
    failures.push({
      code: 'PROGRESS_REPORT_STALE',
      message: 'report header does not cite the main commit SHA',
    });
  }
  const visible = `${metrics.waves[0]?.done ?? 0} / ${metrics.waves[0]?.total ?? 0}`;
  if (!text.includes(visible))
    failures.push({
      code: 'PROGRESS_COUNT_MISMATCH',
      message: `dashboard does not show Wave 0 as "${visible}"`,
    });
  return failures;
}

function summary(metrics) {
  const lines = [
    `Fixora progress metrics (main ref ${metrics.main.ref} @ ${metrics.main.sha.slice(0, 7)})`,
    `catalog requirements: ${metrics.catalogTotal}`,
    `DONE ${metrics.totals.done} | IN PROGRESS ${metrics.totals.inProgress} | NOT STARTED ${metrics.totals.notStarted} | BLOCKED ${metrics.totals.blocked}`,
    '',
    'wave  total  done  in-progress  not-started  blocked',
  ];
  for (const [wave, bucket] of Object.entries(metrics.waves)) {
    lines.push(
      `${wave.padStart(4)}  ${String(bucket.total).padStart(5)}  ${String(bucket.done).padStart(4)}  ${String(bucket.inProgress).padStart(11)}  ${String(bucket.notStarted).padStart(11)}  ${String(bucket.blocked).padStart(7)}`,
    );
  }
  lines.push('', `done: ${metrics.done.join(', ') || 'none'}`);
  lines.push(`awaiting merge (branch-local): ${metrics.awaitingMerge.join(', ') || 'none'}`);
  lines.push(`in progress: ${metrics.inProgress.join(', ') || 'none'}`);
  lines.push(`blocked: ${metrics.blocked.join(', ') || 'none'}`);
  lines.push(
    `last completed: ${metrics.lastCompleted ?? 'none'} | next: ${metrics.next ?? 'none'}`,
  );
  lines.push(
    `rollbacks: ${
      metrics.rollbacks
        .map((item) => `${item.revert.slice(0, 7)}=${item.base.slice(0, 7)}`)
        .join(', ') || 'none'
    } (${metrics.rolledBackCommits.length} commits excluded from evidence)`,
  );
  for (const item of metrics.discrepancies)
    lines.push(`DISCREPANCY ${item.code} ${item.id}: ${item.message}`);
  return lines.join('\n');
}

export function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      main: { type: 'string' },
      json: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      root: { type: 'string', default: process.cwd() },
    },
    allowPositionals: true,
    strict: true,
  });
  const root = resolve(values.root);
  const metrics = compute(root, { main: values.main, report: positionals[0] });

  if (values.check) {
    const reportPath = join(root, positionals[0] ?? REPORT_PATH);
    if (!existsSync(reportPath)) {
      console.error(`progress-metrics FAIL PROGRESS_REPORT_MISSING ${reportPath}`);
      return 1;
    }
    const failures = [
      ...checkReport(readFileSync(reportPath, 'utf8'), metrics),
      ...metrics.discrepancies.map((d) => ({ code: d.code, message: `${d.id}: ${d.message}` })),
    ];
    for (const failure of failures)
      console.error(`progress-metrics FAIL ${failure.code} ${failure.message}`);
    if (failures.length === 0) {
      console.log(
        `progress-metrics OK report agrees with evidence (${metrics.main.ref} @ ${metrics.main.sha.slice(0, 7)}, ${metrics.totals.done} DONE of ${metrics.catalogTotal})`,
      );
    }
    return failures.length === 0 ? 0 : 1;
  }

  if (values.json) console.log(JSON.stringify(metrics, null, 2));
  else console.log(summary(metrics));
  return metrics.discrepancies.length === 0 ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`progress-metrics ERROR ${error.message}`);
    process.exitCode = 2;
  }
}
