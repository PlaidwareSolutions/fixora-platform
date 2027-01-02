/** Batches: members merged onto main in queue order, report conflicts reconciled, others end it. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';

import {
  BATCH_PREFIX,
  BATCH_SIZE,
  FAILED_MARKER,
  batchBody,
  buildBatch,
  migrationVersions,
  parseBatchBody,
} from './merge-queue-batch.mjs';
import { REPORT_PATH, sh } from './merge-queue-resolve.mjs';

/** A stand-in for reconcile: keeps the first side of each hunk; fails if it sees the token. */
const FAKE_RECONCILE = `
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.env.MERGE_QUEUE_TOKEN !== undefined) { console.error('token leaked'); process.exit(3); }
const root = process.argv[process.argv.indexOf('--root') + 1];
const pr = process.argv.includes('--pr') ? process.argv[process.argv.indexOf('--pr') + 1] : null;
const path = join(root, ${JSON.stringify(REPORT_PATH)});
const out = []; let skip = false;
for (const line of readFileSync(path, 'utf8').split('\\n')) {
  if (line.startsWith('${'<'.repeat(7)}')) continue;
  if (line === '${'='.repeat(7)}') { skip = true; continue; }
  if (line.startsWith('${'>'.repeat(7)}')) { skip = false; continue; }
  if (!skip) out.push(line);
}
writeFileSync(path, out.join('\\n') + (pr ? '\\ncompleted by pull request #' + pr : ''));
`;

function setup() {
  const top = mkdtempSync(join(tmpdir(), 'mq-batch-'));
  const g = (cwd, ...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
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
  write('shared.txt', 'base\n');
  g(work, 'add', '.');
  g(work, 'commit', '-qm', 'base');
  g(work, 'push', '-q', 'origin', 'HEAD:main');
  const mainSha = g(work, 'rev-parse', 'HEAD');
  const branch = (name, files, link = false) => {
    g(work, 'checkout', '-q', '-B', name, mainSha);
    for (const [path, text] of Object.entries(files)) write(path, text);
    if (link) symlinkSync('/etc/hostname', join(work, 'link.md'));
    g(work, 'add', '.');
    g(work, 'commit', '-qm', name);
    g(work, 'push', '-q', '-f', 'origin', name);
    return g(work, 'rev-parse', 'HEAD');
  };
  const heads = {
    1: branch('feat/1', { [REPORT_PATH]: 'title\nAs of: one\nend\n', 'one.txt': '1\n' }),
    2: branch('feat/2', { [REPORT_PATH]: 'title\nAs of: two\nend\n', 'two.txt': '2\n' }),
    3: branch('feat/3', { 'shared.txt': 'three\n' }),
    4: branch('feat/4', { 'shared.txt': 'four\n' }),
    5: branch('feat/5', { 'five.txt': '5\n' }, true),
    6: branch('feat/6', { 'platform/database/migrations/0002_six.sql': 'select 6;\n' }),
    7: branch('feat/7', { 'platform/database/migrations/0002_seven.sql': 'select 7;\n' }),
  };
  const repo = join(top, 'repo');
  execFileSync('git', ['clone', '-q', origin, repo], { stdio: 'ignore' });
  const reconcile = join(top, 'fake-reconcile.mjs');
  writeFileSync(reconcile, FAKE_RECONCILE);
  const member = (n) => ({ number: n, headRef: `feat/${String(n)}`, headSha: heads[n] });
  const worktrees = () => g(repo, 'worktree', 'list').split('\n').length;
  return { top, origin, repo, work, mainSha, heads, member, reconcile, worktrees, g };
}

const call = async (s, numbers, over = {}) =>
  buildBatch({
    repo: s.repo,
    repository: 'o/r',
    token: 't',
    members: numbers.map((n) => s.member(n)),
    mainSha: s.mainSha,
    reconcile: s.reconcile,
    pushUrl: s.origin,
    workdir: () => mkdtempSync(join(s.top, 'wt-')),
    env: { ...process.env, MERGE_QUEUE_TOKEN: 'secret' },
    ...over,
  });

describe('buildBatch', () => {
  test('merges each member onto main in order, reconciles the report, and pushes the batch', async () => {
    const s = setup();
    const out = await call(s, [1, 2, 3]);
    assert.equal(out.built, true);
    assert.equal(out.branch, `${BATCH_PREFIX}1-2-3`);
    assert.deepEqual(
      out.members.map((m) => m.number),
      [1, 2, 3],
    );
    const tip = s.g(s.origin, 'rev-parse', `refs/heads/${out.branch}`);
    assert.equal(tip, out.headSha);
    // every member's head and main are in the batch, so merging it lands them all
    for (const sha of [s.mainSha, s.heads[1], s.heads[2], s.heads[3]]) {
      assert.equal(s.g(s.origin, 'merge-base', '--is-ancestor', sha, tip), '');
    }
    assert.equal(s.g(s.origin, 'show', `${tip}:two.txt`), '2');
    assert.equal(s.g(s.origin, 'show', `${tip}:shared.txt`), 'three');
    assert.equal(s.g(s.origin, 'show', `${tip}:${REPORT_PATH}`), 'title\nAs of: one\nend');
    assert.equal(s.worktrees(), 1);
  });

  test('six members that all change the report become one batch that holds every one of them', async () => {
    const s = setup();
    const members = [11, 12, 13, 14, 15, 16].map((n) => {
      s.g(s.work, 'checkout', '-q', '-B', `feat/${String(n)}`, s.mainSha);
      writeFileSync(join(s.work, REPORT_PATH), `title\nAs of: ${String(n)}\nend\n`);
      writeFileSync(join(s.work, `${String(n)}.txt`), `${String(n)}\n`);
      s.g(s.work, 'add', '.');
      s.g(s.work, 'commit', '-qm', String(n));
      s.g(s.work, 'push', '-q', 'origin', `feat/${String(n)}`);
      return {
        number: n,
        headRef: `feat/${String(n)}`,
        headSha: s.g(s.work, 'rev-parse', 'HEAD'),
      };
    });
    const out = await call(s, [], { members });
    assert.equal(out.built, true);
    assert.equal(out.branch, `${BATCH_PREFIX}11-12-13-14-15-16`);
    assert.equal(out.members.length, 6);
    for (const m of members) {
      assert.equal(s.g(s.origin, 'merge-base', '--is-ancestor', m.headSha, out.headSha), '');
      assert.equal(s.g(s.origin, 'show', `${out.headSha}:${String(m.number)}.txt`), `${m.number}`);
    }
    assert.equal(s.g(s.origin, 'show', `${out.headSha}:${REPORT_PATH}`), 'title\nAs of: 11\nend');
    assert.equal(s.worktrees(), 1);
  });

  test('a member that conflicts outside the report ends the batch before it', async () => {
    const s = setup();
    const out = await call(s, [1, 3, 4]);
    assert.equal(out.built, true);
    assert.deepEqual(
      out.members.map((m) => m.number),
      [1, 3],
    );
    assert.match(out.stopped, /#4 conflicts/);
    const alone = await call(s, [3, 4]);
    assert.equal(alone.built, false);
    assert.equal(alone.retry, undefined);
    assert.match(alone.reason, /fewer than two/);
    assert.equal(s.worktrees(), 1);
  });

  test('a member holding a symbolic link ends the batch before it', async () => {
    const s = setup();
    const out = await call(s, [1, 5, 2]);
    assert.equal(out.built, false);
    assert.match(out.reason, /#5 holds symbolic links/);
  });

  test('a member whose files could not be listed is retried, never taken as free of links', async () => {
    const s = setup();
    const out = await call(s, [1, 5, 2], {
      run: (command, args, options) =>
        args.includes('ls-tree') && args.includes('-r')
          ? { status: 1, stdout: '', stderr: 'cut off' }
          : sh(command, args, options),
    });
    assert.equal(out.built, false);
    assert.equal(out.retry, true);
    assert.match(out.reason, /could not be listed/);
  });

  test('a member or main that moved is retried; bad names are refused before git runs', async () => {
    const s = setup();
    const moved = await call(s, [1, 2], {
      members: [s.member(1), { ...s.member(2), headSha: 'f'.repeat(40) }],
    });
    assert.equal(moved.retry, true);
    assert.equal((await call(s, [1, 2], { mainSha: 'f'.repeat(40) })).retry, true);
    const never = () => {
      throw new Error('git must not run');
    };
    const bad = await call(s, [1, 2], {
      run: never,
      members: [s.member(1), { ...s.member(2), headRef: '--upload-pack=x' }],
    });
    assert.equal(bad.built, false);
    assert.equal((await call(s, [1], { run: never })).built, false);
  });
});

test('with a pull request opened, the ledger names it in a commit pushed on top', async () => {
  const s = setup();
  const opened = [];
  const out = await call(s, [1, 2], {
    openPull: async (args) => {
      opened.push(args);
      return 77;
    },
  });
  assert.equal(out.built, true);
  assert.equal(out.pullNumber, 77);
  assert.equal(out.note, 'ledger rows name the batch');
  assert.equal(opened[0].branch, `${BATCH_PREFIX}1-2`);
  const tip = s.g(s.origin, 'rev-parse', `refs/heads/${out.branch}`);
  assert.equal(tip, out.headSha);
  assert.match(s.g(s.origin, 'show', `${tip}:${REPORT_PATH}`), /completed by pull request #77$/);
  assert.match(
    s.g(s.origin, 'log', '-1', '--format=%s', tip),
    /batch #77: name it in the progress ledger/,
  );
  const failed = await call(setup(), [1, 2], { openPull: async () => null });
  assert.equal(failed.built, false);
  assert.equal(failed.branch, `${BATCH_PREFIX}1-2`);
});

test('two members adding the same migration version are never batched together', async () => {
  const s = setup();
  const out = await call(s, [1, 6, 7]);
  assert.equal(out.built, true);
  assert.deepEqual(
    out.members.map((m) => m.number),
    [1, 6],
  );
  assert.match(out.stopped, /#7 adds migration 2, which an earlier member also adds/);
  // a member whose version main already has (another lane merged it first) is left out too
  s.g(s.work, 'checkout', '-q', '-B', 'main', s.mainSha);
  mkdirSync(join(s.work, 'platform/database/migrations'), { recursive: true });
  writeFileSync(join(s.work, 'platform/database/migrations/0003_main.sql'), 'select 3;\n');
  s.g(s.work, 'add', '.');
  s.g(s.work, 'commit', '-qm', 'main takes 0003');
  s.g(s.work, 'push', '-q', 'origin', 'main');
  const mainSha = s.g(s.work, 'rev-parse', 'HEAD');
  s.g(s.work, 'checkout', '-q', '-B', 'feat/8', s.mainSha);
  mkdirSync(join(s.work, 'platform/database/migrations'), { recursive: true });
  writeFileSync(join(s.work, 'platform/database/migrations/0003_eight.sql'), 'select 8;\n');
  s.g(s.work, 'add', '.');
  s.g(s.work, 'commit', '-qm', 'eight');
  s.g(s.work, 'push', '-q', 'origin', 'feat/8');
  const eight = { number: 8, headRef: 'feat/8', headSha: s.g(s.work, 'rev-parse', 'HEAD') };
  const behind = await call(s, [], { mainSha, members: [s.member(1), s.member(2), eight] });
  assert.deepEqual(
    behind.members.map((m) => m.number),
    [1, 2],
  );
  assert.match(behind.stopped, /#8 adds migration 3, which main already has/);
  // a branch built on another member carries the same file: not a clash
  s.g(s.work, 'checkout', '-q', '-B', 'feat/9', s.heads[6]);
  writeFileSync(join(s.work, 'nine.txt'), '9\n');
  s.g(s.work, 'add', '.');
  s.g(s.work, 'commit', '-qm', 'nine on six');
  s.g(s.work, 'push', '-q', 'origin', 'feat/9');
  const nine = { number: 9, headRef: 'feat/9', headSha: s.g(s.work, 'rev-parse', 'HEAD') };
  const stacked = await call(s, [], { mainSha, members: [s.member(6), nine] });
  assert.deepEqual(
    stacked.members.map((m) => m.number),
    [6, 9],
  );
  const pair = await call(s, [6, 7], { mainSha });
  assert.equal(pair.built, false);
  assert.match(pair.reason, /migration 2/);
  assert.deepEqual(
    migrationVersions(
      'platform/database/migrations/0124_a.sql\nplatform/database/migrations/README.md\nother/0124_b.sql\n',
    ),
    ['124'],
  );
});

describe('batch body', () => {
  const members = [
    { number: 1, headSha: 'a'.repeat(40) },
    { number: 2, headSha: 'b'.repeat(40) },
  ];
  test('round-trips its members and base, and records a failure', () => {
    const body = batchBody({ members, baseSha: 'c'.repeat(40) });
    assert.deepEqual(parseBatchBody(body), { baseSha: 'c'.repeat(40), members, failed: false });
    assert.equal(parseBatchBody(`${body}\n\n${FAILED_MARKER}`).failed, true);
  });

  test('a body of two up to the most members is read, one more is not', () => {
    const baseSha = 'c'.repeat(40);
    const of = (n) =>
      Array.from({ length: n }, (_, i) => ({ number: i + 1, headSha: `${i}`.repeat(40) }));
    assert.equal(BATCH_SIZE, 6);
    for (const n of [2, 3, 6]) {
      assert.deepEqual(parseBatchBody(batchBody({ members: of(n), baseSha })).members, of(n));
    }
    assert.equal(parseBatchBody(batchBody({ members: of(7), baseSha })), null);
  });

  test('anything the queue could not have written is ignored', () => {
    assert.equal(parseBatchBody('no marker'), null);
    assert.equal(
      parseBatchBody(batchBody({ members: members.slice(0, 1), baseSha: 'c'.repeat(40) })),
      null,
    );
    assert.equal(parseBatchBody(batchBody({ members, baseSha: 'main' })), null);
    assert.equal(
      parseBatchBody(
        batchBody({
          members: [members[0], { number: 2, headSha: 'HEAD' }],
          baseSha: 'c'.repeat(40),
        }),
      ),
      null,
    );
  });
});
