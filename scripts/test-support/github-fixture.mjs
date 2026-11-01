/**
 * Fixture for the progress-site live-activity tests: canned GitHub payloads, a fake fetch that
 * routes on the request path and records every call, a fake assets binding and a fake clock.
 * Nothing here is real activity. Credential-shaped and personal values are assembled at runtime
 * so no literal in this file matches a governed secret pattern (FIX-SEC-001).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const FIXTURE_TOKEN = ['fixture', 'token'].join('-');
export const NOW_ISO = '2026-10-31T18:00:00Z';
export const NOW_MS = Date.parse(NOW_ISO);

export const EVIDENCE_SHA = 'abcdef0123456789abcdef0123456789abcdef01';
export const MAIN_SHA = '1111111111111111111111111111111111111111';
export const RECONCILE_SHA = '2222222222222222222222222222222222222222';
export const DATA_005_SHA = '3333333333333333333333333333333333333333';
export const AMENDMENT_SHA = '4444444444444444444444444444444444444444';
export const XSS_SHA = '5555555555555555555555555555555555555555';
export const EVIL_URL = 'https://evil.example/anything';

const email = () => ['dev', 'example.test'].join('@');
const commit = (sha, message, date, parents = 1) => ({
  sha,
  html_url: EVIL_URL,
  parents: Array.from({ length: parents }, (_, index) => ({ sha: `${index}`.repeat(40) })),
  commit: {
    message,
    author: { name: 'Fixture Author', email: email(), date },
    committer: { name: 'Fixture Author', email: email(), date },
  },
});
const pull = ({
  number,
  title,
  ref,
  sha,
  created,
  updated,
  merged = null,
  draft = false,
  labels = [],
  reviewers = [],
  body = null,
}) => ({
  number,
  title,
  body,
  draft,
  labels: labels.map((name) => ({ name, url: EVIL_URL })),
  requested_reviewers: reviewers.map((login) => ({ login, html_url: EVIL_URL })),
  state: merged ? 'closed' : 'open',
  html_url: EVIL_URL,
  created_at: created,
  updated_at: updated,
  merged_at: merged,
  head: { ref, sha },
  user: { login: 'fixture', html_url: EVIL_URL },
});
const run = ({ id, name = 'CI', branch, sha, status, conclusion, started, updated, number }) => ({
  id,
  name,
  run_number: number,
  head_branch: branch,
  head_sha: sha,
  status,
  conclusion,
  event: 'push',
  html_url: EVIL_URL,
  created_at: started,
  run_started_at: started,
  updated_at: updated,
});

/** Hostile but renderable once escaped; a title shaped like an inline handler is tested separately. */
export const XSS_TITLE = '<script>alert(1)</script> "quoted" & <b>bold</b> reconcile FIX-DATA-005';
export const HANDLER_TITLE = 'x onerror=alert(1) FIX-DATA-005';

/**
 * A pull request description holding a "Now" status block (scripts/progress-site/live-now.mjs).
 * `lines` are the block's own lines; the default is a valid research step 8 minutes before NOW.
 */
export function nowBody(
  lines = [
    'step: research',
    'detail: 2 of 3 research agents done; plan draft and critique follow',
    'updated: 2026-10-31T17:52Z',
    'log: 2026-10-31T17:30Z research | research started',
    'log: 2026-10-31T17:52Z research | second research agent finished',
  ],
) {
  return [
    '## Summary',
    '',
    'Fixture description.',
    '',
    '<!-- fixora-now',
    ...lines,
    '-->',
    '',
  ].join('\n');
}

/**
 * Canned payloads keyed by the request path under /repos/<owner>/<repo>. `bodies` maps an open
 * pull request number (77, 79 or 74) to its description; the default is none.
 */
export function fixturePayloads({
  evidenceSha = EVIDENCE_SHA,
  compareStatus = 'ahead',
  bodies = {},
} = {}) {
  const compare =
    compareStatus === 'identical'
      ? { status: 'identical', ahead_by: 0, behind_by: 0 }
      : compareStatus === 'diverged'
        ? { status: 'diverged', ahead_by: 3, behind_by: 1 }
        : { status: 'ahead', ahead_by: 2, behind_by: 0 };
  return {
    '/commits?sha=main&per_page=15': [
      commit(
        MAIN_SHA,
        'Merge pull request #76 from PlaidwareSolutions/docs/reconcile-after-FIX-EVT-004',
        '2026-10-31T17:45:57Z',
        2,
      ),
      commit(
        '6666666666666666666666666666666666666666',
        'docs: reconcile progress after FIX-EVT-004\n\nBody line',
        '2026-10-31T17:44:00Z',
      ),
      commit(
        '7777777777777777777777777777777777777777',
        'Merge pull request #75 from PlaidwareSolutions/req/FIX-EVT-004-consumer-dedupe',
        '2026-10-31T17:38:51Z',
        2,
      ),
      commit(
        evidenceSha,
        'FIX-EVT-004 implement consumer idempotency/dedupe foundation',
        '2026-10-31T17:20:00Z',
      ),
    ],
    [`/compare/${evidenceSha}...main`]: compare,
    '/pulls?state=open&sort=updated&direction=desc&per_page=10': [
      pull({
        number: 77,
        body: bodies[77] ?? null,
        title: 'FIX-DATA-005 Redis namespace/cache/lock foundation',
        ref: 'req/FIX-DATA-005-redis-foundation',
        sha: DATA_005_SHA,
        created: '2026-10-31T16:40:00Z',
        updated: '2026-10-31T17:48:00Z',
        reviewers: ['fixture-owner'],
      }),
      pull({
        number: 79,
        body: bodies[79] ?? null,
        title: XSS_TITLE,
        ref: 'docs/reconcile-after-FIX-DATA-005',
        sha: XSS_SHA,
        created: '2026-10-31T17:50:00Z',
        updated: '2026-10-31T17:55:00Z',
      }),
      pull({
        number: 74,
        body: bodies[74] ?? null,
        title: 'docs: operating model amendment, plan decisions delegated',
        ref: 'docs/operating-model-amendment',
        sha: AMENDMENT_SHA,
        created: '2026-10-31T12:00:00Z',
        updated: '2026-10-31T12:30:00Z',
        draft: true,
        labels: ['documentation', 'needs-owner'],
      }),
    ],
    '/pulls?state=closed&sort=updated&direction=desc&per_page=10': [
      pull({
        number: 76,
        title: 'docs: reconcile progress after FIX-EVT-004',
        ref: 'docs/reconcile-after-FIX-EVT-004',
        sha: RECONCILE_SHA,
        created: '2026-10-31T17:40:00Z',
        updated: '2026-10-31T17:45:57Z',
        merged: '2026-10-31T17:45:57Z',
      }),
      pull({
        number: 75,
        title: 'FIX-EVT-004 implement consumer idempotency/dedupe foundation',
        ref: 'req/FIX-EVT-004-consumer-dedupe',
        sha: evidenceSha,
        created: '2026-10-31T17:00:00Z',
        updated: '2026-10-31T17:38:51Z',
        merged: '2026-10-31T17:38:51Z',
      }),
      pull({
        number: 73,
        title: 'closed without merge',
        ref: 'test/closed',
        sha: '8888888888888888888888888888888888888888',
        created: '2026-10-30T10:00:00Z',
        updated: '2026-10-30T11:00:00Z',
      }),
    ],
    '/actions/runs?per_page=20&exclude_pull_requests=true': {
      total_count: 4,
      workflow_runs: [
        run({
          id: 41226295392,
          branch: 'req/FIX-DATA-005-redis-foundation',
          sha: DATA_005_SHA,
          status: 'completed',
          conclusion: 'failure',
          started: '2026-10-31T17:48:10Z',
          updated: '2026-10-31T17:52:41Z',
          number: 140,
        }),
        run({
          id: 41226295393,
          branch: 'docs/reconcile-after-FIX-DATA-005',
          sha: XSS_SHA,
          status: 'in_progress',
          conclusion: null,
          started: '2026-10-31T17:55:30Z',
          updated: '2026-10-31T17:56:00Z',
          number: 141,
        }),
        run({
          id: 41226295390,
          branch: 'main',
          sha: MAIN_SHA,
          status: 'completed',
          conclusion: 'success',
          started: '2026-10-31T17:46:05Z',
          updated: '2026-10-31T17:51:20Z',
          number: 139,
        }),
        run({
          id: 41226295380,
          name: 'Engineering Control Pilot Checks',
          branch: 'main',
          sha: MAIN_SHA,
          status: 'completed',
          conclusion: 'success',
          started: '2026-10-31T17:46:00Z',
          updated: '2026-10-31T17:46:14Z',
          number: 12,
        }),
      ],
    },
    [`/commits/${DATA_005_SHA}`]: commit(
      DATA_005_SHA,
      'FIX-DATA-005 implement Redis namespace, cache and lock foundation\n\nDetails',
      '2026-10-31T17:47:30Z',
    ),
    [`/commits/${XSS_SHA}`]: commit(
      XSS_SHA,
      'docs: reconcile <b>after</b> FIX-DATA-005',
      '2026-10-31T17:54:00Z',
    ),
    [`/commits/${AMENDMENT_SHA}`]: commit(
      AMENDMENT_SHA,
      'docs: amend operating model',
      '2026-10-31T12:25:00Z',
    ),
    '/pulls/77/reviews?per_page=20': [
      { id: 1, state: 'COMMENTED', submitted_at: '2026-10-31T17:00:00Z', html_url: EVIL_URL },
      { id: 2, state: 'APPROVED', submitted_at: '2026-10-31T17:30:00Z', html_url: EVIL_URL },
    ],
    '/pulls/79/reviews?per_page=20': [],
    '/pulls/74/reviews?per_page=20': [
      { id: 3, state: 'CHANGES_REQUESTED', submitted_at: '2026-10-31T12:20:00Z' },
    ],
  };
}

const API_PREFIX = 'https://api.github.com/repos/PlaidwareSolutions/fixora-platform';

/**
 * A fake `fetch` for the GitHub API. `fail` maps a path (or '*') to `{ status, headers }`,
 * 'network' or 'timeout'. Every call is recorded with its URL and request headers.
 */
export function fakeGitHub({ payloads = fixturePayloads(), fail = {} } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const text = String(url);
    calls.push({ url: text, headers: { ...(init.headers ?? {}) }, method: init.method });
    if (!text.startsWith(API_PREFIX)) return new Response('not found', { status: 404 });
    const path = text.slice(API_PREFIX.length);
    const failure = fail[path] ?? fail['*'];
    if (failure === 'network') throw new TypeError('fetch failed');
    if (failure === 'timeout') {
      const error = new Error('The operation was aborted due to timeout');
      error.name = 'TimeoutError';
      throw error;
    }
    if (failure) {
      return new Response('{"message":"nope"}', {
        status: failure.status,
        headers: { 'content-type': 'application/json', ...(failure.headers ?? {}) },
      });
    }
    if (!(path in payloads)) {
      return new Response('{"message":"Not Found"}', {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body =
      failure === undefined && payloads[path] === 'invalid-json'
        ? '{'
        : JSON.stringify(payloads[path]);
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

/** Parses static/_headers into a Headers object, as the asset layer would apply it. */
export function assetHeaders(extra = {}) {
  const text = readFileSync(join(here, '..', 'progress-site', 'static', '_headers'), 'utf8');
  const headers = new Headers();
  for (const line of text.split('\n')) {
    const match = /^ {2}([A-Za-z-]+): (.+)$/.exec(line);
    if (match) headers.set(match[1], match[2]);
  }
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  return headers;
}

/** A fake assets binding serving one page at `/` and a not-found page elsewhere. */
export function fakeAssets({ html, status = 200, contentType = 'text/html; charset=utf-8' }) {
  const requests = [];
  return {
    requests,
    async fetch(request) {
      requests.push({ url: request.url, method: request.method });
      const url = new URL(request.url);
      if (url.pathname === '/site.css') {
        return new Response('body{}', {
          status: 200,
          headers: assetHeaders({ 'content-type': 'text/css; charset=utf-8' }),
        });
      }
      if (url.pathname !== '/') {
        return new Response('<!doctype html><p>Not found</p>', {
          status: 404,
          headers: assetHeaders({ 'content-type': 'text/html; charset=utf-8' }),
        });
      }
      const body = request.method === 'HEAD' ? null : html;
      return new Response(body, {
        status,
        headers: assetHeaders({
          'content-type': contentType,
          'content-length': String(Buffer.byteLength(html, 'utf8')),
          etag: '"fixture-etag"',
          'last-modified': 'Sat, 31 Oct 2026 17:00:00 GMT',
        }),
      });
    },
  };
}

export function fakeClock(startMs = NOW_MS) {
  let current = startMs;
  return {
    now: () => current,
    advance(ms) {
      current += ms;
    },
  };
}
