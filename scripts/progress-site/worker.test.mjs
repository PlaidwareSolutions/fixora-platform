/**
 * Tests for the Worker: the built page is composed with the live section for `/` only, every
 * failure serves the untouched page or an "unavailable" note inside the section, the edge
 * headers survive composition, GitHub is read at most once per TTL per isolate, and the token
 * never reaches the page.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FIXTURE_SHA,
  FIXTURE_SPEND,
  writeReportFixture,
} from '../test-support/progress-report-fixture.mjs';
import {
  FIXTURE_TOKEN,
  HANDLER_TITLE,
  NOW_MS,
  assetHeaders,
  fakeAssets,
  fakeClock,
  fakeGitHub,
  fixturePayloads,
  nowBody,
} from '../test-support/github-fixture.mjs';
import { generate } from './build.mjs';
import { createMemo } from './live-memo.mjs';
import {
  LIVE_PLACEHOLDER_NOTE,
  NOW_LIVE_ID,
  STATUS_LIVE_ID,
  STATUS_PLACEHOLDER_NOTE,
  locateLiveSlot,
  renderLiveNowSlot,
} from './live-slot.mjs';
import { guardOutput } from './output-guard.mjs';
import worker, { DROPPED_HEADERS, copyAssetHeaders, createHandler } from './worker.mjs';

const built = generate({ root: writeReportFixture().root });
assert.deepEqual(built.findings, []);
const files = built.files;
const page = files['index.html'];
const slot = locateLiveSlot(page);
/** The page with the three live slots cut out: everything the Worker must leave untouched. */
const outsideSlot = (html) => {
  const status = locateLiveSlot(html, STATUS_LIVE_ID);
  const now = locateLiveSlot(html, NOW_LIVE_ID);
  const where = locateLiveSlot(html);
  assert.ok(status.end <= now.start && now.end <= where.start, 'slots in page order');
  return (
    html.slice(0, status.start) +
    html.slice(status.end, now.start) +
    html.slice(now.end, where.start) +
    html.slice(where.end)
  );
};
/** The composed "Now" slot. */
const nowSlotOf = (html) => {
  const found = locateLiveSlot(html, NOW_LIVE_ID);
  return html.slice(found.start, found.end);
};

function setup({
  html = page,
  fail = {},
  payloads = fixturePayloads({ evidenceSha: FIXTURE_SHA }),
  token = FIXTURE_TOKEN,
  assets,
  ttlMs,
  deadlineMs,
  fetchImpl,
} = {}) {
  const clock = fakeClock(NOW_MS);
  const github = fakeGitHub({ payloads, fail });
  const handler = createHandler({
    fetchImpl: fetchImpl ?? github.fetchImpl,
    now: clock.now,
    ttlMs,
    deadlineMs,
  });
  const env = { ASSETS: assets ?? fakeAssets({ html }) };
  if (token !== null) env.GITHUB_TOKEN = token;
  const request = (path = '/', init = {}) => new Request(`https://progress.invalid${path}`, init);
  return { handler, env, github, clock, request };
}

describe('the Worker composes the page', () => {
  test('replaces the placeholder with the live section and keeps the rest of the page', async () => {
    const { handler, env, request, github } = setup();
    const response = await handler(request(), env);
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.ok(body.includes('aria-labelledby="live-freshness-heading"'));
    assert.ok(body.includes('aria-labelledby="live-feed-heading"'));
    assert.ok(body.includes('id="at-a-glance"'));
    assert.ok(body.trimEnd().endsWith('</html>'));
    assert.ok(!body.includes(LIVE_PLACEHOLDER_NOTE));
    assert.ok(!body.includes(STATUS_PLACEHOLDER_NOTE));
    assert.ok(body.includes('class="tile status-tile status-live-waiting"'));
    assert.ok(
      body.includes(
        '<p class="status-value"><span class="badge badge-pass">moving</span> <span class="badge',
      ),
    );
    assert.equal(locateLiveSlot(body, STATUS_LIVE_ID).evidenceSha, FIXTURE_SHA);
    assert.equal(outsideSlot(body), outsideSlot(page));
    assert.equal(locateLiveSlot(body).evidenceSha, FIXTURE_SHA);
    assert.ok(!body.includes(FIXTURE_TOKEN));
    assert.equal(github.calls.length, 5 + 2 * 3);
    assert.deepEqual(guardOutput({ ...files, 'index.html': body }), []);
  });

  test('copies the asset headers except the ones describing the original body', async () => {
    const { handler, env, request } = setup();
    const response = await handler(request(), env);
    const expected = assetHeaders();
    for (const [name, value] of expected) {
      assert.equal(response.headers.get(name), value, name);
    }
    assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
    for (const name of DROPPED_HEADERS) assert.equal(response.headers.get(name), null, name);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const copy = copyAssetHeaders(new Headers({ etag: '"x"', 'content-length': '5', a: 'b' }));
    assert.deepEqual([...copy], [['a', 'b']]);
  });

  test('passes every other path, method and non-page response straight through', async () => {
    const { handler, env, request, github } = setup();
    const css = await handler(request('/site.css'), env);
    assert.equal(await css.text(), 'body{}');
    const missing = await handler(request('/nope'), env);
    assert.equal(missing.status, 404);
    const post = await handler(request('/', { method: 'POST' }), env);
    assert.equal(await post.text(), page);
    const head = await handler(request('/', { method: 'HEAD' }), env);
    assert.equal(head.status, 200);
    assert.equal(github.calls.length, 0);

    const broken = setup({ assets: fakeAssets({ html: page, status: 500 }) });
    const error = await broken.handler(broken.request(), broken.env);
    assert.equal(error.status, 500);
    const notHtml = setup({ assets: fakeAssets({ html: page, contentType: 'text/plain' }) });
    const plain = await notHtml.handler(notHtml.request(), notHtml.env);
    assert.equal(await plain.text(), page);
    assert.equal(broken.github.calls.length + notHtml.github.calls.length, 0);
  });

  test('serves the untouched page when the placeholder is missing or anything throws', async () => {
    const noSlot = page.slice(0, slot.start) + page.slice(slot.end);
    const { handler, env, request, github } = setup({ html: noSlot });
    const body = await (await handler(request(), env)).text();
    assert.equal(body, noSlot);
    assert.equal(github.calls.length, 0);

    const exploding = {
      async fetch() {
        const fallback = new Response(page, {
          headers: assetHeaders({ 'content-type': 'text/html' }),
        });
        return {
          status: 200,
          headers: fallback.headers,
          clone: () => fallback,
          text: async () => {
            throw new Error('boom');
          },
        };
      },
    };
    const thrown = setup({ assets: exploding });
    const served = await thrown.handler(thrown.request(), thrown.env);
    assert.equal(await served.text(), page);
  });
});

describe('the live section degrades inside the page', () => {
  test('reports a missing token without calling GitHub', async () => {
    for (const token of [null, '', '   ']) {
      const { handler, env, request, github } = setup({ token });
      const body = await (await handler(request(), env)).text();
      assert.ok(body.includes('<code>LIVE_TOKEN_MISSING</code>'));
      assert.ok(
        body.includes('Live status is unavailable right now: <code>LIVE_TOKEN_MISSING</code>'),
      );
      assert.equal(outsideSlot(body), outsideSlot(page));
      assert.equal(github.calls.length, 0);
      assert.deepEqual(guardOutput({ ...files, 'index.html': body }), []);
    }
  });

  test('reports GitHub failures with their codes and still serves the page', async () => {
    const cases = [
      [{ '*': { status: 403 } }, 'LIVE_GITHUB_HTTP_403'],
      [
        { '*': { status: 403, headers: { 'x-ratelimit-remaining': '0' } } },
        'LIVE_GITHUB_RATE_LIMITED',
      ],
      [{ '*': { status: 500 } }, 'LIVE_GITHUB_HTTP_500'],
      [{ '*': 'network' }, 'LIVE_GITHUB_NETWORK'],
      [{ '*': 'timeout' }, 'LIVE_GITHUB_TIMEOUT'],
    ];
    for (const [fail, code] of cases) {
      const { handler, env, request } = setup({ fail });
      const response = await handler(request(), env);
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.ok(body.includes(`<code>${code}</code>`), code);
      assert.ok(body.includes('id="at-a-glance"'));
      assert.deepEqual(guardOutput({ ...files, 'index.html': body }), []);
    }
  });

  test('falls back to an unavailable note when the rendered fragment fails the guard', async () => {
    const payloads = fixturePayloads({ evidenceSha: FIXTURE_SHA });
    payloads['/pulls?state=open&sort=updated&direction=desc&per_page=10'][0].title = HANDLER_TITLE;
    const { handler, env, request } = setup({ payloads });
    const body = await (await handler(request(), env)).text();
    assert.ok(body.includes('<code>LIVE_FRAGMENT_REJECTED</code>'));
    assert.ok(!body.includes('onerror'));
    assert.deepEqual(guardOutput({ ...files, 'index.html': body }), []);
  });
});

describe('the Now tile in the composed page', () => {
  test('an open pull request with a status block shows the tile in its slot in the tiles row', async () => {
    const payloads = fixturePayloads({ evidenceSha: FIXTURE_SHA, bodies: { 77: nowBody() } });
    const { handler, env, request, github } = setup({ payloads });
    const body = await (await handler(request(), env)).text();
    const slotHtml = nowSlotOf(body);
    assert.ok(slotHtml.includes('<div class="tile status-tile status-live-now"'));
    assert.ok(!slotHtml.includes(' hidden>'));
    assert.ok(slotHtml.includes('<code class="req">FIX-DATA-005</code> · Research</p>'));
    assert.equal(body.match(/status-live-now/g).length, 1, 'the tile appears once');
    const tilesRow = body.indexOf('<div class="status-tiles">');
    assert.ok(tilesRow < body.indexOf('status-live-now'), 'in the tiles row');
    assert.ok(
      body.indexOf('status-live-now') < body.indexOf('<ol class="wave-strip"'),
      'above the waves',
    );
    const status = locateLiveSlot(body, STATUS_LIVE_ID);
    const statusHtml = body.slice(status.start, status.end);
    assert.ok(!statusHtml.includes('status-live-now'), 'no longer in the live status');
    assert.ok(
      statusHtml.includes(
        '<div class="status-live">\n<div class="tile status-tile status-live-waiting"',
      ),
    );
    assert.equal(outsideSlot(body), outsideSlot(page));
    assert.equal(github.calls.length, 5 + 2 * 3, 'no extra GitHub request');
    assert.deepEqual(guardOutput({ ...files, 'index.html': body }), []);
  });

  test('no status block means no tile: the slot stays hidden, as built', async () => {
    const { handler, env, request } = setup();
    const body = await (await handler(request(), env)).text();
    assert.ok(!body.includes('status-live-now'));
    assert.equal(nowSlotOf(body), renderLiveNowSlot(FIXTURE_SHA));
    assert.ok(body.includes('class="tile status-tile status-live-waiting"'));
  });

  test('without live data the Now slot keeps the hidden placeholder', async () => {
    for (const options of [{ token: null }, { fail: { '*': 'network' } }]) {
      const { handler, env, request } = setup(options);
      const body = await (await handler(request(), env)).text();
      assert.equal(nowSlotOf(body), nowSlotOf(page));
      assert.equal(outsideSlot(body), outsideSlot(page));
    }
  });

  test('a page without the Now slot still gets the other live slots', async () => {
    const payloads = fixturePayloads({ evidenceSha: FIXTURE_SHA, bodies: { 77: nowBody() } });
    const html = page.replace(renderLiveNowSlot(FIXTURE_SHA), '');
    assert.notEqual(html, page);
    const { handler, env, request } = setup({ html, payloads });
    const body = await (await handler(request(), env)).text();
    assert.ok(!body.includes('status-live-now'));
    assert.ok(body.includes('class="tile status-tile status-live-waiting"'));
    assert.ok(body.includes('aria-labelledby="live-feed-heading"'));
  });

  test('a malformed block leaves the page and the other tiles intact', async () => {
    for (const lines of [
      ['step: research'],
      ['step: research', 'detail: see https://example.invalid/x', 'updated: 2026-10-31T17:52Z'],
      ['step: research', 'detail: x onerror=alert(1)', 'updated: 2026-10-31T17:52Z'],
    ]) {
      const payloads = fixturePayloads({
        evidenceSha: FIXTURE_SHA,
        bodies: { 77: nowBody(lines) },
      });
      const { handler, env, request } = setup({ payloads });
      const response = await handler(request(), env);
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.ok(!body.includes('status-live-now'));
      assert.ok(!body.includes('LIVE_FRAGMENT_REJECTED'), 'no fragment is rejected');
      assert.match(
        nowSlotOf(body),
        /The status block on <a [^>]*>#77<\/a> cannot be read: <code>LIVE_NOW_/,
      );
      for (const key of ['waiting', 'momentum-ci', 'freshness']) {
        assert.ok(body.includes(`status-live-${key}`), key);
      }
      assert.ok(body.includes('aria-labelledby="live-feed-heading"'));
      assert.equal(outsideSlot(body), outsideSlot(page));
      assert.deepEqual(guardOutput({ ...files, 'index.html': body }), []);
    }
  });
});

describe('the delivery timeline in the live row', () => {
  const spendBuilt = generate({ root: writeReportFixture({ spend: FIXTURE_SPEND }).root });
  assert.deepEqual(spendBuilt.findings, []);
  const spendFiles = spendBuilt.files;
  const spendPage = spendFiles['index.html'];
  const TIMELINE_OPEN = '<figure class="tile timeline-figure" id="delivery-timeline"';
  const SPEND_OPEN = '<div class="tile-part">\n<p class="tile-label">Hosting spend</p>';
  const ROW_OPEN = '<div class="status-live-row">';
  const timelineTile = spendPage.slice(
    spendPage.indexOf(TIMELINE_OPEN),
    spendPage.indexOf('</figure>', spendPage.indexOf(TIMELINE_OPEN)) + '</figure>'.length,
  );

  /**
   * Asserts the timeline sits once, last in the live row, right after the live-status slot, and
   * the spend section once in the status tiles row; returns the slot.
   */
  function assertTimelineLast(body) {
    assert.equal(body.split(TIMELINE_OPEN).length, 2, 'the timeline appears once');
    assert.equal(body.split(SPEND_OPEN).length, 2, 'the spend section appears once');
    const status = locateLiveSlot(body, STATUS_LIVE_ID);
    assert.ok(status, 'the live-status slot is present once');
    assert.ok(body.lastIndexOf(ROW_OPEN, status.start) !== -1, 'the slot sits in the live row');
    assert.equal(body.split(ROW_OPEN).length, 2, 'one live row');
    assert.ok(
      !body.slice(status.start, status.end).includes('Delivery timeline'),
      'outside the slot',
    );
    assert.ok(
      body.slice(status.end).startsWith(`\n${timelineTile}\n</div>\n<div class="status-tiles">`),
      'last in the live row, before the status tiles row',
    );
    assert.ok(body.indexOf(SPEND_OPEN) > body.indexOf('<div class="status-tiles">'));
    return body.slice(status.start, status.end);
  }

  test('the static page: the placeholder note, then the timeline', () => {
    assert.ok(timelineTile.startsWith(TIMELINE_OPEN) && timelineTile.endsWith('</figure>'));
    const slotHtml = assertTimelineLast(spendPage);
    assert.ok(slotHtml.includes(STATUS_PLACEHOLDER_NOTE));
  });

  test('the Worker fills the three live tiles and keeps the static timeline after them', async () => {
    const { handler, env, request } = setup({ html: spendPage });
    const body = await (await handler(request(), env)).text();
    const slotHtml = assertTimelineLast(body);
    let last = -1;
    for (const key of ['waiting', 'momentum-ci', 'freshness']) {
      const at = slotHtml.indexOf(`class="tile status-tile status-live-${key}"`);
      assert.ok(at > last, key);
      last = at;
    }
    assert.ok(body.indexOf(TIMELINE_OPEN) > body.indexOf('status-live-freshness'));
    assert.ok(!body.includes(STATUS_PLACEHOLDER_NOTE));
    assert.equal(outsideSlot(body), outsideSlot(spendPage));
    assert.deepEqual(guardOutput({ ...spendFiles, 'index.html': body }), []);
  });

  test('without live data the slot says so and the timeline stays', async () => {
    for (const [options, expected] of [
      [{ token: null }, '<p class="live-unavailable">Live status is unavailable'],
      [{ fail: { '*': 'network' } }, 'Unavailable right now: <code>LIVE_GITHUB_NETWORK</code>'],
    ]) {
      const { handler, env, request } = setup({ ...options, html: spendPage });
      const body = await (await handler(request(), env)).text();
      const slotHtml = assertTimelineLast(body);
      assert.ok(slotHtml.includes(expected), expected);
      assert.equal(outsideSlot(body), outsideSlot(spendPage));
    }
  });

  test('a Worker that fails outright serves the untouched page, timeline included', async () => {
    const { handler, env, request } = setup({ html: spendPage });
    Object.defineProperty(env, 'GITHUB_TOKEN', {
      get() {
        throw new Error('unexpected');
      },
    });
    const body = await (await handler(request(), env)).text();
    assert.equal(body, spendPage);
    assertTimelineLast(body);
  });
});

/** A promise that never settles, as a stalled or cancelled subrequest looks to its waiter. */
const never = () => new Promise(() => undefined);

describe('the memo', () => {
  test('reads GitHub once per TTL per isolate after a load settles and remembers failures', async () => {
    const { handler, env, request, github, clock } = setup();
    await handler(request(), env);
    const cold = github.calls.length;
    assert.equal(cold, 11);
    await handler(request(), env);
    assert.equal(github.calls.length, cold);
    clock.advance(59_000);
    await handler(request(), env);
    assert.equal(github.calls.length, cold);
    clock.advance(2_000);
    const body = await (await handler(request(), env)).text();
    assert.equal(github.calls.length, cold * 2);
    assert.ok(body.includes('>just now</time>') || body.includes('Fetched <time'));

    const failing = setup({ fail: { '*': 'network' } });
    await failing.handler(failing.request(), failing.env);
    const first = failing.github.calls.length;
    await failing.handler(failing.request(), failing.env);
    assert.equal(failing.github.calls.length, first);
  });

  test('a load that never settles blocks no later request: each request loads on its own', async () => {
    const memo = createMemo({ ttlMs: 100, now: fakeClock(0).now });
    const stuck = memo.get('k', never);
    assert.deepEqual(await memo.get('k', async () => ({ fresh: true })), { fresh: true });
    assert.equal(memo.peek().key, 'k');
    void stuck;
  });

  test('createMemo caches values and thrown codes until the clock passes the TTL', async () => {
    const clock = fakeClock(0);
    const memo = createMemo({ ttlMs: 100, now: clock.now });
    let loads = 0;
    const loader = async () => {
      loads += 1;
      return { loads };
    };
    assert.deepEqual(await memo.get('k', loader), { loads: 1 });
    assert.deepEqual(await memo.get('k', loader), { loads: 1 });
    assert.deepEqual(await memo.get('other', loader), { loads: 2 });
    clock.advance(101);
    assert.deepEqual(await memo.get('other', loader), { loads: 3 });
    const error = Object.assign(new Error('x'), { code: 'LIVE_GITHUB_HTTP_500' });
    assert.deepEqual(
      await memo.get('e', async () => {
        throw error;
      }),
      { error: 'LIVE_GITHUB_HTTP_500' },
    );
    assert.deepEqual(await memo.get('e', loader), { error: 'LIVE_GITHUB_HTTP_500' });
    assert.deepEqual(
      await memo.get('plain', async () => {
        throw new Error('x');
      }),
      { error: 'LIVE_INTERNAL' },
    );
    assert.deepEqual(memo.peek(), { key: 'plain', expiresAt: 201 });
    assert.throws(() => createMemo({}), TypeError);
  });
});

describe('the deadline', () => {
  test('a GitHub request that never answers serves the untouched page within the deadline', async () => {
    const { handler, env, request } = setup({
      deadlineMs: 20,
      fetchImpl: never,
    });
    const started = Date.now();
    const response = await handler(request(), env);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), page);
    assert.ok(Date.now() - started < 1000);
  });
});

describe('the module entry', () => {
  test('exports a fetch handler bound to the real clock and fetch', () => {
    assert.equal(typeof worker.fetch, 'function');
    assert.throws(() => createHandler({}), TypeError);
    assert.throws(() => createHandler({ fetchImpl: () => null }), TypeError);
  });
});
