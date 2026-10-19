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
 *      main (git ancestry) and changes non-documentation material. Merge-commit messages are never relied upon, and a commit that exists
 *      only on a feature branch is not reachable from main and therefore never counts.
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
 * requirement ID (commit convention: requirement ID first), and at least one changed path is not
 * documentation. A plan-only commit is not implementation, even when its subject has the prefix.
 * Merge and empty commits never qualify, even with a forged requirement-prefixed subject.
 */
export function implementationCommits(root, ref, id) {
  const out = tryGit(root, [
    'log',
    ref,
    '--no-merges',
    '--format=%H %s',
    '--fixed-strings',
    `--grep=${id}`,
  ]);
  if (!out) return [];
  const prefix = new RegExp(`^${id}(?![\\w-])`);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [sha, ...rest] = line.split(' ');
      return { sha, subject: rest.join(' ') };
    })
    .filter((commit) => prefix.test(commit.subject))
    .filter((commit) => {
      // Read committed paths, never the feature branch's working tree or the English subject.
      // Fail on a git error rather than turning missing evidence into a successful empty scan.
      const paths = git(root, [
        'diff-tree',
        '--root',
        '--no-commit-id',
        '--name-only',
        '-r',
        '-z',
        commit.sha,
      ])
        .split('\0')
        .filter(Boolean);
      return paths.some(
        (path) =>
          !path.startsWith('docs/') &&
          !/\.(?:md|mdx|rst)$/i.test(path) &&
          !/(?:^|\/)(?:README|CHANGELOG|CLAUDE|AGENTS|CONTRIBUTING|LICENSE)(?:\.[^/]*)?$/i.test(
            path,
          ),
      );
    });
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

  for (const path of paths) {
    const id = idOf(path);
    const mainText = readAt(root, main.ref, path);
    const worktreeText = readAt(root, null, path);
    const mainStatus = mainText ? parseRequirementStatus(mainText) : null;
    const worktreeStatus = worktreeText ? parseRequirementStatus(worktreeText) : null;
    const mergedCommits = implementationCommits(root, main.ref, id);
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
    // A real implementation commit may be partial. Never infer DONE from its existence alone.
    // An explicitly in-progress/blocked requirement can truthfully contain merged implementation.
    if (
      mainStatus &&
      !['DONE', 'IN_PROGRESS', 'BLOCKED'].includes(mainStatus) &&
      mergedCommits.length > 0
    ) {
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

/** A report merge cannot cite its own future SHA. Accept only report-only main descendants. */
export function reportSnapshotIsCurrent(root, snapshot, mainSha) {
  if (!/^[a-f0-9]{40}$/.test(snapshot ?? '') || !/^[a-f0-9]{40}$/.test(mainSha ?? '')) return false;
  // Resolve both exact objects and ancestry; never accept a branch-only or invented snapshot.
  if (tryGit(root, ['rev-parse', '--verify', `${snapshot}^{commit}`]) !== snapshot) return false;
  if (tryGit(root, ['rev-parse', '--verify', `${mainSha}^{commit}`]) !== mainSha) return false;
  if (tryGit(root, ['merge-base', '--is-ancestor', snapshot, mainSha]) === null) return false;
  const commits = tryGit(root, ['rev-list', `${snapshot}..${mainSha}`]);
  if (commits === null) return false;
  for (const commit of commits.split('\n').filter(Boolean)) {
    // Inspect every commit, including each merge parent. An endpoint diff would miss reverted
    // code/status changes. Disable rename detection so a move cannot hide a non-report path.
    const paths = tryGit(root, [
      'diff-tree',
      '--root',
      '--no-commit-id',
      '--name-only',
      '--no-renames',
      '-m',
      '-r',
      '-z',
      commit,
    ]);
    if (paths === null || paths.split('\0').some((path) => path && path !== REPORT_PATH))
      return false;
  }
  return true;
}

/** Compares the report's claims with computed metrics. Returns an array of failures. */
export function checkReport(text, metrics, options = {}) {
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
  const snapshotIsCurrent = options.root
    ? reportSnapshotIsCurrent(options.root, claims.main_sha, metrics.main.sha)
    : claims.main_sha === metrics.main.sha;
  if (!snapshotIsCurrent)
    failures.push({
      code: 'PROGRESS_REPORT_STALE',
      message: 'main_sha is not current main or a verified report-only ancestor',
    });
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
  const visibleText = text.replace(/<!--[\s\S]*?-->/g, '');
  if (!claims.main_sha || !visibleText.includes(claims.main_sha)) {
    failures.push({
      code: 'PROGRESS_REPORT_STALE',
      message: 'visible report header does not cite the full main snapshot SHA',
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
  const metrics = compute(root, { main: values.main });

  if (values.check) {
    const reportPath = join(root, positionals[0] ?? REPORT_PATH);
    if (!existsSync(reportPath)) {
      console.error(`progress-metrics FAIL PROGRESS_REPORT_MISSING ${reportPath}`);
      return 1;
    }
    const failures = [
      ...checkReport(readFileSync(reportPath, 'utf8'), metrics, { root }),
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
