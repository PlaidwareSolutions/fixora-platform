/** Report-only conflicts: resolved with main's reconcile and pushed; anything else is left alone. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';

import {
  REPORT_PATH,
  authEnv,
  quoted,
  reconcileEnv,
  resolveReportConflict,
  sh,
} from './merge-queue-resolve.mjs';

const OURS = '<'.repeat(7);
const SEP = '='.repeat(7);
const THEIRS = '>'.repeat(7);

/** A stand-in for reconcile: keeps the branch's side of each hunk, or fails when told to. */
const FAKE_RECONCILE = `
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[process.argv.indexOf('--root') + 1];
if (process.env.MERGE_QUEUE_TOKEN !== undefined) { console.error('token leaked'); process.exit(3); }
if (process.argv.includes('--fail')) { console.error('conflict at line 2 is not only in computed lines @someone'); process.exit(1); }
const path = join(root, ${JSON.stringify(REPORT_PATH)});
const out = []; let skip = false;
for (const line of readFileSync(path, 'utf8').split('\\n')) {
  if (line.startsWith('${OURS}')) continue;
  if (line === '${SEP}') { skip = true; continue; }
  if (line.startsWith('${THEIRS}')) { skip = false; continue; }
  if (!skip) out.push(line);
}
writeFileSync(path, out.join('\\n').replace('As of: x', 'As of: synced'));
`;

function setup({ otherConflict = false, reportConflict = true, symlink = false } = {}) {
  const top = mkdtempSync(join(tmpdir(), 'mq-resolve-'));
  const g = (cwd, ...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  const origin = join(top, 'origin.git');
  const work = join(top, 'work');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, work], { stdio: 'ignore' });
  const write = (path, text) => {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  };
  write(REPORT_PATH, 'title\nAs of: base\nend\n');
  write('a.txt', 'a\n');
  g(work, 'add', '.');
  g(work, 'commit', '-qm', 'base');
  g(work, 'push', '-q', 'origin', 'HEAD:main');
  g(work, 'checkout', '-qb', 'feat/x');
  if (reportConflict) write(REPORT_PATH, 'title\nAs of: x\nend\n');
  else write('b.txt', 'b\n');
  if (otherConflict) write('a.txt', 'branch\n');
  if (symlink) symlinkSync('/etc/hostname', join(work, 'link.md'));
  g(work, 'add', '.');
  g(work, 'commit', '-qm', 'branch');
  g(work, 'push', '-q', 'origin', 'feat/x');
  const headSha = g(work, 'rev-parse', 'HEAD');
  g(work, 'checkout', '-q', 'main');
  write(REPORT_PATH, 'title\nAs of: main\nend\n');
  if (otherConflict) write('a.txt', 'main\n');
  g(work, 'commit', '-qam', 'main moved');
  g(work, 'push', '-q', 'origin', 'main');
  const mainSha = g(work, 'rev-parse', 'HEAD');
  // the queue's own checkout: main, as actions/checkout leaves it
  const repo = join(top, 'repo');
  execFileSync('git', ['clone', '-q', origin, repo], { stdio: 'ignore' });
  const reconcile = join(top, 'fake-reconcile.mjs');
  writeFileSync(reconcile, FAKE_RECONCILE);
  const branchHead = () => g(origin, 'rev-parse', 'refs/heads/feat/x');
  const worktrees = () => g(repo, 'worktree', 'list').split('\n').length;
  return { top, origin, repo, work, headSha, mainSha, reconcile, branchHead, worktrees, g };
}

const call = (s, over = {}) =>
  resolveReportConflict({
    repo: s.repo,
    repository: 'o/r',
    token: 't',
    entry: { headRef: 'feat/x', headSha: s.headSha },
    mainSha: s.mainSha,
    reconcile: s.reconcile,
    pushUrl: s.origin,
    workdir: () => mkdtempSync(join(s.top, 'wt-')),
    env: { ...process.env, MERGE_QUEUE_TOKEN: 'secret' },
    ...over,
  });

describe('resolveReportConflict', () => {
  test('a conflict only in the report is resolved by reconcile, committed as a merge and pushed', () => {
    const s = setup();
    assert.deepEqual(call(s), { resolved: true });
    const head = s.branchHead();
    assert.equal(
      s.g(s.origin, 'rev-list', '--parents', '-n', '1', head),
      `${head} ${s.headSha} ${s.mainSha}`,
    );
    assert.equal(s.g(s.origin, 'show', `${head}:${REPORT_PATH}`), 'title\nAs of: synced\nend');
    assert.equal(s.worktrees(), 1);
  });

  test('a merge that is clean here (GitHub was stale) is pushed as a plain update', () => {
    const s = setup({ reportConflict: false });
    assert.deepEqual(call(s), { resolved: true });
    const head = s.branchHead();
    assert.equal(
      s.g(s.origin, 'rev-list', '--parents', '-n', '1', head),
      `${head} ${s.headSha} ${s.mainSha}`,
    );
  });

  test('a branch that moves between fetch and push is retried and never overwritten', () => {
    const s = setup();
    const racing = (command, args, options) => {
      if (command === 'git' && args.includes('push')) {
        s.g(s.work, 'checkout', '-q', 'feat/x');
        writeFileSync(join(s.work, 'c.txt'), 'c\n');
        s.g(s.work, 'add', '.');
        s.g(s.work, 'commit', '-qm', 'lane pushed');
        s.g(s.work, 'push', '-q', 'origin', 'feat/x');
      }
      return sh(command, args, options);
    };
    const out = call(s, { run: racing });
    assert.equal(out.retry, true);
    assert.equal(s.branchHead(), s.g(s.work, 'rev-parse', 'feat/x'));
    assert.equal(s.worktrees(), 1);
  });

  test('a branch holding a symbolic link is refused and nothing is pushed', () => {
    const s = setup({ symlink: true });
    const out = call(s);
    assert.equal(out.resolved, false);
    assert.equal(out.retry, undefined);
    assert.match(out.reason, /symbolic links/);
    assert.equal(s.branchHead(), s.headSha);
    assert.equal(s.worktrees(), 1);
  });

  test('a list of files that could not be read is never taken as "no symbolic links"', () => {
    const s = setup({ symlink: true });
    const cutOff = (command, args, options) =>
      args.includes('ls-files')
        ? { status: 1, stdout: '100644 abc 0\ta.txt\n', stderr: 'ENOBUFS' }
        : sh(command, args, options);
    const out = call(s, { run: cutOff });
    assert.equal(out.resolved, false);
    assert.equal(out.retry, true);
    assert.match(out.reason, /could not be listed/);
    assert.equal(s.branchHead(), s.headSha);
    assert.equal(s.worktrees(), 1);
  });

  test('a deleted branch is refused, not retried forever', () => {
    const s = setup();
    s.g(s.work, 'push', '-q', 'origin', '--delete', 'feat/x');
    const out = call(s);
    assert.equal(out.resolved, false);
    assert.equal(out.retry, undefined);
    assert.match(out.reason, /no longer exists/);
  });

  test('a conflict in another file too is refused and nothing is pushed', () => {
    const s = setup({ otherConflict: true });
    const out = call(s);
    assert.equal(out.resolved, false);
    assert.equal(out.retry, undefined);
    assert.match(out.reason, /not only in the progress report \(.*a\.txt/);
    assert.equal(s.branchHead(), s.headSha);
    assert.equal(s.worktrees(), 1);
  });

  test('reconcile refusing is refused with its message, quoted, and nothing is pushed', () => {
    const s = setup();
    const failing = join(s.top, 'failing.mjs');
    writeFileSync(failing, FAKE_RECONCILE.replace("process.argv.includes('--fail')", 'true'));
    const out = call(s, { reconcile: failing });
    assert.equal(out.resolved, false);
    assert.match(out.reason, /reconcile could not resolve.*`conflict at line 2 .*someone`/);
    assert.doesNotMatch(out.reason, /@/);
    assert.equal(s.branchHead(), s.headSha);
    assert.equal(s.worktrees(), 1);
  });

  test('a branch or main that moved since the read is retried, not resolved', () => {
    const s = setup();
    assert.equal(call(s, { entry: { headRef: 'feat/x', headSha: 'f'.repeat(40) } }).retry, true);
    assert.equal(call(s, { mainSha: 'f'.repeat(40) }).retry, true);
    assert.equal(s.branchHead(), s.headSha);
  });

  test('unexpected ids or branch names are refused before git runs', () => {
    const s = setup();
    const never = () => {
      throw new Error('git must not run');
    };
    assert.equal(
      call(s, { run: never, entry: { headRef: '--upload-pack=x', headSha: s.headSha } }).resolved,
      false,
    );
    assert.equal(
      call(s, { run: never, entry: { headRef: 'feat/x', headSha: 'HEAD' } }).resolved,
      false,
    );
    assert.equal(call(s, { run: never, mainSha: 'main' }).resolved, false);
  });

  test('reconcile gets no token, and quoted text cannot mention or break out of code', () => {
    const env = reconcileEnv({ PATH: '/bin', MERGE_QUEUE_TOKEN: 's', GITHUB_TOKEN: 'g' });
    assert.deepEqual(Object.keys(env).sort(), [
      'GIT_CONFIG_NOSYSTEM',
      'GIT_TERMINAL_PROMPT',
      'PATH',
    ]);
    assert.equal(quoted('hi @all `x`\nsecond'), '`hi all x`');
  });

  test('the token reaches git only through the environment', () => {
    const env = authEnv('secret-token', {});
    assert.equal(env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
    assert.equal(
      env.GIT_CONFIG_VALUE_0,
      `AUTHORIZATION: basic ${Buffer.from('x-access-token:secret-token').toString('base64')}`,
    );
    assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  });
});

describe('sh', () => {
  test('an output far over 1 MiB is read whole', () => {
    const size = 5 * 1024 * 1024;
    const out = sh(process.execPath, ['-e', `process.stdout.write('x'.repeat(${String(size)}))`]);
    assert.equal(out.status, 0);
    assert.equal(out.stdout.length, size);
  });

  test('a command cut off is a failure, also when it ends with 0', () => {
    const stubborn = `process.on('SIGTERM', () => {});
      process.stdout.write('x'.repeat(5000), () => setTimeout(() => process.exit(0), 200));`;
    const out = sh(process.execPath, ['-e', stubborn], { maxBuffer: 1000 });
    assert.notEqual(out.status, 0);
    assert.match(out.stderr, /ENOBUFS/);
    assert.notEqual(sh('no-such-command-here', []).status, 0);
  });
});
