/**
 * Tests for the repository constant and link builders: the URL is the literal Fixora repository,
 * every builder validates its parts, and `isRepositoryUrl` accepts nothing but the repository
 * and well-formed paths beneath it.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_BRANCH,
  REPOSITORY_URL,
  REPOSITORY_URL_PREFIX,
  branchUrl,
  commitUrl,
  compareUrl,
  isRepositoryUrl,
  pullRequestUrl,
  requirementDocUrl,
  runUrl,
} from './repository.mjs';

const SHA = 'e94903f686dd6dc9573a2e4395ebeb7207bf03ee';

describe('repository constant', () => {
  test('names the Fixora repository literally, without a trailing slash', () => {
    assert.equal(REPOSITORY_URL, 'https://github.com/PlaidwareSolutions/fixora-platform');
    assert.equal(REPOSITORY_URL_PREFIX, `${REPOSITORY_URL}/`);
    assert.equal(DEFAULT_BRANCH, 'main');
  });
});

describe('isRepositoryUrl', () => {
  test('accepts the repository and well-formed paths beneath it', () => {
    for (const url of [
      REPOSITORY_URL,
      `${REPOSITORY_URL}/`,
      `${REPOSITORY_URL}/pull/77`,
      `${REPOSITORY_URL}/commit/${SHA}`,
      `${REPOSITORY_URL}/compare/${SHA}...main`,
      `${REPOSITORY_URL}/blob/main/docs/requirements/wave-0/FIX-REPO-001.md`,
      `${REPOSITORY_URL}/actions/runs/41226295392`,
      `${REPOSITORY_URL}/pull/77#issuecomment-1`,
      `${REPOSITORY_URL}/pulls?q=is%3Aopen`.replace('%3A', ''),
    ]) {
      assert.ok(isRepositoryUrl(url), url);
    }
  });

  test('rejects anything else', () => {
    for (const url of [
      'https://github.com/PlaidwareSolutions/fixora-platform.evil.example/',
      'https://github.com/PlaidwareSolutions/fixora-platform-2/',
      'https://github.com/PlaidwareSolutions/other',
      'https://github.com/Other/fixora-platform',
      'HTTPS://github.com/PlaidwareSolutions/fixora-platform/',
      'http://github.com/PlaidwareSolutions/fixora-platform/',
      `${REPOSITORY_URL}/../x`,
      `${REPOSITORY_URL}/pull/../x`,
      `${REPOSITORY_URL}/./x`,
      `${REPOSITORY_URL}//x`,
      `${REPOSITORY_URL}/pull/77 `,
      `${REPOSITORY_URL}/pull/77"`,
      `${REPOSITORY_URL}/pull/77%2e%2e`,
      `${REPOSITORY_URL}/@evil`,
      `${REPOSITORY_URL}/x:y`,
      '//github.com/PlaidwareSolutions/fixora-platform',
      'javascript:alert(1)',
      '',
      null,
      undefined,
      42,
    ]) {
      assert.equal(isRepositoryUrl(url), false, String(url));
    }
  });
});

describe('link builders', () => {
  test('build repository links from validated parts', () => {
    assert.equal(pullRequestUrl(77), `${REPOSITORY_URL}/pull/77`);
    assert.equal(pullRequestUrl('77'), `${REPOSITORY_URL}/pull/77`);
    assert.equal(commitUrl(SHA), `${REPOSITORY_URL}/commit/${SHA}`);
    assert.equal(runUrl(41226295392), `${REPOSITORY_URL}/actions/runs/41226295392`);
    assert.equal(
      branchUrl('req/FIX-DATA-005-redis-foundation'),
      `${REPOSITORY_URL}/tree/req/FIX-DATA-005-redis-foundation`,
    );
    assert.equal(compareUrl(SHA), `${REPOSITORY_URL}/compare/${SHA}...main`);
    assert.equal(
      requirementDocUrl(0, 'FIX-REPO-001'),
      `${REPOSITORY_URL}/blob/main/docs/requirements/wave-0/FIX-REPO-001.md`,
    );
    for (const url of [
      pullRequestUrl(1),
      commitUrl(SHA),
      runUrl(1),
      branchUrl('main'),
      compareUrl(SHA, 'docs/x'),
      requirementDocUrl(11, 'FIX-OPS-032'),
    ]) {
      assert.ok(isRepositoryUrl(url), url);
    }
  });

  test('refuse malformed parts instead of emitting them', () => {
    for (const bad of [0, -1, '1e3', 'x', '', null, undefined, 1.5, '7/../x']) {
      assert.throws(() => pullRequestUrl(bad), TypeError, String(bad));
      assert.throws(() => runUrl(bad), TypeError, String(bad));
    }
    for (const bad of ['abc1234', SHA.toUpperCase(), `${SHA}x`, '', null]) {
      assert.throws(() => commitUrl(bad), TypeError, String(bad));
      assert.throws(() => compareUrl(bad), TypeError, String(bad));
    }
    for (const bad of ['', '/x', 'x/', 'a//b', 'a b', 'a/../b', '..', '.', 'a?b', 'a#b', null]) {
      assert.throws(() => branchUrl(bad), TypeError, String(bad));
      assert.throws(() => compareUrl(SHA, bad), TypeError, String(bad));
    }
    for (const [wave, id] of [
      ['x', 'FIX-REPO-001'],
      [0, 'fix-repo-001'],
      [0, 'FIX-REPO-001/../x'],
      [0, ''],
      [123, 'FIX-REPO-001'],
    ]) {
      assert.throws(() => requirementDocUrl(wave, id), TypeError, `${wave} ${id}`);
    }
  });
});
