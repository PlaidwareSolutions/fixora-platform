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
 * own copy (this checkout), pointed at that worktree with `--root`. Git runs no hook (hooks are
 * turned off), ignores system config (so no git-lfs filter runs), and branches holding symbolic links
 * are refused. reconcile runs without the token in its environment. The token reaches git only for
 * the push, through the environment (GIT_CONFIG_*), never the command line. Attributes from the
 * branch's .gitattributes still apply, including git's built-in merge drivers; whatever they
 * produce is checked by CI on the pushed head before the queue merges it.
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
export const IDENTITY = [
  '-c',
  'user.name=merge-queue',
  '-c',
  'user.email=merge-queue@users.noreply.github.com',
  '-c',
  'commit.gpgsign=false',
];

/** Node cuts a command's output off at 1 MiB unless told otherwise; the list of files nears that. */
const OUTPUT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Runs a command; returns `{ status, stdout, stderr }` and never throws. A command that was cut off
 * or never started is a failure, whatever status it ended with.
 */
export function sh(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: OUTPUT_MAX_BYTES,
    ...options,
  });
  const status = typeof result.status === 'number' ? result.status : 1;
  return {
    status: result.error === undefined ? status : status || 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr || (result.error ? String(result.error.message) : ''),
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
 * Text that may quote the pull request, made safe for the eject comment: one line, no backticks or
 * @-mentions, at most 200 characters, set in code.
 */
export const quoted = (text) =>
  `\`${firstLine(text).replace(/[`@]/g, '').slice(0, 200) || 'no output'}\``;

/**
 * Settings for every git call on the branch's tree: no system config (so no git-lfs filter runs on
 * its files) and symbolic links checked out as plain files holding the link text.
 */
export const SAFE_GIT = ['-c', 'core.symlinks=false', '-c', 'core.hooksPath=/dev/null'];

/** The environment reconcile runs in: only what Node needs, and never the token. */
export function reconcileEnv(base = process.env) {
  const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  for (const key of ['PATH', 'HOME', 'LANG', 'TMPDIR']) {
    if (base[key] !== undefined) env[key] = base[key];
  }
  return env;
}

/** A push refused only because the branch moved since it was read (the queue retries those). */
export const RACE = /non-fast-forward|fetch first|stale info|\[rejected\]/;

/**
 * Tries to resolve a report-only conflict of `entry` (`{ headRef, headSha }`) with `mainSha`.
 * `repo` is this checkout (main, full history); `run` is `sh`. Returns `{ resolved: true }` after
 * pushing the merge, `{ resolved: false, retry: true, reason }` after a race or a runner fault that
 * the next run can get past, or `{ resolved: false, reason }`, which ejects the entry. It never
 * pushes anything but the merge of `main` into the branch, and never forces.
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
  env = process.env,
}) {
  const { headRef, headSha } = entry;
  if (!/^[0-9a-f]{40}$/.test(headSha) || !/^[0-9a-f]{40}$/.test(mainSha)) {
    return { resolved: false, reason: 'an unexpected commit id' };
  }
  if (typeof headRef !== 'string' || headRef.startsWith('-') || !/^[\w./-]+$/.test(headRef)) {
    return { resolved: false, reason: 'an unexpected branch name' };
  }
  const gitEnv = { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  const git = (args, cwd = repo, withEnv = gitEnv) =>
    run('git', [...SAFE_GIT, ...args], { cwd, env: withEnv });
  // origin/main is what reconcile reads as main; the branch is fetched by name and checked by id
  const fetched = git([
    'fetch',
    '--no-tags',
    'origin',
    '+refs/heads/main:refs/remotes/origin/main',
    `+refs/heads/${headRef}:refs/merge-queue/head`,
  ]);
  if (fetched.status !== 0) {
    if (/couldn't find remote ref/i.test(fetched.stderr)) {
      return { resolved: false, reason: 'its branch no longer exists' };
    }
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
  let added = false;
  try {
    const add = git(['worktree', 'add', '--detach', dir, headSha]);
    if (add.status !== 0) {
      return { resolved: false, retry: true, reason: `no worktree (${firstLine(add.stderr)})` };
    }
    added = true;
    const files = git(['ls-files', '-s'], dir);
    if (files.status !== 0) {
      return {
        resolved: false,
        retry: true,
        reason: `its files could not be listed (${firstLine(files.stderr)})`,
      };
    }
    const links = files.stdout.split('\n').filter((line) => line.startsWith('120000 '));
    if (links.length > 0) {
      return {
        resolved: false,
        reason: 'the branch holds symbolic links, which the queue does not resolve around',
      };
    }
    const merged = git([...IDENTITY, 'merge', '--no-ff', '--no-edit', mainSha], dir);
    if (merged.status !== 0) {
      const conflicted = git(['diff', '--name-only', '--diff-filter=U'], dir)
        .stdout.split('\n')
        .filter((line) => line !== '');
      if (conflicted.length !== 1 || conflicted[0] !== REPORT_PATH) {
        return {
          resolved: false,
          reason: `the conflict is not only in the progress report (${quoted(conflicted.join(', ') || 'unknown files')})`,
        };
      }
      const synced = run('node', [reconcile, '--sync', '--root', dir], {
        cwd: dir,
        env: reconcileEnv(env),
      });
      if (synced.status !== 0) {
        return {
          resolved: false,
          reason: `reconcile could not resolve the progress report (${quoted(synced.stderr || synced.stdout)})`,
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
          retry: true,
          reason: `the merge could not be committed (${firstLine(committed.stderr)})`,
        };
      }
    }
    // A clean merge here (GitHub's view was stale) is pushed too: it is the same update that
    // update-branch would make. A plain push fails, rather than overwriting, if the branch moved.
    const pushed = git(
      ['push', pushUrl, `HEAD:refs/heads/${headRef}`],
      dir,
      authEnv(token, gitEnv),
    );
    if (pushed.status !== 0) {
      if (RACE.test(pushed.stderr)) {
        return { resolved: false, retry: true, reason: 'the branch moved before the push' };
      }
      return {
        resolved: false,
        reason: `the push of the resolved merge was refused (${quoted(pushed.stderr)})`,
      };
    }
    return { resolved: true };
  } finally {
    if (added) {
      git(['merge', '--abort'], dir);
      git(['worktree', 'remove', '--force', dir]);
    }
    git(['worktree', 'prune']);
    git(['update-ref', '-d', 'refs/merge-queue/head']);
    rmSync(dir, { recursive: true, force: true });
  }
}
