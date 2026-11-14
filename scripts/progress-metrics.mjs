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
 * A commit whose subject starts with a requirement ID but which changed only documents (a planning
 * note, not implementation) is declared as `not_implementation: <sha>` (comma-separated full SHAs).
 * It stays in history and is no longer evidence. A declared commit that is not on main, or that
 * touched anything outside `docs/`, is reported as NOT_IMPLEMENTATION_INVALID and excludes nothing,
 * so the declaration can never hide code.
 *
 * One source for the plan, one for the evidence. The catalog, the list of requirement files, their
 * working statuses and the execution sequences are read from the working tree, which is the pull
 * request's own tree: a pull request that adds a catalog row together with its requirement file
 * is counted consistently. Everything that proves progress (the main SHA, each requirement's
 * status on main, commit reachability, rollbacks and accepted ADRs) is read from the main ref. A
 * requirement on main never disappears from the evidence by deleting its file in the tree: every
 * requirement file on main is still checked against main (merged commits, BLOCKED, IN_PROGRESS),
 * and a deleted file is itself a discrepancy unless main holds it READY with no implementation
 * commit (DONE_REQUIREMENT_FILE_MISSING when DONE on main, REQUIREMENT_FILE_MISSING otherwise).
 *
 * Next requirement: the current wave is the lowest wave that has an execution sequence
 * (docs/execution/wave-N/execution-sequence.md) and a requirement that is not DONE. `next` is the
 * first row of that sequence, in sequence order, that is NOT STARTED and whose dependencies are all
 * met: a FIX-* dependency when it is DONE, an ADR-NNNN dependency only when docs/adr/ADR-NNNN-*.md
 * exists on main with `**Status:** Accepted`. Anything else is unmet. With no such row, or no
 * current wave, `next` is none.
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
export const EXECUTION_DIR = 'docs/execution';
export const ADR_DIR = 'docs/adr';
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

/**
 * Extracts the status token from a requirement file (`**Status:** DONE`, `**Status:** IN_PROGRESS
 * (...)`). The catalog and human writing both spell multi-word statuses with a space
 * (`IN PROGRESS`), so inner spaces are accepted and normalised to underscores; a trailing
 * space (markdown line break) never joins the token because it must end on a letter.
 */
export function parseRequirementStatus(text) {
  const match = /^\*\*Status:\*\*\s*([A-Z][A-Z_ ]*[A-Z]|[A-Z])/m.exec(text);
  return match ? match[1].replace(/ /g, '_') : null;
}

/** The execution sequence of a wave. */
export const sequencePath = (wave) => `${EXECUTION_DIR}/wave-${wave}/execution-sequence.md`;

/**
 * Parses an execution-sequence table (`| Seq | Requirement | Title | Dependencies |`, the same four
 * columns in every wave) into ordered rows with dependencies. Dependencies are requirement IDs and
 * `ADR-NNNN` identifiers; `-` means none.
 */
export function parseSequence(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const match =
      /^\|\s*(\d+)\s*\|\s*`(FIX-[A-Z]+-\d+[A-Z]?)`\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|\s*$/.exec(line);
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

/** The ADR status token (`**Status:** Accepted`, `**Status:** Proposed (...)`), lower-cased. */
export function parseAdrStatus(text) {
  const match = /^\*\*Status:\*\*\s*([A-Za-z]+)/m.exec(text);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Whether one sequence dependency is met: a requirement when it is DONE, an ADR only when it is
 * accepted. Any other token is unmet, so an unrecognised dependency never makes a row eligible.
 */
export function dependencyMet(dep, doneIds, acceptedAdrs) {
  if (/^FIX-[A-Z]+-\d+[A-Z]?$/.test(dep)) return doneIds.has(dep);
  if (/^ADR-\d{4}$/.test(dep)) return acceptedAdrs.has(dep);
  return false;
}

/**
 * The current wave: the lowest wave with an execution sequence that still has a requirement not
 * DONE, counting both the catalog's rows for that wave and the sequence's rows. Null when every
 * sequenced wave is complete.
 */
export function selectCurrentWave(sequences, catalog, doneIds) {
  for (const { wave, rows } of [...sequences].sort((a, b) => a.wave - b.wave)) {
    const ids = [
      ...catalog.filter((entry) => entry.wave === wave).map((entry) => entry.id),
      ...rows.map((row) => row.id),
    ];
    if (ids.some((id) => !doneIds.has(id))) return wave;
  }
  return null;
}

/**
 * The next requirement: the first row, in sequence order, that is NOT STARTED and whose
 * dependencies are all met. Null when no row is eligible.
 */
export function selectNext(rows, lifecycleOf, doneIds, acceptedAdrs) {
  return (
    [...rows]
      .sort((a, b) => a.sequence - b.sequence)
      .find(
        (row) =>
          lifecycleOf(row.id) === LIFECYCLE.NOT_STARTED &&
          row.deps.every((dep) => dependencyMet(dep, doneIds, acceptedAdrs)),
      )?.id ?? null
  );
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
 * Parses the report's `not_implementation:` claim: comma-separated full commit SHAs, or `none`.
 * Malformed entries are a usage error, never silently ignored.
 */
export function parseNotImplementation(value) {
  if (value === undefined || value === '' || value === 'none') return [];
  return value.split(',').map((item) => {
    if (!/^[0-9a-f]{40}$/.test(item.trim()))
      throw new Error(`invalid not_implementation entry: ${JSON.stringify(item.trim())}`);
    return item.trim();
  });
}

/**
 * The declared commits that really are documents only and on main. Anything else is returned as
 * invalid and excludes nothing.
 */
export function notImplementationCommits(root, ref, shas) {
  const excluded = new Set();
  const invalid = [];
  for (const sha of shas) {
    if (tryGit(root, ['merge-base', '--is-ancestor', sha, ref]) === null) {
      invalid.push({ sha, reason: `not reachable from ${ref}` });
      continue;
    }
    const files = (tryGit(root, ['show', '--format=', '--name-only', sha]) ?? '')
      .split('\n')
      .filter(Boolean);
    if (files.length === 0 || files.some((file) => !file.startsWith('docs/'))) {
      invalid.push({ sha, reason: 'changed something other than documents' });
      continue;
    }
    excluded.add(sha);
  }
  return { excluded, invalid };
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
        if (/^FIX-[A-Z]+-\d+[A-Z]?\.md$/.test(name))
          files.push(`${REQUIREMENTS_DIR}/${wave.name}/${name}`);
      }
    }
    return files.sort();
  }
  const listing = tryGit(root, ['ls-tree', '-r', '--name-only', ref, REQUIREMENTS_DIR]);
  return listing
    ? listing
        .split('\n')
        .filter((path) => /\/FIX-[A-Z]+-\d+[A-Z]?\.md$/.test(path))
        .sort()
    : [];
}

function readAt(root, ref, path) {
  if (ref === null)
    return existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null;
  return tryGit(root, ['show', `${ref}:${path}`]);
}

const idOf = (path) => /(FIX-[A-Z]+-\d+[A-Z]?)\.md$/.exec(path)[1];

/** Waves with an execution sequence in the working tree, in ascending order. */
function listSequenceWaves(root) {
  const dir = join(root, EXECUTION_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .map((entry) => (entry.isDirectory() ? /^wave-(\d+)$/.exec(entry.name) : null))
    .filter((match) => match && existsSync(join(root, sequencePath(Number(match[1])))))
    .map((match) => Number(match[1]))
    .sort((a, b) => a - b);
}

/**
 * ADRs accepted on `ref`: `docs/adr/ADR-NNNN-*.md` whose single status is Accepted. Two files with
 * the same number are ambiguous and count as not accepted.
 */
export function acceptedAdrs(root, ref) {
  const listing = tryGit(root, ['ls-tree', '--name-only', ref, `${ADR_DIR}/`]) ?? '';
  const files = new Map();
  for (const path of listing.split('\n')) {
    const match = new RegExp(`^${ADR_DIR}/(ADR-\\d{4})-[^/]+\\.md$`).exec(path);
    if (match) files.set(match[1], [...(files.get(match[1]) ?? []), path]);
  }
  const accepted = new Set();
  for (const [id, paths] of files) {
    if (paths.length !== 1) continue;
    const text = readAt(root, ref, paths[0]);
    if (text && parseAdrStatus(text) === 'accepted') accepted.add(id);
  }
  return accepted;
}

/** Computes the full metrics view for the repository at `root`. */
export function compute(root, options = {}) {
  const main = resolveMainRef(root, options.main);
  // The plan (catalog, requirement files, sequences) comes from the working tree; the evidence
  // (status on main, reachability, rollbacks, accepted ADRs) from the main ref.
  const catalogText = readAt(root, null, CATALOG_PATH);
  if (!catalogText) throw new Error(`${CATALOG_PATH} not found in the working tree`);
  const catalog = parseCatalog(catalogText);
  const catalogById = new Map(catalog.map((entry) => [entry.id, entry]));

  // A requirement is matched on main by its ID, so moving its file to another wave folder keeps
  // its evidence.
  const mainPathById = new Map(listRequirementFiles(root, main.ref).map((p) => [idOf(p), p]));
  const paths = listRequirementFiles(root, null);
  const discrepancies = [];
  const requirements = [];
  const treeIds = new Set();
  for (const path of paths) {
    const id = idOf(path);
    if (treeIds.has(id))
      discrepancies.push({
        code: 'DUPLICATE_REQUIREMENT_FILE',
        id,
        message: `${path} duplicates another requirement file for ${id}`,
      });
    treeIds.add(id);
  }
  // Every requirement on main stays in the evidence even when the tree deleted its file: the IDs
  // checked are the union of main's and the tree's, a main-only ID read from main's path.
  const checked = [
    ...paths.map((path) => ({ id: idOf(path), path, inTree: true })),
    ...[...mainPathById]
      .filter(([id]) => !treeIds.has(id))
      .map(([id, path]) => ({ id, path, inTree: false })),
  ];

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

  const declared = notImplementationCommits(
    root,
    main.ref,
    options.notImplementation ??
      parseNotImplementation(parseReportClaims(reportText)?.not_implementation),
  );
  for (const item of declared.invalid) {
    discrepancies.push({
      code: 'NOT_IMPLEMENTATION_INVALID',
      id: item.sha.slice(0, 7),
      message: `not_implementation entry ${item.sha} rejected: ${item.reason}`,
    });
  }
  const notEvidence = new Set([...rolledBack.excluded, ...declared.excluded]);

  const seen = new Set();
  for (const { id, path, inTree } of checked) {
    if (seen.has(id)) continue;
    seen.add(id);
    const mainPath = mainPathById.get(id);
    const mainText = mainPath ? readAt(root, main.ref, mainPath) : null;
    const worktreeText = inTree ? readAt(root, null, path) : null;
    const mainStatus = mainText ? parseRequirementStatus(mainText) : null;
    const worktreeStatus = worktreeText ? parseRequirementStatus(worktreeText) : null;
    const mergedCommits = implementationCommits(root, main.ref, id, notEvidence);
    const lifecycle = classify({ mainStatus, worktreeStatus, mergedCommits });
    const entry = catalogById.get(id);
    if (!entry && inTree)
      discrepancies.push({ code: 'NOT_IN_CATALOG', id, message: `${path} has no catalog entry` });
    // A file deleted in the tree may only drop a requirement that main holds as READY with no
    // implementation commit; anything with progress on main is a discrepancy.
    if (!inTree && mainStatus === 'DONE')
      discrepancies.push({
        code: 'DONE_REQUIREMENT_FILE_MISSING',
        id,
        message: `${path} is DONE on ${main.ref} but has no requirement file in the working tree`,
      });
    else if (!inTree && (mainStatus !== 'READY' || mergedCommits.length > 0))
      discrepancies.push({
        code: 'REQUIREMENT_FILE_MISSING',
        id,
        message: `${path} is ${mainStatus ?? 'unparsed'} on ${main.ref}${mergedCommits.length ? ' with a reachable implementation commit' : ''} but has no requirement file in the working tree`,
      });
    if (mainStatus === 'DONE' && mergedCommits.length === 0) {
      discrepancies.push({
        code: 'DONE_WITHOUT_REACHABLE_COMMIT',
        id,
        message: `status DONE on ${main.ref} but no implementation commit is reachable`,
      });
    }
    // Closure in flight: a tree whose own status closes the requirement (DONE, IN_PROGRESS or
    // BLOCKED) is the closing pull request, so the main-side mismatch is not reported against it —
    // otherwise a merge that landed with READY (the FIX-FUL-004 incident of 2026-11-14) deadlocks
    // every pull request, including the one that repairs the status. On main's own runs the tree
    // and the ref are the same text, so the discrepancy stays fully enforced there.
    if (
      mergedWithoutClosure(mainStatus, mergedCommits.length) &&
      mergedWithoutClosure(worktreeStatus ?? mainStatus, mergedCommits.length)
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

  // Next: in the current wave's sequence, the first row that is not started and whose
  // dependencies are all met (requirements DONE, ADRs accepted on main).
  const doneIds = new Set(done.map((requirement) => requirement.id));
  const sequences = listSequenceWaves(root).map((wave) => ({
    wave,
    rows: parseSequence(readAt(root, null, sequencePath(wave)) ?? ''),
  }));
  const currentWave = selectCurrentWave(sequences, catalog, doneIds);
  const currentRows = sequences.find((sequence) => sequence.wave === currentWave)?.rows ?? [];
  const adrs = acceptedAdrs(root, main.ref);
  const next = selectNext(
    currentRows,
    (id) => byId.get(id)?.lifecycle ?? LIFECYCLE.NOT_STARTED,
    doneIds,
    adrs,
  );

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
    currentWave,
    next,
    acceptedAdrs: [...adrs].sort(),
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
    `current wave: ${metrics.currentWave ?? 'none'} | last completed: ${metrics.lastCompleted ?? 'none'} | next: ${metrics.next ?? 'none'}`,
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
