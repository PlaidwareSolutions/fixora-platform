/** Report-only conflicts: resolved with main's reconcile and pushed; anything else is left alone. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';

import { REPORT_PATH, authEnv, resolveReportConflict } from './merge-queue-resolve.mjs';

const OURS = '<'.repeat(7);
const SEP = '='.repeat(7);
const THEIRS = '>'.repeat(7);

/** A stand-in for reconcile: keeps the branch's side of each hunk, or fails when told to. */
const FAKE_RECONCILE = `
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[process.argv.indexOf('--root') + 1];
if (process.env.FAKE_RECONCILE_FAIL) { console.error('conflict at line 2 is not only in computed lines'); process.exit(1); }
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

function setup({ otherConflict = false } = {}) {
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
  write(REPORT_PATH, 'title\nAs of: x\nend\n');
  if (otherConflict) write('a.txt', 'branch\n');
  g(work, 'commit', '-qam', 'branch');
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
  return { top, origin, repo, headSha, mainSha, reconcile, branchHead, g };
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
    assert.equal(s.g(s.repo, 'worktree', 'list').split('\n').length, 1);
  });

  test('a conflict in another file too is refused and nothing is pushed', () => {
    const s = setup({ otherConflict: true });
    const out = call(s);
    assert.equal(out.resolved, false);
    assert.equal(out.retry, undefined);
    assert.match(out.reason, /not only in the progress report \(.*a\.txt/);
    assert.equal(s.branchHead(), s.headSha);
  });

  test('reconcile refusing is refused with its message and nothing is pushed', () => {
    const s = setup();
    process.env.FAKE_RECONCILE_FAIL = '1';
    try {
      const out = call(s);
      assert.equal(out.resolved, false);
      assert.match(out.reason, /reconcile could not resolve.*not only in computed lines/);
    } finally {
      delete process.env.FAKE_RECONCILE_FAIL;
    }
    assert.equal(s.branchHead(), s.headSha);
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
