/**
 * Merge queue: resolving a conflict that is only in the progress report (2026-12-01).
 *
 * Almost every pull request edits docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md (its computed
 * claims, "As of" and "Last updated" rows, and the completing pull request's own ledger row), so the
 * report conflicts whenever another pull request merged first, and the queue ejected entries for
 * it (#575 twice). When the report is the only conflicted file, the queue now resolves it the way a
 * lane does by hand: merge `main` into the branch, run `node scripts/reconcile.mjs --sync` (which
 * resolves only conflicts made of computed lines and ledger rows one side made DONE, refuses any
 * other, then recomputes and verifies the report), commit the merge and push it. The push starts CI
 * on the branch, and the queue merges it only after that run passes, as for any other update.
 *
 * Security: the job holds a write token, so nothing from the pull request is executed. The branch
 * is checked out into a separate worktree only as data; the reconcile script that runs is `main`'s
 * own copy (this checkout), pointed at that worktree with `--root`; git runs no hook (the worktree
 * shares this checkout's empty hooks directory) and no merge driver or filter (none is configured).
 * The token reaches git through the environment (GIT_CONFIG_*), never the command line.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPORT_PATH = 'docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md';
const HERE = resolve(fileURLToPath(new URL('.', import.meta.url)));
/** `main`'s reconcile script: the copy in this checkout, never the pull request's. */
export const RECONCILE = join(HERE, 'reconcile.mjs');
const IDENTITY = [
  '-c',
  'user.name=merge-queue',
  '-c',
  'user.email=merge-queue@users.noreply.github.com',
  '-c',
  'commit.gpgsign=false',
];

/** Runs a command; returns `{ status, stdout, stderr }` and never throws. */
export function sh(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 300_000, ...options });
  return {
    status: typeof result.status === 'number' ? result.status : 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? (result.error ? String(result.error.message) : ''),
  };
}

/** The environment that gives git the token as an HTTP header without putting it on a command line. */
export function authEnv(token, base = process.env) {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return {
    ...base,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}

const firstLine = (text) => String(text).trim().split('\n')[0] ?? '';

/**
 * Tries to resolve a report-only conflict of `entry` (`{ headRef, headSha }`) with `mainSha`.
 * `repo` is this checkout (main, full history); `run` is `sh`. Returns `{ resolved: true }` after
 * pushing the merge, or `{ resolved: false, reason }`; it never pushes anything else.
 */
export function resolveReportConflict({
  repo,
  repository,
  token,
  entry,
  mainSha,
  run = sh,
  workdir = () => mkdtempSync(join(tmpdir(), 'merge-queue-')),
  reconcile = RECONCILE,
  read = (path) => readFileSync(path, 'utf8'),
  pushUrl = `https://github.com/${String(repository)}.git`,
}) {
  const { headRef, headSha } = entry;
  if (!/^[0-9a-f]{40}$/.test(headSha) || !/^[0-9a-f]{40}$/.test(mainSha)) {
    return { resolved: false, reason: 'an unexpected commit id' };
  }
  if (typeof headRef !== 'string' || headRef.startsWith('-') || !/^[\w./-]+$/.test(headRef)) {
    return { resolved: false, reason: 'an unexpected branch name' };
  }
  const git = (args, cwd = repo, env = undefined) => run('git', args, env ? { cwd, env } : { cwd });
  // origin/main is what reconcile reads as main; the branch is fetched by name and checked by id
  const fetched = git([
    'fetch',
    '--no-tags',
    'origin',
    '+refs/heads/main:refs/remotes/origin/main',
    `+refs/heads/${headRef}:refs/merge-queue/head`,
  ]);
  if (fetched.status !== 0) {
    return {
      resolved: false,
      retry: true,
      reason: `the branch could not be fetched (${firstLine(fetched.stderr)})`,
    };
  }
  const fetchedHead = git(['rev-parse', 'refs/merge-queue/head']).stdout.trim();
  const fetchedMain = git(['rev-parse', 'refs/remotes/origin/main']).stdout.trim();
  if (fetchedHead !== headSha || fetchedMain !== mainSha) {
    return {
      resolved: false,
      retry: true,
      reason: 'the branch or main moved since the queue read them',
    };
  }
  const dir = workdir();
  try {
    const added = git(['worktree', 'add', '--detach', dir, headSha]);
    if (added.status !== 0) {
      return { resolved: false, reason: `no worktree (${firstLine(added.stderr)})` };
    }
    const merged = git([...IDENTITY, 'merge', '--no-ff', '--no-edit', mainSha], dir);
    if (merged.status === 0) {
      // GitHub saw a conflict this merge does not have; leave it to the normal path
      return {
        resolved: false,
        retry: true,
        reason: 'main merges in without a conflict here; GitHub has not caught up',
      };
    }
    const conflicted = git(['diff', '--name-only', '--diff-filter=U'], dir)
      .stdout.split('\n')
      .filter((line) => line !== '');
    if (conflicted.length !== 1 || conflicted[0] !== REPORT_PATH) {
      return {
        resolved: false,
        reason: `the conflict is not only in the progress report (${conflicted.join(', ') || 'unknown files'})`,
      };
    }
    const synced = run('node', [reconcile, '--sync', '--root', dir], { cwd: dir });
    if (synced.status !== 0) {
      return {
        resolved: false,
        reason: `reconcile could not resolve the progress report (${firstLine(synced.stderr || synced.stdout)})`,
      };
    }
    if (/^(<{7}|>{7})(\s|$)|^={7}\s?$/m.test(read(join(dir, REPORT_PATH)))) {
      return { resolved: false, reason: 'conflict markers remain in the progress report' };
    }
    const staged = git(['add', '--', REPORT_PATH], dir);
    const unmerged = git(['diff', '--name-only', '--diff-filter=U'], dir).stdout.trim();
    if (staged.status !== 0 || unmerged !== '') {
      return { resolved: false, reason: 'the resolved report could not be staged' };
    }
    const committed = git([...IDENTITY, 'commit', '--no-edit', '--no-verify'], dir);
    if (committed.status !== 0) {
      return {
        resolved: false,
        reason: `the merge could not be committed (${firstLine(committed.stderr)})`,
      };
    }
    // a plain push: it fails, rather than overwriting, if the branch moved since it was read
    const pushed = git(['push', pushUrl, `HEAD:refs/heads/${headRef}`], dir, authEnv(token));
    if (pushed.status !== 0) {
      return {
        resolved: false,
        retry: true,
        reason: `the push was refused (${firstLine(pushed.stderr)})`,
      };
    }
    return { resolved: true };
  } finally {
    git(['merge', '--abort'], dir);
    git(['worktree', 'remove', '--force', dir]);
    rmSync(dir, { recursive: true, force: true });
  }
}
