/**
 * FIX-DEP-008, decision D-1 (AC-1): `promote.mjs check` against an in-memory fake of `gh api`. A
 * complete approval passes and prints the steps; each missing or wrong piece is a deliberate case
 * with its exit code and reason; every GitHub call is a `GET`. The real Staging manifest gives the
 * repository. No test calls GitHub.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  OWNER_LABEL,
  PROMOTIONS_DIR,
  main,
  recordProblems,
  repositoryOf,
  smokeProblem,
} from './promote.mjs';
import { summaryLine } from './smoke.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'deploy/railway/staging.json'), 'utf8'));
const REPO = repositoryOf(manifest);
const OWNER = REPO.split('/')[0];

const SHA = 'a'.repeat(40);
const PREVIOUS = 'b'.repeat(40);
const ADDED = 'c'.repeat(40);
const NAME = `2026-12-02-${SHA.slice(0, 7)}.json`;
const SMOKE = summaryLine({
  environment: 'staging',
  sha: SHA,
  code: 0,
  counts: { pass: 31, fail: 0, refused: 0, provenSkips: 0 },
  at: Date.parse('2026-12-02T09:00:00Z'),
});

function record(overrides = {}) {
  return {
    environment: 'production',
    commit: SHA,
    approved_by: 'owner',
    approved_at: '2026-12-02T10:15:00Z',
    staging_smoke: SMOKE,
    rollback_to: PREVIOUS,
    ...overrides,
  };
}

/** A fake GitHub: `state` shapes each answer; every call is recorded. */
function world(state = {}) {
  const s = {
    loggedIn: true,
    listing: [{ type: 'file', name: NAME }],
    body: record(),
    compare: 'ahead',
    rollbackCompare: 'ahead',
    check: {
      name: 'checks',
      id: 9,
      status: 'completed',
      conclusion: 'success',
      app: { slug: 'github-actions' },
    },
    committedAt: '2026-12-02T08:00:00Z',
    remote: `https://github.com/${REPO}.git`,
    history: [{ sha: ADDED }],
    pulls: [
      {
        number: 700,
        merged_at: '2026-12-02T10:15:00Z',
        base: { ref: 'main' },
        labels: [{ name: OWNER_LABEL }],
      },
    ],
    mergedBy: OWNER,
    ...state,
  };
  const calls = [];
  const lines = [];
  const ok = (value) => ({ status: 0, stdout: JSON.stringify(value) });
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'auth') return { status: s.loggedIn ? 0 : 1, stdout: '' };
    assert.deepEqual(args.slice(0, 3), ['api', '--method', 'GET'], `not a GET: ${args.join(' ')}`);
    const path = args[3];
    if (path === `repos/${REPO}/contents/${PROMOTIONS_DIR}?ref=main`) {
      return s.listing === null ? { status: 1, stdout: '' } : ok(s.listing);
    }
    if (path.startsWith(`repos/${REPO}/contents/${PROMOTIONS_DIR}/`)) {
      const text = typeof s.body === 'string' ? s.body : JSON.stringify(s.body);
      return ok({ encoding: 'base64', content: Buffer.from(text).toString('base64') });
    }
    if (path === `repos/${REPO}/compare/${SHA}...main`) return ok({ status: s.compare });
    if (path.startsWith(`repos/${REPO}/compare/`)) return ok({ status: s.rollbackCompare });
    if (path.startsWith(`repos/${REPO}/commits/${SHA}/check-runs`)) {
      return ok({ check_runs: s.check === null ? [] : [s.check] });
    }
    if (path.startsWith(`repos/${REPO}/commits?sha=main&path=`)) return ok(s.history);
    if (path === `repos/${REPO}/commits/${SHA}`)
      return ok({ commit: { committer: { date: s.committedAt } } });
    if (path === `repos/${REPO}/commits/${ADDED}/pulls?per_page=100`) return ok(s.pulls);
    if (path === `repos/${REPO}/pulls/700`) return ok({ merged_by: { login: s.mergedBy } });
    throw new Error(`unexpected gh call ${path}`);
  };
  return {
    calls,
    lines,
    text: () => lines.join('\n'),
    run: (argv = ['check', '--sha', SHA]) =>
      main(argv, {
        gh,
        git: (args) => {
          assert.deepEqual(args, ['remote', 'get-url', 'origin']);
          return { status: 0, stdout: `${s.remote}\n` };
        },
        out: (line) => lines.push(line),
        manifest,
      }),
  };
}

describe('promote.mjs check (FIX-DEP-008 D-1, AC-1)', () => {
  test('a complete owner approval passes, prints the steps in order, and reads only', async () => {
    const w = world();
    assert.equal(await w.run(), 0);
    assert.match(w.text(), /PASS a{40} may be promoted to Production/);
    assert.match(w.text(), /1\. approval: .* merged by the owner in #700/);
    assert.match(w.text(), /DATABASE_MIGRATION_URL/);
    assert.match(w.text(), /redeploy b{40}/);
    // G-DEP-008-3: the live project is read before the release, never after it only
    const verify = w
      .text()
      .search(
        /\d\. verify: node scripts\/railway\/apply\.mjs verify --environment production; it must pass/,
      );
    assert.ok(verify > 0 && verify < w.text().search(/\d\. release: /));
    for (const args of w.calls) assert.ok(args[0] === 'auth' || args[2] === 'GET');
  });

  test('the first release (rollback_to null) passes and says there is no previous commit', async () => {
    const w = world({ body: record({ rollback_to: null }) });
    assert.equal(await w.run(), 0);
    assert.match(w.text(), /the first release has no previous commit/);
  });

  const refusals = [
    ['no approval record', { listing: [] }, /no owner approval is recorded on main/],
    [
      'a record for another commit only',
      { listing: [{ type: 'file', name: '2026-12-02-ddddddd.json' }] },
      /no owner approval/,
    ],
    [
      'two records for one commit',
      {
        listing: [
          { type: 'file', name: NAME },
          { type: 'file', name: `2026-12-03-${SHA.slice(0, 7)}.json` },
        ],
      },
      /more than one approval record/,
    ],
    ['the directory missing on main', { listing: null }, /gh api GET .* failed/],
    ['a record that is not JSON', { body: '{not json' }, /is not JSON/],
    [
      'another environment',
      { body: record({ environment: 'staging' }) },
      /environment is not "production"/,
    ],
    [
      'another commit inside',
      { body: record({ commit: 'e'.repeat(40) }) },
      /commit is not the commit being promoted/,
    ],
    [
      'a personal name as approver',
      { body: record({ approved_by: 'Somebody' }) },
      /approved_by is not "owner"/,
    ],
    [
      'a local time',
      { body: record({ approved_at: '2026-12-02 10:15' }) },
      /approved_at is not a UTC time/,
    ],
    [
      'a date that is not the file name date',
      { body: record({ approved_at: '2026-12-03T10:15:00Z' }) },
      /file name date/,
    ],
    ['an extra field', { body: { ...record(), note: 'x' } }, /must hold exactly/],
    [
      'a smoke field that is not a SUMMARY',
      { body: record({ staging_smoke: 'passed' }) },
      /not a smoke SUMMARY line/,
    ],
    [
      'a malformed rollback commit',
      { body: record({ rollback_to: 'abc' }) },
      /rollback_to is neither/,
    ],
    [
      'rolling back to itself',
      { body: record({ rollback_to: SHA }) },
      /rollback_to is the commit being promoted/,
    ],
    ['gh not logged in', { loggedIn: false }, /gh is not logged in/],
    [
      'a checkout whose origin is another repository',
      { remote: 'git@github.com:someone/fork.git' },
      /not this checkout's origin/,
    ],
    [
      'a record file not named by date',
      { listing: [{ type: 'file', name: `approval-${SHA.slice(0, 7)}.json` }] },
      /is not named/,
    ],
  ];
  for (const [label, state, reason] of refusals) {
    test(`refused (exit 2): ${label}`, async () => {
      const w = world(state);
      assert.equal(await w.run(), 2);
      assert.match(w.text(), reason);
      assert.doesNotMatch(w.text(), /railway-promote PASS/);
    });
  }

  const failures = [
    ['the commit is not on main', { compare: 'diverged' }, /is not on main/],
    [
      'checks failed',
      { check: { name: 'checks', id: 9, status: 'completed', conclusion: 'failure' } },
      /not green/,
    ],
    [
      'checks still running',
      { check: { name: 'checks', id: 9, status: 'in_progress' } },
      /not green/,
    ],
    ['no checks run', { check: null }, /not green/],
    [
      'the Staging smoke failed',
      {
        body: record({
          staging_smoke: SMOKE.replace('result=PASS', 'result=FAIL').replace(
            'failed=0',
            'failed=1',
          ),
        }),
      },
      /not a passing staging SUMMARY/,
    ],
    [
      'the smoke of a Staging that was rolled back on purpose',
      { body: record({ staging_smoke: SMOKE.replace(' at=', ' rolled_back=true at=') }) },
      /not a passing staging SUMMARY/,
    ],
    [
      'the Staging smoke at another commit',
      { body: record({ staging_smoke: SMOKE.replace(SHA, 'f'.repeat(40)) }) },
      /another commit/,
    ],
    [
      'a Development smoke',
      {
        body: record({
          staging_smoke: SMOKE.replace('environment=staging', 'environment=development'),
        }),
      },
      /not a passing staging/,
    ],
    ['rollback_to not an ancestor', { rollbackCompare: 'behind' }, /not an ancestor/],
    [
      'the record was edited after it was added',
      { history: [{ sha: ADDED }, { sha: PREVIOUS }] },
      /never edited/,
    ],
    [
      'the record reached main with no pull request',
      { pulls: [] },
      /exactly one merged pull request/,
    ],
    [
      'the approval pull request is not labelled needs-owner',
      {
        pulls: [
          { number: 700, merged_at: '2026-12-02T10:15:00Z', base: { ref: 'main' }, labels: [] },
        ],
      },
      /not labelled needs-owner/,
    ],
    [
      'merged by someone other than the owner',
      { mergedBy: 'someone-else' },
      /not merged by the repository owner/,
    ],
  ];
  for (const [label, state, reason] of failures) {
    test(`fails (exit 1): ${label}`, async () => {
      const w = world(state);
      assert.equal(await w.run(), 1);
      assert.match(w.text(), reason);
      assert.doesNotMatch(w.text(), /railway-promote PASS/);
    });
  }

  test('usage: no command, no sha, a short or upper-case sha, an unknown flag', async () => {
    for (const argv of [
      [],
      ['check'],
      ['check', '--sha', 'abc1234'],
      ['check', '--sha', 'A'.repeat(40)],
      ['verify', '--sha', SHA],
      ['check', '--sha', SHA, '--force'],
    ]) {
      const w = world();
      assert.equal(await w.run(argv), 2, argv.join(' '));
      assert.deepEqual(w.calls, []);
    }
  });

  test('the helpers: a well-formed record has no problem; the smoke line must pass at the commit', () => {
    assert.deepEqual(recordProblems(record(), SHA, NAME), []);
    assert.equal(smokeProblem(SMOKE, SHA), undefined);
    assert.match(smokeProblem(SMOKE.replace('passed=31', 'passed=0'), SHA), /passed no check/);
    assert.deepEqual(recordProblems(null, SHA, NAME), ['the record is not a JSON object']);
  });

  test('the repository is the one the Staging manifest deploys from', () => {
    assert.match(REPO, /^[^/]+\/fixora-platform$/);
    assert.throws(() => repositoryOf({ services: [] }), /exactly one repository/);
  });
});
