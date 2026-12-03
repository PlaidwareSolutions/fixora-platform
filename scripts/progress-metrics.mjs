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
 * Since the owner's decision of 2026-11-29 a pull request that completes a requirement marks it
 * DONE itself (docs/implementation/done-in-completing-pr-plan.md). The metrics are therefore a
 * pure function of the commit being checked, `HEAD` (in CI on a pull request: GitHub's merge of
 * the pull request into current main), so what CI validates on the pull request is exactly what
 * lands on main. DONE requires BOTH:
 *   a. the requirement file in the checked tree has `**Status:** DONE`; and
 *   b. an implementation commit whose subject starts with the requirement ID is reachable from
 *      `HEAD` (git ancestry). Merge-commit messages are never evidence of DONE.
 * On main the tree, `HEAD` and main are one commit, so this is the earlier rule word for word.
 *
 * A requirement this change makes DONE (DONE in the tree, not DONE at the comparison point: the
 * merge base with main on a branch, the first parent on main) must also have a bare
 * `**Status:** DONE` (DONE_STATUS_QUALIFIED) and an implementation commit that changes something
 * outside docs/ (DONE_WITHOUT_CODE_COMMIT). Every DONE requirement needs its plan record
 * docs/implementation/<ID>-plan.md (DONE_WITHOUT_PLAN_RECORD).
 *
 * An implementation commit is a discrepancy when the tree's status denies it (READY):
 * IN_PROGRESS and BLOCKED are interim states a requirement with implementation may hold. It fails
 * the pull request that adds the commit, before the merge.
 *
 * A governed rollback is declared in the report's claims block as `rollbacks: <revert>=<base>`
 * (comma-separated pairs of commit SHAs). Each names a commit whose tree deliberately reset main
 * to an earlier commit's tree (PR #59 reverted main to de82920). Implementation commits that the
 * rollback undid (reachable from the revert's parent, not from the base) stay in history but are
 * no longer evidence. A declaration whose trees do not match, or whose revert is not reachable, is
 * reported as ROLLBACK_INVALID and excludes nothing.
 *
 * A commit whose subject starts with a requirement ID but which changed only documents (a planning
 * note, not implementation) is declared as `not_implementation: <sha>` (comma-separated full SHAs).
 * It stays in history and is no longer evidence. A declared commit that is not reachable, or that
 * touched anything outside `docs/`, is reported as NOT_IMPLEMENTATION_INVALID and excludes nothing,
 * so the declaration can never hide code.
 *
 * A requirement on main never disappears from the evidence by deleting its file in the tree:
 * every requirement file on main is still checked, and a deleted file is itself a discrepancy
 * unless main holds it READY with no implementation commit (DONE_REQUIREMENT_FILE_MISSING when
 * DONE on main, REQUIREMENT_FILE_MISSING otherwise).
 *
 * Completion: for every DONE requirement, the commit on the first-parent history that set its
 * status to DONE, computed as if the branch were merged (the branch's own completions first, then
 * main's first-parent history from the merge base). After the merge it is the merge commit, with
 * its date and pull request number; on a branch it is `pending`. `last_completed` is the DONE
 * requirement completed most recently in that order.
 *
 * Next requirement: the current wave is the lowest wave that has an execution sequence
 * (docs/execution/wave-N/execution-sequence.md) and a requirement that is not DONE. `next` is the
 * first row of that sequence, in sequence order, that is NOT STARTED and whose dependencies are all
 * met: a FIX-* dependency when it is DONE, an ADR-NNNN dependency only when docs/adr/ADR-NNNN-*.md
 * exists at `HEAD` with `**Status:** Accepted`. Anything else is unmet.
 *
 * `--check` compares the report with a fresh computation. On a branch, a finding that main's own
 * state also produces, with the same code and message, is reported as inherited from main and
 * does not fail the run: main's push run fails on it instead, so drift on main never blocks every
 * other pull request.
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
export const IMPLEMENTATION_DIR = 'docs/implementation';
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
    maxBuffer: 512 * 1024 * 1024,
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

const commitOf = (root, ref) =>
  tryGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
const isAncestor = (root, ancestor, descendant) =>
  tryGit(root, ['merge-base', '--is-ancestor', ancestor, descendant]) !== null;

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

/** Whether the status line is exactly `**Status:** DONE` (trailing spaces allowed). */
export function isBareDone(text) {
  const line = /^\*\*Status:\*\*.*$/m.exec(text ?? '');
  return Boolean(line) && /^\*\*Status:\*\*\s*DONE\s*$/.test(line[0]);
}

/** The execution sequence of a wave. */
export const sequencePath = (wave) => `${EXECUTION_DIR}/wave-${wave}/execution-sequence.md`;

/** The plan record a DONE requirement must have. */
export const planPath = (id) => `${IMPLEMENTATION_DIR}/${id}-plan.md`;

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
    const sha = commitOf(root, ref);
    if (sha) return { ref, sha };
  }
  throw new Error(`no usable main ref among: ${candidates.join(', ')}`);
}

const IMPLEMENTATION_SUBJECT = /^(FIX-[A-Z]+-\d+[A-Z]?)(?![\w-])/;

/**
 * Every implementation commit reachable from `ref`, by requirement ID, in history order (newest
 * first), from one `git log`: subject starts with the requirement ID as a whole token (commit
 * convention: requirement ID first). Merge commits never qualify because their subjects start with
 * "Merge". `order` maps every reachable commit to its position in that history.
 */
export function implementationIndex(root, ref, excluded = new Set()) {
  const out = tryGit(root, ['log', ...[ref].flat(), '--format=%H %s']) ?? '';
  const byId = new Map();
  const order = new Map();
  for (const line of out.split('\n')) {
    if (!line) continue;
    const space = line.indexOf(' ');
    const sha = space === -1 ? line : line.slice(0, space);
    const subject = space === -1 ? '' : line.slice(space + 1);
    order.set(sha, order.size);
    const match = IMPLEMENTATION_SUBJECT.exec(subject);
    if (!match || excluded.has(sha)) continue;
    if (!byId.has(match[1])) byId.set(match[1], []);
    byId.get(match[1]).push({ sha, subject });
  }
  return { byId, order };
}

/** Implementation commits for one requirement reachable from `ref` (see implementationIndex). */
export function implementationCommits(root, ref, id, excluded = new Set()) {
  return implementationIndex(root, ref, excluded).byId.get(id) ?? [];
}

/**
 * The first-parent history of `ref`, newest first, with the requirements whose status each commit
 * set to DONE (relative to its first parent). Read from one `git log -p` over the requirement
 * files; a file moved between wave folders (removed DONE, added DONE) is not a transition.
 */
export function statusTransitions(root, ref) {
  const out =
    tryGit(root, [
      'log',
      '--first-parent',
      '--diff-merges=first-parent',
      '--no-renames',
      '--format=@@@%H%x09%P%x09%cI%x09%s',
      '-p',
      '-U0',
      ref,
      '--',
      REQUIREMENTS_DIR,
    ]) ?? '';
  const commits = [];
  let current = null;
  let id = null;
  let changes = null;
  const close = () => {
    if (!current) return;
    for (const [changed, { removed, added }] of changes)
      if (added === 'DONE' && removed !== 'DONE') current.done.add(changed);
    commits.push(current);
  };
  for (const line of out.split('\n')) {
    if (line.startsWith('@@@')) {
      close();
      const [sha, parents, date, ...subject] = line.slice(3).split('\t');
      current = {
        sha,
        parents: parents ? parents.split(' ') : [],
        date,
        subject: subject.join('\t'),
        done: new Set(),
      };
      changes = new Map();
      id = null;
      continue;
    }
    if (line.startsWith('diff --git ')) {
      const match = /(FIX-[A-Z]+-\d+[A-Z]?)\.md$/.exec(line);
      id = match ? match[1] : null;
      if (id && !changes.has(id)) changes.set(id, { removed: null, added: null });
      continue;
    }
    if (!id || line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('-**Status:**'))
      changes.get(id).removed = parseRequirementStatus(line.slice(1));
    else if (line.startsWith('+**Status:**'))
      changes.get(id).added = parseRequirementStatus(line.slice(1));
  }
  close();
  return commits;
}

/** The pull request a first-parent commit merged: `Merge pull request #N ...` or `... (#N)`. */
export function pullRequestOf(subject) {
  const match = /^Merge pull request #(\d+)\b/.exec(subject) ?? /\(#(\d+)\)\s*$/.exec(subject);
  return match ? Number(match[1]) : null;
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

const changedFiles = (root, sha) =>
  (tryGit(root, ['show', '--format=', '--name-only', sha]) ?? '').split('\n').filter(Boolean);

/**
 * The declared commits that really are documents only and reachable from `ref`. Anything else is
 * returned as invalid and excludes nothing.
 */
export function notImplementationCommits(root, ref, shas) {
  const excluded = new Set();
  const invalid = [];
  for (const sha of shas) {
    if (!isAncestor(root, sha, ref)) {
      invalid.push({ sha, reason: 'not reachable from the checked commit' });
      continue;
    }
    const files = changedFiles(root, sha);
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
    const revertSha = commitOf(root, revert);
    const baseSha = commitOf(root, base);
    if (!revertSha || !baseSha) {
      invalid.push({ revert, base, reason: 'unknown commit' });
      continue;
    }
    if (!isAncestor(root, revertSha, ref)) {
      invalid.push({
        revert,
        base,
        reason: 'revert commit is not reachable from the checked commit',
      });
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
 * An implementation commit whose requirement's status denies it. `IN_PROGRESS` and `BLOCKED` are
 * legitimate interim states for implemented work (FIX-REPO-004 merged as IN_PROGRESS and was
 * closed by a later pull request; FIX-DEP-006 merged as IN_PROGRESS awaiting branch protection),
 * so only a status that denies any implementation (`READY`, or anything else) is a discrepancy.
 */
export function mergedWithoutClosure(status, mergedCount) {
  if (!status || mergedCount === 0) return false;
  return status !== 'DONE' && status !== 'IN_PROGRESS' && status !== 'BLOCKED';
}

/** Lifecycle from the checked tree's status and the implementation commits reachable from HEAD. */
export function classify({ status, mergedCommits }) {
  if (status === 'DONE')
    return mergedCommits.length > 0 ? LIFECYCLE.DONE : LIFECYCLE.AWAITING_MERGE;
  if (status === 'BLOCKED') return LIFECYCLE.BLOCKED;
  if (status === 'IN_PROGRESS') return LIFECYCLE.IN_PROGRESS;
  return LIFECYCLE.NOT_STARTED;
}

/** Reads many `ref:path` blobs with one `git cat-file --batch`; a missing path maps to null. */
function readBatch(root, ref, paths) {
  const out = new Map();
  if (paths.length === 0) return out;
  let buffer;
  try {
    buffer = execFileSync('git', ['cat-file', '--batch'], {
      cwd: root,
      input: paths.map((path) => `${ref}:${path}`).join('\n') + '\n',
      maxBuffer: 512 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    return out;
  }
  let offset = 0;
  for (const path of paths) {
    const end = buffer.indexOf(10, offset);
    const header = buffer.subarray(offset, end).toString('utf8');
    offset = end + 1;
    const match = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (!match) {
      out.set(path, null);
      continue;
    }
    const size = Number(match[2]);
    out.set(
      path,
      match[1] === 'blob' ? buffer.subarray(offset, offset + size).toString('utf8') : null,
    );
    offset += size + 1;
  }
  return out;
}

/**
 * Whether this run checks main itself (every finding fails) rather than a change (findings main
 * also has are inherited). In GitHub Actions the event decides: a push to main is main, anything
 * else is a change (for the checked-out repository only). Locally: HEAD is main, no merge in progress, and no tracked file changed in the
 * working tree (untracked files, such as those a test run writes, are ignored).
 */
export function isMainRun({ env, headIsMain, workingTree, mergeHead, root }) {
  // Only for the repository the workflow checked out (GITHUB_WORKSPACE), never for a scratch
  // repository a test creates.
  if (
    env.GITHUB_ACTIONS === 'true' &&
    env.GITHUB_WORKSPACE &&
    resolve(env.GITHUB_WORKSPACE) === resolve(root)
  )
    return env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/main';
  if (!headIsMain || mergeHead) return false;
  if (!workingTree) return true;
  return (tryGit(root, ['status', '--porcelain', '--untracked-files=no']) ?? '') === '';
}

/** A view of one tree: the working tree (`ref` null) or a commit. */
function treeView(root, ref) {
  const cache = new Map();
  const read = (path) => {
    if (ref === null)
      return existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null;
    if (!cache.has(path)) cache.set(path, tryGit(root, ['show', `${ref}:${path}`]));
    return cache.get(path);
  };
  const preload = (paths) => {
    if (ref === null) return;
    for (const [path, text] of readBatch(
      root,
      ref,
      paths.filter((path) => !cache.has(path)),
    ))
      cache.set(path, text);
  };
  const list = (dir) => {
    if (ref === null) {
      const walk = (relative) => {
        const full = join(root, relative);
        if (!existsSync(full)) return [];
        return readdirSync(full, { withFileTypes: true }).flatMap((entry) =>
          entry.isDirectory() ? walk(`${relative}/${entry.name}`) : [`${relative}/${entry.name}`],
        );
      };
      return walk(dir).sort();
    }
    const listing = tryGit(root, ['ls-tree', '-r', '--name-only', ref, dir]);
    return listing ? listing.split('\n').filter(Boolean).sort() : [];
  };
  return { ref, read, list, preload };
}

const REQUIREMENT_FILE = /\/FIX-[A-Z]+-\d+[A-Z]?\.md$/;
const idOf = (path) => /(FIX-[A-Z]+-\d+[A-Z]?)\.md$/.exec(path)[1];

const requirementFiles = (view) =>
  view.list(REQUIREMENTS_DIR).filter((path) => REQUIREMENT_FILE.test(path));

/** Waves with an execution sequence in the tree, in ascending order. */
function sequenceWaves(view) {
  const waves = new Set();
  for (const path of view.list(EXECUTION_DIR)) {
    const match = new RegExp(`^${EXECUTION_DIR}/wave-(\\d+)/execution-sequence\\.md$`).exec(path);
    if (match) waves.add(Number(match[1]));
  }
  return [...waves].sort((a, b) => a - b);
}

/** Statuses by requirement ID at a commit (null ref: none). */
function statusesAt(root, ref) {
  const statuses = new Map();
  if (!ref) return statuses;
  const view = treeView(root, ref);
  const paths = requirementFiles(view);
  view.preload(paths);
  for (const path of paths) statuses.set(idOf(path), parseRequirementStatus(view.read(path) ?? ''));
  return statuses;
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
    const text = tryGit(root, ['show', `${ref}:${paths[0]}`]);
    if (text && parseAdrStatus(text) === 'accepted') accepted.add(id);
  }
  return accepted;
}

/**
 * Computes the full metrics view. Options: `main` (the main ref), `head` (the checked commit,
 * default HEAD), `tree` (the tree to read the plan and statuses from: null for the working tree,
 * or a commit), `report`, `rollbacks`, `notImplementation`.
 */
export function compute(root, options = {}) {
  const main = resolveMainRef(root, options.main);
  const headRef = options.head ?? 'HEAD';
  const headSha = commitOf(root, headRef);
  if (!headSha) throw new Error(`no usable commit at ${headRef}`);
  const head = { ref: headRef, sha: headSha };
  const view = treeView(root, options.tree ?? null);
  // A merge in progress in the working tree (`git merge origin/main` with a conflict to resolve)
  // is checked as the merge it will commit: its history is HEAD's and MERGE_HEAD's.
  const mergeHead = (options.tree ?? null) === null ? commitOf(root, 'MERGE_HEAD') : null;
  const heads = [headSha, ...(mergeHead ? [mergeHead] : [])];
  // The checked commit is main itself only with a clean working tree: uncommitted edits on top of
  // main are a change like a branch's (in CI the tree is always clean).
  const onMain = isMainRun({
    env: options.env ?? process.env,
    headIsMain: headSha === main.sha,
    workingTree: (options.tree ?? null) === null,
    mergeHead,
    root,
  });
  // The sync point (`main_sha`) and the comparison point for "this change makes it DONE".
  const mergeBase = onMain ? headSha : tryGit(root, ['merge-base', main.sha, ...heads]);
  const compareSha = onMain ? commitOf(root, `${headSha}^1`) : mergeBase;

  const catalogText = view.read(CATALOG_PATH);
  if (!catalogText) throw new Error(`${CATALOG_PATH} not found in the checked tree`);
  const catalog = parseCatalog(catalogText);
  const catalogById = new Map(catalog.map((entry) => [entry.id, entry]));

  // A requirement on main is matched by its ID, so moving its file to another wave folder keeps
  // its evidence; a file deleted in the tree is still checked against main.
  const mainView = treeView(root, main.sha);
  const mainPaths = requirementFiles(mainView);
  mainView.preload(mainPaths);
  const mainPathById = new Map(mainPaths.map((p) => [idOf(p), p]));
  const paths = requirementFiles(view);
  view.preload(paths);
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
  const checked = [
    ...paths.map((path) => ({ id: idOf(path), path, inTree: true })),
    ...[...mainPathById]
      .filter(([id]) => !treeIds.has(id))
      .map(([id, path]) => ({ id, path, inTree: false })),
  ];

  // Governed rollbacks and documents-only declarations come from the report being checked.
  const reportText = view.read(options.report ?? REPORT_PATH) ?? '';
  const claims = parseReportClaims(reportText);
  const rollbacks = options.rollbacks ?? parseRollbacks(claims?.rollbacks);
  const rolledBack = rolledBackCommits(root, headSha, rollbacks);
  for (const item of rolledBack.invalid) {
    discrepancies.push({
      code: 'ROLLBACK_INVALID',
      id: item.revert.slice(0, 7),
      message: `rollbacks entry ${item.revert}=${item.base} rejected: ${item.reason}`,
    });
  }
  const declared = notImplementationCommits(
    root,
    headSha,
    options.notImplementation ?? parseNotImplementation(claims?.not_implementation),
  );
  for (const item of declared.invalid) {
    discrepancies.push({
      code: 'NOT_IMPLEMENTATION_INVALID',
      id: item.sha.slice(0, 7),
      message: `not_implementation entry ${item.sha} rejected: ${item.reason}`,
    });
  }
  const notEvidence = new Set([...rolledBack.excluded, ...declared.excluded]);
  const index = implementationIndex(root, heads, notEvidence);
  const compareStatuses = statusesAt(root, compareSha);
  const plans = new Set(view.list(IMPLEMENTATION_DIR));
  // This change's own commits: reachable from the checked commit (and MERGE_HEAD) but not from the
  // comparison point. A requirement this change makes DONE needs a code commit among them.
  const ownCommits = new Set(
    (tryGit(root, ['rev-list', ...heads, ...(compareSha ? [`^${compareSha}`] : [])]) ?? '')
      .split('\n')
      .filter(Boolean),
  );
  // The sync point never moves backwards: the comparison point's report names the oldest allowed.
  const compareCited = compareSha
    ? parseReportClaims(
        tryGit(root, ['show', `${compareSha}:${options.report ?? REPORT_PATH}`]) ?? '',
      )?.main_sha
    : undefined;
  // A cited sync point that is not a real commit cannot be the lower bound; the comparison point
  // itself is then the oldest allowed, so a repairing sync (which writes the merge base) passes.
  const floor = compareCited
    ? commitOf(root, compareCited) === compareCited
      ? compareCited
      : compareSha
    : null;

  const seen = new Set();
  for (const { id, path, inTree } of checked) {
    if (seen.has(id)) continue;
    seen.add(id);
    const mainPath = mainPathById.get(id);
    const mainText = mainPath ? mainView.read(mainPath) : null;
    const treeText = inTree ? view.read(path) : null;
    const mainStatus = mainText ? parseRequirementStatus(mainText) : null;
    const worktreeStatus = treeText ? parseRequirementStatus(treeText) : null;
    // The checked tree decides; a requirement whose file the tree deleted keeps main's status.
    const status = inTree ? worktreeStatus : mainStatus;
    const mergedCommits = index.byId.get(id) ?? [];
    const lifecycle = classify({ status, mergedCommits });
    const entry = catalogById.get(id);
    const completedHere = status === 'DONE' && compareStatuses.get(id) !== 'DONE';
    if (!entry && inTree)
      discrepancies.push({ code: 'NOT_IN_CATALOG', id, message: `${path} has no catalog entry` });
    if (!inTree && mainStatus === 'DONE')
      discrepancies.push({
        code: 'DONE_REQUIREMENT_FILE_MISSING',
        id,
        message: `${path} is DONE on ${main.ref} but has no requirement file in the checked tree`,
      });
    else if (!inTree && (mainStatus !== 'READY' || mergedCommits.length > 0))
      discrepancies.push({
        code: 'REQUIREMENT_FILE_MISSING',
        id,
        message: `${path} is ${mainStatus ?? 'unparsed'} on ${main.ref}${mergedCommits.length ? ' with a reachable implementation commit' : ''} but has no requirement file in the checked tree`,
      });
    if (status === 'DONE' && mergedCommits.length === 0)
      discrepancies.push({
        code: 'DONE_WITHOUT_REACHABLE_COMMIT',
        id,
        message: 'status DONE but no implementation commit is reachable from the checked commit',
      });
    if (mergedWithoutClosure(status, mergedCommits.length))
      discrepancies.push({
        code: 'MERGED_COMMIT_WITHOUT_DONE_STATUS',
        id,
        message: `implementation commit reachable from the checked commit but status is ${status}`,
      });
    if (status === 'DONE' && inTree && !plans.has(planPath(id)))
      discrepancies.push({
        code: 'DONE_WITHOUT_PLAN_RECORD',
        id,
        message: `status DONE but ${planPath(id)} does not exist`,
      });
    if (completedHere && inTree && !isBareDone(treeText))
      discrepancies.push({
        code: 'DONE_STATUS_QUALIFIED',
        id,
        message: `${path} becomes DONE with text after the status; a requirement made DONE reads exactly "**Status:** DONE" (a Part stays IN PROGRESS)`,
      });
    if (
      completedHere &&
      mergedCommits.length > 0 &&
      !mergedCommits.some(
        (commit) =>
          ownCommits.has(commit.sha) &&
          changedFiles(root, commit.sha).some((file) => !file.startsWith('docs/')),
      )
    )
      discrepancies.push({
        code: 'DONE_WITHOUT_CODE_COMMIT',
        id,
        message:
          "becomes DONE but none of this change's own implementation commits for it changes anything outside docs/",
      });
    requirements.push({
      id,
      title: entry?.title ?? null,
      wave: entry?.wave ?? null,
      path,
      mainStatus,
      worktreeStatus,
      status,
      completedHere,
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
    const dashboard = byId.get(entry.id)?.dashboard ?? 'NOT STARTED';
    const bucket = waves[entry.wave];
    if (dashboard === 'DONE') bucket.done += 1;
    else if (dashboard === 'IN PROGRESS') bucket.inProgress += 1;
    else if (dashboard === 'BLOCKED') bucket.blocked += 1;
    else bucket.notStarted += 1;
  }

  const of = (lifecycle) =>
    requirements.filter((requirement) => requirement.lifecycle === lifecycle);
  const done = of(LIFECYCLE.DONE);
  const awaitingMerge = of(LIFECYCLE.AWAITING_MERGE);
  const inProgress = of(LIFECYCLE.IN_PROGRESS);
  const blocked = of(LIFECYCLE.BLOCKED);

  // Completion order, as if this commit were merged into main: what the tree makes DONE beyond
  // the chain base first (pending: no merge exists yet), then the first-parent history of the
  // chain base, which is the checked commit itself on main and the merge base on a branch.
  const chainBase = onMain ? headSha : mergeBase;
  const chainStatuses = chainBase === compareSha ? compareStatuses : statusesAt(root, chainBase);
  const chain = [
    {
      sha: null,
      parents: [],
      date: null,
      subject: '',
      pending: true,
      done: new Set(done.filter((r) => chainStatuses.get(r.id) !== 'DONE').map((r) => r.id)),
    },
    ...(chainBase ? statusTransitions(root, chainBase) : []),
  ];
  const completions = {};
  const position = new Map();
  for (const requirement of done) {
    const at = chain.findIndex((commit) => commit.done.has(requirement.id));
    const newest = Math.min(
      ...requirement.mergedCommits.map((sha) => index.order.get(sha) ?? Infinity),
    );
    position.set(requirement.id, [at === -1 ? Infinity : at, newest]);
    if (at === -1) continue;
    const commit = chain[at];
    completions[requirement.id] = commit.pending
      ? { pending: true, sha: null, date: null, pullRequest: null }
      : {
          pending: false,
          sha: commit.sha,
          date: utcDate(commit.date),
          pullRequest: commit.parents.length > 1 ? pullRequestOf(commit.subject) : null,
          subject: commit.subject,
        };
  }
  const rank = (requirement) => position.get(requirement.id);
  const lastCompleted = done.length
    ? [...done].sort((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1] - rank(b)[1])[0].id
    : null;

  const doneIds = new Set(done.map((requirement) => requirement.id));
  const sequences = sequenceWaves(view).map((wave) => ({
    wave,
    rows: parseSequence(view.read(sequencePath(wave)) ?? ''),
  }));
  const currentWave = selectCurrentWave(sequences, catalog, doneIds);
  const currentRows = sequences.find((sequence) => sequence.wave === currentWave)?.rows ?? [];
  const adrs = new Set(heads.flatMap((sha) => [...acceptedAdrs(root, sha)]));
  const next = selectNext(
    currentRows,
    (id) => byId.get(id)?.lifecycle ?? LIFECYCLE.NOT_STARTED,
    doneIds,
    adrs,
  );

  return {
    generatedAt: new Date().toISOString(),
    main,
    head,
    onMain,
    base: { sha: mergeBase },
    compare: { sha: compareSha },
    isValidBase: (sha) =>
      typeof sha === 'string' &&
      /^[0-9a-f]{40}$/.test(sha) &&
      commitOf(root, sha) === sha &&
      heads.some((head) => isAncestor(root, sha, head)) &&
      isAncestor(root, sha, main.sha) &&
      (floor === null || isAncestor(root, floor, sha)),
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
    completions,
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

/** The UTC calendar date of an ISO 8601 timestamp with offset. */
export function utcDate(iso) {
  return new Date(iso).toISOString().slice(0, 10);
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

/** The claims-block fields that are fully computed (written by `reconcile.mjs --sync` only). */
export function computedClaims(metrics) {
  const list = (ids) => (ids.length === 0 ? 'none' : ids.join(','));
  return {
    catalog_total: String(metrics.catalogTotal),
    wave_totals: Object.entries(metrics.waves)
      .map(([wave, bucket]) => `${wave}=${bucket.total}`)
      .join(','),
    wave_0_done: String(metrics.waves[0]?.done ?? 0),
    total_done: String(metrics.totals.done),
    done: list(metrics.done),
    in_progress: list(metrics.inProgress),
    awaiting_merge: list(metrics.awaitingMerge),
    blocked: list(metrics.blocked),
    next: metrics.next ?? 'none',
    last_completed: metrics.lastCompleted ?? 'none',
  };
}

export const AS_OF_ROW = /^\| As of `main` commit \| `([0-9a-f]{40})` \|$/m;

/** Dashboard (section 3) and roadmap (section 5) wave rows: `| Wave N: ... | ... | d / t ...`. */
export const DASHBOARD_ROW = /^(\| Wave (\d+): [^|]*\|[^|]*\| )(\d+) \/ (\d+)(\b.*)$/;
export const ROADMAP_ROW = /^(\| (\d+) \|[^|]*\| )(\d+)( \|[^|]*?)(\d+) \/ (\d+)(\b.*)$/;

/** The lines of report section `number` (`## N. ...` up to the next `## `), with line numbers. */
export function sectionRange(lines, number) {
  const start = lines.findIndex((line) => line.startsWith(`## ${number}. `));
  if (start === -1) return null;
  let end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  if (end === -1) end = lines.length;
  return { start: start + 1, end };
}

/** The status a dashboard wave row must show for its computed counts (DONE, IN PROGRESS, NOT STARTED). */
export function expectedWaveStatus(bucket) {
  if (bucket.total > 0 && bucket.done === bucket.total) return 'DONE';
  if (bucket.done > 0 || bucket.inProgress > 0 || bucket.blocked > 0) return 'IN PROGRESS';
  return 'NOT STARTED';
}

const PREPARED_ON_ROW = /^\| Prepared on \| (.*) \|$/m;

/** Every visible wave count row of sections 3 and 5, parsed. */
export function waveCountRows(text) {
  const lines = text.split('\n');
  const rows = [];
  for (const [number, pattern, kind] of [
    [3, DASHBOARD_ROW, 'dashboard'],
    [5, ROADMAP_ROW, 'roadmap'],
  ]) {
    const range = sectionRange(lines, number);
    if (!range) continue;
    for (let index = range.start; index < range.end; index += 1) {
      const match = pattern.exec(lines[index]);
      if (!match) continue;
      if (kind === 'dashboard')
        rows.push({
          kind,
          index,
          wave: Number(match[2]),
          status: match[1].split('|')[2]?.trim() ?? '',
          done: Number(match[3]),
          total: Number(match[4]),
        });
      else
        rows.push({
          kind,
          index,
          wave: Number(match[2]),
          count: Number(match[3]),
          done: Number(match[5]),
          total: Number(match[6]),
        });
    }
  }
  return rows;
}

const LEDGER_COMPLETION =
  /^\|[^|]*\|\s*`?(FIX-[A-Z]+-\d+[A-Z]?)`?\s*\|.*\|\s*DONE\s*\|.*\bcompleted by pull request #(\d+) on (\d{4}-\d{2}-\d{2})\b/;

const COMPLETED_BY = /\bcompleted by pull request #(\d+) on (\d{4}-\d{2}-\d{2})\b/;

/** Whether YYYY-MM-DD is a real calendar date. */
export function isCalendarDate(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

/** Wave-ledger rows: `| Seq | Requirement | Title | Status | Evidence |`, with line indexes. */
export function ledgerRows(text) {
  const rows = [];
  for (const [index, line] of text.split('\n').entries()) {
    const cells = line.split('|');
    if (cells.length !== 7 || cells[0] !== '' || cells[6].trim() !== '') continue;
    const [, seq, requirement, title, status, evidence] = cells.map((cell) => cell.trim());
    const id = /^`?(FIX-[A-Z]+-\d+[A-Z]?)`?$/.exec(requirement)?.[1];
    if (!/^(\d+|-)$/.test(seq) || !id) continue;
    if (!['DONE', 'IN PROGRESS', 'NOT STARTED', 'BLOCKED'].includes(status)) continue;
    rows.push({ index, seq, id, title, status, evidence });
  }
  return rows;
}

/** Compares the report with computed metrics. Returns an array of failures. */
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
  const fail = (code, message) => failures.push({ code, message });
  const expect = (code, key, expected, actual) => {
    if (expected !== actual)
      fail(
        code,
        `${key}: report says ${JSON.stringify(actual)}, evidence says ${JSON.stringify(expected)}`,
      );
  };

  // The sync point: a real commit on both the checked history and main, cited by the As-of row.
  const validBase = metrics.isValidBase
    ? metrics.isValidBase(claims.main_sha)
    : claims.main_sha === metrics.base?.sha;
  if (!validBase)
    fail(
      'PROGRESS_BASE_INVALID',
      `main_sha ${JSON.stringify(claims.main_sha)} is not a commit on both the checked history and main, at or after the sync point of the comparison point; run node scripts/reconcile.mjs --sync`,
    );
  const asOf = AS_OF_ROW.exec(text);
  if (!asOf || asOf[1] !== claims.main_sha)
    fail(
      'PROGRESS_AS_OF_MISMATCH',
      `the "As of \`main\` commit" row ${asOf ? `cites ${asOf[1]}` : 'is missing'}; it must cite main_sha ${claims.main_sha}`,
    );

  const computed = computedClaims(metrics);
  const codeOf = {
    catalog_total: 'PROGRESS_COUNT_MISMATCH',
    wave_totals: 'PROGRESS_COUNT_MISMATCH',
    wave_0_done: 'PROGRESS_COUNT_MISMATCH',
    total_done: 'PROGRESS_COUNT_MISMATCH',
    done: 'PROGRESS_DONE_MISMATCH',
    in_progress: 'PROGRESS_STATUS_MISMATCH',
    awaiting_merge: 'PROGRESS_STATUS_MISMATCH',
    blocked: 'PROGRESS_STATUS_MISMATCH',
    next: 'PROGRESS_NEXT_MISMATCH',
    last_completed: 'PROGRESS_NEXT_MISMATCH',
  };
  for (const [key, value] of Object.entries(computed)) {
    const actual = ['done', 'in_progress', 'awaiting_merge', 'blocked'].includes(key)
      ? listValue(claims[key] ?? '').join(',') || 'none'
      : claims[key];
    expect(codeOf[key], key, value, actual);
  }
  for (const id of listValue(claims.done ?? '')) {
    if (!metrics.done.includes(id))
      fail(
        'PROGRESS_FALSE_DONE',
        `${id} is claimed DONE but is not DONE with a reachable implementation commit in the checked commit`,
      );
  }

  // Visible counts: every wave row of the dashboard and the roadmap.
  const visible = `${metrics.waves[0]?.done ?? 0} / ${metrics.waves[0]?.total ?? 0}`;
  if (!text.includes(visible))
    fail('PROGRESS_COUNT_MISMATCH', `dashboard does not show Wave 0 as "${visible}"`);
  for (const row of waveCountRows(text)) {
    const bucket = metrics.waves[row.wave];
    const where = `${row.kind === 'dashboard' ? 'section 3' : 'section 5'} Wave ${row.wave}`;
    if (!bucket) {
      fail('PROGRESS_COUNT_MISMATCH', `${where} is not a catalog wave`);
      continue;
    }
    if (row.done !== bucket.done || row.total !== bucket.total)
      fail(
        'PROGRESS_COUNT_MISMATCH',
        `${where} shows "${row.done} / ${row.total}", evidence says "${bucket.done} / ${bucket.total}"`,
      );
    if (row.kind === 'dashboard') {
      const expected = expectedWaveStatus(bucket);
      if (row.status !== expected && !(row.status === 'BLOCKED' && bucket.blocked > 0))
        fail(
          'PROGRESS_WAVE_STATUS_CONTRADICTION',
          `${where} is shown as "${row.status}" but ${bucket.done} of ${bucket.total} are merged and ${bucket.inProgress} in progress, which reads "${expected}"`,
        );
    }
    if (row.kind === 'roadmap' && row.count !== bucket.total)
      fail(
        'PROGRESS_COUNT_MISMATCH',
        `${where} lists ${row.count} requirements, evidence says ${bucket.total}`,
      );
  }

  // The "Prepared on" row may quote the merged count; a stale quote is a contradiction in the page.
  const prepared = PREPARED_ON_ROW.exec(text)?.[1] ?? '';
  for (const quote of prepared.matchAll(/\b(\d+) of (\d+)\b/g)) {
    if (Number(quote[1]) !== metrics.totals.done || Number(quote[2]) !== metrics.catalogTotal)
      fail(
        'PROGRESS_PREPARED_ON_STALE',
        `the "Prepared on" row says "${quote[0]}" but the evidence says ${metrics.totals.done} of ${metrics.catalogTotal}`,
      );
  }

  // A requirement this change makes DONE carries its ledger evidence in the new form, with the
  // number of the pull request that merges to main (the batch pull request when there is one).
  const today = metrics.today ?? new Date().toISOString().slice(0, 10);
  const rows = ledgerRows(text);
  for (const requirement of metrics.requirements ?? []) {
    if (!requirement.completedHere || requirement.lifecycle !== LIFECYCLE.DONE) continue;
    const done = rows.filter((row) => row.id === requirement.id && row.status === 'DONE');
    const evidence = done.map((row) => COMPLETED_BY.exec(row.evidence)).find(Boolean);
    if (!evidence) {
      fail(
        'PROGRESS_LEDGER_EVIDENCE_MISSING',
        `${requirement.id} becomes DONE but no DONE ledger row says "completed by pull request #N on YYYY-MM-DD"; run node scripts/reconcile.mjs --sync --pr <N> with the number of the pull request that merges to main (the batch pull request when there is one)`,
      );
      continue;
    }
    if (!isCalendarDate(evidence[2]) || evidence[2] > today)
      fail(
        'PROGRESS_LEDGER_DATE_INVALID',
        `${requirement.id} ledger date ${evidence[2]} is not a calendar date on or before ${today} (UTC)`,
      );
  }

  // The ledger's "completed by pull request #N" against the merge that set DONE on main.
  for (const line of text.split('\n')) {
    const match = LEDGER_COMPLETION.exec(line);
    if (!match) continue;
    const completion = metrics.completions?.[match[1]];
    // The row's date is the day `--sync --pr` wrote it; it can never be after the merge.
    if (completion?.date && !completion.pending && match[3] > completion.date)
      fail(
        'PROGRESS_LEDGER_DATE_INVALID',
        `${match[1]} ledger date ${match[3]} is after the merge that set it DONE on main (${completion.date}, UTC)`,
      );
    if (
      completion &&
      completion.pullRequest !== null &&
      completion.pullRequest !== Number(match[2])
    )
      fail(
        'PROGRESS_COMPLETION_PR_MISMATCH',
        `${match[1]} ledger row says completed by pull request #${match[2]}, but the merge that set it DONE on main (${completion.sha.slice(0, 8)}) is pull request #${completion.pullRequest}; the row names the pull request that merged to main (the batch pull request when there is one)`,
      );
  }
  return failures;
}

/** The report's failures and the evidence discrepancies of one computation. */
function findings(text, metrics) {
  return [
    ...checkReport(text, metrics),
    ...metrics.discrepancies.map((d) => ({ code: d.code, message: `${d.id}: ${d.message}` })),
  ];
}

/** The findings of a commit's own state: its tree, its history and its committed report. */
function findingsAt(root, mainRef, sha) {
  const metrics = compute(root, { main: mainRef, head: sha, tree: sha });
  return findings(tryGit(root, ['show', `${sha}:${REPORT_PATH}`]) ?? '', metrics);
}

/**
 * The full check. On a branch, a finding that main's own state, or the merge base's own state,
 * also produces (same code and message) is inherited: it is returned apart and does not fail the
 * branch. The push run on main has no such exception, so main enforces every finding itself.
 */
export function evaluate(root, options = {}) {
  const metrics = compute(root, options);
  const reportPath = options.report ?? REPORT_PATH;
  const full = join(root, reportPath);
  if (!existsSync(full))
    return {
      metrics,
      failures: [{ code: 'PROGRESS_REPORT_MISSING', message: full }],
      inherited: [],
    };
  return {
    metrics,
    ...splitInherited(root, metrics, findings(readFileSync(full, 'utf8'), metrics)),
  };
}

/**
 * Splits findings into this change's own and those main's own state, or the merge base's, also has
 * (same code and message). On main nothing is inherited. Used by `--check` and by
 * `reconcile.mjs --sync`, which must never be blocked by a finding it did not cause.
 */
export function splitInherited(root, metrics, own) {
  if (metrics.onMain || own.length === 0) return { failures: own, inherited: [] };
  const elsewhere = new Set();
  for (const sha of new Set([metrics.main.sha, metrics.base.sha].filter(Boolean)))
    for (const finding of findingsAt(root, metrics.main.ref, sha))
      elsewhere.add(`${finding.code} ${finding.message}`);
  const key = (finding) => `${finding.code} ${finding.message}`;
  return {
    failures: own.filter((finding) => !elsewhere.has(key(finding))),
    inherited: own.filter((finding) => elsewhere.has(key(finding))),
  };
}

function summary(metrics) {
  const lines = [
    `Fixora progress metrics (checked commit ${metrics.head.sha.slice(0, 7)}; main ref ${metrics.main.ref} @ ${metrics.main.sha.slice(0, 7)}${metrics.onMain ? '' : `; merge base ${metrics.base.sha?.slice(0, 7) ?? 'none'}`})`,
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
  lines.push(`DONE without implementation commit: ${metrics.awaitingMerge.join(', ') || 'none'}`);
  lines.push(`in progress: ${metrics.inProgress.join(', ') || 'none'}`);
  lines.push(`blocked: ${metrics.blocked.join(', ') || 'none'}`);
  lines.push(
    `current wave: ${metrics.currentWave ?? 'none'} | last completed: ${metrics.lastCompleted ?? 'none'} | next: ${metrics.next ?? 'none'}`,
  );
  const completion = metrics.lastCompleted ? metrics.completions[metrics.lastCompleted] : null;
  if (completion)
    lines.push(
      completion.pending
        ? `completion of ${metrics.lastCompleted}: pending (DONE in this tree; the merge records it)`
        : `completion of ${metrics.lastCompleted}: ${completion.pullRequest ? `pull request #${completion.pullRequest}, ` : ''}commit ${completion.sha.slice(0, 8)} on ${completion.date} (UTC)`,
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

  if (values.check) {
    const { metrics, failures, inherited } = evaluate(root, {
      main: values.main,
      report: positionals[0],
    });
    for (const finding of inherited)
      console.warn(
        `progress-metrics INHERITED ${finding.code} ${finding.message} (main's or the merge base's own state has it; main's run fails on it, this one does not)`,
      );
    for (const failure of failures)
      console.error(`progress-metrics FAIL ${failure.code} ${failure.message}`);
    if (failures.length === 0) {
      console.log(
        `progress-metrics OK report agrees with the checked tree (${metrics.head.sha.slice(0, 7)}, ${metrics.totals.done} DONE of ${metrics.catalogTotal}${inherited.length ? `, ${inherited.length} finding(s) inherited from main` : ''})`,
      );
    }
    return failures.length === 0 ? 0 : 1;
  }

  const metrics = compute(root, { main: values.main, report: positionals[0] });
  if (values.json) {
    const { isValidBase, ...plain } = metrics;
    void isValidBase;
    console.log(JSON.stringify(plain, null, 2));
  } else console.log(summary(metrics));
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
