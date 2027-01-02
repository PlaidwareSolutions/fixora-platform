/**
 * Merge queue: testing up to six pull requests together (2026-12-01, owner go-ahead to make the
 * queue faster; up to three until 2027-01-01).
 *
 * One at a time, the queue merges at most one pull request per CI run of about 20 minutes. When the
 * first two to six entries are each ready (green on their own head, no unresolved conversation),
 * the queue instead builds one combined head: `main`, then each entry merged in, in queue order,
 * with a progress-report-only conflict resolved by `main`'s own reconcile as in
 * merge-queue-resolve.mjs. It pushes that head to a branch of its own (`merge-queue/batch-<numbers>`)
 * and opens a pull request for it, so CI runs once on exactly the tree that would land. If that run
 * passes, merging the batch pull request lands every member at once (each member's head is in it,
 * so GitHub marks the member merged). If it fails, the members go through one at a time, which
 * finds the culprit as before. A member whose merge into the batch conflicts in any other file ends
 * the batch before it.
 *
 * Security: as merge-queue-resolve.mjs. Nothing from a pull request is executed: the members are
 * merged in a separate worktree with hooks off, system git config ignored and symbolic links
 * refused; reconcile is `main`'s copy and runs without the token; the token reaches git only for
 * the push, through the environment. The only branch it writes is the batch branch, which belongs
 * to the queue (so that push may replace it); lanes' branches are never written.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  IDENTITY,
  RECONCILE,
  REPORT_PATH,
  SAFE_GIT,
  authEnv,
  quoted,
  reconcileEnv,
  sh,
} from './merge-queue-resolve.mjs';

export const BATCH_PREFIX = 'merge-queue/batch-';
/** The most entries tested together. */
export const BATCH_SIZE = 6;
/** Marks the batch pull request's body; the JSON after it names the members and the base. */
export const BATCH_MARKER = 'merge-queue-batch';
/** Added to a batch pull request's body when its CI failed, so its members go one at a time. */
export const FAILED_MARKER = '<!-- merge-queue-batch-failed -->';

/** Where migrations live; a file's version is its leading digits (`pnpm db:validate` rule). */
export const MIGRATIONS = 'platform/database/migrations/';

/** `[version, path]` of each migration file named in `git diff --name-only` output. */
export function migrationFiles(names) {
  return String(names)
    .split('\n')
    .map((name) => name.trim())
    .map((name) => [/^platform\/database\/migrations\/(\d+)_[^/]*$/.exec(name)?.[1], name])
    .filter(([v]) => v !== undefined)
    .map(([v, name]) => [String(Number(v)), name]);
}

/** Versions of the migration files named in `git diff --name-only` output. */
export const migrationVersions = (names) => migrationFiles(names).map(([v]) => v);

const SHA = /^[0-9a-f]{40}$/;
const REF = /^[\w./-]+$/;
const MARKERS = /^(<{7}|>{7})(\s|$)|^={7}\s?$/m;

/** The batch pull request body: what it is, and the members and base as JSON in a comment. */
export function batchBody({ members, baseSha }) {
  const list = members.map((m) => `- #${String(m.number)} at \`${m.headSha}\``).join('\n');
  const data = JSON.stringify({
    base: baseSha,
    members: members.map((m) => ({ number: m.number, headSha: m.headSha })),
  });
  return [
    'The merge queue tests these pull requests together on `main` and merges them all if CI passes; if it fails, they go one at a time. Do not push to this branch, review or merge it by hand.',
    '',
    list,
    '',
    `<!-- ${BATCH_MARKER} ${data} -->`,
  ].join('\n');
}

/** The members and base a batch body records, or null when it records none it could have written. */
export function parseBatchBody(body) {
  const found = new RegExp(`<!-- ${BATCH_MARKER} (\\{[^\\n]*\\}) -->`).exec(String(body ?? ''));
  if (!found) return null;
  let data;
  try {
    data = JSON.parse(found[1]);
  } catch {
    return null;
  }
  if (!SHA.test(String(data?.base)) || !Array.isArray(data.members)) return null;
  if (data.members.length < 2 || data.members.length > BATCH_SIZE) return null;
  for (const m of data.members) {
    if (!Number.isInteger(m?.number) || m.number < 1 || !SHA.test(String(m.headSha))) return null;
  }
  return {
    baseSha: data.base,
    members: data.members.map((m) => ({ number: m.number, headSha: m.headSha })),
    failed: String(body).includes(FAILED_MARKER),
  };
}

/**
 * Builds the combined head of `members` (`[{ number, headRef, headSha }]`, queue order) on
 * `mainSha` and pushes it to the batch branch. Returns `{ built: true, branch, headSha, members }`
 * with the members it holds (at least two), `{ built: false, retry: true, reason }` after a race or
 * a runner fault, or `{ built: false, reason }` when fewer than two members merge cleanly (the queue
 * then goes one at a time).
 */
export async function buildBatch({
  repo,
  repository,
  token,
  members,
  mainSha,
  run = sh,
  workdir = () => mkdtempSync(join(tmpdir(), 'merge-queue-batch-')),
  reconcile = RECONCILE,
  read = (path) => readFileSync(path, 'utf8'),
  pushUrl = `https://github.com/${String(repository)}.git`,
  env = process.env,
  openPull = null,
}) {
  if (!SHA.test(mainSha) || !Array.isArray(members) || members.length < 2) {
    return { built: false, reason: 'an unexpected batch' };
  }
  for (const m of members) {
    if (
      !Number.isInteger(m.number) ||
      !SHA.test(m.headSha) ||
      typeof m.headRef !== 'string' ||
      m.headRef.startsWith('-') ||
      !REF.test(m.headRef)
    ) {
      return {
        built: false,
        reason: `an unexpected commit id or branch name on #${String(m.number)}`,
      };
    }
  }
  const gitEnv = { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  const git = (args, cwd = repo, withEnv = gitEnv) =>
    run('git', [...SAFE_GIT, ...args], { cwd, env: withEnv });
  const refOf = (i) => `refs/merge-queue/batch/${String(i)}`;
  const fetched = git([
    'fetch',
    '--no-tags',
    'origin',
    '+refs/heads/main:refs/remotes/origin/main',
    ...members.map((m, i) => `+refs/heads/${m.headRef}:${refOf(i)}`),
  ]);
  if (fetched.status !== 0) {
    return { built: false, retry: true, reason: `fetch failed (${quoted(fetched.stderr)})` };
  }
  const moved =
    git(['rev-parse', 'refs/remotes/origin/main']).stdout.trim() !== mainSha ||
    members.some((m, i) => git(['rev-parse', refOf(i)]).stdout.trim() !== m.headSha);
  const dir = workdir();
  let added = false;
  try {
    if (moved) {
      return {
        built: false,
        retry: true,
        reason: 'a member or main moved since the queue read them',
      };
    }
    const add = git(['worktree', 'add', '--detach', dir, mainSha]);
    if (add.status !== 0) {
      return { built: false, retry: true, reason: `no worktree (${quoted(add.stderr)})` };
    }
    added = true;
    const included = [];
    let stopped = '';
    // versions main already has, then those each included member adds; the same file arriving
    // twice (a branch built on another member, or on main) is not a clash. Fails open: if git
    // cannot answer, CI's db:validate still catches a clash.
    const onMain = new Map(
      migrationFiles(git(['ls-tree', '--name-only', mainSha, '--', MIGRATIONS]).stdout),
    );
    const taken = new Map(onMain);
    for (const m of members) {
      // two lanes often take the same next migration number; such a pair would only fail CI
      const files = migrationFiles(
        git([
          'diff',
          '--name-only',
          '--no-renames',
          '--diff-filter=A',
          `${mainSha}...${m.headSha}`,
          '--',
          MIGRATIONS,
        ]).stdout,
      );
      const clash = files.find(([v, path]) => taken.has(v) && taken.get(v) !== path)?.[0];
      if (clash !== undefined) {
        stopped = `#${String(m.number)} adds migration ${clash}, which ${onMain.has(clash) ? 'main already has' : 'an earlier member also adds'}`;
        break;
      }
      const listed = git(['ls-tree', '-r', m.headSha]);
      if (listed.status !== 0) {
        return {
          built: false,
          retry: true,
          reason: `the files of #${String(m.number)} could not be listed (${quoted(listed.stderr)})`,
        };
      }
      if (listed.stdout.split('\n').some((line) => line.startsWith('120000 '))) {
        stopped = `#${String(m.number)} holds symbolic links`;
        break;
      }
      const message = `Merge queue batch: merge #${String(m.number)}`;
      const merged = git([...IDENTITY, 'merge', '--no-ff', '-m', message, m.headSha], dir);
      if (merged.status !== 0) {
        const conflicted = git(['diff', '--name-only', '--diff-filter=U'], dir)
          .stdout.split('\n')
          .filter((line) => line !== '');
        let resolved = conflicted.length === 1 && conflicted[0] === REPORT_PATH;
        if (resolved) {
          const synced = run('node', [reconcile, '--sync', '--root', dir], {
            cwd: dir,
            env: reconcileEnv(env),
          });
          resolved =
            synced.status === 0 &&
            !MARKERS.test(read(join(dir, REPORT_PATH))) &&
            git(['add', '--', REPORT_PATH], dir).status === 0 &&
            git(['diff', '--name-only', '--diff-filter=U'], dir).stdout.trim() === '' &&
            git([...IDENTITY, 'commit', '--no-edit', '--no-verify'], dir).status === 0;
        }
        if (!resolved) {
          git(['merge', '--abort'], dir);
          stopped = `#${String(m.number)} conflicts with the members before it or with main`;
          break;
        }
      }
      included.push(m);
      for (const [v, path] of files) if (!taken.has(v)) taken.set(v, path);
    }
    if (included.length < 2) {
      return {
        built: false,
        reason: `fewer than two members merge together${stopped ? ` (${stopped})` : ''}`,
      };
    }
    const headSha = git(['rev-parse', 'HEAD'], dir).stdout.trim();
    const branch = `${BATCH_PREFIX}${included.map((m) => String(m.number)).join('-')}`;
    // the batch branch is the queue's own, so it may replace an earlier batch of the same members
    const pushed = git(
      ['push', pushUrl, `+HEAD:refs/heads/${branch}`],
      dir,
      authEnv(token, gitEnv),
    );
    if (pushed.status !== 0) {
      return {
        built: false,
        retry: true,
        reason: `the push was refused (${quoted(pushed.stderr)})`,
      };
    }
    if (typeof openPull !== 'function') {
      return { built: true, branch, headSha, members: included, stopped };
    }
    // Operating model section 8: the ledger rows a batch completes name the batch pull request,
    // so its number is written with `reconcile --sync --pr` once the pull request exists.
    const pullNumber = await openPull({ branch, members: included });
    if (!Number.isInteger(pullNumber)) {
      return {
        built: false,
        retry: true,
        branch,
        reason: 'the batch pull request could not be opened',
      };
    }
    const named = run('node', [reconcile, '--sync', '--pr', String(pullNumber), '--root', dir], {
      cwd: dir,
      env: reconcileEnv(env),
    });
    let note = '';
    if (named.status !== 0) {
      note = `reconcile --pr failed (${quoted(named.stderr || named.stdout)})`;
    } else if (git(['status', '--porcelain', '--', REPORT_PATH], dir).stdout.trim() !== '') {
      const committed =
        git(['add', '--', REPORT_PATH], dir).status === 0 &&
        git(
          [
            ...IDENTITY,
            'commit',
            '--no-verify',
            '-m',
            `Merge queue batch #${String(pullNumber)}: name it in the progress ledger`,
          ],
          dir,
        ).status === 0;
      const again =
        committed &&
        git(['push', pushUrl, `+HEAD:refs/heads/${branch}`], dir, authEnv(token, gitEnv)).status ===
          0;
      note = again ? 'ledger rows name the batch' : 'the ledger commit could not be pushed';
    }
    return {
      built: true,
      branch,
      headSha: git(['rev-parse', 'HEAD'], dir).stdout.trim(),
      members: included,
      stopped,
      pullNumber,
      note,
    };
  } finally {
    if (added) {
      git(['merge', '--abort'], dir);
      git(['worktree', 'remove', '--force', dir]);
    }
    git(['worktree', 'prune']);
    members.forEach((_, i) => git(['update-ref', '-d', refOf(i)]));
    rmSync(dir, { recursive: true, force: true });
  }
}
